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

/** Ground labels by crop coordinates, not text similarity or model ordering. */
export function groundSceneLabels(scene:Scene,evidence?:CropEvidence):Scene {
  if(!evidence||!Number.isSafeInteger(evidence.width)||!Number.isSafeInteger(evidence.height)||
    evidence.width<1||evidence.height<1)return scene
  const {width,height}=evidence
  const notes=evidence.notes.flatMap(({text,rect})=>{
    const {x,y,width:w,height:h}=rect
    if(!text.trim()||[x,y,w,h].some(n=>!Number.isSafeInteger(n))||
      x<0||y<0||w<1||h<1||x+w>width||y+h>height)return []
    return [{text:text.trim(),x:x/width*1000,y:y/height*1000,
      right:(x+w)/width*1000,bottom:(y+h)/height*1000}]
  })
  type Note=typeof notes[number]
  const overlaps=(n:Note,b:Rect)=>n.x<b.x+b.width&&n.right>b.x&&n.y<b.y+b.height&&n.bottom>b.y
  const contains=(n:Note,b:Rect)=>n.x>=b.x&&n.y>=b.y&&n.right<=b.x+b.width&&n.bottom<=b.y+b.height
  const hits=new Map<string,Note[]>()
  const count=new Map<Note,number>()
  for(const node of scene.nodes){
    const matches=notes.filter(note=>overlaps(note,node.bounds))
    for(const note of matches)count.set(note,(count.get(note)??0)+1)
    hits.set(node.id,matches)
  }
  let changed=false
  const nodes=scene.nodes.map(node=>{
    const matches=hits.get(node.id)??[]
    if(matches.length!==1)return node
    const [note]=matches
    if(count.get(note)!==1||!contains(note,node.bounds)||note.text.length>180||note.text===node.label)return node
    changed=true
    return {...node,label:note.text}
  })
  return changed?{...scene,nodes}:scene
}

const forFacts=(label:string)=>label.trim().replace(/\s+/gu,' ')
const brief=(label:string,max:number)=>{
  if(label.length<=max)return label
  let value=''
  for(const char of label){
    if(value.length+char.length>=max)break
    value+=char
  }
  return value+'…'
}
function factList(entries:string[],max:number){
  let result=''
  for(const entry of entries){
    const next=result?result+'；'+entry:entry
    if(next.length>max-2)return result?result+'；…':'…'
    result=next
  }
  return result
}

/** Report observable facts only; no domain inference or edge direction invented. */
export function describeScene(scene:Scene):string {
  if(!scene.nodes.length)return ''
  const nodes=[...scene.nodes].sort((a,b)=>
    a.bounds.y-b.bounds.y||a.bounds.x-b.bounds.x||(a.id<b.id?-1:a.id===b.id?0:1))
  const labels=nodes.map(node=>brief(forFacts(node.label),72))
  const counts=new Map<string,number>()
  for(const label of labels)counts.set(label,(counts.get(label)??0)+1)
  const names=new Map(nodes.map((node,index)=>{
    const label=labels[index]
    const ordinal='节点 '+(index+1)
    return [node.id,label ? (counts.get(label)!>1?ordinal:'')+'「'+label+'」' : ordinal]
  }))
  const edges=scene.edges.filter(edge=>names.has(edge.from)&&names.has(edge.to))
  const summary='图中有 '+nodes.length+' 个节点、'+edges.length+' 条连线。'
  const nodeList='\n节点：'+factList([...names.values()],edges.length?515:1500)
  const edgeList=edges.map(edge=>{
    const label=brief(forFacts(edge.label),50)
    return names.get(edge.from)+(edge.arrow?' → ':' — ')+names.get(edge.to)+(label?'（'+label+'）':'')
  })
  return summary+nodeList+(edges.length?'\n连线：'+factList(edgeList,1600-summary.length-nodeList.length-4):'')
}
