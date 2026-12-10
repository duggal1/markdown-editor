import { needsBackupRecovery, explicitBackupRecovery, missingBackupEntries, canRecoverBackupEntry, queueBackup, queueBackupDeletion, restoreBackup } from './backup';
import { startupRecoveryMode } from './startupRecovery';
import { evictLocalRecovery, safeLocalSet } from './safeStorage';
import { restoreDocument } from './document';
import { sameEmptyDraft } from './emptyDraft';
import type { AccentTheme } from './accentTheme';

export type Theme = 'light' | 'dark';
export type Mode = 'write' | 'split' | 'preview';
export type Workspace = { id: string; name: string; createdAt: number };
export type Folder = { id: string; workspaceId: string; name: string; createdAt: number };
export type FlowDocument = {
  id: string; workspaceId: string; folderId?: string; parentId?: string; title: string; titleAuto: boolean;
  markdown: string; createdAt: number; updatedAt: number;
  plannerKind?: 'todo' | 'memory';
  pinnedAt?: number;
  fileName?: string; fileType?: 'text' | 'image' | 'binary'; language?: string; asset?: Blob;
};
export type Preferences = {
  theme: Theme; accentTheme?: AccentTheme; mode: Mode; sidebarOpen: boolean;
  diagramStyle?: 'sketch' | 'clean'; htmlRuntimeControls?: boolean; htmlToolkitEnabled?: boolean; htmlFollowLight?: boolean;
  activeWorkspaceId: string; activeDocumentId: string; recentIds: string[];
  expandedWorkspaceIds?: string[];
  splitPercent?: number;
};

const DATABASE = 'flow.workspace.v1';
const PREFS = 'flow.preferences.v1';
const RECOVERY = 'flow.last-edit.v1';
const RECOVERY_ID = 'flow.last-edit.id.v1';
const RECOVERY_PREFIX = 'flow.recovery.document.v2.';
const FALLBACK = 'flow.document.';
let dbPromise: Promise<IDBDatabase> | undefined;
// Identity, not timestamps: an edited/recovered copy must be committed again.
const committedDocuments = new WeakSet<object>();
export function isLocallyCommitted(doc: FlowDocument): boolean {
  return committedDocuments.has(doc);
}

