export type RepositoryRow = { prefix: string; name: string; folder: boolean; blank: boolean };
/** Require genuine Unicode tree connectors, not ordinary code or prose. */
export function parseRepositoryTree(code: string, language: string): RepositoryRow[] | null {
  if (!['','text','txt','plain','plaintext','tree'].includes(language.toLowerCase()) || code.length > 20000) return null;
  const lines = code.trimEnd().split('\n');
  if (lines.length < 3 || lines.length > 400 || lines.filter(line => /[├└]──\s/.test(line)).length < 2) return null;
  const rows: RepositoryRow[] = [];
  for (const line of lines) {
    if (!line.trim() || /^[│\s]+$/.test(line)) { rows.push({prefix:line,name:'',folder:false,blank:true}); continue; }
    const match = /^([│\s]*[├└]──\s+)(.+)$/.exec(line);
    if (!match && rows.length > 0) return null;
    const name = match ? match[2] : line.trim();
    if (!name || name.length > 250) return null;
    rows.push({prefix:match?.[1] || '',name,folder:/\/$/.test(name.trim()),blank:false});
  }
  return rows;
}
