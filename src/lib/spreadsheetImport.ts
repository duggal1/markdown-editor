import { MAX_SPREADSHEET_BYTES } from './spreadsheetLimits';
export { isSpreadsheetFile } from './spreadsheetLimits';
export async function readSpreadsheetAsMarkdown(file: File): Promise<string> {
  if (!file.size || file.size > MAX_SPREADSHEET_BYTES) throw Error('Spreadsheet must be between 1 byte and 20 MB.');
  const bytes = await file.arrayBuffer();
  if (typeof Worker === 'undefined') {
    const { spreadsheetToMarkdown } = await import('./spreadsheetFormat');
    return spreadsheetToMarkdown(new Uint8Array(bytes), file.name);
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/spreadsheet.ts', import.meta.url), { type: 'module' });
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => { finish(); reject(Error('Spreadsheet parsing timed out.')); }, 30000);
    worker.onmessage = (event: MessageEvent<{ markdown?: string; error?: string }>) => {
      finish();
      if (typeof event.data.markdown === 'string') resolve(event.data.markdown);
      else reject(Error(event.data.error || 'Unable to read spreadsheet.'));
    };
    worker.onerror = () => { finish(); reject(Error('Spreadsheet parser failed.')); };
    try { worker.postMessage({ bytes, name: file.name }, [bytes]); }
    catch (error) { finish(); reject(error); }
  });
}
