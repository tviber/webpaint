import { expect, test, type Page } from '@playwright/test'

async function drawText(page: Page) {
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const overlay=page.getByLabel('画布工具',{exact:true})
  const area=(await overlay.boundingBox())!
  await page.keyboard.press('t')
  await page.mouse.click(area.x+240,area.y+150)
  await page.getByRole('textbox',{name:'画布文字'}).fill('Known [1,4]')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.press('s')
  await page.mouse.move(area.x+225,area.y+135)
  await page.mouse.down()
  await page.mouse.move(area.x+410,area.y+195,{steps:8})
  await page.mouse.up()
  return {overlay,area}
}

async function savedNotes(page:Page) {
  return page.evaluate(():Array<{text:string;rect:{x:number;y:number;width:number;height:number}}> => {
    return JSON.parse(localStorage.getItem('webpaint.local-document.v1')??'null')?.doc?.notes??[]
  })
}

test('a cut, paste, move, undo and reload retain exact text without stale notes',async({page})=>{
  await page.addInitScript(()=>{
    const denied=()=>Promise.reject(new DOMException('Test denial','NotAllowedError'))
    Object.defineProperty(navigator,'clipboard',{value:{read:denied,write:denied}})
  })
  const {area}=await drawText(page)
  const original=(await savedNotes(page))[0]
  expect(original.text).toBe('Known [1,4]')
  const relative={...original.rect,x:original.rect.x-225,y:original.rect.y-135}
  await page.keyboard.press('Control+x')
  expect(await savedNotes(page)).toEqual([])
  await page.keyboard.press('Control+v')
  expect(await savedNotes(page)).toEqual([{text:original.text,rect:relative}])
  await page.mouse.move(area.x+85,area.y+30)
  await page.mouse.down()
  await page.mouse.move(area.x+185,area.y+110,{steps:6})
  await page.mouse.up()
  expect(await savedNotes(page)).toEqual([{text:original.text,rect:{...relative,x:relative.x+100,y:relative.y+80}}])
  await page.keyboard.press('Control+z')
  expect(await savedNotes(page)).toEqual([{text:original.text,rect:relative}])
  await page.reload()
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await page.keyboard.press('Control+a')
  await page.getByRole('button',{name:'选区识别'}).click()
  await page.getByText('从文字整理题卡',{exact:true}).click()
  await expect(page.getByLabel('原题文字',{exact:true})).toHaveValue('Known [1,4]')
})

test('native clipboard carries same-item text, while a plain external PNG does not inherit any',async({page,context})=>{
  await context.grantPermissions(['clipboard-read','clipboard-write'])
  await drawText(page)
  const original=(await savedNotes(page))[0]
  const relative={...original.rect,x:original.rect.x-225,y:original.rect.y-135}
  await page.keyboard.press('Control+c')
  await expect.poll(async()=>page.evaluate(async ()=>(await navigator.clipboard.read())[0]?.types)).toContain('web application/x-webpaint-selection+json')
  await page.keyboard.press('Control+v')
  await expect.poll(()=>savedNotes(page)).toEqual([original,{text:original.text,rect:relative}])
  await page.keyboard.press('Control+z')
  await page.getByRole('button',{name:'粘贴',exact:true}).click()
  await expect.poll(()=>savedNotes(page)).toEqual([original,{text:original.text,rect:relative}])

  await page.evaluate(async()=>{
    const original=(await navigator.clipboard.read())[0]
    const image=await original.getType('image/png')
    await navigator.clipboard.write([new ClipboardItem({'image/png':image})])
  })
  await page.keyboard.press('Control+v')
  await expect.poll(()=>savedNotes(page)).toEqual([original])
})

test('rotating and flipping the raster keeps text at the transformed coordinates',async({page})=>{
  await drawText(page)
  const original=(await savedNotes(page))[0]
  const {x,y,width,height}=original.rect
  await page.getByText('图像',{exact:true}).click()
  await page.getByRole('button',{name:'顺时针旋转 90°',exact:true}).click()
  const rotated={x:600-y-height,y:x,width:height,height:width}
  expect(await savedNotes(page)).toEqual([{text:original.text,rect:rotated}])
  await page.getByText('图像',{exact:true}).click()
  await page.getByRole('button',{name:'水平翻转',exact:true}).click()
  expect(await savedNotes(page)).toEqual([{text:original.text,rect:{...rotated,x:y}}])
  await page.keyboard.press('Control+z')
  expect(await savedNotes(page)).toEqual([{text:original.text,rect:rotated}])
})
