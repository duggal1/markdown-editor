import { memo, useEffect, useState } from 'react';
import type { AccentTheme } from '../lib/accentTheme';
import { ARCHITECTURE_INKS, architectureColors, sketchOutline } from '../lib/architectureStyle';

type DiagramStyle = 'sketch' | 'clean';
type Tone = 'light' | 'dark';
const SVG_NS = 'http://www.w3.org/2000/svg';

// Layout and semantics come from Mermaid; Flow owns the vector finish.
// Work in an isolated XML document and return an inert SVG image.
function finishFlowchart(svg: string, accent: AccentTheme, style: DiagramStyle, surface: string): string {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg') return svg;
  const nodes = Array.from(root.querySelectorAll<SVGGElement>('g.node'));
  const nodeColors = architectureColors(nodes.length, accent);
  nodes.forEach((node, i) => {
    const color = nodeColors[i];
    const shapes = Array.from(node.children).filter((el): el is SVGElement => el instanceof SVGElement || el.namespaceURI === SVG_NS)
      .filter(el => ['rect','path','polygon','circle','ellipse'].includes(el.localName));
    shapes.forEach(shape => {
      shape.style.setProperty('stroke', color, 'important');
      shape.style.setProperty('stroke-width', style === 'sketch' ? '1.65px' : '1.35px', 'important');
      shape.style.setProperty('stroke-linecap', 'round', 'important');
      shape.style.setProperty('stroke-linejoin', 'round', 'important');
      if (shape.localName !== 'rect') return;
      const x = Number(shape.getAttribute('x') || 0), y = Number(shape.getAttribute('y') || 0);
      const w = Number(shape.getAttribute('width')), h = Number(shape.getAttribute('height'));
      if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0) return;
      const radius = Math.min(12,w/4,h/4);
      shape.setAttribute('rx', String(radius)); shape.setAttribute('ry', String(radius));
      shape.style.setProperty('rx', radius+'px', 'important');
      shape.style.setProperty('ry', radius+'px', 'important');
      if (style !== 'sketch') return;
      const outline = doc.createElementNS(SVG_NS, 'path');
      outline.setAttribute('d', sketchOutline(x,y,w,h));
      outline.setAttribute('pointer-events','none');
      outline.style.setProperty('fill', surface, 'important');
      outline.style.setProperty('stroke', color, 'important');
      outline.style.setProperty('stroke-width','1.6px','important');
      outline.style.setProperty('stroke-linecap','round','important');
      outline.style.setProperty('stroke-linejoin','round','important');
      // Keep the original geometry for Mermaid's layout but paint the softer outline.
      shape.style.setProperty('opacity','0','important');
      node.insertBefore(outline, shape.nextSibling);
      const pencil = outline.cloneNode(true) as SVGElement;
      pencil.style.setProperty('fill','none','important');
      pencil.style.setProperty('stroke-width','.7px','important');
      pencil.setAttribute('opacity','.32');
      pencil.setAttribute('transform','translate(.65 -.55)');
      node.insertBefore(pencil, outline.nextSibling);
    });
  });
  const edges = Array.from(root.querySelectorAll<SVGPathElement>('path.flowchart-link'));
  const colors = architectureColors(edges.length, accent);
  edges.forEach((edge, i) => {
    const color = colors[i];
    const dashed = /edge-pattern-(dotted|dashed)/.test(edge.getAttribute('class') || '') ||
      (edge.hasAttribute('stroke-dasharray') && edge.getAttribute('stroke-dasharray') !== 'none') ||
      Boolean(edge.style.strokeDasharray && edge.style.strokeDasharray !== 'none');
    edge.style.setProperty('stroke', color, 'important');
    edge.style.setProperty('stroke-width', style === 'sketch' ? '1.65px' : '1.35px', 'important');
    edge.style.setProperty('stroke-linecap','round','important');
    edge.style.setProperty('stroke-linejoin','round','important');
    if (style === 'sketch' && dashed) edge.style.setProperty('stroke-dasharray','1 5','important');
    // For ordinary authored solid edges, a fine continuous underlay preserves
    // meaning while a dotted pencil pass adds texture to selected connections.
    if (style === 'sketch' && !dashed && i % 3 === 1) {
      const texture = edge.cloneNode(true) as SVGPathElement;
      texture.removeAttribute('id'); texture.removeAttribute('marker-start'); texture.removeAttribute('marker-end');
      texture.style.removeProperty('marker-start'); texture.style.removeProperty('marker-end');
      texture.style.setProperty('stroke-dasharray','1 6','important');
      texture.style.setProperty('stroke-width','2.1px','important');
      texture.style.setProperty('opacity','.85','important');
      texture.setAttribute('pointer-events','none');
      edge.style.setProperty('stroke-width','.8px','important');
      edge.style.setProperty('stroke-opacity','.65','important');
      edge.parentNode?.insertBefore(texture, edge);
    }
    for (const attr of ['marker-start','marker-end'] as const) {
      const value = edge.getAttribute(attr) || edge.style.getPropertyValue(attr);
      const id = value?.match(/#([^)'"]+)/)?.[1];
      const original = id ? doc.getElementById(id) : null;
      if (!original || original.localName !== 'marker') continue;
      const marker = original.cloneNode(true) as SVGElement;
      const markerId = id+'-flow-'+i+'-'+attr;
      marker.id = markerId;
      marker.querySelectorAll<SVGElement>('path,polygon,polyline,line,circle').forEach(el => {
        el.style.setProperty('stroke',color,'important');
        if (el.localName !== 'line' && el.localName !== 'polyline' && el.getAttribute('fill') !== 'none') el.style.setProperty('fill',color,'important');
        el.style.setProperty('stroke-linecap','round','important');
        el.style.setProperty('stroke-linejoin','round','important');
      });
      original.parentNode?.appendChild(marker);
      edge.setAttribute(attr,'url(#'+markerId+')');
      edge.style.setProperty(attr,'url(#'+markerId+')','important');
    }
  });
  return new XMLSerializer().serializeToString(root);
}
let nextId = 0;
// Mermaid uses shared configuration. Serialize rendering across virtualized
// blocks so a theme change never leaks into a different diagram.
let renderQueue: Promise<unknown> = Promise.resolve();
const cache = new Map<string, string>();

