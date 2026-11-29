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

export function sketchOutline(x: number, y: number, w: number, h: number): string {
  const r = Math.min(12, w / 4, h / 4);
  const bend = Math.min(.85, r / 6);
  return `M ${x+r} ${y} Q ${x+w*.5} ${y-bend} ${x+w-r} ${y}
    Q ${x+w} ${y} ${x+w} ${y+r}
    Q ${x+w+bend} ${y+h*.5} ${x+w} ${y+h-r}
    Q ${x+w} ${y+h} ${x+w-r} ${y+h}
    Q ${x+w*.5} ${y+h+bend} ${x+r} ${y+h}
    Q ${x} ${y+h} ${x} ${y+h-r}
    Q ${x-bend} ${y+h*.5} ${x} ${y+r}
    Q ${x} ${y} ${x+r} ${y} Z`;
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
