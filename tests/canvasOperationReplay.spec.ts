import {expect,test,type Locator,type Page} from '@playwright/test'

async function ready(page:Page){
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const overlay=page.getByLabel('画布工具',{exact:true}),artboard=page.locator('.artboard')
  return {overlay,box:(await artboard.boundingBox())!}
}
async function drag(page:Page,from:[number,number],to:[number,number]){
  await page.mouse.move(...from);await page.mouse.down()
  await page.mouse.move(...to,{steps:8});await page.mouse.up()
}
async function staleRelease(overlay:Locator,clientX:number,clientY:number){
  await overlay.evaluate((node,p)=>{
    node.addEventListener('pointerup',up=>{
      if(!up.isTrusted)return
      up.stopImmediatePropagation()
      node.dispatchEvent(new PointerEvent('pointerup',{...p,bubbles:true,pointerId:up.pointerId,pointerType:up.pointerType}))
    },{capture:true,once:true})
  },{clientX,clientY})
}
async function pixel(page:Page,x:number,y:number){
  return page.getByLabel('画布内容',{exact:true}).evaluate((node:HTMLCanvasElement,p)=>
    [...node.getContext('2d')!.getImageData(p.x,p.y,1,1).data],{x,y})
}
const white=[255,255,255,255]

test('rectangle and line commit the exact preview despite stale release coordinates',async({page})=>{
  const {overlay,box}=await ready(page)
  await page.keyboard.press('r')
  await staleRelease(overlay,box.x+120,box.y+130)
  await drag(page,[box.x+120,box.y+130],[box.x+210,box.y+182])
  expect(await pixel(page,210,154)).not.toEqual(white)
  await page.keyboard.press('l')
  await staleRelease(overlay,box.x+165,box.y+182)
  await drag(page,[box.x+165,box.y+182],[box.x+265,box.y+282])
  expect(await pixel(page,215,232)).not.toEqual(white)
  expect(await pixel(page,268,282)).toEqual(white)
})

test('marquees start in canvas gutters, stay clipped to the paper, and honor what was previewed',async({page})=>{
  const {overlay,box}=await ready(page)
  await page.keyboard.press('s')
  await staleRelease(overlay,box.x-6,box.y-6)
  await drag(page,[box.x-6,box.y-6],[box.x+245,box.y+180])
  const selected=page.locator('.selection-status')
  await expect(selected).toHaveText('选区 245 × 180')
  await page.getByRole('button',{name:'矩形选区',exact:true}).click()
  await expect(selected).toHaveCount(0)
  await drag(page,[box.x+12,box.y+22],[box.x+130,box.y+90])
  await expect(selected).toHaveText('选区 118 × 68')
})

test('dragging just inside a handle moves the raster instead of unexpectedly resizing it',async({page})=>{
  const {box}=await ready(page)
  await page.keyboard.press('b')
  await page.mouse.click(box.x+242,box.y+175)
  const ink=await pixel(page,242,175)
  expect(ink).not.toEqual(white)
  await page.keyboard.press('s')
  await drag(page,[box.x+220,box.y+150],[box.x+280,box.y+200])
  // x=228 is in the NW button's target but not on its visible marker.
  await drag(page,[box.x+228,box.y+158],[box.x+328,box.y+238])
  await expect(page.locator('.selection-status')).toHaveText('选区 60 × 50')
  expect(await pixel(page,342,255)).toEqual(ink)
  expect(await pixel(page,242,175)).toEqual(white)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  const selection=await page.evaluate(()=>JSON.parse(localStorage.getItem('webpaint.local-document.v1')!).doc.selection)
  expect(selection).toEqual({x:321,y:240,width:60,height:50})
  expect(await pixel(page,343,265)).toEqual(ink)
})

test('text can be drawn to fit two nearby boxes without their editors overlapping',async({page})=>{
  const {box}=await ready(page)
  await page.keyboard.press('r')
  await drag(page,[box.x+100,box.y+140],[box.x+180,box.y+190])
  await drag(page,[box.x+194,box.y+140],[box.x+274,box.y+190])
  await page.keyboard.press('t')
  await drag(page,[box.x+108,box.y+152],[box.x+171,box.y+179])
  const field=page.getByRole('textbox',{name:'画布文字'})
  await expect(field).toBeFocused()
  expect((await field.boundingBox())!.width).toBeCloseTo(63,0)
  await field.fill('A')
  await drag(page,[box.x+202,box.y+152],[box.x+268,box.y+179])
  await expect(field).toBeFocused()
  expect((await field.boundingBox())!.width).toBeCloseTo(66,0)
  await field.fill('B')
  await page.keyboard.press('Control+Enter')
  const texts=await page.evaluate(()=>JSON.parse(localStorage.getItem('webpaint.local-document.v1')!).doc.notes.map((n:{text:string})=>n.text))
  expect(texts).toEqual(['A','B'])
})
