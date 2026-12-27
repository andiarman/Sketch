import Peer, { type DataConnection } from 'peerjs';
import { getDeviceLabel, getOrCreateDeviceId } from './storage';
import type { BrushId, CanvasMode, RawInputPoint } from './types';

const ROOM_PEER_PREFIX = 'andiarman-sketch-room-';
const LOBBY_PEER_ID = 'andiarman-sketch-lobby-v1';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_SAFE_COLLABORATORS = 8;

export interface OpenRoomListing {
  roomCode: string;
  title: string;
  canvasMode: CanvasMode;
  hasPassword: boolean;
  activeCount: number;
  maxCollaborators: number;
  hostName: string;
  previewDataUrl?: string;
  updatedAt: number;
}

export interface CollabPeerInfo {
  id: string;
  name: string;
  role: 'host' | 'guest';
  layerQuota: number;
  layersUsed: number;
}

export interface QuotaRequestItem {
  guestId: string;
  guestName: string;
  currentQuota: number;
  requestedMax: number;
  createdAt: number;
}

export interface CollabStrokePacket {
  layerIndex: number;
  brushId: BrushId;
  color: string;
  size: number;
  opacity: number;
  thinning: number;
  streamline: number;
  taper: number;
  isEraser: boolean;
  flowerUrl?: string;
  rawStroke: RawInputPoint[];
}

export interface CollabSnapshot {
  title: string;
  canvasMode: CanvasMode;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  backgroundColor: string;
  layers: Array<{
    id: string;
    name: string;
    ownerId?: string;
    ownerName?: string;
    opacity: number;
    visible: boolean;
    dataUrl?: string;
  }>;
  scene3dJson?: string;
}

export interface CollabCallbacks {
  onStatus?: (msg: string) => void;
  onPeersChanged?: (peers: CollabPeerInfo[]) => void;
  onWelcome?: (snapshot: CollabSnapshot, myQuota: number, peers: CollabPeerInfo[]) => void;
  onRemoteStroke?: (fromId: string, pkt: CollabStrokePacket) => void;
  onRemoteFill?: (fromId: string, layerIndex: number, x: number, y: number, color: string) => void;
  onRemoteLayerAdd?: (fromId: string, name: string, ownerId: string, ownerName?: string) => void;
  onRemoteLayerClear?: (fromId: string, layerIndex: number) => void;
  onRemote3DSync?: (fromId: string, payload: unknown) => void;
  onRemoteCursor?: (fromId: string, name: string, x: number, y: number, color: string) => void;
  onChatMessage?: (fromId: string, name: string, text: string, ts: number) => void;
  onTitleUpdated?: (title: string) => void;
  onQuotaRequest?: (req: QuotaRequestItem) => void;
  onQuotaResult?: (approved: boolean, newMax: number) => void;
  onError?: (msg: string) => void;
}

