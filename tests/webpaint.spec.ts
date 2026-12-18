import { test, expect, type Page } from '@playwright/test'

async function drag(page: Page, start: [number, number], end: [number, number]) {
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const box = await page.getByLabel('画布工具', { exact: true }).boundingBox()
  if (!box) throw new Error('canvas not visible')
  await page.mouse.move(box.x+box.width*start[0],box.y+box.height*start[1])
  await page.mouse.down()
  await page.mouse.move(box.x+box.width*end[0],box.y+box.height*end[1],{ steps:10 })
  await page.mouse.up()
}
async function useExample(page: Page, offline = false) {
  await page.getByRole('button',{name:'载入示例'}).click()
  await page.getByText('勾股定理示例',{exact:true}).waitFor()
  await page.getByLabel('画布工具',{exact:true}).focus()
  await page.keyboard.press('Control+a')
  await expect(page.locator('.selection-status')).toHaveText('选区 960 × 600')
  await page.getByRole('button',{name:'选区识别'}).click()
  await expect(page.getByAltText('画布选区')).toBeVisible()
  if(offline){
    await page.getByRole('tab',{name:/已保存/}).click()
    await page.getByRole('button',{name:'试用示例'}).click()
  }
}

test('brush commits pixel changes, undo restores, redo and download', async ({page}) => {
  const errors:string[]=[]
  page.on('pageerror', x => errors.push(x.message))
  await page.goto('/')
  const pixels = () => page.getByLabel('画布内容',{exact:true}).evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
  const before = await pixels()
  await drag(page,[.15,.22],[.4,.35])
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeEnabled()
  const drawn = await pixels()
  expect(drawn).not.toBe(before)
  await page.getByRole('button',{name:'撤销',exact:true}).click()
  expect(await pixels()).toBe(before)
  await page.getByRole('button',{name:'重做',exact:true}).click()
  expect(await pixels()).toBe(drawn)
  await page.getByText('文件',{exact:true}).click()
  const promised = page.waitForEvent('download')
  await page.getByRole('button',{name:'下载 PNG'}).click()
  expect((await promised).suggestedFilename()).toMatch(/\.png$/)
  expect(errors).toEqual([])
})

test('typed example is locally formalized, redraws and persists its card', async ({page}) => {
  await page.goto('/')
  await useExample(page,true)
  await expect(page.getByRole('img',{name:'直角三角形配图'})).toBeVisible()
  await expect(page.getByLabel('答案',{exact:true})).toHaveValue('AB = 10')
  await page.getByRole('button',{name:'保存卡片'}).click()
  await expect(page.getByRole('status').filter({hasText:'卡片已保存'})).toBeVisible()
  const art = page.getByLabel('画布内容',{exact:true})
  const left = () => art.evaluate((canvas:HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(0,0,960,600).data.reduce((sum,byte,i)=>(sum+byte*(i%13+1))%2147483647,0))
  const before = await left()
  if (process.env.WEBPAINT_SHOTS) {
    await page.locator('.panel').evaluate(node => node.scrollTop=0)
    await page.screenshot({path:process.env.WEBPAINT_SHOTS + '/webpaint-desktop.png'})
  }
  await page.getByRole('button',{name:'插入画布'}).click()
  await expect(page.getByRole('status').filter({hasText:'已插入图片'})).toBeVisible()
  expect(await art.evaluate((canvas:HTMLCanvasElement)=>canvas.width)).toBe(1260)
  expect(await left()).toBe(before)
  await page.reload()
  await page.getByRole('button',{name:'卡片',exact:true}).click()
  await expect(page.getByText('直角三角形',{exact:true})).toBeVisible()
})

test('saved vision provider receives just the selected image and its known local text on explicit send', async ({page}) => {
  let posts=0, lists=0
  const headers={'access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type'}
  await page.route('https://vision.example/v1/models',async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers})
    lists++
    await route.fulfill({headers,json:{data:[
      {id:'plain-chat',input_modalities:['text']},
      {id:'mock-vision',input_modalities:['text','image']},
    ]}})
  })
  await page.route('https://vision.example/v1/chat/completions',async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers})
    posts++
    expect(route.request().headers().authorization).toBe('Bearer fixture-only')
    const body=route.request().postDataJSON()
    expect(body.model).toBe('mock-vision')
    expect(body.messages).toHaveLength(2)
    const [image,evidence]=body.messages[1].content
    expect(image.type).toBe('image_url')
    expect(image.image_url.url).toBe(await page.getByAltText('画布选区').getAttribute('src'))
    expect(evidence.type).toBe('text')
    const scene=JSON.parse(evidence.text)
    expect(scene.canvasText).toEqual([{text:'[1,4]',rect:expect.objectContaining({x:expect.any(Number),y:expect.any(Number)})}])
    const intervals=['[1,4]','[1,2]','[3,4]','[1,1]','[2,2]','[3,3]','[4,4]']
    const diagram={nodes:intervals.map((label,i)=>({id:`n${i}`,label,shape:'box',bounds:{x:30+(i%3)*260,y:40+i*130,width:150,height:85}})),
      edges:[[0,1],[0,2],[1,3],[1,4],[2,5],[2,6]].map(([a,b])=>({from:`n${a}`,to:`n${b}`,arrow:false}))}
    await route.fulfill({headers,json:{choices:[{message:{content:JSON.stringify({title:'区间树',transcription:intervals.join(' '),diagram})}}]}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'打开模型设置'}).click()
  await page.getByText('服务商名称',{exact:true}).locator('..').locator('input').fill('测试服务商')
  await page.getByText('API 地址',{exact:true}).locator('..').locator('input').fill('https://vision.example/v1')
  await page.getByText('API Key',{exact:true}).locator('..').locator('input').fill('fixture-only')
  await page.getByRole('button',{name:'保存服务商'}).click()
  await page.getByRole('button',{name:'获取模型'}).click()
  await expect(page.getByRole('checkbox',{name:'mock-vision 支持图片'})).toHaveAttribute('aria-checked','true')
  await expect(page.getByRole('checkbox',{name:'plain-chat 支持图片'})).toHaveAttribute('aria-checked','false')
  await page.getByRole('button',{name:'全选',exact:true}).click()
  await expect(page.getByRole('button',{name:'设 plain-chat 为默认模型'})).toBeDisabled()
  await page.getByRole('button',{name:'设 mock-vision 为默认模型'}).click()
  await page.getByRole('button',{name:'关闭模型设置'}).click()
  expect(lists).toBe(1)
  expect(posts).toBe(0)
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain('fixture-only')

  await page.reload()
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const art=page.getByLabel('画布工具',{exact:true})
  await page.keyboard.press('t')
  await art.click({position:{x:140,y:140}})
  await page.getByRole('textbox',{name:'画布文字'}).fill('[1,4]')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.press('t')
  await art.click({position:{x:400,y:300}})
  await page.getByRole('textbox',{name:'画布文字'}).fill('不要随选区发送')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.press('s')
  await drag(page,[100/960,100/600],[300/960,270/600])
  await page.getByRole('button',{name:'选区识别'}).click()
  await expect(page.getByLabel('题干',{exact:true})).toHaveCount(0)
  expect(posts).toBe(0)
  await page.getByRole('button',{name:/发送到 vision.example 并识别/}).click()
  await expect(page.getByText('7 节点 · 6 连线',{exact:true})).toBeVisible()
  await expect(page.getByLabel('题干',{exact:true})).toHaveCount(0)
  await page.getByText('编辑节点文字',{exact:true}).click()
  await page.getByLabel('节点 1',{exact:true}).fill('总区间')
  await expect(page.getByRole('img',{name:'识别结构预览'}).getByText('总区间',{exact:true})).toBeVisible()
  expect(posts).toBe(1)
})

