import type { FlowDocument } from './store';
import { backupEnabled, backupScope, publishBackup, unpublishBackup } from './backup';
import { safeLocalSet } from './safeStorage';

export type ShareRecord = { id: string; syncedVersion: number } &
  ({ secret: string; backup?: false } | { backup: true; secret?: never });
export type ShareStatus = 'syncing' | 'synced' | 'error';
export const MAX_CLOUD_BYTES = 100 * 1024 * 1024;
const PREFIX = 'flow.cloud-share.v1.';
const ID = /^[A-Za-z0-9_-]{16}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const PART_BYTES = 5 * 1024 * 1024;
const PARALLEL_UPLOADS = 6;
// Pages up to this size publish in one authenticated request (the server
// accepts inline bodies to 900 KB), so the common case — a few hundred KB of
// HTML — gets its link after a single round trip instead of begin+parts+commit.
const INLINE_BYTES = 900 * 1024;
const INLINE_PAYLOAD_BYTES = 950_000;
// Multipart creates whose parts are still uploading in the background.
// syncedVersion 0 means "link reserved, upload in flight" (real revisions
// are epoch-millisecond timestamps, never 0).
const backgroundCreates = new Map<string, { latest: FlowDocument }>();
const creating = new Map<string, Promise<ShareRecord>>();
const jobs = new Map<string, {
  latest: FlowDocument;
  timer: number | null;
  work: Promise<void>;
  retries: number;
}>();

