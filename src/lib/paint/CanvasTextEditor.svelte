<script lang="ts">
  import { GripHorizontal } from '@lucide/svelte'
  import { onMount } from 'svelte'

  let {x,y,width,height,zoom,font,color,initialText='',onchange,onmove,onresize,oncommit,oncancel}: {
    x:number; y:number; width:number; height:number; zoom:number; font:number; color:string; initialText?:string;
    onchange?:(text:string)=>void;
    onmove:(x:number,y:number)=>void;
    onresize:(width:number,height:number)=>void;
    oncommit:()=>void;
    oncancel:()=>void;
  } = $props()

  let field:HTMLTextAreaElement
  type Handle = 'move' | 'resize'
  let box:HTMLDivElement
  let drag:{handle:Handle; id:number; offsetX:number; offsetY:number; x:number; y:number; width:number; height:number}|null=null

  onMount(()=>{
    field.value=initialText
    const focus=()=>{
      field.focus({preventScroll:true})
      field.setSelectionRange(field.value.length,field.value.length)
    }
    focus()
    if(document.activeElement!==field){
      const frame=requestAnimationFrame(()=>{
        if(field.isConnected && document.activeElement===document.body)focus()
      })
      return ()=>cancelAnimationFrame(frame)
    }
  })

  function sizeTo(w:number,h:number){
    onresize(Math.max(24,Math.round(w)),Math.max(Math.ceil(font*1.25),Math.round(h)))
  }

  function pointerInCanvas(event:PointerEvent){
    const area=box.parentElement!.getBoundingClientRect()
    return {x:(event.clientX-area.left)/zoom,y:(event.clientY-area.top)/zoom}
  }

  function startDrag(event:PointerEvent & {currentTarget:HTMLButtonElement},handle:Handle){
    if(event.button!==0||drag)return
    event.preventDefault()
    event.stopPropagation()
    const pointer=pointerInCanvas(event)
    drag={handle,id:event.pointerId,offsetX:pointer.x,offsetY:pointer.y,x,y,width,height}
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function updateDrag(event:PointerEvent){
    if(drag?.id!==event.pointerId)return
    const pointer=pointerInCanvas(event)
    const dx=pointer.x-drag.offsetX,dy=pointer.y-drag.offsetY
    if(drag.handle==='move')onmove(drag.x+dx,drag.y+dy)
    else sizeTo(drag.width+dx,drag.height+dy)
  }

  function endDrag(event:PointerEvent){
    if(drag?.id===event.pointerId)drag=null
  }

  function editorKey(event:KeyboardEvent){
    if(event.isComposing||event.keyCode===229)return
    if(event.key==='Escape'||(event.key==='Enter'&&(event.ctrlKey||event.metaKey))){
      event.preventDefault()
      event.stopPropagation()
      if(event.key==='Escape')oncancel()
      else oncommit()
    }
  }

  function gripKey(event:KeyboardEvent,handle:Handle){
    editorKey(event)
    const step=event.shiftKey?16:2
    const dx=event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0
    const dy=event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0
    if(dx||dy){
      event.preventDefault()
      event.stopPropagation()
      if(handle==='move')onmove(x+dx,y+dy)
      else sizeTo(width+dx,height+dy)
    }
  }
</script>

<div class="text-box" bind:this={box}
  style:left={x*zoom+'px'} style:top={y*zoom+'px'}
  style:width={width*zoom+'px'} style:height={height*zoom+'px'}
  style:font-size={font*zoom+'px'} style:color={color}
>
  <textarea bind:this={field} aria-label="画布文字" wrap="soft" maxlength="2000" spellcheck="false"
    oninput={event=>onchange?.(event.currentTarget.value)} onkeydown={editorKey}></textarea>
  <button type="button" class="handle move" aria-label="移动文本框" title="拖动移动文本框"
    onpointerdown={event=>startDrag(event,'move')} onpointermove={updateDrag} onpointerup={endDrag}
    onpointercancel={endDrag} onlostpointercapture={endDrag} onkeydown={event=>gripKey(event,'move')}
  ><GripHorizontal size={14} aria-hidden="true"/></button>
  <button type="button" class="handle resize" aria-label="调整文本框大小" title="拖动调整文本框大小"
    onpointerdown={event=>startDrag(event,'resize')} onpointermove={updateDrag} onpointerup={endDrag}
    onpointercancel={endDrag} onlostpointercapture={endDrag} onkeydown={event=>gripKey(event,'resize')}
  ></button>
</div>

<style>
  .text-box {
    position:absolute; z-index:1;
    outline:1px dashed var(--focus,#376fb3);
    font-family:system-ui,sans-serif; line-height:1.25;
  }
  textarea,textarea:focus {
    display:block; width:100%; height:100%; margin:0; padding:0;
    border:0; border-radius:0; box-shadow:none; outline:none;
    background:transparent; color:inherit; font:inherit;
    resize:none; white-space:pre-wrap; overflow-wrap:anywhere;
    caret-color:var(--focus,#376fb3);
  }
  .handle {
    position:absolute; display:grid; place-items:center;
    padding:0; border:0; border-radius:3px; background:transparent; touch-action:none;
  }
  .move {
    top:0; left:50%; width:34px; height:26px;
    transform:translate(-50%,-50%); cursor:grab; color:var(--focus,#376fb3);
  }
  .move :global(svg) {
    background:var(--paper,#fff); border:1px solid currentColor; border-radius:3px;
    box-sizing:content-box; padding:0 2px; pointer-events:none;
  }
  .move:active { cursor:grabbing; }
  .resize {
    right:0; bottom:0; width:22px; height:22px;
    transform:translate(50%,50%); cursor:nwse-resize;
  }
  .resize::after {
    content:""; width:8px; height:8px;
    background:var(--paper,#fff); border:1px solid var(--focus,#376fb3); border-radius:1px;
  }
  @media(forced-colors:active) {
    .text-box { outline-color:Highlight; }
    textarea:focus { outline:1px solid Highlight; outline-offset:0; }
    .resize::after { border-color:Highlight; }
  }
</style>
