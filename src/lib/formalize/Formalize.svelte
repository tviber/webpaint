<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import { Button } from '@ui-sdk/svelte/button'
  import RecognitionPreview from './RecognitionPreview.svelte'
  import { connectionMode } from '../providers/transport'
  import { cleanScene, type CropEvidence } from './scene'
  import { Tabs, TabsList, TabsTab, TabsPanel } from '@ui-sdk/svelte/tabs'
  import { analyzeCrop, cleanTriangle, emptyDraft, example, localDraft, readCardDraft, readCards, maxCardFields,
    maxFieldLabel, maxFieldValue, diagramSize, triangleLabels, triangleLayout, trianglePNG, variant,
    visionEndpoint, type Card, type CardDraft, type CardField, type Recognition, type VisionSettings } from './model'
  import type { Scene } from './scene'

  type Row = CardField & {id: string}
  const editorDraft = (card: CardDraft) => ({ ...card, fields: card.fields.map(row => ({...row,id:crypto.randomUUID()})) })

  let { image, onclose, sourceText = '', evidence, provider, onsettings, oninsert }: {
    image: string; onclose: () => void; sourceText?: string; evidence?:CropEvidence;
    provider?: (VisionSettings & {providerName:string})|null; onsettings?:()=>void;
    oninsert?: (image: Blob) => void | Promise<void>
  } = $props()
  const storageKey = 'webpaint.problem-cards.v1'
  let saved = $state<Card[]>([])
  let tab = $state<string | null>('draft')
  let draft = $state(editorDraft(readCardDraft(null)))
  let revision = $state<string>()
  let parentId = $state<string>()
  let crop = $state('')
  let cropEvidence=$state.raw<CropEvidence>()
  let transcript = $state('')
  let status = $state('')
  let error = $state('')
  let dirty = $state(false)
  let busy = $state(false)
  let report = $state<Recognition|null>(null)
  let busyKind=$state<'recognize'|'exercise'>('recognize')
  let titleEdited = false
  let fieldsEdited = false
  let applied = $state(false)
  let accepted = $state<{diagram: Scene|null; transcription: string}>({diagram:null,transcription:''})
  const canSave = $derived(!!(crop || draft.title.trim() || draft.fields.some(row=>row.value.trim()) || accepted.diagram || accepted.transcription))
  let aborter: AbortController | undefined
  let sequence = 0
  let previousTarget:VisionSettings|null=null
  let removeId = $state<string>()
  const drawing = $derived(cleanTriangle(draft.triangle))
  const layout = $derived(drawing ? triangleLayout(drawing) : null)
  const host = $derived.by(() => {
    try { return provider ? visionEndpoint(provider.base).host : '' } catch { return '' }
  })

  onMount(() => {
    try {
      saved = readCards(JSON.parse(localStorage.getItem(storageKey) || '[]'))
    } catch { error = '未能读取本地卡片。' }
  })
  onDestroy(() => { aborter?.abort(); sequence++ })

  $effect(() => {
    const nextCrop = image
    const nextText = sourceText
    const nextEvidence=evidence
    untrack(() => reset(nextCrop, nextText, nextEvidence))
  })

  $effect(()=>{
    const next=provider?{base:provider.base,model:provider.model,token:provider.token,connection:connectionMode(provider)}:null
    untrack(()=>{
      const old=previousTarget
      previousTarget=next
      if(!!old!==!!next || (old&&next&&(old.base!==next.base||old.model!==next.model||old.token!==next.token||old.connection!==next.connection))) {
        if(busy){cancelAnalysis();status='';error=''}
      }
    })
  })

  function cancelAnalysis() {
    sequence++
    aborter?.abort()
    aborter = undefined
    busy = false
  }
  function reset(nextCrop: string, nextText: string, nextEvidence?:CropEvidence) {
    cancelAnalysis()
    crop = nextCrop
    cropEvidence = nextEvidence
    transcript = nextText
    draft = editorDraft(readCardDraft(null))
    report = null
    generated = false
    accepted = {diagram:null,transcription:''}
    titleEdited = fieldsEdited = applied = false
    status = error = ''
    dirty = false
    revision = parentId = undefined
    tab = nextCrop || nextText ? 'draft' : 'saved'
  }
  function recognizeText(text: string) {
    if (!text.trim() || draft.fields.length >= maxCardFields) return
    markFields()
    draft.fields.push({id:crypto.randomUUID(),label:'文字',value:text.trim().slice(0,maxFieldValue)})
    status = '文字已加入卡片。'
  }
  function tryExample() {
    reset('', example)
    tab = 'draft'
    draft = editorDraft(readCardDraft(localDraft(example)))
    dirty = true
  }
  function markFields() { fieldsEdited = dirty = true }
  function addField() {
    if (draft.fields.length >= maxCardFields) return
    markFields()
    draft.fields.push({id:crypto.randomUUID(),label:'',value:''})
  }
  function moveField(index:number, delta:number) {
    const next = index+delta
    if (next<0 || next>=draft.fields.length) return
    const [row] = draft.fields.splice(index,1)
    draft.fields.splice(next,0,row)
    markFields()
  }
  function applyReport(result:Recognition, replaceTitle:boolean) {
    if (replaceTitle || !titleEdited) draft.title = result.title || draft.title
    draft.fields = editorDraft({title:'',fields:result.fields,triangle:null}).fields
    accepted = {diagram: result.diagram, transcription: result.transcription}
    applied = dirty = true
    status = '识别结果已填入卡片。'
  }
  function tweakLabel(id:string,label:string){
    const node=report?.diagram?.nodes.find(n=>n.id===id)
    if(!node)return
    node.label=label
    if(applied){
      const savedNode=accepted.diagram?.nodes.find(n=>n.id===id)
      if(savedNode)savedNode.label=label
      dirty=true
    }
  }
  async function runVision(intent:'recognize'|'exercise'='recognize') {
    const chosen=provider, seed=report
    const options=intent==='exercise'&&seed?.diagram?{generateFrom:$state.snapshot(seed.diagram)}:undefined
    if (!crop || busy || !chosen || (intent==='exercise'&&!options)) return
    cancelAnalysis()
    aborter = new AbortController()
    const id = sequence, current = aborter
    const timeout = setTimeout(() => current.abort(), 40_000)
    busy = true
    busyKind=intent
    error = ''
    status = options?'正在根据图形出题…':'正在识别选区…'
    try {
      const result = await analyzeCrop(crop, chosen, current.signal, fetch, cropEvidence, options)
      if (id !== sequence) return
      const first = !report && !fieldsEdited && !revision && !draft.fields.length
      report = options ? {...result,diagram:options.generateFrom,transcription:seed?.transcription??''} : result
      applied = false
      generated = !!options
      if (first && !options) applyReport(report,false)
      else status = options ? '练习已生成。可将它另存为新卡片。' : '识别完成。原有内容未改动。'
    } catch (e) {
      if (id !== sequence) return
      error = current.signal.aborted ? '等待超时，请重试。' : e instanceof Error ? e.message : '识别失败。'
      status = ''
    } finally {
      clearTimeout(timeout)
      if (id === sequence) { busy = false; aborter = undefined }
    }
  }
  let generated = $state(false)
  function useResult() {
    if(!report || busy)return
    if(generated){
      parentId = revision
      revision = undefined
      draft = editorDraft(readCardDraft(null))
    }
    applyReport(report,true)
  }
  function persist(next: Card[]): boolean {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      saved = next
      return true
    } catch { error = '存储空间不足。删除旧卡片后再保存。'; return false }
  }
  async function thumbnail(data: string): Promise<string> {
    if (!data || data.length < 100_000) return data
    const original = new Image()
    original.src = data
    await original.decode()
    const ratio = Math.min(1, 960 / Math.max(original.naturalWidth, original.naturalHeight))
    const output = document.createElement('canvas')
    output.width = Math.max(1, Math.round(original.naturalWidth * ratio))
    output.height = Math.max(1, Math.round(original.naturalHeight * ratio))
    const ctx = output.getContext('2d')
    if (!ctx) throw Error('无法读取选区')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, output.width, output.height)
    ctx.drawImage(original, 0, 0, output.width, output.height)
    return output.toDataURL('image/jpeg', .8)
  }
  async function saveCard() {
    if (!canSave || busy) return
    const id = sequence
    const rc = saved.find(c => c.id === revision)
    let source: string
    try { source = await thumbnail(crop) } catch { error = '选区图保存失败，请重新框选。'; return }
    if (id !== sequence || busy) return
    const picked = $state.snapshot(draft)
    if (picked.fields.some(row=>row.value.trim()&&!row.label.trim())) {
      error = '请为有内容的字段填写名称。'
      return
    }
    if (picked.triangle && !cleanTriangle(picked.triangle)) {
      error = '三个顶点请用不同的字母。'
      return
    }
    const now = Date.now()
    const card: Card = {
      id: rc?.id ?? crypto.randomUUID(), image: source, createdAt: rc?.createdAt ?? now, revisedAt: now, parentId,
      draft: {...readCardDraft(picked), title: picked.title.trim() || '未命名卡片'},
      ...(accepted.diagram ? {scene:$state.snapshot(accepted.diagram)} : {}),
      transcription: accepted.transcription,
    }
    if (persist([card, ...saved.filter(c => c.id !== card.id)])) {
      revision = card.id
      draft = editorDraft(card.draft)
      dirty = false
      error = ''
      status = '卡片已保存。'
    }
  }
  function loadCard(card: Card) {
    cancelAnalysis()
    titleEdited = fieldsEdited = false
    generated = false
    const scene=cleanScene(card.scene)
    accepted={diagram:scene,transcription:card.transcription??''}
    report=scene||accepted.transcription?{title:card.draft.title,fields:[],...accepted}:null
    applied = !!report
    crop = card.image
    cropEvidence=undefined
    draft = editorDraft(card.draft)
    transcript = ''
    parentId = card.parentId
    revision = card.id
    status = ''
    error = ''
    dirty = false
    tab = 'draft'
  }
  function makeVariant() {
    if (dirty || !revision) return
    const next = variant({...emptyDraft(),triangle:draft.triangle})
    if (!next) return
    parentId = revision
    revision = undefined
    draft = editorDraft(readCardDraft({...next,title:`${draft.title} · 同类题`}))
    markFields()
    status = '已生成同类题。'
  }
  async function insertDiagram() {
    if (!drawing || !oninsert) return
    try {
      await oninsert(await trianglePNG(drawing))
      error = ''
      status = '配图已插入原图右侧。'
    } catch { error = '未能插入重绘图。' }
  }
  function removeCard(id: string) {
    if (persist(saved.filter(c => c.id !== id))) {
      removeId = undefined
      if (revision === id) revision = undefined
    }
  }
