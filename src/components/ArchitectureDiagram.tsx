import { memo, useEffect, useState } from 'react';

type DiagramStyle = 'sketch' | 'clean';
type Tone = 'light' | 'dark';
const PALETTE = ['#2563eb', '#ea580c', '#16a34a', '#9333ea', '#0891b2', '#db2777'];
let nextId = 0;
// Mermaid uses shared configuration. Serialize rendering across virtualized
// blocks so a theme change never leaks into a different diagram.
let renderQueue: Promise<unknown> = Promise.resolve();
const cache = new Map<string, string>();

function renderDiagram(source: string, theme: Tone, style: DiagramStyle, current: () => boolean): Promise<string> {
  const key = JSON.stringify([source, theme, style]);
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  const job = renderQueue.then(async () => {
    if (!current()) return '';
    const existing = cache.get(key);
    if (existing) return existing;
    if (source.length > 50_000) throw new Error('Diagram exceeds the preview limit.');
    const { default: mermaid } = await import('mermaid');
    if (!current()) return '';
    const ink = theme === 'dark' ? '#f4f4f5' : '#18181b';
    const surface = theme === 'dark' ? '#141414' : '#fafafa';
    const rules = PALETTE.map((color, i) =>
      '.node:nth-child(6n+' + (i + 1) + ') :is(rect, polygon, circle, ellipse, path) { stroke:' + color + ' !important; }'
    ).join('\n');
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', maxTextSize: 50_000, maxEdges: 300,
      theme: 'base', look: style === 'sketch' ? 'handDrawn' : 'classic', handDrawnSeed: 42,
      fontFamily: 'Instrument Sans, system-ui, sans-serif',
      themeVariables: { darkMode: theme === 'dark', background: surface, primaryColor: surface,
        primaryTextColor: ink, primaryBorderColor: PALETTE[0], lineColor: theme === 'dark' ? '#a1a1aa' : '#71717a',
        secondaryColor: surface, tertiaryColor: surface, textColor: ink, edgeLabelBackground: surface, fontSize: '14px' },
      flowchart: { htmlLabels: false, curve: 'linear', nodeSpacing: 30, rankSpacing: 38, padding: 12 },
      themeCSS: rules,
    });
    const id = 'flow-architecture-' + ++nextId;
    try {
      const { svg } = await mermaid.render(id, source);
      // An image document cannot execute the diagram's scripts or click handlers.
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      cache.set(key, url);
      while (cache.size > 24) cache.delete(cache.keys().next().value!);
      return url;
    } finally {
      // Mermaid can leave a temporary container behind when parsing fails.
      document.getElementById('d' + id)?.remove();
      document.getElementById(id)?.remove();
    }
  });
  renderQueue = job.catch(() => undefined);
  return job;
}

export default memo(function ArchitectureDiagram({ source, theme, style }: { source: string; theme: Tone; style: DiagramStyle }) {
  const [result, setResult] = useState<{ key: string; url?: string; failed?: boolean } | null>(null);
  const key = JSON.stringify([source, theme, style]);
  useEffect(() => {
    let active = true;
    renderDiagram(source, theme, style, () => active).then(url => {
      if (active && url) setResult({ key, url });
    }, () => { if (active) setResult({ key, failed: true }); });
    return () => { active = false; };
  }, [source, theme, style, key]);
  const visible = result?.key === key ? result : null;
  return <figure className="flow-architecture">
    <div className="flow-architecture-stage">
      {visible?.url ? <img src={visible.url} alt="Architecture diagram; expand Mermaid source for text." draggable={false} />
        : <figcaption role="status">{visible?.failed ? 'Unable to render this diagram.' : 'Rendering diagram…'}</figcaption>}
    </div>
    <details open={visible?.failed || undefined}><summary>Mermaid source</summary><pre>{source}</pre></details>
  </figure>;
});
