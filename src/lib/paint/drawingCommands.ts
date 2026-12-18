import { bounds, contains, shape, translate } from './geometry.ts'
import type { DrawCommand, Point, Rect, RegionNote } from './types.ts'

const TILE_SIZE=256, MAX_TOUCHES=192, MAX_COMMANDS=160, MAX_POINTS=2400
const hex=(v:unknown):v is string=>typeof v==='string'&&/^#(?:[a-f\d]{3}|[a-f\d]{6}|[a-f\d]{8})$/i.test(v)
const numberIn=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max
const shapeKinds=new Set(['line','arrow','rect','ellipse','triangle'])

export type PreparedDrawing={scope:Rect; entries:DrawingEntry[]}
export type DrawingEntry={command:DrawCommand; touched:Rect; note?:RegionNote}

export function validDrawingRect(r:Rect):boolean{
  return !!r&&r.width>0&&r.height>0&&[r.x,r.y,r.width,r.height,r.x+r.width,r.y+r.height].every(Number.isSafeInteger)
}

export function intersectDrawingRect(a:Rect,b:Rect):Rect{
  const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y)
  return {x,y,width:Math.max(0,Math.min(a.x+a.width,b.x+b.width)-x),height:Math.max(0,Math.min(a.y+a.height,b.y+b.height)-y)}
}

const font=(size:number)=>size+'px system-ui, sans-serif'
const lineHeight=(size:number)=>size*1.25

function tiles(rect:Rect){
  const count=(p:number,n:number)=>Math.ceil((p+n)/TILE_SIZE)-Math.floor(p/TILE_SIZE)
  return count(rect.x,rect.width)*count(rect.y,rect.height)
}

export function prepareDrawing(commands:DrawCommand[],scope:Rect,measure:CanvasRenderingContext2D,maxTouches=MAX_TOUCHES):PreparedDrawing|null{
  if(!Array.isArray(commands)||commands.length<1||commands.length>MAX_COMMANDS||!validDrawingRect(scope))return null
  const clonedScope={...scope}, entries:DrawingEntry[]=[]
  let projectedTiles=0, points=0, totalText=0
  const point=(x:unknown,y:unknown)=>numberIn(x,0,scope.width)&&numberIn(y,0,scope.height)
  const push=(command:DrawCommand,ink:Rect,note?:RegionNote)=>{
    const touched=intersectDrawingRect(translate(ink,scope),scope)
    if(touched.width===0||touched.height===0)return true
    projectedTiles+=tiles(touched)
    if(projectedTiles>maxTouches)return false
    entries.push({command,touched,note})
    return true
  }
  const padded=(ink:Rect,margin:number)=>{
    const x=Math.floor(ink.x-margin),y=Math.floor(ink.y-margin)
    return {x,y,width:Math.ceil(ink.x+ink.width+margin)-x,height:Math.ceil(ink.y+ink.height+margin)-y}
  }
  for(const command of commands){
    if(!command||typeof command!=='object')return null
    if(command.kind==='text'){
      if(!point(command.x,command.y)||!numberIn(command.size,6,220)||!hex(command.color)||
        typeof command.text!=='string'||command.text.length>420)return null
      const text=command.text.replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'').replace(/\t/g,'    ')
      const lines=text.split('\n')
      totalText+=text.length
      if(!text.trim()||totalText>3600||lines.length>16)return null
      measure.font=font(command.size)
      measure.textBaseline='top'
      const metrics=lines.map(line=>measure.measureText(line))
      const left=Math.max(0,...metrics.map(m=>m.actualBoundingBoxLeft||0))
      const right=Math.max(1,...metrics.map(m=>Math.max(m.width,m.actualBoundingBoxRight||0)))
      const above=Math.max(0,...metrics.map(m=>m.actualBoundingBoxAscent||0))
      const below=Math.max(Math.ceil(command.size),...metrics.map(m=>m.actualBoundingBoxDescent||0))
      const x=Math.floor(command.x-left),y=Math.floor(command.y-above)
      const ink={x,y,width:Math.ceil(command.x+right)-x,height:Math.ceil(command.y+lineHeight(command.size)*(lines.length-1)+below)-y}
      const exact=translate(ink,scope)
      const note=contains(scope,exact)?{text,rect:exact}:undefined
      if(!push({...command,text},padded(ink,1),note))return null
    }else if(command.kind==='path'){
      if(!Array.isArray(command.points)||command.points.length<2||!hex(command.stroke)||!numberIn(command.width,.25,128))return null
      points+=command.points.length
      if(points>MAX_POINTS)return null
      const path:Point[]=[]
      let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity
      for(const p of command.points){
        if(!p||!point(p.x,p.y))return null
        path.push({x:p.x,y:p.y})
        x=Math.min(x,p.x);y=Math.min(y,p.y);r=Math.max(r,p.x);b=Math.max(b,p.y)
      }
      if(!push({...command,points:path},padded({x,y,width:r-x,height:b-y},command.width/2+2)))return null
    }else{
      if(!shapeKinds.has(command.kind)||!point(command.x1,command.y1)||!point(command.x2,command.y2)||
        !hex(command.stroke)||!numberIn(command.width,.25,128)||(command.fill!==undefined&&!hex(command.fill)))return null
      const ink=bounds({x:command.x1,y:command.y1},{x:command.x2,y:command.y2})
      if(ink.width===0&&ink.height===0)continue
      const margin=command.width/2+2+(command.kind==='arrow'?Math.max(12,command.width*3):0)
      if(!push({...command},padded(ink,margin)))return null
    }
  }
  return entries.length?{scope:clonedScope,entries}:null
}

export function drawCommand(ctx:CanvasRenderingContext2D,scope:Rect,entry:DrawingEntry){
  const cmd=entry.command
  ctx.save()
  try {
    ctx.translate(scope.x,scope.y)
    if(cmd.kind==='text'){
      ctx.font=font(cmd.size);ctx.textBaseline='top';ctx.textAlign='left';ctx.fillStyle=cmd.color
      cmd.text.split('\n').forEach((text,i)=>ctx.fillText(text,cmd.x,cmd.y+i*lineHeight(cmd.size)))
      return
    }
    ctx.strokeStyle=cmd.stroke;ctx.lineWidth=cmd.width;ctx.lineCap='round';ctx.lineJoin='round'
    if(cmd.kind==='path'){
      ctx.beginPath()
      cmd.points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y))
      ctx.stroke()
    }else{
      const a={x:cmd.x1,y:cmd.y1},b={x:cmd.x2,y:cmd.y2}
      if(cmd.fill!==undefined)ctx.fillStyle=cmd.fill
      shape(ctx,cmd.kind,a,b,cmd.fill!==undefined,cmd.width)
    }
  }finally{ctx.restore();ctx.beginPath()}
}