test('phone layout keeps editing and formalization controls reachable', async ({page}) => {
  await page.setViewportSize({width:390,height:844})
  await page.goto('/')
  await expect(page.getByRole('button',{name:'选区识别'})).toBeVisible()
  await expect(page.getByRole('button',{name:'载入示例'})).toBeVisible()
  await expect(page.getByLabel('画布内容',{exact:true})).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390)
  await page.getByRole('button',{name:'卡片',exact:true}).click()
  await expect(page.getByRole('heading',{name:'卡片'})).toBeVisible()
  if (process.env.WEBPAINT_SHOTS) await page.screenshot({path:process.env.WEBPAINT_SHOTS + '/webpaint-phone.png'})
})

async function canvasPatch(page: Page, x: number, y: number, width = 1, height = 1) {
  return page.getByLabel('画布内容',{exact:true}).evaluate((canvas:HTMLCanvasElement, r) =>
    Array.from(canvas.getContext('2d')!.getImageData(...r).data), [x,y,width,height] as const)
}

async function copyBrushPatch(page: Page, modifier: 'Control' | 'Meta') {
  await drag(page,[.25,.25],[.255,.255])
  await page.keyboard.press('s')
  await drag(page,[.24,.23],[.27,.28])
  const source = await canvasPatch(page,230,138,28,30)
  expect(source.some(channel=>channel!==255)).toBe(true)
  await page.keyboard.press(modifier+'+c')
  return source
}

for (const modifier of ['Control','Meta'] as const) {
  test(modifier+' copies selected pixels to canvas origin even when clipboard access is denied', async ({page}) => {
    await page.addInitScript(() => {
      const reject = () => Promise.reject(new DOMException('Test denial','NotAllowedError'))
      Object.defineProperty(navigator,'clipboard',{value:{write:reject,read:reject}})
    })
    await page.goto('/')
    const source = await copyBrushPatch(page,modifier)
    const blank = await canvasPatch(page,0,0,28,30)
    expect(blank.every(channel=>channel===255)).toBe(true)
    await page.keyboard.press(modifier+'+v')
    expect(await canvasPatch(page,0,0,28,30)).toEqual(source)
    expect(await canvasPatch(page,230,138,28,30)).toEqual(source)
    await page.keyboard.press(modifier+'+z')
    expect(await canvasPatch(page,0,0,28,30)).toEqual(blank)
    expect(await canvasPatch(page,230,138,28,30)).toEqual(source)
    await page.getByRole('button',{name:'粘贴',exact:true}).click()
    expect(await canvasPatch(page,0,0,28,30)).toEqual(source)

    // The pasted area is selected at the origin, not at the old selection.
    await page.keyboard.press('Delete')
    expect(await canvasPatch(page,0,0,28,30)).toEqual(blank)
    expect(await canvasPatch(page,230,138,28,30)).toEqual(source)
  })
}

