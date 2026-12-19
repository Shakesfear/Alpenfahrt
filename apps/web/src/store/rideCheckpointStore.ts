export interface RideCheckpointPayload<TSample = unknown> {
  routeId: string;
  routeName: string;
  startedAtUnixMs: number;
  samples: TSample[];
}

const IDB_NAME = 'alpenride-checkpoints';
const IDB_STORE = 'checkpoints';
const CHECKPOINT_KEY = 'active-ride';
const LEGACY_LS_KEY = 'alpenride_unsaved_ride_v1';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveRideCheckpoint<TSample>(
  payload: RideCheckpointPayload<TSample>,
): Promise<void> {
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(payload, CHECKPOINT_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return;
    } catch {
      db.close();
    }
  }
  try {
    localStorage.setItem(LEGACY_LS_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota fallback failures
  }
}

export async function loadRideCheckpoint<TSample>(): Promise<RideCheckpointPayload<TSample> | null> {
  const db = await openDb();
  if (db) {
    try {
      const val = await new Promise<unknown>((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(CHECKPOINT_KEY);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      });
      db.close();
      if (val && isValidCheckpoint<TSample>(val)) return val;
    } catch {
      db.close();
    }
  }
  try {
    const raw = localStorage.getItem(LEGACY_LS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidCheckpoint<TSample>(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function clearRideCheckpoint(): Promise<void> {
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(CHECKPOINT_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore
    } finally {
      db.close();
    }
  }
  try {
    localStorage.removeItem(LEGACY_LS_KEY);
  } catch {
    // ignore
  }
}

function isValidCheckpoint<TSample>(v: unknown): v is RideCheckpointPayload<TSample> {
  if (!v || typeof v !== 'object') return false;
  const obj = v as Record<string, unknown>;
  return (
    typeof obj['routeId'] === 'string' &&
    typeof obj['routeName'] === 'string' &&
    typeof obj['startedAtUnixMs'] === 'number' &&
    Number.isFinite(obj['startedAtUnixMs']) &&
    Array.isArray(obj['samples']) &&
    obj['samples'].length >= 2
  );
}
