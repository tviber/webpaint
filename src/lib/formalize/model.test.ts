import test from 'node:test'
import assert from 'node:assert/strict'
import { example, localDraft, triangleLayout, readCards, parseVisionOutput, analyzeCrop, variant, visionEndpoint } from './model.ts'

test('the reference example deterministically reconstructs the 6–8–10 triangle', () => {
  const result = localDraft(example)
  assert.equal(result.provenance, '本地规则')
  assert.equal(result.answer, 'AB = 10')
  assert.deepEqual(result.triangle, { corner: 'C', vertical: 'A', horizontal: 'B', rise: 6, run: 8 })
  const layout = triangleLayout(result.triangle!)
  assert.equal(layout.actualRatio, true)
  assert.equal((layout.cy - layout.vy) / (layout.hx - layout.x), 0.75)
  assert.equal(variant(result)?.answer, 'AB = 15')
})

test('supports another right corner and fullwidth digits; does not invent a different target', () => {
  assert.equal(localDraft('∠A＝９０°，BA＝５，CA＝１２，求 CB。').answer, 'BC = 13')
  assert.equal(localDraft('∠A=90°，BA=5，CA=12，求面积。').answer, '')
})

test('unknown, contradictory or unitful input stays a manual draft', () => {
  for (const input of [
    '某物体沿斜坡滑下。',
    '∠C=90°，AC=1m，BC=2cm，求 AB。',
    '∠C=90°，AC=2，CA=3，BC=4，求 AB。',
    '∠C=90°，AC=1/2，BC=2，求 AB。',
  ]) {
    assert.equal(localDraft(input).answer, '', input)
    assert.equal(localDraft(input).provenance, '手动', input)
  }
})

test('recognition accepts only bounded dynamic fields, not preset top-level fields or diagram markup', () => {
  assert.throws(() => parseVisionOutput(JSON.stringify({title:'only',question:'ignored'})), /没有识别/)
  assert.throws(() => parseVisionOutput('not a JSON object'), /无法读取/)
  const fields=[{label:' 负责人 ',value:' 小周 '},{label:' ',value:'x'},{label:'empty',value:''},
    {label:'nested',value:{x:'y'}},{label:'负责人',value:'小刘'},{label:'记录',value:'a'.repeat(4000)}]
  const result=parseVisionOutput(JSON.stringify({title:'交接',fields,diagram:'<svg/>',triangle:{corner:'A'}}))
  assert.deepEqual(result.fields, [{label:'负责人',value:'小周'},{label:'负责人',value:'小刘'},{label:'记录',value:'a'.repeat(3200)}])
  assert.equal(result.diagram,null)
  assert.deepEqual(Object.keys(result),['title','fields','transcription','diagram'])
})

test('explicit vision request sends the crop only, excludes credentials and rejects redirects', async () => {
  const signal = new AbortController().signal
  const image = 'data:image/png;base64,iVBORw0KGgo='
  const mock: typeof fetch = async (input, options) => {
    assert.equal(String(input), 'https://vision.example/v1/chat/completions')
    assert.equal(options?.credentials, 'omit')
    assert.equal(options?.redirect, 'error')
    assert.equal(options?.signal, signal)
    assert.equal((options?.headers as Record<string,string>).Authorization, 'Bearer test')
    const request = JSON.parse(String(options?.body))
    assert.deepEqual(request.messages[1].content, [{ type: 'image_url', image_url: { url: image } }])
    assert.equal(request.model, 'vision-test')
    assert.equal(request.messages.length,2)
    assert.equal(request.messages[0].role,'system')
    assert.match(request.messages[0].content,/fields/)
    assert.doesNotMatch(request.messages[0].content,/线段树|数学|三角形|题干|所求|(?:^|[^a-z])(?:question|givens|answer|triangle)(?:[^a-z]|$)|例如|示例/i)
    return Response.json({ choices: [{ message: { content: '{"fields":[{"label":"提醒","value":"明天交接。"}]}' } }] })
  }
  assert.equal((await analyzeCrop(image, { base: 'https://vision.example/v1/', token: 'test', model: 'vision-test' }, signal, mock)).fields[0].value, '明天交接。')
  assert.equal(String(visionEndpoint('https://vision.example')), 'https://vision.example/v1/chat/completions')
  assert.throws(() => visionEndpoint('http://vision.example/v1'), /HTTPS/)
  assert.throws(() => visionEndpoint('https://someone:password@vision.example/v1'), /账号密码/)
})