test('native clipboard uses its latest image and leaves text inputs alone', async ({page, context}) => {
  await context.grantPermissions(['clipboard-read','clipboard-write'])
  await page.goto('/')
  const source = await copyBrushPatch(page,'Control')
  await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.read()).some(item=>item.types.includes('image/png')))).toBe(true)
  await page.keyboard.press('Control+v')
  await expect.poll(() => canvasPatch(page,0,0,28,30)).toEqual(source)
  await page.keyboard.press('Control+z')

  await page.evaluate(async () => {
    const image=document.createElement('canvas')
    image.width=image.height=8
    const ctx=image.getContext('2d')!
    ctx.fillStyle='#ca304a'
    ctx.fillRect(0,0,8,8)
    await navigator.clipboard.write([new ClipboardItem({'image/png':new Promise<Blob>(resolve=>image.toBlob(blob=>resolve(blob!)))})])
  })
  await page.keyboard.press('Control+v')
  await expect.poll(() => canvasPatch(page,0,0)).toEqual([202,48,74,255])
  expect(await canvasPatch(page,8,8)).toEqual([255,255,255,255])

  await page.evaluate(() => navigator.clipboard.writeText('native text'))
  await page.keyboard.press('t')
  await drag(page,[.6,.65],[.6,.65])
  const field = page.getByRole('textbox',{name:'画布文字'})
  await field.focus()
  await page.keyboard.press('Control+v')
  await expect(field).toHaveValue('native text')
  expect(await canvasPatch(page,0,0)).toEqual([202,48,74,255])
})

test('fields use a single edge and keyboard focus stays visible', async ({page}) => {
  await page.goto('/')
  await useExample(page,true)
  const title = page.getByLabel('标题',{exact:true})
  const question = page.getByLabel('题干',{exact:true})
  const givens = page.getByLabel('已知条件',{exact:true})
  const focusStyle = (node: Element) => {
    const style = getComputedStyle(node)
    return {border: style.borderTopColor, outline: style.outlineColor,
      offset: style.outlineOffset, width: style.outlineWidth, shadow: style.boxShadow}
  }
  const resting = await givens.evaluate(focusStyle)
  await title.click()
  expect(await title.evaluate(focusStyle)).toMatchObject({
    border:'rgb(55, 111, 179)', outline:'rgba(0, 0, 0, 0)', offset:'0px'
  })
  await page.keyboard.press('Tab')
  await expect(question).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('编辑字段 1')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(givens).toBeFocused()
  expect(await givens.evaluate(focusStyle)).toMatchObject({
    border:'rgb(55, 111, 179)', outline:'rgba(0, 0, 0, 0)', offset:'0px'
  })
  expect(resting.border).not.toBe((await givens.evaluate(focusStyle)).border)
  expect((await givens.evaluate(focusStyle)).shadow).not.toBe('none')
  if (process.env.WEBPAINT_SHOTS) {
    await givens.screenshot({path:process.env.WEBPAINT_SHOTS + '/webpaint-field-focus.png'})
  }

  await page.emulateMedia({forcedColors:'active'})
  expect((await givens.evaluate(focusStyle)).outline).not.toBe('rgba(0, 0, 0, 0)')
  await page.emulateMedia({forcedColors:'none'})

  const close = page.getByRole('button',{name:'关闭卡片'})
  await close.focus()
  expect(await close.evaluate(focusStyle)).toMatchObject({
    outline:'rgb(55, 111, 179)', offset:'2px', width:'1px'
  })
})

async function selectedBrush(page: Page) {
  await page.goto('/')
  await drag(page,[.25,.25],[.255,.255])
  await page.keyboard.press('s')
  await drag(page,[.23,.23],[.29,.29])
  const overlay = page.getByLabel('画布工具',{exact:true})
  const box = (await overlay.boundingBox())!
  const at = (x: number, y: number) => ({x:box.x+x,y:box.y+y})
  return {overlay,at}
}

test('clicking inside a selection does not jump the preview to the grab point', async ({page}) => {
  const {overlay,at} = await selectedBrush(page)
  const preview = () => overlay.evaluate((c: HTMLCanvasElement) => c.toDataURL())
  const before = await preview()
  await page.mouse.move(at(242,152).x,at(242,152).y)
  await page.mouse.down()
  expect((await preview()) === before).toBe(true)
  await page.mouse.up()
  expect((await preview()) === before).toBe(true)
})

test('selection drop keeps its visible preview when release reports stale coordinates', async ({page}) => {
  const {overlay,at} = await selectedBrush(page)
  const source = await canvasPatch(page,242,152)
  const white = [255,255,255,255]
  expect(source).not.toEqual(white)
  await overlay.evaluate(node => {
    // Simulate a pointerup carrying the original coordinates despite recent pointermove events.
    node.addEventListener('pointerdown', down => {
      node.addEventListener('pointerup', up => {
        if (!up.isTrusted || up.pointerId !== down.pointerId) return
        up.stopImmediatePropagation()
        node.dispatchEvent(new PointerEvent('pointerup',{
          bubbles:true, pointerId:down.pointerId, pointerType:down.pointerType,
          clientX:down.clientX,clientY:down.clientY
        }))
      }, {capture:true,once:true})
    }, {once:true})
  })
  const from = at(242,152), to = at(442,312)
  await page.mouse.move(from.x,from.y)
  await page.mouse.down()
  await page.mouse.move(to.x,to.y,{steps:8})
  expect(await overlay.evaluate((c:HTMLCanvasElement) =>
    [...c.getContext('2d')!.getImageData(442,312,1,1).data])).toEqual(source)
  await page.mouse.up()
  expect(await canvasPatch(page,442,312)).toEqual(source)
  expect(await canvasPatch(page,242,152)).toEqual(white)
  await page.keyboard.press('Control+z')
  expect(await canvasPatch(page,242,152)).toEqual(source)
  expect(await canvasPatch(page,442,312)).toEqual(white)
})