function renderDiagram(source: string, theme: Tone, style: DiagramStyle, accent: AccentTheme, current: () => boolean): Promise<string> {
  const key = JSON.stringify([source, theme, style, accent]);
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
    const flowchart = /^\s*(?:%%[^\n]*\n\s*)*(?:flowchart|graph)\s/i.test(source);
    const primary = ARCHITECTURE_INKS[accent];
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', maxTextSize: 50_000, maxEdges: 300,
      theme: 'base', look: !flowchart && style === 'sketch' ? 'handDrawn' : 'classic', handDrawnSeed: 42,
      fontFamily: 'Instrument Sans Variable, system-ui, sans-serif',
      themeVariables: { darkMode: theme === 'dark', background: surface, primaryColor: surface,
        primaryTextColor: ink, primaryBorderColor: primary, lineColor: theme === 'dark' ? '#a1a1aa' : '#71717a',
        secondaryColor: surface, tertiaryColor: surface, textColor: ink, edgeLabelBackground: surface, fontSize: '14px' },
      flowchart: { htmlLabels: false, curve: 'basis', nodeSpacing: 38, rankSpacing: 50, padding: 14 },
    });
    const id = 'flow-architecture-' + ++nextId;
    try {
      const { svg } = await mermaid.render(id, source);
      // An image document cannot execute the diagram's scripts or click handlers.
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(flowchart ? finishFlowchart(svg, accent, style, surface) : svg);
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

export default memo(function ArchitectureDiagram({ source, theme, style, accent }: { source: string; theme: Tone; style: DiagramStyle; accent: AccentTheme }) {
  const [result, setResult] = useState<{ key: string; url?: string; failed?: boolean } | null>(null);
  const key = JSON.stringify([source, theme, style, accent]);
  useEffect(() => {
    let active = true;
    renderDiagram(source, theme, style, accent, () => active).then(url => {
      if (active && url) setResult({ key, url });
    }, () => { if (active) setResult({ key, failed: true }); });
    return () => { active = false; };
  }, [source, theme, style, accent, key]);
  const visible = result?.key === key ? result : null;
  return <figure className="flow-architecture">
    <div className="flow-architecture-stage">
      {visible?.url ? <img src={visible.url} alt="Architecture diagram; expand Mermaid source for text." draggable={false} />
        : <figcaption role="status">{visible?.failed ? 'Unable to render this diagram.' : 'Rendering diagram…'}</figcaption>}
    </div>
    <details open={visible?.failed || undefined}><summary>Mermaid source</summary><pre>{source}</pre></details>
  </figure>;
});
