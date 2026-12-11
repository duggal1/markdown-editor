import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { detectRawCode, repairMixedCode } from './code';
import hljs from 'highlight.js/lib/common';
import swift from 'highlight.js/lib/languages/swift';
import rust from 'highlight.js/lib/languages/rust';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';

/**
 * An actual vector/text PDF, not a canvas screenshot of the editor.
 * 595pt A4 page, 48pt horizontal measure, one grayscale typographic system.
 * Parsing and rendering run only after the user chooses Export PDF.
 */
hljs.registerLanguage('swift', swift);
hljs.registerLanguage('rust', rust);

type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
  depth?: number;
  ordered?: boolean;
  start?: number;
  checked?: boolean | null;
  lang?: string | null;
  url?: string;
  alt?: string;
  align?: Array<'left' | 'right' | 'center' | null>;
};
type PdfPart = string | Record<string, unknown>;
type PdfBlock = Record<string, unknown>;
export type PdfImageAssets = ReadonlyMap<string, string>;
export type PdfDensity = 'balanced' | 'compact';
export const PDF_PAGE_MARGINS = { balanced: [48, 48, 48, 42], compact: [48, 40, 48, 38] } as const;
const BLACK = '#101010';
const BODY = '#252525';
const MUTED = '#656565';
const LINK = '#205D9B';
const CODE_COLORS: Record<string, string> = {
  keyword: '#8B3F91', built_in: '#8B3F91', literal: '#8B3F91',
  string: '#167B58', number: '#AD6019', comment: '#76808A',
  title: '#205D9B', function: '#205D9B', class: '#205D9B', type: '#205D9B',
  attr: '#9A4D13', attribute: '#9A4D13', variable: '#9A4D13',
  property: '#9A4D13', meta: '#6A5C99', symbol: '#AD6019',
  regexp: '#167B58', selector: '#205D9B', tag: '#8B3F91', name: '#8B3F91',
};
const LIGHT = '#E5E5E5';
const PAPER = '#FFFFFF';
const WASH = '#F4F4F4';
const contentWidth = 595.28 - 96;

function safeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const value = new URL(url);
    return /^(https?:|mailto:)$/i.test(value.protocol) ? value.href : undefined;
  } catch { return undefined; }
}
function inline(nodes: MdNode[] = [], attrs: Record<string, unknown> = {}): PdfPart[] {
  const out: PdfPart[] = [];
  for (const node of nodes) {
    if (node.type === 'text') {
      if (Object.keys(attrs).length) out.push({ text: node.value || '', ...attrs });
      else out.push(node.value || '');
    } else if (node.type === 'inlineCode') {
      out.push({ text: node.value || '', fontSize: 9.2, color: BLACK, background: '#F0F0F0', ...attrs });
    } else if (node.type === 'strong') out.push(...inline(node.children, { ...attrs, bold: true }));
    else if (node.type === 'emphasis') out.push(...inline(node.children, { ...attrs, italics: true }));
    else if (node.type === 'delete') out.push(...inline(node.children, { ...attrs, decoration: 'lineThrough' }));
    else if (node.type === 'link') {
      const link = safeUrl(node.url);
      out.push(...inline(node.children, {
        ...attrs, color: LINK, decoration: 'underline',
        ...(link ? { link } : {}),
      }));
    } else if (node.type === 'image') {
      const text = node.alt || 'Image';
      const link = safeUrl(node.url);
      out.push({ text, color: MUTED, italics: true, ...(link ? { link } : {}) });
    } else if (node.type === 'break') out.push('\n');
    else if (node.type === 'html') {
      // Raw HTML markup should never be executed or put into PDF content.
      const text = (node.value || '').replace(/<[^>]*>/g, '').trim();
      if (text) out.push({ text, ...attrs });
    } else if (node.children) out.push(...inline(node.children, attrs));
    else if (node.value) out.push({ text: node.value, ...attrs });
  }
  return out.length ? out : [''];
}


