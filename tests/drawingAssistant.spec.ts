import {expect,test,type Page} from '@playwright/test'

const endpoint='https://vision.example/v1/chat/completions'
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'content-type'}
const answer=(value:unknown)=>({choices:[{message:{content:JSON.stringify(value)}}]})
const command={kind:'rect',x1:450,y1:400,x2:850,y2:750,fill:'#ca304a'}
const submit=(page:Page)=>page.getByRole('button',{name:'发送',exact:true}).click()
const snapshot=(page:Page)=>page.getByLabel('画布内容',{exact:true}).evaluate((node:HTMLCanvasElement)=>node.toDataURL())
async function open(page:Page,prompt='延续现有内容，在右侧加红框'){
  await page.addInitScript(()=>{
    localStorage.setItem('webpaint:providers:1',JSON.stringify({
      providers:[{id:'mock',name:'识别服务',base:'https://vision.example/v1',models:[{id:'vision',vision:true,enabled:true}]}],
      defaultModel:{providerId:'mock',modelId:'vision'},
    }))
  })
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await page.getByRole('button',{name:'帮我画',exact:true}).click()
  await page.getByLabel('想接着画什么？').fill(prompt)
}
async function drag(page:Page,from:[number,number],to:[number,number]){
  const art=(await page.locator('.artboard').boundingBox())!
  await page.mouse.move(art.x+from[0],art.y+from[1])
  await page.mouse.down()
  await page.mouse.move(art.x+to[0],art.y+to[1],{steps:7})
  await page.mouse.up()
}

test('selected context sends no outside text; preview is non-destructive; a batch applies and undoes in one step',async({page})=>{
  let posts=0
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    posts++
    const parts=route.request().postDataJSON().messages[1].content
    const data=JSON.parse(parts[1].text)
    expect(data.notes.map((n:{text:string})=>n.text)).toEqual(['现有标题'])
    expect(data.scope).toEqual({width:360,height:240})
    expect(parts[0].image_url.url).toMatch(/^data:image\//)
    await route.fulfill({headers:cors,json:answer({description:'右侧增加了框和标签',commands:[command,
      {kind:'text',x:530,y:510,text:'新增标签',color:'#ffffff',size:16}]})})
  })
  await open(page)
  const art=page.getByLabel('画布工具',{exact:true})
  for(const [text,x,y] of [['现有标题',40,44],['不要发送',510,120]] as const){
    await art.focus()
    await page.keyboard.press('t')
    const box=(await page.locator('.artboard').boundingBox())!
    await page.mouse.click(box.x+x,box.y+y)
    await page.getByRole('textbox',{name:'画布文字'}).fill(text)
    await page.keyboard.press('Control+Enter')
  }
  await art.focus()
  await page.keyboard.press('s')
  await drag(page,[12,18],[372,258])
  await expect(page.getByRole('combobox',{name:'画图范围'})).toHaveValue('selection')
  const before=await snapshot(page)
  expect(posts).toBe(0)
  await submit(page)
  await expect(page.getByRole('region',{name:'画图方案'})).toBeVisible()
  expect(await snapshot(page)).toBe(before)
  await expect.poll(()=>art.evaluate((c:HTMLCanvasElement)=>{
    const [r,g,b,a]=c.getContext('2d')!.getImageData(294,182,1,1).data
    return a>0&&r>g+70&&r>b+70
  })).toBe(true)
  await page.getByRole('button',{name:'应用到画布'}).click()
  await expect(page.getByText('已画到画布。可以一次撤销。')).toBeVisible()
  const after=await snapshot(page)
  expect(after).not.toBe(before)
  await expect.poll(()=>page.getByLabel('画布内容',{exact:true}).evaluate((c:HTMLCanvasElement)=>
    [...c.getContext('2d')!.getImageData(294,182,1,1).data])).toEqual([202,48,74,255])
  await page.getByRole('button',{name:'撤销',exact:true}).click()
  expect(await snapshot(page)).toBe(before)
  await page.getByRole('button',{name:'重做',exact:true}).click()
  expect(await snapshot(page)).toBe(after)
  expect(posts).toBe(1)
})

