import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type PointerEvent } from 'react';
import type { ZipEntry } from './zip';
import { reviewScreenshot, type ReviewFinding } from './review';
import { drawAnnotation, hitTestAnnotation, renderExport, type Annotation, type AnnotationHit, type ArrowAnnotation, type ArrowStyle, type OutputFormat, type Point, type TextAnnotation } from './annotations';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { FlowMark, Icon } from '../components/Icons';
import {useArrowPreferences,arrowStyles} from './useArrowPreferences';
import {arrowCrop,cropBetween,validCrop,type Crop} from './crop';
import './draw.css';

type ImageItem = { id: string; name: string; file: File; url: string };
type Drawing = { pointerId: number; imageId: string; arrow: ArrowAnnotation };
type TextDraft = { imageId: string; x: number; y: number; color: string; value: string; editIndex?: number };
type Selection = { imageId: string; index: number };
type Move = { pointerId: number; imageId: string; index: number; part: AnnotationHit['part']; start: Point; original: Annotation; current: Annotation; moved: boolean };
type Tool = 'select' | 'arrow' | 'text' | 'crop';
type Fit = { width: number; height: number };
type Pan = { pointerId: number; x: number; y: number; left: number; top: number };
type Pinch = { distance: number; x: number; y: number };

const COLORS = ['#ff0000', '#fbbf24', '#60a5fa', '#a3e635', '#c4b5fd', '#fafafa'];
const clamp = (n: number) => Math.max(0, Math.min(1, n));

function point(event: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement }): Point {
  const bounds = event.currentTarget.getBoundingClientRect();
  return {
    x: clamp((event.clientX - bounds.left) / bounds.width),
    y: clamp((event.clientY - bounds.top) / bounds.height),
  };
}

function filename(project: string, item: ImageItem, index: number, format: OutputFormat) {
  const safe = (project.trim() ? project.trim() + ' ' + (index + 1) :
    item.name.replace(/\.[^.]+$/, '')).replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').slice(0, 90) || 'Image';
  return safe + (format === 'webp' ? '.webp' : '.jpg');
}

function moveAnnotation(
  item: Annotation, deltaX: number, deltaY: number,
  part: AnnotationHit['part'] = 'body',
): Annotation {
  if (item.kind === 'text') return { ...item,
    x: clamp(item.x + deltaX), y: clamp(item.y + deltaY) };
  if (part === 'start') return { ...item,
    x1: clamp(item.x1 + deltaX), y1: clamp(item.y1 + deltaY) };
  if (part === 'end') return { ...item,
    x2: clamp(item.x2 + deltaX), y2: clamp(item.y2 + deltaY) };
  const dx = Math.max(-Math.min(item.x1, item.x2),
    Math.min(1 - Math.max(item.x1, item.x2), deltaX));
  const dy = Math.max(-Math.min(item.y1, item.y2),
    Math.min(1 - Math.max(item.y1, item.y2), deltaY));
  return { ...item, x1: item.x1 + dx, y1: item.y1 + dy,
    x2: item.x2 + dx, y2: item.y2 + dy };
}

function initialName(): string { return ''; }

function packZip(entries: ZipEntry[]): Promise<Blob> {
  if (typeof Worker === 'undefined') return import('./zip').then(module => module.createImageZip(entries));
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./zip.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      void import('./zip').then(module => module.createImageZip(entries)).then(resolve, reject);
      return;
    }
    worker.onmessage = (event: MessageEvent<{ zip?: Blob; error?: string }>) => {
      worker.terminate();
      if (event.data.zip) resolve(event.data.zip);
      else reject(new Error(event.data.error || 'Could not create ZIP.'));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('The ZIP worker could not finish the export.'));
    };
    worker.postMessage({ entries });
  });
}

function ArrowStylePreview({ style }: { style: ArrowStyle }) {
  if (style === 'hairline' || style === 'thin-curve' || style === 'double') return <svg aria-hidden="true" viewBox="0 0 52 24" width="39" height="19" fill="none" stroke="currentColor" strokeWidth=".9" strokeLinecap="round" strokeLinejoin="round"><path d={style==='thin-curve'?'M4 20Q28 24 47 4M38 6l9-2-2 9':style==='double'?'M4 20 47 4M38 3l9 1-5 8M9 12l-5 8 9 1':'M4 20 47 4M38 3l9 1-5 8'}/></svg>;
  if (style === 'sketch' || style === 'curve' || style === 'marker') return <svg aria-hidden="true" viewBox="0 0 52 24" width="39" height="19" fill="none" stroke="currentColor" strokeWidth={style === 'marker' ? 3.5 : 2} strokeLinecap="round" strokeLinejoin="round">
    <path d={style === 'marker' ? 'M5 19 46 5M34 4l12 1-5 12' : 'M4 20Q28 25 46 5M33 7l13-2-3 12'}/>
  </svg>;
  if (style === 'line') return <svg aria-hidden="true" viewBox="0 0 52 24" width="39" height="19"
    fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="butt">
    <path d="M4 20 47 4M32 3l15 1-5 14" />
  </svg>;
  if (style === 'fine') return <svg aria-hidden="true" viewBox="0 0 52 24" width="39" height="19"
    fill="none" stroke="currentColor" strokeWidth="1.3">
    <path d="M4 20 45 5M37 4l8 1-3 8" />
  </svg>;
  return <svg aria-hidden="true" viewBox="0 0 52 24" width="39" height="19"
    fill="currentColor"><path d="M4 18 38 6l-3-5 14 2-9 12-1-6L5 21z" /></svg>;
}

