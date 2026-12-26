const DB_NAME = "tdrive-offline-v1";
const STORE_NAME = "files";

export interface OfflineCachedEntry {
  fileId: string;
  filename: string;
  mimeType: string;
  size: number;
  cachedAt: string;
  blob: Blob;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "fileId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveOfflineFile(
  fileId: string,
  filename: string,
  mimeType: string,
  blob: Blob
): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const entry: OfflineCachedEntry = {
      fileId,
      filename,
      mimeType,
      size: blob.size,
      cachedAt: new Date().toISOString(),
      blob,
    };
    store.put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getOfflineFileEntry(
  fileId: string
): Promise<OfflineCachedEntry | null> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(fileId);
    req.onsuccess = () => resolve((req.result as OfflineCachedEntry | undefined) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function removeOfflineFile(fileId: string): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(fileId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listOfflineEntries(): Promise<
  Array<{ fileId: string; filename: string; size: number; cachedAt: string }>
> {
  if (typeof indexedDB === "undefined") return [];
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const all = (req.result as OfflineCachedEntry[]) || [];
      resolve(
        all.map((e) => ({
          fileId: e.fileId,
          filename: e.filename,
          size: e.size,
          cachedAt: e.cachedAt,
        }))
      );
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearOfflineCache(): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
