import Peer, { type DataConnection } from 'peerjs';
import { getDeviceLabel, getOrCreateDeviceId } from './storage';
import type { BrushId, CanvasMode, RawInputPoint } from './types';

const ROOM_PEER_PREFIX = 'andiarman-sketch-room-';
const NTFY_ROOM_PREFIX = 'https://ntfy.sh/andiarman-sketch-room-';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_SAFE_COLLABORATORS = 8;

const PEER_CONFIG = {
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      {
        urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turns:openrelay.metered.ca:443'],
        username: 'openrelayproject',
        credential: 'openrelayproject'
      }
    ]
  }
};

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

/**
 * Derive an AES-GCM 256-bit key from a room password + roomCode salt via PBKDF2.
 * Used for End-to-End Encrypted (E2EE) packets on password-locked rooms.
 */
export async function deriveRoomAesKey(password: string, roomCode: string): Promise<CryptoKey | null> {
  const clean = password.trim();
  if (!clean || typeof crypto === 'undefined' || !crypto.subtle) return null;
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(clean),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode(`sketch-e2ee-v1:${roomCode.toUpperCase()}`),
      iterations: 100000,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptRoomPayload(
  key: CryptoKey,
  payload: Record<string, unknown>
): Promise<{ e2ee: 1; iv: string; ct: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  const bytes = new Uint8Array(cipherBuf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  const toB64 = (arr: Uint8Array) => btoa(String.fromCharCode(...arr));
  return {
    e2ee: 1,
    iv: toB64(iv),
    ct: btoa(bin)
  };
}

export async function decryptRoomPayload(
  key: CryptoKey,
  envelope: { e2ee?: number; iv?: string; ct?: string }
): Promise<Record<string, any> | null> {
  if (envelope?.e2ee !== 1 || !envelope.iv || !envelope.ct || typeof crypto === 'undefined' || !crypto.subtle) {
    return null;
  }
  try {
    const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const iv = fromB64(envelope.iv);
    const ct = fromB64(envelope.ct);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return JSON.parse(new TextDecoder().decode(plainBuf));
  } catch {
    return null;
  }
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
  public myId = `${getOrCreateDeviceId()}-${Math.random().toString(36).slice(2, 6)}`;
  public myName = getDeviceLabel();
  public myLayerQuota = 2;
  public myLayersUsed = 0;
  public maxCollaborators = MAX_SAFE_COLLABORATORS;
  public passwordHash = '';

  private peer: Peer | null = null;
  private hostConn: DataConnection | null = null;
  private guests = new Map<string, ConnectedGuest>();
  private sseGuests = new Map<string, { id: string; name: string; layerQuota: number; layersUsed: number; lastSeen: number }>();
  private roomEs: EventSource | null = null;
  private sseFallbackTimer: number | null = null;
  private sseRelayActive = false;
  private welcomeReceived = false;
  private seenMsgIds = new Set<string>();
  private msgSeq = 0;
  private lastSseCursorAt = 0;
  private hostMaxLayersPerGuest = 2;
  private callbacks: CollabCallbacks;
  private snapshotProvider: (() => Promise<CollabSnapshot>) | null = null;
  private destroyed = false;

  constructor(callbacks: CollabCallbacks) {
    this.callbacks = callbacks;
  }

  private nextMsgId(): string {
    this.msgSeq += 1;
    return `${this.myId}-${this.msgSeq}-${Math.random().toString(36).slice(2, 6)}`;
  }

  private markSeen(id?: string): boolean {
    if (!id) return true;
    if (this.seenMsgIds.has(id)) return false;
    this.seenMsgIds.add(id);
    if (this.seenMsgIds.size > 400) {
      const first = this.seenMsgIds.values().next().value;
      if (first) this.seenMsgIds.delete(first);
    }
    return true;
  }

  private postRoomSse(payload: Record<string, unknown>): void {
    if (this.destroyed || !this.roomCode) return;
    const json = JSON.stringify(payload);
    if (json.length > 3500) {
      // Split oversized stroke packets on SSE relay instead of silently dropping them
      if (payload.type === 'stroke' && payload.packet && typeof payload.packet === 'object') {
        const pkt = payload.packet as CollabStrokePacket;
        const pts = pkt.rawStroke;
        if (Array.isArray(pts) && pts.length > 20) {
          const step = 20;
          for (let i = 0; i < pts.length; i += step) {
            const slice = pts.slice(Math.max(0, i - 1), i + step);
            this.postRoomSse({
              ...payload,
              msgId: this.nextMsgId(),
              packet: { ...pkt, rawStroke: slice }
            });
          }
          return;
        }
      }
      console.warn('[collab] Dropped oversized SSE packet:', payload.type, json.length);
      return;
    }
    void fetch(`${NTFY_ROOM_PREFIX}${this.roomCode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: json
    }).catch((err) => {
      console.warn('[collab] SSE post failed:', err);
    });
  }

  private openRoomSse(onMessage: (msg: Record<string, any>) => void): void {
    try {
      this.roomEs?.close();
    } catch {}
    try {
      const es = new EventSource(`${NTFY_ROOM_PREFIX}${this.roomCode}/sse?since=10s`);
      this.roomEs = es;
      es.onmessage = (ev) => {
        if (this.destroyed) return;
        try {
          const outer = JSON.parse(ev.data);
          const bodyStr = typeof outer.message === 'string' ? outer.message : ev.data;
          const msg = JSON.parse(bodyStr) as Record<string, any>;
          if (!msg || typeof msg !== 'object') return;
          if (msg.fromId === this.myId) return;
          if (!this.markSeen(msg.msgId)) return;
          onMessage(msg);
        } catch {}
      };
    } catch {}
  }

  public getPeerCount(): number {
    if (this.role === 'host') {
      return (
        1 +
        Array.from(this.guests.values()).filter((g) => g.authenticated).length +
        this.sseGuests.size
      );
    }
    return this.hostConn?.open || this.welcomeReceived ? 2 : 1;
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
      const now = Date.now();
      for (const [k, g] of this.sseGuests.entries()) {
        if (now - g.lastSeen > 3 * 60 * 1000) this.sseGuests.delete(k);
      }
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
      for (const g of this.sseGuests.values()) {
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
    this.hostMaxLayersPerGuest = opts.maxLayersPerGuest;
    this.maxCollaborators = Math.max(2, Math.min(MAX_SAFE_COLLABORATORS, opts.maxCollaborators));
    this.snapshotProvider = opts.getSnapshot;

    const peer = new Peer(`${ROOM_PEER_PREFIX}${this.roomCode}`, PEER_CONFIG);
    this.peer = peer;

    this.openRoomSse(async (msg) => {
      if (msg.type === 'sse-join' && msg.fromId) {
        const gId = String(msg.fromId);
        if (this.passwordHash && msg.passwordHash !== this.passwordHash) {
          this.postRoomSse({
            type: msg.passwordHash ? 'sse-auth-fail' : 'sse-need-auth',
            targetId: gId,
            fromId: this.myId,
            msgId: this.nextMsgId()
          });
          return;
        }
        this.sseRelayActive = true;
        this.sseGuests.set(gId, {
          id: gId,
          name: String(msg.name || 'Collaborator').slice(0, 28),
          layerQuota: this.hostMaxLayersPerGuest,
          layersUsed: 0,
          lastSeen: Date.now()
        });
        const snap = this.snapshotProvider ? await this.snapshotProvider() : null;
        if (snap) {
          const lightSnap: CollabSnapshot = {
            ...snap,
            layers: snap.layers.map((l) => ({ ...l, dataUrl: undefined }))
          };
          this.postRoomSse({
            type: 'sse-welcome',
            targetId: gId,
            fromId: this.myId,
            msgId: this.nextMsgId(),
            myQuota: this.hostMaxLayersPerGuest,
            peers: this.getPeersList(),
            snapshot: lightSnap
          });
        }
        this.broadcastPeers();
        return;
      }
      if (msg.type === 'sse-leave' && msg.fromId) {
        if (this.sseGuests.delete(String(msg.fromId))) {
          this.broadcastPeers();
        }
        return;
      }
      if (msg.fromId && this.sseGuests.has(String(msg.fromId))) {
        const g = this.sseGuests.get(String(msg.fromId));
        if (g) g.lastSeen = Date.now();
        this.relayFrom(String(msg.fromId), msg);
        this.dispatchRemoteEvent(String(msg.fromId), msg);
      }
    });

    peer.on('open', () => {
      if (this.destroyed) return;
      this.callbacks.onStatus?.(`Shared room active (${this.roomCode})`);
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
        name: 'Collaborator',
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
            conn.send({ type: 'auth-fail', message: 'Incorrect password!' });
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
      this.callbacks.onError?.(`Room connection error: ${err?.message || 'PeerJS'}`);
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

    const peer = new Peer(PEER_CONFIG);
    this.peer = peer;
    this.welcomeReceived = false;

    const trySseFallbackJoin = async (pwHash = '') => {
      if (this.destroyed || this.welcomeReceived) return;
      this.sseRelayActive = true;
      this.postRoomSse({
        type: 'sse-join',
        fromId: this.myId,
        name: this.myName,
        passwordHash: pwHash,
        msgId: this.nextMsgId()
      });
    };

    this.openRoomSse(async (msg) => {
      if (msg.targetId && msg.targetId !== this.myId) return;
      if (msg.type === 'sse-need-auth') {
        const pw = await askPassword();
        if (pw === null) {
          this.callbacks.onError?.('Cancelled (password required).');
          this.destroy();
          return;
        }
        const passwordHash = await hashRoomPassword(pw);
        void trySseFallbackJoin(passwordHash);
        return;
      }
      if (msg.type === 'sse-auth-fail') {
        this.callbacks.onError?.('Incorrect password!');
        this.destroy();
        return;
      }
      if (msg.type === 'sse-welcome' && !this.welcomeReceived) {
        this.welcomeReceived = true;
        this.sseRelayActive = true;
        this.myLayerQuota = Number(msg.myQuota) || 2;
        this.callbacks.onWelcome?.(msg.snapshot as CollabSnapshot, this.myLayerQuota, msg.peers || []);
        this.callbacks.onPeersChanged?.(msg.peers || []);
        this.callbacks.onStatus?.(`Connected (Cross-Device) to ${this.roomCode}`);
        return;
      }
      if (msg.type === 'peers') {
        this.callbacks.onPeersChanged?.(msg.peers || []);
        return;
      }
      this.dispatchRemoteEvent(String(msg.fromId || 'host'), msg);
    });

    this.sseFallbackTimer = window.setTimeout(() => {
      if (!this.destroyed && !this.welcomeReceived && !this.hostConn?.open) {
        this.callbacks.onStatus?.(`Connecting across networks to ${this.roomCode}...`);
        void trySseFallbackJoin('');
      }
    }, 2400);

    peer.on('open', () => {
      if (this.destroyed) return;
      this.callbacks.onStatus?.(`Connecting to room ${this.roomCode}...`);
      const conn = peer.connect(`${ROOM_PEER_PREFIX}${this.roomCode}`, { reliable: true });
      this.hostConn = conn;

      conn.on('open', () => {
        conn.send({ type: 'join-info', name: this.myName, deviceId: this.myId });
      });

      conn.on('data', async (raw) => {
        const msg = raw as Record<string, any>;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'room-full') {
          this.callbacks.onError?.(`Room is full (max ${msg.max} collaborators).`);
          this.destroy();
          return;
        }
        if (msg.type === 'need-auth') {
          const pw = await askPassword();
          if (pw === null) {
            this.callbacks.onError?.('Cancelled (password required).');
            this.destroy();
            return;
          }
          const passwordHash = await hashRoomPassword(pw);
          conn.send({ type: 'auth', passwordHash, name: this.myName, deviceId: this.myId });
          return;
        }
        if (msg.type === 'auth-fail') {
          this.callbacks.onError?.(msg.message || 'Incorrect password!');
          this.destroy();
          return;
        }
        if (msg.type === 'welcome') {
          this.welcomeReceived = true;
          this.myLayerQuota = Number(msg.myQuota) || 2;
          this.callbacks.onWelcome?.(msg.snapshot as CollabSnapshot, this.myLayerQuota, msg.peers || []);
          this.callbacks.onPeersChanged?.(msg.peers || []);
          this.callbacks.onStatus?.(`Connected to room ${this.roomCode}`);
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
        if (!this.destroyed) this.callbacks.onStatus?.('Disconnected from artboard host');
      });
      conn.on('error', () => {
        if (!this.destroyed && !this.welcomeReceived) {
          void trySseFallbackJoin('');
        }
      });
    });

    peer.on('error', () => {
      if (!this.destroyed && !this.welcomeReceived) {
        void trySseFallbackJoin('');
      }
    });
  }

  private dispatchRemoteEvent(fromId: string, msg: Record<string, any>): void {
    if (msg.type === 'stroke') this.callbacks.onRemoteStroke?.(fromId, msg.packet as CollabStrokePacket);
    else if (msg.type === 'fill') this.callbacks.onRemoteFill?.(fromId, msg.layerIndex, msg.x, msg.y, msg.color);
    else if (msg.type === 'layer-add') this.callbacks.onRemoteLayerAdd?.(fromId, msg.name, msg.ownerId, msg.ownerName);
    else if (msg.type === 'layer-clear') this.callbacks.onRemoteLayerClear?.(fromId, msg.layerIndex);
    else if (msg.type === '3d-stroke') this.callbacks.onRemote3DSync?.(fromId, msg.payload);
    else if (msg.type === 'cursor') this.callbacks.onRemoteCursor?.(fromId, msg.name || 'Collaborator', Number(msg.x) || 0, Number(msg.y) || 0, msg.color || '#0076fd');
    else if (msg.type === 'chat') this.callbacks.onChatMessage?.(fromId, msg.name || 'Collaborator', String(msg.text || ''), Number(msg.ts) || Date.now());
    else if (msg.type === 'title-update') this.callbacks.onTitleUpdated?.(String(msg.title || 'Shared Artboard'));
  }

  private relayFrom(senderPeerId: string, msg: Record<string, any>): void {
    const out = { ...msg, fromId: msg.fromId || senderPeerId };
    for (const g of this.guests.values()) {
      if (g.authenticated && g.conn.open && g.conn.peer !== senderPeerId) {
        g.conn.send(out);
      }
    }
    if (this.sseGuests.size > 0 && !this.sseGuests.has(senderPeerId)) {
      this.postRoomSse(out);
    }
  }

  public sendEvent(msg: Record<string, any>): void {
    const msgId = this.nextMsgId();
    const packet = { ...msg, fromId: this.myId, msgId };
    this.markSeen(msgId);
    if (this.role === 'host') {
      for (const g of this.guests.values()) {
        if (g.authenticated && g.conn.open) {
          g.conn.send(packet);
        }
      }
      if (this.sseRelayActive || this.sseGuests.size > 0) {
        if (msg.type === 'cursor') {
          const now = Date.now();
          if (now - this.lastSseCursorAt < 180) return;
          this.lastSseCursorAt = now;
        }
        this.postRoomSse(packet);
      }
    } else if (this.hostConn && this.hostConn.open) {
      this.hostConn.send(packet);
    } else if (this.sseRelayActive || this.welcomeReceived) {
      if (msg.type === 'cursor') {
        const now = Date.now();
        if (now - this.lastSseCursorAt < 180) return;
        this.lastSseCursorAt = now;
      }
      this.postRoomSse(packet);
    }
  }

  public requestMoreLayers(requestedMax: number): void {
    if (this.role !== 'guest' || !this.hostConn?.open) return;
    this.hostConn.send({ type: 'req-quota', requestedMax });
  }

  public destroy(): void {
    if (!this.destroyed && this.role === 'guest' && this.sseRelayActive && this.roomCode) {
      this.postRoomSse({
        type: 'sse-leave',
        fromId: this.myId,
        msgId: this.nextMsgId()
      });
    }
    this.destroyed = true;
    if (this.sseFallbackTimer !== null) {
      clearTimeout(this.sseFallbackTimer);
      this.sseFallbackTimer = null;
    }
    try { this.roomEs?.close(); } catch {}
    this.roomEs = null;
    this.sseGuests.clear();
    this.sseRelayActive = false;
    this.welcomeReceived = false;
    this.seenMsgIds.clear();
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
// Global Cross-Device Real-Time Lobby (ntfy.sh HTTPS/SSE + BroadcastChannel)
// ============================================================================
const NTFY_LOBBY_URL = 'https://ntfy.sh/andiarman-sketch-lobby-v1';
const lobbyRooms = new Map<string, OpenRoomListing>();

function pruneStaleRooms(): void {
  const now = Date.now();
  for (const [code, r] of lobbyRooms.entries()) {
    if (now - r.updatedAt > 10 * 60 * 1000) lobbyRooms.delete(code);
  }
}

export function ensureLobbyHostOrAnnounce(listing: OpenRoomListing | null): void {
  if (!listing) return;
  lobbyRooms.set(listing.roomCode, listing);
  try {
    const raw = localStorage.getItem('sketch_collab_lobby_cache');
    const map: Record<string, OpenRoomListing> = raw ? JSON.parse(raw) : {};
    map[listing.roomCode] = listing;
    localStorage.setItem('sketch_collab_lobby_cache', JSON.stringify(map));
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel('sketch-collab-lobby');
      bc.postMessage({ type: 'announce', listing });
      bc.close();
    }
  } catch {}

  // Publish globally over HTTPS so every other device sees it in real time
  const payload = JSON.stringify({ kind: 'room', listing });
  const body =
    payload.length > 3500
      ? JSON.stringify({ kind: 'room', listing: { ...listing, previewDataUrl: undefined } })
      : payload;
  void fetch(NTFY_LOBBY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body
  }).catch(() => {});
}

export function unannounceCollabRoom(roomCode: string): void {
  if (!roomCode) return;
  lobbyRooms.delete(roomCode);
  try {
    const raw = localStorage.getItem('sketch_collab_lobby_cache');
    if (raw) {
      const map = JSON.parse(raw) as Record<string, OpenRoomListing>;
      delete map[roomCode];
      localStorage.setItem('sketch_collab_lobby_cache', JSON.stringify(map));
    }
  } catch {}
  void fetch(NTFY_LOBBY_URL, {
    method: 'POST',
    body: JSON.stringify({ kind: 'close', roomCode })
  }).catch(() => {});
}

function applyLobbyEventJson(rawText: string, target: Map<string, OpenRoomListing>): void {
  try {
    const ev = JSON.parse(rawText);
    const bodyStr = typeof ev.message === 'string' ? ev.message : rawText;
    const msg = JSON.parse(bodyStr);
    if (msg?.kind === 'room' && msg.listing?.roomCode) {
      const r = msg.listing as OpenRoomListing;
      const serverTs = typeof ev.time === 'number' ? ev.time * 1000 : Date.now();
      r.updatedAt = serverTs;
      const prev = target.get(r.roomCode);
      if (!prev || r.updatedAt >= prev.updatedAt) {
        target.set(r.roomCode, r);
      }
    } else if (msg?.kind === 'close' && msg.roomCode) {
      target.delete(msg.roomCode);
    }
  } catch {}
}

export async function fetchOpenCollabRooms(): Promise<OpenRoomListing[]> {
  pruneStaleRooms();
  const collected = new Map<string, OpenRoomListing>(lobbyRooms);
  try {
    const raw = localStorage.getItem('sketch_collab_lobby_cache');
    if (raw) {
      const map = JSON.parse(raw) as Record<string, OpenRoomListing>;
      const now = Date.now();
      for (const [k, r] of Object.entries(map)) {
        if (r && now - r.updatedAt < 90000) collected.set(k, r);
      }
    }
  } catch {}

  try {
    const ctrl = new AbortController();
    const t = window.setTimeout(() => ctrl.abort(), 7000);
    const res = await fetch(`${NTFY_LOBBY_URL}/json?poll=1&since=10m`, {
      cache: 'no-store',
      signal: ctrl.signal
    });
    clearTimeout(t);
    if (res.ok) {
      const text = await res.text();
      for (const line of text.split('\n')) {
        if (line.trim()) applyLobbyEventJson(line, collected);
      }
    }
  } catch {}

  const now = Date.now();
  for (const [code, r] of collected.entries()) {
    if (now - r.updatedAt > 10 * 60 * 1000) collected.delete(code);
  }
  return Array.from(collected.values());
}

export function subscribeOpenCollabRooms(onRooms: (rooms: OpenRoomListing[]) => void): () => void {
  const liveMap = new Map<string, OpenRoomListing>(lobbyRooms);
  let closed = false;
  let es: EventSource | null = null;
  let emitTimer: number | null = null;

  const emitNow = () => {
    if (closed) return;
    const now = Date.now();
    for (const [code, r] of liveMap.entries()) {
      if (now - r.updatedAt > 10 * 60 * 1000) liveMap.delete(code);
    }
    onRooms(Array.from(liveMap.values()));
  };

  const emitDebounced = () => {
    if (closed || emitTimer !== null) return;
    emitTimer = window.setTimeout(() => {
      emitTimer = null;
      emitNow();
    }, 80);
  };

  const pollOnce = () => {
    if (closed) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void fetchOpenCollabRooms().then((initial) => {
      for (const r of initial) {
        const prev = liveMap.get(r.roomCode);
        if (!prev || r.updatedAt >= prev.updatedAt) {
          liveMap.set(r.roomCode, r);
        }
      }
      emitNow();
    });
  };
  pollOnce();
  const pollTimer = window.setInterval(pollOnce, 15000);

  try {
    es = new EventSource(`${NTFY_LOBBY_URL}/sse?since=10m`);
    es.onmessage = (e) => {
      applyLobbyEventJson(e.data, liveMap);
      emitDebounced();
    };
  } catch (err) {
    console.warn('[collab] Lobby SSE unavailable:', err);
  }

  return () => {
    closed = true;
    clearInterval(pollTimer);
    if (emitTimer !== null) clearTimeout(emitTimer);
    try { es?.close(); } catch {}
  };
}
