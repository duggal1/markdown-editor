import { memo, useEffect, useState } from 'react';
import type { AccentTheme } from '../lib/accentTheme';
import { ARCHITECTURE_INKS, architectureColors, architectureInk, sketchOutline, diagramDisplaySize, diagramTint } from '../lib/architectureStyle';

type DiagramStyle = 'sketch' | 'clean';
type Tone = 'light' | 'dark';
type RenderedDiagram = { url: string; width?: number; height?: number };
const SVG_NS = 'http://www.w3.org/2000/svg';

// Layout and semantics come from Mermaid; Flow owns the vector finish.
// Work in an isolated XML document and return an inert SVG image.
function finishFlowchart(svg: string, accent: AccentTheme, style: DiagramStyle, tone: Tone): string {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg') return svg;
  const nodes = Array.from(root.querySelectorAll<SVGGElement>('g.node'));
  const nodeColors = architectureColors(nodes.length, accent);
  const ink = architectureInk(tone);
  nodes.forEach((node, i) => {
    const color = nodeColors[i];
    const shapes = Array.from(node.children).filter((el): el is SVGElement => el instanceof SVGElement || el.namespaceURI === SVG_NS)
      .filter(el => ['rect','path','polygon','circle','ellipse'].includes(el.localName));
    shapes.forEach(shape => {
      shape.style.setProperty('stroke', color, 'important');
      shape.style.setProperty('fill', color, 'important');
      shape.style.setProperty('fill-opacity', '.10', 'important');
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
      outline.style.setProperty('fill', color, 'important');
      outline.style.setProperty('fill-opacity', '.10', 'important');
      outline.style.setProperty('stroke', color, 'important');
      outline.style.setProperty('stroke-width','1.9px','important');
      outline.style.setProperty('stroke-linecap','round','important');
      outline.style.setProperty('stroke-linejoin','round','important');
      // Keep the original geometry for Mermaid's layout but paint the softer outline.
      shape.style.setProperty('opacity','0','important');
      node.insertBefore(outline, shape.nextSibling);
      const pencil = outline.cloneNode(true) as SVGElement;
      pencil.style.setProperty('fill','none','important');
      pencil.style.setProperty('stroke-width','.7px','important');
      pencil.setAttribute('opacity','.55');
      pencil.setAttribute('d', sketchOutline(x,y,w,h,1));
      node.insertBefore(pencil, outline.nextSibling);
    });
  });
  const edges = Array.from(root.querySelectorAll<SVGPathElement>('path.flowchart-link'));
  edges.forEach((edge, i) => {
    const color = ink;
    const dashed = /edge-pattern-(dotted|dashed)/.test(edge.getAttribute('class') || '') ||
      (edge.hasAttribute('stroke-dasharray') && edge.getAttribute('stroke-dasharray') !== 'none') ||
      Boolean(edge.style.strokeDasharray && edge.style.strokeDasharray !== 'none');
    edge.style.setProperty('stroke', color, 'important');
    edge.style.setProperty('stroke-width', style === 'sketch' ? '1.65px' : '1.35px', 'important');
    edge.style.setProperty('stroke-linecap','round','important');
    edge.style.setProperty('stroke-linejoin','round','important');
    if (style === 'sketch' && dashed) edge.style.setProperty('stroke-dasharray','1 5','important');
    if (style === 'sketch' && !dashed) edge.style.setProperty('stroke-dasharray','2 5','important');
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

// Apply a consistent surface to every Mermaid family without replacing
// relationship geometry, labels, markers, cardinality or authored layout.
function finishDiagramSurface(svg: string, accent: AccentTheme, style: DiagramStyle, tone: Tone) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg') return {svg, size: null};
  const primary = ARCHITECTURE_INKS[accent], surface = tone === 'dark' ? '#0a0a0a' : '#f5f5f5';
  const tinted = diagramTint(primary, tone), ink = architectureInk(tone);
  const size = diagramDisplaySize(root.getAttribute('viewBox'));
  if (size) {
    root.setAttribute('width', String(size.width)); root.setAttribute('height', String(size.height));
    root.style.removeProperty('max-width'); root.style.removeProperty('width'); root.style.removeProperty('height');
  }
  const paint = (el: SVGElement, key: string, value: string) => el.style.setProperty(key, value, 'important');
  root.querySelectorAll<SVGElement>('g.cluster > rect, g.cluster > path, rect.cluster, rect.stateGroup, .statediagram-cluster > rect').forEach(el => {
    paint(el,'fill',surface); paint(el,'fill-opacity','1'); paint(el,'stroke','none'); paint(el,'filter','none');
    if (el.localName === 'rect') { el.setAttribute('rx','14'); el.setAttribute('ry','14'); paint(el,'rx','14px'); paint(el,'ry','14px'); }
  });
  root.querySelectorAll<SVGElement>('rect.actor, g.actor > rect, rect.actor-top, rect.actor-bottom, rect.labelBox, rect.activation0, rect.activation1, rect.activation2').forEach(el => {
    paint(el,'fill',tinted); paint(el,'stroke',primary); paint(el,'stroke-width','1.2px');
    if (!/activation/.test(el.getAttribute('class') || '')) {
      el.setAttribute('rx','8'); el.setAttribute('ry','8'); paint(el,'rx','8px'); paint(el,'ry','8px');
    }
  });
  root.querySelectorAll<SVGElement>('.actor-line, .messageLine0, .messageLine1, .relationshipLine, .transition, .relation, .loopLine').forEach(el => {
    paint(el,'stroke',ink); paint(el,'stroke-linecap','round');
  });
  // ER/class shapes are authored by Mermaid (including their internal
  // compartments). Round outer rectangles only, not the internal grid.
  root.querySelectorAll<SVGElement>('rect.entityBox, rect.classBox, g.classGroup > rect, g.entity > rect, rect.basic').forEach(el => {
    el.setAttribute('rx','8'); el.setAttribute('ry','8'); paint(el,'rx','8px'); paint(el,'ry','8px');
    paint(el,'fill',tinted); paint(el,'stroke',primary);
    if (style === 'sketch') paint(el,'stroke-linejoin','round');
  });
  root.querySelectorAll<SVGElement>('rect.section, rect.section0, rect.section1, rect.section2, rect.section3').forEach(el => {
    el.setAttribute('rx','8'); el.setAttribute('ry','8'); paint(el,'stroke','none');
  });
  return {svg: new XMLSerializer().serializeToString(root), size};
}

let nextId = 0;
// Mermaid uses shared configuration. Serialize rendering across virtualized
// blocks so a theme change never leaks into a different diagram.
let renderQueue: Promise<unknown> = Promise.resolve();
const cache = new Map<string, RenderedDiagram>();

function renderDiagram(source: string, theme: Tone, style: DiagramStyle, accent: AccentTheme, current: () => boolean): Promise<RenderedDiagram | null> {
  const key = JSON.stringify([source, theme, style, accent]);
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  const job = renderQueue.then(async () => {
    if (!current()) return null;
    const existing = cache.get(key);
    if (existing) return existing;
    if (source.length > 50_000) throw new Error('Diagram exceeds the preview limit.');
    const { default: mermaid } = await import('mermaid');
    if (!current()) return null;
    const ink = theme === 'dark' ? '#f4f4f5' : '#18181b';
    const surface = theme === 'dark' ? '#0a0a0a' : '#fafafa';
    const flowchart = /^\s*(?:%%[^\n]*\n\s*)*(?:flowchart|graph)\s/i.test(source);
    const primary = ARCHITECTURE_INKS[accent];
    const tinted = diagramTint(primary, theme);
    const sequence = /^\s*(?:%%[^\n]*\n\s*)*sequenceDiagram\b/i.test(source);
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', maxTextSize: 50_000, maxEdges: 300,
      theme: 'base', look: !flowchart && !sequence && style === 'sketch' ? 'handDrawn' : 'classic', handDrawnSeed: 42,
      fontFamily: 'Instrument Sans Variable, system-ui, sans-serif',
      themeVariables: { darkMode: theme === 'dark', background: surface, primaryColor: tinted,
        primaryTextColor: ink, primaryBorderColor: primary, lineColor: architectureInk(theme),
        secondaryColor: tinted, tertiaryColor: surface, textColor: ink, edgeLabelBackground: surface, fontSize: '14px',
        clusterBkg: surface, clusterBorder: surface, actorBkg: tinted, actorBorder: primary, actorTextColor: ink,
        actorLineColor: architectureInk(theme), signalColor: architectureInk(theme), signalTextColor: ink,
        labelBoxBkgColor: tinted, labelBoxBorderColor: primary, labelTextColor: ink, loopTextColor: ink,
        activationBkgColor: tinted, activationBorderColor: primary, noteBkgColor: surface, noteBorderColor: primary,
        noteTextColor: ink, sequenceNumberColor: surface, mainBkg: tinted, classText: ink,
        sectionBkgColor: surface, altSectionBkgColor: theme === 'dark' ? '#101010' : '#f1f1f1',
        sectionBkgColor2: surface, taskBkgColor: tinted, taskBorderColor: primary, taskTextColor: ink },
      flowchart: { htmlLabels: false, curve: 'basis', nodeSpacing: 42, rankSpacing: 58, padding: 16, useMaxWidth: false },
      sequence: { useMaxWidth: false, actorMargin: 48, diagramMarginX: 16, diagramMarginY: 18, messageMargin: 38 },
      er: { useMaxWidth: false },
      class: { useMaxWidth: false },
      state: { useMaxWidth: false },
      gantt: { useMaxWidth: false, barHeight: 24, barGap: 8, fontSize: 13, sectionFontSize: 13 },
    });
    const id = 'flow-architecture-' + ++nextId;
    try {
      const { svg } = await mermaid.render(id, source);
      // An image document cannot execute the diagram's scripts or click handlers.
      const finished = finishDiagramSurface(flowchart ? finishFlowchart(svg, accent, style, theme) : svg, accent, style, theme);
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(finished.svg);
      const rendered = { url, ...finished.size };
      cache.set(key, rendered);
      while (cache.size > 24) cache.delete(cache.keys().next().value!);
      return rendered;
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
  const [result, setResult] = useState<({ key: string; failed?: boolean } & Partial<RenderedDiagram>) | null>(null);
  const [fit, setFit] = useState(false);
  const key = JSON.stringify([source, theme, style, accent]);
  useEffect(() => {
    let active = true;
    renderDiagram(source, theme, style, accent, () => active).then(rendered => {
      if (active && rendered) setResult({ key, ...rendered });
    }, () => { if (active) setResult({ key, failed: true }); });
    return () => { active = false; };
  }, [source, theme, style, accent, key]);
  const visible = result?.key === key ? result : null;
  return <figure className="flow-architecture">
    <div className={'flow-architecture-stage' + (fit ? ' is-fit' : '')} tabIndex={0} aria-label="Scrollable architecture diagram">
      {visible?.url ? <img src={visible.url} width={visible.width} height={visible.height} alt="Architecture diagram; expand Mermaid source for text." draggable={false} />
        : <figcaption role="status">{visible?.failed ? 'Unable to render this diagram.' : 'Rendering diagram…'}</figcaption>}
    </div>
    <div className="flow-architecture-footer"><details open={visible?.failed || undefined}><summary>Mermaid source</summary><pre>{source}</pre></details>
      {visible?.url && <button type="button" className="flow-diagram-fit" aria-pressed={fit} onClick={() => setFit(v => !v)}>{fit ? 'Actual size' : 'Fit width'}</button>}</div>
  </figure>;
});
