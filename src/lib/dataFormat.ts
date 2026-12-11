export type DataKind = 'json' | 'yaml';

/** Kind implied by an explicit filename or stored language, if any. */
export function dataKindForFile(fileName?: string | null, language?: string | null): DataKind | null {
  const lang = (language || '').toLowerCase();
  if (lang === 'json' || lang === 'jsonc' || lang === 'jsonl') return 'json';
  if (lang === 'yaml' || lang === 'yml') return 'yaml';
  const name = (fileName || '').toLowerCase();
  if (/\.(jsonc?|jsonl)$/.test(name)) return 'json';
  if (/\.ya?ml$/i.test(name)) return 'yaml';
  return null;
}

// ---------------------------------------------------------------------------
// JSON (tolerant of comments and trailing commas, i.e. JSONC-flavoured input)
// ---------------------------------------------------------------------------

function stripJsonComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') { if (i + 1 < text.length) out += text[++i]; }
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i++;
      out += ' ';
      continue;
    }
    out += c;
  }
  return out;
}

function removeTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') { if (i + 1 < text.length) out += text[++i]; }
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === ']' || text[j] === '}') continue;
    }
    out += c;
  }
  return out;
}

export function parseJson(source: string): unknown {
  return JSON.parse(removeTrailingCommas(stripJsonComments(source))) as unknown;
}

export function looksLikeJson(source: string): boolean {
  const trimmed = source.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  try {
    // Tolerant scanning is linear JS; keep it for ordinary documents and use
    // the native parser alone on very large inputs.
    if (source.length <= 1_000_000) parseJson(source);
    else JSON.parse(source);
    return true;
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// YAML detection (heuristic; parsing below is the real arbiter)
// ---------------------------------------------------------------------------

const yamlMappingLine = /^\s*(?:"[^"\n]*"|'[^'\n]*'|[A-Za-z0-9_][\w.\-]*)\s*:(?:\s+.*)?$/;

export function looksLikeYaml(source: string): boolean {
  const lines = source.split(/\r?\n/);
  let meaningful = 0, shaped = 0, mappings = 0;
  let nested = false, docMarker = false;
  // Markdown frontmatter also opens and closes with ---. Prose or headings
  // after the closing marker mean this is a Markdown document, not YAML.
  let frontmatter = 0; // 0 none, 1 opened, 2 closed
  let markdownBody = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      if (frontmatter === 2 && /^#{1,6}\s/.test(trimmed)) { markdownBody = true; meaningful++; }
      continue;
    }
    if (!trimmed) continue;
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) return false;
    meaningful++;
    const indent = line.length - line.replace(/^ +/, '').length;
    const isDoc = /^---(?:\s|$)/.test(trimmed) || trimmed === '...';
    const isSeq = trimmed === '-' || /^-\s+\S/.test(trimmed);
    const isMap = yamlMappingLine.test(line) || (isSeq && /^-\s+(?:"[^"\n]*"|'[^'\n]*'|[A-Za-z0-9_][\w.\-]*)\s*:(?:\s|$)/.test(trimmed));
    if (meaningful === 1 && !isDoc && !isSeq && !isMap) return false;
    if (isDoc && /^---(?:\s|$)/.test(trimmed)) frontmatter = frontmatter === 0 ? 1 : 2;
    else if (frontmatter === 2 && !isSeq && !isMap) markdownBody = true;
    if (isDoc) docMarker = true;
    if (isMap) mappings++;
    if (isDoc || isSeq || isMap) { shaped++; if (indent >= 2) nested = true; }
    else if (indent >= 2) shaped++; // continuation / block-scalar content
  }
  if (markdownBody) return false;
  if (!meaningful || mappings === 0) return false;
  if (shaped / meaningful < 0.6) return false;
  // A lone "key: value" or "key: value" pair is as likely to be prose.
  return shaped >= 2 && (docMarker || nested || shaped >= 3);
}

/** Detect a structured-data document. `head` bounds the YAML scan to a prefix. */
export function detectDataKind(source: string, head?: string): DataKind | null {
  if (looksLikeJson(source)) return 'json';
  if (looksLikeYaml(head ?? source)) return 'yaml';
  return null;
}

// ---------------------------------------------------------------------------
// YAML parsing (block/flow subset covering ordinary configuration documents;
// anything outside the subset throws and the caller falls back to source)
// ---------------------------------------------------------------------------

function yamlError(line: number, message: string): Error {
  return new Error(`YAML error at line ${line}: ${message}`);
}

function yamlScalar(text: string): unknown {
  if (text === '' || text === '~' || /^(?:null|Null|NULL)$/.test(text)) return null;
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  if (/^[+-]?0x[\da-fA-F_]+$/.test(text)) return parseInt(text.replace(/_/g, ''), 16);
  if (/^[+-]?0o[0-7_]+$/.test(text)) {
    const sign = text.startsWith('-') ? -1 : 1;
    return sign * parseInt(text.replace(/^[+-]?0o/, '').replace(/_/g, ''), 8);
  }
  if (/^[+-]?\d[\d_]*$/.test(text)) {
    const value = Number(text.replace(/_/g, ''));
    if (Number.isSafeInteger(value)) return value;
    return text;
  }
  if (/^[+-]?(?:\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*(?:\.\d*)?[eE][+-]?\d+|\d[\d_]*\.\d[\d_]*(?:[eE][+-]?\d+)?)$/.test(text)) {
    return Number(text.replace(/_/g, ''));
  }
  if (/^[+-]?\.(?:inf|Inf|INF)$/.test(text)) return text.startsWith('-') ? -Infinity : Infinity;
  if (/^\.(?:nan|NaN|NAN)$/.test(text)) return NaN;
  return text;
}

/** Remove a trailing # comment, respecting single/double-quoted regions. */
function stripComment(text: string): string {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"') {
      if (c === '\\') i++;
      else if (c === '"') quote = '';
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = '';
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).replace(/\s+$/, '');
  }
  return text;
}

