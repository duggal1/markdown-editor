import { spreadsheetToMarkdown } from '../lib/spreadsheetFormat';
self.onmessage = (event: MessageEvent<{ bytes: ArrayBuffer; name: string }>) => {
  try { self.postMessage({ markdown: spreadsheetToMarkdown(new Uint8Array(event.data.bytes), event.data.name) }); }
  catch (cause) { self.postMessage({ error: cause instanceof Error ? cause.message : 'Unable to read spreadsheet.' }); }
};