test('dragging a zoomed selection to the edge keeps the moved pixels', async ({page}) => {
  const {overlay} = await selectedBrush(page)
  await page.getByRole('button',{name:'缩小',exact:true}).click()
  await expect(overlay).toHaveCSS('width','720px')
  const source = await canvasPatch(page,242,152)
  const white = [255,255,255,255]
  expect(source).not.toEqual(white)
  await drag(page,[242/960,152/600],[1.04,1.04])
  // The selection is 58×36 and the grabbed pixel is 22×14 from its top left.
  expect(await canvasPatch(page,924,578)).toEqual(source)
  expect(await canvasPatch(page,242,152)).toEqual(white)
})

test('cancelled selection drag does not overwrite pixels or the selection', async ({page}) => {
  const {overlay,at} = await selectedBrush(page)
  const source = await canvasPatch(page,242,152)
  const white = [255,255,255,255]
  expect(source).not.toEqual(white)
  await overlay.evaluate(node => {
    node.addEventListener('pointerdown', down => {
      node.addEventListener('pointermove', () => {
        node.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:down.pointerId}))
      }, {once:true})
    }, {once:true})
  })
  const from = at(242,152), to = at(442,312)
  await page.mouse.move(from.x,from.y)
  await page.mouse.down()
  await page.mouse.move(to.x,to.y)
  await page.mouse.up()
  expect(await canvasPatch(page,242,152)).toEqual(source)
  expect(await canvasPatch(page,442,312)).toEqual(white)
  // The original selection can still be dragged after a cancellation.
  await page.mouse.move(from.x,from.y)
  await page.mouse.down()
  await page.mouse.move(to.x,to.y,{steps:8})
  await page.mouse.up()
  expect(await canvasPatch(page,442,312)).toEqual(source)
})

test('text opens a native caret at the canvas click, resizes inline, and commits wrapped text', async ({page}) => {
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const image=page.getByLabel('画布工具',{exact:true})
  const box=(await image.boundingBox())!
  await page.keyboard.press('t')
  await page.mouse.click(box.x+120,box.y+155)
  const text=page.getByRole('textbox',{name:'画布文字'})
  await expect(text).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const before=(await text.boundingBox())!
  expect(Math.abs(before.x-(box.x+120))).toBeLessThan(2)
  expect(Math.abs(before.y-(box.y+155))).toBeLessThan(2)
  const grip=(await page.getByRole('button',{name:'调整文本框大小'}).boundingBox())!
  await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2)
  await page.mouse.down()
  await page.mouse.move(grip.x+grip.width/2-100,grip.y+grip.height/2+45,{steps:6})
  await page.mouse.up()
  await expect(text).toBeFocused()
  const after=(await text.boundingBox())!
  expect(after.width).toBeLessThan(before.width-80)
  expect(after.height).toBeGreaterThan(before.height+35)
  await page.keyboard.type('First line wraps across the narrow box')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Second line')
  await page.keyboard.press('Control+Enter')
  await expect(text).toHaveCount(0)
  expect((await canvasPatch(page,120,155,80,110)).some(x=>x!==255)).toBe(true)
  await page.keyboard.press('Control+z')
  expect((await canvasPatch(page,120,155,80,110)).every(x=>x===255)).toBe(true)
})

test('hand panning extends the workspace on all sides and preserves existing ink', async ({page}) => {
  await page.goto('/')
  await drag(page,[.25,.25],[.255,.255])
  const source=await canvasPatch(page,242,152)
  expect(source).not.toEqual([255,255,255,255])
  const board=page.locator('.artboard')
  const bounds=()=>board.evaluate(element=>({width:element.clientWidth,height:element.clientHeight}))
  const before=await bounds()
  await page.keyboard.press('h')
  await drag(page,[.5,.5],[.75,.75])
  const left=await bounds()
  expect(left.width).toBeGreaterThan(before.width)
  expect(left.height).toBeGreaterThan(before.height)
  const oldOrigin=await board.locator('.view').evaluate(view=>({
    x:parseFloat((view as HTMLElement).style.left),y:parseFloat((view as HTMLElement).style.top)
  }))
  const x=left.width-before.width+242-oldOrigin.x
  const y=left.height-before.height+152-oldOrigin.y
  expect(await canvasPatch(page,x,y)).toEqual(source)
  const surface=page.getByLabel('绘图工作区')
  await surface.evaluate(element=>{element.scrollLeft=element.scrollWidth;element.scrollTop=element.scrollHeight})
  await expect.poll(()=>board.locator('.view').evaluate(view=>parseFloat((view as HTMLElement).style.left))).toBeGreaterThan(0)
  const screen=await surface.boundingBox()
  if(!screen)throw new Error('missing canvas viewport')
  await page.mouse.move(screen.x+screen.width/2,screen.y+screen.height/2)
  await page.mouse.down()
  await page.mouse.move(screen.x+screen.width/4,screen.y+screen.height/4,{steps:9})
  await page.mouse.up()
  const right=await bounds()
  expect(right.width).toBeGreaterThan(left.width)
  expect(right.height).toBeGreaterThan(left.height)
})