function foldQuotedInner(inner: string): string {
  return inner.replace(/[ \t]*(\n[ \t]*)+/g, match => {
    const breaks = (match.match(/\n/g) || []).length;
    return breaks === 1 ? ' ' : '\n'.repeat(breaks - 1);
  });
}

const DQ_ESCAPES: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v',
  f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\',
  N: '\x85', _: '\xa0', L: ' ', P: ' ',
};

/** Read a quoted token starting at `start`. Throws code UNTERMINATED if open. */
function readQuotedToken(text: string, start: number, line: number): { value: string; end: number } {
  const quote = text[start];
  if (quote === "'") {
    let out = '';
    let i = start + 1;
    while (i < text.length) {
      if (text[i] === "'") {
        if (text[i + 1] === "'") { out += "'"; i += 2; continue; }
        return { value: foldQuotedInner(out), end: i + 1 };
      }
      out += text[i++];
    }
    const err = yamlError(line, 'unterminated single-quoted string');
    err.message = 'UNTERMINATED';
    throw err;
  }
  let raw = '';
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      const folded = foldQuotedInner(raw);
      let out = '';
      for (let j = 0; j < folded.length; j++) {
        const ch = folded[j];
        if (ch !== '\\') { out += ch; continue; }
        const next = folded[++j];
        if (next === undefined) { out += '\\'; break; }
        if (next === 'x' || next === 'u' || next === 'U') {
          const width = next === 'x' ? 2 : next === 'u' ? 4 : 8;
          const hex = folded.slice(j + 1, j + 1 + width);
          if (/^[\da-fA-F]+$/.test(hex) && hex.length === width) {
            const code = parseInt(hex, 16);
            out += code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '�';
            j += width;
            continue;
          }
          out += next;
          continue;
        }
        out += DQ_ESCAPES[next] ?? next;
      }
      return { value: out, end: i + 1 };
    }
    if (c === '\\') { raw += c; if (i + 1 < text.length) raw += text[++i]; i++; continue; }
    raw += c;
    i++;
  }
  const err = yamlError(line, 'unterminated double-quoted string');
  err.message = 'UNTERMINATED';
  throw err;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reader for flow collections (`[1, 2]`, `{a: b}`) gathered across lines. */
