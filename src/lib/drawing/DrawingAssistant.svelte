<script lang="ts">
  import {onDestroy,untrack,tick} from 'svelte'
  import {Button} from '@ui-sdk/svelte/button'
  import {ScanLine, X, Sparkles, Check} from '@lucide/svelte'
  import FieldSelect from '../ui/FieldSelect.svelte'
  import {providerBase} from '../providers/transport'
  import {defaultVision,resolveVision,visualModelChoices,type ProviderState} from '../providers/settings'
  import {contains} from '../paint/geometry'
  import type {DrawCommand,DrawingFrame,PaintApi,Rect} from '../paint/types'
  import {drawingRoundLimit,instructionLimit,requestDrawing,type DrawingResult,type DrawingStep} from './agent'

  let {paint,providers,modelChoice=$bindable(''),revision,selection,color,width,onsettings,onclose}: {
    paint?:PaintApi; providers:ProviderState; modelChoice?:string;
    revision?:number; selection:Rect|null; color:string; width:number; onsettings:()=>void; onclose:()=>void;
  }=$props()
  let scope=$state<'selection'|'viewport'|null>(null)
  const effectiveScope=$derived(scope??(selection?'selection':'viewport'))
  const scopeOptions=$derived(selection?
    [{label:'当前选区',value:'selection' as const},{label:'可见画布',value:'viewport' as const}]:
    [{label:'可见画布',value:'viewport' as const}])
  let modelQuery=$state('')
  const choices=$derived(visualModelChoices(providers))
  const match=$derived(modelChoice?choices.find(option=>option.value===modelChoice):undefined)
  const systemDefault=$derived(defaultVision(providers))
  const provider=$derived(modelChoice?(match?resolveVision(providers,match.ref):null):systemDefault)
  const filtered=$derived(choices.filter(option=>option.label.toLowerCase().includes(modelQuery.trim().toLowerCase())))
  const modelOptions=$derived.by(()=>{
    const list=filtered.slice(0,60)
    const defaultOption={value:'',label:systemDefault?`默认 · ${systemDefault.model}`:'使用默认模型'}
    if(match&&!list.some(option=>option.value===match.value))list.unshift(match)
    if(modelChoice&&!match)return [defaultOption,{value:modelChoice,label:'原模型不可用，请重新选择',disabled:true},...list]
    return [defaultOption,...list]
  })
  let instruction=$state('')
  let progress=$state('')
  let steps=$state<Array<{round:number;label:string;text:string}>>([])
  let logBox=$state<HTMLElement>()
  let followLog=true
  let completedCount=$state(0)
  const stepLabels:Record<DrawingStep['kind'],string>={
    start:'准备画图',continue:'继续下一批',inspect:'查看局部',recover:'上一批未写完，改为更小的一步',
  }
  const latestReply=$derived(steps.at(-1)?.text??'')
  let replyBox=$state<HTMLElement>()
  let reviewBox=$state<HTMLElement>()
  let seconds=$state(0)
  let error=$state('')
  let notice=$state('')
  let pending=$state(false)
  let baseRevision: number|undefined
  let chosenSelection: Rect|null=null
  let proposed=$state.raw<{frame:DrawingFrame;result:DrawingResult;instruction:string}|null>(null)
  let lastApplied:{instruction:string;description:string;revision:number|undefined;scope:Rect}|null=null
  let controller:AbortController|undefined
  let serial=0
  let previousProvider=''
  const host=$derived.by(()=>{
    try {return provider ? new URL(providerBase(provider.base)).host : ''}
    catch {return ''}
  })

  function sameArea(a:Rect,b:Rect|null) {
    return !!b&&a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height
  }
  $effect(()=>{
    const current=selection
    if(scope==='selection'&&!current)scope=null
    untrack(()=>{
      if(chosenSelection&&!sameArea(chosenSelection,current)&&(pending||proposed)){
        clearPlan()
        error='选区已变更。请重新发送。'
      }
    })
  })
  $effect(()=>{
    const current=revision
    untrack(()=>{
      if(lastApplied && current!==lastApplied.revision)lastApplied=null
      if((pending||proposed) && current!==baseRevision){
        clearPlan()
        error='画布已变更。请重新发送。'
      }
    })
  })
  $effect(()=>{
    const signature=provider ? JSON.stringify([modelChoice,provider.base,provider.model,provider.connection,provider.token]) : ''
    untrack(()=>{
      if(signature!==previousProvider){
        lastApplied=null
        if(pending||proposed){clearPlan();notice='模型已更换。请重新发送。'}
        previousProvider=signature
      }
    })
  })
  onDestroy(clearPlan)

  function clearPlan(){
    serial++
    controller?.abort()
    controller=undefined
    paint?.clearDrawingPreview()
    proposed=null
    pending=false
    baseRevision=undefined
    chosenSelection=null
    progress=''
    completedCount=0
  }
  function cancel(){
    clearPlan()
    error=''
    notice='已取消。'
  }
  function reveal(element:HTMLElement|undefined){
    const panel=element?.closest('.panel')
    if(!element||!panel)return
    const target=element.getBoundingClientRect(),viewport=panel.getBoundingClientRect()
    if(target.bottom>viewport.bottom-8){
      panel.scrollTop+=Math.min(target.bottom-viewport.bottom+8,Math.max(0,target.top-viewport.top-8))
    }
  }
  function followUpdates(){
    if(!followLog)return
    void tick().then(()=>{if(followLog&&logBox)logBox.scrollTop=logBox.scrollHeight})
  }
  async function send(){
    if(!paint||!provider||pending||!host||!instruction.trim())return
    const editor=paint
    const range=effectiveScope
    const text=instruction.trim()
    clearPlan()
    error=notice=''
    steps=[]
    followLog=true
    let frame
    try {frame=editor.captureDrawing(range)}
    catch {error='无法截取这个范围，请缩小范围再试。';return}
    if(!frame){error='没有可用的画图范围。请结束当前操作，或重新框选。';return}
    baseRevision=frame.revision
    // The engine frame uses world coordinates, while PaintState exposes the live selection.
    chosenSelection=range==='selection'?editor.state().selection:null
    const selectionStillCurrent=()=>!chosenSelection||sameArea(chosenSelection,editor.state().selection)
    controller=new AbortController()
    const active=controller,id=serial
    const timeout=setTimeout(()=>active.abort(),125_000)
    let drafted:DrawCommand[]=[]
    pending=true
    seconds=0
    const started=Date.now()
    const timer=setInterval(()=> {if(id===serial)seconds=Math.floor((Date.now()-started)/1000)},1000)
    progress='正在准备画图方案…'
    void tick().then(()=>{if(id===serial)reveal(replyBox)})
    try{
      const last=lastApplied && lastApplied.revision===frame.revision && contains(frame.scope,lastApplied.scope)?lastApplied:undefined
      const result=await requestDrawing({instruction:text,frame,provider,style:{color,width},signal:active.signal,
        captureDetail:region=>selectionStillCurrent()?editor.captureDrawing(range,{frame,region}):null,
        captureDraft:commands=>selectionStillCurrent()?editor.captureDrawingDraft(frame,commands):null,
        lastApplied:last,
        onStep:step=>{
          if(id!==serial)return
          progress=step.kind==='start'?'正在准备画图方案…':step.kind==='inspect'?'正在看局部细节…':
            step.kind==='recover'?'正在自动重试更小的一步…':'正在继续绘制…'
          steps.push({round:step.round,label:stepLabels[step.kind],text:''})
          followUpdates()
        },
        onReply:text=>{
          const step=steps.at(-1)
          if(id!==serial||!step||step.text===text)return
          step.text=text
          followUpdates()
        },
        onBatch:commands=>{
          if(id!==serial||!selectionStillCurrent()||!editor.previewDrawing(frame,commands))return false
          drafted=commands
          completedCount=commands.length
          return true
        },
      })
      if(id!==serial)return
      if(!selectionStillCurrent()){clearPlan();error='选区已变更。请重新发送。';return}
      if(!result.commands.length){
        if(editor.state().revision!==frame.revision)error='画布已变更。请重新发送。'
        else notice=result.description
        return
      }
      if(!editor.previewDrawing(frame,result.commands)){
        error=editor.state().revision===frame.revision?'未能预览方案。请缩小范围或把任务拆开。':'画布已变更。请重新发送。'
        return
      }
      proposed={frame,result,instruction:text}
      void tick().then(()=>{if(id===serial)reveal(reviewBox)})
    }catch(cause){
      if(id===serial){
        if(active.signal.aborted&&drafted.length&&selectionStillCurrent()&&editor.previewDrawing(frame,drafted)){
          proposed={frame,instruction:text,result:{description:'达到本次等待上限，已保留完成的部分。',commands:drafted,incomplete:true}}
          void tick().then(()=>{if(id===serial)reveal(reviewBox)})
        }else error=active.signal.aborted?'本次等待已结束。请重试。':cause instanceof Error?cause.message:'未能生成方案。'
      }
    }finally{
      clearTimeout(timeout)
      clearInterval(timer)
      if(id===serial){pending=false;controller=undefined;progress=''}
    }
  }
  function apply(){
    if(!paint||!proposed)return
    const pick=proposed
    if(chosenSelection&&!sameArea(chosenSelection,paint.state().selection)){
      clearPlan()
      error='选区已变更。请重新发送。'
      return
    }
    if(!paint.applyDrawing(pick.frame,pick.result.commands)){
      clearPlan()
      error='无法应用方案。画布可能已变更，请重新发送。'
      return
    }
    clearPlan()
    lastApplied={instruction:pick.instruction, description:pick.result.description, revision:paint.state().revision, scope:pick.frame.scope}
    if(instruction.trim()===pick.instruction)instruction=''
    notice='已画到画布。可以一次撤销。'
  }