test('a document larger than a browser bitmap can still be edited without allocating it', async ({page}) => {
  await page.goto('/')
  await page.getByText('文件',{exact:true}).click()
  await page.getByRole('button',{name:/新建/}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByLabel('宽度').fill('60000')
  await dialog.getByLabel('高度').fill('40000')
  await dialog.getByRole('button',{name:/新建|确定/}).click()
  await expect(dialog).toHaveCount(0)
  const board=page.locator('.artboard')
  await expect.poll(()=>board.evaluate(e=>e.clientWidth)).toBe(7500)
  const canvas=page.getByLabel('画布内容',{exact:true})
  expect(await canvas.evaluate((node:HTMLCanvasElement)=>node.width*node.height)).toBeLessThanOrEqual(12_000_000)
  const cursor=await page.getByLabel('绘图工作区').boundingBox()
  if(!cursor)throw new Error('missing canvas viewport')
  const p={x:cursor.x+140,y:cursor.y+160}
  await page.mouse.move(p.x,p.y)
  await page.mouse.down()
  await page.mouse.move(p.x+55,p.y+40,{steps:8})
  await page.mouse.up()
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeEnabled()
  expect(await canvas.evaluate((node:HTMLCanvasElement)=>node.getContext('2d')!
    .getImageData(0,0,node.width,node.height).data.some(value=>value<200))).toBe(true)
  await page.reload()
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await expect.poll(()=>board.evaluate(e=>e.clientWidth)).toBe(7500)
  expect(await canvas.evaluate((node:HTMLCanvasElement)=>node.getContext('2d')!
    .getImageData(0,0,node.width,node.height).data.some(value=>value<200))).toBe(true)
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled()
  await page.keyboard.press('Control+s')
  await expect(page.getByRole('status').filter({hasText:'范围太大'})).toBeVisible()
})

test('local canvas and selection survive refresh without undo; Select All + Delete clears them', async ({page}) => {
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await drag(page,[.25,.25],[.255,.255])
  const original=await canvasPatch(page,242,152)
  const white=[255,255,255,255]
  expect(original).not.toEqual(white)
  await page.keyboard.press('Control+a')
  await expect(page.getByRole('button',{name:'复制选区'})).toBeEnabled()
  await page.reload()
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  expect(await canvasPatch(page,242,152)).toEqual(original)
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled()
  await expect(page.getByRole('button',{name:'复制选区'})).toBeEnabled()
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Backspace')
  expect(await canvasPatch(page,242,152)).toEqual(white)
  await page.keyboard.press('Control+z')
  expect(await canvasPatch(page,242,152)).toEqual(original)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Delete')
  await page.reload()
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  expect(await canvasPatch(page,242,152)).toEqual(white)
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled()
})

test('笔宽 uses a shared compact selector without a halo and changes the actual stroke', async ({page}) => {
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const select=page.getByRole('combobox',{name:'笔宽'})
  await select.focus()
  const styles=await select.evaluate(element=>{
    const s=getComputedStyle(element)
    return {border:s.borderTopWidth,shadow:s.boxShadow}
  })
  expect(styles).toEqual({border:'1px',shadow:'none'})
  await select.selectOption({label:'18 px'})
  await drag(page,[.25,.25],[.35,.25])
  expect(await canvasPatch(page,290,156)).not.toEqual([255,255,255,255])
})

test('an unfinished inline text draft is restored at the same location', async ({page}) => {
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await page.keyboard.press('t')
  const overlay=page.getByLabel('画布工具',{exact:true})
  await overlay.click({position:{x:150,y:150}})
  const text=page.getByRole('textbox',{name:'画布文字'})
  await text.fill('尚未提交的文本')
  const before=await text.boundingBox()
  await page.reload()
  await expect(text).toHaveValue('尚未提交的文本')
  await expect(text).toBeFocused()
  expect(await text.boundingBox()).toEqual(before)
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await expect(text).toHaveCount(0)
})

test('the text handle moves a draft at zoom without moving ink or losing the native selection', async ({page}) => {
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await page.getByRole('button',{name:'放大',exact:true}).click()
  const overlay=page.getByLabel('画布工具',{exact:true})
  await page.keyboard.press('t')
  await overlay.click({position:{x:125,y:150}})
  const field=page.getByRole('textbox',{name:'画布文字'})
  await field.fill('Movable text')
  await field.evaluate((node:HTMLTextAreaElement)=>node.setSelectionRange(0,7))
  const before=(await field.boundingBox())!
  const handle=page.getByRole('button',{name:'移动文本框'})
  const grip=(await handle.boundingBox())!
  const x=grip.x+grip.width/2,y=grip.y+grip.height/2
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x+160,y+90,{steps:8})
  const preview=(await field.boundingBox())!
  await page.mouse.up()
  expect(await field.boundingBox()).toEqual(preview)
  expect(preview.x-before.x).toBeCloseTo(160,0)
  expect(preview.y-before.y).toBeCloseTo(90,0)
  expect(preview.width).toEqual(before.width)
  expect(preview.height).toEqual(before.height)
  await expect(field).toBeFocused()
  expect(await field.evaluate((node:HTMLTextAreaElement)=>[node.selectionStart,node.selectionEnd])).toEqual([0,7])
  await handle.focus()
  await page.keyboard.press('Shift+ArrowDown')
  expect((await field.boundingBox())!.y-preview.y).toBeCloseTo(20,0)
  const moved=await field.boundingBox()
  await page.reload()
  await expect(field).toHaveValue('Movable text')
  expect(await field.boundingBox()).toEqual(moved)
  await page.keyboard.press('Control+Enter')
  await expect(field).toHaveCount(0)
  expect((await canvasPatch(page,100,120,96,26)).every(x=>x===255)).toBe(true)
  expect((await canvasPatch(page,228,208,112,30)).some(x=>x!==255)).toBe(true)
})

