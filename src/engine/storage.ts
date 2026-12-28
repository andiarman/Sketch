import type {
  AnimFrameRole,
  AnimPlayMode,
  BlendMode,
  CanvasMode,
  PaperGrainKind,
  VectorStrokeItem
} from './types';

const PRIMARY_DB_NAME = 'notesketch_db';
const LEGACY_DB_NAME = 'notesketch13_db';
const DB_VERSION = 4;
const STORE_NAME = 'sketches';
const DEVICE_ID_KEY = 'sketch_device_id';
const DEVICE_LABEL_KEY = 'sketch_device_label';
const MIGRATED_KEY = 'sketch_device_migrated_v2';
export const DEFAULT_PROJECT_ID = 'artwork-default';

function generateDeviceId(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = 'DEV-';
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 6; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < 6; i++) {
    out += chars[bytes[i] % chars.length];
    if (i === 2) out += '-';
  }
  return out;
}

function detectDeviceLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Redmi Note 13/i.test(ua)) return 'Redmi Note 13';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Macintosh/i.test(ua)) return 'Mac Browser';
  return 'Web Device';
}

export function getOrCreateDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = generateDeviceId();
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return 'DEV-SESSION';
  }
}

export function getDeviceLabel(): string {
  try {
    let label = localStorage.getItem(DEVICE_LABEL_KEY);
    if (!label) {
      label = detectDeviceLabel();
      localStorage.setItem(DEVICE_LABEL_KEY, label);
    }
    return label;
  } catch {
    return detectDeviceLabel();
  }
}

export function setDeviceLabel(label: string): void {
  try {
    const clean = label.trim().slice(0, 32);
    if (clean) localStorage.setItem(DEVICE_LABEL_KEY, clean);
  } catch {
    // ignore storage errors
  }
}

export function getDeviceDbName(): string {
  return PRIMARY_DB_NAME;
}

export async function ensurePersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      let persisted = await navigator.storage.persisted();
      if (!persisted) {
        persisted = await navigator.storage.persist();
      }
      return persisted;
    }
  } catch {}
  return false;
}

export interface SerializedTile {
  key: string;
  blob: Blob;
}

export interface SerializedLayer {
  id: string;
  name: string;
  ownerId?: string;
  ownerName?: string;
  visible: boolean;
  alphaLock?: boolean;
  clippingMask?: boolean;
  isReference?: boolean;
  frameHold?: number;
  animRole?: AnimFrameRole;
  opacity: number;
  blendMode: BlendMode;
  vectors?: VectorStrokeItem[];
  tiles: SerializedTile[];
}

export interface CollabMeta {
  isShared: boolean;
  role: 'host' | 'guest';
  roomCode: string;
  hasPassword: boolean;
  passwordHash?: string;
  maxLayersPerGuest: number;
  maxCollaborators: number;
}

export interface SavedSketchPayload {
  id: string;
  title: string;
  updatedAt: number;
  backgroundColor: string;
  activeIndex: number;
  canvasMode?: CanvasMode;
  canvasWidth?: number;
  canvasHeight?: number;
  fps?: number;
  animPlayMode?: AnimPlayMode;
  paperGrain?: PaperGrainKind;
  paperGrainStrength?: number;
  collabMeta?: CollabMeta;
  thumbnailBlob?: Blob;
  layers: SerializedLayer[];
}

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openRawDB(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        if (name === PRIMARY_DB_NAME) cachedDbPromise = null;
      };
      db.onclose = () => {
        if (name === PRIMARY_DB_NAME) cachedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB blocked by another open tab'));
  });
}

let migrationPromise: Promise<void> | null = null;

async function readAllFromDbName(dbName: string): Promise<SavedSketchPayload[]> {
  try {
    const legacyDb = await openRawDB(dbName);
    const items = await new Promise<SavedSketchPayload[]>((resolve) => {
      if (!legacyDb.objectStoreNames.contains(STORE_NAME)) {
        resolve([]);
        return;
      }
      const tx = legacyDb.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as SavedSketchPayload[]) ?? []);
      req.onerror = () => resolve([]);
    });
    legacyDb.close();
    return items;
  } catch {
    return [];
  }
}

