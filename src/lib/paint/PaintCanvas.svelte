<script lang="ts">
  import { onMount } from 'svelte';
  import { bounds, clampDimensions, contains, has, limit, overlaps, shape, translate } from './geometry';
  import { encodeCanvas, floodFill, makeCanvas } from './raster';
  import type { PaintState, Point, Rect, Tool } from './types';

  let { tool='brush', foreground='#181a23', background='#ffffff', size=3, filled=false, zoom=1,
    onchange, onpick, requestText }: {
    tool?: Tool; foreground?: string; background?: string; size?:number; filled?:boolean; zoom?:number;
    onchange?: (state:PaintState)=>void; onpick?: (color:string)=>void;
    requestText?:()=>string | Promise<string>;
  } = $props();

  type Note = { rect:Rect; text:string };
  type Frame = { pixels:ImageData; notes:Note[] };
  type SelectionMove = { source:Rect; destination:Rect; image:HTMLCanvasElement };
  type Gesture = { id:number; start:Point; previous:Point; tool:Tool; before?:Frame; move?:SelectionMove };
  const samePosition=(a:Point,b:Point)=>a.x===b.x&&a.y===b.y;
  let canvas:HTMLCanvasElement;
  let overlay:HTMLCanvasElement;
  let width=$state(960), height=$state(600);
  let selection=$state<Rect|null>(null);
  let notes:Note[]=[];
  let previous:Frame[]=[], future:Frame[]=[];
  let internal:{image:HTMLCanvasElement; inSystem:boolean}|null=null;
  let gesture:Gesture|null=null;
  let revision=0;
  let initialized=false;
  const shapes:Tool[]=['line','rect','ellipse','triangle','arrow'];
  const pen:Tool[]=['brush','pencil','eraser'];
  const historyBytes=96*1024*1024;
  const historyLimit=40;

  const context=()=>canvas.getContext('2d',{willReadFrequently:true})!;
  const top=()=>overlay.getContext('2d')!;
  const sizeSafe=()=>Number.isFinite(size)?limit(size,1,160):3;
  const activeWidth=(what:Tool)=>what==='pencil'?1:sizeSafe();
  const activeColor=(what:Tool)=>what==='eraser'?background:foreground;
  const artBounds=():Rect=>({x:0,y:0,width,height});

  function setSize(w:number,h:number){
    width=w;height=h;
    canvas.width=w;canvas.height=h;
    overlay.width=w;overlay.height=h;
  }

  function snapshot():Frame {
    return {pixels:context().getImageData(0,0,width,height),notes:[...notes]};
  }
  function addFrame(stack:Frame[],f:Frame) {
    stack.push(f);
    let bytes=stack.reduce((total,x)=>total+x.pixels.data.length,0);
    while(stack.length>1 && (stack.length>historyLimit || bytes>historyBytes)){
      bytes-=stack.shift()!.pixels.data.length;
    }
  }
  function restore(frame:Frame) {
    setSize(frame.pixels.width,frame.pixels.height);
    context().putImageData(frame.pixels,0,0);
    notes=[...frame.notes];selection=null;update();
  }
  function fillBackground(ctx=context(),r:Rect=artBounds()){
    ctx.clearRect(r.x,r.y,r.width,r.height);
    ctx.fillStyle=background;ctx.fillRect(r.x,r.y,r.width,r.height);
  }
  function forgetWithin(rect:Rect) { notes=notes.filter(n=>!overlaps(n.rect,rect)); }
  function update() { ++revision; drawOverlay(); onchange?.(readState()); }
  function commit(frame:Frame) { addFrame(previous,frame);future=[];update(); }
  function stopGesture() {
    if(!gesture)return;
    const g=gesture;
    gesture=null;
    if(overlay.hasPointerCapture(g.id))overlay.releasePointerCapture(g.id);
    if(g.before)restore(g.before);
  }
  function operation(action:()=>void) {
    stopGesture();
    const before=snapshot();
    action();
    commit(before);
  }

  onMount(()=>{
    setSize(width,height);fillBackground();initialized=true;update();
    return ()=>{
      initialized=false;
      ++revision;
    };
  });

  function artPoint(e:PointerEvent, forSelection=false):Point {
    const r=overlay.getBoundingClientRect();
    return {
      x:limit(Math.floor((e.clientX-r.left)*width/r.width),0,width-(forSelection?0:1)),
      y:limit(Math.floor((e.clientY-r.top)*height/r.height),0,height-(forSelection?0:1)),
    };
  }
  function configure(ctx:CanvasRenderingContext2D,what:Tool){
    ctx.strokeStyle=ctx.fillStyle=activeColor(what);
    ctx.lineWidth=activeWidth(what);ctx.lineCap='round';ctx.lineJoin='round';
  }
  function stroke(what:Tool,a:Point,b:Point){
    const ctx=context();
    configure(ctx,what);
    ctx.beginPath();
    if(a.x===b.x&&a.y===b.y){
      ctx.arc(a.x+.5,a.y+.5,activeWidth(what)/2,0,2*Math.PI);ctx.fill();
    }else{
      ctx.moveTo(a.x+.5,a.y+.5);ctx.lineTo(b.x+.5,b.y+.5);ctx.stroke();
    }
    const r=bounds(a,b), margin=activeWidth(what)/2+1;
    forgetWithin({x:r.x-margin,y:r.y-margin,width:r.width+margin*2,height:r.height+margin*2});
  }
  function selectionBox(ctx:CanvasRenderingContext2D,r:Rect){
    ctx.save();
    ctx.strokeStyle='#fff';ctx.lineWidth=1.8;ctx.strokeRect(r.x+.5,r.y+.5,r.width,r.height);
    ctx.strokeStyle='#2859dd';ctx.setLineDash([5,4]);ctx.lineWidth=1.4;
    ctx.strokeRect(r.x+.5,r.y+.5,r.width,r.height);
    ctx.restore();
  }
  function drawOverlay(){
    if(!overlay)return;
    const ctx=top();ctx.clearRect(0,0,width,height);
    const g=gesture;
    if(g?.move){
      const {source,destination,image}=g.move;
      if(!samePosition(source,destination)){
        ctx.fillStyle=background;ctx.fillRect(source.x,source.y,source.width,source.height);
        ctx.drawImage(image,destination.x,destination.y);
      }
      selectionBox(ctx,destination);
    }else if(g?.tool==='select') selectionBox(ctx,bounds(g.start,g.previous));
    else if(g&&shapes.includes(g.tool)){
      configure(ctx,g.tool);shape(ctx,g.tool,g.start,g.previous,filled,activeWidth(g.tool));
    }else if(selection)selectionBox(ctx,selection);
  }

  function imageAt(r:Rect){
    const c=makeCanvas(r.width,r.height);
    c.getContext('2d')!.drawImage(canvas,r.x,r.y,r.width,r.height,0,0,r.width,r.height);
    return c;
  }
  async function writeText(at:Point){
    if(!requestText)return;
    const token=revision;
    const text=(await requestText()).trim().slice(0,2000);
    if(!text||token!==revision||!initialized)return;
    operation(()=>{
      const ctx=context();const font=limit(Math.round(sizeSafe()*3+9),12,250);
      ctx.font=font+'px system-ui, sans-serif';ctx.textBaseline='top';ctx.fillStyle=foreground;
      const lines=text.split('\n');
      const rect={...at,width:Math.ceil(Math.max(...lines.map(line=>ctx.measureText(line).width))),height:Math.ceil(lines.length*font*1.25)};
      forgetWithin(rect);
      lines.forEach((line,index)=>ctx.fillText(line,at.x,at.y+index*font*1.25));
      if(contains(artBounds(),rect))notes.push({text,rect});
    });
  }
  function colorAt(css:string){
    const ctx=makeCanvas(1,1).getContext('2d')!;
    ctx.fillStyle=css;ctx.fillRect(0,0,1,1);
    return Array.from(ctx.getImageData(0,0,1,1).data);
  }
  function pointerDown(e:PointerEvent){
    if(e.button!==0||gesture)return;
    e.preventDefault();overlay.focus({preventScroll:true});
    const at=artPoint(e,tool==='select');
    if(tool==='picker'){
      const rgb=context().getImageData(at.x,at.y,1,1).data.slice(0,3);
      onpick?.('#'+Array.from(rgb,n=>n.toString(16).padStart(2,'0')).join(''));return;
    }
    if(tool==='fill'){
      const before=snapshot(),image=context().getImageData(0,0,width,height);
      if(floodFill(image,at,colorAt(foreground))){
        context().putImageData(image,0,0);
        // Only keep text whose pixels were untouched by this fill.
        notes=notes.filter(({rect:r})=>{
          for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++){
            const i=(y*width+x)*4;
            for(let offset=0;offset<4;offset++)if(image.data[i+offset]!==before.pixels.data[i+offset])return false;
          }
          return true;
        });
        commit(before);
      }
      return;
    }
    if(tool==='text'){void writeText(at).catch(()=>{});return;}
    const move=tool==='select' && selection && has(selection,at) && !e.shiftKey ? {...selection}:undefined;
    if(tool==='select'&&!move){selection=null;update();}
    const g:Gesture={id:e.pointerId,start:at,previous:at,tool,
      ...(move?{move:{source:move,destination:move,image:imageAt(move)}}:{}),
      ...(pen.includes(tool)?{before:snapshot()}:{}),
    };
    gesture=g;overlay.setPointerCapture(e.pointerId);
    if(pen.includes(g.tool))stroke(g.tool,at,at);
    drawOverlay();
  }
  function sample(g:Gesture,e:PointerEvent){
    const p=artPoint(e,g.tool==='select');
    if(g.move){
      const {source}=g.move;
      g.move.destination={
        ...source,
        x:limit(source.x+p.x-g.start.x,0,width-source.width),
        y:limit(source.y+p.y-g.start.y,0,height-source.height),
      };
    }else{
      if(pen.includes(g.tool)&&!samePosition(p,g.previous))stroke(g.tool,g.previous,p);
      g.previous=p;
    }
  }
  function pointerMove(e:PointerEvent){
    const g=gesture;if(!g||g.id!==e.pointerId)return;
    const events=e.getCoalescedEvents?.()??[];
    if(events.length)for(const evt of events)sample(g,evt);
    else sample(g,e);
    drawOverlay();
  }
  function release(e:PointerEvent){
    if(overlay.hasPointerCapture(e.pointerId))overlay.releasePointerCapture(e.pointerId);
  }
  function pointerUp(e:PointerEvent){
    const g=gesture;if(!g||g.id!==e.pointerId)return;
    // Commit the selection where it was previewed. Release coordinates can
    // disagree with the last move; they must not reposition an already drawn patch.
    if(!g.move)sample(g,e);
    gesture=null;release(e);
    if(g.move){
      const {source,destination,image}=g.move;
      if(!samePosition(source,destination)){
        operation(()=>{
          const moving=notes.filter(n=>contains(source,n.rect));
          forgetWithin(source);forgetWithin(destination);
          fillBackground(context(),source);
          context().drawImage(image,destination.x,destination.y);
          notes.push(...moving.map(n=>({text:n.text,rect:translate(n.rect,{x:destination.x-source.x,y:destination.y-source.y})})));
          selection=destination;
        });
      }else drawOverlay();
      return;
    }
    if(g.tool==='select'){
      const r=bounds(g.start,g.previous);
      selection=r.width&&r.height?r:null;update();return;
    }
    if(g.before){commit(g.before);return;}
    if(shapes.includes(g.tool)){
      if(g.start.x===g.previous.x&&g.start.y===g.previous.y){drawOverlay();return;}
      operation(()=>{
        const ctx=context();configure(ctx,g.tool);shape(ctx,g.tool,g.start,g.previous,filled,sizeSafe());
        const r=bounds(g.start,g.previous), m=Math.max(4,sizeSafe()*3);
        forgetWithin({x:r.x-m,y:r.y-m,width:r.width+m*2,height:r.height+m*2});
      });
    }
  }
  function pointerCancel(e:PointerEvent){
    const g=gesture;
    if(g?.id===e.pointerId){stopGesture();drawOverlay();}
  }

  function readState():PaintState{
    return {width,height,canUndo:!!previous.length,canRedo:!!future.length,selection:selection?{...selection}:null};
  }
  export { readState as state };
  export function undo(){
    stopGesture();const before=previous.pop();if(!before)return;
    addFrame(future,snapshot());restore(before);
  }
  export function redo(){
    stopGesture();const after=future.pop();if(!after)return;
    addFrame(previous,snapshot());restore(after);
  }
  export function selectionPNG():string {return selection?imageAt(selection).toDataURL('image/png'):'';}
  export function selectionText():string{
    if(!selection)return '';
    const r=selection;
    return notes.filter(n=>contains(r,n.rect)).sort((a,b)=>a.rect.y-b.rect.y||a.rect.x-b.rect.x).map(n=>n.text).join('\n');
  }
  export function selectAll(){stopGesture();selection=artBounds();update();}
  export function clearSelection(){stopGesture();selection=null;update();}
  export function crop(){
    if(!selection)return;
    const r=selection,c=imageAt(r);
    operation(()=>{
      setSize(r.width,r.height);context().drawImage(c,0,0);
      notes=notes.filter(n=>contains(r,n.rect)).map(n=>({...n,rect:translate(n.rect,{x:-r.x,y:-r.y})}));
      selection=null;
    });
  }
  export function deleteSelection(){
    if(!selection)return;
    const r=selection;operation(()=>{fillBackground(context(),r);forgetWithin(r);});
  }
  export async function copy(remove=false){
    if(!selection)return;
    const entry={image:imageAt(selection),inSystem:false};
    internal=entry;
    if(remove)deleteSelection();
    if(!navigator.clipboard?.write||typeof ClipboardItem==='undefined')return;
    try {
      await navigator.clipboard.write([new ClipboardItem({'image/png':encodeCanvas(entry.image)})]);
      entry.inSystem=true;
    } catch { /* Paste can still use the canvas copy. */ }
  }
  export function cut(){return copy(true);}
  function stamp(image:CanvasImageSource,w:number,h:number,atOrigin=false){
    operation(()=>{
      const scale=Math.min(1,width/w,height/h),dw=Math.max(1,Math.round(w*scale)),dh=Math.max(1,Math.round(h*scale));
      const r={
        x:atOrigin?0:limit(selection?.x??12,0,width-dw),
        y:atOrigin?0:limit(selection?.y??12,0,height-dh),
        width:dw,height:dh,
      };
      context().drawImage(image,r.x,r.y,dw,dh);forgetWithin(r);selection=r;
    });
  }
  export function pasteLocal(onlyUnsynced=false){
    if(!internal||(onlyUnsynced&&internal.inSystem))return false;
    const {image}=internal;
    stamp(image,image.width,image.height,true);
    return true;
  }
  export async function pasteImage(file:Blob){
    await decodeImage(file,bitmap=>stamp(bitmap,bitmap.width,bitmap.height,true));
  }
  export async function paste(){
    if(pasteLocal(true))return true;
    if(navigator.clipboard?.read){
      try {
        for(const item of await navigator.clipboard.read()){
          const type=item.types.find(t=>['image/png','image/jpeg','image/webp'].includes(t));
          if(type){await pasteImage(await item.getType(type));return true;}
        }
        return false;
      } catch { /* Use the in-app clipboard if permission was denied. */ }
    }
    return pasteLocal();
  }
  export function resize(w:number,h:number,scale=true){
    [w,h]=clampDimensions(w,h);if(w===width&&h===height)return;
    const pw=width,ph=height,c=imageAt(artBounds());
    operation(()=>{
      setSize(w,h);fillBackground();
      const ctx=context();ctx.imageSmoothingEnabled=false;
      ctx.drawImage(c,0,0,scale?w:pw,scale?h:ph);
      notes=notes.map(n=>scale?{...n,rect:{
        x:Math.round(n.rect.x*w/pw),y:Math.round(n.rect.y*h/ph),
        width:Math.ceil(n.rect.width*w/pw),height:Math.ceil(n.rect.height*h/ph),
      }}:n).filter(n=>contains(artBounds(),n.rect));selection=null;
    });
  }
  export function rotate(degrees:90|-90|180){
    const pw=width,ph=height,c=imageAt(artBounds());
    operation(()=>{
      setSize(degrees===180?pw:ph,degrees===180?ph:pw);
      const ctx=context();
      ctx.translate(width/2,height/2);ctx.rotate(degrees*Math.PI/180);ctx.drawImage(c,-pw/2,-ph/2);
      ctx.resetTransform();selection=null;notes=[];
    });
  }
  export function flip(axis:'horizontal'|'vertical'){
    const c=imageAt(artBounds());
    operation(()=>{
      const ctx=context(),horizontal=axis==='horizontal';
      ctx.clearRect(0,0,width,height);
      ctx.translate(horizontal?width:0,horizontal?0:height);
      ctx.scale(horizontal?-1:1,horizontal?1:-1);ctx.drawImage(c,0,0);
      ctx.resetTransform();selection=null;notes=[];
    });
  }
  async function decodeImage(file:Blob,use:(bitmap:ImageBitmap)=>void){
    if(file.type && !/^image\/(png|jpeg|webp|bmp|gif|x-ms-bmp)$/.test(file.type.toLowerCase()))throw new Error('请选择 PNG、JPEG、WebP、BMP 或 GIF 图像');
    if(file.size>48*1024*1024)throw new Error('图像文件不能超过 48 MB');
    const bitmap=await createImageBitmap(file);
    try {use(bitmap);} finally {bitmap.close();}
  }
  export async function importFile(file:Blob,asLayer=false){
    await decodeImage(file,bitmap=>{
      if(asLayer)stamp(bitmap,bitmap.width,bitmap.height);
      else operation(()=>{
        const ratio=Math.min(1,4096/Math.max(bitmap.width,bitmap.height));
        const [w,h]=clampDimensions(bitmap.width*ratio,bitmap.height*ratio);
        setSize(w,h);context().drawImage(bitmap,0,0,w,h);selection=null;notes=[];
      });
    });
  }
  export async function insertDiagram(file:Blob) {
    const diagram=await createImageBitmap(file);
    try {
      const previousWidth=width;
      const previousHeight=height;
      const extra=Math.min(300,4096-previousWidth);
      if(extra<128)throw new Error('画布已接近 4096 px 上限，请缩小画布后再插入。');
      const ratio=Math.min(1,(extra-24)/diagram.width,Math.max(1,previousHeight-24)/diagram.height);
      const w=Math.max(1,Math.round(diagram.width*ratio));
      const h=Math.max(1,Math.round(diagram.height*ratio));
      const x=previousWidth+Math.floor((extra-w)/2),y=Math.floor((previousHeight-h)/2);
      operation(()=>{
        const previous=context().getImageData(0,0,previousWidth,previousHeight);
        setSize(previousWidth+extra,previousHeight);
        fillBackground();
        const ctx=context();
        ctx.putImageData(previous,0,0);
        ctx.drawImage(diagram,x,y,w,h);
        selection={x,y,width:w,height:h};
      });
    } finally {diagram.close();}
  }
  export function exportImage(type='image/png',quality=.92):Promise<Blob>{
    return encodeCanvas(canvas,type,quality);
  }
  export function newImage(w=960,h=600){
    operation(()=>{setSize(...clampDimensions(w,h));fillBackground();selection=null;notes=[];});
  }
  export function loadExample(){
    operation(()=>{
      setSize(960,600);fillBackground();selection=null;notes=[];
      const ctx=context();
      ctx.fillStyle='#172646';ctx.textBaseline='top';ctx.font='500 30px system-ui,sans-serif';
      const lines=['例题　如图，在 Rt△ABC 中，∠C = 90°，','AC = 6，BC = 8。求 AB 的长。'];
      const textWidth=Math.ceil(Math.max(...lines.map(line=>ctx.measureText(line).width)));
      lines.forEach((line,i)=>ctx.fillText(line,115,90+i*45));
      ctx.strokeStyle='#172646';ctx.lineWidth=3;
      ctx.beginPath();ctx.moveTo(205,235);ctx.lineTo(205,466);ctx.lineTo(513,466);ctx.closePath();ctx.stroke();
      ctx.beginPath();ctx.moveTo(205,446);ctx.lineTo(225,446);ctx.lineTo(225,466);ctx.stroke();
      ctx.font='25px system-ui,sans-serif';
      for(const [letter,x,y] of [['A',183,204],['B',519,459],['C',180,469],['6',175,341],['8',351,477]] as const){
        ctx.fillText(letter,x,y);
      }
      notes=[{rect:{x:115,y:90,width:textWidth,height:85},text:lines.join('\n')}];
    });
  }
</script>

<div class="artboard" style:width={width*zoom+'px'} style:height={height*zoom+'px'}>
  <canvas class="illustration" bind:this={canvas} aria-label="画布内容" style:image-rendering={zoom>1?'pixelated':'auto'}></canvas>
  <canvas class="input" bind:this={overlay} aria-label="画布工具" tabindex="0"
    style:cursor={tool==='text'?'text':tool==='select'&&selection?'move':'crosshair'}
    onpointerdown={pointerDown} onpointermove={pointerMove} onpointerup={pointerUp}
    onpointercancel={pointerCancel} onlostpointercapture={pointerCancel} oncontextmenu={(e)=>e.preventDefault()}
  ></canvas>
</div>

<style>
  .artboard { position:relative;flex:none;overflow:hidden;background:repeating-conic-gradient(#edf0f4 0 25%,white 0 50%) 0 / 16px 16px; }
  canvas { position:absolute;inset:0;width:100%;height:100%;display:block; }
  .illustration { pointer-events:none; }
  .input { touch-action:none; }
  .input:focus-visible { outline-offset:-1px; }
</style>