test('leaving selection mode clears the outline and selection commands before text entry', async ({page}) => {
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const selection=page.locator('.selection-status')
  const copy=page.getByRole('button',{name:'复制选区',exact:true})
  await page.keyboard.press('s')
  await drag(page,[.14,.15],[.34,.34])
  await expect(selection).toBeVisible()
  await expect(copy).toBeEnabled()
  const overlay=page.getByLabel('画布工具',{exact:true})
  await page.keyboard.press('t')
  await expect(selection).toHaveCount(0)
  await expect(copy).toBeDisabled()
  await overlay.click({position:{x:145,y:145}})
  const field=page.getByRole('textbox',{name:'画布文字'})
  await field.fill('不再保留旧选区')
  await expect(selection).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+a')
  await expect(selection).toBeVisible()
  await page.getByRole('button',{name:'画笔',exact:true}).click()
  await expect(selection).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await expect(copy).toBeDisabled()
  await page.keyboard.press('Control+a')
  await expect(selection).toBeVisible()
  const region=(await overlay.boundingBox())!
  await page.mouse.click(region.x+120,region.y+120,{button:'middle'})
  await expect(selection).toHaveCount(0)
})

test('corner handles scale pixels live, commit the last preview, and undo in one step', async ({page}) => {
  const {overlay} = await selectedBrush(page)
  const white=[255,255,255,255], ink=await canvasPatch(page,242,152)
  const handle=page.getByRole('button',{name:'调整选区大小：右下',exact:true})
  await expect(page.getByRole('button',{name:/调整选区大小：/})).toHaveCount(8)
  const box=(await handle.boundingBox())!
  const x=box.x+box.width/2,y=box.y+box.height/2
  await overlay.evaluate(node=>{
    node.addEventListener('pointerup',up=>{
      if(!up.isTrusted)return
      up.stopImmediatePropagation()
      node.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:up.pointerId,clientX:0,clientY:0}))
    },{capture:true,once:true})
  })
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x+58,y+36,{steps:9})
  expect(await overlay.evaluate((c:HTMLCanvasElement)=>
    [...c.getContext('2d')!.getImageData(264,166,1,1).data])).toEqual(ink)
  expect(await canvasPatch(page,242,152)).toEqual(ink)
  await page.mouse.up()
  await expect(page.locator('.selection-status')).toHaveText('选区 116 × 72')
  expect(await canvasPatch(page,264,166)).toEqual(ink)
  expect(await canvasPatch(page,242,152)).toEqual(white)
  await page.keyboard.press('Control+z')
  expect(await canvasPatch(page,242,152)).toEqual(ink)
  expect(await canvasPatch(page,264,166)).toEqual(white)
  await page.keyboard.press('Control+y')
  expect(await canvasPatch(page,264,166)).toEqual(ink)
})

test('at zoom an edge resize cancels cleanly, then changes only the dragged axis', async ({page}) => {
  const {overlay} = await selectedBrush(page)
  await page.getByRole('button',{name:'缩小',exact:true}).click()
  await expect(overlay).toHaveCSS('width','720px')
  const left=page.getByRole('button',{name:'调整选区大小：左',exact:true})
  const right=page.getByRole('button',{name:'调整选区大小：右',exact:true})
  const leftBox=(await left.boundingBox())!, rightBox=(await right.boundingBox())!
  const x=leftBox.x+leftBox.width/2,y=leftBox.y+leftBox.height/2
  const ink=await canvasPatch(page,242,152)
  await overlay.evaluate(node=>{
    node.addEventListener('pointermove', move=>{
      node.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:move.pointerId}))
    },{once:true})
  })
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x-30,y+10,{steps:6})
  await page.mouse.up()
  await expect(page.locator('.selection-status')).toHaveText('选区 58 × 36')
  expect(await canvasPatch(page,242,152)).toEqual(ink)
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x-30,y+14,{steps:6})
  await page.mouse.up()
  await expect(page.locator('.selection-status')).toHaveText('选区 98 × 36')
  const nextRight=(await right.boundingBox())!, nextLeft=(await left.boundingBox())!
  expect(nextRight.x+nextRight.width/2).toEqual(rightBox.x+rightBox.width/2)
  expect(nextLeft.x+nextLeft.width/2).toBeCloseTo(x-30,0)
  await left.focus()
  await page.keyboard.press('Shift+ArrowRight')
  await expect(page.locator('.selection-status')).toHaveText('选区 88 × 36')
  await page.reload()
  await expect(page.locator('.selection-status')).toHaveText('选区 88 × 36')
})

test('saved card images never inherit notes from a different selection and recognition does not overwrite the draft',async ({page})=>{
  const savedImage='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4a0AAAAASUVORK5CYII='
  await page.addInitScript(({image})=>{
    localStorage.setItem('webpaint:providers:1',JSON.stringify({
      providers:[{id:'test',name:'测试',base:'https://vision.example/v1',models:[{id:'vision',vision:true,enabled:true}]}],
      defaultModel:{providerId:'test',modelId:'vision'},
    }))
    localStorage.setItem('webpaint.problem-cards.v1',JSON.stringify([{
      id:'saved',createdAt:1,revisedAt:1,image,draft:{title:'题库旧图',question:'旧题干不能被自动覆盖',givens:'',target:'',answer:'',reasoning:'',triangle:null,provenance:'手动'},
    }]))
  },{image:savedImage})
  await page.route('https://vision.example/v1/chat/completions',async route=>{
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'content-type'}
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers})
    expect(route.request().postDataJSON().messages[1].content).toEqual([{type:'image_url',image_url:{url:savedImage}}])
    await route.fulfill({headers,json:{choices:[{message:{content:'{"fields":[{"label":"原文摘要","value":"模型的新摘要。"}]}'}}]}})
  })
  await page.goto('/')
  await useExample(page)
  await page.getByRole('tab',{name:/已保存/}).click()
  await page.getByRole('button',{name:/^题库旧图/}).click()
  await page.getByRole('button',{name:/发送到 vision.example 并识别/}).click()
  await expect(page.getByText('模型的新摘要。',{exact:true})).toBeVisible()
  await expect(page.getByLabel('题干',{exact:true})).toHaveValue('旧题干不能被自动覆盖')
  await page.getByRole('button',{name:'应用识别结果',exact:true}).click()
  await expect(page.getByLabel('原文摘要',{exact:true})).toHaveValue('模型的新摘要。')
})