function decodeHtml(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, entity: string) => {
    const key = entity.toLowerCase();
    if (key[0] === '#') {
      const hex = key[1] === 'x';
      const code = parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF
        ? String.fromCodePoint(code) : '';
    }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' } as Record<string, string>)[key] || '';
  });
}
/** Convert Highlight.js spans into selectable, colored PDF text instead of rasterized code. */
export function highlightedCode(raw: string, language = ''): PdfPart[] {
  if (!raw) return [' '];
  if (raw.length > 150_000) return [raw];
  let html: string;
  try {
    const lang = language.toLowerCase().split(/[\s,]/)[0];
    const aliases: Record<string, string> = {
      ts: 'typescript', js: 'javascript', py: 'python', sh: 'bash',
      shell: 'bash', yml: 'yaml', rs: 'rust', rb: 'ruby', cxx: 'cpp',
      html: 'xml', svg: 'xml', kt: 'kotlin',
    };
    const recognized = aliases[lang] || lang;
    html = recognized && hljs.getLanguage(recognized)
      ? hljs.highlight(raw, { language: recognized, ignoreIllegals: true }).value
      : lang ? raw.replace(/&/g, '&amp;').replace(/</g, '&lt;')
        : hljs.highlightAuto(raw, ['javascript', 'typescript', 'python', 'json', 'yaml', 'bash', 'xml', 'css']).value;
  } catch { return [raw]; }
  const spans: PdfPart[] = [];
  const styles: string[] = [];
  for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
    if (token.startsWith('<span')) {
      const name = /class="([^"]+)"/.exec(token)?.[1] || '';
      styles.push(name.split(/\s+/).find(s => s.startsWith('hljs-'))?.slice(5) || '');
    } else if (token.startsWith('</span')) styles.pop();
    else if (!token.startsWith('<')) {
      const color = [...styles].reverse().map(style => CODE_COLORS[style]).find(Boolean);
      spans.push({ text: decodeHtml(token), ...(color ? { color } : {}) });
    }
  }
  return spans.length ? spans : [raw];
}

function imageBlock(node: MdNode, images: PdfImageAssets): PdfBlock {
  const source = node.url || '';
  const data = images.get(source) ||
    (/^data:image\/(?:png|jpe?g);base64,/i.test(source) && source.length < 6_000_000 ? source : '');
  if (data) {
    return {
      image: data, fit: [contentWidth, 290], alignment: 'center',
      margin: [0, 9, 0, 13],
    };
  }
  const link = safeUrl(source);
  return {
    text: [{ text: node.alt || 'Image', italics: true, color: MUTED,
      ...(link ? { link, decoration: 'underline' } : {}) }],
    margin: [0, 7, 0, 12],
  };
}