</script>

<section class="assistant" aria-labelledby="drawing-assistant-heading">
  <header>
    <div class="title"><Sparkles size={17} aria-hidden="true" /><h2 id="drawing-assistant-heading">帮我画</h2></div>
    <Button class="icon dismiss" aria-label="关闭帮我画" onclick={onclose}><X size={17}/></Button>
  </header>
  <form onsubmit={(event)=>{event.preventDefault();void send()}}>
    <label class="prompt" for="drawing-instruction">想接着画什么？</label>
    <textarea id="drawing-instruction" bind:value={instruction} rows="4" maxlength={instructionLimit}
      placeholder="描述要添加的内容和位置"></textarea>
    <div class="controls">
      <FieldSelect label="画图范围" options={scopeOptions} bind:value={() => effectiveScope==='selection'&&!selection?'viewport':effectiveScope, value=>scope=value} compact disabled={pending || !!proposed}/>
      <Button type="button" class="plain" onclick={onsettings}>模型设置</Button>
    </div>
    {#if choices.length>12}
      <input class="model-search" type="search" aria-label="搜索画图模型" placeholder="搜索模型或服务商" bind:value={modelQuery} onkeydown={event=>{if(event.key==='Enter')event.preventDefault()}}/>
    {/if}
    <FieldSelect label="画图模型" options={modelOptions} bind:value={modelChoice} stretch compact />
    {#if filtered.length>60}<small>显示前 60 个模型，可搜索其他模型。</small>
    {:else if modelQuery && !filtered.length}<small>没有匹配的模型。</small>{/if}
    {#if provider && host}<small class="provider">{provider.providerName} · {provider.model}</small>{/if}
    {#if provider&&host}
      <p class="scope-note">只发送范围内的截图、文字和必要摘要。复杂的图会分批画，最多四轮；每轮可能产生模型用量。</p>
      {#if pending}
        <Button type="button" class="plain" onclick={cancel}>取消</Button>
      {:else if !proposed}
        <Button type="submit" class="primary send" disabled={!instruction.trim()||!paint}>发送</Button>
      {/if}
    {:else}
      <p class="scope-note">{choices.length ? '请选择用于画图的模型。' : '先在模型设置中启用支持图片的模型。'}</p>
    {/if}
  </form>

  {#if pending||steps.length}
    <section class="reply" aria-label="模型回复" bind:this={replyBox}>
      <div class="reply-heading"><strong>模型回复</strong>{#if pending}<span aria-hidden="true">{seconds} 秒</span>{/if}</div>
      {#if pending}<p class="drawing-progress" role="status">{progress}</p>{/if}
      {#if pending && completedCount}<small>已预览 {completedCount} 笔，尚未应用。</small>{/if}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling of the bounded log.) -->
      <div class="step-log" role="log" aria-label="绘图步骤" tabindex="0" bind:this={logBox}
        onscroll={()=>{if(logBox)followLog=logBox.scrollHeight-logBox.scrollTop-logBox.clientHeight<28}}>
        {#each steps as step (step.round)}
          <article class="reply-step">
            <small>第 {step.round} / {drawingRoundLimit} 轮 · {step.label}</small>
            {#if step.text}<p class="reply-text">{step.text}</p>{/if}
          </article>
        {/each}
      </div>
    </section>
  {/if}
  {#if proposed}
    <section class="review" aria-label="画图方案" bind:this={reviewBox}>
      <div class="review-title"><ScanLine size={15}/><strong>{proposed.result.incomplete?'部分草稿':'画布预览'}</strong><small>{proposed.result.commands.length} 笔</small></div>
      {#if proposed.result.description && proposed.result.description!==latestReply}<p>{proposed.result.description}</p>{/if}
      <small>发送范围：{proposed.frame.scope.width} × {proposed.frame.scope.height} px</small>
      <div class="review-actions">
        <Button class="primary" onclick={apply}><Check size={15}/>应用到画布</Button>
        <Button class="plain" onclick={cancel}>丢弃草稿</Button>
      </div>
    </section>
  {/if}
  {#if error}<p class="drawing-status error" role="alert">{error}</p>{:else if notice}<p class="drawing-status" role="status">{notice}</p>{/if}
</section>

<style>
  .assistant { min-height:100%; color:var(--ink); font-size:13px; }
  header { display:flex; align-items:center; justify-content:space-between; padding:11px 14px; border-bottom:1px solid var(--line); }
  .title,.controls,.review-title,.review-actions { display:flex; align-items:center; gap:8px; }
  .title { color:var(--blue); }
  h2 { color:var(--ink); font-size:17px; margin:0; }
  form { padding:14px; display:grid; gap:9px; }
  .prompt { font-weight:650; }
  textarea { box-sizing:border-box; resize:vertical; min-height:75px; width:100%; border:1px solid var(--line); border-radius:7px; padding:9px; font:inherit; color:inherit; background:#f9fbff; }
  .controls { flex-wrap:wrap; }
  .provider { min-width:0; overflow-wrap:anywhere; }
  .model-search { min-width:0; width:100%; border:1px solid var(--line); border-radius:5px; padding:6px 8px; background:#f9fbff; }
  small,.scope-note { color:var(--muted); }
  .scope-note { margin:0; font-size:11px; line-height:1.45; }
  .review,.reply,.drawing-status { margin:0 14px 12px; padding:10px; border:1px solid var(--line); border-radius:7px; background:#f6f9ff; }
  .review-title small { margin-left:auto; }
  .review p { margin:8px 0; overflow-wrap:anywhere; }
  .review-actions { flex-wrap:wrap; margin-top:8px; }
  .drawing-status,.reply { color:var(--ink,#182334); overflow-wrap:anywhere; }
  .reply-heading { display:flex; justify-content:space-between; gap:8px; }
  .reply-heading span,.drawing-progress { color:#465671; }
  .drawing-progress,.reply-text { margin:6px 0 0; }
  .step-log { max-block-size:min(40dvh,340px); overflow-y:auto; overscroll-behavior:contain; }
  .reply-step { padding:6px 2px; }
  .reply-step + .reply-step { border-top:1px solid var(--line); }
  .reply-text { white-space:pre-wrap; }
  .error { color:#962a36; background:#fff2f1; border-color:#f5d4d7; }
  .assistant :global(.dismiss) { border-color:transparent; }
  .assistant :global(.send) { width:100%; white-space:normal; overflow-wrap:anywhere; }
</style>
