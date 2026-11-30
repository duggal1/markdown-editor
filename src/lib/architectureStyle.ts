import { DEFAULT_ACCENT, type AccentTheme } from './accentTheme';

export type ArchitectureTone = 'light' | 'dark';
export const ARCHITECTURE_INKS: Record<AccentTheme, string> = {
  orange: '#ea580c', green: '#16a34a', sky: '#0284c7', blue: '#2563eb',
  purple: '#9333ea', pink: '#db2777', teal: '#0d9488', indigo: '#4f46e5', rose: '#e11d48',
};
const SUPPORT: readonly AccentTheme[] = ['orange', 'sky', 'green', 'purple', 'rose', 'teal', 'blue', 'pink', 'indigo'];

/** Distribute the selected accent evenly through approximately 30% of marks.
 * Never duplicate it in the supporting palette. Stable across renders. */
export function architectureColors(count: number, accent: AccentTheme = DEFAULT_ACCENT, monochrome = false): string[] {
  const primary = ARCHITECTURE_INKS[accent];
  const rest = SUPPORT.filter(item => item !== accent);
  const primaryCount = count ? Math.max(1, Math.round(count * .3)) : 0;
  let supportIndex = 0;
  return Array.from({length: count}, (_, i) => {
    if (monochrome || Math.floor(i * primaryCount / count) !== Math.floor((i + 1) * primaryCount / count) || i === 0 && count === 1) return primary;
    return ARCHITECTURE_INKS[rest[supportIndex++ % rest.length]];
  });
}

/** Stable hand-drawn geometry, with asymmetric corners and long pencil strokes. */
export function sketchOutline(x: number, y: number, w: number, h: number, pass = 0): string {
  const r = Math.min(15, w / 5, h / 4);
  const j = Math.min(3.8, r / 2);
  const p = pass ? -1 : 1;
  return `M ${x+r} ${y+p*j*.35}
    Q ${x+w*.24} ${y-p*j} ${x+w*.51} ${y+p*j*.42}
    Q ${x+w*.77} ${y+p*j*.9} ${x+w-r} ${y-p*j*.22}
    Q ${x+w+p*j} ${y+p*j*.3} ${x+w-p*j*.35} ${y+r}
    Q ${x+w-p*j*.85} ${y+h*.51} ${x+w+p*j*.4} ${y+h-r}
    Q ${x+w+p*j*.2} ${y+h+p*j} ${x+w-r} ${y+h-p*j*.2}
    Q ${x+w*.75} ${y+h-p*j} ${x+w*.47} ${y+h+p*j*.55}
    Q ${x+w*.21} ${y+h+p*j*.85} ${x+r} ${y+h-p*j*.3}
    Q ${x-p*j} ${y+h+p*j*.3} ${x+p*j*.25} ${y+h-r}
    Q ${x+p*j*.85} ${y+h*.5} ${x-p*j*.4} ${y+r}
    Q ${x-p*j*.2} ${y-p*j*.7} ${x+r} ${y+p*j*.35} Z`;
}

export function architectureInk(tone: ArchitectureTone): string {
  return tone === 'dark' ? '#f5f5f5' : '#262626';
}

/** Smooth side routing retains explicit source/target endpoints. */
export function architectureConnector(x1: number, y1: number, lane: number, x2: number, y2: number): string {
  const dy = y2-y1;
  const radius = Math.min(20, Math.abs(dy)/3, Math.abs(lane-x1)/2, Math.abs(lane-x2)/2);
  const sign = Math.sign(dy);
  const inX = lane - Math.sign(lane-x1)*radius;
  const outX = lane + Math.sign(x2-lane)*radius;
  return `M ${x1} ${y1} L ${inX} ${y1} Q ${lane} ${y1} ${lane} ${y1+sign*radius}
    L ${lane} ${y2-sign*radius} Q ${lane} ${y2} ${outX} ${y2} L ${x2} ${y2}`;
}

/** Render close to the native Mermaid font scale. Wide drawings scroll instead
 * of collapsing to unreadable labels; narrow drawings never stretch to fill. */
export function diagramDisplaySize(viewBox: string | null): { width: number; height: number } | null {
  const parts = (viewBox || '').trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= 0 || parts[3] <= 0) return null;
  const [,,w,h] = parts;
  const scale = Math.min(1.1, 6000 / Math.max(w,h));
  return { width: Math.max(1, Math.round(w*scale)), height: Math.max(1, Math.round(h*scale)) };
}
export function diagramTint(hex: string, tone: ArchitectureTone): string {
  const bg = tone === 'dark' ? 10 : 250;
  return '#' + [1,3,5].map(i=>Math.round(parseInt(hex.slice(i,i+2),16)*.12+bg*.88).toString(16).padStart(2,'0')).join('');
}