</script>

<section class="workspace" aria-label="卡片工作区">
  <header class="header">
    <h2>卡片</h2>
    <button class="close" type="button" aria-label="关闭卡片面板" onclick={() => { cancelAnalysis(); onclose() }}>×</button>
  </header>

  <Tabs bind:value={tab}>
    <TabsList class="formal-tabs" aria-label="卡片视图">
      <TabsTab value="draft">编辑</TabsTab>
      <TabsTab value="saved">已保存 <span class="count">{saved.length}</span></TabsTab>
    </TabsList>

    <TabsPanel value="draft" class="pane">
      {#if crop}
        <section class="source">
          <div class="section-title"><strong>画布选区</strong></div>
          <img src={crop} alt="画布选区" />
        </section>
        <div class="vision-controls">
          {#if provider}
            <div class="model-line"><strong>{provider.providerName}</strong><span>{provider.model}</span>{#if connectionMode(provider)==='relay'}<span>经 WebPaint 转发</span>{/if}</div>
            {#if busy}
              <Button type="button" onclick={() => { cancelAnalysis(); status = busyKind==='exercise'?'已取消出题。':'已取消识别。' }}>{busyKind==='exercise'?'取消出题':'取消识别'}</Button>
            {:else}
              <Button type="button" class="primary" disabled={!host} onclick={()=>runVision()}>发送到 {host} 并识别</Button>
            {/if}
            {#if onsettings}<Button type="button" onclick={onsettings}>更换模型</Button>{/if}
          {:else}
            <span>先设置默认视觉模型。</span>
            {#if onsettings}<Button type="button" onclick={onsettings}>模型设置</Button>{/if}
          {/if}
        </div>
        {#if report}
          {#key report}
            <RecognitionPreview {report} {applied} {generated} {busy} onapply={useResult} onlabel={tweakLabel} />
          {/key}
          {#if report.diagram && provider && !generated}
            <div class="diagram-actions">
              <Button type="button" disabled={busy||!host} onclick={()=>runVision('exercise')}>根据图形出题</Button>
            </div>
          {/if}
        {/if}
      {/if}

      <details class="provider local-form">
        <summary>添加文字</summary>
        <label>原文 <textarea rows="2" bind:value={transcript} maxlength={maxFieldValue} placeholder="粘贴原文…"></textarea></label>
        <div class="actions">
          <button type="button" disabled={!transcript.trim() || draft.fields.length>=maxCardFields} onclick={() => recognizeText(transcript)}>加入卡片</button>
        </div>
      </details>

      <form class="editor" onsubmit={(event) => { event.preventDefault(); void saveCard() }}>
        <div class="section-title"><strong>卡片内容</strong></div>
        <label>标题 <input bind:value={draft.title} oninput={() => { titleEdited = dirty = true }} maxlength="80" /></label>
        {#each draft.fields as row, i (row.id)}
          <div class="field-row">
            <label for={row.id}>{row.label || `字段 ${i+1}`}</label>
            <textarea id={row.id} rows="2" bind:value={row.value} oninput={markFields} maxlength={maxFieldValue}></textarea>
            <details class="field-options">
              <summary aria-label={`编辑字段 ${i+1}`}>字段设置</summary>
              <label>字段名称 <input bind:value={row.label} oninput={markFields} maxlength={maxFieldLabel} /></label>
              <div class="actions">
                <button type="button" disabled={i===0} onclick={()=>moveField(i,-1)}>上移</button>
                <button type="button" disabled={i===draft.fields.length-1} onclick={()=>moveField(i,1)}>下移</button>
                <button type="button" onclick={()=>{draft.fields.splice(i,1);markFields()}}>删除字段</button>
              </div>
            </details>
          </div>
        {/each}
        <button type="button" disabled={draft.fields.length>=maxCardFields} onclick={addField}>添加字段</button>
        {#if draft.triangle}
        <details open oninput={markFields}>
          <summary>直角三角形配图</summary>
            <div class="inline">
              <label>上顶点 <input bind:value={draft.triangle.vertical} maxlength="4" /></label>
              <label>直角顶点 <input bind:value={draft.triangle.corner} maxlength="4" /></label>
              <label>右顶点 <input bind:value={draft.triangle.horizontal} maxlength="4" /></label>
            </div>
            <div class="inline">
              <label>竖直边长 <input type="number" min="0.000001" max="1000000000" step="any" bind:value={draft.triangle.rise} /></label>
              <label>水平边长 <input type="number" min="0.000001" max="1000000000" step="any" bind:value={draft.triangle.run} /></label>
            </div>
            {#if drawing && layout}
              <svg class="diagram" viewBox={`0 0 ${diagramSize.width} ${diagramSize.height}`} role="img" aria-label="直角三角形配图">
                <polygon points={layout.points} fill="var(--formal-fill, #eff5ff)" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
                <polyline points={layout.angle} fill="none" stroke="currentColor" stroke-width="1.2" />
                {#each triangleLabels(drawing, layout) as item}
                  <text x={item.x} y={item.y} text-anchor={item.align} dominant-baseline={item.baseline}>{item.label}</text>
                {/each}
              </svg>
              {#if !layout.actualRatio || drawing.rise === null || drawing.run === null}<p class="hint">不按比例绘制</p>{/if}
              {#if oninsert}<button type="button" class="insert" onclick={insertDiagram}>插入画布</button>{/if}
            {/if}
            <button class="quiet" type="button" onclick={() => { draft.triangle = null; markFields() }}>移除配图</button>
        </details>
        {/if}
        {#if revision && !dirty && drawing && variant({...emptyDraft(),triangle:drawing})}
          <button type="button" onclick={makeVariant}>生成同类题</button>
        {/if}
        <button class="primary save" type="submit" disabled={!canSave || busy}>{revision?'保存修改':'保存卡片'}</button>
      </form>
    </TabsPanel>

    <TabsPanel value="saved" class="pane">
      {#if saved.length === 0}
        <p class="hint">还没有保存的卡片。</p>
        <button type="button" onclick={() => tab = 'draft'}>打开草稿</button>
        <button type="button" onclick={tryExample}>试用示例</button>
      {/if}
      {#each saved as card (card.id)}
        <article class="saved-card">
          <button type="button" class="card-button" onclick={() => loadCard(card)}>
            {#if card.image}<img src={card.image} alt="" />{/if}
            <span class="saved-title"><strong>{card.draft.title}</strong><small>{card.draft.fields[0]?.value||(card.scene?`${card.scene.nodes.length} 个节点 · ${card.scene.edges.length} 条连线`:card.transcription||'卡片')}</small></span>
          </button>
          {#if card.parentId}
            {@const parent = saved.find(c => c.id === card.parentId)}
            {#if parent}<button class="quiet" type="button" onclick={() => loadCard(parent)}>打开原卡片</button>{/if}
          {/if}
          {#if removeId === card.id}
            <div class="actions"><button type="button" onclick={() => removeCard(card.id)}>确认删除</button><button type="button" onclick={() => removeId = undefined}>取消</button></div>
          {:else}
            <button type="button" class="quiet" aria-label={`删除 ${card.draft.title}`} onclick={() => removeId = card.id}>删除</button>
          {/if}
        </article>
      {/each}
    </TabsPanel>
  </Tabs>

  {#if error}<p class="message error" role="alert">{error}</p>{:else if status}<p class="message" role="status">{status}</p>{/if}
</section>

<style>
  .workspace { --line: var(--border, #dce2eb); --muted: #56657b; --accent: var(--accent, #275ed0); color: var(--ink, #152238); background: #fff; min-width: 0; min-height: 100%; font-size: 13px; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid var(--line); padding: 18px 16px 15px; gap: 10px; }
  h2 { font-size: 20px; line-height: 1.2; margin: 0; }
  .workspace :global(.formal-tabs) { display: flex; gap: 5px; padding: 6px 10px; border-bottom: 1px solid var(--line); }
  .workspace :global(.formal-tabs button) { color: var(--muted); background: transparent; border-color: transparent; }
  .workspace :global(.formal-tabs button[aria-selected="true"]) { color: #224ca9; border-color: #dce6f8; background: #eff5ff; font-weight: 700; }
  .workspace :global(.pane) { padding: 13px 14px 16px; }
  .workspace button, .workspace input, .workspace textarea { font: inherit; }
  .workspace button { border: 1px solid var(--line); background: #fff; color: inherit; border-radius: 6px; padding: 6px 9px; margin: 0; min-height: 30px; cursor: pointer; overflow-wrap: anywhere; }
  .workspace button:hover:not(:disabled) { background: #f0f5ff; }
  .workspace button:disabled { opacity: .55; cursor: not-allowed; }
  .workspace .close { width: 32px; min-width: 32px; height: 32px; font-size: 21px; line-height: 1; padding: 0; }
  .workspace .primary { color: white; border-color: #245bbb; background: #245bbb; font-weight: 650; }
  .workspace .primary:hover:not(:disabled) { background: #194991; }
  .workspace .quiet { color: var(--muted); background: transparent; border-color: transparent; }
  .workspace .count { color: #536784; font-variant-numeric: tabular-nums; }
  .vision-controls { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
  .vision-controls span { color:var(--muted); }
  .model-line { flex-basis:100%; display:flex; align-items:baseline; gap:7px; flex-wrap:wrap; overflow-wrap:anywhere; }
  .diagram-actions { display:flex; justify-content:flex-end; margin:0 0 8px; }
  .editor { border-top: 1px solid var(--line); margin-top: 13px; padding-top: 12px; }
  .source { border: 1px solid var(--line); border-radius: 8px; padding: 10px; background: #f7f9fc; margin-bottom: 12px; }
  .source img { display: block; max-width: 100%; width: 100%; max-height: 145px; object-fit: contain; margin: 8px auto 0; background: white; border-radius: 3px; }
  .section-title { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .hint { color: var(--muted); font-size: 11px; }
  .hint { margin: 8px 0; line-height: 1.55; }
  details { border: 1px solid var(--line); border-radius: 6px; padding: 7px 8px; margin: 8px 0; }
  summary { cursor: pointer; color: #283f66; font-size: 12px; }
  details[open] summary { margin-bottom: 7px; }
  label { display: flex; flex-direction: column; gap: 4px; color: #475569; margin: 7px 0; min-width: 0; font-size: 11px; }
  input, textarea { box-sizing: border-box; border: 1px solid var(--line); background: #fbfcfe; color: #182436; padding: 7px; border-radius: 5px; width: 100%; min-width: 0; }
  textarea { resize: vertical; }
  .field-row > label { margin-bottom:4px; }
  .field-row + .field-row { margin-top:10px; }
  .field-options { border:0; margin:2px 0 8px; padding:3px 0; }
  .field-options summary { font-size:11px; color:var(--muted); }
  .inline { display: flex; gap: 5px; }
  .inline label { flex: 1; }
  .diagram { color: #26467d; width: 100%; display: block; border: 1px solid var(--line); border-radius: 5px; background: #fafcff; max-height: 160px; }
  .workspace .insert { margin-top: 7px; }
  .diagram text { fill: currentColor; font-family: system-ui, sans-serif; font-size: 12px; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .save { width: 100%; margin-top: 8px !important; }
  .saved-card { border-bottom: 1px solid var(--line); padding: 8px 0; }
  .saved-card .card-button { display: flex; width: 100%; text-align: start; align-items: stretch; gap: 7px; padding: 7px; }
  .card-button img { width: 48px; max-height: 50px; object-fit: contain; align-self: center; border: 1px solid var(--line); }
  .saved-title { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .saved-title small { color: var(--muted); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .message { background: #ecf4ff; border-top: 1px solid #d7e6fc; color: #26467d; margin: 0; padding: 9px 14px; font-size: 12px; position: sticky; bottom: 0; }
  .message.error { background: #fff2f1; color: #962a36; border-color: #f5d4d7; }
</style>
