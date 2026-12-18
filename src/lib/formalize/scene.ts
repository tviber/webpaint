import type { Rect } from '../paint/types.ts'

export type SceneNode = {
  id: string; label: string; shape: 'box' | 'ellipse' | 'diamond' | 'text'; bounds: Rect
}
export type SceneEdge = { from: string; to: string; label: string; arrow: boolean }
export type Scene = { nodes: SceneNode[]; edges: SceneEdge[] }
export type CropEvidence = { width:number; height:number; notes: ReadonlyArray<{text:string;rect:Rect}> }

const shapes = new Set(['box', 'ellipse', 'diamond', 'text'])
const table = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string,unknown> : {}
const short = (v: unknown, cap: number) => typeof v === 'string' ? v.trim().slice(0,cap) : ''
const idValue = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v) ? v : ''

export function cleanScene(value: unknown): Scene | null {
  const raw=table(value), ids=new Set<string>(), nodes:SceneNode[]=[]
  if(!Array.isArray(raw.nodes))return null
  for(const item of raw.nodes.slice(0,96)){
    const n=table(item), id=idValue(n.id), label=short(n.label,180)
    const shape=shapes.has(String(n.shape)) ? n.shape as SceneNode['shape'] : null
    const {x,y,width,height}=table(n.bounds)
    if(!id||ids.has(id)||!shape||[x,y,width,height].some(v=>typeof v!=='number'||!Number.isFinite(v)))continue
    const bounds={x:Number(x),y:Number(y),width:Number(width),height:Number(height)}
    if(bounds.x<0||bounds.y<0||bounds.width<1||bounds.height<1||
      bounds.x+bounds.width>1000||bounds.y+bounds.height>1000)continue
    nodes.push({id,label,shape,bounds});ids.add(id)
  }
  if(!nodes.length)return null
  const seen=new Set<string>(), edges:SceneEdge[]=[]
  for(const item of (Array.isArray(raw.edges)?raw.edges:[]).slice(0,192)){
    const e=table(item), from=idValue(e.from), to=idValue(e.to)
    if(!ids.has(from)||!ids.has(to)||from===to)continue
    const label=short(e.label,100), arrow=e.arrow===true
    const key=JSON.stringify([...(arrow?[from,to]:[from,to].sort()),arrow,label])
    if(seen.has(key))continue
    seen.add(key);edges.push({from,to,label,arrow})
  }
  return {nodes,edges}
}

export function sceneSegment(a:SceneNode,b:SceneNode){
  const center=({bounds:r}:SceneNode)=>({x:r.x+r.width/2,y:r.y+r.height/2})
  const ac=center(a),bc=center(b), dx=bc.x-ac.x, dy=bc.y-ac.y
  const boundary=(n:SceneNode,px:number,py:number)=>{
    const wx=Math.abs(px)/(n.bounds.width/2),hy=Math.abs(py)/(n.bounds.height/2)
    const tangency=n.shape==='ellipse'?Math.hypot(wx,hy):n.shape==='diamond'?wx+hy:Math.max(wx,hy)
    return tangency===0?0:1/tangency
  }
  const at=Math.min(.49,boundary(a,dx,dy)), bt=Math.min(.49,boundary(b,dx,dy))
  return {x1:ac.x+dx*at,y1:ac.y+dy*at,x2:bc.x-dx*bt,y2:bc.y-dy*bt,
    x:(ac.x+bc.x)/2,y:(ac.y+bc.y)/2,angle:Math.atan2(dy,dx)}
}

export function evidenceText(evidence:CropEvidence|undefined):string {
  if(!evidence)return ''
  const {width,height}=evidence
  if(!Number.isSafeInteger(width)||width<1||!Number.isSafeInteger(height)||height<1)return ''
  let quota=8000
  const notes=[]
  for(const note of evidence.notes.slice(0,96)){
    const {x,y,width:w,height:h}=note.rect
    if([x,y,w,h].some(n=>!Number.isSafeInteger(n))||x<0||y<0||w<1||h<1||x+w>width||y+h>height)continue
    const text=note.text.trim().slice(0,Math.min(quota,1200))
    if(!text)continue
    notes.push({text,rect:{x,y,width:w,height:h}})
    quota-=text.length
    if(!quota)break
  }
  return JSON.stringify({imagePixels:{width,height},canvasText:notes})
}
