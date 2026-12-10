/**
 * localStorage is only a small cache in front of IndexedDB (the primary
 * document database). Emergency recovery copies live there too, and a few
 * hundred-KB copies per document can exhaust the ~5 MB quota. A quota error
 * must never lose a share/site record or silently strand preferences:
 * evict the redundant recovery copies (IndexedDB stays authoritative) and
 * retry the write once.
 */
const RECOVERY_PREFIX = 'flow.recovery.document.v2.';
const FALLBACK_PREFIX = 'flow.document.';

/** Remove emergency copies that IndexedDB supersedes. Returns evicted count. */
export function evictLocalRecovery(keepKey?: string): number {
  let evicted = 0;
  try {
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const key = localStorage.key(index);
      if (!key || key === keepKey) continue;
      if (key.startsWith(RECOVERY_PREFIX) || key.startsWith(FALLBACK_PREFIX)) {
        try { localStorage.removeItem(key); evicted++; } catch { /* Keep evicting others. */ }
      }
    }
  } catch { /* Storage unavailable: nothing to evict. */ }
  return evicted;
}

/** Quota-safe localStorage write. Returns false only if storage is unusable. */
export function safeLocalSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    evictLocalRecovery(key);
    try {
      localStorage.setItem(key, value);
      return true;
    } catch { return false; }
  }
}