test('provider list searches and edits saved connections on mobile, with borderless toolbar focus',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  await page.goto('/')
  const trigger=page.getByRole('button',{name:'打开模型设置'})
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await page.keyboard.press('Tab')
  await trigger.focus()
  expect(await trigger.evaluate(node=>({
    border:getComputedStyle(node).borderTopWidth,outline:getComputedStyle(node).outlineWidth,
    indicator:getComputedStyle(node,'::after').content,
  }))).toEqual({border:'0px',outline:'0px',indicator:'""'})
  await trigger.click()
  const dialog=page.getByRole('dialog',{name:'模型设置'})
  await expect(dialog.getByRole('heading',{name:'添加服务商'})).toBeVisible()
  const list=dialog.getByRole('navigation',{name:'已保存的服务商'})
  await expect(list).toHaveCount(0)
  if(process.env.WEBPAINT_SHOTS)await dialog.screenshot({path:process.env.WEBPAINT_SHOTS+'/providers-empty.png'})
  const providerName=dialog.getByLabel('服务商名称',{exact:true})
  const api=dialog.getByLabel('API 地址',{exact:true})
  await providerName.fill('OpenAI')
  await api.fill('https://api.openai.com/v1')
  await dialog.getByRole('button',{name:'保存服务商'}).click()
  await expect(list.getByRole('button',{name:'OpenAI',exact:true})).toBeVisible()
  const add=dialog.getByRole('button',{name:'添加服务商',exact:true})
  await add.click()
  await expect(providerName).toBeFocused()
  await expect(providerName).toHaveValue('')
  await dialog.getByRole('button',{name:'取消添加'}).click()
  await expect(providerName).toHaveValue('OpenAI')
  await expect(add).toBeFocused()
  await add.click()
  await providerName.fill('百炼')
  await api.fill('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')
  await dialog.getByLabel('API Key',{exact:true}).fill('sk-sp-test-only')
  await dialog.getByRole('button',{name:'保存服务商'}).click()
  const openai=list.getByRole('button',{name:'OpenAI',exact:true})
  const bailian=list.getByRole('button',{name:'百炼',exact:true})
  await expect(bailian).toHaveAttribute('aria-current','true')
  await expect(dialog.getByLabel('API Key',{exact:true})).toHaveValue('sk-sp-test-only')
  const search=dialog.getByRole('textbox',{name:'搜索服务商'})
  await search.fill('TOKEN-PLAN')
  await expect(bailian).toBeVisible()
  await expect(openai).toHaveCount(0)
  await search.clear()
  await openai.click()
  await expect(api).toHaveValue('https://api.openai.com/v1')
  await providerName.fill('教室 OpenAI')
  await dialog.getByRole('button',{name:'保存服务商'}).click()
  await expect(list.getByRole('button',{name:'教室 OpenAI',exact:true})).toHaveAttribute('aria-current','true')
  if(process.env.WEBPAINT_SHOTS)await dialog.screenshot({path:process.env.WEBPAINT_SHOTS+'/providers-filled.png'})
  await dialog.getByRole('button',{name:'关闭模型设置'}).click()
  expect(await trigger.evaluate(node=>({
    border:getComputedStyle(node).borderTopWidth,outline:getComputedStyle(node).outlineWidth,shadow:getComputedStyle(node).boxShadow,
  }))).toEqual({border:'0px',outline:'0px',shadow:'none'})
})

test('DashScope PAYG models and recognition use only same-origin routes',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.setItem('webpaint:providers:1',JSON.stringify({
      providers:[{id:'payg',name:'百炼按量',base:'https://dashscope.aliyuncs.com/compatible-mode/v1',
        token:'sk-payg-fixture',remember:true,connection:'relay',models:[{id:'qwen-vl-fixture',enabled:true,vision:true}]}],
      defaultModel:{providerId:'payg',modelId:'qwen-vl-fixture'},
    }))
  })
  let external=0,models=0,recognition=0
  await page.route(/^https:\/\/(?:dashscope\.aliyuncs\.com|token-plan\.cn-beijing\.maas\.aliyuncs\.com)\//,async route=>{
    external++
    await route.abort()
  })
  await page.route('**/api/provider-relay/models',async route=>{
    expect(route.request().method()).toBe('GET')
    expect(route.request().headers().authorization).toBe('Bearer sk-payg-fixture')
    models++
    await route.fulfill({json:{data:[{id:'qwen-vl-fixture',input_modalities:['text','image']}]}})
  })
  await page.route('**/api/provider-relay/chat/completions',async route=>{
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers().authorization).toBe('Bearer sk-payg-fixture')
    expect(route.request().postDataJSON().model).toBe('qwen-vl-fixture')
    recognition++
    await route.fulfill({json:{choices:[{message:{content:'{"transcription":"百炼测试"}'}}]}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'打开模型设置'}).click()
  await page.getByRole('button',{name:'获取模型'}).click()
  await expect(page.getByText('模型列表已更新，共 1 个模型。',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'关闭模型设置'}).click()
  await useExample(page)
  await page.getByRole('button',{name:/发送到 dashscope.aliyuncs.com 并识别/}).click()
  await expect(page.getByText('百炼测试',{exact:true})).toBeVisible()
  expect({external,models,recognition}).toEqual({external:0,models:1,recognition:1})
})


