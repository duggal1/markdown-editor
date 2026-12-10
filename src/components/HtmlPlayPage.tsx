import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Icon } from './Icons';
import RuntimeSelect, { type RuntimeOption } from './RuntimeSelect';
import IPhoneFrame from './IPhoneFrame';
import { tabletViewport, fitDevice, type TabletOrientation } from '../lib/deviceViewport';
import { htmlPreviewDocument, HTML_FRAME_PERMISSIONS } from '../lib/htmlPreview';
import { inferHtmlTitle } from '../lib/title';
import { loadDoc, readPrefs, type FlowDocument } from '../lib/store';
import { decodeLocalHtmlId } from '../lib/localHtmlId';
import HtmlSiteDialog from './HtmlSiteDialog';
import { isHtmlPage } from '../lib/siteHosting';

type PreviewDevice = 'desktop' | 'phone' | 'tablet';
type Resolution = 'auto' | '1920x1080' | '1280x720' | '800x600';
const PRESETS: Record<Exclude<Resolution, 'auto'>, [number, number]> = {
  '1920x1080': [1920, 1080], '1280x720': [1280, 720], '800x600': [800, 600],
};
const PATH = window.location.pathname.split('/').filter(Boolean);
const LOCAL = PATH[0] === 'play' && PATH[1] === 'local';
const LOCAL_TOKEN = LOCAL ? PATH[2] || '' : '';
const ID = LOCAL ? decodeLocalHtmlId(LOCAL_TOKEN) : PATH[1] || '';
const PUBLIC_PREFIX = PATH[0] === 'slug' ? '/slug/' : '/play/';
const launchUrl = new URL(window.location.href);
const expectedRevision = LOCAL ? Number(launchUrl.searchParams.get('__flow_revision') || 0) : 0;
if (LOCAL) launchUrl.searchParams.delete('__flow_revision');
const FIRST_ROUTE = '/' + PATH.slice(LOCAL ? 3 : 2).join('/') + launchUrl.search + launchUrl.hash;

function currentRoute(): string {
  const parts = window.location.pathname.split('/').filter(Boolean);
  return '/' + parts.slice(LOCAL ? 3 : 2).join('/') + window.location.search + window.location.hash;
}
function safeRoute(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  try {
    const parsed = new URL(value, window.location.origin);
    if (parsed.origin !== window.location.origin || parsed.pathname.startsWith('/api/')) return null;
    return parsed.pathname + parsed.search + parsed.hash;
  } catch { return null; }
}
const DESKTOP_OPTIONS: RuntimeOption<Resolution>[] = [
  { value: 'auto', label: 'Auto · Fill window' },
  { value: '1920x1080', label: '1920 × 1080' },
  { value: '1280x720', label: '1280 × 720' },
  { value: '800x600', label: '800 × 600' },
];
const TABLET_OPTIONS: RuntimeOption<TabletOrientation>[] = [
  { value: 'portrait', label: 'Portrait · 820 × 1180' },
  { value: 'landscape', label: 'Landscape · 1180 × 820' },
];
const FPS_OPTIONS: RuntimeOption<number>[] = [
  { value: 0, label: 'Auto' },
  { value: 30, label: '30 FPS' },
  { value: 60, label: '60 FPS' },
  { value: 120, label: '120 FPS' },
];
const pressMotion = { duration: .12, ease: [0.16, 1, 0.3, 1] as const };
const FULLSCREEN_INTENT = 'flow.html-player.fullscreen.v1';