export function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2);
}
let persistRequested = false;
function database(): Promise<IDBDatabase> {
  if (!dbPromise) dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 2);
    // Bounded open: a blocked upgrade must fail into the recovery paths
    // instead of leaving the boot shell spinning with no deadline at all.
    // Handlers are assigned before the timer is armed, and timer calls are
    // guarded, so an exotic host without timers still opens normally.
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const disarm = () => { if (timer !== undefined) { try { globalThis.clearTimeout(timer); } catch { /* No timers in host. */ } } };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('documents')) db.createObjectStore('documents', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('workspaces')) db.createObjectStore('workspaces', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('folders')) db.createObjectStore('folders', { keyPath: 'id' });
    };
    request.onsuccess = () => {
      if (settled) { try { request.result.close(); } catch { /* Already replaced by a retry. */ } return; }
      settled = true;
      disarm();
      resolve(request.result);
      // Ask the browser to exempt the workspace from best-effort eviction
      // (Safari otherwise deletes IndexedDB under storage pressure). Once.
      if (!persistRequested) {
        persistRequested = true;
        try { void navigator.storage?.persist?.().catch(() => { /* Dismissed or unsupported. */ }); } catch { /* Optional. */ }
      }
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      disarm();
      reject(request.error || Error('IndexedDB unavailable'));
    };
    request.onblocked = () => {
      // Another tab holds an older version open during an upgrade. Keep the
      // bounded wait below as the deadline instead of rejecting instantly.
    };
    try {
      timer = globalThis.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(Error('Document database is taking too long to open'));
      }, 15_000);
    } catch { /* No timers in host: open remains unbounded but functional. */ }
  }).catch(error => { dbPromise = undefined; throw error; });
  return dbPromise!;
}
type WorkspaceSnapshot = { workspaces: Workspace[]; folders: Folder[]; documents: FlowDocument[]; recoverMissing?: boolean };
/** All three stores are read from one consistent IndexedDB transaction. */
async function readWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['workspaces', 'folders', 'documents'], 'readonly');
    const workspaces = tx.objectStore('workspaces').getAll();
    const folders = tx.objectStore('folders').getAll();
    // Bound each structured-clone response rather than materializing a second
    // giant browser-side array of document bodies in one getAll request.
    const store = tx.objectStore('documents');
    const documents: FlowDocument[] = [];
    const batchSize = 16;
    const readBatch = (after?: IDBValidKey) => {
      const request = store.getAll(after === undefined ? undefined : IDBKeyRange.lowerBound(after, true), batchSize);
      request.onsuccess = () => {
        const batch = request.result as FlowDocument[];
        for (const doc of batch) { documents.push(doc); committedDocuments.add(doc); }
        if (batch.length === batchSize) readBatch(batch[batch.length - 1].id);
      };
    };
    readBatch();
    tx.oncomplete = () => {
      resolve({ workspaces: workspaces.result, folders: folders.result, documents });
    };
    tx.onerror = () => reject(tx.error || Error('Workspace read failed'));
    tx.onabort = () => reject(tx.error || Error('Workspace read aborted'));
  });
}
async function put(store: 'documents' | 'workspaces' | 'folders', value: FlowDocument | Workspace | Folder): Promise<void> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = () => {
      if (store === 'documents') committedDocuments.add(value);
      resolve();
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
async function remove(store: 'documents' | 'workspaces' | 'folders', id: string): Promise<void> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
function readJson<T>(key: string): T | null {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) as T : null;
  } catch { return null; }
}
export function readPrefs(): Partial<Preferences> {
  return readJson<Partial<Preferences>>(PREFS) || {};
}
export function savePrefs(prefs: Preferences): void {
  // Preferences carry the active document/workspace pointers that make the
  // fast first-paint boot path possible; never let a full quota silently
  // strand them (evict redundant recovery copies and retry once).
  safeLocalSet(PREFS, JSON.stringify(prefs));
}
function newestDocument(...candidates: (FlowDocument | null)[]): FlowDocument | null {
  return candidates.reduce<FlowDocument | null>((best, candidate) =>
    candidate && (!best || candidate.updatedAt > best.updatedAt) ? candidate : best, null);
}
function readRecoveryFor(id: string): FlowDocument | null {
  const current = readJson<FlowDocument>(RECOVERY_PREFIX + id);
  const legacy = readJson<FlowDocument>(RECOVERY);
  return newestDocument(current, legacy?.id === id ? legacy : null);
}
// Newest recovery revision written this session, per document. Avoids parsing
// the previous snapshot (up to 240 KB of JSON) on every autosave; only the
// first save for a document in a tab checks storage for a newer copy left by
// another tab or a crashed previous session.
const recoveryWatermarks = new Map<string, number>();
export function saveRecovery(doc: FlowDocument): void {
  // Large sources use the asynchronous primary IndexedDB commit. Never stringify
  // megabytes on the UI thread just to write a redundant emergency snapshot.
  if (doc.markdown.length > 240_000 || doc.asset) return;
  const watermark = recoveryWatermarks.get(doc.id);
  if (watermark !== undefined && watermark >= doc.updatedAt) return;
  try {
    if (watermark === undefined) {
      const previous = readRecoveryFor(doc.id);
      if (previous && previous.updatedAt > doc.updatedAt) {
        recoveryWatermarks.set(doc.id, previous.updatedAt);
        return;
      }
    }
    const key = RECOVERY_PREFIX + doc.id;
    try {
      localStorage.setItem(key, JSON.stringify(doc));
    } catch {
      // Quota full: other documents' recovery copies are redundant with
      // IndexedDB. Evict them (keeping this one) and retry once.
      evictLocalRecovery(key);
      localStorage.setItem(key, JSON.stringify(doc));
    }
    recoveryWatermarks.set(doc.id, doc.updatedAt);
  } catch { /* IndexedDB remains primary. */ }
}
export function clearRecovery(id: string, throughUpdatedAt = Infinity): void {
  if (throughUpdatedAt === Infinity) recoveryWatermarks.delete(id);
  try {
    const current = readJson<FlowDocument>(RECOVERY_PREFIX + id);
    if (current && current.updatedAt <= throughUpdatedAt) localStorage.removeItem(RECOVERY_PREFIX + id);
    const marker = localStorage.getItem(RECOVERY_ID);
    if (marker && marker !== id) return;
    const legacy = readJson<FlowDocument>(RECOVERY);
    if (legacy?.id === id && legacy.updatedAt <= throughUpdatedAt) {
      localStorage.removeItem(RECOVERY);
      localStorage.removeItem(RECOVERY_ID);
    }
  } catch { /* no-op */ }
}
/** Read the newest available revision without loading all workspace contents. */
export async function loadDoc(id: string): Promise<FlowDocument | null> {
  let stored: FlowDocument | null = null;
  try {
    const db = await database();
    stored = await new Promise<FlowDocument | null>((resolve, reject) => {
      const request = db.transaction('documents', 'readonly').objectStore('documents').get(id);
      request.onsuccess = () => resolve((request.result as FlowDocument | undefined) || null);
      request.onerror = () => reject(request.error);
    });
  } catch { /* Emergency fallback after an IndexedDB failure. */ }
  if (stored) committedDocuments.add(stored);
  return newestDocument(stored, readJson<FlowDocument>(FALLBACK + id), readRecoveryFor(id));
}