class FlowReader {
  private pos = 0;
  constructor(private text: string, private anchors: Map<string, unknown>, private baseLine: number) {}
  private lineAt(pos: number): number {
    let line = this.baseLine;
    for (let i = 0; i < pos; i++) if (this.text[i] === '\n') line++;
    return line;
  }
  private fail(message: string): never { throw yamlError(this.lineAt(this.pos), message); }
  private skipWs(): void {
    for (;;) {
      while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
      if (this.text[this.pos] === '#') {
        while (this.pos < this.text.length && this.text[this.pos] !== '\n') this.pos++;
        continue;
      }
      return;
    }
  }
  private peek(): string { return this.text[this.pos] ?? ''; }
  finish(): void {
    this.skipWs();
    if (this.pos < this.text.length) this.fail('unexpected trailing content in flow value');
  }
  parseValue(): unknown {
    this.skipWs();
    let anchor: string | null = null;
    let forceString = false;
    for (;;) {
      const c = this.peek();
      if (c === '&') {
        const m = /^&([^\s\[\]{},]+)/.exec(this.text.slice(this.pos));
        if (!m) this.fail('malformed anchor');
        anchor = m[1]; this.pos += m[0].length; this.skipWs(); continue;
      }
      if (c === '!') {
        const m = /^!\S*/.exec(this.text.slice(this.pos));
        if (m?.[0] === '!!str') forceString = true;
        this.pos += m?.[0].length ?? 1; this.skipWs(); continue;
      }
      break;
    }
    const start = this.peek();
    let value: unknown;
    if (start === '[') value = this.parseSequence(anchor);
    else if (start === '{') value = this.parseMapping(anchor);
    else if (start === '"' || start === "'") {
      const token = readQuotedToken(this.text, this.pos, this.lineAt(this.pos));
      this.pos = token.end;
      value = token.value;
    } else if (start === '*') {
      const m = /^\*([^\s,\[\]{}]+)/.exec(this.text.slice(this.pos));
      if (!m) this.fail('malformed alias');
      this.pos += m[0].length;
      if (!this.anchors.has(m[1])) this.fail(`unknown anchor "${m[1]}"`);
      value = this.anchors.get(m[1]);
    } else {
      value = this.parsePlain();
      if (forceString && typeof value !== 'string') value = String(value);
      if (anchor) this.anchors.set(anchor, value);
      return value;
    }
    if (anchor && !this.anchors.has(anchor)) this.anchors.set(anchor, value);
    return value;
  }
  private parseSequence(anchor: string | null): unknown[] {
    const out: unknown[] = [];
    if (anchor) this.anchors.set(anchor, out);
    this.pos++; // [
    for (;;) {
      this.skipWs();
      if (this.peek() === ']') { this.pos++; return out; }
      if (this.peek() === '') this.fail('unterminated flow sequence');
      let value = this.parseValue();
      this.skipWs();
      // One-pair flow mapping entry: [key: value, ...]
      if (this.peek() === ':') {
        const after = this.text[this.pos + 1] ?? '';
        if (after === '' || /[\s,\]}]/.test(after)) {
          this.pos++;
          this.skipWs();
          const inner = this.peek() === ',' || this.peek() === ']' ? null : this.parseValue();
          value = { [String(value)]: inner };
        }
      }
      out.push(value);
      this.skipWs();
      if (this.peek() === ',') { this.pos++; continue; }
      if (this.peek() === ']') { this.pos++; return out; }
      this.fail('expected "," or "]" in flow sequence');
    }
  }
  private parseMapping(anchor: string | null): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const merges: unknown[] = [];
    if (anchor) this.anchors.set(anchor, out);
    this.pos++; // {
    for (;;) {
      this.skipWs();
      if (this.peek() === '}') { this.pos++; break; }
      if (this.peek() === '') this.fail('unterminated flow mapping');
      const key = this.parseValue();
      this.skipWs();
      let value: unknown = null;
      if (this.peek() === ':') {
        this.pos++;
        this.skipWs();
        if (this.peek() !== ',' && this.peek() !== '}') value = this.parseValue();
      }
      if (String(key) === '<<') merges.push(value);
      else out[String(key)] = value;
      this.skipWs();
      if (this.peek() === ',') { this.pos++; continue; }
      if (this.peek() === '}') { this.pos++; break; }
      this.fail('expected "," or "}" in flow mapping');
    }
    return applyMerges(out, merges);
  }
  private parsePlain(): unknown {
    const start = this.pos;
    while (this.pos < this.text.length) {
      const c = this.text[this.pos];
      if (c === ',' || c === ']' || c === '}') break;
      if (c === ':' && /[\s,\]}]/.test(this.text[this.pos + 1] ?? '')) break;
      if (c === '#' && this.pos > start && /\s/.test(this.text[this.pos - 1])) break;
      if (c === '\n') break;
      this.pos++;
    }
    const text = this.text.slice(start, this.pos).trim().replace(/\s*\n\s*/g, ' ');
    if (!text) this.fail('expected a value');
    return yamlScalar(text);
  }
}

