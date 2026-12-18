<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import { Button } from '@ui-sdk/svelte/button'
  import RecognitionPreview from './RecognitionPreview.svelte'
  import { connectionMode } from '../providers/transport'
  import { cleanScene, type CropEvidence } from './scene'
  import { Tabs, TabsList, TabsTab, TabsPanel } from '@ui-sdk/svelte/tabs'
  import { analyzeCrop, cleanTriangle, emptyDraft, example, localDraft, mergeRecognizedInputs, recognizedInputs, diagramSize, triangleLabels, triangleLayout, trianglePNG, variant, visionEndpoint, type Card, type Draft, type DraftField, type Recognition, type VisionSettings } from './model'

  let { image, onclose, sourceText = '', evidence, provider, onsettings, oninsert }: {
    image: string; onclose: () => void; sourceText?: string; evidence?:CropEvidence;
    provider?: (VisionSettings & {providerName:string})|null; onsettings?:()=>void;
    oninsert?: (image: Blob) => void | Promise<void>
  } = $props()
  const storageKey = 'webpaint.problem-cards.v1'
  let saved = $state<Card[]>([])
  let tab = $state<string | null>('draft')
  let draft = $state<Draft>(emptyDraft())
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
  let touched=new Set<DraftField>()
  let autoFields=new Set<DraftField>()
  const showDiagramFields=$derived(!!report?.diagram&&!draft.question)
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
      const input: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]')
      if (Array.isArray(input)) saved = input.filter((v): v is Card => !!v && typeof v.id === 'string'
        && typeof v.image === 'string' && typeof v.draft?.question === 'string')
    } catch { error = '未能读取本地题卡。' }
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
    cropEvidence=nextEvidence
    transcript = nextText
    const local=nextText?localDraft(nextText):null
    draft=local?.triangle?local:emptyDraft()
    report=null
    touched.clear();autoFields.clear()
    status = ''
    error = ''
    dirty = !!local?.triangle
    revision = undefined
    parentId = undefined
    tab = nextCrop || nextText ? 'draft' : 'saved'
  }
  function recognizeText(text: string) {
    if (!text.trim()) return
    cancelAnalysis()
    draft = localDraft(text)
    touched.clear();autoFields.clear()
    dirty = true
    error = ''
    status = draft.triangle ? '已提取题干和三角形。' : '已填入题干。'
  }
  function tryExample() {
    reset('', example)
    tab = 'draft'
    recognizeText(example)
  }
  function mark(field:DraftField) {
    touched.add(field)
    autoFields.delete(field)
    dirty=true
  }
  function fillReport(result:Recognition,replace=false) {
    const merged=mergeRecognizedInputs(draft,recognizedInputs(result),touched,autoFields,replace)
    if(merged.changed.length){
      draft=merged.draft
      autoFields=merged.auto
      if(replace)for(const key of merged.changed)touched.delete(key)
      dirty=true
    }
    return merged
  }
  function tweakLabel(id:string,label:string){
    const node=report?.diagram?.nodes.find(n=>n.id===id)
    if(!report||!node)return
    node.label=label
    dirty=true
    if(!report.question)fillReport(report)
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
      report=options?{...result,diagram:seed?.diagram??null,transcription:seed?.transcription??''}:result
      const {changed,held}=fillReport(report)
      const summary=options?'已生成题卡草稿。':!result.question&&result.diagram?'已识别图形，未见原题。':'识别完成。'
      status=summary+(changed.length?`已填入 ${changed.length} 项。`:'')+(held?'原有内容已保留。':'')
    } catch (e) {
      if (id !== sequence) return
      error = current.signal.aborted ? '等待超时，请重试。' : e instanceof Error ? e.message : '识别失败。'
      status = ''
    } finally {
      clearTimeout(timeout)
      if (id === sequence) { busy = false; aborter = undefined }
    }
  }
  function applyReport() {
    if(!report)return
    const {changed}=fillReport(report,true)
    status=changed.length?'已填入题卡。':'题卡已是当前识别结果。'
  }
  function persist(next: Card[]): boolean {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      saved = next
      return true
    } catch { error = '存储空间不足。删除旧题卡后再保存。'; return false }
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
    if ((!draft.question.trim()&&!report?.diagram) || busy) return
    const id = sequence
    const picked = $state.snapshot(draft)
    if (picked.triangle && !cleanTriangle(picked.triangle)) {
      error = '三个顶点请用不同的字母。'
      return
    }
    const rc = saved.find(c => c.id === revision)
    let source: string
    try { source = await thumbnail(crop) } catch { error = '选区图保存失败，请重新框选。'; return }
    if (id !== sequence) return
    const now = Date.now()
    const card: Card = {
      id: rc?.id ?? crypto.randomUUID(), image: source, createdAt: rc?.createdAt ?? now, revisedAt: now, parentId,
      draft: { ...picked, title: picked.title.trim() || (report?.diagram?'未命名图卡':'未命名题卡'),
        question: picked.question.trim(), triangle: cleanTriangle(picked.triangle) },
      ...(report?.diagram?{scene:$state.snapshot(report.diagram),transcription:report.transcription}:{}),
    }
    if (persist([card, ...saved.filter(c => c.id !== card.id)])) {
      revision = card.id
      draft = card.draft
      dirty = false
      error = ''
      status = '题卡已保存。'
    }
  }
  function loadCard(card: Card) {
    cancelAnalysis()
    touched.clear();autoFields.clear()
    const scene=cleanScene(card.scene)
    report=scene?{...card.draft,diagram:scene,transcription:typeof card.transcription==='string'?card.transcription:''}:null
    crop = card.image
    cropEvidence=undefined
    draft = { ...card.draft, triangle: card.draft.triangle ? { ...card.draft.triangle } : null }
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
    const next = variant(draft)
    if (!next) return
    touched.clear();autoFields.clear()
    parentId = revision
    revision = undefined
    draft = { ...next, title: `${draft.title} · 同类题` }
    dirty = true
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

<section class="workspace" aria-label="题卡工作区">
  <header class="header">
    <h2>题卡</h2>
    <button class="close" type="button" aria-label="关闭题卡面板" onclick={() => { cancelAnalysis(); onclose() }}>×</button>
  </header>

  <Tabs bind:value={tab}>
    <TabsList class="formal-tabs" aria-label="题卡视图">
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
            <RecognitionPreview {report} onapply={applyReport} onlabel={tweakLabel} />
          {/key}
          {#if showDiagramFields&&provider}
            <div class="diagram-actions">
              <Button type="button" disabled={busy||!host} onclick={()=>runVision('exercise')}>根据图形出题</Button>
            </div>
          {/if}
        {/if}
      {/if}

      <details class="provider local-form">
        <summary>从文字整理题卡</summary>
        <label>原题文字 <textarea rows="2" bind:value={transcript} maxlength="1600" placeholder="粘贴题干…"></textarea></label>
        <div class="actions">
          <button type="button" disabled={!transcript.trim()} onclick={() => recognizeText(transcript)}>从文字提取</button>
          {#if !crop && !revision}<button type="button" onclick={tryExample}>试用示例</button>{/if}
        </div>
      </details>

      <form class="editor" onsubmit={(event) => { event.preventDefault(); void saveCard() }}>
        <div class="section-title"><strong>{showDiagramFields?'图卡内容':'题卡内容'}</strong></div>
        <label>标题 <input bind:value={draft.title} oninput={()=>mark('title')} maxlength="80" /></label>
        <label>题干 <textarea rows="3" bind:value={draft.question} oninput={()=>mark('question')} placeholder={showDiagramFields?'原图未见题干':''} maxlength="1600" required={!report?.diagram}></textarea></label>
        <label>已知条件 <textarea rows="2" bind:value={draft.givens} oninput={()=>mark('givens')} maxlength="1600"></textarea></label>
        <label>所求 <input bind:value={draft.target} oninput={()=>mark('target')} maxlength="500" /></label>
        <details open={!!(draft.answer||draft.reasoning)}>
          <summary>答案与解析</summary>
          <label>答案 <input bind:value={draft.answer} oninput={()=>mark('answer')} maxlength="500" /></label>
          <label>解析 <textarea rows="2" bind:value={draft.reasoning} oninput={()=>mark('reasoning')} maxlength="1600"></textarea></label>
        </details>
        {#if !showDiagramFields || draft.triangle}
        <details open={!!draft.triangle} oninput={()=>mark('triangle')}>
          <summary>直角三角形配图</summary>
          {#if draft.triangle}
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
            <button class="quiet" type="button" onclick={() => { draft.triangle = null; mark('triangle') }}>移除配图</button>
          {:else}
            <button type="button" onclick={() => { draft.triangle = { corner: 'C', vertical: 'A', horizontal: 'B', rise: null, run: null }; mark('triangle') }}>添加配图</button>
          {/if}
        </details>
        {/if}
        {#if revision && !dirty && variant(draft)}
          <button type="button" onclick={makeVariant}>生成同类题</button>
        {/if}
        <button class="primary save" type="submit" disabled={(!draft.question.trim()&&!report?.diagram)||busy}>{revision?'保存修改':showDiagramFields?'保存图卡':'保存题卡'}</button>
      </form>
    </TabsPanel>

    <TabsPanel value="saved" class="pane">
      {#if saved.length === 0}
        <p class="hint">还没有保存的题卡。</p>
        <button type="button" onclick={() => tab = 'draft'}>打开草稿</button>
        {#if !crop}<button type="button" onclick={tryExample}>试用示例</button>{/if}
      {/if}
      {#each saved as card (card.id)}
        <article class="saved-card">
          <button type="button" class="card-button" onclick={() => loadCard(card)}>
            {#if card.image}<img src={card.image} alt="" />{/if}
            <span class="saved-title"><strong>{card.draft.title}</strong><small>{card.draft.question||(card.scene?`${card.scene.nodes.length} 个节点 · ${card.scene.edges.length} 条连线`:'图卡')}</small></span>
          </button>
          {#if card.parentId}
            {@const parent = saved.find(c => c.id === card.parentId)}
            {#if parent}<button class="quiet" type="button" onclick={() => loadCard(parent)}>打开原题</button>{/if}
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