test('a detail read stays within the original scope, and editing while the draft is open makes it stale',async({page})=>{
  let posts=0,lastWidth=0
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    const payload=JSON.parse(route.request().postDataJSON().messages[1].content[1].text)
    posts++
    if(posts===1){
      lastWidth=payload.scope.width
      expect(payload.detailAvailable).toBe(true)
      expect(payload.imageRegion.width).toBe(1000)
    }else{
      expect(payload.scope.width).toBe(lastWidth)
      expect(payload.detailAvailable).toBe(false)
      expect(payload.imageRegion.width).toBeCloseTo(500,-1)
    }
    const result=posts===1?{description:'先确认左上角',inspect:{x1:0,y1:0,x2:500,y2:500}}:
      {description:'可继续画',commands:[command]}
    await route.fulfill({headers:cors,json:answer(result)})
  })
  await open(page)
  await submit(page)
  await expect(page.getByRole('button',{name:'应用到画布'})).toBeVisible()
  const before=await snapshot(page)
  await page.getByRole('button',{name:'画笔',exact:true}).click()
  await drag(page,[45,75],[95,95])
  await expect(page.getByRole('alert')).toHaveText('画布已变更。请重新发送。')
  await expect(page.getByRole('button',{name:'应用到画布'})).toHaveCount(0)
  expect(await snapshot(page)).not.toBe(before)
  expect(posts).toBe(2)
})

test('even on a narrow phone the named canvas assistant opens without horizontal page scrolling',async({page})=>{
  await page.setViewportSize({width:320,height:750})
  await open(page)
  await expect(page.getByRole('heading',{name:'帮我画'})).toBeVisible()
  await expect(page.getByRole('combobox',{name:'画图范围'})).toHaveValue('viewport')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320)
})

test('closing during a request cancels it, and reopening does not resurrect its output',async({page})=>{
  let started!:()=>void,release!:()=>void
  const requestStarted=new Promise<void>(resolve=>{started=resolve})
  const held=new Promise<void>(resolve=>{release=resolve})
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    started()
    await held
    await route.fulfill({headers:cors,json:answer({description:'不要恢复旧方案',commands:[command]})}).catch(()=>{})
  })
  await open(page)
  const before=await snapshot(page)
  await submit(page)
  await requestStarted
  await expect(page.getByText('正在准备画图方案…',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'关闭帮我画'}).click()
  release()
  await page.getByRole('button',{name:'帮我画',exact:true}).click()
  await expect(page.getByRole('heading',{name:'帮我画'})).toBeVisible()
  await expect(page.getByRole('button',{name:'应用到画布'})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled()
  expect(await snapshot(page)).toBe(before)
})

test('previous prompts and summaries are omitted when the scope is narrowed, even without an intervening edit',async({page})=>{
  const requests:Array<{scope:{width:number};context:{previous?:unknown}}>=[]
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    requests.push(JSON.parse(route.request().postDataJSON().messages[1].content[1].text))
    await route.fulfill({headers:cors,json:answer({description:'视口摘要标记',commands:[command]})})
  })
  await open(page,'只在这个较宽视口使用的指令')
  await submit(page)
  await page.getByRole('button',{name:'应用到画布'}).click()
  await expect(page.getByText('已画到画布。可以一次撤销。')).toBeVisible()
  const art=page.getByLabel('画布工具',{exact:true})
  await art.focus()
  await page.keyboard.press('s')
  await drag(page,[30,30],[280,210])
  await expect(page.getByRole('combobox',{name:'画图范围'})).toHaveValue('selection')
  await page.getByLabel('想接着画什么？').fill('现在只在小框里画')
  await submit(page)
  await expect(page.getByRole('region',{name:'画图方案'})).toBeVisible()
  expect(requests.length).toBe(2)
  expect(requests[1].scope.width).toBeLessThan(requests[0].scope.width)
  expect(requests[1].context.previous).toBeUndefined()
})