function blocks(nodes: MdNode[], images: PdfImageAssets, inList = false): PdfBlock[] {
  const out: PdfBlock[] = [];
  for (const node of nodes) {
    if (node.type === 'heading') {
      const level = Math.max(1, Math.min(6, node.depth || 2));
      out.push({
        text: inline(node.children),
        style: 'h' + level,
        headlineLevel: level,
        margin: level === 1 ? [0, 4, 0, 14] :
          level === 2 ? [0, 18, 0, 8] : [0, 12, 0, 6],
      });
    } else if (node.type === 'paragraph') {
      const children = node.children || [];
      if (children.length === 1 && children[0].type === 'image') {
        out.push(imageBlock(children[0], images));
      } else {
        out.push({
          text: inline(children), style: 'body',
          margin: inList ? [0, 0, 0, 4] : [0, 0, 0, 9],
        });
      }
    } else if (node.type === 'list') {
      const items = (node.children || []).map(item => {
        const itemBlocks = blocks(item.children || [], images, true);
        if (item.checked !== null && item.checked !== undefined) {
          const prefix = item.checked ? '[x] ' : '[ ] ';
          const first = itemBlocks[0];
          if (first && Array.isArray(first.text)) first.text = [prefix, ...first.text];
          else itemBlocks.unshift({ text: prefix, style: 'body' });
        }
        // A full stack keeps paragraphs and nested lists together as a
        // single logical item. pdfmake paginates long list items as needed.
        return itemBlocks.length === 1 ? itemBlocks[0] : { stack: itemBlocks };
      });
      out.push({
        ...(node.ordered ? { ol: items, start: node.start || 1 } : { ul: items }),
        style: 'list', markerColor: BODY,
        margin: inList ? [8, 2, 0, 6] : [4, 3, 0, 12],
      });
    } else if (node.type === 'code') {
      const label = (node.lang || '').trim().slice(0, 24);
      const raw = node.value || '';
      const content = [
        ...(label ? [{ text: label, style: 'codeLabel', margin: [0, 0, 0, 8] }] : []),
        { text: highlightedCode(raw, label), style: 'code', wordBreak: 'break-all' },
      ];
      out.push({
        table: { widths: ['*'], body: [[{
          stack: content, fillColor: WASH,
          margin: [8, 7, 8, 7],
        }]] },
        layout: {
          hLineWidth: () => 0,
          vLineWidth: () => 0,
          paddingLeft: () => 0, paddingRight: () => 0,
          paddingTop: () => 0, paddingBottom: () => 0,
        },
        margin: [0, 5, 0, 16],
      });
    } else if (node.type === 'blockquote') {
      const body = blocks(node.children || [], images);
      out.push({
        table: { widths: ['*'], body: [[{ stack: body, fillColor: '#FAFAFA' }]] },
        layout: {
          hLineWidth: () => 0,
          vLineWidth: (index: number) => index === 0 ? 2 : 0,
          vLineColor: () => '#777777',
          paddingLeft: () => 13, paddingRight: () => 11,
          paddingTop: () => 10, paddingBottom: () => 7,
        },
        margin: [0, 4, 0, 16],
      });
    } else if (node.type === 'thematicBreak') {
      out.push({
        canvas: [{ type: 'line', x1: 0, y1: 1, x2: contentWidth, y2: 1,
          lineWidth: 0.65, lineColor: LIGHT }],
        margin: [0, 12, 0, 23],
      });
    } else if (node.type === 'table') {
      const rows = node.children || [];
      const columnCount = Math.max(1, ...rows.map(row => (row.children || []).length));
      const body = rows.map((row, rowIndex) =>
        Array.from({ length: columnCount }, (_, col) => {
          const cell = row.children?.[col];
          return {
            text: inline(cell?.children || []),
            style: rowIndex === 0 ? 'tableHead' : 'tableCell',
            fillColor: rowIndex === 0 ? '#F3F3F3' : PAPER,
            alignment: node.align?.[col] || 'left',
          };
        }));
      if (body.length) out.push({
        table: {
          headerRows: 1, dontBreakRows: false,
          widths: Array.from({ length: columnCount }, () => '*'),
          body,
        },
        layout: {
          hLineWidth: (i: number) => i === 0 ? 0 : 0.65,
          vLineWidth: () => 0,
          hLineColor: () => '#DDDDDD',
          paddingTop: () => 6, paddingBottom: () => 6,
          paddingLeft: () => 7, paddingRight: () => 7,
        },
        margin: [0, 7, 0, 17],
      });
    } else if (node.type === 'image') {
      out.push(imageBlock(node, images));
    } else if (node.type === 'html') {
      const readable = (node.value || '').replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (readable) out.push({ text: readable, style: 'body', margin: [0, 0, 0, 9] });
    } else if (node.children) {
      out.push(...blocks(node.children, images, inList));
    } else if (node.value) {
      out.push({ text: node.value, style: 'body', margin: [0, 0, 0, 9] });
    }
  }
  return out;
}

export function parsePdfMarkdown(markdown: string): MdNode {
  const withoutFrontmatter = markdown.replace(
    /^\uFEFF?---\r?\n[\s\S]{0,12000}?\r?\n---\r?\n/, '',
  );
  // Code-only pages are first-class documents: preserve syntax and line
  // breaks as a single code block instead of treating code as loose prose.
  const language = detectRawCode(withoutFrontmatter);
  const source = language && withoutFrontmatter.length < 2_000_000
    ? '\x60\x60\x60' + language + '\n' + withoutFrontmatter.replace(/\n$/, '') +
      '\n\x60\x60\x60'
    : repairMixedCode(withoutFrontmatter).markdown;
  return unified().use(remarkParse).use(remarkGfm).parse(source) as unknown as MdNode;
}

export function pdfImageUrls(markdown: string): string[] {
  return pdfImageUrlsFromTree(parsePdfMarkdown(markdown));
}

export function pdfImageUrlsFromTree(root: MdNode): string[] {
  const urls = new Set<string>();
  const visit = (node: MdNode) => {
    if (node.type === 'image' && node.url && /^https?:\/\//i.test(node.url)) {
      if (urls.size < 24) urls.add(node.url);
    }
    node.children?.forEach(visit);
  };
  visit(root);
  return [...urls];
}

