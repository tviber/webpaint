<script lang="ts">
  import { onMount } from 'svelte'

  let {x,y,width,height,zoom,font,color,initialText='',onchange,onresize,oncommit,oncancel}: {
    x:number; y:number; width:number; height:number; zoom:number; font:number; color:string; initialText?:string;
    onchange?:(text:string)=>void;
    onresize:(width:number,height:number)=>void;
    oncommit:()=>void;
    oncancel:()=>void;
  } = $props()

  let field:HTMLTextAreaElement
  let resizing:{id:number; x:number; y:number; width:number; height:number; zoom:number}|null=null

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

  function startResize(event:PointerEvent & {currentTarget:HTMLButtonElement}){
    if(event.button!==0||resizing)return
    event.preventDefault()
    event.stopPropagation()
    resizing={id:event.pointerId,x:event.clientX,y:event.clientY,width,height,zoom}
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function dragResize(event:PointerEvent){
    if(resizing?.id!==event.pointerId)return
    sizeTo(resizing.width+(event.clientX-resizing.x)/resizing.zoom,
      resizing.height+(event.clientY-resizing.y)/resizing.zoom)
  }

  function endResize(event:PointerEvent){
    if(resizing?.id===event.pointerId)resizing=null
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

  function gripKey(event:KeyboardEvent){
    editorKey(event)
    const step=event.shiftKey?16:2
    const dx=event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0
    const dy=event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0
    if(dx||dy){
      event.preventDefault()
      event.stopPropagation()
      sizeTo(width+dx,height+dy)
    }
  }
</script>

<div class="text-box"
  style:left={x*zoom+'px'} style:top={y*zoom+'px'}
  style:width={width*zoom+'px'} style:height={height*zoom+'px'}
  style:font-size={font*zoom+'px'} style:color={color}
>
  <textarea bind:this={field} aria-label="画布文字" wrap="soft" maxlength="2000" spellcheck="false"
    oninput={event=>onchange?.(event.currentTarget.value)} onkeydown={editorKey}></textarea>
  <button type="button" class="resize" aria-label="调整文本框大小" title="拖动调整文本框大小"
    onpointerdown={startResize} onpointermove={dragResize} onpointerup={endResize}
    onpointercancel={endResize} onlostpointercapture={endResize} onkeydown={gripKey}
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
  .resize {
    position:absolute; right:0; bottom:0; width:22px; height:22px;
    transform:translate(50%,50%); display:grid; place-items:center;
    padding:0; border:0; border-radius:3px; background:transparent;
    cursor:nwse-resize; touch-action:none;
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