export async function saveDoc(doc: FlowDocument): Promise<void> {
  try {
    await put('documents', doc);
    // A successful primary commit supersedes any older emergency fallback.
    try {
      const fallback = readJson<FlowDocument>(FALLBACK + doc.id);
      if (!fallback || fallback.updatedAt <= doc.updatedAt) localStorage.removeItem(FALLBACK + doc.id);
    } catch { /* IndexedDB is authoritative. */ }
  }
  catch (error) {
    if (doc.asset) throw error; // Browser storage cannot safely JSON-serialize file data.
    try { localStorage.setItem(FALLBACK + doc.id, JSON.stringify(doc)); }
    catch { throw error; }
  }
  queueBackup('documents', doc);
}
export async function saveWorkspace(ws: Workspace): Promise<void> {
  await put('workspaces', ws);
  queueBackup('workspaces', ws);
}
export async function saveFolder(folder: Folder): Promise<void> {
  await put('folders', folder);
  queueBackup('folders', folder);
}
export async function removeFolder(id: string): Promise<void> {
  await remove('folders', id);
  queueBackupDeletion('folders', id);
}
export async function removeDoc(id: string): Promise<void> {
  await remove('documents', id);
  try { localStorage.removeItem(FALLBACK + id); } catch { /* no-op */ }
  clearRecovery(id);
  queueBackupDeletion('documents', id);
}
/** Compare and delete inside one transaction, so an independently saved edit
 * cannot be silently removed by an obsolete automatic-cleanup timer. */
export async function removeEmptyDraft(expected: FlowDocument): Promise<boolean> {
  const id = expected.id;
  if (readPrefs().activeDocumentId === id || readJson<FlowDocument>(FALLBACK + id) ||
    readRecoveryFor(id)) return false;
  const db = await database();
  const removed = await new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction('documents', 'readwrite');
    const docs = tx.objectStore('documents');
    let deleted = false;
    const request = docs.get(id);
    request.onsuccess = () => {
      const current = request.result as FlowDocument | undefined;
      if (!current || !sameEmptyDraft(current, expected) || readPrefs().activeDocumentId === id) return;
      // Also protect a subpage created in another tab after the UI snapshot.
      const cursor = docs.openCursor();
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (entry) {
          if ((entry.value as FlowDocument).parentId === id) return;
          entry.continue();
        } else if (readPrefs().activeDocumentId !== id && !readJson<FlowDocument>(FALLBACK + id) &&
          !readRecoveryFor(id)) {
          docs.delete(id);
          deleted = true;
        }
      };
    };
    tx.oncomplete = () => resolve(deleted);
    tx.onerror = () => reject(tx.error || Error('Draft cleanup failed'));
    tx.onabort = () => reject(tx.error || Error('Draft cleanup aborted'));
  });
  if (removed) queueBackupDeletion('documents', id);
  return removed;
}
export async function removeWorkspace(id: string): Promise<void> {
  await remove('workspaces', id);
  queueBackupDeletion('workspaces', id);
}

/** Delete an entire workspace atomically in one IndexedDB transaction.
 * Sequential per-file transactions were extremely slow for large workspaces
 * and could leave half a workspace deleted after an error.
 */
