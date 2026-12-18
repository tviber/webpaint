<script lang="ts">
  import { flushSync, onMount, untrack } from 'svelte';
  import { bounds, clampDimensions, contains, has, limit, overlaps, remapRect, resizeFromAnchor, shape, translate, type ResizeAnchor } from './geometry';
  import { encodeCanvas, floodFill, makeCanvas } from './raster';
  import { readLocalDocument, saveLocalDocument } from './documentStorage';
  import { CanvasEdits } from './canvasEdits';
  import { drawAgentEntry, intersectDrawingRect, prepareDrawing, validDrawingRect, type PreparedDrawing } from './agentRendering';
  import CanvasTextEditor from './CanvasTextEditor.svelte';
  import { clipboardImageType, encodeRegionMetadata, readRegionMetadata, regionClipboardType, type RegionMetadata } from './regionClipboard';
  import { SparseRaster, canFlattenRaster } from './sparseRaster';
  import type { DrawCommand, DrawingDetail, DrawingFrame, PaintState, Point, Rect, RegionNote, Tool } from './types';

  let { tool='brush', foreground='#181a23', background='#ffffff', size=3, filled=false, zoom=1,
    onchange, onpick, onerror, onpaste }: {
    tool?: Tool; foreground?: string; background?: string; size?:number; filled?:boolean; zoom?:number;
    onchange?: (state:PaintState)=>void; onpick?: (color:string)=>void;
    onerror?: (message:string)=>void; onpaste?:()=>void;
  } = $props();

  type Frame = { raster:SparseRaster; area:Rect; paper:string|null; notes:RegionNote[] };
  type SelectionTransform = { source:Rect; destination:Rect } & (
    {kind:'move';pixels:SparseRaster} | {kind:'scale';anchor:ResizeAnchor;image:HTMLCanvasElement});
  const handles = [
    {x:-1,y:-1,label:'左上',cursor:'nwse'}, {x:0,y:-1,label:'上',cursor:'ns'}, {x:1,y:-1,label:'右上',cursor:'nesw'},
    {x:-1,y:0,label:'左',cursor:'ew'}, {x:1,y:0,label:'右',cursor:'ew'},
    {x:-1,y:1,label:'左下',cursor:'nesw'}, {x:0,y:1,label:'下',cursor:'ns'}, {x:1,y:1,label:'右下',cursor:'nwse'},
  ] as const;
  const sameRect=(a:Rect,b:Rect)=>samePosition(a,b)&&a.width===b.width&&a.height===b.height;
  type Gesture = { id:number; start:Point; previous:Point; tool:Tool; before?:Frame; transform?:SelectionTransform;
    shapeStyle?:{color:string;width:number;filled:boolean} };
  const samePosition=(a:Point,b:Point)=>a.x===b.x&&a.y===b.y;
  let canvas:HTMLCanvasElement;
  let artboard:HTMLDivElement;
  let surface:HTMLElement|null=null;
  let raster=new SparseRaster();
  let paper:string|null=null;
  let originX=$state(0),originY=$state(0);
  let buffer=$state({x:0,y:0,width:960,height:600});
  let pan:{id:number;x:number;y:number}|null=null;
  let draft=$state<{id:number;rect:Rect;text:string;font:number;color:string}|null>(null);
  let textId=0;
  let viewFrame=0;
  let ready=$state(false);
  let saveWarned=false;
  const viewKey='webpaint:viewport:1',draftKey='webpaint:text-draft:1';
  const growStep=512;
  let overlay:HTMLCanvasElement;
  let width=$state(960), height=$state(600);
  let selection=$state<Rect|null>(null);
  let transformPreview=$state<Rect|null>(null);
  let overSelection=$state(false);
  let handleRect=$derived(transformPreview??selection);
  let notes:RegionNote[]=[];
  let previous:Frame[]=[], future:Frame[]=[];
  let internal:{image:HTMLCanvasElement; notes:RegionNote[]; inSystem:boolean}|null=null;
  let gesture:Gesture|null=null;
  const edits=new CanvasEdits(()=>!!gesture||!!pan);
  let drawingRevision=0;
  let drawingPreview:PreparedDrawing|null=null;
  const canUseDrawing=()=>ready&&!draft&&edits.canApplyNow;
  function markDrawingChanged(publish=false){
    drawingRevision++;
    const redraw=!!drawingPreview;
    drawingPreview=null;
    if(publish){if(redraw)drawOverlay();onchange?.(readState());}
  }
  const shapes:Tool[]=['line','rect','ellipse','triangle','arrow'];
  const pen:Tool[]=['brush','pencil','eraser'];
  const historyBytes=96*1024*1024;
  const historyLimit=40;

  const top=()=>overlay.getContext('2d')!;
  const sizeSafe=()=>Number.isFinite(size)?limit(size,1,160):3;
  const activeWidth=(what:Tool)=>what==='pencil'?1:sizeSafe();
  const activeColor=(what:Tool)=>what==='eraser'?background:foreground;
  const artBounds=():Rect=>({x:originX,y:originY,width,height});

  function setArea(r:Rect){originX=r.x;originY=r.y;width=r.width;height=r.height;}
  function setSize(w:number,h:number){setArea({x:0,y:0,width:w,height:h});}
  function intersect(a:Rect,b:Rect):Rect {
    const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y);
    return {x,y,width:Math.max(0,Math.min(a.x+a.width,b.x+b.width)-x),height:Math.max(0,Math.min(a.y+a.height,b.y+b.height)-y)};
  }
  function covering(a:Rect,b:Rect):Rect {
    const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
    return {x,y,width:Math.max(a.x+a.width,b.x+b.width)-x,height:Math.max(a.y+a.height,b.y+b.height)-y};
  }
  function render(ctx:CanvasRenderingContext2D,r:Rect){
    if(paper){ctx.fillStyle=paper;ctx.fillRect(r.x,r.y,r.width,r.height);}
    raster.render(ctx,r);
  }
  function paintMain(){
    if(!canvas||!overlay)return;
    const r=buffer;
    const ratio=Math.min(1,4096/r.width,4096/r.height,Math.sqrt(12_000_000/(r.width*r.height)));
    const w=Math.max(1,Math.floor(r.width*ratio)),h=Math.max(1,Math.floor(r.height*ratio));
    for(const layer of [canvas,overlay]){
      if(layer.width!==w)layer.width=w;
      if(layer.height!==h)layer.height=h;
      const ctx=layer.getContext('2d')!;
      const sx=w/r.width,sy=h/r.height;
      ctx.setTransform(sx,0,0,sy,-r.x*sx,-r.y*sy);
      ctx.clearRect(r.x,r.y,r.width,r.height);
      ctx.imageSmoothingEnabled=false;
    }
    render(canvas.getContext('2d')!,r);
  }
  function refreshView(){
    if(surface&&artboard){
      const a=artboard.getBoundingClientRect(),v=surface.getBoundingClientRect();
      const pad=64;
      const x=limit(Math.floor((v.left-a.left-pad)/zoom),0,width-1);
      const y=limit(Math.floor((v.top-a.top-pad)/zoom),0,height-1);
      const right=limit(Math.ceil((v.left+surface.clientWidth-a.left+pad)/zoom),x+1,width);
      const bottom=limit(Math.ceil((v.top+surface.clientHeight-a.top+pad)/zoom),y+1,height);
      const next={x:x+originX,y:y+originY,width:right-x,height:bottom-y};
      if(!samePosition(next,buffer)||next.width!==buffer.width||next.height!==buffer.height)buffer=next;
    }
    paintMain();drawOverlay();
  }
  function requestView(){
    if(!viewFrame)viewFrame=requestAnimationFrame(()=>{viewFrame=0;refreshView();});
  }
  function snapshot():Frame{
    return {raster:raster.clone(),area:artBounds(),paper,notes:[...notes]};
  }
  function addFrame(stack:Frame[],f:Frame){
    stack.push(f);
    let bytes=stack.reduce((total,x)=>total+x.raster.estimatedBytes,0);
    while(stack.length>1&&(stack.length>historyLimit||bytes>historyBytes)){
      bytes-=stack.shift()!.raster.estimatedBytes;
    }
  }
  function restore(frame:Frame){
    markDrawingChanged();
    setArea(frame.area);raster=frame.raster.clone();paper=frame.paper;
    notes=[...frame.notes];selection=null;update();
  }
  function canClear(r:Rect){return background===paper||contains(r,artBounds())||canFlattenRaster(r);}
  function fillBackground(r:Rect){
    if(contains(r,artBounds())){paper=background;raster.clear();return;}
    raster.clearRect(r);
    if(background!==paper)raster.draw(r,ctx=>{ctx.fillStyle=background;ctx.fillRect(r.x,r.y,r.width,r.height);});
  }
  function forgetWithin(rect:Rect){notes=notes.filter(n=>!overlaps(n.rect,rect));}
  function rememberDocument(){
    if(!ready)return;
    let saving:Promise<void>;
    try {
      saving=saveLocalDocument({
        version:1,area:artBounds(),paper,selection:selection?{...selection}:null,
        notes:notes.map(n=>({rect:{...n.rect},text:n.text})),tiles:raster.clone().serialize(),
      });
    } catch (error) {saving=Promise.reject(error);}
    void saving.catch(()=>{
      if(!saveWarned){saveWarned=true;onerror?.('无法保存到此浏览器，请下载备份。');}
    });
  }
  function scrolled(){
    requestView();
    if(!ready||!surface)return;
    try {localStorage.setItem(viewKey,JSON.stringify([surface.scrollLeft,surface.scrollTop]));} catch {}
  }
  function update(save=true){
    refreshView();requestView();onchange?.(readState());
    if(save)rememberDocument();
  }
  function commit(frame:Frame){markDrawingChanged();addFrame(previous,frame);future=[];update();}
  function stopGesture(){
    if(!gesture)return;
    const g=gesture;
    gesture=null;transformPreview=null;
    if(overlay.hasPointerCapture(g.id))overlay.releasePointerCapture(g.id);
    if(g.before)restore(g.before);
    edits.gestureEnded();
  }
  function operation(action:()=>void){
    stopGesture();
    const before=snapshot();
    action();
    commit(before);
  }
  function growTo(r:Rect){
    const area=artBounds(),next=covering(area,r);
    if(contains(area,r))return;
    setArea(next);markDrawingChanged();
    requestView();onchange?.(readState());
  }

  onMount(()=>{
    paper=background;
    surface=artboard.closest('.surface');
    let live=true;
    const observer=new ResizeObserver(requestView);
    observer.observe(artboard);
    if(surface){
      observer.observe(surface);
      surface.addEventListener('scroll',scrolled,{passive:true});
      surface.addEventListener('pointerdown',gutterSelect);
    }
    update(false);
    void (async()=>{
      let view:unknown, savedDraft:unknown;
      try {
        view=JSON.parse(localStorage.getItem(viewKey)??'null');
        savedDraft=JSON.parse(localStorage.getItem(draftKey)??'null');
      } catch {}
      try {
        const document=await readLocalDocument();
        if(document){
          const savedRaster=await SparseRaster.deserialize(document.tiles);
          if(!live)return;
          setArea(document.area);raster=savedRaster;paper=document.paper;notes=document.notes;
          selection=tool==='select'&&document.selection&&contains(document.area,document.selection)?document.selection:null;
        }
        if(tool==='text'&&savedDraft&&typeof savedDraft==='object'){
          const d=savedDraft as NonNullable<typeof draft>;
          const r=d.rect;
          if(r&&[r.x,r.y,r.width,r.height].every(Number.isSafeInteger)&&r.width>=24&&r.height>0&&
            typeof d.text==='string'&&d.text.length<=2000&&Number.isFinite(d.font)&&d.font>=12&&d.font<=250&&
            typeof d.color==='string'&&/^#[a-f0-9]{6}$/i.test(d.color)){
            setArea(covering(artBounds(),r));draft={...d,id:++textId};
          }
        }
      }catch {if(live)onerror?.('无法恢复上次的画布。');}
      finally {
        if(live){
          ready=true;flushSync(()=>update(false));
          if(surface&&Array.isArray(view)&&view.length===2&&view.every(Number.isFinite)){
            surface.scrollTo(view[0],view[1]);refreshView();
          }
        }
      }
    })();
    return ()=>{
      live=false;observer.disconnect();edits.reset();
      surface?.removeEventListener('scroll',scrolled);
      surface?.removeEventListener('pointerdown',gutterSelect);
      cancelAnimationFrame(viewFrame);
    };
  });
  $effect(()=>{
    const current=tool;
    untrack(()=>{
      if(current!=='select'){
        if(gesture?.tool==='select'){stopGesture();drawOverlay();}
        deselect();
      }
      if(current!=='text'&&draft)commitText();
    });
  });
  $effect(()=>{zoom;requestView();});
  $effect(()=>{
    const encoded=draft?JSON.stringify(draft):null;
    if(!ready)return;
    try {if(encoded)localStorage.setItem(draftKey,encoded);else localStorage.removeItem(draftKey);} catch {}
  });

  function artPoint(e:PointerEvent,forSelection=false):Point{
    const r=artboard.getBoundingClientRect();
    return {
      x:originX+limit(Math.floor((e.clientX-r.left)/zoom),0,width-(forSelection?0:1)),
      y:originY+limit(Math.floor((e.clientY-r.top)/zoom),0,height-(forSelection?0:1)),
    };
  }
  function panTo(e:PointerEvent){
    if(!pan||!surface)return;
    const dx=pan.x-e.clientX,dy=pan.y-e.clientY;
    pan.x=e.clientX;pan.y=e.clientY;
    if(!dx&&!dy)return;
    const a=artBounds(),before=artboard.getBoundingClientRect();
    const left=surface.scrollLeft,top=surface.scrollTop;
    const right=surface.scrollWidth-surface.clientWidth,bottom=surface.scrollHeight-surface.clientHeight;
    const extra=(n:number)=>n>0?Math.ceil(n/(zoom*growStep))*growStep:0;
    const l=extra(-left-dx),t=extra(-top-dy),r=extra(left+dx-right),b=extra(top+dy-bottom);
    if(l||t||r||b){
      flushSync(()=>growTo({x:a.x-l,y:a.y-t,width:a.width+l+r,height:a.height+t+b}));
      const after=artboard.getBoundingClientRect();
      surface.scrollLeft+=after.left-before.left+l*zoom+dx;
      surface.scrollTop+=after.top-before.top+t*zoom+dy;
    }else{
      surface.scrollLeft=left+dx;
      surface.scrollTop=top+dy;
    }
    refreshView();
  }
  function configure(ctx:CanvasRenderingContext2D,what:Tool){
    ctx.strokeStyle=ctx.fillStyle=activeColor(what);
    ctx.lineWidth=activeWidth(what);ctx.lineCap='round';ctx.lineJoin='round';
  }
  function stroke(what:Tool,a:Point,b:Point){
    const r=bounds(a,b),m=Math.ceil(activeWidth(what)/2+1);
    const clip=intersect({x:r.x-m,y:r.y-m,width:r.width+2*m,height:r.height+2*m},artBounds());
    raster.draw(clip,ctx=>{
      configure(ctx,what);
      ctx.beginPath();
      if(samePosition(a,b)){ctx.arc(a.x+.5,a.y+.5,activeWidth(what)/2,0,2*Math.PI);ctx.fill();}
      else{ctx.moveTo(a.x+.5,a.y+.5);ctx.lineTo(b.x+.5,b.y+.5);ctx.stroke();}
    });
    forgetWithin(clip);
  }
  function selectionBox(ctx:CanvasRenderingContext2D,r:Rect){
    ctx.save();
    ctx.strokeStyle='#fff';ctx.lineWidth=1.8;ctx.strokeRect(r.x+.5,r.y+.5,r.width,r.height);
    ctx.strokeStyle='#2859dd';ctx.setLineDash([5,4]);ctx.lineWidth=1.4;
    ctx.strokeRect(r.x+.5,r.y+.5,r.width,r.height);
    ctx.restore();
  }
  function drawShape(ctx:CanvasRenderingContext2D,g:Gesture){
    const style=g.shapeStyle!;
    ctx.strokeStyle=ctx.fillStyle=style.color;
    ctx.lineWidth=style.width;ctx.lineCap='round';ctx.lineJoin='round';
    shape(ctx,g.tool,g.start,g.previous,style.filled,style.width);
  }
  function drawOverlay(){
    if(!overlay)return;
    const ctx=top();ctx.clearRect(buffer.x,buffer.y,buffer.width,buffer.height);
    if(drawingPreview&&!gesture&&!pan&&!draft){
      const plan=drawingPreview;
      ctx.save();
      ctx.beginPath();ctx.rect(plan.scope.x,plan.scope.y,plan.scope.width,plan.scope.height);ctx.clip();
      for(const entry of plan.entries)if(overlaps(entry.touched,buffer))drawAgentEntry(ctx,plan.scope,entry);
      ctx.restore();ctx.beginPath();
    }
    const g=gesture;
    if(g?.transform){
      const {source,destination}=g.transform;
      if(!sameRect(source,destination)){
        ctx.fillStyle=background;ctx.fillRect(source.x,source.y,source.width,source.height);
        const visible=intersect(destination,buffer);
        if(visible.width&&visible.height){
          if(paper){ctx.fillStyle=paper;ctx.fillRect(visible.x,visible.y,visible.width,visible.height);}
          if(g.transform.kind==='scale') drawScaled(ctx,g.transform.image,destination);
          else {
            const shift={x:destination.x-source.x,y:destination.y-source.y};
            ctx.save();ctx.translate(shift.x,shift.y);
            g.transform.pixels.render(ctx,translate(visible,{x:-shift.x,y:-shift.y}));
            ctx.restore();
          }
        }
      }
      selectionBox(ctx,destination);
    }else if(g?.tool==='select'||(g?.tool==='text'&&textBounds(g))){
      selectionBox(ctx,bounds(g.start,g.previous));
    }else if(g?.shapeStyle)drawShape(ctx,g);
    else if(selection)selectionBox(ctx,selection);
  }

  function imageAt(r:Rect){
    if(!canFlattenRaster(r))throw new RangeError('范围太大，请先缩小选区或裁剪画布。');
    const c=makeCanvas(r.width,r.height);
    const ctx=c.getContext('2d')!;
    ctx.translate(-r.x,-r.y);render(ctx,r);ctx.resetTransform();
    return c;
  }
  function textBounds(g:Gesture):Rect|null{
    const rect=bounds(g.start,g.previous);
    return rect.width>=24&&rect.height*zoom>=5?rect:null;
  }
  function beginText(g:Gesture){
    const font=limit(Math.round(sizeSafe()*3+9),12,250);
    const chosen=textBounds(g);
    const minHeight=Math.ceil(font*1.25);
    const rect=chosen?{...chosen,height:Math.max(minHeight,chosen.height)}
      :{...g.start,width:Math.ceil(Math.max(144,font*7)),height:minHeight};
    growTo(rect);
    draft={id:++textId,rect,text:'',font,color:foreground};
  }
  function moveText(x:number,y:number){
    if(!draft)return;
    const r=draft.rect;
    const nextX=originX+limit(Math.round(x),0,width-r.width);
    const nextY=originY+limit(Math.round(y),0,height-r.height);
    if(nextX!==r.x||nextY!==r.y)draft.rect={...r,x:nextX,y:nextY};
  }
  function sizeText(w:number,h:number){
    if(!draft)return;
    const rect={...draft.rect,width:w,height:h};
    growTo(rect);
    draft.rect=rect;
  }
  function commitText(){
    const value=draft;
    if(!value)return;
    draft=null;
    const text=value.text.replace(/\r\n?/g,'\n').replace(/\t/g,'    ').slice(0,2000);
    if(!text.trim())return;
    const {font,color}=value;
    const measure=makeCanvas(1,1).getContext('2d')!;
    const fontSpec=font+'px system-ui, sans-serif';
    measure.font=fontSpec;
    const widthLimit=value.rect.width, step=font*1.25;
    const lines:string[]=[];
    for(const paragraph of text.split('\n')){
      let line='';
      for(const segment of paragraph.match(/\s+|[^\s]+/gu)??[]){
        if(line&&segment.trim()&&measure.measureText(line+segment).width>widthLimit){
          lines.push(line.trimEnd());line='';
        }
        for(const letter of segment){
          if(line&&measure.measureText(line+letter).width>widthLimit){
            lines.push(line.trimEnd());line='';
          }
          line+=letter;
        }
      }
      lines.push(line);
    }
    const ink={...value.rect,width:Math.max(1,Math.ceil(Math.max(...lines.map(l=>measure.measureText(l).width)))),height:Math.ceil(lines.length*step)};
    growTo(ink);
    operation(()=>{
      forgetWithin(ink);
      raster.draw(ink,ctx=>{
        ctx.font=fontSpec;ctx.textBaseline='top';ctx.fillStyle=color;
        lines.forEach((line,i)=>ctx.fillText(line,ink.x,ink.y+i*step));
      });
      notes.push({text,rect:ink});
    });
  }
  function colorAt(css:string){
    const ctx=makeCanvas(1,1).getContext('2d')!;
    ctx.fillStyle=css;ctx.fillRect(0,0,1,1);
    return Array.from(ctx.getImageData(0,0,1,1).data);
  }
  function drawScaled(ctx:CanvasRenderingContext2D,image:HTMLCanvasElement,r:Rect){
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(image,r.x,r.y,r.width,r.height);
  }
  function finishTransform(transform:SelectionTransform){
    const {source,destination}=transform;
    if(sameRect(source,destination)){drawOverlay();return;}
    operation(()=>{
      const moving=notes.filter(n=>contains(source,n.rect));
      forgetWithin(source);forgetWithin(destination);
      fillBackground(source);
      if(paper)raster.clearRect(destination);
      if(transform.kind==='scale')raster.draw(destination,ctx=>drawScaled(ctx,transform.image,destination));
      else raster.blit(transform.pixels,source,destination);
      notes.push(...moving.map(n=>({text:n.text,rect:remapRect(n.rect,source,destination)})));
      selection=destination;
    });
  }
  function scaleTransform(source:Rect,anchor:ResizeAnchor):SelectionTransform{
    return {kind:'scale',source,destination:source,anchor,image:raster.image(source)};
  }
  function finishUncaptured(e:PointerEvent){
    if(e.isTrusted&&(gesture?.id===e.pointerId||pan?.id===e.pointerId)&&!overlay.hasPointerCapture(e.pointerId))
      pointerUp(e,false);
  }
  function moveInsteadOfResize(e:PointerEvent,anchor:ResizeAnchor){
    if(!selection||!has(selection,artPoint(e,true)))return false;
    // Take a generous outward hit target, but do not claim interior drags
    // well past the visible handle. There the user's grab means move.
    const art=artboard.getBoundingClientRect();
    const x=art.left+(selection.x-originX+selection.width*(anchor.x+1)/2)*zoom;
    const y=art.top+(selection.y-originY+selection.height*(anchor.y+1)/2)*zoom;
    const insideRadius=e.pointerType==='touch'?8:5;
    return Math.abs(e.clientX-x)>insideRadius||Math.abs(e.clientY-y)>insideRadius;
  }
  function startSelectionResize(e:PointerEvent,anchor:ResizeAnchor){
    finishUncaptured(e);
    if(e.shiftKey||e.button===1){pointerDown(e);return;}
    if(!ready||!selection||tool!=='select'||e.button!==0||gesture||pan)return;
    if(moveInsteadOfResize(e,anchor)){pointerDown(e);return;}
    const at=artPoint(e,true);
    e.preventDefault();overlay.focus({preventScroll:true});
    if(!canFlattenRaster(selection)){onerror?.('选区太大，请缩小选区再调整大小。');return;}
    gesture={id:e.pointerId,start:at,previous:at,tool,transform:scaleTransform({...selection},anchor)};
    markDrawingChanged(true);
    overlay.setPointerCapture(e.pointerId);drawOverlay();
  }
  function resizeKey(e:KeyboardEvent,anchor:ResizeAnchor){
    if(!selection||gesture||pan||e.ctrlKey||e.metaKey||e.altKey)return;
    const step=e.shiftKey?10:1;
    const x=e.key==='ArrowLeft'?-step:e.key==='ArrowRight'?step:0;
    const y=e.key==='ArrowUp'?-step:e.key==='ArrowDown'?step:0;
    if(!x&&!y)return;
    e.preventDefault();
    const source={...selection},destination=resizeFromAnchor(source,anchor,{x,y},artBounds());
    if(sameRect(source,destination))return;
    if(!canFlattenRaster(source)||!canFlattenRaster(destination)){onerror?.('选区太大，无法调整大小。');return;}
    finishTransform({...scaleTransform(source,anchor),destination});
  }
  function moveWithin(source:Rect,delta:Point):Rect{
    return {...source,
      x:limit(source.x+delta.x,originX,originX+width-source.width),
      y:limit(source.y+delta.y,originY,originY+height-source.height),
    };
  }
  function moveKey(e:KeyboardEvent){
    if(tool!=='select'||!selection||gesture||pan||e.ctrlKey||e.metaKey||e.altKey)return;
    const step=e.shiftKey?10:1;
    const x=e.key==='ArrowLeft'?-step:e.key==='ArrowRight'?step:0;
    const y=e.key==='ArrowUp'?-step:e.key==='ArrowDown'?step:0;
    if(!x&&!y)return;
    e.preventDefault();
    const source={...selection},destination=moveWithin(source,{x,y});
    if(sameRect(source,destination))return;
    if(!canClear(source)){onerror?.('选区太大，请缩小选区再移动。');return;}
    finishTransform({kind:'move',source,destination,pixels:raster.clone()});
  }
  function gutterSelect(e:PointerEvent){
    if(tool!=='select'||e.button!==0||e.pointerType==='touch'||!(e.target instanceof Element))return;
    if(e.target!==surface&&!e.target.matches('.canvas-holder'))return;
    pointerDown(e,true);
  }
  function pointerDown(e:PointerEvent,forceNew=false){
    finishUncaptured(e);
    if(!ready||(e.button!==0&&e.button!==1)||gesture||pan)return;
    if(draft)commitText();
    if(tool!=='select'||e.button===1)deselect();
    e.preventDefault();overlay.focus({preventScroll:true});
    if(tool==='pan'||e.button===1){
      pan={id:e.pointerId,x:e.clientX,y:e.clientY};drawOverlay();overlay.setPointerCapture(e.pointerId);return;
    }
    const at=artPoint(e,tool==='select');
    if(tool==='picker'){
      const rgb=imageAt({...at,width:1,height:1}).getContext('2d')!.getImageData(0,0,1,1).data.slice(0,3);
      onpick?.('#'+Array.from(rgb,n=>n.toString(16).padStart(2,'0')).join(''));return;
    }
    if(tool==='fill'){
      const area=artBounds();
      if(!raster.estimatedBytes){
        if(paper!==foreground)operation(()=>{paper=foreground;});
        return;
      }
      if(!canFlattenRaster(area)){onerror?.('画布太大，无法一次填充。');return;}
      const before=snapshot(),flat=imageAt(area),ctx=flat.getContext('2d')!;
      const original=ctx.getImageData(0,0,width,height),image=ctx.getImageData(0,0,width,height);
      if(floodFill(image,{x:at.x-area.x,y:at.y-area.y},colorAt(foreground))){
        ctx.putImageData(image,0,0);
        raster.clear();
        raster.draw(area,tile=>tile.drawImage(flat,area.x,area.y));
        // Only keep text whose pixels were untouched by this fill.
        notes=notes.filter(({rect:r})=>{
          for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++){
            const i=((y-area.y)*width+x-area.x)*4;
            for(let offset=0;offset<4;offset++)if(image.data[i+offset]!==original.data[i+offset])return false;
          }
          return true;
        });
        commit(before);
      }
      return;
    }
    const move=tool==='select' && selection && has(selection,at) && !forceNew && !e.shiftKey ? {...selection}:undefined;
    // Only clear an existing selection when starting a replacement marquee.
    // A fresh background press does not need a full document save/repaint.
    if(tool==='select'&&!move)deselect();
    if(move&&!canClear(move)){onerror?.('选区太大，请缩小选区再移动。');return;}
    const g:Gesture={id:e.pointerId,start:at,previous:at,tool,
      ...(move?{transform:{kind:'move' as const,source:move,destination:move,pixels:raster.clone()}}:{}),
      ...(pen.includes(tool)?{before:snapshot()}:{}),
      ...(shapes.includes(tool)?{shapeStyle:{color:activeColor(tool),width:activeWidth(tool),filled}}:{}),
    };
    gesture=g;if(g.tool!=='select'||g.transform)markDrawingChanged(true);overlay.setPointerCapture(e.pointerId);
    if(pen.includes(g.tool)){stroke(g.tool,at,at);paintMain();}
    drawOverlay();
  }
  function sample(g:Gesture,e:PointerEvent){
    const p=artPoint(e,g.tool==='select');
    if(g.transform){
      const {source}=g.transform;
      const delta={x:p.x-g.start.x,y:p.y-g.start.y};
      if(g.transform.kind==='scale'){
        const next=resizeFromAnchor(source,g.transform.anchor,delta,artBounds());
        if(canFlattenRaster(next))g.transform.destination=next;
      }else g.transform.destination=moveWithin(source,delta);
    }else{
      if(pen.includes(g.tool)&&!samePosition(p,g.previous))stroke(g.tool,g.previous,p);
      g.previous=p;
    }
  }
  function pointerMove(e:PointerEvent){
    if(e.target===overlay&&tool==='select'){
      const box=artboard.getBoundingClientRect();
      overSelection=!!selection&&!e.shiftKey&&e.clientX>=box.left&&e.clientY>=box.top&&
        e.clientX<box.right&&e.clientY<box.bottom&&has(handleRect??selection,artPoint(e,true));
    }
    const isOurPointer=pan?.id===e.pointerId||gesture?.id===e.pointerId;
    if(!isOurPointer)return;
    // If the mouse was released outside the document while capture was lost,
    // its next move reports no buttons. Finish at the preview, not at re-entry.
    if(e.isTrusted&&e.pointerType==='mouse'&&e.buttons===0){pointerUp(e,false);return;}
    if(pan?.id===e.pointerId){panTo(e);return;}
    const g=gesture!;
    // Coalesced samples preserve continuous pen strokes. The dispatched sample
    // is the preview position for a selection or shape, even at viewport edges.
    if(g.before)for(const evt of e.getCoalescedEvents?.()??[])sample(g,evt);
    sample(g,e);
    if(g.before)paintMain();
    if(g.transform)transformPreview=g.transform.destination;
    drawOverlay();
  }
  function release(e:PointerEvent){
    if(overlay.hasPointerCapture(e.pointerId))overlay.releasePointerCapture(e.pointerId);
  }
  function pointerUp(e:PointerEvent,useEndpoint=true){
    if(pan?.id===e.pointerId){pan=null;release(e);drawOverlay();rememberDocument();edits.gestureEnded();return;}
    const g=gesture;if(!g||g.id!==e.pointerId)return;
    // Commit all previewed geometry as it was shown; the release event
    // signals completion, not a new rectangle/line endpoint.
    if(useEndpoint&&g.before)sample(g,e);
    gesture=null;transformPreview=null;release(e);edits.gestureEnded();
    if(g.transform){
      finishTransform(g.transform);
      return;
    }
    if(g.tool==='select'){
      const r=bounds(g.start,g.previous);
      selection=r.width&&r.height?r:null;update();return;
    }
    if(g.before){commit(g.before);return;}
    if(g.tool==='text'){drawOverlay();beginText(g);return;}
    if(g.shapeStyle){
      if(g.start.x===g.previous.x&&g.start.y===g.previous.y){drawOverlay();return;}
      operation(()=>{
        const r=bounds(g.start,g.previous),m=Math.ceil(Math.max(4,g.shapeStyle!.width*3));
        const clip=intersect({x:r.x-m,y:r.y-m,width:r.width+m*2,height:r.height+m*2},artBounds());
        raster.draw(clip,ctx=>drawShape(ctx,g));
        forgetWithin(clip);
      });
    }
  }
  function pointerCancel(e:PointerEvent){
    if(pan?.id===e.pointerId){pan=null;release(e);drawOverlay();rememberDocument();edits.gestureEnded();}
    const g=gesture;
    if(g?.id===e.pointerId){stopGesture();drawOverlay();}
  }

  function readState():PaintState{
    return {ready,width,height,canUndo:!!previous.length,canRedo:!!future.length,selection:selection?{...selection}:null,revision:drawingRevision};
  }
  export { readState as state };
  export function undo(){
    draft=null;stopGesture();const before=previous.pop();if(!before)return;
    addFrame(future,snapshot());restore(before);
  }
  export function redo(){
    draft=null;stopGesture();const after=future.pop();if(!after)return;
    addFrame(previous,snapshot());restore(after);
  }
  function visibleDrawingArea():Rect|null{
    if(!surface||!artboard)return null;
    const art=artboard.getBoundingClientRect(),view=surface.getBoundingClientRect();
    const left=view.left+surface.clientLeft,top=view.top+surface.clientTop;
    const x=Math.ceil((left-art.left)/zoom),y=Math.ceil((top-art.top)/zoom);
    const right=Math.floor((left+surface.clientWidth-art.left)/zoom);
    const bottom=Math.floor((top+surface.clientHeight-art.top)/zoom);
    const visible=intersect({x:originX+x,y:originY+y,width:right-x,height:bottom-y},artBounds());
    return validDrawingRect(visible)?visible:null;
  }
  function frameCurrent(frame:DrawingFrame){
    return canUseDrawing()&&!!frame&&frame.revision===drawingRevision&&validDrawingRect(frame.scope)&&contains(artBounds(),frame.scope);
  }
  export function captureDrawing(source:'selection'|'viewport',detail?:DrawingDetail):DrawingFrame|null{
    if(!canUseDrawing())return null;
    let scope:Rect|null;
    if(detail){
      const {frame,region}=detail;
      if(!frameCurrent(frame)||!validDrawingRect(region)||
        !contains({x:0,y:0,width:frame.scope.width,height:frame.scope.height},region))return null;
      scope=translate(region,frame.scope);
    }else scope=source==='selection'?selection&&{...selection}:visibleDrawingArea();
    return scope?snapshotDrawingScope(scope):null;
  }
  function snapshotDrawingScope(scope:Rect,plan?:PreparedDrawing):DrawingFrame|null{
    if(!validDrawingRect(scope)||!contains(artBounds(),scope))return null;
    const scale=Math.min(1,960/Math.max(scope.width,scope.height));
    const imageWidth=Math.max(1,Math.floor(scope.width*scale)),imageHeight=Math.max(1,Math.floor(scope.height*scale));
    try {
      const capture=makeCanvas(imageWidth,imageHeight),ctx=capture.getContext('2d')!;
      const sx=imageWidth/scope.width,sy=imageHeight/scope.height;
      ctx.setTransform(sx,0,0,sy,-scope.x*sx,-scope.y*sy);
      render(ctx,scope);
      if(plan){
        ctx.save();ctx.beginPath();ctx.rect(scope.x,scope.y,scope.width,scope.height);ctx.clip();
        for(const entry of plan.entries)drawAgentEntry(ctx,plan.scope,entry);
        ctx.restore();
      }
      ctx.resetTransform();
      let image=capture.toDataURL('image/png');
      const encodedLimit=1_200_000;
      if(image.length>encodedLimit){
        ctx.globalCompositeOperation='destination-over';ctx.fillStyle='white';ctx.fillRect(0,0,imageWidth,imageHeight);
        image=capture.toDataURL('image/jpeg',.78);
        if(image.length>encodedLimit)image=capture.toDataURL('image/jpeg',.60);
      }
      if(!image.startsWith('data:image/')||image.length>encodedLimit)return null;
      let chars=2400;
      const known:RegionNote[]=[];
      const remember=(note:RegionNote)=>{
        const text=note.text.slice(0,Math.min(chars,420)).trim();
        const rect=translate(note.rect,{x:-scope.x,y:-scope.y});
        if(text&&known.length<24&&!known.some(n=>n.text===text&&sameRect(n.rect,rect))){
          known.push({text,rect});chars-=text.length;
        }
      };
      for(const note of notes.filter(n=>contains(scope,n.rect)).sort((a,b)=>a.rect.y-b.rect.y||a.rect.x-b.rect.x)){
        remember(note);
        if(known.length>=24||chars<=0)break;
      }
      // A draft label is useful evidence only when no later command may cover it.
      if(plan&&known.length<24&&chars>0)for(const [i,entry] of plan.entries.entries()){
        if(entry.note&&!plan.entries.slice(i+1).some(later=>overlaps(later.touched,entry.note!.rect)))remember(entry.note);
        if(known.length>=24||chars<=0)break;
      }
      return {scope:{...scope},image,imageWidth,imageHeight,notes:known,revision:drawingRevision};
    } catch {return null;}
  }
  export function captureDrawingDraft(frame:DrawingFrame,commands:DrawCommand[]):DrawingFrame|null{
    if(!frameCurrent(frame)||!Array.isArray(commands))return null;
    if(commands.length===0)return snapshotDrawingScope(frame.scope);
    const plan=prepareAgentPlan(frame,commands);
    return plan?snapshotDrawingScope(plan.scope,plan):null;
  }
  function prepareAgentPlan(frame:DrawingFrame,commands:DrawCommand[]){
    if(!frameCurrent(frame))return null;
    return prepareDrawing(commands,frame.scope,makeCanvas(1,1).getContext('2d')!);
  }
  export function previewDrawing(frame:DrawingFrame,commands:DrawCommand[]):boolean{
    const plan=prepareAgentPlan(frame,commands);
    if(!plan)return false;
    drawingPreview=plan;drawOverlay();
    return true;
  }
  export function clearDrawingPreview(){
    if(!drawingPreview)return;
    drawingPreview=null;drawOverlay();
  }
  export function applyDrawing(frame:DrawingFrame,commands:DrawCommand[]):boolean{
    const plan=prepareAgentPlan(frame,commands);
    if(!plan)return false;
    const next=raster.clone();
    let nextNotes:RegionNote[];
    try {
      // Compare only potentially affected note pixels, with one shared budget.
      // Exceeding it rejects the proposal atomically; it cannot erase old notes.
      const side=128;
      const scratch=makeCanvas(side,side).getContext('2d',{willReadFrequently:true})!;
      let budget=2_000_000;
      const consume=(size:number)=>{
        budget-=size;
        if(budget<0)throw new RangeError('选区文字过多，请缩小绘制范围。');
      };
      const entries=plan.entries;
      function* notePatches(rect:Rect,start:number){
        for(let i=start;i<entries.length;i++){
          const overlap=intersectDrawingRect(rect,entries[i].touched);
          for(let y=overlap.y;y<overlap.y+overlap.height;y+=side)for(let x=overlap.x;x<overlap.x+overlap.width;x+=side){
            yield {x,y,width:Math.min(side,overlap.x+overlap.width-x),height:Math.min(side,overlap.y+overlap.height-y)};
          }
        }
      }
      const sample=(region:Rect,paint:(ctx:CanvasRenderingContext2D)=>void)=>{
        scratch.resetTransform();scratch.clearRect(0,0,region.width,region.height);
        scratch.translate(-region.x,-region.y);paint(scratch);
        return scratch.getImageData(0,0,region.width,region.height).data;
      };
      const pixels=(source:SparseRaster,region:Rect)=>sample(region,ctx=>source.render(ctx,region));
      const added:{note:RegionNote;checks:{region:Rect;mask:Uint8ClampedArray;before:Uint8ClampedArray}[]}[]=[];
      for(const [i,entry] of plan.entries.entries()){
        next.draw(entry.touched,ctx=>drawAgentEntry(ctx,plan.scope,entry));
        if(!entry.note)continue;
        const checks:typeof added[number]['checks']=[];
        for(const region of notePatches(entry.note.rect,i+1)){
          consume(3*region.width*region.height);
          const mask=sample(region,ctx=>drawAgentEntry(ctx,plan.scope,entry));
          if(!mask.some((value,j)=>j%4===3&&value>0))continue;
          checks.push({region,mask,before:pixels(next,region)});
        }
        added.push({note:entry.note,checks});
      }
      nextNotes=notes.filter(note=>{
        for(const region of notePatches(note.rect,0)){
          consume(2*region.width*region.height);
          const before=pixels(raster,region),after=pixels(next,region);
          if(before.some((value,i)=>value!==after[i]))return false;
        }
        return true;
      });
      for(const {note,checks} of added){
        const hidden=checks.some(({region,mask,before})=>{
          const after=pixels(next,region);
          return before.some((value,i)=>mask[i-i%4+3]>0&&value!==after[i]);
        });
        if(!hidden&&!nextNotes.some(n=>n.text===note.text&&sameRect(n.rect,note.rect)))nextNotes.push(note);
      }
    }catch{return false;}
    operation(()=>{raster=next;notes=nextNotes;});
    return true;
  }
  export function selectionPNG():string {
    if(!selection)return '';
    if(!canFlattenRaster(selection)){onerror?.('选区太大，请缩小后再试。');return '';}
    return imageAt(selection).toDataURL('image/png');
  }
  export function selectionNotes():RegionNote[]{
    if(!selection)return [];
    const r=selection;
    return notes.filter(n=>contains(r,n.rect)).sort((a,b)=>a.rect.y-b.rect.y||a.rect.x-b.rect.x)
      .map(n=>({text:n.text,rect:translate(n.rect,{x:-r.x,y:-r.y})}));
  }
  export function selectionText():string{
    return selectionNotes().map(n=>n.text).join('\n');
  }
  export function selectAll(){stopGesture();selection=artBounds();update();}
  function deselect(){if(selection){selection=null;update();}}
  export function clearSelection(){stopGesture();if(selection)deselect();else drawOverlay();}
  export function crop(){
    if(!selection)return;
    const r=selection;
    operation(()=>{
      const next=new SparseRaster();next.blit(raster,r,{x:0,y:0});raster=next;setSize(r.width,r.height);
      notes=notes.filter(n=>contains(r,n.rect)).map(n=>({...n,rect:translate(n.rect,{x:-r.x,y:-r.y})}));
      selection=null;
    });
  }
  export function deleteSelection(){
    if(!selection)return;
    const r=selection;
    if(!canClear(r)){onerror?.('选区太大，请缩小选区再清除。');return;}
    operation(()=>{fillBackground(r);forgetWithin(r);});
  }
  export async function copy(remove=false){
    if(!selection)return;
    if(!canFlattenRaster(selection)){onerror?.('选区太大，请缩小后再复制。');return;}
    const entry={image:imageAt(selection),notes:selectionNotes(),inSystem:false};
    internal=entry;
    if(remove)deleteSelection();
    if(!navigator.clipboard?.write||typeof ClipboardItem==='undefined')return;
    const png=encodeCanvas(entry.image);
    try {
      const metadata=encodeRegionMetadata({width:entry.image.width,height:entry.image.height,notes:entry.notes});
      if(metadata&&ClipboardItem.supports?.(regionClipboardType)!==false){
        try {
          await navigator.clipboard.write([new ClipboardItem({'image/png':png,[regionClipboardType]:metadata})]);
          entry.inSystem=true;
          return;
        } catch { /* Some browsers do not support custom clipboard formats. */ }
      }
      await navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
      entry.inSystem=true;
    } catch { /* Paste can still use the canvas copy. */ }
  }
  export function cut(){return copy(true);}
  function stamp(image:CanvasImageSource,w:number,h:number,atOrigin=false,copied:RegionNote[]=[]){
    operation(()=>{
      const scale=Math.min(1,width/w,height/h),dw=Math.max(1,Math.round(w*scale)),dh=Math.max(1,Math.round(h*scale));
      const r={
        x:atOrigin?originX:limit(selection?.x??originX+12,originX,originX+width-dw),
        y:atOrigin?originY:limit(selection?.y??originY+12,originY,originY+height-dh),
        width:dw,height:dh,
      };
      raster.draw(r,ctx=>ctx.drawImage(image,r.x,r.y,dw,dh));
      forgetWithin(r);
      const source={x:0,y:0,width:w,height:h};
      for(const note of copied)notes.push({text:note.text,rect:remapRect(note.rect,source,r)});
      selection=r;
    });
  }
  type ClipboardStamp = {image:HTMLCanvasElement|ImageBitmap; notes:RegionNote[]};
  function applyPaste(value:ClipboardStamp|null):boolean{
    if(!value)return false;
    const {image,notes:copied}=value;
    commitText();
    stamp(image,image.width,image.height,true,copied);
    onpaste?.();overlay.focus({preventScroll:true});
    return true;
  }
  const closeClipboardImage=(value:ClipboardStamp|null)=>{
    if(value?.image instanceof ImageBitmap)value.image.close();
  };
  export function pasteLocal(onlyUnsynced=false){
    if(!internal||(onlyUnsynced&&internal.inSystem))return false;
    markDrawingChanged(true);
    const {image,notes}=internal;
    if(edits.canApplyNow)applyPaste({image,notes});
    else void edits.enqueue(async()=>({image,notes}),applyPaste).catch(()=>onerror?.('无法粘贴这张图片。'));
    return true;
  }
  async function decodeClipboardImage(file:Blob,metadata:RegionMetadata|null=null):Promise<ClipboardStamp>{
    const image=await decodeImage(file);
    const notes=metadata?.width===image.width&&metadata.height===image.height?metadata.notes:[];
    return {image,notes};
  }
  export async function pasteImage(file:Blob,fromClipboard=false){
    markDrawingChanged(true);
    await edits.enqueue(async()=>{
      let metadata:RegionMetadata|null=null;
      if(fromClipboard&&file.size<=48*1024*1024&&navigator.clipboard?.read){
        try {
          for(const item of await navigator.clipboard.read()){
            const type=clipboardImageType(item);
            if(!type||!item.types.includes(regionClipboardType))continue;
            const image=await item.getType(type);
            if(image.type!==file.type||image.size!==file.size)continue;
            const [expected,actual]=await Promise.all([file.arrayBuffer(),image.arrayBuffer()]);
            const bytes=new Uint8Array(actual);
            if(new Uint8Array(expected).every((byte,i)=>byte===bytes[i])){
              metadata=await readRegionMetadata(item);break;
            }
          }
        } catch { /* The browser event already supplied the image. */ }
      }
      return decodeClipboardImage(file,metadata);
    },applyPaste,closeClipboardImage);
  }
  export async function paste():Promise<boolean|null>{
    if(pasteLocal(true))return true;
    markDrawingChanged(true);
    const available=internal;
    return (await edits.enqueue(async()=>{
      if(!navigator.clipboard?.read)return available;
      let items:ClipboardItem[];
      try {items=await navigator.clipboard.read();}
      catch {return available;}
      for(const item of items){
        const type=clipboardImageType(item);
        if(type)return decodeClipboardImage(await item.getType(type),await readRegionMetadata(item));
      }
      return null;
    },applyPaste,closeClipboardImage))??null;
  }
  function replaceWithImage(c:HTMLCanvasElement,w:number,h:number){
    setSize(w,h);paper=null;raster=new SparseRaster();
    raster.draw(artBounds(),ctx=>ctx.drawImage(c,0,0));
  }
  export function resize(w:number,h:number,scale=true){
    commitText();
    w=Math.max(1,Math.round(w));h=Math.max(1,Math.round(h));
    if(w===width&&h===height)return;
    const old=artBounds();
    const newArea={x:old.x,y:old.y,width:w,height:h};
    if(scale&&(!canFlattenRaster(old)||!canFlattenRaster(newArea))){
      onerror?.('画布太大，取消「缩放现有像素」后再调整尺寸。');return;
    }
    const image=scale?imageAt(old):null;
    operation(()=>{
      const next=new SparseRaster();
      if(image){
        next.draw(newArea,ctx=>{ctx.imageSmoothingEnabled=false;ctx.drawImage(image,old.x,old.y,w,h);});
        notes=notes.map(n=>({text:n.text,rect:remapRect(n.rect,old,newArea)}));
      }else{
        const cut=intersect(old,newArea);
        next.blit(raster,cut,{x:cut.x,y:cut.y});
      }
      setArea(newArea);raster=next;
      notes=notes.filter(n=>contains(newArea,n.rect));selection=null;
    });
  }
  function transformImage(transform:(ctx:CanvasRenderingContext2D,w:number,h:number)=>void,w=width,h=height){
    const old=artBounds();
    if(!canFlattenRaster(old)){onerror?.('画布太大，请先裁剪再变换。');return;}
    const source=imageAt(old),c=makeCanvas(w,h);
    const ctx=c.getContext('2d')!;
    transform(ctx,w,h);
    const matrix=ctx.getTransform();
    ctx.drawImage(source,0,0);
    const remap=(note:RegionNote):RegionNote=>{
      const {x,y,width,height}=translate(note.rect,{x:-old.x,y:-old.y});
      const topLeft=matrix.transformPoint({x,y});
      const opposite=matrix.transformPoint({x:x+width,y:y+height});
      return {text:note.text,rect:bounds(
        {x:Math.round(topLeft.x),y:Math.round(topLeft.y)},
        {x:Math.round(opposite.x),y:Math.round(opposite.y)},
      )};
    };
    operation(()=>{
      replaceWithImage(c,w,h);selection=null;
      notes=notes.map(remap).filter(n=>contains(artBounds(),n.rect));
    });
  }
  export function rotate(degrees:90|-90|180){
    commitText();
    transformImage((ctx,w,h)=>{
      ctx.translate(degrees===90||degrees===180?w:0,degrees===-90||degrees===180?h:0);
      ctx.rotate(degrees*Math.PI/180);
    },degrees===180?width:height,degrees===180?height:width);
  }
  export function flip(axis:'horizontal'|'vertical'){
    commitText();
    transformImage((ctx,w,h)=>{
      ctx.translate(axis==='horizontal'?w:0,axis==='vertical'?h:0);
      ctx.scale(axis==='horizontal'?-1:1,axis==='vertical'?-1:1);
    });
  }
  function decodeImage(file:Blob):Promise<ImageBitmap>{
    if(file.type&&!/^image\/(png|jpeg|webp|bmp|gif|x-ms-bmp)$/.test(file.type.toLowerCase()))throw new Error('请选择 PNG、JPEG、WebP、BMP 或 GIF 图像');
    if(file.size>48*1024*1024)throw new Error('图像文件不能超过 48 MB');
    return createImageBitmap(file);
  }
  export async function importFile(file:Blob,asLayer=false):Promise<boolean>{
    markDrawingChanged(true);
    if(!asLayer)edits.reset();
    const applied=await edits.enqueue(()=>decodeImage(file),bitmap=>{
      if(asLayer)commitText();else draft=null;
      if(asLayer)stamp(bitmap,bitmap.width,bitmap.height);
      else operation(()=>{
        const ratio=Math.min(1,4096/Math.max(bitmap.width,bitmap.height));
        const [w,h]=clampDimensions(bitmap.width*ratio,bitmap.height*ratio);
        setSize(w,h);raster=new SparseRaster();paper=null;
        raster.draw(artBounds(),ctx=>ctx.drawImage(bitmap,0,0,w,h));selection=null;notes=[];
      });
      return true;
    },bitmap=>bitmap.close());
    return applied===true;
  }
  export async function insertDiagram(file:Blob):Promise<boolean>{
    markDrawingChanged(true);
    const inserted=await edits.enqueue(()=>createImageBitmap(file),diagram=>{
      commitText();
      const extra=300;
      const ratio=Math.min(1,(extra-24)/diagram.width,Math.max(1,height-24)/diagram.height);
      const w=Math.max(1,Math.round(diagram.width*ratio)),h=Math.max(1,Math.round(diagram.height*ratio));
      const x=originX+width+Math.floor((extra-w)/2),y=originY+Math.floor((height-h)/2);
      operation(()=>{
        width+=extra;
        const placed={x,y,width:w,height:h};
        raster.draw(placed,ctx=>ctx.drawImage(diagram,x,y,w,h));
        selection=placed;
      });
      return true;
    },diagram=>diagram.close());
    return inserted===true;
  }
  export function exportImage(type='image/png',quality=.92):Promise<Blob>{
    commitText();
    return encodeCanvas(imageAt(artBounds()),type,quality);
  }
  export function newImage(w=960,h=600){
    edits.reset();draft=null;
    operation(()=>{setSize(Math.max(1,Math.round(w)),Math.max(1,Math.round(h)));raster=new SparseRaster();paper=background;selection=null;notes=[];});
  }
  export function loadExample(){
    edits.reset();draft=null;
    operation(()=>{
      setSize(960,600);raster=new SparseRaster();paper=background;selection=null;notes=[];
      const region={x:112,y:87,width:758,height:410};
      const write=(ctx:CanvasRenderingContext2D)=>{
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
      };
      raster.draw(region,write);
    });
  }