export default function DrawPage() {
  const [images, setImages] = useState<ImageItem[]>([]);
  const [index, setIndex] = useState(0);
  const [annotations, setAnnotations] = useState<Record<string, Annotation[]>>({});
  const [tool, setTool] = useState<Tool>('arrow');
  const {arrowStyle,setArrowStyle,color,setColor}=useArrowPreferences();
  const [styleOpen, setStyleOpen] = useState(false);
  const [crops,setCrops]=useState<Record<string,Crop>>({});
  const cropsRef=useRef<Record<string,Crop>>({});
  const cropDrag=useRef<{id:string;pointerId:number;start:Point;current:Crop}|null>(null);
  const [outputWidth,setOutputWidth]=useState('');
  const [format, setFormat] = useState<OutputFormat>('webp');
  const [projectName, setProjectName] = useState(initialName);
  const [reviewIntent, setReviewIntent] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [reviewProgress, setReviewProgress] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [drawTheme, setDrawTheme] = useState<'system' | 'dark' | 'light' | 'graphite' | 'paper'>(() => {
    try {
      const saved = localStorage.getItem('flow.draw.theme');
      if (saved === 'dark' || saved === 'light' || saved === 'graphite' || saved === 'paper') return saved;
    } catch { /* Optional preferences. */ }
    return 'system';
  });
  const reviewAbort = useRef<AbortController | null>(null);
  const reviewCache = useRef(new Map<string, ReviewFinding[]>());
  useEffect(() => () => reviewAbort.current?.abort(), []);
  useEffect(() => {
    const root = document.documentElement;
    const original = root.dataset.theme;
    if (drawTheme !== 'system') root.dataset.theme = drawTheme === 'light' || drawTheme === 'paper' ? 'light' : 'dark';
    try { localStorage.setItem('flow.draw.theme', drawTheme); } catch { /* Optional preferences. */ }
    return () => { if (original) root.dataset.theme = original; else delete root.dataset.theme; };
  }, [drawTheme]);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [singleBusyId, setSingleBusyId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState<Fit>({ width: 0, height: 0 });

  const input = useRef<HTMLInputElement>(null);
  const textDraftRef = useRef<TextDraft | null>(null);
  const selectedRef = useRef<Selection | null>(null);
  const moveRef = useRef<Move | null>(null);
  const historyRef = useRef<Record<string, Annotation[][]>>({});
  const textInput = useRef<HTMLTextAreaElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const sourceImage = useRef<HTMLImageElement>(null);
  const zoomRef = useRef(1);
  const fitRef = useRef<Fit>({ width: 0, height: 0 });
  const spaceDown = useRef(false);
  const pan = useRef<Pan | null>(null);
  const touchPoints = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<Pinch | null>(null);
  const suppressTouch = useRef(false);
  const zoomAdjust = useRef<number | null>(null);
  const exportCache = useRef(new Map<string, Blob>());
  const canvas = useRef<HTMLCanvasElement>(null);
  const urls = useRef<string[]>([]);
  const paintFrame = useRef<number | null>(null);
  const drawn = useRef<Drawing | null>(null);
  const draftArrow = useRef<ArrowAnnotation | null>(null);
  const annotationsRef = useRef(annotations);
  const active = images[index] || null;
  const activeRef = useRef<ImageItem | null>(null);
  const downloaded = useRef(false);
  activeRef.current = active;

  useEffect(() => {
    if (!styleOpen) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('.draw-style-picker')) setStyleOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setStyleOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [styleOpen]);
  useEffect(() => {
    const old = document.title;
    document.title = 'Draw · Flow';
    return () => { document.title = old; };
  }, []);
  useEffect(() => () => {
    if (paintFrame.current !== null) cancelAnimationFrame(paintFrame.current);
    if (zoomAdjust.current !== null) cancelAnimationFrame(zoomAdjust.current);
    urls.current.forEach(url => URL.revokeObjectURL(url));
  }, []);
  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      if (downloaded.current || urls.current.length === 0) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  useEffect(() => {
    if (textDraft) textInput.current?.focus();
  }, [textDraft?.imageId, textDraft?.x, textDraft?.y]);

  const paint = useCallback(() => {
    const element = canvas.current;
    const bounds = frame.current;
    if (!element || !bounds) return;
    const width = bounds.clientWidth;
    const height = bounds.clientHeight;
    if (!width || !height) return;
    // Retessellate the vector annotations at the *zoomed* display density.
    // Keep a hard pixel budget so huge screenshots do not exhaust GPU memory.
    const density = Math.min(3, devicePixelRatio || 1) * zoomRef.current;
    const rasterScale = Math.min(density, 4096 / width, 4096 / height,
      Math.sqrt(4_000_000 / (width * height)));
    const pixelWidth = Math.max(1, Math.round(width * rasterScale));
    const pixelHeight = Math.max(1, Math.round(height * rasterScale));
    if (element.width !== pixelWidth || element.height !== pixelHeight) {
      element.width = pixelWidth;
      element.height = pixelHeight;
    }
    const ctx = element.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(rasterScale, 0, 0, rasterScale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const image = activeRef.current;
    if (!image) return;
    const onImage = annotationsRef.current[image.id] || [];
    const moving = moveRef.current;
    for (let i = 0; i < onImage.length; i++) {
      drawAnnotation(ctx, moving?.imageId === image.id && moving.index === i
        ? moving.current : onImage[i], width, height);
    }
    const sel = selectedRef.current;
    if (sel?.imageId === image.id && onImage[sel.index]) {
      const shape = moving?.imageId === image.id && moving.index === sel.index
        ? moving.current : onImage[sel.index];
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      if (shape.kind === 'arrow') {
        ctx.beginPath();
        ctx.moveTo(shape.x1 * width, shape.y1 * height);
        ctx.lineTo(shape.x2 * width, shape.y2 * height);
        ctx.stroke();
      } else {
        const scale = Math.min(width, height);
        const font = Math.max(14, Math.min(48, scale * 0.026));
        const lines = shape.text.split('\n').slice(0, 6);
        ctx.font = '500 ' + font + 'px -apple-system, BlinkMacSystemFont, Arial, sans-serif';
        const w = Math.min(width, Math.max(0, ...lines.map(line => ctx.measureText(line).width)) + font * 1.06);
        const h = lines.length * font * 1.35 + font * 0.76;
        const x = Math.max(0, Math.min(shape.x * width, width - w));
        const y = Math.max(0, Math.min(shape.y * height, height - h));
        ctx.strokeRect(x - 2, y - 2, w + 4, h + 4);
      }
      ctx.restore();
    }
    if (draftArrow.current && drawn.current?.imageId === image.id) {
      drawAnnotation(ctx, draftArrow.current, width, height);
    }
    const crop=cropDrag.current?.id===image.id?cropDrag.current.current:cropsRef.current[image.id];
    if(crop){
      const x=crop.left*width,y=crop.top*height,w=(crop.right-crop.left)*width,h=(crop.bottom-crop.top)*height;
      ctx.save();ctx.fillStyle='rgba(0,0,0,.48)';
      ctx.fillRect(0,0,width,y);ctx.fillRect(0,y,x,h);ctx.fillRect(x+w,y,width-x-w,h);ctx.fillRect(0,y+h,width,height-y-h);
      ctx.strokeStyle='#fff';ctx.lineWidth=1/zoomRef.current;ctx.strokeRect(x,y,w,h);ctx.restore();
    }
  }, []);

  const requestPaint = useCallback(() => {
    if (paintFrame.current !== null) return;
    paintFrame.current = requestAnimationFrame(() => {
      paintFrame.current = null;
      paint();
    });
  }, [paint]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(requestPaint);
    observer.observe(element);
    requestPaint();
    return () => observer.disconnect();
  }, [active?.id, requestPaint]);

  const measureFit = useCallback(() => {
    const viewport = stage.current;
    const picture = sourceImage.current;
    if (!viewport || !picture?.naturalWidth || !picture.naturalHeight) return;
    const padding = matchMedia('(max-width: 800px)').matches ? 20 : 40;
    const ratio = Math.min(1,
      Math.max(1, viewport.clientWidth - padding) / picture.naturalWidth,
      Math.max(1, viewport.clientHeight - padding) / picture.naturalHeight);
    const next: Fit = {
      width: Math.max(1, picture.naturalWidth * ratio),
      height: Math.max(1, picture.naturalHeight * ratio),
    };
    if (Math.abs(next.width - fitRef.current.width) < 0.5 &&
      Math.abs(next.height - fitRef.current.height) < 0.5) return;
    fitRef.current = next;
    setFit(next);
    requestPaint();
  }, [requestPaint]);

  useEffect(() => {
    if (!active) return;
    const viewport = stage.current;
    if (!viewport) return;
    const observer = new ResizeObserver(measureFit);
    observer.observe(viewport);
    measureFit();
    return () => observer.disconnect();
  }, [active?.id, measureFit]);

  useEffect(() => { requestPaint(); }, [zoom, fit, requestPaint]);

  const zoomAt = useCallback((requested: number, clientX: number, clientY: number) => {
    const viewport = stage.current;
    const element = frame.current;
    const measure = fitRef.current;
    if (!viewport || !element || !measure.width || !measure.height) return;
    const beforeZoom = zoomRef.current;
    const next = Math.min(10, Math.max(1, requested));
    if (Math.abs(beforeZoom - next) < 0.0001) return;
    const before = element.getBoundingClientRect();
    const x = Math.max(0, Math.min(measure.width, (clientX - before.left) / beforeZoom));
    const y = Math.max(0, Math.min(measure.height, (clientY - before.top) / beforeZoom));
    zoomRef.current = next;
    setZoom(next);
    if (zoomAdjust.current !== null) cancelAnimationFrame(zoomAdjust.current);
    let attempts = 0;
    const adjust = () => {
      const current = frame.current;
      const host = stage.current;
      if (!current || !host) return;
      const after = current.getBoundingClientRect();
      if (Math.abs(after.width - measure.width * next) > 2 && attempts++ < 3) {
        zoomAdjust.current = requestAnimationFrame(adjust);
        return;
      }
      host.scrollLeft += after.left + x * next - clientX;
      host.scrollTop += after.top + y * next - clientY;
      zoomAdjust.current = null;
      requestPaint();
    };
    zoomAdjust.current = requestAnimationFrame(adjust);
  }, [requestPaint]);

  useEffect(() => {
    const viewport = stage.current;
    if (!viewport || !active) return;
    const wheel = (event: WheelEvent) => {
      if (event.shiftKey && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      const strength = event.ctrlKey ? 0.012 : 0.003;
      zoomAt(zoomRef.current * Math.exp(-event.deltaY * unit * strength),
        event.clientX, event.clientY);
    };
    let gestureScale = 1;
    const startGesture = (event: Event) => { event.preventDefault(); gestureScale = 1; };
    const changeGesture = (event: Event) => {
      event.preventDefault();
      const gesture = event as Event & { scale?: number; clientX?: number; clientY?: number };
      const scale = gesture.scale || 1;
      const rect = viewport.getBoundingClientRect();
      zoomAt(zoomRef.current * scale / gestureScale,
        gesture.clientX ?? rect.left + rect.width / 2,
        gesture.clientY ?? rect.top + rect.height / 2);
      gestureScale = scale;
    };
    viewport.addEventListener('wheel', wheel, { passive: false });
    viewport.addEventListener('gesturestart', startGesture, { passive: false });
    viewport.addEventListener('gesturechange', changeGesture, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', wheel);
      viewport.removeEventListener('gesturestart', startGesture);
      viewport.removeEventListener('gesturechange', changeGesture);
    };
  }, [active?.id, zoomAt]);

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (!activeRef.current ||
        (event.target instanceof HTMLElement &&
          event.target.closest('input, textarea, select, [contenteditable="true"]'))) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey &&
        event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undo();
        return;
      }
      if (event.key === 'Escape') {
        selectAnnotation(null);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedRef.current) {
          event.preventDefault();
          deleteSelected();
        }
        return;
      }
      if (event.key === 'Enter' && selectedRef.current) {
        event.preventDefault();
        editSelectedText();
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        const sel = selectedRef.current;
        const original = sel && annotationsRef.current[sel.imageId]?.[sel.index];
        if (sel && original) {
          event.preventDefault();
          const amount = event.shiftKey ? 10 : 1;
          const width = sourceImage.current?.naturalWidth || fitRef.current.width || 1;
          const height = sourceImage.current?.naturalHeight || fitRef.current.height || 1;
          const dx = event.key === 'ArrowLeft' ? -amount / width :
            event.key === 'ArrowRight' ? amount / width : 0;
          const dy = event.key === 'ArrowUp' ? -amount / height :
            event.key === 'ArrowDown' ? amount / height : 0;
          const changed = moveAnnotation(original, dx, dy);
          const existing = annotationsRef.current[sel.imageId];
          const updated = existing.slice();
          updated[sel.index] = changed;
          updateAnnotations({ ...annotationsRef.current, [sel.imageId]: updated });
        }
        return;
      }
      if (event.code === 'Space') {
        event.preventDefault();
        spaceDown.current = true;
        return;
      }
      if (event.altKey || event.shiftKey && event.key !== '+' && event.key !== '_') return;
      if (event.key !== '+' && event.key !== '=' && event.key !== '-' &&
        event.key !== '_' && event.key !== '0') return;
      event.preventDefault();
      const host = stage.current;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      const next = event.key === '0' ? 1 : zoomRef.current *
        (event.key === '+' || event.key === '=' ? 1.25 : 0.8);
      zoomAt(next, rect.left + rect.width / 2, rect.top + rect.height / 2);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceDown.current = false;
    };
    const blur = () => { spaceDown.current = false; };
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', blur);
    };
  }, [zoomAt]);

  function selectAnnotation(next: Selection | null) {
    selectedRef.current = next;
    setSelected(next);
    requestPaint();
  }

  function updateAnnotations(next: Record<string, Annotation[]>, recordHistory = true) {
    if (recordHistory) for (const id of Object.keys(next)) {
      if (next[id] !== annotationsRef.current[id]) {
        const history = historyRef.current[id] || [];
        historyRef.current[id] = [...history.slice(-39), annotationsRef.current[id] || []];
      }
    }
    for (const id of Object.keys(next)) {
      if (next[id] !== annotationsRef.current[id]) {
        exportCache.current.delete(id + ':webp');
        exportCache.current.delete(id + ':jpeg');
      }
    }
    annotationsRef.current = next;
    setAnnotations(next);
    downloaded.current = false;
    requestPaint();
  }

  function chooseArrowStyle(style: ArrowStyle) {
    setArrowStyle(style);
    setStyleOpen(false);
    // The same control also edits a selected arrow, with undo history.
    const selection = selectedRef.current;
    if (!selection) return;
    const notes = annotationsRef.current[selection.imageId] || [];
    const current = notes[selection.index];
    if (!current || current.kind !== 'arrow' || current.style === style) return;
    const next = notes.slice();
    next[selection.index] = { ...current, style };
    updateAnnotations({ ...annotationsRef.current, [selection.imageId]: next });
  }

  function openText(draft: TextDraft) {
    textDraftRef.current = draft;
    setTextDraft(draft);
  }

  function commitText() {
    // A blur after Enter must not commit the same text twice.
    const item = textDraftRef.current;
    if (!item) return;
    textDraftRef.current = null;
    setTextDraft(null);
    const value = item.value.trim().slice(0, 240);
    if (!value) return;
    const annotation: TextAnnotation = {
      kind: 'text', color: item.color, x: item.x, y: item.y, text: value,
    };
    const existing = annotationsRef.current[item.imageId] || [];
    if (item.editIndex !== undefined) {
      if (!existing[item.editIndex] || existing[item.editIndex].kind !== 'text') return;
      const updated = existing.slice();
      updated[item.editIndex] = annotation;
      if (JSON.stringify(existing[item.editIndex]) !== JSON.stringify(annotation)) {
        updateAnnotations({ ...annotationsRef.current, [item.imageId]: updated });
      }
      selectAnnotation({ imageId: item.imageId, index: item.editIndex });
    } else {
      updateAnnotations({
        ...annotationsRef.current, [item.imageId]: [...existing, annotation],
      });
      selectAnnotation({ imageId: item.imageId, index: existing.length });
    }
  }

  function cancelText() {
    textDraftRef.current = null;
    setTextDraft(null);
  }

  function editSelectedText() {
    const sel = selectedRef.current;
    if (!sel) return;
    const original = annotationsRef.current[sel.imageId]?.[sel.index];
    if (!original || original.kind !== 'text') return;
    openText({ imageId: sel.imageId, x: original.x, y: original.y,
      color: original.color, value: original.text, editIndex: sel.index });
  }

  function deleteSelected() {
    const sel = selectedRef.current;
    if (!sel) return;
    const existing = annotationsRef.current[sel.imageId] || [];
    if (!existing[sel.index]) return;
    cancelText();
    updateAnnotations({ ...annotationsRef.current,
      [sel.imageId]: existing.filter((_, i) => i !== sel.index) });
    selectAnnotation(null);
  }

  function changeCrops(next:Record<string,Crop>){
    cropsRef.current=next;setCrops(next);exportCache.current.clear();downloaded.current=false;requestPaint();
  }
  function cropToArrows(all=false){
    const next={...cropsRef.current};let found=0;
    for(const item of all?images:active?[active]:[]){
      const crop=arrowCrop(annotationsRef.current[item.id]||[]);
      if(crop){next[item.id]=crop;found++;}
    }
    if(!found){setError('Add an arrow before cropping to annotations.');return;}
    changeCrops(next);setError('');
  }
  function select(nextIndex: number) {
    cropDrag.current=null;
    commitText();
    drawn.current = null;
    draftArrow.current = null;
    moveRef.current = null;
    selectAnnotation(null);
    setIndex(nextIndex);
    zoomRef.current = 1;
    setZoom(1);
    fitRef.current = { width: 0, height: 0 };
    setFit(fitRef.current);
    touchPoints.current.clear();
    pinch.current = null;
    pan.current = null;
    suppressTouch.current = false;
    if (stage.current) { stage.current.scrollLeft = 0; stage.current.scrollTop = 0; }
    requestPaint();
  }

  function addFiles(files: FileList | File[]) {
    const accepted = Array.from(files).filter(file =>
      file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(file.name));
    if (!accepted.length) { setError('Choose an image file to continue.'); return; }
    const next = accepted.map(file => {
      const url = URL.createObjectURL(file);
      urls.current.push(url);
      return { id: crypto.randomUUID(), name: file.name, file, url };
    });
    setImages(existing => [...existing, ...next]);
    downloaded.current = false;
    setError('');
  }

  function removeImage(id: string) {
    if (busy || singleBusyId || reviewing) return;
    const at = images.findIndex(item => item.id === id);
    if (at === -1) return;
    const removed = images[at];
    const nextCrops={...cropsRef.current};delete nextCrops[id];changeCrops(nextCrops);
    cancelText();
    if (selectedRef.current?.imageId === id) selectAnnotation(null);
    moveRef.current = null;
    drawn.current = null;
    draftArrow.current = null;
    delete annotationsRef.current[id];
    delete historyRef.current[id];
    exportCache.current.delete(id + ':webp');
    exportCache.current.delete(id + ':jpeg');
    for (const key of reviewCache.current.keys()) if (key.startsWith(id + ':')) reviewCache.current.delete(key);
    setAnnotations({ ...annotationsRef.current });
    const remaining = images.filter(item => item.id !== id);
    const newIndex = at < index ? index - 1 : at === index
      ? Math.min(index, remaining.length - 1) : index;
    setImages(remaining);
    setIndex(Math.max(0, newIndex));
    zoomRef.current = 1;
    setZoom(1);
    fitRef.current = { width: 0, height: 0 };
    setFit(fitRef.current);
    if (stage.current) { stage.current.scrollLeft = 0; stage.current.scrollTop = 0; }
    urls.current = urls.current.filter(url => url !== removed.url);
    requestAnimationFrame(() => URL.revokeObjectURL(removed.url));
    downloaded.current = false;
    requestPaint();
  }

  async function getEncoded(item: ImageItem, as: OutputFormat): Promise<Blob> {
    const key = item.id + ':' + as;
    const previous = exportCache.current.get(key);
    if (previous) return previous;
    const file = await renderExport(item.url, annotationsRef.current[item.id] || [], as,.92,cropsRef.current[item.id],Number(outputWidth)||undefined);
    exportCache.current.set(key, file);
    while (exportCache.current.size > 8) {
      const oldest = exportCache.current.keys().next().value;
      if (oldest) exportCache.current.delete(oldest);
      else break;
    }
    return file;
  }

  function saveBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  async function downloadSingle(item: ImageItem) {
    if (busy || singleBusyId || reviewing) return;
    commitText();
    setSingleBusyId(item.id);
    setError('');
    try {
      const file = await getEncoded(item, format);
      const at = images.findIndex(image => image.id === item.id);
      if (at === -1) return;
      saveBlob(file, filename(projectName, item, at, format));
      // A single download should not suppress the navigation warning for other
      // unsaved screenshots still in the batch.
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not download the image.');
    } finally {
      setSingleBusyId(null);
    }
  }

  function upload(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) addFiles(event.target.files);
    event.target.value = '';
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if(tool==='crop'){
      if(!activeRef.current||!event.isPrimary||event.button!==0||busy||reviewing||singleBusyId)return;
      const origin=point(event);cropDrag.current={id:activeRef.current.id,pointerId:event.pointerId,start:origin,current:cropBetween(origin,origin)};
      event.currentTarget.setPointerCapture(event.pointerId);requestPaint();return;
    }
    const item = activeRef.current;
    if (!item || (event.pointerType === 'mouse' && event.button !== 0 &&
      event.button !== 1)) return;
    if (event.pointerType === 'touch') {
      touchPoints.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touchPoints.current.size > 1) {
        suppressTouch.current = true;
        drawn.current = null;
        draftArrow.current = null;
        moveRef.current = null;
        cancelText();
        const touches = Array.from(touchPoints.current.values());
        pinch.current = {
          distance: Math.max(1, Math.hypot(touches[1].x - touches[0].x,
            touches[1].y - touches[0].y)),
          x: (touches[0].x + touches[1].x) / 2,
          y: (touches[0].y + touches[1].y) / 2,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        requestPaint();
        return;
      }
    }
    if (suppressTouch.current || drawn.current || pan.current) return;
    event.preventDefault();
    if (spaceDown.current || event.button === 1) {
      const viewport = stage.current;
      if (!viewport) return;
      pan.current = { pointerId: event.pointerId, x: event.clientX,
        y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    const pos = point(event);
    if (textDraftRef.current) commitText();
    const rect = event.currentTarget.getBoundingClientRect();
    const hit = hitTestAnnotation(annotationsRef.current[item.id] || [],
      pos, rect.width / zoomRef.current, rect.height / zoomRef.current, zoomRef.current);
    if (hit) {
      const original = annotationsRef.current[item.id][hit.index];
      selectAnnotation({ imageId: item.id, index: hit.index });
      moveRef.current = { pointerId: event.pointerId, imageId: item.id,
        index: hit.index, part: hit.part, start: pos, original,
        current: original, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    selectAnnotation(null);
    if (tool === 'select') return;
    if (tool === 'text') {
      openText({ imageId: item.id, ...pos, color, value: '' });
      return;
    }
    const arrow: ArrowAnnotation = {
      kind: 'arrow', color, style: arrowStyle, x1: pos.x, y1: pos.y, x2: pos.x, y2: pos.y,
    };
    drawn.current = { pointerId: event.pointerId, imageId: item.id, arrow };
    draftArrow.current = arrow;
    event.currentTarget.setPointerCapture(event.pointerId);
    requestPaint();
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const crop=cropDrag.current;
    if(crop?.pointerId===event.pointerId){crop.current=cropBetween(crop.start,point(event));requestPaint();return;}
    if(tool==='crop')return;
    if (event.pointerType === 'touch' && touchPoints.current.has(event.pointerId)) {
      touchPoints.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touchPoints.current.size > 1) {
        event.preventDefault();
        const touches = Array.from(touchPoints.current.values());
        const distance = Math.max(1, Math.hypot(touches[1].x - touches[0].x,
          touches[1].y - touches[0].y));
        const x = (touches[0].x + touches[1].x) / 2;
        const y = (touches[0].y + touches[1].y) / 2;
        const previous = pinch.current;
        if (previous) {
          const viewport = stage.current;
          if (viewport) {
            viewport.scrollLeft -= x - previous.x;
            viewport.scrollTop -= y - previous.y;
          }
          zoomAt(zoomRef.current * distance / previous.distance, x, y);
        }
        pinch.current = { distance, x, y };
        return;
      }
      if (suppressTouch.current) return;
    }
    if (pan.current?.pointerId === event.pointerId) {
      event.preventDefault();
      const viewport = stage.current;
      if (viewport) {
        viewport.scrollLeft = pan.current.left - (event.clientX - pan.current.x);
        viewport.scrollTop = pan.current.top - (event.clientY - pan.current.y);
      }
      return;
    }
    const moving = moveRef.current;
    if (moving?.pointerId === event.pointerId) {
      const pos = point(event);
      const dx = pos.x - moving.start.x;
      const dy = pos.y - moving.start.y;
      if (Math.hypot(dx * event.currentTarget.getBoundingClientRect().width,
        dy * event.currentTarget.getBoundingClientRect().height) > 2) {
        moving.moved = true;
      }
      if (moving.moved) {
        moving.current = moveAnnotation(moving.original, dx, dy, moving.part);
        requestPaint();
      }
      return;
    }
    const current = drawn.current;
    if (!current || current.pointerId !== event.pointerId ||
      current.imageId !== activeRef.current?.id) return;
    const pos = point(event);
    draftArrow.current = { ...current.arrow, x2: pos.x, y2: pos.y };
    requestPaint();
  }

  function finish(event: PointerEvent<HTMLCanvasElement>, cancelled = false) {
    const crop=cropDrag.current;
    if(crop?.pointerId===event.pointerId){
      cropDrag.current=null;
      if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
      const next=cropBetween(crop.start,point(event));
      if(!cancelled&&validCrop(next))changeCrops({...cropsRef.current,[crop.id]:next});
      requestPaint();return;
    }
    if (event.pointerType === 'touch') {
      touchPoints.current.delete(event.pointerId);
      if (touchPoints.current.size < 2) pinch.current = null;
      if (suppressTouch.current) {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        if (touchPoints.current.size === 0) suppressTouch.current = false;
        requestPaint();
        return;
      }
    }
    if (pan.current?.pointerId === event.pointerId) {
      pan.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      return;
    }
    const moving = moveRef.current;
    if (moving?.pointerId === event.pointerId) {
      moveRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (!cancelled && moving.moved &&
        JSON.stringify(moving.current) !== JSON.stringify(moving.original)) {
        const original = annotationsRef.current[moving.imageId] || [];
        if (original[moving.index]) {
          const next = original.slice();
          next[moving.index] = moving.current;
          updateAnnotations({ ...annotationsRef.current, [moving.imageId]: next });
        }
      }
      requestPaint();
      return;
    }
    const current = drawn.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    drawn.current = null;
    const pos = point(event);
    const arrow: ArrowAnnotation = { ...current.arrow, x2: pos.x, y2: pos.y };
    draftArrow.current = null;
    const bounds = event.currentTarget.getBoundingClientRect();
    const length = Math.hypot((arrow.x2 - arrow.x1) * bounds.width,
      (arrow.y2 - arrow.y1) * bounds.height);
    if (!cancelled && length >= 7 && current.imageId === activeRef.current?.id) {
      updateAnnotations({
        ...annotationsRef.current,
        [current.imageId]: [...(annotationsRef.current[current.imageId] || []), arrow],
      });
    }
    requestPaint();
  }

  function undo() {
    const item = activeRef.current;
    if (!item) return;
    if (textDraftRef.current) { cancelText(); return; }
    const history = historyRef.current[item.id] || [];
    if (!history.length) return;
    const previous = history[history.length - 1];
    historyRef.current[item.id] = history.slice(0, -1);
    updateAnnotations({ ...annotationsRef.current, [item.id]: previous }, false);
    selectAnnotation(null);
  }

  function clear() {
    const item = activeRef.current;
    if (!item) return;
    cancelText();
    if (!(annotationsRef.current[item.id] || []).length) return;
    updateAnnotations({ ...annotationsRef.current, [item.id]: [] });
    selectAnnotation(null);
  }

  async function autoReview() {
    if (!reviewOpen || !images.length || reviewing || busy || singleBusyId || reviewAbort.current) return;
    commitText();
    const controller = new AbortController();
    reviewAbort.current = controller;
    setReviewing(true); setError('');
    const batch = [...images];
    const intent = reviewIntent.trim() || 'Find visible, actionable design defects only; do not flag deliberate stylistic choices.';
    let cursor = 0, completed = 0, failures = 0, conflicts = 0, marked = 0;
    let lastError = '';
    setReviewProgress('Reviewing 0 / ' + batch.length);
    try {
      await Promise.all(Array.from({ length: Math.min(2, batch.length) }, async () => {
        while (!controller.signal.aborted && cursor < batch.length) {
          const item = batch[cursor++];
          const before = annotationsRef.current[item.id];
          try {
            const cacheKey = item.id + ':' + intent;
            let findings = reviewCache.current.get(cacheKey);
            if (!findings) {
              findings = await reviewScreenshot(item.file, intent, controller.signal);
              if (reviewCache.current.size >= 48) reviewCache.current.delete(reviewCache.current.keys().next().value!);
              reviewCache.current.set(cacheKey, findings);
            }
            if (controller.signal.aborted) break;
            // Never replace a manual edit made while inference was running.
            if (annotationsRef.current[item.id] !== before) { conflicts++; continue; }
            const next: Annotation[] = [...(before || []).filter(note => note.kind !== 'arrow' || !note.review)];
            for (const finding of findings) {
              next.push({ kind: 'arrow', color, style: arrowStyle, ...finding.arrow,
                review: { issue: finding.issue, probability: finding.probability, confidence: finding.confidence, intent } });
            }
            if (findings.length || (before || []).some(note => note.kind === 'arrow' && note.review)) {
              updateAnnotations({ ...annotationsRef.current, [item.id]: next });
              if (selectedRef.current?.imageId === item.id) selectAnnotation(null);
            }
            marked += findings.length;
          } catch (cause) {
            if (!controller.signal.aborted) { failures++; lastError = cause instanceof Error ? cause.message : 'Review failed'; }
          } finally {
            completed++;
            if (!controller.signal.aborted) setReviewProgress('Reviewing ' + completed + ' / ' + batch.length);
          }
        }
      }));
      if (controller.signal.aborted) setReviewProgress('Review stopped · completed marks kept');
      else setReviewProgress(marked + ' suggestions · ' + completed + ' images' + (conflicts ? ' · ' + conflicts + ' edited during review' : ''));
      if (failures) setError(failures + ' image(s) could not be reviewed. ' + lastError);
    } finally {
      if (reviewAbort.current === controller) { reviewAbort.current = null; setReviewing(false); }
    }
  }

  async function download() {
    if (!images.length || busy || singleBusyId || reviewing) return;
    commitText();
    setBusy(true);
    setError('');
    try {
      // Two/three encoders in flight rather than forcing every image to wait for
      // the previous canvas to finish encoding. Keep ZIP entry order deterministic.
      const entries: ZipEntry[] = new Array(images.length);
      let nextIndex = 0;
      let completed = 0;
      const workerCount = Math.min(3, images.length);
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < images.length) {
          const i = nextIndex++;
          const image = images[i];
          const blob = await getEncoded(image, format);
          entries[i] = { name: filename(projectName, image, i, format), file: blob };
          completed++;
          setProgress('Exporting ' + completed + ' / ' + images.length);
        }
      }));
      setProgress('Packing ZIP…');
      const review = images.flatMap((item, i) => (annotationsRef.current[item.id] || []).flatMap(note =>
        note.kind === 'arrow' && note.review ? [{ file: entries[i].name, sourceTarget: { x: note.x2, y: note.y2 }, crop: cropsRef.current[item.id] || null, ...note.review }] : []));
      if (review.length) entries.push({ name: 'review.json', file: new Blob([JSON.stringify({ project: projectName, suggestions: review }, null, 2)], { type: 'application/json' }) });
      const zip = await packZip(entries);
      saveBlob(zip, (projectName.trim().replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').slice(0, 90) ||
        'Screenshots') + ' screenshots.zip');
      downloaded.current = true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not export these screenshots.');
    } finally {
      setBusy(false);
      setProgress('');
    }
  }

  const count = active ? (annotations[active.id] || []).length : 0;
  const reducedMotion = useReducedMotion();
  // Keep the iOS layout unchanged; hover transforms run only on real
  // pointer-hover devices, while taps keep a small, quiet press response.
  const hoverCapable = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const hoverMotion = reducedMotion ? {} : {
    whileHover: hoverCapable ? { y: -1 } : undefined,
    whileTap: { scale: 0.985 },
    transition: { duration: 0.17, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] },
  };
  return <div className="draw-page" data-draw-theme={drawTheme}>
    <header className="draw-header">
      <div className="draw-heading">
        <a href={location.hostname==='draw.finrow.pro'?'https://markdown.finrow.pro':'/'} className="draw-back" aria-label="Back to Flow"><Icon name="back" size={17} /></a>
        <span className="draw-wordmark"><span className="draw-logo"><FlowMark size={22} /></span>Draw</span>
        <span className="draw-heading-separator" aria-hidden="true" />
        <label className="draw-project-label" htmlFor="draw-project">Project name</label>
        <input id="draw-project" className="draw-project-input" value={projectName}
          maxLength={90} spellCheck={false} aria-label="Project name for screenshot export"
          onChange={event => { setProjectName(event.target.value); downloaded.current = false; }}
          placeholder="Project name" />
      </div>
      <div className="draw-header-actions">
        <input ref={input} className="draw-file-input" type="file"
          accept="image/*,.svg" multiple onChange={upload} aria-label="Upload images" />
        <motion.button {...hoverMotion} className="draw-button" type="button" onClick={() => input.current?.click()}>
          <Icon name="imageAdd" size={15} /> Add images
        </motion.button>
        <button type="button" className="draw-button draw-review-toggle" role="switch" aria-checked={reviewOpen} aria-label="Enable Jev"
          onClick={() => { if (reviewOpen) reviewAbort.current?.abort(); setReviewOpen(!reviewOpen); }}><span className="jev-switch-track" aria-hidden="true"><i/></span> Jev {reviewOpen ? 'on' : 'off'}</button>
        <motion.button {...hoverMotion} className="draw-button draw-button-primary" type="button"
          disabled={!active || busy || !!singleBusyId || reviewing}
          onClick={() => { if (active) void downloadSingle(active); }}>
          <Icon name="download" size={15} /> {singleBusyId === active?.id ? 'Exporting…' : 'Export image'}
        </motion.button>
        <motion.button {...hoverMotion} className="draw-button" type="button"
          disabled={!images.length || busy || !!singleBusyId || reviewing}
          onClick={() => { void download(); }}>
          <Icon name="download" size={15} /> {busy ? progress || 'Exporting…' : 'Export all'}
        </motion.button>
      </div>
    </header>
    {reviewOpen && <section className="draw-review-panel" aria-label="AI screenshot review">
      <div className="draw-review-heading"><strong>Jev</strong><span>Review sends screenshots to TypeSafe. Cropping stays on this device.</span></div>
      <textarea aria-label="What should the AI review?" value={reviewIntent} maxLength={1500}
        onChange={event => setReviewIntent(event.target.value)} placeholder="Ask Jev (optional)" disabled={reviewing}/>
      <div className="draw-review-actions">
        <button className="draw-button" type="button" disabled={!active||busy||reviewing||!!singleBusyId} onClick={()=>cropToArrows()}>Crop to arrows</button>
        <button className="draw-button" type="button" disabled={!images.length||busy||reviewing||!!singleBusyId} onClick={()=>cropToArrows(true)}>Crop each to arrows</button>
        <button className="draw-button draw-button-primary" type="button" disabled={!images.length || busy || !!singleBusyId}
          onClick={() => reviewing ? reviewAbort.current?.abort() : void autoReview()}>{reviewing ? 'Stop' : 'Review all ' + images.length}</button>
        <span role="status">{reviewProgress}</span>
      </div>
    </section>}

    <main className="draw-layout" onDragOver={event => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }} onDrop={(event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      setOver(false);
      if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
    }} onDragEnter={event => {
      if (event.dataTransfer.types.includes('Files')) setOver(true);
    }} onDragLeave={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(false);
    }}>
      <aside className="draw-rail" aria-label="Uploaded screenshots">
        <div className="draw-rail-heading"><span>Files</span> <span>{images.length}</span></div>
        <div className="draw-image-list">
          {images.map((item, i) => <div key={item.id} className={'draw-image-item' + (index === i ? ' is-selected' : '')}>
            {index === i && <span className="draw-row-selection" />}
            <button type="button" className="draw-image-item-select"
              onClick={() => select(i)} aria-current={index === i ? 'true' : undefined}
              title={item.name} aria-label={'Open ' + filename(projectName, item, i, format)}>
              <img src={item.url} alt="" loading="lazy" decoding="async" fetchPriority="low" />
              <span className="draw-image-item-info">
                <span className="draw-image-item-name">{item.name}</span>
                <span className="draw-image-item-count">{(annotations[item.id] || []).length} note{(annotations[item.id] || []).length === 1 ? '' : 's'}</span>
              </span>
            </button>
            <div className="draw-image-item-actions">
              <button type="button" className="draw-image-item-action"
                disabled={busy || !!singleBusyId || reviewing}
                aria-label={'Download ' + filename(projectName, item, i, format)}
                title={'Download ' + filename(projectName, item, i, format)}
                onClick={() => { void downloadSingle(item); }}>
                {singleBusyId === item.id ? '…' : <Icon name="download" size={14} />}
              </button>
              <button type="button" className="draw-image-item-action draw-image-remove"
                disabled={busy || !!singleBusyId || reviewing}
                aria-label={'Remove ' + item.name} title={'Remove ' + item.name}
                onClick={() => removeImage(item.id)}><Icon name="close" size={14} /></button>
            </div>
          </div>)}
          {!images.length && <span className="draw-rail-empty">No screenshots yet.</span>}
        </div>
      </aside>

      <section className="draw-workspace" aria-label="Annotate screenshot">
        <div className="draw-toolbar">
          <div className="draw-tools" role="group" aria-label="Annotation tool">
            <motion.button {...hoverMotion} type="button" className={'draw-tool' + (tool === 'select' ? ' is-active' : '')}
              aria-pressed={tool === 'select'}
              onClick={() => { commitText(); setTool('select'); }}><Icon name="cursor" size={15} /> <span>Select</span></motion.button>
            <motion.button {...hoverMotion} type="button" className={'draw-tool' + (tool === 'arrow' ? ' is-active' : '')}
              aria-pressed={tool === 'arrow'}
              onClick={() => { commitText(); setTool('arrow'); }}><Icon name="arrowUpRight" size={15} /> <span>Arrow</span></motion.button>
            <button type="button" className={'draw-tool'+(tool==='crop'?' is-active':'')} aria-pressed={tool==='crop'} disabled={!active||busy||reviewing||!!singleBusyId} onClick={()=>{commitText();selectAnnotation(null);setTool('crop');}}>Crop</button>
            <motion.button {...hoverMotion} type="button" className={'draw-tool' + (tool === 'text' ? ' is-active' : '')}
              aria-pressed={tool === 'text'} onClick={() => setTool('text')}>
              <Icon name="text" size={15} /> <span>Text</span></motion.button>
          </div>
          <div className="draw-style-picker">
            <motion.button type="button" className="draw-style-trigger"
              whileHover={reducedMotion ? undefined : { y: -1 }}
              whileTap={reducedMotion ? undefined : { scale: 0.985 }}
              transition={{ duration: reducedMotion ? 0 : 0.19, ease: [0.22, 1, 0.36, 1] }}
              aria-haspopup="menu" aria-expanded={styleOpen}
              aria-label={'Arrow style: ' + arrowStyle}
              onClick={() => { commitText(); setTool('arrow'); setStyleOpen(open => !open); }}>
              <ArrowStylePreview style={arrowStyle} />
              <span>{({hairline:'Hairline','thin-curve':'Thin curve',double:'Double',sketch:'Sketch',solid:'Solid',line:'Open',fine:'Fine',curve:'Curve',marker:'Marker'} as const)[arrowStyle]}</span>
              <span className="draw-style-chevron" aria-hidden="true">⌄</span>
            </motion.button>
            <AnimatePresence>
              {styleOpen && <motion.div className="draw-style-menu" role="menu"
                initial={reducedMotion ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -3 }}
                transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}>
                {arrowStyles.map(style =>
                  <button key={style} type="button" role="menuitemradio"
                    aria-checked={arrowStyle === style}
                    className={arrowStyle === style ? 'is-selected' : ''}
                    onClick={() => chooseArrowStyle(style)}>
                    <ArrowStylePreview style={style} />
                    <span>{({hairline:'Hairline arrow','thin-curve':'Thin curved arrow',double:'Double-ended arrow',sketch:'Sketch arrow',solid:'Solid arrow',line:'Open arrow',fine:'Fine arrow',curve:'Curved arrow',marker:'Marker arrow'} as const)[style]}</span>
                  </button>)}
              </motion.div>}
            </AnimatePresence>
          </div>
          <div className="draw-swatches" role="group" aria-label="Annotation color">
            {COLORS.map(c => <motion.button {...hoverMotion} key={c} type="button"
              className={'draw-swatch' + (color === c ? ' is-active' : '')}
              style={{ background: c }} aria-label={'Use ' + c} aria-pressed={color === c}
              onClick={() => setColor(c)} />)}
            <label className="draw-custom-color" title="Custom annotation color">
              <input type="color" aria-label="Custom annotation color" value={color}
                onChange={event => setColor(event.target.value)} />
            </label>
          </div>
          <details className="draw-theme-picker">
            <summary aria-label="Draw theme"><Icon name={drawTheme === 'light' || drawTheme === 'paper' ? 'sun' : 'moon'} size={14}/><span>{{ system: 'Default', dark: 'Dark', light: 'Light', graphite: 'Graphite', paper: 'Paper' }[drawTheme]}</span><Icon name="caretDown" size={11}/></summary>
            <div className="draw-theme-menu" role="group" aria-label="Canvas theme">
              {(['system','dark','light','graphite','paper'] as const).map(theme => <button type="button" key={theme} aria-pressed={drawTheme === theme}
                onClick={event => { setDrawTheme(theme); event.currentTarget.closest('details')?.removeAttribute('open'); }}>
                <span>{{ system: 'Default', dark: 'Dark', light: 'Light', graphite: 'Graphite', paper: 'Paper' }[theme]}</span>
                {drawTheme === theme && <Icon name="check" size={13}/>}
              </button>)}
            </div>
          </details>
          <div className="draw-format" role="group" aria-label="Export format">
            <motion.button {...hoverMotion} type="button" aria-pressed={format === 'webp'}
              className={format === 'webp' ? 'is-active' : ''}
              onClick={() => setFormat('webp')}>WebP</motion.button>
            <motion.button {...hoverMotion} type="button" aria-pressed={format === 'jpeg'}
              className={format === 'jpeg' ? 'is-active' : ''}
              onClick={() => setFormat('jpeg')}>JPEG</motion.button>
          </div>
        </div>
        <div className="draw-subbar">
          <div className="draw-navigation">
            <motion.button {...hoverMotion} type="button" className="draw-button" disabled={index === 0 || !images.length}
              onClick={() => select(index - 1)}><Icon name="back" size={15} /><span>Previous</span></motion.button>
            <span className="draw-pagination">{images.length ? index + 1 : 0} / {images.length}</span>
            <motion.button {...hoverMotion} type="button" className="draw-button"
              disabled={!images.length || index === images.length - 1}
              onClick={() => select(index + 1)}><span>Next</span><Icon name="forward" size={15} /></motion.button>
          </div>
          <div className="draw-edit-actions">
            <span className="draw-arrow-count">{count} note{count === 1 ? '' : 's'}</span>
            {active && selected && selected.imageId === active.id && (annotations[active.id]?.[selected.index]?.kind === 'text') &&
              <motion.button {...hoverMotion} type="button" className="draw-text-button" onClick={editSelectedText}>Edit text</motion.button>}
            {active && selected && selected.imageId === active.id &&
              <motion.button {...hoverMotion} type="button" className="draw-text-button draw-remove-annotation"
                onClick={deleteSelected}><Icon name="trash" size={14} /> Delete selected</motion.button>}
            <motion.button {...hoverMotion} type="button" className="draw-text-button"
              disabled={!historyRef.current[active?.id || '']?.length && !textDraft}
              onClick={undo}><Icon name="undo" size={14} /> Undo</motion.button>
            <motion.button {...hoverMotion} type="button" className="draw-text-button"
              disabled={!count && !textDraft} onClick={clear}><Icon name="close" size={14} /> Clear</motion.button>
          </div>
        </div>

        {active && <div className="draw-crop-controls">
          <button type="button" className="draw-button" disabled={busy||reviewing||!!singleBusyId} onClick={()=>cropToArrows()}>Crop to arrows</button>
          <button type="button" className="draw-button" disabled={busy||reviewing||!!singleBusyId||images.length<2} onClick={()=>cropToArrows(true)}>Crop each to arrows</button>
          <button type="button" className="draw-button" disabled={!crops[active.id]||images.length<2||busy||reviewing||!!singleBusyId} onClick={()=>{const c=cropsRef.current[active.id];if(c)changeCrops(Object.fromEntries(images.map(item=>[item.id,c])));}}>Apply crop to all</button>
          <button type="button" className="draw-button" disabled={!crops[active.id]||busy||reviewing||!!singleBusyId} onClick={()=>{const next={...cropsRef.current};delete next[active.id];changeCrops(next);}}>Reset crop</button>
          <label>Max export width <input type="number" min="1" max="16384" placeholder="Original" aria-label="Maximum export width in pixels" value={outputWidth} disabled={busy||reviewing||!!singleBusyId} onChange={e=>{const v=e.target.value;if(v!==''&&(!Number.isInteger(Number(v))||Number(v)<1||Number(v)>16384))return;setOutputWidth(v);exportCache.current.clear();downloaded.current=false;}}/> px</label>
        </div>}
        <div ref={stage} className={'draw-stage' + (over ? ' is-drop-target' : '')}
          tabIndex={0} aria-label="Image canvas. Wheel or pinch to zoom, plus and minus to zoom, zero to fit. Hold Space and drag to pan.">
          {active ? <div className="draw-zoom-space" key={active.id}
            style={{ width: fit.width * zoom, height: fit.height * zoom }}>
            <div className="draw-image-frame" ref={frame}
              style={{ width: fit.width, height: fit.height,
                transform: 'scale(' + zoom + ')', transformOrigin: 'top left' }}>
            <img ref={sourceImage} src={active.url} alt={active.name}
              draggable={false} onLoad={() => { measureFit(); requestPaint(); }} />
            <canvas ref={canvas} className={tool==='crop'?'draw-crop-canvas':tool === 'select' ? 'draw-select-canvas' : ''}
              aria-label={tool==='crop'?'Drag to select a crop region':tool === 'arrow' ? 'Draw an arrow or move an existing annotation' :
                tool === 'text' ? 'Add text or move an existing annotation' :
                'Select, move or adjust an annotation'}
              onPointerDown={start} onPointerMove={move}
              onPointerUp={event => finish(event)}
              onPointerCancel={event => finish(event, true)}
              onDoubleClick={event => {
                const item = activeRef.current;
                if (!item) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const hit = hitTestAnnotation(annotationsRef.current[item.id] || [],
                  point(event), rect.width / zoomRef.current,
                  rect.height / zoomRef.current, zoomRef.current);
                if (hit && annotationsRef.current[item.id][hit.index]?.kind === 'text') {
                  selectAnnotation({ imageId: item.id, index: hit.index });
                  editSelectedText();
                }
              }} />
            {textDraft?.imageId === active.id && <textarea ref={textInput}
              className="draw-inline-text" aria-label="Screenshot annotation text"
              placeholder="Describe the issue…"
              maxLength={240} rows={2} value={textDraft.value}
              style={{ left: Math.min(70, textDraft.x * 100) + '%',
                top: Math.min(82, textDraft.y * 100) + '%',
                borderColor: textDraft.color }}
              onChange={event => {
                const previous = textDraftRef.current;
                if (!previous) return;
                const next = { ...previous, value: event.target.value };
                textDraftRef.current = next;
                setTextDraft(next);
              }}
              onKeyDown={event => {
                if (event.key === 'Escape') { event.preventDefault(); cancelText(); }
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault(); commitText();
                }
              }}
              onBlur={commitText} />}
            </div>
          </div> : <button type="button" className="draw-empty"
            onClick={() => input.current?.click()}>
            <span className="draw-empty-mark"><Icon name="imageAdd" size={36} /></span>
            <span className="draw-empty-title">Your canvas is ready.</span><span className="draw-empty-action"><Icon name="plus" size={14} /> Add screenshots</span>
            <span className="draw-empty-hint">
              Add an image, point to the detail, and export annotated screenshots.
            </span>
          </button>}
        </div>
        <footer className="draw-footer">
          <span>{active && selected && selected.imageId === active.id ?
            'Drag to move · Delete removes · Arrow keys nudge by 1 pixel · Enter edits text' :
            tool==='crop'?'Drag to crop · Original stays intact · Export uses the crop':tool === 'arrow' ? 'Drag to draw · Select any annotation to move · Pinch / wheel to zoom' :
            tool === 'text' ? 'Tap to add text · Drag existing text to move · Pinch / wheel to zoom' :
            'Click to select · Drag to move · Double-click text to edit'}</span>
          <span>{format === 'webp' ? 'WebP' : 'JPEG'} · {images.length} image{images.length === 1 ? '' : 's'}</span>
        </footer>
        {error && <div className="draw-error" role="alert">{error}
          <button type="button" onClick={() => setError('')} aria-label="Dismiss error"><Icon name="close" size={15} /></button>
        </div>}
      </section>
    </main>
  </div>;
}