export async function removeWorkspaceTree(
  workspaceId: string, documentIds: string[], folderIds: string[],
): Promise<void> {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['documents', 'folders', 'workspaces'], 'readwrite');
    const docs = tx.objectStore('documents');
    const dirs = tx.objectStore('folders');
    for (const id of documentIds) docs.delete(id);
    for (const id of folderIds) dirs.delete(id);
    tx.objectStore('workspaces').delete(workspaceId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || Error('Workspace deletion failed'));
    tx.onabort = () => reject(tx.error || Error('Workspace deletion was rolled back'));
  });
  for (const id of documentIds) {
    try { localStorage.removeItem(FALLBACK + id); } catch { /* IndexedDB is primary. */ }
    clearRecovery(id);
    queueBackupDeletion('documents', id);
  }
  for (const id of folderIds) queueBackupDeletion('folders', id);
  queueBackupDeletion('workspaces', workspaceId);
}

/**
 * Fast, read-only launch snapshot. The active page is authoritative IndexedDB
 * data (or its newer emergency revision), not a cached or empty placeholder.
 * No other document body is read. Full recovery remains the fallback when the
 * selected document or its owning workspace is unavailable.
 */
let workspaceHead: Promise<WorkspaceSnapshot | null> | undefined;
export function loadWorkspaceHead(): Promise<WorkspaceSnapshot | null> {
  if (!workspaceHead) workspaceHead = readWorkspaceHead().finally(() => { workspaceHead = undefined; });
  return workspaceHead;
}
async function readWorkspaceHead(): Promise<WorkspaceSnapshot | null> {
  const id = readPrefs().activeDocumentId;
  if (!id || explicitBackupRecovery()) return null;
  try {
    const db = await database();
    const data = await new Promise<WorkspaceSnapshot>((resolve, reject) => {
      const tx = db.transaction(['workspaces', 'folders', 'documents'], 'readonly');
      const workspaces = tx.objectStore('workspaces').getAll();
      const folders = tx.objectStore('folders').getAll();
      const selected = tx.objectStore('documents').get(id);
      tx.oncomplete = () => {
        const stored = (selected.result as FlowDocument | undefined) || null;
        if (stored) committedDocuments.add(stored);
        const doc = newestDocument(stored, readJson<FlowDocument>(FALLBACK + id), readRecoveryFor(id));
        resolve({ workspaces: workspaces.result, folders: folders.result, documents: doc ? [doc] : [] });
      };
      tx.onerror = () => reject(tx.error || Error('Workspace head read failed'));
      tx.onabort = () => reject(tx.error || Error('Workspace head read aborted'));
    });
    const doc = data.documents[0];
    return doc && typeof doc.markdown === 'string' && data.workspaces.some(ws => ws.id === doc.workspaceId)
      ? data : null;
  } catch { return null; }
}

let workspaceLoad: Promise<WorkspaceSnapshot> | undefined;
/** Deduplicate simultaneous startup reads, including React StrictMode remounts.
 * Do not retain a stale snapshot after completion: IndexedDB remains authoritative.
 */