</script>

<!-- Capture keeps normal drags reliable outside the artboard; window bubbling
     also keeps tracking if capture is lost or taken away before pointerup. -->
<svelte:window onpointermove={pointerMove} onpointerup={event=>pointerUp(event)} onpointercancel={pointerCancel} />
<div class="artboard" bind:this={artboard} style:width={width*zoom+'px'} style:height={height*zoom+'px'}>
  <div class="view" style:left={(buffer.x-originX)*zoom+'px'} style:top={(buffer.y-originY)*zoom+'px'}
    style:width={buffer.width*zoom+'px'} style:height={buffer.height*zoom+'px'}>
    <canvas class="illustration" bind:this={canvas} aria-label="画布内容" style:image-rendering={zoom>1?'pixelated':'auto'}></canvas>
    <canvas class="input" bind:this={overlay} aria-label="画布工具" tabindex="0"
      style:cursor={tool==='pan'?'grab':tool==='text'?'text':tool==='select'&&selection&&overSelection?'move':'crosshair'}
      onpointerdown={(event)=>pointerDown(event)} onkeydown={moveKey} oncontextmenu={(e)=>e.preventDefault()}
    ></canvas>
  </div>
  {#if tool==='select' && handleRect}
    {#each handles as handle (handle.label)}
      <button type="button" class="selection-handle"
        class:tiny={handleRect.width*zoom<9||handleRect.height*zoom<9}
        aria-label={'调整选区大小：'+handle.label}
        style:left={(handleRect.x-originX+handleRect.width*(handle.x+1)/2)*zoom+'px'}
        style:top={(handleRect.y-originY+handleRect.height*(handle.y+1)/2)*zoom+'px'}
        style:cursor={handle.cursor+'-resize'}
        style:--hit-x={Math.min(20,handleRect.width*zoom/3)+'px'}
        style:--hit-y={Math.min(20,handleRect.height*zoom/3)+'px'}
        onpointermove={event=>{event.currentTarget.style.cursor=event.shiftKey?'crosshair':
          moveInsteadOfResize(event,handle)?'move':handle.cursor+'-resize';}}
        onpointerdown={event=>startSelectionResize(event,handle)} onkeydown={event=>resizeKey(event,handle)}
      ></button>
    {/each}
  {/if}
  {#if draft}
    {#key draft.id}
      <CanvasTextEditor x={draft.rect.x-originX} y={draft.rect.y-originY} width={draft.rect.width}
        height={draft.rect.height} {zoom} font={draft.font} color={draft.color} initialText={draft.text}
        onchange={text=>{if(draft)draft.text=text;}} onmove={moveText} onresize={sizeText} oncommit={commitText} oncancel={()=>draft=null}/>
    {/key}
  {/if}
</div>

<style>
  .artboard { position:relative;flex:none;overflow:hidden;background:repeating-conic-gradient(#edf0f4 0 25%,white 0 50%) 0 / 16px 16px; }
  .view { position:absolute; }
  canvas { position:absolute;inset:0;width:100%;height:100%;display:block; }
  .illustration { pointer-events:none; }
  .input { touch-action:none; }
  .input:focus-visible { outline-offset:-1px; }
  .selection-handle {
    position:absolute; z-index:1; transform:translate(-50%,-50%); display:grid; place-items:center;
    width:var(--hit-x); height:var(--hit-y); padding:0; border:0; background:transparent;
    touch-action:none;
  }
  /* Tiny handles remain available to Tab + arrows but never cover the moving area. */
  .selection-handle.tiny { width:8px;height:8px;opacity:0;pointer-events:none; }
  .selection-handle.tiny:focus-visible { opacity:1; }
  .selection-handle::after {
    content:""; width:6px; height:6px; background:white; border:1px solid var(--focus,#376fb3);
    pointer-events:none;
  }
  @media(forced-colors:active) {
    .selection-handle::after { background:Canvas; border-color:Highlight; }
  }
</style>