function announce(documentId: string, status: ShareStatus, progress?: number) {
  window.dispatchEvent(new CustomEvent('flow-share-sync', {
    detail: { documentId, status, progress },
  }));
}
export function readShareRecord(documentId: string): ShareRecord | null {
  try {
    const raw = localStorage.getItem(PREFIX + documentId);
    if (!raw) return null;
    const item: unknown = JSON.parse(raw);
    if (!item || typeof item !== 'object') return null;
    const value = item as Partial<ShareRecord>;
    if (typeof value.id !== 'string' || !ID.test(value.id) ||
        (value.backup !== true && (typeof value.secret !== 'string' || !KEY.test(value.secret))) ||
        typeof value.syncedVersion !== 'number') return null;
    return value as ShareRecord;
  } catch { return null; }
}
export function saveShareRecord(documentId: string, record: ShareRecord): void {
  // Quota-safe: a full localStorage must not throw away a share that the
  // cloud already accepted (which previously surfaced as a failed share and
  // invited a duplicate create on retry).
  if (!safeLocalSet(PREFIX + documentId, JSON.stringify(record)))
    console.warn('Flow could not persist the share record locally.');
}
export function clearShareRecord(documentId: string): void {
  localStorage.removeItem(PREFIX + documentId);
}
export function shareUrl(id: string): string {
  return window.location.origin + '/s/' + id;
}
async function send(method: 'POST' | 'PUT' | 'DELETE', body: object): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch('/api/share', {
      method, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error('Network unavailable. Your local document is safe.');
  }
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = result as { error?: string } | null;
    throw new Error(error?.error || 'Cloud sharing failed (' + response.status + ')');
  }
  return result;
}
function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
function uploadTicket(value: unknown, expectedBytes: number) {
  const data = value as { id?: string; secret?: string; version?: string;
    urls?: unknown; chunkBytes?: number } | null;
  if (!data || typeof data.id !== 'string' || !ID.test(data.id) ||
      typeof data.version !== 'string' || !ID.test(data.version) ||
      typeof data.chunkBytes !== 'number' || ![PART_BYTES, 2 * 1024 * 1024].includes(data.chunkBytes) || !Array.isArray(data.urls) ||
      data.urls.length !== Math.max(1, Math.ceil(expectedBytes / data.chunkBytes)) ||
      !data.urls.every(url => typeof url === 'string' && (url.startsWith('https://') || url.startsWith('/api/storage?ticket=')))) {
    throw new Error('Cloud returned an invalid upload session');
  }
  return data as { id: string; secret?: string; version: string; urls: string[]; chunkBytes: number };
}
async function uploadChunk(url: string, body: Blob, index: number): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, { method: 'PUT', body,
        headers: { 'Content-Type': 'application/octet-stream' }, signal: AbortSignal.timeout(90_000) });
      if (response.ok || response.status === 409) return;
      // A retry can receive 409 if the first attempt completed but its
      // response was lost. Immutable parts are never overwritten.
      if (![408, 425, 429, 500, 502, 503, 504].includes(response.status)) {
        throw new Error('Upload rejected for part ' + (index + 1) + ' (HTTP ' + response.status + ')');
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Upload rejected')) throw error;
    }
    if (attempt < 3) {
      await new Promise(resolve => window.setTimeout(resolve, 350 * 2 ** attempt));
    }
  }
  throw new Error('Cloud upload failed for part ' + (index + 1) + ' after retries');
}
async function uploadParts(
  bytes: Uint8Array<ArrayBuffer>, ticket: { urls: string[]; chunkBytes: number },
  onProgress?: (percent: number) => void,
): Promise<void> {
  let cursor = 0;
  let finished = 0;
  onProgress?.(0);
  await Promise.all(Array.from({ length: Math.min(PARALLEL_UPLOADS, ticket.urls.length) }, async () => {
    while (cursor < ticket.urls.length) {
      const index = cursor++;
      const start = index * ticket.chunkBytes;
      const end = Math.min(bytes.byteLength, start + ticket.chunkBytes);
      const body = new Blob([bytes.slice(start, end).buffer], { type: 'application/octet-stream' });
      await uploadChunk(ticket.urls[index], body, index);
      finished++;
      onProgress?.(Math.round(finished / ticket.urls.length * 100));
    }
  }));
}
async function beginMultipart(
  doc: FlowDocument, bytes: Uint8Array<ArrayBuffer>, existing: ShareRecord | null,
): Promise<{ ticket: ReturnType<typeof uploadTicket>; secret: string }> {
  const checksum = hex(await crypto.subtle.digest('SHA-256', bytes));
  const ticket = uploadTicket(await send(existing ? 'PUT' : 'POST', {
    action: 'begin', ...(existing ? { id: existing.id, secret: existing.secret } : {}),
    title: doc.title, language: doc.language, bytes: bytes.byteLength, checksum,
  }), bytes.byteLength);
  const secret = existing?.secret || ticket.secret;
  if (!secret || !KEY.test(secret) || (existing && ticket.id !== existing.id)) {
    throw new Error('Cloud returned an invalid editing capability');
  }
  return { ticket, secret };
}
async function uploadVersion(
  doc: FlowDocument, existing: ShareRecord | null, onProgress?: (percent: number) => void,
): Promise<ShareRecord> {
  if (doc.asset) throw new Error('Only text and Markdown pages can be shared');
  const bytes = new TextEncoder().encode(doc.markdown);
  if (bytes.byteLength > MAX_CLOUD_BYTES) {
    throw new Error('Cloud pages must be 100 MB or smaller (UTF-8).');
  }
  // Inline-sized creates and edits use the authenticated inline API in a
  // single request. Larger documents retain immutable multipart uploads
  // and checksum validation.
  if (bytes.byteLength <= INLINE_BYTES) {
    const payload = { title: doc.title, language: doc.language, markdown: doc.markdown,
      ...(existing ? { id: existing.id, secret: existing.secret } : {}) };
    if (new Blob([JSON.stringify(payload)]).size <= INLINE_PAYLOAD_BYTES) {
      if (existing) {
        await send('PUT', payload);
        onProgress?.(100);
        return { ...existing, syncedVersion: doc.updatedAt };
      }
      const created = await send('POST', payload) as { id?: string; secret?: string };
      if (!created || typeof created.id !== 'string' || !ID.test(created.id) ||
          typeof created.secret !== 'string' || !KEY.test(created.secret))
        throw new Error('Cloud returned an invalid editing capability');
      onProgress?.(100);
      return { id: created.id, secret: created.secret, syncedVersion: doc.updatedAt };
    }
  }
  const { ticket, secret } = await beginMultipart(doc, bytes, existing);
  await uploadParts(bytes, ticket, onProgress);
  await send('PUT', { action: 'commit', id: ticket.id, secret, version: ticket.version });
  return { id: ticket.id, secret, syncedVersion: doc.updatedAt };
}
export async function createCloudShare(
  doc: FlowDocument, onProgress?: (percent: number) => void,
): Promise<ShareRecord> {
  const existing = creating.get(doc.id);
  if (existing) return existing;
  const task = (async (): Promise<ShareRecord> => {
    if (backupEnabled() && backupScope() === 'all') {
      const record: ShareRecord = { id: await publishBackup(doc, onProgress), backup: true, syncedVersion: doc.updatedAt };
      saveShareRecord(doc.id, record);
      return record;
    }
    if (doc.asset) throw new Error('Only text and Markdown pages can be shared');
    // Large pages: reserve the link with one small begin request, persist it
    // immediately, and upload the parts in the background. The dialog gets a
    // copyable link at once; 'flow-share-sync' events report progress and
    // completion, and shared-page readers poll until the commit lands.
    // Edits made meanwhile are captured in backgroundCreates and synced
    // right after the commit via the normal background queue.
    if (new Blob([doc.markdown]).size > INLINE_BYTES) {
      const bytes = new TextEncoder().encode(doc.markdown);
      if (bytes.byteLength > MAX_CLOUD_BYTES) throw new Error('Cloud pages must be 100 MB or smaller (UTF-8).');
      const { ticket, secret } = await beginMultipart(doc, bytes, null);
      const record: ShareRecord = { id: ticket.id, secret, syncedVersion: 0 };
      saveShareRecord(doc.id, record);
      backgroundCreates.set(doc.id, { latest: doc });
      announce(doc.id, 'syncing', 0);
      const stillMine = () => {
        const saved = readShareRecord(doc.id);
        return saved?.id === ticket.id && saved.secret === secret;
      };
      void (async () => {
        try {
          await uploadParts(bytes, ticket, progress => announce(doc.id, 'syncing', progress));
          if (!stillMine()) { backgroundCreates.delete(doc.id); return; }
          await send('PUT', { action: 'commit', id: ticket.id, secret, version: ticket.version });
          const pending = backgroundCreates.get(doc.id);
          backgroundCreates.delete(doc.id);
          if (!stillMine()) return;
          saveShareRecord(doc.id, { id: ticket.id, secret, syncedVersion: doc.updatedAt });
          announce(doc.id, 'synced', 100);
          if (pending && pending.latest.updatedAt !== doc.updatedAt) queueSharedSync(pending.latest);
        } catch {
          const pending = backgroundCreates.get(doc.id);
          backgroundCreates.delete(doc.id);
          if (!stillMine()) return;
          announce(doc.id, 'error');
          // Resume through the normal queue; the server restarts a pending
          // session instead of stranding the reserved link.
          queueSharedSync(pending?.latest || doc);
        }
      })();
      return record;
    }
    const record = await uploadVersion(doc, null, onProgress);
    saveShareRecord(doc.id, record);
    return record;
  })();
  creating.set(doc.id, task);
  try { return await task; }
  finally { if (creating.get(doc.id) === task) creating.delete(doc.id); }
}
export function queueSharedSync(doc: FlowDocument) {
  const existing = readShareRecord(doc.id);
  if (doc.asset || !existing || existing.backup) return;
  // A background create is already uploading this document. Capture the
  // newest edit for it instead of starting a competing upload; completion
  // re-queues whatever arrived meanwhile.
  const background = backgroundCreates.get(doc.id);
  if (background) { background.latest = doc; return; }
  let job = jobs.get(doc.id);
  if (!job) {
    job = { latest: doc, timer: null, work: Promise.resolve(), retries: 0 };
    jobs.set(doc.id, job);
  }
  job.latest = doc;
  if (job.timer !== null) window.clearTimeout(job.timer);
  const currentJob = job;
  currentJob.timer = window.setTimeout(() => {
    currentJob.timer = null;
    currentJob.work = currentJob.work.catch(() => {}).then(async () => {
      const record = readShareRecord(doc.id);
      if (!record || record.backup || record.syncedVersion === currentJob.latest.updatedAt) return;
      const snapshot = currentJob.latest;
      announce(doc.id, 'syncing', 0);
      try {
        const updated = await uploadVersion(snapshot, record,
          progress => announce(doc.id, 'syncing', progress));
        const latestRecord = readShareRecord(doc.id);
        if (latestRecord && latestRecord.id === record.id &&
            latestRecord.secret === record.secret) {
          saveShareRecord(doc.id, updated);
          currentJob.retries = 0;
          announce(doc.id, 'synced', 100);
          // A user can edit while 100 MB is uploading; do not lose that edit.
          if (currentJob.latest.updatedAt !== snapshot.updatedAt) {
            queueSharedSync(currentJob.latest);
          }
        }
      } catch {
        announce(doc.id, 'error');
        // Keep the previous published version intact; retry failed edits online.
        currentJob.retries = Math.min(currentJob.retries + 1, 6);
        currentJob.timer = window.setTimeout(() => {
          currentJob.timer = null;
          queueSharedSync(currentJob.latest);
        }, Math.min(15_000 * 2 ** (currentJob.retries - 1), 300_000));
      }
    });
  }, currentJob.latest.markdown.length > 20 * 1024 * 1024 ? 30_000
    : currentJob.latest.markdown.length > 5 * 1024 * 1024 ? 15_000 : 650);
}
export async function revokeCloudShare(documentId: string, record: ShareRecord) {
  // A background create checks stillMine() before committing, and the server
  // delete below removes the pending session, so revoking mid-upload cannot
  // resurrect the link.
  backgroundCreates.delete(documentId);
  const job = jobs.get(documentId);
  if (job) {
    if (job.timer !== null) window.clearTimeout(job.timer);
    job.timer = null;
    await job.work.catch(() => {});
  }
  if (record.backup) await unpublishBackup(documentId);
  else await send('DELETE', { id: record.id, secret: record.secret });
  clearShareRecord(documentId);
  jobs.delete(documentId);
}