test('a new marquee invalidates a draft for the old selection even when no pixels changed',async({page})=>{
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    await route.fulfill({headers:cors,json:answer({description:'增加标记',commands:[command]})})
  })
  await open(page)
  await page.getByLabel('画布工具',{exact:true}).focus()
  await page.keyboard.press('s')
  await drag(page,[30,30],[280,210])
  await expect(page.getByRole('combobox',{name:'画图范围'})).toHaveValue('selection')
  await submit(page)
  await expect(page.getByRole('button',{name:'应用到画布'})).toBeVisible()
  const before=await snapshot(page)
  await drag(page,[390,220],[580,390])
  await expect(page.getByRole('alert')).toHaveText('选区已变更。请重新发送。')
  await expect(page.getByRole('button',{name:'应用到画布'})).toHaveCount(0)
  expect(await snapshot(page)).toBe(before)
})

test('a large sparse scope is sent as a bounded image and an oversized paint batch is refused',async({page})=>{
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    const [image,details]=route.request().postDataJSON().messages[1].content
    expect(JSON.parse(details.text).scope).toEqual({width:60000,height:40000})
    const sizing=await page.evaluate(async url=>{
      const shot=new Image()
      shot.src=url
      await shot.decode()
      return {width:shot.width,height:shot.height}
    },image.image_url.url)
    expect(sizing).toEqual({width:960,height:640})
    expect(image.image_url.url.length).toBeLessThan(1_200_000)
    await route.fulfill({headers:cors,json:answer({description:'填一大片区域',commands:[command]})})
  })
  await open(page)
  await page.getByText('文件',{exact:true}).click()
  await page.getByRole('button',{name:/新建/}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByLabel('宽度').fill('60000')
  await dialog.getByLabel('高度').fill('40000')
  await dialog.getByRole('button',{name:/新建|确定/}).click()
  await expect(dialog).toHaveCount(0)
  await page.getByLabel('画布工具',{exact:true}).focus()
  await page.keyboard.press('Control+a')
  await expect(page.getByRole('combobox',{name:'画图范围'})).toHaveValue('selection')
  const before=await snapshot(page)
  await submit(page)
  await expect(page.getByRole('alert')).toHaveText('未能预览方案。请缩小范围或把任务拆开。')
  expect(await snapshot(page)).toBe(before)
  await page.getByRole('button',{name:'撤销',exact:true}).click()
  await expect(page.getByText('960 × 600 px',{exact:true})).toBeVisible()
})

test('changing the provider credentials invalidates a prepared drawing without applying it',async({page})=>{
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    await route.fulfill({headers:cors,json:answer({description:'已有草稿',commands:[command]})})
  })
  await open(page)
  await submit(page)
  await expect(page.getByRole('button',{name:'应用到画布'})).toBeVisible()
  await page.getByRole('button',{name:'模型设置',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'模型设置'})
  await dialog.getByLabel('API Key',{exact:true}).fill('changed-fixture-key')
  await dialog.getByRole('button',{name:'保存服务商'}).click()
  await dialog.getByRole('button',{name:'关闭模型设置'}).click()
  await expect(page.getByText('模型已更换。请重新发送。')).toBeVisible()
  await expect(page.getByRole('button',{name:'应用到画布'})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled()
})

