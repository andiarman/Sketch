import Peer, { type DataConnection } from 'peerjs';
import {
  getDeviceLabel,
  getOrCreateDeviceId,
  saveSketchToDB,
  type SavedSketchPayload,
  type SerializedLayer
} from './storage';
import type { AnimFrameRole, AnimPlayMode, BlendMode, CanvasMode, VectorStrokeItem } from './types';

const PEER_PREFIX = 'andiarman-sketch-xfer-';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CHUNK_SIZE = 49152; // 48 KB per WebRTC DataChannel frame
const BUNDLE_MAGIC = 'SKPK1';

interface ManifestTile {
  key: string;
  mime: string;
  size: number;
}

interface ManifestLayer {
  id: string;
  name: string;
  visible: boolean;
  alphaLock?: boolean;
  clippingMask?: boolean;
  isReference?: boolean;
  frameHold?: number;
  animRole?: AnimFrameRole;
  opacity: number;
  blendMode: BlendMode;
  vectors?: VectorStrokeItem[];
  tiles: ManifestTile[];
}

interface BundleManifest {
  magic: string;
  title: string;
  updatedAt: number;
  backgroundColor: string;
  activeIndex: number;
  canvasMode?: CanvasMode;
  canvasWidth?: number;
  canvasHeight?: number;
  fps?: number;
  animPlayMode?: AnimPlayMode;
  senderDevice: string;
  senderDeviceId: string;
  thumbnailMime: string | null;
  thumbnailSize: number;
  layers: ManifestLayer[];
}

export interface TransferCallbacks {
  onStatus?: (message: string) => void;
  onProgress?: (percent: number, message: string) => void;
  onComplete?: (project: SavedSketchPayload) => void;
  onError?: (errorMessage: string) => void;
}

export interface SenderSessionHandle {
  code: string;
  destroy: () => void;
}

