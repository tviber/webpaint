import test from 'node:test'
import assert from 'node:assert/strict'
import {readDrawingResult,requestDrawing} from './agent.ts'
import type {DrawingFrame} from '../paint/types.ts'

const scope={x:-400,y:120,width:300,height:200}
const style={color:'#345678',width:4}
const frame:DrawingFrame={scope,image:'data:image/png;base64,QUJD',imageWidth:300,imageHeight:200,revision:7,
  notes:[{text:'请保留这个标题',rect:{x:10,y:20,width:60,height:15}},
    {text:'范围外的文字',rect:{x:280,y:20,width:60,height:15}}]}
const preference={base:'https://vision.example/v1',model:'vision-test',token:''}
const json=(data:unknown)=>JSON.stringify(data)
const mockResponse=(data:unknown)=>Response.json({choices:[{message:{content:json(data)}}]})

test('commands use relative content coordinates even with a negative absolute canvas origin',()=>{
  const result=readDrawingResult(json({description:'完成草稿',commands:[
    {kind:'arrow',x1:100,y1:200,x2:450,y2:600},
    {kind:'text',x:500,y:600,size:20,text:'新节点'},
    {kind:'path',points:[[0,0],[500,600]],stroke:'#FEDCBA',width:3},
  ]}),scope,style,false)
  assert.deepEqual(result,{description:'完成草稿',commands:[
    {kind:'arrow',x1:30,y1:40,x2:135,y2:120,stroke:style.color,width:4},
    {kind:'text',x:150,y:120,size:20,text:'新节点',color:style.color},
    {kind:'path',points:[{x:0,y:0},{x:150,y:120}],stroke:'#fedcba',width:3},
  ]})
})

test('an invalid operation rejects the whole proposal; opaque markup is never an executable command',()=>{
  const line={kind:'line',x1:1,x2:900,y1:50,y2:50}
  for(const bad of [
    {kind:'erase',x1:0,y1:0,x2:1000,y2:1000},
    {...line,x2:1001},{...line,width:10000},{...line,stroke:'blue'},
    {kind:'text',x:-4,y:100,text:'outside'},{kind:'text',x:10,y:100,text:'a'.repeat(201)},
    {kind:'path',points:Array.from({length:65},(_,i)=>[i,i])},
    {kind:'path',points:[[1,20]]},
  ]){
    assert.throws(()=>readDrawingResult(json({description:'无效',commands:[line,bad]}),scope,style,false),/无效或越界/)
  }
  assert.throws(()=>readDrawingResult(json({commands:Array(49).fill(line)}),scope,style,false),/无效或越界/)
  assert.throws(()=>readDrawingResult(json({inspect:{x1:0,y1:0,x2:999,y2:999}}),scope,style,true),/缩小|较小/)
  assert.throws(()=>readDrawingResult(json({inspect:{x1:0,y1:0,x2:400,y2:400},commands:[line]}),scope,style,true),/无效或越界/)
})

test('first request sends only scoped notes and one screenshot; a detail turn remains in the authorized coordinates',async()=>{
  const sent:any[]=[]
  const signal=new AbortController().signal
  const result=await requestDrawing({instruction:'补一个框',frame,style,provider:preference,signal,
    lastApplied:{instruction:'a'.repeat(2000),description:'b'.repeat(2000)},
    captureDetail:r=>({scope:{...r,x:r.x+scope.x,y:r.y+scope.y},image:'data:image/png;base64,REVG',
      notes:[],imageWidth:320,imageHeight:200,revision:frame.revision})
  },async(_input,init)=>{
    const req=JSON.parse(String(init?.body))
    assert.equal(req.messages.length,2)
    assert.doesNotMatch(req.messages[0].content,/线段树|数学题|示例/)
    const parts=req.messages[1].content
    assert.equal(parts.length,2)
    sent.push({image:parts[0].image_url.url,...JSON.parse(parts[1].text)})
    return sent.length===1?mockResponse({description:'保留右侧空白',inspect:{x1:400,y1:100,x2:800,y2:300}}):
      mockResponse({description:'已补框',commands:[{kind:'rect',x1:420,y1:130,x2:780,y2:290}]})
  })
  assert.equal(sent.length,2)
  assert.deepEqual(sent[0].notes.map((n:{text:string})=>n.text),['请保留这个标题'])
  assert.equal(sent[0].context.previous.instruction.length,300)
  assert.deepEqual(sent[1].imageRegion,{x:400,y:100,width:400,height:200})
  assert.equal(sent[1].detailAvailable,false)
  assert.equal(sent[1].context.overview,'保留右侧空白')
  assert.equal(sent[1].image,'data:image/png;base64,REVG')
  assert.deepEqual(result.commands[0],{kind:'rect',x1:126,y1:26,x2:234,y2:58,stroke:style.color,width:4})
})

