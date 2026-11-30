import type { Mode } from './store';
const PREFIX = 'flow.page.mode.v1.';
export function readPageMode(id: string, fallback: Mode = 'split', storage?: Pick<Storage,'getItem'>): Mode {
  if (!id) return fallback;
  try { const mode = (storage ?? localStorage).getItem(PREFIX + id); return mode === 'write' || mode === 'split' || mode === 'preview' ? mode : fallback; }
  catch { return fallback; }
}
export function rememberPageMode(id: string, mode: Mode, storage?: Pick<Storage,'setItem'>) {
  if (!id) return;
  try { (storage ?? localStorage).setItem(PREFIX + id, mode); } catch { /* private browsing or quota */ }
}
