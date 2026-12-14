import type { Annotation, Point } from './annotations';

export type Crop = { left: number; top: number; right: number; bottom: number };
const clamp = (n: number) => Math.max(0, Math.min(1,n));
export function cropBetween(a: Point,b: Point): Crop {
  return {left:clamp(Math.min(a.x,b.x)),top:clamp(Math.min(a.y,b.y)),right:clamp(Math.max(a.x,b.x)),bottom:clamp(Math.max(a.y,b.y))};
}
export function validCrop(c: Crop) {
  return [c.left,c.top,c.right,c.bottom].every(n=>Number.isFinite(n)&&n>=0&&n<=1) && c.right-c.left>=.005 && c.bottom-c.top>=.005;
}
export function arrowCrop(notes: Annotation[]): Crop | undefined {
  const arrows=notes.filter(n=>n.kind==='arrow');
  if(!arrows.length)return;
  const xs=arrows.flatMap(n=>[n.x1,n.x2]),ys=arrows.flatMap(n=>[n.y1,n.y2]);
  return {left:clamp(Math.min(...xs)-.12),top:clamp(Math.min(...ys)-.12),right:clamp(Math.max(...xs)+.12),bottom:clamp(Math.max(...ys)+.12)};
}
export function cropPixels(c: Crop | undefined,w:number,h:number) {
  const r=c&&validCrop(c)?c:{left:0,top:0,right:1,bottom:1};
  const x=Math.floor(r.left*w),y=Math.floor(r.top*h);
  return {x,y,width:Math.max(1,Math.ceil(r.right*w)-x),height:Math.max(1,Math.ceil(r.bottom*h)-y)};
}