export function generateTransferCode(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 6; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeTransferCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

/**
 * Packs a SavedSketchPayload (including all layers, vectors, and tile Blobs)
 * into a single binary buffer: [4-byte headerLen][UTF-8 manifest JSON][raw blob bytes].
 */
export async function encodeSketchBundle(payload: SavedSketchPayload): Promise<Uint8Array> {
  const blobBuffers: Uint8Array[] = [];
  let thumbMime: string | null = null;
  let thumbSize = 0;

  if (payload.thumbnailBlob) {
    const buf = new Uint8Array(await payload.thumbnailBlob.arrayBuffer());
    thumbMime = payload.thumbnailBlob.type || 'image/webp';
    thumbSize = buf.byteLength;
    blobBuffers.push(buf);
  }

  const manifestLayers: ManifestLayer[] = [];
  for (const layer of payload.layers) {
    const manifestTiles: ManifestTile[] = [];
    for (const tile of layer.tiles) {
      const buf = new Uint8Array(await tile.blob.arrayBuffer());
      manifestTiles.push({
        key: tile.key,
        mime: tile.blob.type || 'image/webp',
        size: buf.byteLength
      });
      blobBuffers.push(buf);
    }
    manifestLayers.push({
      id: layer.id,
      name: layer.name,
      visible: layer.visible,
      alphaLock: layer.alphaLock,
      clippingMask: layer.clippingMask,
      isReference: layer.isReference,
      frameHold: layer.frameHold,
      animRole: layer.animRole,
      opacity: layer.opacity,
      blendMode: layer.blendMode,
      vectors: layer.vectors,
      tiles: manifestTiles
    });
  }

  const manifest: BundleManifest = {
    magic: BUNDLE_MAGIC,
    title: payload.title,
    updatedAt: payload.updatedAt,
    backgroundColor: payload.backgroundColor,
    activeIndex: payload.activeIndex,
    canvasMode: payload.canvasMode,
    canvasWidth: payload.canvasWidth,
    canvasHeight: payload.canvasHeight,
    fps: payload.fps,
    animPlayMode: payload.animPlayMode,
    senderDevice: getDeviceLabel(),
    senderDeviceId: getOrCreateDeviceId(),
    thumbnailMime: thumbMime,
    thumbnailSize: thumbSize,
    layers: manifestLayers
  };

  const headerBytes = new TextEncoder().encode(JSON.stringify(manifest));
  let totalPayloadBytes = 0;
  for (const b of blobBuffers) totalPayloadBytes += b.byteLength;

  const out = new Uint8Array(4 + headerBytes.byteLength + totalPayloadBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, headerBytes.byteLength, false);
  out.set(headerBytes, 4);

  let offset = 4 + headerBytes.byteLength;
  for (const b of blobBuffers) {
    out.set(b, offset);
    offset += b.byteLength;
  }
  return out;
}

/**
 * Reconstructs a full SavedSketchPayload with all layers and tile Blobs
 * from a binary bundle received from another device.
 */
export function decodeSketchBundle(bundle: Uint8Array): {
  payload: SavedSketchPayload;
  senderDevice: string;
} {
  if (bundle.byteLength < 8) {
    throw new Error('Paket canvas tidak valid.');
  }
  const view = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength);
  const headerLen = view.getUint32(0, false);
  if (4 + headerLen > bundle.byteLength) {
    throw new Error('Header paket canvas rusak.');
  }

  const headerJson = new TextDecoder().decode(bundle.subarray(4, 4 + headerLen));
  const manifest = JSON.parse(headerJson) as BundleManifest;
  if (manifest.magic !== BUNDLE_MAGIC) {
    throw new Error('Format paket canvas tidak dikenali.');
  }

  let offset = 4 + headerLen;
  let thumbnailBlob: Blob | undefined;
  if (manifest.thumbnailSize > 0) {
    const slice = bundle.slice(offset, offset + manifest.thumbnailSize);
    thumbnailBlob = new Blob([slice], { type: manifest.thumbnailMime || 'image/webp' });
    offset += manifest.thumbnailSize;
  }

  const layers: SerializedLayer[] = manifest.layers.map((ml) => {
    const tiles = ml.tiles.map((mt) => {
      const slice = bundle.slice(offset, offset + mt.size);
      offset += mt.size;
      return {
        key: mt.key,
        blob: new Blob([slice], { type: mt.mime || 'image/webp' })
      };
    });
    return {
      id: ml.id,
      name: ml.name,
      visible: ml.visible,
      alphaLock: ml.alphaLock,
      clippingMask: ml.clippingMask,
      isReference: ml.isReference,
      frameHold: ml.frameHold,
      animRole: ml.animRole,
      opacity: ml.opacity,
      blendMode: ml.blendMode,
      vectors: ml.vectors,
      tiles
    };
  });

  const payload: SavedSketchPayload = {
    id: `artwork-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: manifest.title || 'Artwork Transfer',
    updatedAt: Date.now(),
    backgroundColor: manifest.backgroundColor || '#ffffff',
    activeIndex: Math.min(manifest.activeIndex ?? 0, Math.max(0, layers.length - 1)),
    canvasMode: manifest.canvasMode,
    canvasWidth: manifest.canvasWidth,
    canvasHeight: manifest.canvasHeight,
    fps: manifest.fps,
    animPlayMode: manifest.animPlayMode,
    thumbnailBlob,
    layers
  };

  return { payload, senderDevice: manifest.senderDevice || 'Device Lain' };
}

export async function exportSketchPackBlob(payload: SavedSketchPayload): Promise<Blob> {
  const bytes = await encodeSketchBundle(payload);
  return new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' });
}

export async function importSketchPackBlob(blob: Blob): Promise<SavedSketchPayload> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const { payload } = decodeSketchBundle(bytes);
  await saveSketchToDB(payload);
  return payload;
}

/**
 * Starts a P2P WebRTC sender session bound exclusively to a generated 6-char unique code.
 * Only a receiver presenting the matching code can authenticate and download the project.
 */
export function startSenderSession(
  payload: SavedSketchPayload,
  callbacks: TransferCallbacks
): SenderSessionHandle {
  const code = generateTransferCode();
  const peer = new Peer(`${PEER_PREFIX}${code}`, {
    debug: 0
  });

  let activeConn: DataConnection | null = null;
  let locked = false;
  let destroyed = false;

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    try {
      activeConn?.close();
    } catch {
      // ignore
    }
    try {
      peer.destroy();
    } catch {
      // ignore
    }
  };

  peer.on('open', () => {
    if (destroyed) return;
    callbacks.onStatus?.(`Kode unik ${code} aktif. Menunggu device penerima...`);
  });

  peer.on('connection', (conn) => {
    if (destroyed || locked) {
      conn.close();
      return;
    }

    let authed = false;
    conn.on('data', async (raw: unknown) => {
      if (destroyed) return;
      const msg = raw as { type?: string; code?: string };

      if (!authed) {
        if (msg?.type === 'AUTH' && normalizeTransferCode(msg.code || '') === code) {
          authed = true;
          locked = true;
          activeConn = conn;
          callbacks.onProgress?.(2, 'Device terhubung! Menyiapkan seluruh layer...');
          try {
            const bundle = await encodeSketchBundle(payload);
            const totalChunks = Math.max(1, Math.ceil(bundle.byteLength / CHUNK_SIZE));
            conn.send({
              type: 'META',
              totalChunks,
              totalBytes: bundle.byteLength,
              title: payload.title,
              layerCount: payload.layers.length
            });

            for (let i = 0; i < totalChunks; i++) {
              if (destroyed) return;
              // WebRTC SCTP backpressure guard: pause if bufferedAmount exceeds 512 KB
              const dc = (conn as unknown as { dataChannel?: RTCDataChannel }).dataChannel;
              if (dc && dc.bufferedAmount > 512 * 1024) {
                await new Promise<void>((res) => setTimeout(res, 12));
              }
              const start = i * CHUNK_SIZE;
              const end = Math.min(bundle.byteLength, start + CHUNK_SIZE);
              const slice = bundle.slice(start, end);
              conn.send({
                type: 'CHUNK',
                index: i,
                data: slice.buffer
              });
              const pct = Math.min(98, Math.round(((i + 1) / totalChunks) * 95) + 3);
              callbacks.onProgress?.(
                pct,
                `Mengirim "${payload.title}" (${payload.layers.length} layer)... ${pct}%`
              );
              // Yield briefly every 8 chunks so UI & DataChannel buffer stay responsive
              if (i % 8 === 7) {
                await new Promise((r) => setTimeout(r, 12));
              }
            }
          } catch (err) {
            callbacks.onError?.(
              err instanceof Error ? err.message : 'Gagal menyiapkan paket canvas.'
            );
            destroy();
          }
        } else {
          conn.send({ type: 'AUTH_FAIL' });
          conn.close();
        }
        return;
      }

      if (msg?.type === 'ACK_DONE') {
        callbacks.onProgress?.(100, 'Transfer selesai! Seluruh layer berhasil diterima.');
        callbacks.onComplete?.(payload);
        setTimeout(destroy, 400);
      }
    });

    conn.on('error', () => {
      if (!destroyed && authed) {
        callbacks.onError?.('Koneksi terputus saat mengirim canvas.');
        destroy();
      }
    });
  });

  peer.on('error', (err) => {
    if (destroyed) return;
    callbacks.onError?.(`Koneksi P2P gagal: ${err.message || err.type}`);
    destroy();
  });

  return { code, destroy };
}

/**
 * Connects to a sender device using its 6-character unique code, receives all chunks,
 * reconstructs every layer and tile Blob, and saves the project to this device's IndexedDB.
 */
export function connectAndReceiveProject(
  rawCode: string,
  callbacks: TransferCallbacks
): () => void {
  const code = normalizeTransferCode(rawCode);
  if (code.length !== 6) {
    callbacks.onError?.('Kode unik harus 6 karakter.');
    return () => {};
  }

  const peer = new Peer({ debug: 0 });
  let destroyed = false;
  let completed = false;
  let totalChunks = 0;
  let totalBytes = 0;
  let receivedCount = 0;
  let chunks: Uint8Array[] = [];
  let title = 'Canvas';
  let layerCount = 0;

  const timeoutId = window.setTimeout(() => {
    if (!completed && !destroyed) {
      callbacks.onError?.(
        `Kode "${code}" tidak merespons. Pastikan device pengirim masih membuka modal Kirim.`
      );
      cleanup();
    }
  }, 25000);

  const cleanup = () => {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timeoutId);
    try {
      peer.destroy();
    } catch {
      // ignore
    }
  };

  peer.on('open', () => {
    if (destroyed) return;
    callbacks.onStatus?.(`Menghubungkan ke kode ${code}...`);
    const conn = peer.connect(`${PEER_PREFIX}${code}`, {
      reliable: true,
      serialization: 'binary'
    });

    conn.on('open', () => {
      if (destroyed) return;
      callbacks.onProgress?.(3, 'Terkoneksi! Memverifikasi kode unik...');
      conn.send({ type: 'AUTH', code });
    });

    conn.on('data', async (raw: unknown) => {
      if (destroyed) return;
      const msg = raw as {
        type?: string;
        totalChunks?: number;
        totalBytes?: number;
        title?: string;
        layerCount?: number;
        index?: number;
        data?: ArrayBuffer | Uint8Array;
      };

      if (msg?.type === 'AUTH_FAIL') {
        callbacks.onError?.('Kode unik ditolak oleh device pengirim.');
        cleanup();
        return;
      }

      if (msg?.type === 'META') {
        totalChunks = msg.totalChunks || 0;
        totalBytes = msg.totalBytes || 0;
        title = msg.title || 'Canvas';
        layerCount = msg.layerCount || 1;
        chunks = new Array(totalChunks);
        receivedCount = 0;
        callbacks.onProgress?.(5, `Menerima "${title}" (${layerCount} layer)...`);
        return;
      }

      if (msg?.type === 'CHUNK' && typeof msg.index === 'number' && msg.data) {
        const arr = msg.data instanceof Uint8Array ? msg.data : new Uint8Array(msg.data);
        if (!chunks[msg.index]) {
          chunks[msg.index] = arr;
          receivedCount++;
        }
        const pct = Math.min(97, Math.round((receivedCount / Math.max(1, totalChunks)) * 90) + 5);
        callbacks.onProgress?.(
          pct,
          `Menerima "${title}" (${layerCount} layer)... ${pct}%`
        );

        if (receivedCount === totalChunks && totalChunks > 0) {
          try {
            callbacks.onProgress?.(98, 'Menyusun layer & menyimpan ke device ini...');
            const full = new Uint8Array(totalBytes);
            let offset = 0;
            for (const c of chunks) {
              full.set(c, offset);
              offset += c.byteLength;
            }
            const { payload, senderDevice } = decodeSketchBundle(full);
            await saveSketchToDB(payload);
            completed = true;
            conn.send({ type: 'ACK_DONE' });
            callbacks.onProgress?.(
              100,
              `Berhasil! "${payload.title}" (${payload.layers.length} layer dari ${senderDevice}) tersimpan.`
            );
            callbacks.onComplete?.(payload);
            setTimeout(cleanup, 400);
          } catch (err) {
            callbacks.onError?.(
              err instanceof Error ? err.message : 'Gagal menyimpan canvas yang diterima.'
            );
            cleanup();
          }
        }
      }
    });

    conn.on('error', () => {
      if (!completed && !destroyed) {
        callbacks.onError?.('Gagal terhubung ke device pengirim.');
        cleanup();
      }
    });
  });

  peer.on('error', (err) => {
    if (!completed && !destroyed) {
      callbacks.onError?.(`Koneksi gagal: ${err.message || err.type}`);
      cleanup();
    }
  });

  return cleanup;
}
