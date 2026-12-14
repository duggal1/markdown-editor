import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { htmlPreviewDocument, looksLikeHtml, HTML_FRAME_PERMISSIONS } from '../lib/htmlPreview';

type PositionEvent = CustomEvent<{ line: number; total: number }>;

export default memo(function HtmlCanvas({ source, embedded = false, scrollRef, theme, followLight = false }: {
  source: string; embedded?: boolean; theme: 'light' | 'dark'; followLight?: boolean;
  scrollRef?: RefObject<HTMLDivElement | null>;
}) {
  const [rendered, setRendered] = useState(source);
  const [ready, setReady] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(source);
  useLayoutEffect(() => { latest.current = source; }, [source]);
  // A canvas that initializes at zero size may stay blank forever. Wait for
  // the real viewport rather than requiring a user to reload the page.
  // Width is the "lane is open" signal: a collapsed preview pane reports
  // width 0. Height must NOT gate readiness — in auto-height parents (the
  // shared-page document column) host height is 100% of an indefinite
  // ancestor, which resolves to 0 until the gated iframe itself renders.
  // That circular check left shared HTML permanently blank.
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    let frame = 0;
    let observer: ResizeObserver | undefined;
    let visibility: IntersectionObserver | undefined;
    let visible = !embedded || typeof IntersectionObserver === 'undefined';
    let started = false;
    const check = () => {
      if (started || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!visible || node.clientWidth < 2) return;
        started = true;
        observer?.disconnect();
        visibility?.disconnect();
        setRendered(latest.current);
        setReady(true);
      });
    };
    observer = new ResizeObserver(check);
    observer.observe(node);
    if (embedded && typeof IntersectionObserver !== 'undefined') {
      visibility = new IntersectionObserver(entries => {
        const entry = entries[entries.length - 1];
        visible = Boolean(entry?.isIntersecting);
        if (visible) check();
      });
      visibility.observe(node);
    }
    check();
    return () => { observer?.disconnect(); visibility?.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [embedded]);
  const iframe = useRef<HTMLIFrameElement>(null);
  const progress = useRef(0);
  useEffect(() => {
    // Recreating a large WebGL document during every keystroke resets its GPU
    // context. Render once after edits settle, without polling 10 MB strings.
    if (!ready || rendered === source) return;
    const delay = source.length > 250_000 ? 350 : source.length > 60_000 ? 160 : 80;
    const timer = window.setTimeout(() => setRendered(source), delay);
    return () => clearTimeout(timer);
  }, [source, ready, rendered]);
  const documentHtml = useMemo(() => ready ? htmlPreviewDocument(rendered, { forceLight: followLight && theme === 'light' }) : null, [ready, rendered, followLight, theme]);
  const reserveFrame = useMemo(() => embedded && !ready && looksLikeHtml(source), [embedded, ready, source]);
  useEffect(() => {
    const parent = scrollRef?.current;
    if (!parent) return;
    const onPosition = (event: Event) => {
      const { line, total } = (event as PositionEvent).detail;
      progress.current = Math.max(0, Math.min(1, (line - 1) / Math.max(1, total - 1)));
      iframe.current?.contentWindow?.postMessage({
        type: 'flow-html-scroll', progress: progress.current,
      }, '*');
    };
    parent.addEventListener('flow-preview-position', onPosition);
    parent.dispatchEvent(new Event('flow-preview-ready'));
    return () => parent.removeEventListener('flow-preview-position', onPosition);
  }, [scrollRef]);
  return <div ref={host} className={embedded ? 'html-embedded-preview' : 'html-document-preview'}
    style={reserveFrame ? { minHeight: 'min(380px, 55dvh)' } : undefined}
    aria-busy={!ready && (!embedded || reserveFrame) ? true : undefined}>
    {ready && !documentHtml && !embedded && <div className="html-preview-unavailable">Paste a valid HTML document to preview it.</div>}
    {ready && documentHtml && <iframe ref={iframe} title={embedded ? 'HTML code preview' : 'HTML document preview'}
      sandbox="allow-scripts allow-pointer-lock allow-forms allow-downloads" allow={HTML_FRAME_PERMISSIONS} allowFullScreen srcDoc={documentHtml} loading="eager" referrerPolicy="no-referrer"
      onLoad={() => iframe.current?.contentWindow?.postMessage({
        type: 'flow-html-scroll', progress: progress.current,
      }, '*')} />}
  </div>;
});
