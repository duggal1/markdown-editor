import { previewParts } from './previewChunks';
import { repairMixedCode } from './code';

export type PreparedPreview = {
  source: string;
  chunks: string[];
  firstLines: number[];
  continuations: boolean[];
  sourceLineMaps?: number[][];
};

/**
 * Two bounded caches, not a framework:
 * 1) prepared Markdown sections / source lines
 * 2) per-code-block highlighting in MarkdownPreview
 *
 * Very large content is never retained in this cache.
 */
const preparedCache = new Map<string, PreparedPreview>();
const MAX_ENTRIES = 4;
const MAX_SOURCE_CHARS = 2_000_000;


export function buildPreviewSections(source: string): PreparedPreview {
  const repaired = repairMixedCode(source);
  const parts = previewParts(repaired.markdown);
  const sourceLineMaps: number[][] | undefined = repaired.sourceLines ? [] : undefined;
  const chunks: string[] = [];
  const firstLines: number[] = [];
  const continuations: boolean[] = [];
  let line = 1;
  for (const part of parts) {
    chunks.push(part.markdown);
    const startLine = line;
    firstLines.push(repaired.sourceLines?.[line - 1] ?? line);
    continuations.push(part.continuesList);
    for (let i = 0; i < part.markdown.length; i++) {
      if (part.markdown.charCodeAt(i) === 10) line++;
    }
    if (sourceLineMaps && repaired.sourceLines) sourceLineMaps.push(repaired.sourceLines.slice(startLine - 1, line));
  }
  return { source, chunks, firstLines, continuations, sourceLineMaps };
}

export function cachedPreview(source: string): PreparedPreview | null {
  const found = preparedCache.get(source);
  if (!found) return null;
  preparedCache.delete(source);
  preparedCache.set(source, found);
  return found;
}

export function cachePreview(result: PreparedPreview): PreparedPreview {
  if (result.source.length > MAX_SOURCE_CHARS) return result;
  preparedCache.delete(result.source);
  preparedCache.set(result.source, result);
  while (preparedCache.size > MAX_ENTRIES) {
    const oldest = preparedCache.keys().next().value;
    if (oldest === undefined) break;
    preparedCache.delete(oldest);
  }
  return result;
}

export function immediatePreview(source: string): PreparedPreview {
  return cachedPreview(source) || cachePreview(buildPreviewSections(source));
}

const inFlight = new Map<number, {
  resolve: (value: PreparedPreview) => void;
  reject: (error: Error) => void;
  timer: number;
}>();
let previewWorker: Worker | null = null;
let nextRequest = 0;
// A worker that never replies (killed, stuck on pathological input, stale
// chunk after a deploy) must not strand the preview on "Preparing…" forever.
// Every request is bounded; on timeout the worker is replaced. Only modest
// documents may fall back to synchronous section building.
const WORKER_TIMEOUT_MS = 10_000;

function killWorker() {
  for (const task of inFlight.values()) { window.clearTimeout(task.timer); task.reject(new Error('Preview worker unavailable')); }
  inFlight.clear();
  previewWorker?.terminate();
  previewWorker = null;
}

function availableWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (previewWorker) return previewWorker;
  try {
    const worker = new Worker(new URL('../workers/preview.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<{
      requestId: number; chunks: string[]; firstLines: number[]; continuations: boolean[]; sourceLineMaps?: number[][];
    }>) => {
      const request = inFlight.get(event.data.requestId);
      if (!request) return;
      inFlight.delete(event.data.requestId);
      window.clearTimeout(request.timer);
      // Source is held only by the promise closure, not copied back by worker.
      request.resolve({ source: '', chunks: event.data.chunks, firstLines: event.data.firstLines,
        continuations: event.data.continuations, sourceLineMaps: event.data.sourceLineMaps });
    };
    worker.onerror = () => { if (previewWorker === worker) killWorker(); };
    previewWorker = worker;
    return worker;
  } catch { return null; }
}

type PreviewJob = {
  source: string;
  signal?: AbortSignal;
  resolve: (result: PreparedPreview) => void;
  reject: (error: unknown) => void;
  abort: () => void;
};
const queue: PreviewJob[] = [];
let active = false;

function abortError() {
  return new DOMException('Preview preparation cancelled', 'AbortError');
}

function pump() {
  if (active) return;
  const job = queue.shift();
  if (!job) return;
  active = true;
  void prepare(job.source, job.signal).then(job.resolve, job.reject).finally(() => {
    job.signal?.removeEventListener('abort', job.abort);
    active = false;
    pump();
  });
}

/** One worker request at a time; obsolete queued revisions are removed before cloning. */
export function preparePreview(source: string, signal?: AbortSignal): Promise<PreparedPreview> {
  if (signal?.aborted) return Promise.reject(abortError());
  const cached = cachedPreview(source);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve, reject) => {
    const job: PreviewJob = {
      source, signal, resolve, reject,
      abort: () => {
        const index = queue.indexOf(job);
        if (index >= 0) queue.splice(index, 1);
        reject(abortError());
      },
    };
    signal?.addEventListener('abort', job.abort, { once: true });
    queue.push(job);
    pump();
  });
}

async function prepare(source: string, signal?: AbortSignal): Promise<PreparedPreview> {
  if (signal?.aborted) throw abortError();
  const cached = cachedPreview(source);
  if (cached) return cached;
  if (source.length < 80_000) return immediatePreview(source);
  const worker = availableWorker();
  if (!worker) return fallbackPreview(source);
  const requestId = ++nextRequest;
  const cancelActive = () => {
    if (inFlight.has(requestId)) killWorker();
  };
  signal?.addEventListener('abort', cancelActive, { once: true });
  try {
    const payload = await new Promise<PreparedPreview>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        inFlight.delete(requestId);
        killWorker();
        reject(new Error('Preview worker timed out'));
      }, WORKER_TIMEOUT_MS);
      inFlight.set(requestId, { resolve, reject, timer });
      try { worker.postMessage({ requestId, source }); }
      catch (error) {
        inFlight.delete(requestId);
        window.clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('Preview worker failed'));
      }
    });
    if (signal?.aborted) throw abortError();
    return cachePreview({ ...payload, source });
  } catch {
    if (signal?.aborted) throw abortError();
    return fallbackPreview(source);
  } finally {
    signal?.removeEventListener('abort', cancelActive);
  }
}

function fallbackPreview(source: string): PreparedPreview {
  // Do not turn a failed background worker into a multi-megabyte UI freeze.
  if (source.length > 250_000) throw new Error('Preview worker unavailable for this large document');
  return immediatePreview(source);
}
