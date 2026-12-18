import {expect,test} from '@playwright/test'

test('image drops remain undoable and non-image drops leave the canvas unchanged',async({page})=>{
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  const canvas=page.getByLabel('画布内容',{exact:true})
  const pixel=()=>canvas.evaluate((node:HTMLCanvasElement)=>
    [...node.getContext('2d')!.getImageData(15,15,1,1).data])
  const before=await pixel()
  const surface=page.getByLabel('绘图工作区',{exact:true})
  const undo=page.getByRole('button',{name:'撤销',exact:true})
  const nonImage=await page.evaluateHandle(()=>{
    const transfer=new DataTransfer()
    transfer.items.add(new File(['{}'],'document.json',{type:'application/json'}))
    return transfer
  })
  await surface.dispatchEvent('drop',{dataTransfer:nonImage})
  await expect(page.getByRole('status')).toContainText('无法打开这张图片')
  expect(await pixel()).toEqual(before)
  await expect(undo).toBeDisabled()
  const image=await page.evaluateHandle(async()=>{
    const source=document.createElement('canvas')
    source.width=source.height=8
    const ctx=source.getContext('2d')!
    ctx.fillStyle='#ca304a'
    ctx.fillRect(0,0,8,8)
    const png=await new Promise<Blob>(resolve=>source.toBlob(blob=>resolve(blob!)))
    const transfer=new DataTransfer()
    transfer.items.add(new File([png],'sample.png',{type:'image/png'}))
    return transfer
  })
  await surface.dispatchEvent('drop',{dataTransfer:image})
  await expect(page.getByRole('status')).toHaveText('已插入图片')
  await expect.poll(pixel).toEqual([202,48,74,255])
  await undo.click()
  await expect.poll(pixel).toEqual(before)
})