export function buildPdfDefinition(
  markdown: string, title: string, images: PdfImageAssets = new Map(), density: PdfDensity = 'balanced',
): TDocumentDefinitions {
  return buildPdfDefinitionFromTree(parsePdfMarkdown(markdown), title, images, density);
}

export function buildPdfDefinitionFromTree(
  root: MdNode, title: string, images: PdfImageAssets = new Map(), density: PdfDensity = 'balanced',
): TDocumentDefinitions {
  const safeTitle = (title || 'Untitled').trim().slice(0, 160) || 'Untitled';
  const nodes = root.children || [];
  const hasTopHeading = nodes.some(node => node.type === 'heading' && node.depth === 1);
  const content: PdfBlock[] = [];
  if (!hasTopHeading) content.push({
    text: safeTitle, style: 'h1', headlineLevel: 1,
    margin: [0, 2, 0, 21],
  });
  content.push(...blocks(nodes, images));
  if (!content.length) content.push({ text: safeTitle, style: 'h1' });

  const compact = density === 'compact';
  // Scale only vertical whitespace, not font size, horizontal measure, image
  // dimensions, or source. This includes nested lists and code cell stacks.
  const tighten = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(tighten); return; }
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (Array.isArray(node.margin) && node.margin.length === 4) {
      const [l,t,r,b] = node.margin as number[];
      const scale = compact ? .68 : .88;
      node.margin = [l, Math.round(t * scale * 10) / 10, r, Math.round(b * scale * 10) / 10];
    }
    Object.values(node).forEach(tighten);
  };
  tighten(content);
  const definition = {
    info: { title: safeTitle, creator: 'Flow', producer: 'Flow PDF Export' },
    pageSize: 'A4', pageOrientation: 'portrait',
    pageMargins: [...PDF_PAGE_MARGINS[density]],
    content,
    defaultStyle: {
      font: 'Roboto', fontSize: 10.5, color: BODY,
      lineHeight: compact ? 1.28 : 1.36,
    },
    styles: {
      h1: { fontSize: 27, bold: true, color: BLACK, lineHeight: 1.13 },
      h2: { fontSize: 16, bold: true, color: BLACK, lineHeight: 1.21 },
      h3: { fontSize: 12, bold: true, color: BLACK, lineHeight: 1.30 },
      h4: { fontSize: 11.1, bold: true, color: BLACK, lineHeight: 1.32 },
      h5: { fontSize: 10.5, bold: true, color: BLACK, lineHeight: 1.36 },
      h6: { fontSize: 10.3, bold: true, color: MUTED, lineHeight: 1.36 },
      body: { fontSize: 10.5, color: BODY, lineHeight: compact ? 1.28 : 1.36 },
      list: { fontSize: 10.5, color: BODY, lineHeight: compact ? 1.30 : 1.38 },
      code: { fontSize: 9, color: BLACK, lineHeight: compact ? 1.24 : 1.30 },
      codeLabel: { fontSize: 8.1, bold: true, color: MUTED, characterSpacing: 0.5 },
      tableHead: { fontSize: 9.1, bold: true, color: BLACK, lineHeight: 1.3 },
      tableCell: { fontSize: 9.1, color: BODY, lineHeight: compact ? 1.26 : 1.32 },
    },
    header: (page: number) => page === 1 ? { text: '' } : {
      text: safeTitle, color: '#969696', fontSize: 8.2,
      alignment: 'right', margin: [48, 22, 48, 0],
    },
    footer: (page: number, total: number) => ({
      margin: [48, 0, 48, 0],
      stack: [
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: contentWidth, y2: 0,
          lineWidth: 0.5, lineColor: LIGHT }], margin: [0, 0, 0, 6] },
        {
          columns: [
            { text: safeTitle, fontSize: 8, color: MUTED, width: '*' },
            { text: page + ' / ' + total, fontSize: 8, color: MUTED,
              width: 'auto', alignment: 'right' },
          ],
        },
      ],
    }),
    pageBreakBefore: (
      current: { headlineLevel?: number },
      following: unknown[],
      _next: unknown[],
      previous: unknown[],
    ) => Boolean(current.headlineLevel && !following.length && previous.length),
  };
  return definition as unknown as TDocumentDefinitions;
}
