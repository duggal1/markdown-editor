export const MAX_SPREADSHEET_BYTES = 20 * 1024 * 1024;
export function isSpreadsheetFile(name: string): boolean { return /\.(?:csv|tsv|xls|xlsx|xlsm|xlsb|ods)$/i.test(name); }