export function loadWorkspace(): Promise<WorkspaceSnapshot> {
  if (!workspaceLoad) {
    workspaceLoad = loadWorkspaceOnce().finally(() => { workspaceLoad = undefined; });
  }
  return workspaceLoad;
}
async function loadWorkspaceOnce(): Promise<WorkspaceSnapshot> {
  let workspaces: Workspace[] = [];
  let folders: Folder[] = [];
  let documents: FlowDocument[] = [];
  let readError: unknown = null;
  try {
    ({ workspaces, folders, documents } = await readWorkspaceSnapshot());
  } catch (error) {
    // Never interpret an unreadable IndexedDB as an empty workspace: it may
    // contain every document the user has ever created.
    readError = error;
  }

  // Merge emergency records by ID and revision in linear time. A crash while
  // switching pages can leave multiple drafts; never let one overwrite another.
  const byId = new Map(documents.map(doc => [doc.id, doc]));
  const mergeRecovery = (saved: FlowDocument | null) => {
    if (!saved || typeof saved.id !== 'string' || typeof saved.markdown !== 'string' || !Number.isFinite(saved.updatedAt)) return;
    const current = byId.get(saved.id);
    if (!current || saved.updatedAt > current.updatedAt) byId.set(saved.id, saved);
  };
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key && (key.startsWith(FALLBACK) || key.startsWith(RECOVERY_PREFIX))) mergeRecovery(readJson<FlowDocument>(key));
    }
  } catch { /* Local storage disabled. */ }
  mergeRecovery(readJson<FlowDocument>(RECOVERY));
  documents = [...byId.values()];

  // A missing backup record is not a reason to block a usable workspace.
  // Explicit recovery or unavailable local data still requires the full restore.
  const recovery = startupRecoveryMode(documents.length, workspaces.length,
    needsBackupRecovery({ workspaces, folders, documents }), explicitBackupRecovery(), !!readError);
  if (recovery === 'blocking') {
    try {
      const cloud = await restoreBackup();
      for (const ws of cloud.workspaces) if (!workspaces.some(item => item.id === ws.id)) {
        workspaces.push(ws);
        try { await put('workspaces', ws); } catch { /* Keep recovered data visible. */ }
      }
      for (const folder of cloud.folders) if (!folders.some(item => item.id === folder.id)) {
        folders.push(folder);
        try { await put('folders', folder); } catch { /* Keep recovered data visible. */ }
      }
      for (const doc of cloud.documents) {
        const index = documents.findIndex(item => item.id === doc.id);
        if (index >= 0 && documents[index].updatedAt >= doc.updatedAt) continue;
        if (index < 0) documents.push(doc);
        else documents[index] = doc;
        try { await put('documents', doc); } catch { /* Keep recovered data visible. */ }
      }
    } catch (error) {
      // A failed remote read is not an empty backup. Do not initialize a new
      // blank workspace over a potentially recoverable one.
      if (!documents.length) throw error;
    }
  }

  // A missing workspace row must not hide documents whose workspaceId still
  // exists in the document store. Restore the original ID, not a replacement.
  const knownWorkspaces = new Set(workspaces.map(ws => ws.id));
  const missingWorkspaces = new Map<string, number>();
  for (const item of [...documents, ...folders]) {
    if (!item.workspaceId || knownWorkspaces.has(item.workspaceId)) continue;
    const createdAt = Number.isFinite(item.createdAt) ? item.createdAt : Date.now();
    missingWorkspaces.set(item.workspaceId,
      Math.min(missingWorkspaces.get(item.workspaceId) ?? createdAt, createdAt));
  }
  for (const [id, createdAt] of missingWorkspaces) {
    const recovered: Workspace = { id, name: 'Recovered workspace', createdAt };
    workspaces.push(recovered);
    knownWorkspaces.add(id);
    if (!readError) {
      try { await saveWorkspace(recovered); } catch { /* Keep the files visible. */ }
    }
  }

  // If IndexedDB failed and no recovery snapshot exists, do not fabricate a
  // blank document. Nothing is deleted, and a later reload can still recover.
  if (readError && !documents.length) {
    throw new Error('Document database could not be read. Existing data was not changed.');
  }
  if (!workspaces.length) {
    const ws: Workspace = { id: uid(), name: 'My workspace', createdAt: Date.now() };
    workspaces = [ws];
    try { await saveWorkspace(ws); } catch { /* Still usable in memory. */ }
  }
  if (!documents.length) {
    const legacy = restoreDocument();
    const isUntitled = legacy.title === 'Untitled' || legacy.title === 'Untitled document';
    const doc: FlowDocument = {
      id: uid(), workspaceId: workspaces[0].id, title: isUntitled ? 'Untitled' : legacy.title,
      titleAuto: isUntitled, markdown: legacy.markdown,
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    documents = [doc];
    await saveDoc(doc);
  }
  return { workspaces, folders, documents, recoverMissing: recovery === 'background' };
}
/** Restore only absent, previously indexed records after local first paint.
 * A single transaction checks each record again so another tab or a current
 * local edit always wins. A missing/deleted index entry cannot be resurrected. */
export async function recoverMissingBackup(data: WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
  const missing = missingBackupEntries(data);
  const result: WorkspaceSnapshot = { workspaces: [], folders: [], documents: [] };
  if (!missing.length) return result;
  const cloud = await restoreBackup(missing);
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['workspaces', 'folders', 'documents'], 'readwrite');
    for (const kind of ['workspaces', 'folders', 'documents'] as const) {
      const store = tx.objectStore(kind);
      for (const value of cloud[kind]) {
        const request = store.get(value.id);
        request.onsuccess = () => {
          if (request.result || !canRecoverBackupEntry({ kind, id: value.id })) return;
          const write = store.add(value);
          write.onsuccess = () => {
            if (kind === 'documents') { committedDocuments.add(value); result.documents.push(value as FlowDocument); }
            else if (kind === 'folders') result.folders.push(value as Folder);
            else result.workspaces.push(value as Workspace);
          };
        };
      }
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || Error('Background recovery failed'));
    tx.onabort = () => reject(tx.error || Error('Background recovery aborted'));
  });
  return result;
}
export { inferTitle } from './title';

