<script lang="ts">
  import { Button } from '@ui-sdk/svelte/button'
  import { Toolbar, ToolbarButton, ToolbarGroup } from '@ui-sdk/svelte/toolbar'
  import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@ui-sdk/svelte/dialog'
  import { ArrowDownToLine, ArrowRight, BookOpen, Brush, Check, ChevronDown, Clipboard, Crop, Eraser, FileImage, FilePlus, FlipHorizontal2, FlipVertical2, FolderOpen, Hand, Image, Minus, PaintBucket, Pencil, Pipette, Plus, Redo2, RotateCcw, RotateCw, ScanLine, Scissors, Square, SquareDashed, Triangle, Type, Undo2, Circle, ZoomIn, Copy, Settings2, X } from '@lucide/svelte'
  import PaintCanvas from './lib/paint/PaintCanvas.svelte'
  import Formalize from './lib/formalize/Formalize.svelte'
  import FieldSelect from './lib/ui/FieldSelect.svelte'
  import ProviderSettings from './lib/providers/ProviderSettings.svelte'
  import { defaultVision, readProviders, writeProviders, type ProviderState } from './lib/providers/settings'
  import type { CropEvidence } from './lib/formalize/scene'
  import type { PaintApi, PaintState, Tool } from './lib/paint/types'

  const toolGroups = [
    { label: '绘制', items: [
      { id: 'pencil', label: '铅笔', shortcut: 'P', icon: Pencil },
      { id: 'brush', label: '画笔', shortcut: 'B', icon: Brush },
      { id: 'eraser', label: '橡皮擦', shortcut: 'E', icon: Eraser },
      { id: 'fill', label: '填充', shortcut: 'F', icon: PaintBucket },
      { id: 'picker', label: '吸管', shortcut: 'I', icon: Pipette },
      { id: 'text', label: '文字', shortcut: 'T', icon: Type },
    ]},
    { label: '形状', items: [
      { id: 'line', label: '直线', shortcut: 'L', icon: Minus },
      { id: 'rect', label: '矩形', shortcut: 'R', icon: Square },
      { id: 'ellipse', label: '椭圆', shortcut: 'O', icon: Circle },
      { id: 'triangle', label: '三角形', shortcut: '', icon: Triangle },
      { id: 'arrow', label: '箭头', shortcut: '', icon: ArrowRight },
    ]},
    { label: '选区', items: [
      { id: 'select', label: '矩形选区', shortcut: 'S', icon: SquareDashed },
    ]},
    { label: '平移画布', items: [
      { id: 'pan', label: '平移画布', shortcut: 'H', icon: Hand },
    ]},
  ] as const
  const colors = ['#182334','#667084','#ffffff','#ca304a','#ee6a34','#f4aa33','#1f985e','#259ea8','#3158da','#7754ca']
  const strokeWidths = [1,2,4,6,8,12,18,28,48].map(value=>({value,label:value+' px'}))
  const zooms = [0.125, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]
  const prefKey='webpaint:preferences:1'
  function loadPrefs() {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(prefKey) ?? 'null')
      if (raw && typeof raw==='object') return raw as Record<string,unknown>
    } catch {}
    return {}
  }
  const prefs=loadPrefs()
  const savedTool=toolGroups.flatMap(group=>[...group.items]).find(item=>item.id===prefs.tool)?.id
  const savedZoom=typeof prefs.zoom==='number' && Number.isFinite(prefs.zoom) ? Math.min(4,Math.max(.125,prefs.zoom)) : undefined
  const savedColor=(value:unknown)=>typeof value==='string' && /^#[a-f\d]{6}$/i.test(value) ? value : undefined
  let paint: PaintApi | undefined = $state()
  let info = $state<PaintState>({ready:false,width: 960, height: 600, canUndo: false, canRedo: false, selection: null})
  let tool = $state<Tool>(savedTool ?? 'brush')
  let foreground = $state(savedColor(prefs.foreground) ?? '#182334')
  let background = $state(savedColor(prefs.background) ?? '#ffffff')
  let editColor = $state<'foreground'|'background'>('foreground')
  let size = $state(strokeWidths.some(option=>option.value===prefs.size) ? Number(prefs.size) : 4)
  let filled = $state(prefs.filled===true)
  let zoom = $state(savedZoom ?? 1)
  let fileInput: HTMLInputElement
  let drawingInput: HTMLInputElement
  let fileLabel = $state(typeof prefs.fileLabel==='string' ? prefs.fileLabel.slice(0,180) : '未命名')
  let importOnCanvas = false
  let dirty = $state(prefs.dirty===true)
  let notice = $state('')
  let noticeTimer: ReturnType<typeof setTimeout>
  let side = $state(false)
  let suggestSelection = $state(false)
  let source = $state('')
  let sourceText = $state('')
  let sourceEvidence=$state<CropEvidence>()
  let providerSettings=$state(readProviders())
  let vision=$derived(defaultVision(providerSettings))
  let providerDialog=$state(false)

  function saveProviders(next:ProviderState){
    providerSettings=next
    try {writeProviders(next);return true} catch {notify('无法保存模型设置。');return false}
  }
  let panelVersion = $state(0)
  const scaleLimit = 4096
  let dialog = $state<'new'|'resize'|null>(null)
  let showingDialog = $state(false)
  let targetWidth = $state(960)
  let targetHeight = $state(600)
  let scalePixels = $state(true)
  const dimensionLimit = $derived(dialog === 'resize' && scalePixels ? scaleLimit : undefined)

  $effect(()=>{
    if(!info.ready)return
    const preference={tool,foreground,background,size,filled,zoom,fileLabel,dirty}
    try {localStorage.setItem(prefKey,JSON.stringify(preference))} catch {}
  })

  function notify(message: string) {
    notice = message
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => notice = '', 2900)
  }
  function modified(next: PaintState) {
    if (next.canUndo) dirty = true
    info = next
  }
  function setColor(value: string) {
    if (editColor === 'foreground') foreground = value
    else background = value
  }
  function advanceZoom(step: number) {
    const i = zooms.findIndex(value => value === zoom)
    const next = i < 0 ? (step < 0 ? [...zooms].reverse().find(value => value < zoom) : zooms.find(value => value > zoom)) : zooms[i + step]
    if (next !== undefined) zoom = next
  }
  function fit() {
    const space = document.querySelector('.surface')?.getBoundingClientRect()
    if (!space) return
    zoom = Math.max(.125, Math.min(1, Math.floor(Math.min((space.width-38)/info.width,(space.height-36)/info.height)*100)/100))
  }
  $effect(() => {
    if (paint && savedZoom===undefined && window.matchMedia('(max-width: 760px)').matches) requestAnimationFrame(fit)
  })
  function dismissMenu(e: MouseEvent) {
    if ((e.target as Element | null)?.closest('button')) (e.currentTarget as HTMLElement).closest('details')?.removeAttribute('open')
  }
  function openFile(layer = false) { importOnCanvas = layer; fileInput.click() }
  async function importBlob(file: File|Blob, layer = false) {
    try {
      if (!(await paint?.importFile(file, layer))) return
      if (!layer) { fileLabel = (file instanceof File ? file.name : '粘贴图片').replace(/\.[^.]+$/, ''); dirty = false; requestAnimationFrame(fit) }
      notify(layer ? '已插入图片' : '已打开图片')
    } catch { notify('无法打开这张图片，请使用 PNG、JPEG、WebP 或 BMP。') }
  }
  async function importDrawing(file:File) {
    try {
      if (!paint || !await paint.importDrawingFile(file)) return
      tool = 'select'
      suggestSelection = false
      notify('已导入绘图，可拖动选区调整位置。')
    } catch (error) {
      notify(error instanceof Error ? error.message : '无法导入绘图 JSON。')
    }
  }
  function dragCanvas(event:DragEvent) {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
  }
  function dropCanvas(event:DragEvent) {
    const transfer=event.dataTransfer
    if(!transfer?.files.length)return
    event.preventDefault()
    if (transfer.files.length!==1) { notify('一次只能导入一个文件。'); return }
    const file=transfer.files[0]
    if (/\.json$/i.test(file.name)||file.type==='application/json') void importDrawing(file)
    else void importBlob(file,true)
  }
  async function insertDiagram(image: Blob) {
    if (!paint) throw new Error('画布尚未就绪。')
    if (!(await paint.insertDiagram(image))) throw new Error('画布已更换，未插入图片。')
    tool = 'select'
    requestAnimationFrame(fit)
    notify('已插入图片，原图保留在左侧。')
  }
  function download(url:string,filename:string) {
    const link=document.createElement('a')
    link.href=url
    link.download=filename
    link.click()
    notify('已下载 '+filename)
  }
  async function exportFile(type = 'image/png') {
    try {
      const blob = await paint?.exportImage(type)
      if (!blob) return
      const href = URL.createObjectURL(blob)
      const name=(fileLabel || 'WebPaint')+'.'+({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[blob.type]??'png')
      download(href,name)
      setTimeout(() => URL.revokeObjectURL(href), 2000)
      dirty = false
    } catch (error) { notify(error instanceof Error && error.message ? error.message : '导出失败，请重试。') }
  }
  function exportSelection() {
    const image=paint?.selectionPNG()
    if(image)download(image,(fileLabel||'WebPaint')+'-选区.png')
  }
  function startFormalize() {
    if (!info.selection) {
      tool = 'select'
      suggestSelection = true
      notify('拖动框选要识别的内容。')
      return
    }
    const crop = paint?.selectionPNG()
    if (!crop) return
    source = crop
    const {width,height}=info.selection
    const notes=paint?.selectionNotes()??[]
    sourceText=notes.map(note=>note.text).join('\n')
    sourceEvidence={width,height,notes}
    suggestSelection = false
    side = true
    panelVersion++
    requestAnimationFrame(() => { if ((document.querySelector('.surface')?.clientWidth ?? Infinity) < info.width*zoom+38) fit() })
  }
  function openCards() { source = ''; sourceText = ''; sourceEvidence=undefined; side = true; panelVersion++ }
  function demo() {
    if (dirty && !confirm('用示例替换当前画布？未导出的内容将丢失。')) return
    paint?.loadExample()
    fileLabel = '勾股定理示例'
    dirty = false
    tool = 'select'
    suggestSelection = true
    requestAnimationFrame(fit)
    notify('框住示例，再点「选区识别」。')
  }
  function openImageDialog(mode: 'new'|'resize') {
    targetWidth = mode === 'new' ? 960 : info.width
    targetHeight = mode === 'new' ? 600 : info.height
    scalePixels = Math.max(targetWidth,targetHeight) <= scaleLimit
    dialog = mode
    showingDialog = true
  }
  function dismissDialog() {
    showingDialog = false
    dialog = null
  }
  function applyDialog(event: SubmitEvent) {
    event.preventDefault()
    if (!paint || !dialog || !Number.isSafeInteger(targetWidth) || !Number.isSafeInteger(targetHeight) || Math.min(targetWidth,targetHeight)<1) return
    if (dimensionLimit !== undefined && Math.max(targetWidth,targetHeight)>dimensionLimit) return
    try {
      if (dialog === 'new') {
        paint.newImage(targetWidth,targetHeight)
        fileLabel = '未命名'
        dirty = false
      } else paint.resize(targetWidth,targetHeight,scalePixels)
      dismissDialog()
      requestAnimationFrame(fit)
    } catch (error) {
      notify(error instanceof Error && error.message ? error.message : '无法调整画布尺寸。')
    }
  }
  function textControl(target: EventTarget | null) {
    return target instanceof HTMLElement &&
      (target.matches('input,textarea,select') || target.isContentEditable)
  }
  function pickTool(next:Tool) {
    if(next==='select'&&tool==='select')paint?.clearSelection()
    tool=next
  }
  function keyboard(e: KeyboardEvent) {
    if (!info.ready || showingDialog || providerDialog || textControl(e.target) || e.defaultPrevented) return
    const key = e.key.toLowerCase()
    if (e.ctrlKey || e.metaKey) {
      if (key === 'z') { e.preventDefault(); if (e.shiftKey) paint?.redo(); else paint?.undo() }
      else if (key === 'y') { e.preventDefault(); paint?.redo() }
      else if (key === 's') { e.preventDefault(); void exportFile() }
      else if (key === 'o') { e.preventDefault(); openFile() }
      else if (key === 'a' && !side) { e.preventDefault(); tool = 'select'; paint?.selectAll() }
      else if (key === 'v' && !e.shiftKey && !e.altKey && !side && paint?.pasteLocal(true)) {
        e.preventDefault()
      }
      else if ((key === 'c' || key === 'x') && info.selection && !side && (e.target instanceof HTMLCanvasElement || !window.getSelection()?.toString())) { e.preventDefault(); void (key === 'x' ? paint?.cut() : paint?.copy()) }
      return
    }
    if (e.altKey) return
    if (key === 'escape') {
      if (side) side = false
      else { paint?.clearSelection(); suggestSelection = false }
    }
    if ((key === 'delete' || key === 'backspace') && info.selection && !side) { e.preventDefault(); paint?.deleteSelection() }
    if (key === '-' || key === '+') advanceZoom(key === '-' ? -1 : 1)
    const next = toolGroups.flatMap(g => [...g.items]).find(item => item.shortcut && item.shortcut.toLowerCase() === key)
    if (next && !side) pickTool(next.id)
  }
  async function onPaste(e: ClipboardEvent) {
    if (!info.ready || !paint || e.defaultPrevented || textControl(e.target) || showingDialog || providerDialog || side) return
    const data = e.clipboardData
    const file = [...(data?.files ?? [])].find(item => item.type.startsWith('image/'))
      ?? [...(data?.items ?? [])].find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile()
    if (file) {
      e.preventDefault()
      try { await paint.pasteImage(file,e.isTrusted) }
      catch { notify('无法粘贴这张图片。') }
    } else if (!data?.types.length && paint.pasteLocal()) {
      e.preventDefault()
    }
  }
  async function pasteFromToolbar() {
    try {
      if (await paint?.paste()===false) notify('剪贴板里没有可粘贴的图片。')
    } catch {notify('无法粘贴这张图片。')}
  }
  function shownTool() { return toolGroups.flatMap(g => [...g.items]).find(item => item.id === tool)?.label ?? '画笔' }
</script>

<svelte:window onkeydown={keyboard} onpaste={onPaste} />
<input class="sr-only" aria-label="打开本地图片文件" type="file" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif" bind:this={fileInput} onchange={() => { const chosen = fileInput.files?.[0]; if (chosen) void importBlob(chosen, importOnCanvas); fileInput.value = '' }} />
<input class="sr-only" aria-label="打开本地绘图 JSON" type="file" accept=".json,application/json" bind:this={drawingInput}
  onchange={() => { const chosen=drawingInput.files?.[0]; if(chosen)void importDrawing(chosen); drawingInput.value='' }} />

<div class="app" inert={!info.ready} aria-busy={!info.ready}>
  <header class="topbar">
    <div class="identity">
      <img src="./webpaint.svg" alt="" width="32" height="32" />
      <strong>WebPaint</strong>
      <span class="doc-divider"></span>
      <span class="file-name" title={fileLabel}>{fileLabel}{#if dirty}<i aria-label="未导出"></i>{/if}</span>
    </div>
    <nav class="top-actions" aria-label="文档与卡片">
      <details class="menu">
        <summary>文件 <ChevronDown size={14}/></summary>
        <div class="menu-body" onclick={dismissMenu} role="presentation">
          <Button onclick={() => openImageDialog('new')}><FilePlus size={16}/> 新建</Button>
          <Button onclick={() => openFile()}><FolderOpen size={16}/> 打开图片 <small>Ctrl O</small></Button>
          <Button onclick={() => openFile(true)}><Image size={16}/> 插入图片到画布</Button>
          <Button onclick={() => drawingInput.click()}>导入绘图 JSON</Button>
          <hr />
          <Button onclick={() => exportFile('image/png')}><ArrowDownToLine size={16}/> 下载 PNG</Button>
          <Button disabled={!info.selection} onclick={exportSelection}>下载选区 PNG</Button>
          <Button onclick={() => exportFile('image/jpeg')}>下载 JPEG</Button>
          <Button onclick={() => exportFile('image/webp')}>下载 WebP</Button>
        </div>
      </details>
      <details class="menu">
        <summary>图像 <ChevronDown size={14}/></summary>
        <div class="menu-body" onclick={dismissMenu} role="presentation">
          <Button onclick={() => openImageDialog('resize')}><FileImage size={16}/> 调整大小</Button>
          <Button disabled={!info.selection} onclick={() => paint?.crop()}><Crop size={16}/> 裁剪到选区</Button>
          <hr />
          <Button onclick={() => paint?.rotate(90)}><RotateCw size={16}/> 顺时针旋转 90°</Button>
          <Button onclick={() => paint?.rotate(-90)}><RotateCcw size={16}/> 逆时针旋转 90°</Button>
          <Button onclick={() => paint?.flip('horizontal')}><FlipHorizontal2 size={16}/> 水平翻转</Button>
          <Button onclick={() => paint?.flip('vertical')}><FlipVertical2 size={16}/> 垂直翻转</Button>
        </div>
      </details>
      <Button class="plain action-library" aria-label="卡片" onclick={openCards} title="卡片"><BookOpen size={17}/><span>卡片</span></Button>
      <Button class="plain icon-action" aria-label="打开模型设置" title="模型设置" onclick={() => providerDialog=true}><Settings2 size={17}/></Button>
      <Button class="primary formalize-button" onclick={startFormalize}><ScanLine size={17}/><span>选区识别</span></Button>
    </nav>
  </header>

  <Toolbar class="ribbon" aria-label="画图工具">
    <ToolbarGroup class="tool-group" aria-label="编辑历史">
      <div class="tool-row">
        <ToolbarButton class="icon" aria-label="撤销" title="撤销 (Ctrl Z)" disabled={!info.canUndo} onclick={() => paint?.undo()}><Undo2 size={18}/></ToolbarButton>
        <ToolbarButton class="icon" aria-label="重做" title="重做 (Ctrl Shift Z)" disabled={!info.canRedo} onclick={() => paint?.redo()}><Redo2 size={18}/></ToolbarButton>
      </div>
      <span class="ribbon-caption">历史</span>
    </ToolbarGroup>
    {#each toolGroups as group (group.label)}
      <ToolbarGroup class="tool-group" aria-label={group.label}>
        <div class="tool-row">
          {#each group.items as item (item.id)}
            {@const Icon = item.icon}
            <ToolbarButton class={'icon ' + (tool === item.id ? 'selected' : '')} aria-label={item.label} aria-pressed={tool === item.id} title={item.label + (item.shortcut ? ' ('+item.shortcut+')' : '')} onclick={() => pickTool(item.id)}><Icon size={18} strokeWidth={1.75}/></ToolbarButton>
          {/each}
          {#if group.label === '选区'}
            <ToolbarButton class="icon" aria-label="复制选区" title="复制选区" disabled={!info.selection} onclick={() => paint?.copy()}><Copy size={17}/></ToolbarButton>
            <ToolbarButton class="icon" aria-label="剪切选区" title="剪切选区" disabled={!info.selection} onclick={() => paint?.cut()}><Scissors size={17}/></ToolbarButton>
            <ToolbarButton class="icon" aria-label="粘贴" title="粘贴" onclick={pasteFromToolbar}><Clipboard size={17}/></ToolbarButton>
          {/if}
        </div>
        <span class="ribbon-caption">{group.label}</span>
      </ToolbarGroup>
    {/each}
    <ToolbarGroup class="tool-group stroke-group" aria-label="描边">
      <div class="tool-row">
        <FieldSelect label="笔宽" options={strokeWidths} bind:value={size} compact />
        <ToolbarButton class={'icon fill-option '+(filled?'selected':'')} aria-label="填充形状" aria-pressed={filled} title="填充形状" onclick={() => filled=!filled}><Square size={16} fill={filled?'currentColor':'none'}/></ToolbarButton>
      </div>
      <span class="ribbon-caption">描边</span>
    </ToolbarGroup>
    <ToolbarGroup class="tool-group palette-group" aria-label="颜色">
      <div class="tool-row">
        <div class="paired">
          <ToolbarButton class={'color-current primary-color '+(editColor==='foreground'?'is-editing':'')} style={'--color:'+foreground} aria-label="选择前景色" title="前景色" onclick={() => editColor='foreground'} />
          <ToolbarButton class={'color-current secondary-color '+(editColor==='background'?'is-editing':'')} style={'--color:'+background} aria-label="选择背景色" title="背景色" onclick={() => editColor='background'} />
        </div>
        <div class="swatches">
          {#each colors as color (color)}
            <ToolbarButton class="swatch" style={'--color:'+color} title={color} aria-label={'选择颜色 '+color} onclick={() => setColor(color)} />
          {/each}
        </div>
        <input class="custom-color" type="color" aria-label="自定义颜色" title="自定义颜色" value={editColor==='foreground'?foreground:background} oninput={(event) => setColor(event.currentTarget.value)}/>
      </div>
      <span class="ribbon-caption">颜色</span>
    </ToolbarGroup>
  </Toolbar>

  <main class="editor-shell" class:with-panel={side}>
    <div class="surface" role="region" aria-label="绘图工作区" ondragover={dragCanvas} ondrop={dropCanvas}>
      {#if suggestSelection && !info.selection}<div class="selection-guide"><SquareDashed size={17}/> 拖动框选文字和图形。 <Button aria-label="关闭提示" class="icon" onclick={() => suggestSelection=false}><X size={15}/></Button></div>{/if}
      <div class="canvas-holder">
        <PaintCanvas bind:this={paint} {tool} {foreground} {background} {size} {filled} {zoom} onchange={modified} onpick={setColor} onerror={notify} onpaste={() => tool='select'} />
      </div>
    </div>
    {#if side}
      <aside class="panel" aria-label="卡片工作区">
        {#key panelVersion}
          <Formalize image={source} {sourceText} evidence={sourceEvidence} provider={vision} onsettings={() => providerDialog=true} onclose={() => side=false} oninsert={insertDiagram} />
        {/key}
      </aside>
    {/if}
  </main>

  <footer class="statusbar">
    <div class="status-left">
      <span class="current-tool" title={tool === 'pan' ? '拖到边缘可扩展画布' : tool==='select' ? '拖选区内或用方向键可移动，按住 Shift 拖动可重新框选' : undefined}>{#if tool === 'pan'}<Hand size={13}/>{:else}<Pencil size={13}/>{/if} {shownTool()}</span>
      <span class="status-sep"></span>
      <span>{info.width} × {info.height} px</span>
      {#if info.selection}<span class="selection-status">选区 {info.selection.width} × {info.selection.height}</span>{/if}
      <Button class="demo-button" onclick={demo}><Triangle size={13}/> 载入示例</Button>
    </div>
    <div class="status-right">
      <Button class="mini" aria-label="缩小" onclick={() => advanceZoom(-1)}><Minus size={16}/></Button>
      <input class="zoom" type="range" aria-label="画布缩放比例" min="12" max="300" value={Math.round(zoom*100)} oninput={(e) => zoom=Number(e.currentTarget.value)/100}/>
      <Button class="mini" aria-label="放大" onclick={() => advanceZoom(1)}><Plus size={16}/></Button>
      <span class="percent">{Math.round(zoom*100)}%</span>
      <Button class="mini fit" aria-label="适应视口" title="适应视口" onclick={fit}><ZoomIn size={15}/></Button>
    </div>
  </footer>
</div>

{#if notice}<div class="notice" role="status"><Check size={16}/>{notice}</div>{/if}
<Dialog bind:open={showingDialog} onOpenChange={(open) => { if (!open) dismissDialog() }}>
  <DialogBackdrop class="dialog-backdrop" />
  <DialogContent class="dialog-card">
    <header class="dialog-head">
      <DialogTitle class="dialog-title">{dialog === 'new' ? '新建画布' : '调整图像大小'}</DialogTitle>
      <DialogClose class="icon" aria-label="关闭"><X size={18}/></DialogClose>
    </header>
    <DialogDescription class="dialog-description">{dialog === 'new' && dirty ? '新建会替换未导出的画布。' : '单位：像素。'}</DialogDescription>
    <form class="dialog-form" onsubmit={applyDialog}>
      <div class="dimensions"><label>宽度<input type="number" min="1" max={dimensionLimit} required bind:value={targetWidth}/></label><label>高度<input type="number" min="1" max={dimensionLimit} required bind:value={targetHeight}/></label></div>
      {#if dialog === 'resize'}<label class="checkbox"><input type="checkbox" bind:checked={scalePixels}/> 缩放现有像素</label>{/if}
      <footer><DialogClose class="plain">取消</DialogClose><Button class="primary" type="submit">确定</Button></footer>
    </form>
  </DialogContent>
</Dialog>

<Dialog bind:open={providerDialog}>
  <DialogBackdrop class="dialog-backdrop" />
  <DialogContent class="dialog-card provider-dialog">
    <header class="dialog-head">
      <DialogTitle class="dialog-title">模型设置</DialogTitle>
      <DialogClose class="plain icon-action" aria-label="关闭模型设置"><X size={18}/></DialogClose>
    </header>
    <ProviderSettings settings={providerSettings} onchange={saveProviders}/>
  </DialogContent>
</Dialog>
