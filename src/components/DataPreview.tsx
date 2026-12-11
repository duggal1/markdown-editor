import { memo, useMemo, useState, type ReactNode } from 'react';
import { parseDataDocument, type DataKind } from '../lib/dataFormat';
import { Icon } from './Icons';

const MAX_TREE_NODES = 6000;
const MAX_TREE_DEPTH = 48;
const MAX_SCALAR_TEXT = 400;

function isBranch(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null;
}

function branchEntries(value: Record<string, unknown> | unknown[]): [string, unknown][] {
  return Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as [string, unknown])
    : Object.entries(value);
}

function summarize(value: Record<string, unknown> | unknown[]): string {
  const count = Array.isArray(value) ? value.length : Object.keys(value).length;
  if (Array.isArray(value)) return `${count} item${count === 1 ? '' : 's'}`;
  return `${count} key${count === 1 ? '' : 's'}`;
}

function countNodes(value: unknown): { nodes: number; depth: number } {
  let nodes = 0;
  let depth = 0;
  const seen = new Set<object>();
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length) {
    const [current, level] = stack.pop() as [unknown, number];
    nodes++;
    if (level > depth) depth = level;
    if (nodes > MAX_TREE_NODES) return { nodes, depth };
    if (!isBranch(current) || seen.has(current)) continue;
    seen.add(current);
    for (const [, child] of branchEntries(current)) stack.push([child, level + 1]);
  }
  return { nodes, depth };
}

function ScalarValue({ value, kind }: { value: unknown; kind: DataKind }) {
  if (value === null || value === undefined) return <span className="data-val is-null">null</span>;
  if (typeof value === 'boolean') return <span className="data-val is-bool">{value ? 'true' : 'false'}</span>;
  if (typeof value === 'number') return <span className="data-val is-num">{String(value)}</span>;
  if (typeof value === 'string') {
    const shown = value.length > MAX_SCALAR_TEXT ? value.slice(0, MAX_SCALAR_TEXT) + '…' : value;
    return <span className="data-val is-string">{kind === 'json' ? JSON.stringify(shown) : shown}</span>;
  }
  return <span className="data-val is-null">{String(value)}</span>;
}

function RowLabel({ label, isIndex }: { label: string; isIndex: boolean }) {
  return <>
    <span className={'data-key' + (isIndex ? ' is-index' : '')}>{label}</span>
    {!isIndex && <span className="data-colon">:</span>}
  </>;
}

function DataNode({ label, value, depth, kind, defaultOpen, ancestors, isIndex = false, root = false }: {
  label: string | null;
  value: unknown;
  depth: number;
  kind: DataKind;
  defaultOpen: (depth: number) => boolean;
  ancestors: ReadonlySet<object>;
  isIndex?: boolean;
  root?: boolean;
}) {
  const [open, setOpen] = useState(() => root ? true : defaultOpen(depth));
  if (!isBranch(value)) {
    return <div className="data-row">
      <span className="data-chevron is-empty" aria-hidden="true" />
      {label !== null && <RowLabel label={label} isIndex={isIndex} />}
      <ScalarValue value={value} kind={kind} />
    </div>;
  }
  const circular = ancestors.has(value);
  const tooDeep = depth >= MAX_TREE_DEPTH;
  if (circular || tooDeep) {
    return <div className="data-row">
      <span className="data-chevron is-empty" aria-hidden="true" />
      {label !== null && <RowLabel label={label} isIndex={isIndex} />}
      <span className="data-summary">{circular ? 'circular' : '…'}</span>
    </div>;
  }
  const childAncestors = new Set(ancestors);
  childAncestors.add(value);
  const entries = branchEntries(value);
  const children = (childDepth: number) => entries.map(([childLabel, child]) =>
    <DataNode key={childLabel} label={childLabel} value={child} depth={childDepth} kind={kind}
      defaultOpen={defaultOpen} ancestors={childAncestors} isIndex={Array.isArray(value)} />);
  if (root) {
    return <div className="data-children is-root">{children(depth + 1)}</div>;
  }
  return <div className="data-branch">
    <button type="button" className="data-row is-branch" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>
      <span className={'data-chevron' + (open ? ' is-open' : '')} aria-hidden="true">
        <Icon name="chevron" size={11} /></span>
      {label !== null && <RowLabel label={label} isIndex={isIndex} />}
      {!open && <span className="data-summary">{summarize(value)}</span>}
    </button>
    {open && <div className="data-children">{children(depth + 1)}</div>}
  </div>;
}

