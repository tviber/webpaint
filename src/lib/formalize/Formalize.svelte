<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import { Tabs, TabsList, TabsTab, TabsPanel } from '@ui-sdk/svelte/tabs'
  import { analyzeCrop, cleanTriangle, emptyDraft, example, localDraft, diagramSize, triangleLabels, triangleLayout, trianglePNG, variant, visionEndpoint, type Card, type Draft } from './model'

  let { image, onclose, sourceText = '', oninsert }: {
    image: string; onclose: () => void; sourceText?: string; oninsert?: (image: Blob) => void | Promise<void>
  } = $props()
  const storageKey = 'webpaint.problem-cards.v1'
  let saved = $state<Card[]>([])
  let tab = $state<string | null>('draft')
  let draft = $state<Draft>(emptyDraft())
  let revision = $state<string>()
  let parentId = $state<string>()
  let crop = $state('')
  let transcript = $state('')
  let status = $state('')
  let error = $state('')
  let dirty = $state(false)
  let busy = $state(false)
  let base = $state('https://api.openai.com/v1')
  let apiKey = $state('')
  let model = $state('')
  let aborter: AbortController | undefined
  let sequence = 0
  let removeId = $state<string>()
  const drawing = $derived(cleanTriangle(draft.triangle))
  const layout = $derived(drawing ? triangleLayout(drawing) : null)
  const host = $derived.by(() => {
    try { return visionEndpoint(base).host } catch { return '' }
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
    untrack(() => reset(nextCrop, nextText))
  })

  function cancelAnalysis() {
    sequence++
    aborter?.abort()
    aborter = undefined
    busy = false
  }
  function reset(nextCrop: string, nextText: string) {
    cancelAnalysis()
    crop = nextCrop
    transcript = nextText
    draft = nextText ? localDraft(nextText) : emptyDraft()
    status = ''
    error = ''
    dirty = Boolean(nextText)
    revision = undefined
    parentId = undefined
    tab = nextCrop || nextText ? 'draft' : 'saved'
  }
  function recognizeText(text: string) {
    if (!text.trim()) return
    cancelAnalysis()
    draft = localDraft(text)
    dirty = true
    error = ''
    status = draft.triangle ? '已按题干提取信息，可继续校对。' : '已填入题干。没有识别出可自动求解的直角三角形，请手动补充。'
  }
  function tryExample() {
    reset('', example)
    tab = 'draft'
    recognizeText(example)
  }
  async function runVision(event: SubmitEvent) {
    event.preventDefault()
    if (!crop || busy) return
    cancelAnalysis()
    aborter = new AbortController()
    const id = sequence, current = aborter
    const timeout = setTimeout(() => current.abort(), 40_000)
    busy = true
    error = ''
    status = '正在识别选区…'
    try {
      const result = await analyzeCrop(crop, { base, token: apiKey, model }, current.signal)
      if (id !== sequence) return
      draft = result
      dirty = true
      status = '已识别，保存前请核对题干、答案和配图。'
    } catch (e) {
      if (id !== sequence) return
      error = current.signal.aborted ? '识别超时，请重试。' : e instanceof Error ? e.message : '识别失败。'
      status = ''
    } finally {
      clearTimeout(timeout)
      if (id === sequence) { busy = false; aborter = undefined }
    }
  }
  function persist(next: Card[]): boolean {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      saved = next
      return true
    } catch { error = '本地空间不足，未写入。可删去旧题卡，当前草稿仍保留。'; return false }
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
    if (!draft.question.trim() || busy) return
    const id = sequence
    const picked = $state.snapshot(draft)
    if (picked.triangle && !cleanTriangle(picked.triangle)) {
      error = '配图的三个顶点必须是不同的字母标签。'
      return
    }
    const rc = saved.find(c => c.id === revision)
    let source: string
    try { source = await thumbnail(crop) } catch { error = '无法保留来源图。请重新框选。'; return }
    if (id !== sequence) return
    const now = Date.now()
    const card: Card = {
      id: rc?.id ?? crypto.randomUUID(), image: source, createdAt: rc?.createdAt ?? now, revisedAt: now, parentId,
      draft: { ...picked, title: picked.title.trim() || '未命名题卡', question: picked.question.trim(), triangle: cleanTriangle(picked.triangle) },
    }
    if (persist([card, ...saved.filter(c => c.id !== card.id)])) {
      revision = card.id
      draft = card.draft
      dirty = false
      error = ''
      status = '已保存到本机题卡。'
    }
  }
  function loadCard(card: Card) {
    cancelAnalysis()
    crop = card.image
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
    parentId = revision
    revision = undefined
    draft = { ...next, title: `${draft.title} · 同类题` }
    dirty = true
    status = '已生成同类题草稿，保留原题来源。'
  }
  async function insertDiagram() {
    if (!drawing || !oninsert) return
    try {
      await oninsert(await trianglePNG(drawing))
      error = ''
      status = '已将重绘图插入原图右侧。'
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
    <div>
      <p class="kicker">画板 / 结构化题卡</p>
      <h2>自动形式化</h2>
    </div>
    <button class="close" type="button" aria-label="关闭形式化" onclick={() => { cancelAnalysis(); onclose() }}>×</button>
  </header>

  <Tabs bind:value={tab}>
    <TabsList class="formal-tabs" aria-label="题卡视图">
      <TabsTab value="draft">校对草稿</TabsTab>
      <TabsTab value="saved">本机题卡 <span class="count">{saved.length}</span></TabsTab>
    </TabsList>

    <TabsPanel value="draft" class="pane">
      {#if crop}
        <section class="source">
          <div class="section-title"><strong>来源选区</strong><span>只处理此图</span></div>
          <img src={crop} alt="将进行形式化的画布选区" />
        </section>
        <details class="provider">
          <summary>视觉模型识别所选区域</summary>
          <p class="hint">打开模型服务不会自动上传。下方按钮只发送这张选区图到你指定的服务；密钥仅保留在当前面板。</p>
          <form onsubmit={runVision}>
            <label>API 地址 <input type="url" autocomplete="off" bind:value={base} required /></label>
            <label>视觉模型 <input bind:value={model} maxlength="160" placeholder="输入支持图像的模型 ID" required /></label>
            <label>API Key <input type="password" autocomplete="off" bind:value={apiKey} required /></label>
            {#if busy}
              <button type="button" onclick={() => { cancelAnalysis(); status = '已取消识别。' }}>取消识别</button>
            {:else}
              <button type="submit" class="primary" disabled={!host}>发送选区{host ? `到 ${host}` : ''}</button>
            {/if}
          </form>
        </details>
      {/if}

      <details class="provider local-form">
        <summary>从板书文字提取（本地）</summary>
        <p class="hint">可粘贴题干；本地规则支持含两条直角边的勾股题，不识别图片中文字。</p>
        <label>待提取题干 <textarea rows="2" bind:value={transcript} maxlength="1600" placeholder="粘贴题干…"></textarea></label>
        <div class="actions">
          <button type="button" disabled={!transcript.trim()} onclick={() => recognizeText(transcript)}>提取文字</button>
          {#if !crop && !revision}<button type="button" onclick={tryExample}>试用示例</button>{/if}
        </div>
      </details>

      {#if !crop && !draft.question}<p class="hint">先用画布的矩形选区框出板书，或展开上方示例试用。</p>{/if}
      <form class="editor" onsubmit={(event) => { event.preventDefault(); void saveCard() }} oninput={() => { dirty = true }}>
        <div class="section-title"><strong>题卡内容</strong><span>{draft.provenance}</span></div>
        <label>标题 <input bind:value={draft.title} maxlength="80" placeholder="例：直角三角形" /></label>
        <label>题干 <textarea rows="3" bind:value={draft.question} maxlength="1600" placeholder="确认题干，必要时手动补充…" required></textarea></label>
        <label>已知条件 <textarea rows="2" bind:value={draft.givens} maxlength="1600"></textarea></label>
        <label>所求 <input bind:value={draft.target} maxlength="500" /></label>
        <details>
          <summary>答案与解析</summary>
          <label>答案 <input bind:value={draft.answer} maxlength="500" /></label>
          <label>解析 <textarea rows="2" bind:value={draft.reasoning} maxlength="1600"></textarea></label>
        </details>
        <details open={!!draft.triangle}>
          <summary>重绘直角三角形</summary>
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
              <svg class="diagram" viewBox={`0 0 ${diagramSize.width} ${diagramSize.height}`} role="img" aria-label="按题卡数据重绘的直角三角形">
                <polygon points={layout.points} fill="var(--formal-fill, #eff5ff)" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
                <polyline points={layout.angle} fill="none" stroke="currentColor" stroke-width="1.2" />
                {#each triangleLabels(drawing, layout) as item}
                  <text x={item.x} y={item.y} text-anchor={item.align} dominant-baseline={item.baseline}>{item.label}</text>
                {/each}
              </svg>
              {#if !layout.actualRatio || drawing.rise === null || drawing.run === null}<p class="hint">示意图，未按实际比例。</p>{/if}
              {#if oninsert}<button type="button" class="insert" onclick={insertDiagram}>将重绘图插入画布</button>{/if}
            {/if}
            <button class="quiet" type="button" onclick={() => { draft.triangle = null; dirty = true }}>移除配图</button>
          {:else}
            <button type="button" onclick={() => { draft.triangle = { corner: 'C', vertical: 'A', horizontal: 'B', rise: null, run: null }; dirty = true }}>添加配图</button>
          {/if}
        </details>
        {#if revision && !dirty && variant(draft)}
          <button type="button" onclick={makeVariant}>生成同类题</button>
        {/if}
        <button class="primary save" type="submit" disabled={!draft.question.trim() || busy}>{revision ? '保存修改' : '确认并保存题卡'}</button>
      </form>
    </TabsPanel>

    <TabsPanel value="saved" class="pane">
      <div class="section-title"><strong>已确认的题卡</strong><span>仅此浏览器</span></div>
      {#if saved.length === 0}
        <p class="hint">已保存的题卡和来源选区会出现在这里。</p>
        <button type="button" onclick={() => tab = 'draft'}>打开校对草稿</button>
        {#if !crop}<button type="button" onclick={tryExample}>试用示例</button>{/if}
      {/if}
      {#each saved as card (card.id)}
        <article class="saved-card">
          <button type="button" class="card-button" onclick={() => loadCard(card)}>
            {#if card.image}<img src={card.image} alt="" />{/if}
            <span class="saved-title"><strong>{card.draft.title}</strong><small>{card.draft.question}</small></span>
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
  .kicker { margin: 0 0 6px; font-size: 10px; font-weight: 650; letter-spacing: .08em; color: var(--muted); }
  h2 { font-size: 20px; line-height: 1.2; margin: 0; }
  .workspace :global(.formal-tabs) { display: flex; gap: 5px; padding: 6px 10px; border-bottom: 1px solid var(--line); }
  .workspace :global(.formal-tabs button) { color: var(--muted); background: transparent; border-color: transparent; }
  .workspace :global(.formal-tabs button[aria-selected="true"]) { color: #224ca9; border-color: #dce6f8; background: #eff5ff; font-weight: 700; }
  .workspace :global(.pane) { padding: 13px 14px 16px; }
  .workspace button, .workspace input, .workspace textarea { font: inherit; }
  .workspace button { border: 1px solid var(--line); background: #fff; color: inherit; border-radius: 6px; padding: 6px 9px; margin: 0; min-height: 30px; cursor: pointer; overflow-wrap: anywhere; }
  .workspace button:hover:not(:disabled) { background: #f0f5ff; }
  .workspace button:disabled { opacity: .55; cursor: not-allowed; }
  .workspace button:focus-visible, .workspace input:focus-visible, .workspace textarea:focus-visible, summary:focus-visible { outline: 2px solid #2d65d3; outline-offset: 2px; }
  .workspace .close { width: 32px; min-width: 32px; height: 32px; font-size: 21px; line-height: 1; padding: 0; }
  .workspace .primary { color: white; border-color: #245bbb; background: #245bbb; font-weight: 650; }
  .workspace .primary:hover:not(:disabled) { background: #194991; }
  .workspace .quiet { color: var(--muted); background: transparent; border-color: transparent; }
  .workspace .count { color: #536784; font-variant-numeric: tabular-nums; }
  .editor { border-top: 1px solid var(--line); margin-top: 13px; padding-top: 12px; }
  .source { border: 1px solid var(--line); border-radius: 8px; padding: 10px; background: #f7f9fc; margin-bottom: 12px; }
  .source img { display: block; max-width: 100%; width: 100%; max-height: 145px; object-fit: contain; margin: 8px auto 0; background: white; border-radius: 3px; }
  .section-title { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .section-title span, .hint { color: var(--muted); font-size: 11px; }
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