function applyMerges(explicit: Record<string, unknown>, merges: unknown[]): Record<string, unknown> {
  if (!merges.length) return explicit;
  const merged: Record<string, unknown> = {};
  const add = (src: unknown) => {
    if (Array.isArray(src)) { src.forEach(add); return; }
    if (!isPlainObject(src)) return;
    for (const [k, v] of Object.entries(src)) if (!(k in merged)) merged[k] = v;
  };
  merges.forEach(add);
  return { ...merged, ...explicit };
}

/** Is the flow text balanced (depth back to zero, outside quotes/comments)? */
function flowBalanced(text: string): boolean {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"') {
      if (c === '\\') i++;
      else if (c === '"') quote = '';
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = '';
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { depth--; if (depth === 0) return true; if (depth < 0) return true; }
  }
  return depth === 0 && !quote;
}

class YamlParser {
  private lines: string[];
  private i = 0;
  private anchors = new Map<string, unknown>();
  constructor(source: string) {
    this.lines = source.replace(/\r\n?/g, '\n').split('\n');
  }
  private fail(line: number, message: string): never { throw yamlError(line, message); }
  private indentOf(index: number): number {
    const line = this.lines[index] ?? '';
    let n = 0;
    while (line[n] === ' ' || line[n] === '\t') n++;
    return n;
  }
  private contentOf(index: number): string { return (this.lines[index] ?? '').slice(this.indentOf(index)); }
  private isDocBoundary(index: number): boolean {
    if (this.indentOf(index) !== 0) return false;
    const trimmed = (this.lines[index] ?? '').trim();
    return trimmed === '...' || /^---(?:\s|$)/.test(trimmed);
  }
  private skipIgnored(): void {
    while (this.i < this.lines.length) {
      const trimmed = (this.lines[this.i] ?? '').trim();
      if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('%')) { this.i++; continue; }
      return;
    }
  }
  /** Index of the next meaningful line at or after `from`, or -1. */
  private nextMeaningful(from: number): number {
    for (let j = from; j < this.lines.length; j++) {
      const trimmed = (this.lines[j] ?? '').trim();
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      return j;
    }
    return -1;
  }

  parse(): unknown {
    // Skip directives and the opening document marker.
    while (this.i < this.lines.length) {
      const trimmed = (this.lines[this.i] ?? '').trim();
      if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('%') || /^---(?:\s|$)/.test(trimmed)) {
        if (/^---\s+\S/.test(trimmed)) break; // "--- value" inline document
        this.i++;
        continue;
      }
      break;
    }
    if (this.i >= this.lines.length) return null;
    const first = this.i;
    const inlineDoc = /^---\s+(\S.*)$/.exec((this.lines[first] ?? '').trim());
    let value: unknown;
    if (inlineDoc) {
      const rest = inlineDoc[1];
      this.i = first + 1;
      value = this.nodeFromText(rest, -1, first + 1, false);
    } else {
      this.skipIgnored();
      if (this.i >= this.lines.length) return null;
      value = this.parseBlock(this.indentOf(this.i), -1);
    }
    // Trailing content that is not another document is an error worth surfacing.
    const rest = this.nextMeaningful(this.i);
    if (rest >= 0 && !this.isDocBoundary(rest)) {
      this.fail(rest + 1, 'unexpected content after the document value');
    }
    return value;
  }

  private parseBlock(indent: number, parentIndent: number): unknown {
    this.skipIgnored();
    if (this.i >= this.lines.length) return null;
    const content = this.contentOf(this.i);
    if (this.isDocBoundary(this.i)) return null;
    if (content === '-' || /^-\s/.test(content)) return this.parseSequence(indent);
    if (content.startsWith('? ') || this.splitKey(content) !== null) return this.parseMapping(indent);
    // Scalar node occupying this line.
    const lineNo = this.i + 1;
    const text = content;
    this.i++;
    return this.nodeFromText(text, parentIndent, lineNo, false);
  }

  /** Split "key: rest" honoring quotes and flow depth. Null when not a key. */
  private splitKey(content: string): { key: string; quoted: boolean; rest: string } | null {
    if (content.startsWith('"') || content.startsWith("'")) {
      try {
        const token = readQuotedToken(content, 0, 1);
        let j = token.end;
        while (content[j] === ' ') j++;
        if (content[j] !== ':') return null;
        const next = content[j + 1];
        if (next !== undefined && next !== ' ' && next !== '\t') return null;
        return { key: token.value, quoted: true, rest: content.slice(j + 1) };
      } catch { return null; }
    }
    let depth = 0;
    let quote = '';
    for (let i = 0; i < content.length; i++) {
      const c = content[i];
      if (quote === '"') { if (c === '\\') i++; else if (c === '"') quote = ''; continue; }
      if (quote === "'") { if (c === "'" && content[i + 1] === "'") i++; else if (c === "'") quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') depth--;
      else if (c === ':' && depth === 0) {
        const next = content[i + 1];
        if (next === undefined || next === ' ' || next === '\t') {
          return { key: content.slice(0, i).trim(), quoted: false, rest: content.slice(i + 1) };
        }
      }
    }
    return null;
  }

  private parseMapping(indent: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const merges: unknown[] = [];
    for (;;) {
      this.skipIgnored();
      if (this.i >= this.lines.length || this.isDocBoundary(this.i)) break;
      const lineIndent = this.indentOf(this.i);
      if (lineIndent < indent) break;
      if (lineIndent > indent) this.fail(this.i + 1, 'unexpected indentation in mapping');
      const content = this.contentOf(this.i);
      if (content === '-' || /^-\s/.test(content)) break;
      const lineNo = this.i + 1;
      // Explicit key form: "? key" then ": value" on the next line.
      if (content.startsWith('? ')) {
        const keyText = stripComment(content.slice(2)).trim();
        const key = keyText.startsWith('"') || keyText.startsWith("'")
          ? readQuotedToken(keyText, 0, lineNo).value : String(yamlScalar(keyText));
        this.i++;
        this.skipIgnored();
        if (this.i >= this.lines.length || this.indentOf(this.i) !== indent || !this.contentOf(this.i).startsWith(':')) {
          this.fail(lineNo, 'expected ":" after explicit key');
        }
        const rest = this.contentOf(this.i).slice(1);
        this.i++;
        const value = this.nodeFromText(rest, indent, lineNo, true);
        if (key === '<<') merges.push(value); else out[key] = value;
        continue;
      }
      const split = this.splitKey(content);
      if (!split) this.fail(lineNo, 'expected a mapping key');
      if (!split.quoted && (split.key.startsWith('[') || split.key.startsWith('{'))) {
        this.fail(lineNo, 'complex mapping keys are not supported');
      }
      const key = split.quoted ? split.key : String(yamlScalar(split.key));
      this.i++;
      const value = this.nodeFromText(split.rest, indent, lineNo, true);
      if (key === '<<') merges.push(value);
      else out[key] = value;
    }
    return applyMerges(out, merges);
  }

  private parseSequence(indent: number): unknown[] {
    const out: unknown[] = [];
    for (;;) {
      this.skipIgnored();
      if (this.i >= this.lines.length || this.isDocBoundary(this.i)) break;
      const lineIndent = this.indentOf(this.i);
      if (lineIndent < indent) break;
      if (lineIndent > indent) this.fail(this.i + 1, 'unexpected indentation in sequence');
      const content = this.contentOf(this.i);
      if (!(content === '-' || /^-\s/.test(content))) break;
      const lineNo = this.i + 1;
      const afterDash = content.slice(1);
      const spaces = afterDash.length - afterDash.replace(/^ +/, '').length;
      const itemText = afterDash.trim();
      if (!itemText || itemText.startsWith('#')) {
        this.i++;
        out.push(this.nestedValue(indent, lineNo));
        continue;
      }
      // Rewrite "- item" as a virtual line at the item's column so nested
      // block parsing (mapping/sequence/scalar) applies uniformly.
      const col = indent + 1 + spaces;
      const raw = this.lines[this.i] ?? '';
      this.lines[this.i] = ' '.repeat(col) + raw.slice(col);
      out.push(this.parseBlock(col, indent));
    }
    return out;
  }

  /** Value for an empty sequence item. A dash at the same indent is the next
   * sibling item, never a nested value (unlike a mapping value). */
  private nestedValue(parentIndent: number, lineNo: number): unknown {
    const next = this.nextMeaningful(this.i);
    if (next < 0 || this.isDocBoundary(next)) return null;
    if (this.indentOf(next) > parentIndent) {
      this.i = next;
      return this.parseBlock(this.indentOf(next), parentIndent);
    }
    void lineNo;
    return null;
  }

  /**
   * Parse the value text following a key (or dash, or explicit key).
   * `this.i` already points past the line the text came from.
   */
  private nodeFromText(rawText: string, parentIndent: number, lineNo: number, allowSeqAtParent: boolean): unknown {
    let text = rawText.trim();
    let anchor: string | null = null;
    let forceString = false;
    for (;;) {
      if (text.startsWith('&')) {
        const m = /^&([^\s\[\]{},]+)(?:\s+([\s\S]*))?$/.exec(text);
        if (!m) this.fail(lineNo, 'malformed anchor');
        anchor = m[1];
        text = (m[2] ?? '').trim();
        continue;
      }
      if (text.startsWith('!')) {
        const m = /^!(\S*)(?:\s+([\s\S]*))?$/.exec(text);
        if (!m) this.fail(lineNo, 'malformed tag');
        if (m[1].startsWith('!str') || text.startsWith('!!str')) forceString = true;
        text = (m[2] ?? '').trim();
        continue;
      }
      break;
    }
    text = stripComment(text).trim();
    let value: unknown;
    if (text === '') {
      const next = this.nextMeaningful(this.i);
      if (next < 0 || this.isDocBoundary(next)) value = null;
      else {
        const nextIndent = this.indentOf(next);
        const content = this.contentOf(next);
        if (nextIndent > parentIndent) {
          this.i = next;
          value = this.parseBlock(nextIndent, parentIndent);
        } else if (allowSeqAtParent && nextIndent === parentIndent && (content === '-' || /^-\s/.test(content))) {
          this.i = next;
          value = this.parseSequence(parentIndent);
        } else value = null;
      }
    } else if (/^[|>]/.test(text) && /^[|>](?:[+-]?\d?|\d[+-]?)?$/.test(text)) {
      value = this.readBlockScalar(text, parentIndent, lineNo);
    } else {
      value = this.inlineValue(text, parentIndent, lineNo, forceString);
    }
    if (anchor) this.anchors.set(anchor, value);
    return value;
  }

  private inlineValue(text: string, parentIndent: number, lineNo: number, forceString: boolean): unknown {
    const first = text[0];
    if (first === '[' || first === '{') {
      let gathered = text;
      while (!flowBalanced(gathered)) {
        if (this.i >= this.lines.length) this.fail(lineNo, 'unterminated flow collection');
        gathered += '\n' + (this.lines[this.i] ?? '');
        this.i++;
      }
      const reader = new FlowReader(gathered, this.anchors, lineNo);
      const value = reader.parseValue();
      reader.finish();
      return value;
    }
    if (first === '"' || first === "'") {
      let gathered = text;
      let cursor = this.i;
      for (;;) {
        try {
          const token = readQuotedToken(gathered, 0, lineNo);
          this.i = cursor;
          return token.value;
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'UNTERMINATED') throw error;
          if (cursor >= this.lines.length) this.fail(lineNo, 'unterminated quoted string');
          gathered += '\n' + (this.lines[cursor] ?? '');
          cursor++;
        }
      }
    }
    if (first === '*') {
      const m = /^\*([^\s#]+)/.exec(text);
      if (!m) this.fail(lineNo, 'malformed alias');
      if (!this.anchors.has(m[1])) this.fail(lineNo, `unknown anchor "${m[1]}"`);
      return this.anchors.get(m[1]);
    }
    // Plain scalar, possibly folded across more-indented continuation lines.
    const segments: string[] = [stripComment(text).trim()];
    let pendingBlanks = 0;
    while (this.i < this.lines.length) {
      const raw = this.lines[this.i] ?? '';
      if (raw.trim() === '') { pendingBlanks++; this.i++; continue; }
      if (this.indentOf(this.i) <= parentIndent || this.isDocBoundary(this.i)) break;
      if (pendingBlanks) segments.push('\n'.repeat(pendingBlanks));
      segments.push(stripComment(raw.trim()).trim());
      pendingBlanks = 0;
      this.i++;
    }
    let joined = '';
    for (const seg of segments) {
      if (joined === '') joined = seg.startsWith('\n') ? seg.slice(1) : seg;
      else joined += (/^\n+$/.test(seg) ? seg : ' ') + seg;
    }
    joined = joined.trim();
    if (forceString) return joined;
    return yamlScalar(joined);
  }

  private readBlockScalar(header: string, parentIndent: number, lineNo: number): string {
    const style = header[0];
    const modifiers = header.slice(1);
    const chomp = modifiers.includes('+') ? '+' : modifiers.includes('-') ? '-' : '';
    const digit = /\d/.exec(modifiers)?.[0];
    const collected: { text: string; blank: boolean; more: boolean }[] = [];
    let blockIndent: number | null = digit ? parentIndent + Number(digit) : null;
    while (this.i < this.lines.length) {
      const raw = this.lines[this.i] ?? '';
      if (raw.trim() === '') { collected.push({ text: '', blank: true, more: false }); this.i++; continue; }
      const indent = this.indentOf(this.i);
      if (blockIndent === null) {
        if (indent <= parentIndent) break;
        blockIndent = indent;
      }
      if (indent < blockIndent) break;
      collected.push({ text: raw.slice(blockIndent), blank: false, more: indent > blockIndent });
      this.i++;
    }
    void lineNo;
    let body: string;
    if (style === '|') {
      body = collected.map(entry => entry.text + '\n').join('');
    } else {
      // Folded style: a single break between ordinary lines becomes a
      // space; each additional break (blank lines) becomes one newline.
      body = '';
      let pendingBlanks = 0;
      let started = false;
      let prevMore = false;
      for (const entry of collected) {
        if (entry.blank) { pendingBlanks++; continue; }
        if (!started) {
          body += '\n'.repeat(pendingBlanks) + entry.text;
          started = true;
        } else if (pendingBlanks === 0) {
          body += (prevMore || entry.more ? '\n' : ' ') + entry.text;
        } else {
          body += '\n'.repeat(pendingBlanks) + entry.text;
        }
        prevMore = entry.more;
        pendingBlanks = 0;
      }
      if (started) body += '\n'.repeat(pendingBlanks + 1);
    }
    const hasContent = collected.some(entry => !entry.blank);
    if (!hasContent) return '';
    if (chomp === '-') return body.replace(/\n+$/, '');
    if (chomp === '+') return body;
    return body.replace(/\n+$/, '') + '\n';
  }
}

export function parseYaml(source: string): unknown {
  if (source.length > 10_000_000) throw new Error('YAML document is too large to preview');
  return new YamlParser(source).parse();
}

export function parseDataDocument(source: string, kind: DataKind): unknown {
  return kind === 'json' ? parseJson(source) : parseYaml(source);
}
