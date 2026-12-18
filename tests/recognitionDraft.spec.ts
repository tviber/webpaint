import {expect,test,type Page} from '@playwright/test'

const endpoint='https://vision.example/v1/chat/completions'
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'content-type'}

async function openSelection(page:Page){
  await page.addInitScript(()=>{
    localStorage.setItem('webpaint:providers:1',JSON.stringify({
      providers:[{id:'mock',name:'识别服务',base:'https://vision.example/v1',models:[{id:'vision',vision:true,enabled:true}]}],
      defaultModel:{providerId:'mock',modelId:'vision'},
    }))
  })
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await page.keyboard.press('Control+a')
  await page.getByRole('button',{name:'选区识别'}).click()
  await page.getByRole('button',{name:/发送到 vision.example 并识别/}).click()
}

test('recognition automatically fills every returned field and preserves an in-flight manual edit',async({page})=>{
  let finish!:()=>void
  const hold=new Promise<void>(resolve=>{finish=resolve})
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    await hold
    await route.fulfill({headers:cors,json:{choices:[{message:{content:JSON.stringify({
      title:'认识线段',question:'线段 AB 的长度是多少？',givens:'C 在线段 AB 上，AC=2，CB=4。',
      target:'AB 的长度',answer:'6',reasoning:'AC 与 CB 相加。',
    })}}]}})
  })
  await openSelection(page)
  await page.getByLabel('标题',{exact:true}).fill('我自己的标题')
  finish()
  await expect(page.getByLabel('标题',{exact:true})).toHaveValue('我自己的标题')
  await expect(page.getByLabel('题干',{exact:true})).toHaveValue('线段 AB 的长度是多少？')
  await expect(page.getByLabel('已知条件',{exact:true})).toHaveValue('C 在线段 AB 上，AC=2，CB=4。')
  await expect(page.getByLabel('所求',{exact:true})).toHaveValue('AB 的长度')
  await expect(page.getByLabel('答案',{exact:true})).toBeVisible()
  await expect(page.getByLabel('答案',{exact:true})).toHaveValue('6')
  await expect(page.getByLabel('解析',{exact:true})).toHaveValue('AC 与 CB 相加。')
})

test('a pure drawing fills only observed facts and can be saved as a diagram card, with explicit generation',async({page})=>{
  const diagram={
    nodes:[
      {id:'a',label:'开始',shape:'box',bounds:{x:100,y:100,width:210,height:75}},
      {id:'b',label:'检查',shape:'diamond',bounds:{x:170,y:510,width:210,height:80}},
    ],
    edges:[{from:'a',to:'b',label:'下一步',arrow:true}],
  }
  let posts=0
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    posts++
    if(posts===2){
      const payload=route.request().postDataJSON()
      const parts=payload.messages[1].content
      expect(parts[0].type).toBe('image_url')
      expect(JSON.parse(parts[1].text).recognizedDiagram).toEqual(diagram)
    }
    const fields=posts===1?{title:'检查流程',transcription:'开始\n检查',diagram}:{
      title:'流程顺序',question:'开始后的下一步是什么？',givens:'图中箭头由「开始」指向「检查」。',
      target:'紧接开始的节点',answer:'检查',reasoning:'沿开始节点唯一的出边可达检查。',
    }
    await route.fulfill({headers:cors,json:{choices:[{message:{content:JSON.stringify(fields)}}]}})
  })
  await openSelection(page)
  await expect(page.getByText('2 节点 · 1 连线',{exact:true})).toBeVisible()
  await expect(page.getByLabel('标题',{exact:true})).toHaveValue('检查流程')
  await expect(page.getByLabel('已知条件',{exact:true})).toHaveValue(/开始/)
  await expect(page.getByLabel('题干',{exact:true})).toHaveValue('')
  await expect(page.getByLabel('所求',{exact:true})).toHaveValue('')
  expect(posts).toBe(1)
  await page.getByRole('button',{name:'保存图卡',exact:true}).click()
  await expect(page.getByText('题卡已保存。',{exact:true})).toBeVisible()
  await page.getByRole('tab',{name:/已保存/}).click()
  await page.getByRole('button',{name:/^检查流程/}).click()
  await expect(page.getByRole('img',{name:'识别结构预览'})).toBeVisible()
  await page.getByRole('button',{name:'根据图形出题'}).click()
  await expect(page.getByLabel('题干',{exact:true})).toHaveValue('开始后的下一步是什么？')
  await expect(page.getByLabel('答案',{exact:true})).toHaveValue('检查')
  expect(posts).toBe(2)
})