async function migrateLegacyIfNeeded(primaryDb: IDBDatabase): Promise<void> {
  const runMigration = async () => {
    try {
      void ensurePersistentStorage();
      if (localStorage.getItem(MIGRATED_KEY) === '1') return;

      const candidateNames = new Set<string>([LEGACY_DB_NAME]);
      const devId = localStorage.getItem(DEVICE_ID_KEY);
      if (devId) candidateNames.add(`${LEGACY_DB_NAME}_${devId}`);

      if (typeof indexedDB.databases === 'function') {
        try {
          const dbs = await indexedDB.databases();
          for (const info of dbs) {
            if (info.name && info.name.startsWith(LEGACY_DB_NAME)) {
              candidateNames.add(info.name);
            }
          }
        } catch (err) {
          console.warn('[storage] indexedDB.databases() unavailable:', err);
        }
      }

      const existing = new Map<string, SavedSketchPayload>();
      for (const name of candidateNames) {
        const rows = await readAllFromDbName(name);
        for (const item of rows) {
          const prev = existing.get(item.id);
          if (!prev || item.updatedAt > prev.updatedAt) {
            existing.set(item.id, item);
          }
        }
      }

      let migrationOk = true;
      if (existing.size > 0) {
        migrationOk = await new Promise<boolean>((resolve) => {
          const tx = primaryDb.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          for (const item of existing.values()) {
            const getReq = store.get(item.id);
            getReq.onsuccess = () => {
              const cur = getReq.result as SavedSketchPayload | undefined;
              if (!cur || item.updatedAt > cur.updatedAt) {
                store.put(item);
              }
            };
          }
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        });
      }
      if (migrationOk) {
        localStorage.setItem(MIGRATED_KEY, '1');
      }
    } catch (err) {
      console.warn('[storage] Legacy migration skipped:', err);
    }
  };

  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    await navigator.locks.request('sketch-legacy-migration', runMigration);
  } else {
    await runMigration();
  }
}

async function openDB(): Promise<IDBDatabase> {
  if (!cachedDbPromise) {
    cachedDbPromise = (async () => {
      const db = await openRawDB(PRIMARY_DB_NAME);
      if (!migrationPromise) {
        migrationPromise = migrateLegacyIfNeeded(db);
      }
      await migrationPromise;
      return db;
    })().catch((err) => {
      cachedDbPromise = null;
      throw err;
    });
  }
  return cachedDbPromise;
}

export async function getStorageQuotaInfo(): Promise<{ usedMB: number; quotaMB: number; percent: number } | null> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      const usage = est.usage ?? 0;
      const quota = est.quota ?? 0;
      if (quota > 0) {
        return {
          usedMB: Math.round((usage / (1024 * 1024)) * 10) / 10,
          quotaMB: Math.round((quota / (1024 * 1024)) * 10) / 10,
          percent: Math.min(100, Math.round((usage / quota) * 1000) / 10)
        };
      }
    }
  } catch {}
  return null;
}

export async function saveSketchToDB(payload: SavedSketchPayload): Promise<void> {
  const write = async () => {
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(payload);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
      tx.onabort = () =>
        reject(tx.error ?? new DOMException('Storage quota exceeded or aborted', 'QuotaExceededError'));
    });
  };
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(`sketch-project-${payload.id}`, write);
  }
  return write();
}

export async function loadSketchFromDB(id = DEFAULT_PROJECT_ID): Promise<SavedSketchPayload | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve((req.result as SavedSketchPayload) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function listSketchesFromDB(): Promise<SavedSketchPayload[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).openCursor();
    const list: SavedSketchPayload[] = [];
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const val = cursor.value as SavedSketchPayload;
        // Strip heavy tile blobs & vectors so gallery listing stays lightweight on 6GB mobile
        list.push({
          ...val,
          layers: (val.layers ?? []).map((l) => ({
            ...l,
            vectors: undefined,
            tiles: []
          }))
        });
        cursor.continue();
      } else {
        list.sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(list);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteSketchFromDB(id: string): Promise<void> {
  const remove = async () => {
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete aborted'));
    });
  };
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(`sketch-project-${id}`, remove);
  }
  return remove();
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Gagal mengompres tile'));
    }, 'image/webp', 0.92);
  });
}

export function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}