test('search and choose a non-default model by provider without changing the global default',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.setItem('webpaint:providers:1',JSON.stringify({
      providers:[
        {id:'first',name:'主服务商',base:'https://vision.example/v1',
          models:[{id:'vision-main',vision:true,enabled:true},{id:'vision-alt',vision:true,enabled:true},
            {id:'vision-disabled',vision:true,enabled:false},{id:'text-only',vision:false,enabled:true},
            ...Array.from({length:65},(_,i)=>({id:'备用-'+i,vision:true,enabled:true}))]},
        {id:'second',name:'绘图服务商',base:'https://draw.example/v1',
          models:[{id:'vision-alt',vision:true,enabled:true}]},
      ],
      defaultModel:{providerId:'first',modelId:'vision-main'},
    }))
  })
  const requests:string[]=[]
  await page.route('https://draw.example/v1/chat/completions',async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    requests.push(route.request().postDataJSON().model)
    await route.fulfill({headers:cors,json:answer({description:'备用模型草稿',commands:[command]})})
  })
  await page.goto('/')
  await expect(page.locator('.app')).toHaveAttribute('aria-busy','false')
  await page.getByRole('button',{name:'帮我画',exact:true}).click()
  const models=page.getByRole('combobox',{name:'画图模型'})
  await expect(models).toHaveValue('')
  await expect(models.locator('option:checked')).toHaveText('默认 · vision-main')
  await expect(models.locator('option')).toHaveCount(61)
  await expect(models.locator('option').filter({hasText:/vision-disabled|text-only/})).toHaveCount(0)
  await page.getByRole('searchbox',{name:'搜索画图模型'}).fill('绘图服务商')
  await expect(models.locator('option')).toHaveCount(2)
  await models.selectOption({label:'vision-alt · 绘图服务商'})
  await page.getByLabel('想接着画什么？').fill('画一个框')
  await page.getByRole('button',{name:'发送',exact:true}).click()
  await expect(page.getByText('备用模型草稿',{exact:true})).toBeVisible()
  expect(requests).toEqual(['vision-alt'])
  await models.selectOption('')
  await expect(page.getByRole('button',{name:'应用到画布'})).toHaveCount(0)
  await page.getByRole('button',{name:'关闭帮我画'}).click()
  await page.keyboard.press('Control+a')
  await page.getByRole('button',{name:'选区识别'}).click()
  await expect(page.getByRole('button',{name:'发送',exact:true})).toBeVisible()
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('webpaint:providers:1')!).defaultModel))
    .toEqual({providerId:'first',modelId:'vision-main'})
})

test('a healthy explicit image model works when no global default is configured',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.setItem('webpaint:providers:1',JSON.stringify({
      providers:[{id:'vision',name:'绘图服务商',base:'https://draw.example/v1',
        models:[{id:'vision-alt',vision:true,enabled:true}]}],
      defaultModel:null,
    }))
  })
  await page.goto('/')
  await page.getByRole('button',{name:'帮我画',exact:true}).click()
  await expect(page.getByText('请选择用于画图的模型。',{exact:true})).toBeVisible()
  await page.getByRole('combobox',{name:'画图模型'}).selectOption({label:'vision-alt · 绘图服务商'})
  await page.getByLabel('想接着画什么？').fill('画一个框')
  await expect(page.getByRole('button',{name:'发送',exact:true})).toBeEnabled()
})

test('streamed public reply is readable before the plan arrives, without raw instructions or hidden reasoning',async({page})=>{
  await page.setViewportSize({width:390,height:760})
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window),encoder=new TextEncoder()
    window.fetch=(input,...rest)=>{
      if(!String(input).startsWith('https://vision.example/v1/chat/completions'))return original(input,...rest)
      return Promise.resolve(new Response(new ReadableStream({
        start(controller){
          const emit=(delta:unknown,reason:unknown=null)=>controller.enqueue(encoder.encode(
            'data: '+JSON.stringify({choices:[{delta,finish_reason:reason}]})+'\n\n'))
          emit({reasoning_content:'不应显示的独立推理字段'})
          emit({content:'<thi'})
          emit({content:'nk>不应显示的标签内容</think>我会在右侧补一个框。\n'})
          Object.assign(window,{finishDrawingStream:()=>{
            emit({content:'```json\n'+JSON.stringify({description:'框已准备',commands:[
              {kind:'rect',x1:450,y1:400,x2:850,y2:750,fill:'#ca304a'},
            ]})+'\n```'})
            emit({},'stop')
            controller.enqueue(encoder.encode('data: [DONE]\n\n'))
            controller.close()
          }})
        },
      }),{headers:{'content-type':'text/event-stream'}}))
    }
  })
  await open(page)
  const sendButton=page.getByRole('button',{name:'发送',exact:true})
  await expect(sendButton).toHaveText('发送')
  await submit(page)
  const box=page.getByRole('region',{name:'模型回复'})
  const progress=box.getByRole('status')
  await expect(progress).toHaveText('正在准备画图方案…')
  await expect(progress).toHaveCSS('color','rgb(70, 86, 113)')
  await expect(box).toBeInViewport()
  await expect(box.getByText('我会在右侧补一个框。',{exact:true})).toBeVisible()
  await expect(box.getByText(/不应显示/)).toHaveCount(0)
  await expect(page.getByRole('button',{name:'应用到画布'})).toHaveCount(0)
  await page.evaluate(()=>(window as typeof window&{finishDrawingStream:()=>void}).finishDrawingStream())
  await expect(page.getByRole('button',{name:'应用到画布'})).toBeVisible()
  await expect(box.getByText(/commands|不应显示/)).toHaveCount(0)
})

