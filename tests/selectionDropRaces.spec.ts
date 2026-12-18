import {expect,test,type Page} from '@playwright/test'

async function pasteSynthetic(page:Page,width:number,height:number,color:string){
  await page.evaluate(async({width,height,color})=>{
    const c=document.createElement('canvas')
    c.width=width;c.height=height
    const ctx=c.getContext('2d')!
    ctx.fillStyle=color;ctx.fillRect(0,0,width,height)
    const blob=await new Promise<Blob>(resolve=>c.toBlob(b=>resolve(b!)))
    const data=new DataTransfer()
    data.items.add(new File([blob],'test.png',{type:'image/png'}))
    window.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true,bubbles:true}))
  },{width,height,color})
}
async function ready(page:Page){
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const overlay=page.getByLabel('画布工具',{exact:true})
  return {overlay,area:(await overlay.boundingBox())!}
}
async function pixel(page:Page,x:number,y:number){
  return page.getByLabel('画布内容',{exact:true}).evaluate(
    (c:HTMLCanvasElement,{x,y})=>[...c.getContext('2d')!.getImageData(x,y,1,1).data],{x,y})
}
const red=[202,48,74,255],blue=[49,88,218,255],white=[255,255,255,255]

test('decoded toolbar paste waits for a drag already in progress',async({page,context})=>{
  await context.grantPermissions(['clipboard-read','clipboard-write'])
  const {overlay,area}=await ready(page)
  await pasteSynthetic(page,52,44,'#ca304a')
  await expect(page.locator('.selection-status')).toHaveText('选区 52 × 44')
  await page.evaluate(async()=>{
    const c=document.createElement('canvas')
    c.width=19;c.height=16
    const ctx=c.getContext('2d')!
    ctx.fillStyle='#3158da';ctx.fillRect(0,0,19,16)
    const blob=await new Promise<Blob>(resolve=>c.toBlob(b=>resolve(b!)))
    await navigator.clipboard.write([new ClipboardItem({'image/png':blob})])
    const original=window.createImageBitmap.bind(window)
    window.createImageBitmap=(async(...args:Parameters<typeof createImageBitmap>)=>{
      document.body.dataset.decodeStarted='true'
      await new Promise<void>(resolve=>window.addEventListener('release-test-decode',()=>resolve(),{once:true}))
      return original(...args)
    }) as typeof createImageBitmap
  })
  await page.getByRole('button',{name:'粘贴',exact:true}).click()
  await expect(page.locator('body')).toHaveAttribute('data-decode-started','true')
  await page.mouse.move(area.x+24,area.y+22);await page.mouse.down()
  await page.mouse.move(area.x+124,area.y+102,{steps:8})
  await expect.poll(()=>overlay.evaluate((c:HTMLCanvasElement)=>[...c.getContext('2d')!.getImageData(126,104,1,1).data])).toEqual(red)
  await page.evaluate(()=>window.dispatchEvent(new Event('release-test-decode')))
  await page.waitForTimeout(120)
  // A decoded external edit may not cancel the in-progress preview.
  await expect.poll(()=>overlay.evaluate((c:HTMLCanvasElement)=>[...c.getContext('2d')!.getImageData(126,104,1,1).data])).toEqual(red)
  expect(await pixel(page,3,3)).toEqual(red)
  await page.mouse.up()
  await expect.poll(()=>pixel(page,3,3)).toEqual(blue)
  expect(await pixel(page,126,104)).toEqual(red)
  await page.keyboard.press('Control+z')
  expect(await pixel(page,3,3)).toEqual(white)
  expect(await pixel(page,126,104)).toEqual(red)
})