test('a stale detail and a cancelled request never send a second inference',async()=>{
  for(const cancel of [false,true]){
    let count=0
    const controller=new AbortController()
    await assert.rejects(requestDrawing({instruction:'补充',frame,style,provider:preference,signal:controller.signal,
      captureDetail:r=>({...frame,scope:{...r,x:r.x+scope.x,y:r.y+scope.y},revision:999}),
    },async()=>{
      count++
      if(cancel)controller.abort()
      return mockResponse({inspect:{x1:100,y1:100,x2:500,y2:500}})
    }),{message:cancel?/abort/i:/画布已变更/})
    assert.equal(count,1)
  }
})

test('drawing parses a public reply around one fenced plan without taking braces inside quoted labels as commands',()=>{
  const raw='<think>hidden scratchpad {"commands":[]}</think>先加一个框。\n'+
    '```json\n'+json({description:'补上标签',commands:[{kind:'text',x:30,y:40,text:'集合 {A, B}，引用 "x"'}]})+
    '\n```\n以上是草稿。'
  const result=readDrawingResult(raw,scope,style,false)
  assert.deepEqual(result,{description:'补上标签',commands:[{kind:'text',x:9,y:8,text:'集合 {A, B}，引用 "x"',color:style.color,size:22}]})
  const literal=readDrawingResult(json({commands:[{kind:'text',x:8,y:9,text:'<think>literal label</think>'}]}),scope,style,false)
  assert.equal('commands' in literal && literal.commands[0].kind==='text' && literal.commands[0].text,'<think>literal label</think>')
  assert.throws(()=>readDrawingResult('文字\n{"commands":[',scope,style,false),/没有写完/)
  assert.throws(()=>readDrawingResult('文字',scope,style,false),/没有返回可用/)
  assert.throws(()=>readDrawingResult('{"description":"a","commands":[]} {"description":"b","commands":[]}',scope,style,false),/多个/)
})

test('a streaming completion yields public content before completion and suppresses vendor reasoning',async()=>{
  const updates:string[]=[]
  const wire=(delta:unknown,reason:unknown=null)=>'data: '+json({choices:[{delta,finish_reason:reason}]})+'\r\n\r\n'
  const frames=[
    wire({reasoning_content:'不公开的内容'}),
    wire({content:'先加一个框。\n'}),
    wire({content:'```json\n'+json({description:'框已准备',commands:[
      {kind:'rect',x1:100,y1:100,x2:300,y2:300},
    ]})+'\n```'}),
    wire({},'stop'),'data: [DONE]\r\n\r\n',
  ]
  let n=0
  const result=await requestDrawing({instruction:'框',frame,style,provider:preference,signal:new AbortController().signal,
    onReply:text=>updates.push(text),
  },async(_target,init)=>{
    assert.equal(JSON.parse(String(init?.body)).stream,true)
    const all=new TextEncoder().encode(frames.join(''))
    return new Response(new ReadableStream({pull(controller){
      if(n>=all.length)controller.close()
      else {controller.enqueue(all.slice(n,n+3));n+=3}
    }}),{headers:{'content-type':'text/event-stream; charset=utf-8'}})
  })
  assert.equal(updates[0],'先加一个框。')
  assert.doesNotMatch(updates.join(' '),/不公开|commands/)
  assert.equal(result.commands[0].kind,'rect')
})

test('explicit stream rejection retries as JSON, with public text parts accepted and truncated streams rejected',async()=>{
  const base={instruction:'框',frame,style,provider:preference,signal:new AbortController().signal,onReply:()=>{}}
  let attempts=0
  const result=await requestDrawing(base,async(_input,init)=>{
    const body=JSON.parse(String(init?.body))
    if(++attempts===1){
      assert.equal(body.stream,true)
      return Response.json({error:{param:'stream',message:'stream is not supported'}},{status:400})
    }
    assert.equal(body.stream,undefined)
    return Response.json({choices:[{message:{content:[
      {type:'text',text:'先加一条线。\n'},
      {type:'text',text:json({description:'完成',commands:[{kind:'line',x1:100,y1:100,x2:300,y2:300}]})},
    ]}}]})
  })
  assert.equal(attempts,2)
  assert.equal(result.commands[0].kind,'line')
  for(const finish of [null,'length']){
    const wire='data: '+json({choices:[{delta:{content:'{"commands":[]}'},finish_reason:finish}]})+'\n\n'
    await assert.rejects(requestDrawing(base,async()=>new Response(wire,{headers:{'content-type':'text/event-stream'}})),
      finish===null?/中途断开/:/没有写完/)
  }
})