test('a diagram stays a diagram; validates nodes and preserves drawn connections including cycles', () => {
  const bounds={x:35,y:45,width:110,height:90}
  const result=parseVisionOutput(JSON.stringify({title:'流程图',transcription:'入口\n验证',diagram:{
    nodes:[
      {id:'a',label:'入口',shape:'box',bounds},
      {id:'b',label:'验证',shape:'diamond',bounds:{...bounds,x:300}},
      {id:'a',label:'重复',shape:'ellipse',bounds},
      {id:'injected',label:'unsafe',shape:'svg',bounds},
      {id:'out',label:'越界',shape:'box',bounds:{...bounds,x:950}},
    ],
    edges:[
      {from:'a',to:'b',arrow:true},{from:'b',to:'a',arrow:true,label:'重试'},
      {from:'a',to:'b',arrow:true},{from:'b',to:'out',arrow:true},
    ],
  }}))
  assert.deepEqual(result.fields,[])
  assert.deepEqual(result.diagram?.nodes.map(n=>n.id),['a','b'])
  assert.deepEqual(result.diagram?.edges.map(e=>[e.from,e.to,e.label]),[['a','b',''],['b','a','重试']])
})

test('empty API key is optional and canvas evidence contains only in-crop text and coordinates', async () => {
  const image='data:image/png;base64,iVBORw0KGgo='
  const note={text:'[1,4]',rect:{x:6,y:12,width:20,height:10}}
  const response=await analyzeCrop(image,{base:'https://vision.example/v1',model:'multimodal',token:''},
    new AbortController().signal,async (_,options)=>{
      const headers=new Headers(options?.headers)
      assert.equal(headers.has('Authorization'),false)
      const message=JSON.parse(String(options?.body)).messages[1]
      assert.deepEqual(message.content.map((item:{type:string})=>item.type),['image_url','text'])
      assert.deepEqual(JSON.parse(message.content[1].text),{imagePixels:{width:60,height:80},canvasText:[note]})
      return Response.json({choices:[{message:{content:'{"transcription":"[1,4]"}'}}]})
    },{width:60,height:80,notes:[note,{text:'不能发送',rect:{x:50,y:20,width:20,height:15}}]})
  assert.equal(response.transcription,'[1,4]')
  assert.deepEqual(response.fields,[])
})

test('retries with max_completion_tokens only on an explicit unsupported-parameter response',async()=>{
  const calls:string[]=[]
  const recognition=await analyzeCrop('data:image/png;base64,iVBORw0KGgo=',{base:'https://vision.example/v1',model:'vision',token:'test'},
    new AbortController().signal,async (_url,options)=>{
      const request=JSON.parse(String(options?.body))
      calls.push(request.max_tokens?'old':'new')
      if(calls.length===1)return Response.json({error:{param:'max_tokens',message:'Unsupported: use max_completion_tokens'}},{status:400})
      assert.equal(request.max_completion_tokens,4500)
      return Response.json({choices:[{message:{content:'{"transcription":"你好"}'}}]})
    })
  assert.deepEqual(calls,['old','new'])
  assert.equal(recognition.transcription,'你好')
})


test('old cards migrate nonempty fields while keeping the source, diagram and local triangle',()=>{
  const base={id:'saved',image:'original',createdAt:10,revisedAt:20,parentId:'parent',transcription:'原文'}
  const triangle={corner:'C',vertical:'A',horizontal:'B',rise:6,run:8}
  const draft={title:'存档',question:'原题',givens:'',target:'条件',answer:'',reasoning:'过程',triangle}
  const [migrated]=readCards([{...base,draft}])
  assert.deepEqual(migrated,{...base,draft:{title:'存档',triangle,fields:[
    {label:'题干',value:'原题'},{label:'所求',value:'条件'},{label:'解析',value:'过程'},
  ]}})
  assert.deepEqual(readCards([migrated])[0],migrated)
})
