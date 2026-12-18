import {expect,test,type Page} from '@playwright/test'

const endpoint='https://vision.example/v1/chat/completions'
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'content-type'}
const send = (page:Page) => page.getByRole('button',{name:/发送到 vision.example 并识别/}).click()
const field = (page:Page,label:string) => page.getByLabel(label,{exact:true})
const dynamicNames=(page:Page)=>page.locator('.field-row > label').allTextContents()
const completion=(value:unknown)=>({choices:[{message:{content:JSON.stringify(value)}}]})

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
}

test('zero-shot fields follow unrelated content; first fill preserves title and later requests require explicit application',async({page})=>{
  let finish!:()=>void
  const hold=new Promise<void>(resolve=>{finish=resolve})
  const system:string[]=[]
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    const {messages}=route.request().postDataJSON()
    expect(messages).toHaveLength(2)
    system.push(messages[0].content)
    expect(messages[0].content).not.toMatch(/题干|所求|三角形|线段树|数学|交接|料理|示例/)
    expect(messages[1].content[0].type).toBe('image_url')
    await hold
    const result=system.length===1?{title:'交接',fields:[{label:'负责人',value:'小周'},{label:'待办事项',value:'周五送达'}]}:
      {title:'料理',fields:[{label:'备料',value:'南瓜'},{label:'步骤',value:'慢煮 20 分钟'}]}
    await route.fulfill({headers:cors,json:completion(result)})
  })
  await openSelection(page)
  expect(await dynamicNames(page)).toEqual([])
  await send(page)
  await field(page,'标题').fill('我自己的标题')
  finish()
  await expect(field(page,'负责人')).toHaveValue('小周')
  await expect(field(page,'标题')).toHaveValue('我自己的标题')
  expect(await dynamicNames(page)).toEqual(['负责人','待办事项'])
  await field(page,'待办事项').fill('')
  await send(page)
  await expect(page.getByText('慢煮 20 分钟',{exact:true})).toBeVisible()
  expect(await dynamicNames(page)).toEqual(['负责人','待办事项'])
  await expect(field(page,'待办事项')).toHaveValue('')
  expect(system[0]).toBe(system[1])
  await page.getByRole('button',{name:'应用识别结果'}).click()
  await expect(field(page,'步骤')).toHaveValue('慢煮 20 分钟')
  expect(await dynamicNames(page)).toEqual(['备料','步骤'])
  await expect(field(page,'题干')).toHaveCount(0)
})

test('diagram fields can be renamed, moved, added, deleted and reloaded; exercise remains a separate explicit draft',async({page})=>{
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
      const {messages}=route.request().postDataJSON()
      expect(messages[0].content).not.toMatch(/题干|所求|三角形|线段树|数学|示例/)
      expect(messages[1].content[0].type).toBe('image_url')
      expect(JSON.parse(messages[1].content[1].text).recognizedDiagram).toEqual(diagram)
    }
    const result=posts===1?{title:'检查流程',transcription:'开始\n检查',diagram,
      fields:[{label:'节点',value:'开始、检查'},{label:'连接方式',value:'开始 → 检查'}]}:{
      title:'流程顺序',fields:[{label:'问题',value:'开始后的下一步是什么？'},{label:'参考作答',value:'检查'}],
    }
    await route.fulfill({headers:cors,json:completion(result)})
  })
  await openSelection(page)
  await send(page)
  await expect(page.getByText('2 节点 · 1 连线',{exact:true})).toBeVisible()
  expect(await dynamicNames(page)).toEqual(['节点','连接方式'])
  const options=(i:number)=>page.locator('.field-row').nth(i).locator('details')
  await options(1).getByText('字段设置').click()
  await options(1).getByLabel('字段名称').fill('下一步')
  await options(1).getByRole('button',{name:'上移'}).click()
  expect(await dynamicNames(page)).toEqual(['下一步','节点'])
  await options(1).getByText('字段设置').click()
  await options(1).getByRole('button',{name:'删除字段'}).click()
  await page.getByRole('button',{name:'添加字段',exact:true}).click()
  await options(1).getByText('字段设置').click()
  await options(1).getByLabel('字段名称').fill('备注')
  await field(page,'备注').fill('先检查')
  expect(posts).toBe(1)
  await page.getByRole('button',{name:'保存卡片',exact:true}).click()
  await expect(page.getByText('卡片已保存。',{exact:true})).toBeVisible()
  await page.reload()
  await page.getByRole('button',{name:'卡片',exact:true}).click()
  await page.getByRole('button',{name:/^检查流程/}).click()
  await expect(page.getByRole('img',{name:'识别结构预览'})).toBeVisible()
  expect(await dynamicNames(page)).toEqual(['下一步','备注'])
  await expect(field(page,'备注')).toHaveValue('先检查')
  await page.getByRole('button',{name:'根据图形出题'}).click()
  await expect(page.getByText('开始后的下一步是什么？',{exact:true})).toBeVisible()
  expect(await dynamicNames(page)).toEqual(['下一步','备注'])
  await page.getByRole('button',{name:'用练习新建卡片'}).click()
  await expect(field(page,'参考作答')).toHaveValue('检查')
  await page.getByRole('button',{name:'保存卡片',exact:true}).click()
  await expect(page.getByText('卡片已保存。',{exact:true})).toBeVisible()
  await page.getByRole('tab',{name:/已保存/}).click()
  await expect(page.getByRole('button',{name:/^检查流程/})).toBeVisible()
  await expect(page.getByRole('button',{name:/^流程顺序/})).toBeVisible()
  expect(posts).toBe(2)
})
