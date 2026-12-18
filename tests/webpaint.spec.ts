import { test, expect, type Page } from '@playwright/test'

async function drag(page: Page, start: [number, number], end: [number, number]) {
  const box = await page.getByLabel('画布工具', { exact: true }).boundingBox()
  if (!box) throw new Error('canvas not visible')
  await page.mouse.move(box.x+box.width*start[0],box.y+box.height*start[1])
  await page.mouse.down()
  await page.mouse.move(box.x+box.width*end[0],box.y+box.height*end[1],{ steps:10 })
  await page.mouse.up()
}
async function useExample(page: Page) {
  await page.getByRole('button',{name:'载入示例'}).click()
  await page.getByText('勾股定理示例',{exact:true}).waitFor()
  await drag(page,[.073,.10],[.88,.87])
  await page.getByRole('button',{name:'形式化选区'}).click()
  await expect(page.getByAltText('将进行形式化的画布选区')).toBeVisible()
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
  await useExample(page)
  await expect(page.getByRole('img',{name:'按题卡数据重绘的直角三角形'})).toBeVisible()
  await page.getByText('答案与解析',{exact:true}).click()
  await expect(page.getByLabel('答案',{exact:true})).toHaveValue('AB = 10')
  await page.getByRole('button',{name:'确认并保存题卡'}).click()
  await expect(page.getByRole('status').filter({hasText:'已保存到本机题卡'})).toBeVisible()
  const art = page.getByLabel('画布内容',{exact:true})
  const left = () => art.evaluate((canvas:HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(0,0,960,600).data.reduce((sum,byte,i)=>(sum+byte*(i%13+1))%2147483647,0))
  const before = await left()
  if (process.env.WEBPAINT_SHOTS) {
    await page.locator('.panel').evaluate(node => node.scrollTop=0)
    await page.screenshot({path:process.env.WEBPAINT_SHOTS + '/webpaint-desktop.png'})
  }
  await page.getByRole('button',{name:'将重绘图插入画布'}).click()
  await expect(page.getByRole('status').filter({hasText:'已插入图片'})).toBeVisible()
  expect(await art.evaluate((canvas:HTMLCanvasElement)=>canvas.width)).toBe(1260)
  expect(await left()).toBe(before)
  await page.reload()
  await page.getByRole('button',{name:'题卡',exact:true}).click()
  await expect(page.getByText('直角三角形',{exact:true})).toBeVisible()
})

test('vision request waits for explicit send and includes only the selected image', async ({page}) => {
  let posts=0
  await page.route('https://vision.example/v1/chat/completions',async route => {
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type'}
    if(route.request().method()==='OPTIONS') return route.fulfill({status:204,headers})
    posts++
    const body=route.request().postDataJSON()
    expect(body.messages).toHaveLength(2)
    expect(body.messages[1].content).toHaveLength(1)
    expect(body.messages[1].content[0].type).toBe('image_url')
    const expected = await page.getByAltText('将进行形式化的画布选区').getAttribute('src')
    expect(body.messages[1].content[0].image_url.url).toBe(expected)
    await route.fulfill({headers,json:{choices:[{message:{content:JSON.stringify({title:'回归题卡',question:'只发送选区验证',triangle:null})}}]}})
  })
  await page.goto('/')
  await useExample(page)
  await page.getByText('视觉模型识别所选区域',{exact:true}).click()
  await page.getByLabel('API 地址').fill('https://vision.example/v1')
  await page.getByLabel('视觉模型',{exact:true}).fill('mock-vision')
  await page.getByLabel('API Key').fill('fixture-only')
  expect(posts).toBe(0)
  await page.getByRole('button',{name:/发送选区到/}).click()
  await expect(page.getByLabel('题干',{exact:true})).toHaveValue('只发送选区验证')
  expect(posts).toBe(1)
  expect(await page.evaluate(()=> JSON.stringify(localStorage))).not.toContain('fixture-only')
})

test('phone layout keeps editing and formalization controls reachable', async ({page}) => {
  await page.setViewportSize({width:390,height:844})
  await page.goto('/')
  await expect(page.getByRole('button',{name:'形式化选区'})).toBeVisible()
  await expect(page.getByRole('button',{name:'载入示例'})).toBeVisible()
  await expect(page.getByLabel('画布内容',{exact:true})).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390)
  await page.getByRole('button',{name:'题卡',exact:true}).click()
  await expect(page.getByRole('heading',{name:'自动形式化'})).toBeVisible()
  if (process.env.WEBPAINT_SHOTS) await page.screenshot({path:process.env.WEBPAINT_SHOTS + '/webpaint-phone.png'})
})