test('unexpected lost capture still honors document pointerup; explicit cancellation is separate',async({page})=>{
  const {overlay,area}=await ready(page)
  await pasteSynthetic(page,52,44,'#ca304a')
  await expect(page.locator('.selection-status')).toHaveText('选区 52 × 44')
  await overlay.evaluate(node=>{
    node.addEventListener('pointerdown',()=>{
      node.addEventListener('pointermove',e=>{
        const target=node as HTMLCanvasElement
        if(target.hasPointerCapture(e.pointerId)){
          target.releasePointerCapture(e.pointerId)
          target.dataset.testCaptureReleased='true'
        }
      },{once:true})
    },{once:true})
  })
  await page.mouse.move(area.x+25,area.y+20);await page.mouse.down()
  await page.mouse.move(area.x+170,area.y+130,{steps:5})
  await expect(overlay).toHaveAttribute('data-test-capture-released','true')
  await page.mouse.move(area.x+area.width+35,area.y+150,{steps:6})
  await page.mouse.up()
  expect(await pixel(page,930,150)).toEqual(red)
  expect(await pixel(page,4,4)).toEqual(white)
})

test('center of tiny pasted upper-left selection remains draggable at low zoom',async({page})=>{
  const {overlay}=await ready(page)
  await page.getByRole('button',{name:'缩小',exact:true}).click({clickCount:2})
  await pasteSynthetic(page,8,8,'#ca304a')
  await expect(page.locator('.selection-status')).toHaveText('选区 8 × 8')
  const area=(await overlay.boundingBox())!
  await page.mouse.move(area.x+2,area.y+2);await page.mouse.down()
  await page.mouse.move(area.x+57,area.y+32,{steps:7});await page.mouse.up()
  await expect(page.locator('.selection-status')).toHaveText('选区 8 × 8')
  expect(await pixel(page,112,62)).toEqual(red)
  expect(await pixel(page,3,3)).toEqual(white)
  await page.getByRole('button',{name:'调整选区大小：右',exact:true}).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.selection-status')).toHaveText('选区 9 × 8')
})

test('an image still decoding cannot stamp a newly created canvas',async({page})=>{
  await ready(page)
  await page.evaluate(()=>{
    const original=window.createImageBitmap.bind(window)
    window.createImageBitmap=(async(...args:Parameters<typeof createImageBitmap>)=>{
      document.body.dataset.decodeStarted='true'
      await new Promise<void>(resolve=>window.addEventListener('release-test-decode',()=>resolve(),{once:true}))
      const image=await original(...args)
      document.body.dataset.decodeDone='true'
      return image
    }) as typeof createImageBitmap
  })
  await pasteSynthetic(page,52,44,'#ca304a')
  await expect(page.locator('body')).toHaveAttribute('data-decode-started','true')
  await page.getByText('文件',{exact:true}).click()
  await page.getByRole('button',{name:'新建',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('button',{name:'确定',exact:true}).click()
  await expect(dialog).not.toBeVisible()
  await page.evaluate(()=>window.dispatchEvent(new Event('release-test-decode')))
  await expect(page.locator('body')).toHaveAttribute('data-decode-done','true')
  await expect(page.locator('.selection-status')).toHaveCount(0)
  expect(await pixel(page,3,3)).toEqual(white)
})

test('new mouse press after unobserved release first settles the uncaptured preview',async({page})=>{
  const {overlay,area}=await ready(page)
  await pasteSynthetic(page,52,44,'#ca304a')
  await expect(page.locator('.selection-status')).toHaveText('选区 52 × 44')
  await overlay.evaluate(node=>{
    node.addEventListener('pointerdown',()=>{
      node.addEventListener('pointermove',e=>{
        if(node.hasPointerCapture(e.pointerId))node.releasePointerCapture(e.pointerId)
      },{once:true})
    },{once:true})
    // Simulate an outside release not observed by the document. The next
    // action is a new press at the same coordinates, without a buttons=0 move.
    window.addEventListener('pointerup',e=>e.stopImmediatePropagation(),{capture:true,once:true})
  })
  await page.mouse.move(area.x+25,area.y+20);await page.mouse.down()
  await page.mouse.move(area.x+125,area.y+100,{steps:6});await page.mouse.up()
  expect(await pixel(page,4,4)).toEqual(red)
  await page.mouse.down()
  expect(await pixel(page,104,84)).toEqual(red)
  await page.mouse.move(area.x+185,area.y+145,{steps:7});await page.mouse.up()
  expect(await pixel(page,164,129)).toEqual(red)
  expect(await pixel(page,4,4)).toEqual(white)
  expect(await pixel(page,104,84)).toEqual(white)
})
