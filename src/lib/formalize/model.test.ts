import test from 'node:test'
import assert from 'node:assert/strict'
import { example, localDraft, triangleLayout, mergeRecognizedInputs, recognizedInputs, emptyDraft, parseVisionOutput, analyzeCrop, variant, visionEndpoint } from './model.ts'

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

test('semantic parser rejects empty output, never accepts model-generated SVG as a diagram', () => {
  assert.throws(() => parseVisionOutput('{"title":"bad","question":""}'), /没有识别/)
  assert.throws(() => parseVisionOutput('not a JSON object'), /无法读取/)
  assert.equal(parseVisionOutput('```json\n{"question":"test", "triangle":{"corner":"<svg>", "vertical":"B", "horizontal":"C"}}\n```').triangle, null)
  assert.equal(parseVisionOutput('{"question":"test", "triangle":{"corner":"A", "vertical":"B", "horizontal":"C", "run":0}}').triangle!.run, null)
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
    return Response.json({ choices: [{ message: { content: '{"question":"图中已经给出的题干。"}' } }] })
  }
  assert.equal((await analyzeCrop(image, { base: 'https://vision.example/v1/', token: 'test', model: 'vision-test' }, signal, mock)).provenance, '视觉模型')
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
  assert.equal(result.question,'')
  assert.equal(result.answer,'')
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
  assert.equal(response.question,'')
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


test('recognition fills all available inputs but never attaches answers to a conflicting manual question',()=>{
  const incoming=parseVisionOutput(JSON.stringify({title:'练习',question:'求 x',givens:'x+2=4',target:'x',answer:'2',reasoning:'两边减去 2'}))
  const initial=mergeRecognizedInputs(emptyDraft(),recognizedInputs(incoming),new Set(),new Set())
  assert.deepEqual(initial.changed,['title','question','givens','target','answer','reasoning'])
  assert.equal(initial.draft.answer,'2')
  const manuallyCleared={...initial.draft,answer:''}
  const preserved=mergeRecognizedInputs(manuallyCleared,recognizedInputs(incoming),new Set(['answer']),initial.auto)
  assert.equal(preserved.draft.answer,'')
  const conflicting=mergeRecognizedInputs(emptyDraft('一个不相关的问题'),recognizedInputs(incoming),new Set(),new Set())
  assert.equal(conflicting.draft.question,'一个不相关的问题')
  assert.equal(conflicting.draft.answer,'')
  assert.equal(conflicting.draft.givens,'')
  const explicit=mergeRecognizedInputs({...conflicting.draft,answer:'原答案'},recognizedInputs({...incoming,answer:''}),new Set(),new Set(),true)
  assert.equal(explicit.draft.question,'求 x')
  assert.equal(explicit.draft.answer,'')
})

test('a diagram fills its title and observed relationships, but not missing exercise fields',()=>{
  const bounds={x:10,y:20,width:100,height:60}
  const report=parseVisionOutput(JSON.stringify({title:'流程图',answer:'不应出现在纯图里',diagram:{
    nodes:[{id:'first',label:'开始',shape:'box',bounds},{id:'last',label:'结束',shape:'box',bounds:{...bounds,y:240}}],
    edges:[{from:'first',to:'last',arrow:true}],
  }}))
  const prefill=recognizedInputs(report)
  assert.equal(prefill.title,'流程图')
  assert.match(prefill.givens,/开始/)
  assert.match(prefill.givens,/结束/)
  assert.equal(prefill.question,'')
  assert.equal(prefill.answer,'')
})
