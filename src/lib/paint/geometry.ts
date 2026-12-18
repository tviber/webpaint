import type { Point, Rect, Tool } from './types';

export const limit = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const bounds = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x,b.x), y: Math.min(a.y,b.y),
  width: Math.abs(b.x-a.x), height: Math.abs(b.y-a.y),
});
export const has = (r: Rect, p: Point) => p.x>=r.x && p.y>=r.y && p.x<r.x+r.width && p.y<r.y+r.height;
export const contains = (a: Rect, b: Rect) => b.x>=a.x && b.y>=a.y &&
  b.x+b.width<=a.x+a.width && b.y+b.height<=a.y+a.height;
export const overlaps = (a: Rect, b: Rect) => a.x<b.x+b.width && a.x+a.width>b.x &&
  a.y<b.y+b.height && a.y+a.height>b.y;
export const translate = (r: Rect, p: Point):Rect => ({...r,x:r.x+p.x,y:r.y+p.y});
export const clampDimensions = (w:number,h:number): [number,number] => [
  Number.isFinite(w) ? limit(Math.round(w),1,4096) : 1,
  Number.isFinite(h) ? limit(Math.round(h),1,4096) : 1,
];

export type ResizeAnchor = Readonly<{x:-1|0|1; y:-1|0|1}>;

export function resizeFromAnchor(rect:Rect, anchor:ResizeAnchor, delta:Point, area:Rect):Rect {
  const right=rect.x+rect.width, bottom=rect.y+rect.height;
  const x=anchor.x<0?limit(rect.x+delta.x,area.x,right-1):rect.x;
  const y=anchor.y<0?limit(rect.y+delta.y,area.y,bottom-1):rect.y;
  const nextRight=anchor.x>0?limit(right+delta.x,x+1,area.x+area.width):right;
  const nextBottom=anchor.y>0?limit(bottom+delta.y,y+1,area.y+area.height):bottom;
  return {x,y,width:nextRight-x,height:nextBottom-y};
}

export function remapRect(rect:Rect, from:Rect, to:Rect):Rect {
  const sx=to.width/from.width,sy=to.height/from.height;
  const x=to.x+Math.floor((rect.x-from.x)*sx),y=to.y+Math.floor((rect.y-from.y)*sy);
  const right=to.x+Math.ceil((rect.x+rect.width-from.x)*sx);
  const bottom=to.y+Math.ceil((rect.y+rect.height-from.y)*sy);
  return {x,y,width:right-x,height:bottom-y};
}

export function shape(ctx: CanvasRenderingContext2D, tool: Tool, a: Point, b: Point, filled: boolean, width: number) {
  const r = bounds(a,b);
  ctx.beginPath();
  if (tool==='rect') ctx.rect(r.x,r.y,r.width,r.height);
  else if (tool==='ellipse') {
    if (!r.width || !r.height) {ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);}
    else ctx.ellipse(r.x+r.width/2,r.y+r.height/2,r.width/2,r.height/2,0,0,Math.PI*2);
  }
  else if (tool==='triangle') {
    ctx.moveTo(r.x+r.width/2,r.y);ctx.lineTo(r.x+r.width,r.y+r.height);
    ctx.lineTo(r.x,r.y+r.height);ctx.closePath();
  }
  else {
    ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
    if (tool==='arrow') {
      const angle=Math.atan2(b.y-a.y,b.x-a.x), head=Math.min(Math.hypot(b.x-a.x,b.y-a.y),Math.max(12,width*3));
      ctx.moveTo(b.x-head*Math.cos(angle-.52),b.y-head*Math.sin(angle-.52));ctx.lineTo(b.x,b.y);
      ctx.lineTo(b.x-head*Math.cos(angle+.52),b.y-head*Math.sin(angle+.52));
    }
  }
  if(filled && (tool==='rect'||tool==='ellipse'||tool==='triangle')) ctx.fill();
  ctx.stroke();
}