function errorLine(source: string, message: string): number | null {
  const yamlLine = /line (\d+)/.exec(message);
  if (yamlLine) return Number(yamlLine[1]);
  const position = /position (\d+)/.exec(message);
  if (position) return source.slice(0, Number(position[1])).split('\n').length;
  return null;
}

function DataPreview({ source, kind, renderSource }: {
  source: string;
  kind: DataKind;
  renderSource?: (code: string, language: string) => ReactNode;
}) {
  const [level, setLevel] = useState<'auto' | 'all' | 'none'>('auto');
  const [copied, setCopied] = useState(false);
  const parsed = useMemo(() => {
    try { return { value: parseDataDocument(source, kind), error: null as string | null }; }
    catch (error) { return { value: undefined, error: error instanceof Error ? error.message : String(error) }; }
  }, [source, kind]);
  const stats = useMemo(() => parsed.error ? null : countNodes(parsed.value), [parsed]);
  const overwhelming = !parsed.error && (stats?.nodes ?? 0) > MAX_TREE_NODES;
  const defaultOpen = level === 'all'
    ? () => true
    : level === 'none'
      ? (depth: number) => depth <= 1
      : (depth: number) => depth < 2;

  async function copy() {
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { setCopied(false); }
  }

  const fallback = renderSource
    ? renderSource(source, kind)
    : <pre className="data-source-fallback" tabIndex={0}>{source}</pre>;
  const line = parsed.error ? errorLine(source, parsed.error) : null;

  return <div className="data-preview">
    <div className="data-header">
      <span className="data-kind"><Icon name={kind === 'json' ? 'braces' : 'list'} size={14} />
        {kind === 'json' ? 'JSON' : 'YAML'}</span>
      {parsed.error
        ? <span className="data-status is-error">invalid</span>
        : <><span className="data-status is-valid" aria-hidden="true" />
            <span className="data-stats">{overwhelming ? 'large document' : `${stats?.nodes ?? 0} nodes · depth ${stats?.depth ?? 0}`}</span></>}
      <span className="data-spacer" />
      {!parsed.error && !overwhelming && isBranch(parsed.value) && <>
        <button type="button" className="data-action" onClick={() => setLevel('all')}>Expand all</button>
        <button type="button" className="data-action" onClick={() => setLevel(level === 'all' ? 'auto' : 'none')}>Collapse</button>
      </>}
      <button type="button" className="data-action" onClick={() => { void copy(); }}>
        <Icon name={copied ? 'check' : 'copy'} size={12} />{copied ? 'Copied' : 'Copy'}
      </button>
    </div>
    {parsed.error ? <>
      <p className="data-error"><strong>Not valid {kind === 'json' ? 'JSON' : 'YAML'}</strong>
        {line ? <span> · line {line}</span> : null}
        <span className="data-error-message">{parsed.error.replace(/^YAML error at line \d+:\s*/, '')}</span></p>
      {fallback}
    </> : overwhelming ? <>
      <p className="data-note">Too large for the tree view — showing source.</p>
      {fallback}
    </> : isBranch(parsed.value)
      ? <div className="data-tree" key={level}>
          <DataNode label={null} value={parsed.value} depth={0} kind={kind}
            defaultOpen={defaultOpen} ancestors={new Set()} root />
        </div>
      : <div className="data-tree"><ScalarValue value={parsed.value} kind={kind} /></div>}
  </div>;
}

export default memo(DataPreview);