export default function HtmlPlayPage() {
  const reduce = useReducedMotion();
  const [source, setSource] = useState<string | null>(null);
  const [title, setTitle] = useState('HTML preview');
  const [localDocument, setLocalDocument] = useState<FlowDocument | null>(null);
  const [shareDocument, setShareDocument] = useState<FlowDocument | null>(null);
  const [openingShare, setOpeningShare] = useState(false);
  const [shareError, setShareError] = useState('');
  const [error, setError] = useState('');
  const [routePath, setRoutePath] = useState(FIRST_ROUTE);
  const [frameRoute, setFrameRoute] = useState(FIRST_ROUTE);
  const [resolution, setResolution] = useState<Resolution>('auto');
  const [device, setDevice] = useState<PreviewDevice>('desktop');
  const [orientation, setOrientation] = useState<TabletOrientation>('portrait');
  const phone = device === 'phone';
  const tablet = device === 'tablet';
  const [fpsLimit, setFpsLimit] = useState(0);
  const [observedFps, setObservedFps] = useState<number | null>(null);
  const [controlsVisible, setControlsVisible] = useState(() => readPrefs().htmlToolkitEnabled === true);
  const [forceLight, setForceLight] = useState(() => LOCAL && readPrefs().htmlFollowLight === true && readPrefs().theme === 'light');
  useEffect(() => {
    const onPrefs = () => { const prefs = readPrefs(); setControlsVisible(prefs.htmlToolkitEnabled === true); setForceLight(LOCAL && prefs.htmlFollowLight === true && prefs.theme === 'light'); };
    window.addEventListener('storage', onPrefs);
    return () => window.removeEventListener('storage', onPrefs);
  }, []);
  const [expanded, setExpanded] = useState(false);
  const [left, setLeft] = useState(14);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [reload, setReload] = useState(0);
  const [nativeFullscreen, setNativeFullscreen] = useState(Boolean(document.fullscreenElement));
  const [resumeFullscreen, setResumeFullscreen] = useState(() => {
    try { return sessionStorage.getItem(FULLSCREEN_INTENT) === '1'; } catch { return false; }
  });
  const iframe = useRef<HTMLIFrameElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const dragging = useRef<{ x: number; left: number } | null>(null);
  const unloading = useRef(false);
  useEffect(() => {
    const onLeaving = () => { unloading.current = true; };
    const onFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement);
      setNativeFullscreen(active);
      if (active) {
        setResumeFullscreen(true);
        try { sessionStorage.setItem(FULLSCREEN_INTENT, '1'); } catch { /* Storage optional. */ }
      } else if (!unloading.current) {
        // Escape exits native fullscreen. Only an intentional user gesture
        // can enter it again, so reflect the browser's actual state.
        setResumeFullscreen(false);
        try { sessionStorage.removeItem(FULLSCREEN_INTENT); } catch { /* no-op */ }
      }
    };
    window.addEventListener('beforeunload', onLeaving);
    window.addEventListener('pagehide', onLeaving);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      window.removeEventListener('beforeunload', onLeaving);
      window.removeEventListener('pagehide', onLeaving);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, []);
  async function toggleFullscreen() {
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); } catch { /* Browser keeps its own state. */ }
      setResumeFullscreen(false);
      try { sessionStorage.removeItem(FULLSCREEN_INTENT); } catch { /* no-op */ }
      return;
    }
    if (!document.documentElement.requestFullscreen) return;
    // User activation is required by browser policy, including after reload.
    try {
      await document.documentElement.requestFullscreen();
    } catch { setResumeFullscreen(false); }
  }

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    async function load() {
      try {
        if (LOCAL) {
          const deadline = Date.now() + 8000;
          let doc: Awaited<ReturnType<typeof loadDoc>> = null;
          while (active && Date.now() < deadline) {
            let timeout = 0;
            try {
              doc = await Promise.race([
                loadDoc(ID),
                new Promise<null>(resolve => { timeout = window.setTimeout(() => resolve(null), Math.max(1, deadline - Date.now())); }),
              ]);
            } finally { window.clearTimeout(timeout); }
            if (doc && isHtmlPage(doc) && doc.updatedAt >= expectedRevision) break;
            await new Promise(resolve => window.setTimeout(resolve, 80));
          }
          if (!active) return;
          if (!doc || !isHtmlPage(doc) || doc.updatedAt < expectedRevision) throw new Error('The latest HTML revision could not be loaded. Return to the editor and reopen the preview.');
          if (launchUrl.href !== window.location.href) history.replaceState(history.state, '', launchUrl.href);
          if (active) {
            setLocalDocument(doc);
            setSource(doc.markdown);
            const label = inferHtmlTitle(doc.markdown) || doc.title || 'HTML preview';
            setTitle(label);
            document.title = label + ' · Flow';
          }
        } else {
          // Bounded attempts: a stalled serverless stream or a transient 5xx
          // used to leave "Opening HTML…" on screen forever (manual reload
          // was the only recovery). 404 is terminal and never retried.
          let html = '';
          let lastError: unknown = null;
          for (let attempt = 0; attempt < 3 && active; attempt++) {
            try {
              const response = await fetch('/api/site?id=' + encodeURIComponent(ID) + '&raw=1&route=' + encodeURIComponent(FIRST_ROUTE), {
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]), cache: 'no-cache',
              });
              if (response.status === 404) throw new Error('This site is unavailable or has not finished publishing.');
              if (!response.ok) throw new Error('Could not load the hosted HTML.');
              html = await response.text();
              if (!html.trim()) throw new Error('Could not load the hosted HTML.');
              lastError = null;
              break;
            } catch (cause) {
              if (controller.signal.aborted) throw cause;
              lastError = cause;
              if (cause instanceof Error && cause.message.startsWith('This site is unavailable')) throw cause;
              if (attempt < 2) await new Promise(resolve => window.setTimeout(resolve, 400 * 2 ** attempt));
            }
          }
          if (lastError) throw lastError;
          if (active) {
            setSource(html);
            const label = inferHtmlTitle(html) || 'Shared HTML';
            setTitle(label);
            document.title = label;
          }
        }
      } catch (cause) {
        if (active && !controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : 'HTML page unavailable.');
        }
      }
    }
    void load();
    return () => { active = false; controller.abort(); };
  }, []);

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const rect = element.getBoundingClientRect();
      setViewport(current => current.width === rect.width && current.height === rect.height
        ? current : { width: rect.width, height: rect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow || !event.data) return;
      if (event.data.type === 'flow-runtime-fps' && Number.isFinite(event.data.fps)) {
        setObservedFps(Math.min(1000, Math.max(0, Math.round(event.data.fps))));
      } else if (event.data.type === 'flow-runtime-route') {
        const route = safeRoute(event.data.path);
        if (!route) return;
        const prefix = LOCAL ? '/play/local/' + LOCAL_TOKEN : PUBLIC_PREFIX + ID;
        const next = prefix + (route === '/' ? '' : route);
        if (next !== window.location.pathname + window.location.search + window.location.hash) {
          if (event.data.mode === 'replace') window.history.replaceState(null, '', next);
          else window.history.pushState(null, '', next);
        }
        setRoutePath(route);
      }
    };
    const onPopState = () => {
      const route = currentRoute();
      setRoutePath(route);
      iframe.current?.contentWindow?.postMessage({ type: 'flow-runtime-popstate', path: route }, '*');
    };
    const onKey = (event: KeyboardEvent) => {
      if (readPrefs().htmlToolkitEnabled === true && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'h') {
        event.preventDefault();
        setControlsVisible(current => !current);
      }
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // The original iPhone artboard is 340×700. Its iframe viewport is 306×623
  // after the supplied 44px top inset. Scale the entire artboard uniformly.
  const html = useMemo(() => source ? htmlPreviewDocument(source, {
    runtime: true, route: frameRoute, forceLight, nativeMedia: true, sampleTone: false,
  }) : null, [source, frameRoute, forceLight]);
  const dimensions = resolution === 'auto' ? null : PRESETS[resolution];
  const selectedWidth = dimensions?.[0] || 0;
  const selectedHeight = dimensions?.[1] || 0;
  const scale = dimensions
    ? Math.min(viewport.width / selectedWidth, viewport.height / selectedHeight, 1)
    : 1;
  const safeScale = Math.max(0.05, scale);
  const phoneScale = Math.min(1,
    Math.max(.05, (viewport.width - 24) / 340),
    Math.max(.05, (viewport.height - 24) / 700));
  const tabletSize = tabletViewport(orientation);
  const tabletScale = fitDevice(viewport.width, viewport.height, tabletSize.outerWidth, tabletSize.outerHeight);
  const frameStyle: CSSProperties = dimensions
    ? {
      position: 'absolute', width: selectedWidth, height: selectedHeight,
      transformOrigin: 'top left', transform: 'scale(' + safeScale + ')',
      left: Math.max(0, (viewport.width - selectedWidth * safeScale) / 2),
      top: Math.max(0, (viewport.height - selectedHeight * safeScale) / 2),
    }
    : { width: '100%', height: '100%' };

  function sendSettings() {
    iframe.current?.contentWindow?.postMessage({ type: 'flow-runtime-settings', fps: controlsVisible ? fpsLimit : 0, phone, device, active: controlsVisible, diagnostics: controlsVisible && expanded }, '*');
  }
  function selectDevice(next: PreviewDevice) {
    if (next === device) return;
    // A changed frame hierarchy remounts the iframe. Preserve its current SPA route.
    setFrameRoute(currentRoute());
    setDevice(next);
  }
  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    dragging.current = { x: event.clientX, left };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!dragging.current) return;
    const max = Math.max(8, window.innerWidth - (expanded ? 264 : LOCAL ? 230 : 198) - 8);
    setLeft(Math.max(8, Math.min(max, dragging.current.left + event.clientX - dragging.current.x)));
  }
  function stopDrag() { dragging.current = null; }
  useEffect(() => { sendSettings(); }, [fpsLimit, html, device, orientation, reload, controlsVisible, expanded]);

  async function openShare() {
    if (!LOCAL || !localDocument || openingShare) return;
    setOpeningShare(true);
    setShareError('');
    try {
      const latest = await loadDoc(ID);
      if (!latest || !isHtmlPage(latest) || latest.updatedAt < localDocument.updatedAt) {
        throw new Error('The latest HTML is unavailable. Reopen the preview.');
      }
      setLocalDocument(latest);
      setSource(latest.markdown);
      const label = inferHtmlTitle(latest.markdown) || latest.title || 'HTML preview';
      setTitle(label);
      document.title = label + ' · Flow';
      setShareDocument(latest);
    } catch (cause) {
      setShareError(cause instanceof Error ? cause.message : 'Could not open sharing.');
    } finally { setOpeningShare(false); }
  }

  const frame = html && <iframe key={frameRoute + ':' + reload}
    ref={iframe} title={title} srcDoc={html}
    sandbox="allow-scripts allow-forms allow-pointer-lock allow-downloads allow-modals"
    allow={HTML_FRAME_PERMISSIONS} allowFullScreen
    referrerPolicy="no-referrer" style={phone
      ? { width: 306, height: 623 }
      : tablet ? { width: tabletSize.width, height: tabletSize.height } : frameStyle} onLoad={sendSettings} />;

  return <main className="html-play-page" data-glass="light"
    data-preview-device={device} aria-label="Full HTML preview">
    <div className="html-play-surface" ref={surface}>
      {error ? <div className="html-play-error" role="alert">
        <strong>Page unavailable</strong><span>{error}</span>
        <a href="/">Back to editor</a>
      </div> : !html ? <div className="html-play-loading" role="status">Opening HTML…</div>
        : phone
          ? <div className="html-play-phone">
              <div className="html-iphone-stage" style={{
                width: 340 * phoneScale, height: 700 * phoneScale,
              }}>
                <div style={{ width: 340, height: 700, transformOrigin: 'top left',
                  transform: 'scale(' + phoneScale + ')' }}>
                  <IPhoneFrame isDark={false}>{frame}</IPhoneFrame>
                </div>
              </div>
            </div>
          : tablet ? <div className="html-play-tablet">
              <div className="html-ipad-stage" style={{ width: tabletSize.outerWidth * tabletScale, height: tabletSize.outerHeight * tabletScale }}>
                <div className="html-ipad-frame" style={{ width: tabletSize.outerWidth, height: tabletSize.outerHeight,
                  transformOrigin: 'top left', transform: 'scale(' + tabletScale + ')' }}>
                  <div className="html-ipad-screen" style={{ width: tabletSize.width, height: tabletSize.height }}>{frame}</div>
                </div>
              </div>
            </div> : frame}
    </div>
    {controlsVisible && <div className="html-play-chrome" style={{ left }}>
      <motion.div className="html-play-compact"
        initial={reduce ? false : { opacity: 0, y: -8, scale: .96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: reduce ? 0 : .25, ease: [0.22, 1, 0.36, 1] }}>
        <motion.button type="button" className="html-play-drag"
          title="Drag controls horizontally" aria-label="Drag controls"
          onPointerDown={startDrag} onPointerMove={moveDrag}
          onPointerUp={stopDrag} onPointerCancel={stopDrag}
          whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
          <Icon name="grip" size={16} />
        </motion.button>
        <motion.button type="button" className="html-play-toggle"
          aria-label={expanded ? 'Collapse HTML toolkit' : 'Expand HTML toolkit'}
          aria-expanded={expanded} onClick={() => setExpanded(current => !current)}
          whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
          <span>HTML toolkit</span>
          <motion.span className="html-play-chevron" animate={{ rotate: expanded ? 180 : 0 }}
            transition={{ duration: reduce ? 0 : .2, ease: [0.22, 1, 0.36, 1] }}>
            <Icon name="caretDown" size={12} />
          </motion.span>
        </motion.button>
        {LOCAL && <motion.button type="button" aria-label="Share HTML" title="Share HTML · create a public link"
          disabled={!localDocument || openingShare} onClick={() => { void openShare(); }}
          whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
          <Icon name="link" size={16} />
        </motion.button>}
        <motion.button type="button" className="html-play-hide"
          title="Hide controls (Ctrl/⌘ Shift H)" aria-label="Hide runtime controls"
          onClick={() => setControlsVisible(false)}
          whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
          <Icon name="close" size={14} />
        </motion.button>
      </motion.div>
      <AnimatePresence initial={false}>
        {expanded && <motion.div className="html-play-panel"
          initial={reduce ? false : { opacity: 0, y: -8, scale: .97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduce ? { opacity: 0, transition: { duration: 0 } } :
            { opacity: 0, y: -6, scale: .985 }}
          transition={{ duration: reduce ? 0 : .23, ease: [0.22, 1, 0.36, 1] }}>
          <div className="html-play-device-switch" role="group" aria-label="Device preview">
            <motion.button type="button" aria-pressed={device === 'desktop'} onClick={() => selectDevice('desktop')}
              whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
              <Icon name="desktop" size={16} /> Desktop
            </motion.button>
            <motion.button type="button" aria-pressed={phone}
              onClick={() => selectDevice('phone')}
              whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
              <Icon name="phone" size={15} /> iPhone
            </motion.button>
            <motion.button type="button" aria-pressed={tablet} onClick={() => selectDevice('tablet')}
              whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
              <Icon name="tablet" size={15} /> iPad
            </motion.button>
          </div>
          {tablet && <RuntimeSelect label="Orientation" value={orientation} options={TABLET_OPTIONS} onChange={setOrientation} />}
          {device === 'desktop' && <RuntimeSelect label="Resolution" value={resolution}
            options={DESKTOP_OPTIONS} onChange={setResolution} />}
          <div className="html-runtime-diagnostics"><span>Display refresh</span><span>{observedFps === null ? 'Measuring…' : observedFps + ' FPS'}</span></div>
          <RuntimeSelect label="Frame rate" value={fpsLimit} options={FPS_OPTIONS}
            onChange={setFpsLimit} />
          <div className="html-play-panel-actions">
            <motion.button type="button"
              onClick={() => { setObservedFps(null); setFrameRoute(currentRoute()); setReload(value => value + 1); }}
              whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
              <Icon name="refresh" size={15} /> Reload
            </motion.button>
            <motion.button type="button"
              onClick={() => { void toggleFullscreen(); }}
              whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
              <Icon name="maximize" size={15} />
              {nativeFullscreen ? 'Exit fullscreen' : resumeFullscreen ? 'Resume fullscreen' : 'Fullscreen'}
            </motion.button>
            {LOCAL && <motion.a href="/"
              whileTap={reduce ? undefined : { scale: .98 }} transition={reduce ? { duration: 0 } : pressMotion}>
              <Icon name="back" size={15} /> Editor
            </motion.a>}
          </div>
        </motion.div>}
      </AnimatePresence>
    </div>}
    {shareError && <p className="flow-share-preview-error" role="alert">{shareError}</p>}
    {shareDocument && <HtmlSiteDialog key={shareDocument.id} documentId={shareDocument.id}
      title={shareDocument.title} getCurrent={() => shareDocument} onClose={() => setShareDocument(null)} />}
    <span className="html-play-accessible-route" aria-live="polite">{routePath === '/' ? '' : routePath}</span>
  </main>;
}
