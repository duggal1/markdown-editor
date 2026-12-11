export type FileKind = 'markdown'|'csv'|'excel'|'html'|'image'|'pdf'|'json'|'yaml'|'code'|'binary';
export function fileKind(doc: { fileName?: string; language?: string; fileType?: string }): FileKind {
  const name = doc.fileName || '';
  if (/\.(csv|tsv)$/i.test(name)) return 'csv';
  if (/\.(xlsx|xls|xlsm|xlsb|ods)$/i.test(name)) return 'excel';
  if (/\.html?$/i.test(name) || doc.language === 'html') return 'html';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.(json|jsonc|jsonl)$/i.test(name) || ['json','jsonc','jsonl'].includes(doc.language || '')) return 'json';
  if (/\.ya?ml$/i.test(name) || doc.language === 'yaml' || doc.language === 'yml') return 'yaml';
  if (doc.fileType === 'image' || /\.(svg|png|jpe?g|webp|gif|avif|bmp|ico)$/i.test(name)) return 'image';
  if (doc.fileType === 'binary') return 'binary';
  if (doc.language && !['markdown','md','text','plaintext'].includes(doc.language)) return 'code';
  if (/\.(js|ts|tsx|jsx|py|swift|rs|go|css|sql|sh|xml)$/i.test(name)) return 'code';
  return 'markdown';
}