test('a prose-only model result stays visible and cannot create a draft',async({page})=>{
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    await route.fulfill({headers:cors,json:{choices:[{message:{content:[
      {type:'text',text:'这个位置太窄，请扩大选区。'},
    ]}}]}})
  })
  await open(page)
  await submit(page)
  await expect(page.getByRole('region',{name:'模型回复'}).getByText('这个位置太窄，请扩大选区。')).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('没有返回可用的画图指令')
  await expect(page.getByRole('button',{name:'应用到画布'})).toHaveCount(0)
})

test('automatically recovers from length, refreshes context from the private draft, and keeps a scrollable history',async({page})=>{
  const calls:Array<{max_tokens:number;context:{recovery?:string;imageContainsDraft:boolean}}>=[]
  let release!:()=>void
  const held=new Promise<void>(resolve=>{release=resolve})
  let draftPixel:number[]|undefined
  const longReply=Array.from({length:24},(_,i)=>`第 ${i+1} 条公开进度：先看框的位置，再接上连线。`).join('\n')
  await page.route(endpoint,async route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    const request=route.request().postDataJSON(),parts=request.messages[1].content
    const context=JSON.parse(parts[1].text).context
    calls.push({max_tokens:request.max_tokens,context})
    if(calls.length===1)return route.fulfill({headers:cors,json:{choices:[{
      finish_reason:'length',message:{content:'先规划框和连线。\n{"commands":['},
    }]}})
    if(calls.length===2)return route.fulfill({headers:cors,json:{choices:[{message:{content:
      longReply+'\n'+JSON.stringify({description:'第一个框已预览',commands:[command],next:'加一条连线'}),
    }}]}})
    draftPixel=await page.evaluate(async url=>{
      const image=new Image();image.src=url;await image.decode()
      const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height
      const ctx=canvas.getContext('2d')!;ctx.drawImage(image,0,0)
      return [...ctx.getImageData(Math.floor(canvas.width*.72),Math.floor(canvas.height*.68),1,1).data]
    },parts[0].image_url.url)
    await held
    return route.fulfill({headers:cors,json:{choices:[{message:{content:'再加上连线。\n'+JSON.stringify({
      description:'图已准备好',commands:[{kind:'line',x1:200,y1:520,x2:450,y2:520}],
    })}}]}})
  })
  await open(page)
  const before=await snapshot(page)
  await submit(page)
  const log=page.getByRole('log',{name:'绘图步骤'})
  await expect(log.getByText('先规划框和连线。',{exact:true})).toBeVisible()
  await expect(log.getByText('第 2 / 4 轮 · 上一批未写完，改为更小的一步')).toBeAttached()
  await expect.poll(()=>draftPixel).toEqual([202,48,74,255])
  await expect(log.getByText(/第 3 \/ 4 轮/)).toBeAttached()
  expect(calls.map(r=>r.max_tokens)).toEqual([4500,8192,4500])
  expect(calls[1].context.recovery).toContain('该批未画')
  expect(calls[2].context.imageContainsDraft).toBe(true)
  expect(await snapshot(page)).toBe(before)
  expect(await log.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true)
  await log.evaluate(el=>el.scrollTop=0)
  await expect.poll(()=>log.evaluate(el=>el.scrollTop)).toBe(0)
  release()
  await expect(page.getByRole('button',{name:'应用到画布'})).toBeVisible()
  await expect(log.getByText('再加上连线。',{exact:true})).toBeAttached()
  expect(await log.evaluate(el=>el.scrollTop)).toBe(0)
  await page.getByRole('button',{name:'应用到画布'}).click()
  await expect(log.getByText('先规划框和连线。',{exact:true})).toBeAttached()
  expect(await snapshot(page)).not.toBe(before)
  await page.getByRole('button',{name:'撤销',exact:true}).click()
  expect(await snapshot(page)).toBe(before)
})