export function generateRoomCode(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 6; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < 6; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

export async function hashRoomPassword(password: string): Promise<string> {
  const clean = password.trim();
  if (!clean) return '';
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const enc = new TextEncoder().encode(`sketch-lock:${clean}`);
    const digest = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let h = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    h ^= clean.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv-${(h >>> 0).toString(16)}`;
}

interface ConnectedGuest {
  id: string;
  name: string;
  conn: DataConnection;
  authenticated: boolean;
  layerQuota: number;
  layersUsed: number;
}

export class CollabSession {
  public role: 'host' | 'guest' = 'host';
  public roomCode = '';
  public myId = getOrCreateDeviceId();
  public myName = getDeviceLabel();
  public myLayerQuota = 2;
  public myLayersUsed = 0;
  public maxCollaborators = MAX_SAFE_COLLABORATORS;
  public passwordHash = '';

  private peer: Peer | null = null;
  private hostConn: DataConnection | null = null;
  private guests = new Map<string, ConnectedGuest>();
  private callbacks: CollabCallbacks;
  private snapshotProvider: (() => Promise<CollabSnapshot>) | null = null;
  private destroyed = false;

  constructor(callbacks: CollabCallbacks) {
    this.callbacks = callbacks;
  }

  public getPeerCount(): number {
    if (this.role === 'host') return 1 + Array.from(this.guests.values()).filter((g) => g.authenticated).length;
    return this.hostConn?.open ? 2 : 1;
  }

  public getPeersList(): CollabPeerInfo[] {
    const list: CollabPeerInfo[] = [
      {
        id: this.myId,
        name: this.myName,
        role: this.role,
        layerQuota: this.role === 'host' ? 999 : this.myLayerQuota,
        layersUsed: this.myLayersUsed
      }
    ];
    if (this.role === 'host') {
      for (const g of this.guests.values()) {
        if (!g.authenticated) continue;
        list.push({
          id: g.id,
          name: g.name,
          role: 'guest',
          layerQuota: g.layerQuota,
          layersUsed: g.layersUsed
        });
      }
    }
    return list;
  }

  public startHost(
    roomCode: string,
    opts: {
      passwordHash: string;
      maxLayersPerGuest: number;
      maxCollaborators: number;
      getSnapshot: () => Promise<CollabSnapshot>;
    }
  ): void {
    this.destroy();
    this.destroyed = false;
    this.role = 'host';
    this.roomCode = roomCode.toUpperCase();
    this.passwordHash = opts.passwordHash;
    this.myLayerQuota = 999;
    this.maxCollaborators = Math.max(2, Math.min(MAX_SAFE_COLLABORATORS, opts.maxCollaborators));
    this.snapshotProvider = opts.getSnapshot;

    const peer = new Peer(`${ROOM_PEER_PREFIX}${this.roomCode}`);
    this.peer = peer;

    peer.on('open', () => {
      if (this.destroyed) return;
      this.callbacks.onStatus?.(`Ruang bersama aktif (${this.roomCode})`);
      this.callbacks.onPeersChanged?.(this.getPeersList());
    });

    peer.on('connection', (conn) => {
      if (this.destroyed) return;
      const activeCount = Array.from(this.guests.values()).filter((g) => g.authenticated).length;
      if (activeCount >= this.maxCollaborators - 1) {
        conn.on('open', () => {
          conn.send({ type: 'room-full', max: this.maxCollaborators });
          setTimeout(() => conn.close(), 250);
        });
        return;
      }

      const guest: ConnectedGuest = {
        id: conn.peer,
        name: 'Kolaborator',
        conn,
        authenticated: false,
        layerQuota: opts.maxLayersPerGuest,
        layersUsed: 0
      };
      this.guests.set(conn.peer, guest);

      conn.on('open', async () => {
        if (this.passwordHash) {
          conn.send({ type: 'need-auth' });
        } else {
          guest.authenticated = true;
          await this.sendWelcomeToGuest(guest);
        }
      });

      conn.on('data', async (raw) => {
        const msg = raw as Record<string, any>;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'auth') {
          if (typeof msg.name === 'string' && msg.name.trim()) guest.name = msg.name.trim().slice(0, 28);
          if (typeof msg.deviceId === 'string' && msg.deviceId) guest.id = msg.deviceId;
          if (!this.passwordHash || msg.passwordHash === this.passwordHash) {
            guest.authenticated = true;
            await this.sendWelcomeToGuest(guest);
          } else {
            conn.send({ type: 'auth-fail', message: 'Password salah!' });
            setTimeout(() => conn.close(), 300);
          }
          return;
        }

        if (msg.type === 'join-info') {
          if (typeof msg.name === 'string' && msg.name.trim()) guest.name = msg.name.trim().slice(0, 28);
          if (typeof msg.deviceId === 'string' && msg.deviceId) guest.id = msg.deviceId;
          this.broadcastPeers();
          return;
        }

        if (!guest.authenticated) return;

        if (msg.type === 'req-quota') {
          const requestedMax = Math.max(guest.layerQuota + 1, Math.min(30, Number(msg.requestedMax) || guest.layerQuota + 1));
          this.callbacks.onQuotaRequest?.({
            guestId: conn.peer,
            guestName: guest.name,
            currentQuota: guest.layerQuota,
            requestedMax,
            createdAt: Date.now()
          });
          return;
        }

        if (msg.type === 'layer-add') {
          if (guest.layersUsed >= guest.layerQuota) {
            conn.send({ type: 'quota-result', approved: false, newMax: guest.layerQuota });
            return;
          }
          guest.layersUsed += 1;
          this.broadcastPeers();
        }

        // Relay real-time drawing/edit events to all other guests and apply locally
        this.relayFrom(conn.peer, msg);
        this.dispatchRemoteEvent(guest.id, msg);
      });

      const cleanup = () => {
        this.guests.delete(conn.peer);
        this.broadcastPeers();
      };
      conn.on('close', cleanup);
      conn.on('error', cleanup);
    });

    peer.on('error', (err) => {
      if (this.destroyed) return;
      this.callbacks.onError?.(`Koneksi ruang error: ${err?.message || 'PeerJS'}`);
    });
  }

  private async sendWelcomeToGuest(guest: ConnectedGuest): Promise<void> {
    if (!this.snapshotProvider) return;
    const snapshot = await this.snapshotProvider();
    guest.conn.send({
      type: 'welcome',
      snapshot,
      myQuota: guest.layerQuota,
      peers: this.getPeersList()
    });
    this.broadcastPeers();
  }

  private broadcastPeers(): void {
    const peers = this.getPeersList();
    this.callbacks.onPeersChanged?.(peers);
    for (const g of this.guests.values()) {
      if (g.authenticated && g.conn.open) {
        g.conn.send({ type: 'peers', peers });
      }
    }
  }

  public resolveQuotaRequest(guestPeerId: string, approved: boolean, newMax: number): void {
    const guest = this.guests.get(guestPeerId);
    if (!guest) return;
    if (approved) {
      guest.layerQuota = Math.max(1, Math.min(30, newMax));
    }
    if (guest.conn.open) {
      guest.conn.send({ type: 'quota-result', approved, newMax: guest.layerQuota });
    }
    this.broadcastPeers();
  }

  public joinRoom(
    roomCode: string,
    askPassword: () => Promise<string | null>
  ): void {
    this.destroy();
    this.destroyed = false;
    this.role = 'guest';
    this.roomCode = roomCode.toUpperCase();

    const peer = new Peer();
    this.peer = peer;

    peer.on('open', () => {
      if (this.destroyed) return;
      this.callbacks.onStatus?.(`Menghubungkan ke ruang ${this.roomCode}...`);
      const conn = peer.connect(`${ROOM_PEER_PREFIX}${this.roomCode}`, { reliable: true });
      this.hostConn = conn;

      conn.on('open', () => {
        conn.send({ type: 'join-info', name: this.myName, deviceId: this.myId });
      });

      conn.on('data', async (raw) => {
        const msg = raw as Record<string, any>;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'room-full') {
          this.callbacks.onError?.(`Ruang penuh (maks ${msg.max} kolaborator agar tidak lag).`);
          this.destroy();
          return;
        }
        if (msg.type === 'need-auth') {
          const pw = await askPassword();
          if (pw === null) {
            this.callbacks.onError?.('Dibatalkan (password diperlukan).');
            this.destroy();
            return;
          }
          const passwordHash = await hashRoomPassword(pw);
          conn.send({ type: 'auth', passwordHash, name: this.myName, deviceId: this.myId });
          return;
        }
        if (msg.type === 'auth-fail') {
          this.callbacks.onError?.(msg.message || 'Password salah!');
          this.destroy();
          return;
        }
        if (msg.type === 'welcome') {
          this.myLayerQuota = Number(msg.myQuota) || 2;
          this.callbacks.onWelcome?.(msg.snapshot as CollabSnapshot, this.myLayerQuota, msg.peers || []);
          this.callbacks.onPeersChanged?.(msg.peers || []);
          this.callbacks.onStatus?.(`Terhubung ke ruang ${this.roomCode}`);
          return;
        }
        if (msg.type === 'peers') {
          this.callbacks.onPeersChanged?.(msg.peers || []);
          return;
        }
        if (msg.type === 'quota-result') {
          if (msg.approved) this.myLayerQuota = Number(msg.newMax) || this.myLayerQuota;
          this.callbacks.onQuotaResult?.(Boolean(msg.approved), Number(msg.newMax) || this.myLayerQuota);
          return;
        }

        this.dispatchRemoteEvent(msg.fromId || 'host', msg);
      });

      conn.on('close', () => {
        if (!this.destroyed) this.callbacks.onStatus?.('Koneksi ke pembuat artboard terputus');
      });
      conn.on('error', () => {
        if (!this.destroyed) this.callbacks.onError?.('Gagal terhubung ke ruang kolaborasi.');
      });
    });

    peer.on('error', () => {
      if (!this.destroyed) this.callbacks.onError?.('Ruang tidak ditemukan atau pembuat sedang offline.');
    });
  }

  private dispatchRemoteEvent(fromId: string, msg: Record<string, any>): void {
    if (msg.type === 'stroke') this.callbacks.onRemoteStroke?.(fromId, msg.packet as CollabStrokePacket);
    else if (msg.type === 'fill') this.callbacks.onRemoteFill?.(fromId, msg.layerIndex, msg.x, msg.y, msg.color);
    else if (msg.type === 'layer-add') this.callbacks.onRemoteLayerAdd?.(fromId, msg.name, msg.ownerId, msg.ownerName);
    else if (msg.type === 'layer-clear') this.callbacks.onRemoteLayerClear?.(fromId, msg.layerIndex);
    else if (msg.type === '3d-stroke') this.callbacks.onRemote3DSync?.(fromId, msg.payload);
    else if (msg.type === 'cursor') this.callbacks.onRemoteCursor?.(fromId, msg.name || 'Kolaborator', Number(msg.x) || 0, Number(msg.y) || 0, msg.color || '#0076fd');
    else if (msg.type === 'chat') this.callbacks.onChatMessage?.(fromId, msg.name || 'Kolaborator', String(msg.text || ''), Number(msg.ts) || Date.now());
    else if (msg.type === 'title-update') this.callbacks.onTitleUpdated?.(String(msg.title || 'Artboard Bersama'));
  }

  private relayFrom(senderPeerId: string, msg: Record<string, any>): void {
    const out = { ...msg, fromId: msg.fromId || senderPeerId };
    for (const g of this.guests.values()) {
      if (g.authenticated && g.conn.open && g.conn.peer !== senderPeerId) {
        g.conn.send(out);
      }
    }
  }

  public sendEvent(msg: Record<string, any>): void {
    const packet = { ...msg, fromId: this.myId };
    if (this.role === 'host') {
      for (const g of this.guests.values()) {
        if (g.authenticated && g.conn.open) {
          g.conn.send(packet);
        }
      }
    } else if (this.hostConn && this.hostConn.open) {
      this.hostConn.send(packet);
    }
  }

  public requestMoreLayers(requestedMax: number): void {
    if (this.role !== 'guest' || !this.hostConn?.open) return;
    this.hostConn.send({ type: 'req-quota', requestedMax });
  }

  public destroy(): void {
    this.destroyed = true;
    for (const g of this.guests.values()) {
      try { g.conn.close(); } catch {}
    }
    this.guests.clear();
    try { this.hostConn?.close(); } catch {}
    this.hostConn = null;
    try { this.peer?.destroy(); } catch {}
    this.peer = null;
  }
}

// ============================================================================
// Serverless PeerJS + BroadcastChannel Lobby Directory for Open Shared Rooms
// ============================================================================
const lobbyRooms = new Map<string, OpenRoomListing>();
let lobbyHostPeer: Peer | null = null;
const lobbyClients = new Set<DataConnection>();

function pruneStaleRooms(): void {
  const now = Date.now();
  for (const [code, r] of lobbyRooms.entries()) {
    if (now - r.updatedAt > 35000) lobbyRooms.delete(code);
  }
}

function broadcastLobbyRooms(): void {
  pruneStaleRooms();
  const rooms = Array.from(lobbyRooms.values());
  for (const c of lobbyClients) {
    if (c.open) c.send({ type: 'lobby-rooms', rooms });
  }
}

export function ensureLobbyHostOrAnnounce(listing: OpenRoomListing | null): void {
  // Always broadcast locally across browser tabs + localStorage cache
  try {
    if (listing) {
      const raw = localStorage.getItem('sketch_collab_lobby_cache');
      const map: Record<string, OpenRoomListing> = raw ? JSON.parse(raw) : {};
      map[listing.roomCode] = listing;
      localStorage.setItem('sketch_collab_lobby_cache', JSON.stringify(map));
    }
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel('sketch-collab-lobby');
      if (listing) bc.postMessage({ type: 'announce', listing });
      bc.close();
    }
  } catch {}

  if (!lobbyHostPeer) {
    const p = new Peer(LOBBY_PEER_ID);
    p.on('open', () => {
      lobbyHostPeer = p;
      if (listing) lobbyRooms.set(listing.roomCode, listing);
    });
    p.on('connection', (conn) => {
      lobbyClients.add(conn);
      conn.on('open', () => {
        pruneStaleRooms();
        conn.send({ type: 'lobby-rooms', rooms: Array.from(lobbyRooms.values()) });
      });
      conn.on('data', (raw) => {
        const msg = raw as Record<string, any>;
        if (!msg) return;
        if (msg.type === 'announce' && msg.listing) {
          lobbyRooms.set(msg.listing.roomCode, msg.listing as OpenRoomListing);
          broadcastLobbyRooms();
        } else if (msg.type === 'unannounce' && msg.roomCode) {
          lobbyRooms.delete(msg.roomCode);
          broadcastLobbyRooms();
        } else if (msg.type === 'list') {
          pruneStaleRooms();
          conn.send({ type: 'lobby-rooms', rooms: Array.from(lobbyRooms.values()) });
        }
      });
      conn.on('close', () => lobbyClients.delete(conn));
    });
    p.on('error', () => {
      // Another device already hosts LOBBY_PEER_ID — connect as client to announce
      try { p.destroy(); } catch {}
      if (listing) {
        const client = new Peer();
        client.on('open', () => {
          const c = client.connect(LOBBY_PEER_ID, { reliable: true });
          c.on('open', () => {
            c.send({ type: 'announce', listing });
            setTimeout(() => { try { client.destroy(); } catch {} }, 400);
          });
          c.on('error', () => { try { client.destroy(); } catch {} });
        });
      }
    });
  } else if (listing) {
    lobbyRooms.set(listing.roomCode, listing);
    broadcastLobbyRooms();
  }
}

export function fetchOpenCollabRooms(timeoutMs = 1600): Promise<OpenRoomListing[]> {
  return new Promise((resolve) => {
    pruneStaleRooms();
    const collected = new Map<string, OpenRoomListing>(lobbyRooms);
    try {
      const raw = localStorage.getItem('sketch_collab_lobby_cache');
      if (raw) {
        const map = JSON.parse(raw) as Record<string, OpenRoomListing>;
        const now = Date.now();
        for (const [k, r] of Object.entries(map)) {
          if (r && now - r.updatedAt < 45000) collected.set(k, r);
        }
      }
    } catch {}
    if (lobbyHostPeer && lobbyHostPeer.open) {
      resolve(Array.from(collected.values()));
      return;
    }
    let done = false;
    const finish = (p?: Peer) => {
      if (done) return;
      done = true;
      try { p?.destroy(); } catch {}
      resolve(Array.from(collected.values()));
    };
    const p = new Peer();
    const timer = window.setTimeout(() => finish(p), timeoutMs);
    p.on('open', () => {
      const c = p.connect(LOBBY_PEER_ID, { reliable: true });
      c.on('data', (raw) => {
        const msg = raw as Record<string, any>;
        if (msg?.type === 'lobby-rooms' && Array.isArray(msg.rooms)) {
          for (const r of msg.rooms) collected.set(r.roomCode, r);
          clearTimeout(timer);
          finish(p);
        }
      });
      c.on('error', () => { clearTimeout(timer); finish(p); });
    });
    p.on('error', () => { clearTimeout(timer); finish(p); });
  });
}