test('a second OpenAI-compatible provider can switch from failed browser direct to the same generic relay',async({page})=>{
  let direct=0,relayed=0
  await page.route('https://openrouter.ai/api/v1/models',async route=>{direct++;await route.abort()})
  await page.route('**/api/provider-relay/models',async route=>{
    relayed++
    expect(route.request().headers()['x-webpaint-provider']).toBe('https://openrouter.ai/api/v1')
    expect(route.request().headers().authorization).toBe('Bearer fixture-other-provider')
    await route.fulfill({json:{data:[{id:'mock-vision',input_modalities:['image','text']}]}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'打开模型设置'}).click()
  const d=page.getByRole('dialog',{name:'模型设置'})
  await d.getByLabel('服务商名称',{exact:true}).fill('OpenRouter')
  await d.getByLabel('API 地址',{exact:true}).fill('https://openrouter.ai/api/v1')
  await d.getByLabel('API Key',{exact:true}).fill('fixture-other-provider')
  await d.getByRole('button',{name:'保存服务商'}).click()
  await d.getByRole('button',{name:'获取模型'}).click()
  await expect(d.getByText(/浏览器无法直连服务商/)).toBeVisible()
  const mode=d.getByRole('combobox',{name:'连接方式',exact:true})
  await mode.selectOption('relay')
  await expect(d.getByRole('button',{name:'获取模型'})).toBeDisabled()
  await d.getByRole('button',{name:'保存服务商'}).click()
  await d.getByRole('button',{name:'获取模型'}).click()
  await expect(d.getByRole('checkbox',{name:'mock-vision 支持图片'})).toHaveAttribute('aria-checked','true')
  expect({direct,relayed}).toEqual({direct:1,relayed:1})
})


test('saved models support add, query, rename and confirmed delete; re-fetch does not revive deleted IDs', async ({page})=>{
  await page.addInitScript(()=>{
    if(localStorage.getItem('webpaint:providers:1'))return
    localStorage.setItem('webpaint:providers:1',JSON.stringify({
      providers:[{id:'test',name:'实验模型',base:'https://models.example/v1',models:[]}],
      defaultModel:null,
    }))
  })
  await page.route('https://models.example/v1/models',async route=>{
    await route.fulfill({headers:{'access-control-allow-origin':'*'},json:{data:[
      {id:'vision-old',input_modalities:['image']},{id:'vision-new',input_modalities:['image']},
      {id:'other',input_modalities:['text']},
    ]}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'打开模型设置'}).click()
  const d=page.getByRole('dialog',{name:'模型设置'}), m=d.getByRole('region',{name:'模型管理'})
  await m.getByRole('textbox',{name:'模型 ID',exact:true}).fill('vision-old')
  await m.getByRole('button',{name:'添加',exact:true}).click()
  await m.getByRole('button',{name:'设 vision-old 为默认模型',exact:true}).click()
  await m.getByRole('button',{name:'编辑 vision-old',exact:true}).click()
  const newId=m.getByRole('textbox',{name:'新模型 ID',exact:true})
  await expect(newId).toBeFocused()
  await newId.fill('vision-new')
  await m.getByRole('button',{name:'保存模型'}).click()
  await expect(m.getByRole('button',{name:'vision-new 是默认模型'})).toBeVisible()
  await expect(d.getByText('实验模型 · vision-new',{exact:true})).toBeVisible()
  await expect(m.getByRole('button',{name:'编辑 vision-old',exact:true})).toHaveCount(0)
  await m.getByRole('button',{name:'获取模型'}).click()
  await expect(m.getByRole('button',{name:'编辑 other',exact:true})).toBeVisible()
  const filter=m.getByRole('textbox',{name:'筛选模型'})
  await filter.fill('vision')
  await expect(m.getByRole('button',{name:'编辑 other',exact:true})).toHaveCount(0)
  await expect(m.getByRole('button',{name:'编辑 vision-old',exact:true})).toHaveCount(0)
  await m.getByRole('button',{name:'删除 vision-new',exact:true}).click()
  await expect(m.getByText('删除后将取消默认模型。',{exact:true})).toBeVisible()
  await m.getByRole('button',{name:'确认删除模型'}).click()
  await expect(d.getByText('未设置',{exact:true})).toBeVisible()
  await m.getByRole('button',{name:'获取模型'}).click()
  await expect(m.getByText('模型列表已更新，共 1 个模型。',{exact:true})).toBeVisible()
  await expect(m.getByRole('button',{name:'编辑 vision-new',exact:true})).toHaveCount(0)
  await page.reload()
  await page.getByRole('button',{name:'打开模型设置'}).click()
  await expect(m.getByRole('button',{name:'编辑 other',exact:true})).toBeVisible()
  await d.getByRole('button',{name:'删除服务商',exact:true}).click()
  await expect(d.getByText('删除「实验模型」及其 1 个模型？',{exact:true})).toBeVisible()
  await d.getByRole('button',{name:'确认删除服务商',exact:true}).click()
  await expect(d.getByRole('heading',{name:'添加服务商',exact:true})).toBeVisible()
  await expect(d.getByRole('navigation',{name:'已保存的服务商'})).toHaveCount(0)
})
