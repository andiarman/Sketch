import type { BlendMode, VectorStrokeItem } from './types';

const DB_NAME = 'notesketch13_db';
const DB_VERSION = 4;
const STORE_NAME = 'sketches';
export const DEFAULT_PROJECT_ID = 'artwork-default';

export interface SerializedTile {
  key: string;
  blob: Blob;
}

export interface SerializedLayer {
  id: string;
  name: string;
  visible: boolean;
  alphaLock?: boolean;
  opacity: number;
  blendMode: BlendMode;
  vectors?: VectorStrokeItem[];
  tiles: SerializedTile[];
}

export interface SavedSketchPayload {
  id: string;
  title: string;
  updatedAt: number;
  backgroundColor: string;
  activeIndex: number;
  thumbnailBlob?: Blob;
  layers: SerializedLayer[];
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveSketchToDB(payload: SavedSketchPayload): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(payload);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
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
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const list = (req.result as SavedSketchPayload[]) ?? [];
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteSketchFromDB(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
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
