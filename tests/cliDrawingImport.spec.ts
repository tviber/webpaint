import {expect,test,type Page} from '@playwright/test'
import {execFileSync} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const white=[255,255,255,255]
const red=[202,48,74,255]
const drawing={version:1,width:140,height:100,background:null,commands:[
  {kind:'rect',x1:10,y1:10,x2:58,y2:48,stroke:'#ca304a',width:2,fill:'#ca304a'},
  {kind:'text',x:75,y:55,text:'CLI 文字',size:16,color:'#182334'},
]}
const sample=(page:Page,x:number,y:number)=>page.getByLabel('画布内容',{exact:true})
  .evaluate((node:HTMLCanvasElement,p)=>[...node.getContext('2d')!.getImageData(p.x,p.y,1,1).data],{x,y})
async function boot(page:Page){
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
}
async function setJSON(page:Page,value:unknown){
  await page.getByLabel('打开本地绘图 JSON',{exact:true}).setInputFiles({
    name:'drawing.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value)),
  })
}

test('local JSON inserts at the selected corner, preserves untouched pixels and its labels, and undoes once',async({page})=>{
  await boot(page)
  const overlay=page.getByLabel('画布工具',{exact:true})
  const bounds=(await page.locator('.artboard').boundingBox())!
  await overlay.focus()
  await page.keyboard.press('b')
  await page.mouse.move(bounds.x+100,bounds.y+180)
  await page.mouse.down()
  await page.mouse.move(bounds.x+125,bounds.y+180,{steps:3})
  await page.mouse.up()
  expect(await sample(page,122,180)).not.toEqual(white)
  const original=await sample(page,122,180)
  await page.keyboard.press('s')
  await page.mouse.move(bounds.x+100,bounds.y+120)
  await page.mouse.down()
  await page.mouse.move(bounds.x+260,bounds.y+242,{steps:5})
  await page.mouse.up()
  await expect(page.locator('.selection-status')).toHaveText('选区 160 × 122')
  await page.getByText('文件',{exact:true}).click()
  await expect(page.getByRole('button',{name:'导入绘图 JSON',exact:true})).toBeVisible()
  await setJSON(page,drawing)
  await expect(page.locator('.selection-status')).toHaveText('选区 140 × 100')
  await expect.poll(()=>sample(page,125,145)).toEqual(red)
  expect(await sample(page,122,180)).toEqual(original)
  await page.getByText('文件',{exact:true}).click()
  await page.getByRole('button',{name:'选区识别',exact:true}).click()
  await page.getByText('添加文字',{exact:true}).click()
  await expect(page.getByLabel('原文',{exact:true})).toHaveValue('CLI 文字')
  await page.getByRole('button',{name:'关闭卡片面板'}).click()
  await page.getByRole('button',{name:'撤销',exact:true}).click()
  expect(await sample(page,125,145)).toEqual(white)
  expect(await sample(page,122,180)).toEqual(original)
})

test('invalid drawing files do not paint pixels or add undo history',async({page})=>{
  await boot(page)
  await setJSON(page,{...drawing,version:2})
  await expect(page.getByRole('status')).toContainText(/版本|格式/)
  expect(await sample(page,30,30)).toEqual(white)
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled()
})

test('a dropped JSON is reusable as a reference PNG with just the selected dimensions',async({page})=>{
  await boot(page)
  const files=await page.evaluateHandle(value=>{
    const transfer=new DataTransfer()
    transfer.items.add(new File([JSON.stringify(value)],'draft.json',{type:'application/json'}))
    return transfer
  },drawing)
  await page.getByLabel('绘图工作区',{exact:true}).dispatchEvent('drop',{dataTransfer:files})
  await expect(page.locator('.selection-status')).toHaveText('选区 140 × 100')
  await page.getByText('文件',{exact:true}).click()
  const [download]=await Promise.all([
    page.waitForEvent('download'),page.getByRole('button',{name:'下载选区 PNG',exact:true}).click(),
  ])
  const stream=await download.createReadStream()
  const parts:Buffer[]=[]
  for await(const chunk of stream)parts.push(Buffer.from(chunk))
  const png=Buffer.concat(parts)
  expect(png.subarray(1,4).toString()).toBe('PNG')
  expect([png.readUInt32BE(16),png.readUInt32BE(20)]).toEqual([140,100])
})

test('the CLI-produced PNG imports through the ordinary image-layer entry point',async({page})=>{
  const native=await import('@resvg/resvg-js').then(()=>true,()=>false)
  test.skip(!native,'Native PNG renderer not available on this platform')
  const dir=await mkdtemp(join(tmpdir(),'webpaint-cli-browser-'))
  try {
    const png=join(dir,'draft.png')
    const stdout=execFileSync(process.execPath,['cli/webpaint.mjs','render','-','-o',png],{
      input:JSON.stringify(drawing),encoding:'utf8',
    })
    expect(stdout.trim()).toBe(png)
    await boot(page)
    await page.getByText('文件',{exact:true}).click()
    const [chooser]=await Promise.all([
      page.waitForEvent('filechooser'),page.getByRole('button',{name:'插入图片到画布',exact:true}).click(),
    ])
    await chooser.setFiles(png)
    await expect(page.getByRole('status')).toHaveText('已插入图片')
    await expect.poll(()=>sample(page,36,36)).toEqual(red)
    expect(await sample(page,90,36)).toEqual(white)
    await page.getByRole('button',{name:'撤销',exact:true}).click()
    expect(await sample(page,36,36)).toEqual(white)
  } finally {
    await rm(dir,{recursive:true,force:true})
  }
})
