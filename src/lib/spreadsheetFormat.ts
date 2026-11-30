import { read, utils } from 'xlsx';
import { MAX_SPREADSHEET_BYTES, isSpreadsheetFile } from './spreadsheetLimits';
const MAX_CELLS = 50000, MAX_COLUMNS = 256, MAX_ROWS = 10001, MAX_MARKDOWN = 2000000;
export function escapeSpreadsheetCell(value: unknown): string {
  return String(value ?? '').replace(/[&<>\\|*_~`\[\]#!]/g, ch => '&#' + ch.charCodeAt(0) + ';')
    .replace(/\r\n?|\n/g, '<br>').replace(/^ +| +$/g, spaces => '&#32;'.repeat(spaces.length));
}
export function spreadsheetToMarkdown(bytes: Uint8Array, name: string): string {
  if (!isSpreadsheetFile(name)) throw Error('Unsupported spreadsheet format.');
  if (!bytes.length || bytes.byteLength > MAX_SPREADSHEET_BYTES) throw Error('Spreadsheet must be between 1 byte and 20 MB.');
  const delimited = /\.(csv|tsv)$/i.test(name);
  let text: string | undefined;
  if (delimited) {
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  }
  const book = text !== undefined
    ? read(text, { type: 'string', raw: true, FS: /\.tsv$/i.test(name) ? '\t' : undefined, sheetRows: MAX_ROWS + 1 })
    : read(bytes, { type: 'array', sheetRows: MAX_ROWS + 1, cellFormula: false, cellHTML: false, bookVBA: false });
  const output = ['# ' + escapeSpreadsheetCell(name.replace(/\.[^.]+$/, ''))];
  let cells = 0, length = output[0].length, tables = 0;
  for (const sheetName of book.SheetNames) {
    const sheet = book.Sheets[sheetName];
    if (!sheet?.['!ref']) continue;
    const range = utils.decode_range(sheet['!fullref'] || sheet['!ref']);
    const width = range.e.c - range.s.c + 1, height = range.e.r - range.s.r + 1;
    cells += width * height;
    if (width > MAX_COLUMNS || height > MAX_ROWS || cells > MAX_CELLS) throw Error('Spreadsheet exceeds 50,000 cells, 256 columns or 10,001 rows. Split it into smaller files.');
    const rows = utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true, range });
    if (!rows.length) continue;
    const line = (row: unknown[]) => '| ' + Array.from({length:width}, (_,i) => escapeSpreadsheetCell(row[i])).join(' | ') + ' |';
    const block = [...(!delimited ? ['', '## ' + escapeSpreadsheetCell(sheetName)] : []), '', line(rows[0]), '| ' + Array.from({length:width}, ()=>'---').join(' | ') + ' |', ...rows.slice(1).map(line)];
    length += block.reduce((total, item) => total + item.length + 1, 0);
    if (length > MAX_MARKDOWN) throw Error('Spreadsheet text exceeds the 2 MB Markdown limit.');
    output.push(...block); tables++;
  }
  if (!tables) throw Error('No nonempty sheets found.');
  return output.join('\n') + '\n';
}
