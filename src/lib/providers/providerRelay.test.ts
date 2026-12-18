import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {test} from 'node:test'
import {allowedRelayBases,handleProviderRelay,providerRelay} from '../../../server/providerRelay.mjs'
import {connectionMode,requestProvider,RELAY_BODY_LIMIT} from './transport.ts'
import {isPublicAddress,isPublicApiBase,pinLookup,resolvePublicAddress} from '../../../server/publicHttps.mjs'
import {analyzeCrop} from '../formalize/model.ts'
import {fetchModels} from './settings.ts'

const origin='https://webpaint.cp4.fun'
const upstream='https://dashscope.aliyuncs.com/compatible-mode/v1'
const mockKey='mock-test-key'
const image='data:image/png;base64,AAAA'
const payload={
  model:'qwen-vl-max',max_tokens:4500,messages:[
    {role:'system',content:'识别。'},
    {role:'user',content:[{type:'image_url',image_url:{url:image}},{type:'text',text:'[1,4]'}]},
  ],
}
const request=(path:string,init?:RequestInit)=>new Request(origin+'/api/provider-relay/'+path,init)
const withKey=(headers?:Record<string,string>)=>({'X-WebPaint-Provider':upstream,...headers,Authorization:'Bearer '+mockKey})

test('relays use public destinations by default and support optional deployment allowlists',()=>{
  assert.equal(connectionMode({base:upstream,token:''}),'direct')
  assert.equal(allowedRelayBases('*'),null)
  assert.deepEqual([...allowedRelayBases('https://another.example/workspace/v1, https://10.1.2.3/v1, http://insecure.example/v1, https://localhost/v1')!],['https://another.example/workspace/v1'])
  assert.equal(allowedRelayBases('')?.size,0)
})
test('relay only sends the key to the fixed vendor path and strips other headers and cacheability',async()=>{
  const res=await providerRelay(request('models',{headers:withKey({Cookie:'secret',Origin:origin,'Sec-Fetch-Site':'same-origin'})}),'models',async(url,opts)=>{
    assert.equal(url,upstream+'/models')
    assert.equal(opts?.method,'GET')
    assert.equal(opts?.redirect,'error')
    assert.equal(opts?.cache,'no-store')
    const h=new Headers(opts?.headers)
    assert.equal(h.get('authorization'),'Bearer '+mockKey)
    assert.equal(h.get('cookie'),null)
    assert.equal(h.get('origin'),null)
    return Response.json({data:[{id:'test'}]},{headers:{'Set-Cookie':'secret','Access-Control-Allow-Origin':'*','Cache-Control':'public'}})
  })
  assert.deepEqual(await res.json(),{data:[{id:'test'}]})
  assert.match(res.headers.get('cache-control')??'',/no-store/)
  assert.equal(res.headers.get('set-cookie'),null)
  assert.equal(res.headers.get('access-control-allow-origin'),null)
})
test('unauthenticated requests, wrong methods, forged cross-site destinations and oversize are rejected before fetch',async()=>{
  const noCall:typeof fetch=()=>Promise.reject(new Error('must not contact upstream'))
  const statuses=[
    [request('models'),'models',401],
        [request('models',{headers:withKey({Origin:'https://other.example'})}),'models',403],
    [request('models',{headers:withKey({'X-WebPaint-Provider':'https://evil.example/v1'})}),'models',403],
    [request('models',{headers:withKey({'X-WebPaint-Provider':'https://127.0.0.1/v1'})}),'models',403],
    [request('models',{headers:withKey({'X-WebPaint-Provider':upstream+'/../models'})}),'models',403],
    [request('models',{headers:withKey({'Sec-Fetch-Site':'same-site'})}),'models',403],
    [request('models?url=https://evil.example',{headers:withKey()}),'models',400],
    [request('models',{method:'POST',headers:withKey()}),'models',405],
    [request('chat/completions',{method:'POST',headers:withKey({'Content-Type':'application/json','Content-Length':String(RELAY_BODY_LIMIT+1)})}),'chat/completions',413],
    [request('chat/completions',{method:'POST',headers:withKey({'Content-Type':'application/json'}),body:' '.repeat(RELAY_BODY_LIMIT+1)}),'chat/completions',413],
  ] as const
  for(const [req,op,expected] of statuses)assert.equal((await providerRelay(req,op,noCall,allowedRelayBases(upstream))).status,expected)
})
test('recognition forwards only bounded inline image and text; refuses external image URLs',async()=>{
  const post=(body:unknown)=>request('chat/completions',{method:'POST',headers:withKey({'content-type':'application/json'}),body:JSON.stringify(body)})
  const result=await providerRelay(post(payload),'chat/completions',async(url,opts)=>{
    assert.equal(url,upstream+'/chat/completions')
    assert.equal(opts?.method,'POST')
    assert.deepEqual(JSON.parse(String(opts?.body)),payload)
    return Response.json({choices:[{message:{content:'{}'}}]})
  })
  assert.equal(result.status,200)
  const external=structuredClone(payload)
  ;(external.messages[1].content as {type:string;image_url:{url:string}}[])[0].image_url.url='https://evil.example/image'
  assert.equal((await providerRelay(post(external),'chat/completions')).status,400)
})
test('non-JSON redirect responses are not forwarded; bounded provider failures return status safely',async()=>{
  const req=request('models',{headers:withKey()})
  const redirect=await providerRelay(req,'models',async()=>Response.redirect('https://evil.example'))
  assert.equal(redirect.status,502)
  assert.equal(redirect.headers.get('location'),null)
  const denied=await providerRelay(req,'models',async()=>Response.json({error:{message:'invalid key'}},{status:401}))
  assert.equal(denied.status,401)
  const huge=await providerRelay(req,'models',async()=>new Response(' '.repeat(1_000_001)))
  assert.equal(huge.status,502)
})
test('app sends list and image/text requests via same origin and blocks oversize before upload',async()=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'location',{configurable:true,value:new URL(origin)})
  try {
    const signal=new AbortController().signal
    const discovered=await fetchModels(upstream,mockKey,signal,async(url,opts)=>{
      assert.equal(String(url),origin+'/api/provider-relay/models')
      assert.equal(new Headers(opts?.headers).get('authorization'),'Bearer '+mockKey)
      return Response.json({data:[{id:'qwen-vl-max'}]})
    },'relay')
    assert.equal(discovered[0].id,'qwen-vl-max')
    const settings={base:upstream,token:mockKey,model:'qwen-vl-max',connection:'relay' as const}
    await analyzeCrop(image,settings,signal,async(url,opts)=>{
      assert.equal(String(url),origin+'/api/provider-relay/chat/completions')
      assert.equal(opts?.redirect,'error')
      const body=JSON.parse(String(opts?.body))
      assert.equal(body.messages[1].content[0].image_url.url,image)
      assert.match(body.messages[1].content[1].text,/\[1,4\]/)
      return Response.json({choices:[{message:{content:'{"transcription":"[1,4]"}'}}]})
    },{width:100,height:100,notes:[{text:'[1,4]',rect:{x:2,y:2,width:30,height:10}}]})
    await assert.rejects(analyzeCrop('data:image/png;base64,'+'A'.repeat(RELAY_BODY_LIMIT),settings,signal,
      async()=>{throw Error('network must not run')}),/缩小选区/)
  }finally {
    if(saved)Object.defineProperty(globalThis,'location',saved)
    else Reflect.deleteProperty(globalThis,'location')
  }
})

test('neither provider URLs nor bearer credentials are classified by subscription plan',async()=>{
  const signal=new AbortController().signal
  const base='https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',token='sk-sp-example-only'
  const models=await fetchModels(base,token,signal,async(url,options)=>{
    assert.equal(String(url),base+'/models')
    assert.equal(new Headers(options?.headers).get('authorization'),'Bearer '+token)
    return Response.json({data:[{id:'vision'}]})
  })
  assert.equal(models[0].id,'vision')
  const anyPublic=await providerRelay(request('models',{headers:{...withKey({'X-WebPaint-Provider':base}),Authorization:'Bearer '+token}}),'models',
    async (url,options)=>{
      assert.equal(url,base+'/models')
      assert.equal(new Headers(options?.headers).get('authorization'),'Bearer '+token)
      return Response.json({data:[]})
    },null)
  assert.equal(anyPublic.status,200)
})

test('network checks reject local and special-purpose addresses, even among mixed DNS answers',async()=>{
  for(const address of [
    '127.0.0.1','10.0.0.1','169.254.169.254','100.100.100.200','172.16.0.1','192.168.1.1',
    '168.63.129.16','0.0.0.0','224.5.0.0','::1','::ffff:10.0.0.1','fd00:ec2::254',
    'fe80::1','2002:7f00:1::1','2001:db8::1','3fff::1','64:ff9b::7f00:1',
  ])assert.equal(isPublicAddress(address),false,address)
  for(const address of ['1.1.1.1','2606:4700:4700::1111'])assert.equal(isPublicAddress(address),true,address)
  for(const base of ['https://localhost/v1','https://0x7f000001/v1','https://example.org/%2fsecret/v1',
    'https://test.home.arpa/v1','https://host.internal/v1','https://[::ffff:127.0.0.1]/v1','https://api.example.org:8443/v1'])
    assert.equal(isPublicApiBase(base),false,base)
  const aborter=new AbortController()
  await assert.rejects(resolvePublicAddress('public.example',aborter.signal,async()=>[
    {address:'1.1.1.1',family:4},{address:'127.0.0.1',family:4},
  ]))
  const pinned=await resolvePublicAddress('public.example',aborter.signal,async()=>[{address:'1.1.1.1',family:4}])
  const lookup=pinLookup('public.example',pinned)
  lookup('public.example',{all:true},(error,value)=>{assert.equal(error,null);assert.deepEqual(value,[pinned])})
  lookup('redirect.example',{},error=>assert.ok(error))
  aborter.abort()
  await assert.rejects(resolvePublicAddress('public.example',aborter.signal,async()=>{throw Error('must not resolve')}),/aborted/i)
})

test('same generic routes can serve a second approved provider and never retry directly on denial',async()=>{
  const base='https://provider.example/custom/v1'
  const approved=allowedRelayBases(base)
  const response=await providerRelay(request('models',{headers:withKey({'X-WebPaint-Provider':base})}),'models',
    async(url,options)=>{
      assert.equal(url,base+'/models')
      assert.equal(new Headers(options?.headers).get('Authorization'),'Bearer '+mockKey)
      return Response.json({data:[]})
    },approved)
  assert.equal(response.status,200)
  let called=0
  const saved=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'location',{configurable:true,value:new URL(origin)})
  try {
    await assert.rejects(requestProvider({base,token:mockKey,connection:'relay'},'models',new AbortController().signal,undefined,
      async(url,options)=>{
        called++
        assert.equal(String(url),origin+'/api/provider-relay/models')
        assert.equal(new Headers(options?.headers).get('X-WebPaint-Provider'),base)
        return Response.json({error:{message:'denied'}},{status:403,headers:{'x-webpaint-relay':'provider-not-allowed'}})
      }),/未加入/)
    assert.equal(called,1)
    const direct=await requestProvider({base,token:mockKey,connection:'direct'},'models',new AbortController().signal,undefined,
      async(url,options)=>{
        assert.equal(String(url),base+'/models')
        assert.equal(new Headers(options?.headers).has('X-WebPaint-Provider'),false)
        return Response.json({data:[]})
      })
    assert.equal(direct.status,200)
  }finally{
    if(saved)Object.defineProperty(globalThis,'location',saved)
    else Reflect.deleteProperty(globalThis,'location')
  }
})


test('the deployed Node handler accepts an HTTP request and returns a guarded JSON response',async()=>{
  const server=createServer(handleProviderRelay('models'))
  try{
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject)
      server.listen(0,'127.0.0.1',resolve)
    })
    const bound=server.address()
    assert.ok(bound&&typeof bound==='object')
    const origin='http://127.0.0.1:'+bound.port
    const response=await fetch(origin+'/api/provider-relay/models',{headers:{'x-forwarded-proto':'http','Origin':origin}})
    assert.equal(response.status,401)
    assert.equal(response.headers.get('content-type'),'application/json; charset=utf-8')
    const forbidden=await fetch(origin+'/api/provider-relay/models',{headers:{
      'x-forwarded-proto':'http','Origin':origin,Authorization:'Bearer fixture',
      'X-WebPaint-Provider':'https://127.0.0.1/v1',
    }})
    assert.equal(forbidden.status,403)
    assert.equal(forbidden.headers.get('x-webpaint-relay'),'destination-not-public')
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  }
})

const streamingRequest=(value:unknown={...payload,stream:true})=>request('chat/completions',{
  method:'POST',headers:withKey({'content-type':'application/json'}),body:JSON.stringify(value),
})
const sseHeaders={'content-type':'text/event-stream','Set-Cookie':'secret','Access-Control-Allow-Origin':'*','X-Upstream':'private'}
const utf8=new TextEncoder()

test('SSE opt-in accepts only boolean true and accepts bounded JSON fallback',async()=>{
  let called=0
  const respond:typeof fetch=async(url,options)=>{
    called++
    assert.equal(url,upstream+'/chat/completions')
    assert.equal(new Headers(options?.headers).get('accept'),'text/event-stream, application/json')
    assert.deepEqual(JSON.parse(String(options?.body)),{...payload,stream:true})
    return Response.json({choices:[]})
  }
  for(const invalid of [false,'true',null,1]){
    assert.equal((await providerRelay(streamingRequest({...payload,stream:invalid}),'chat/completions',respond)).status,400)
  }
  const result=await providerRelay(streamingRequest(),'chat/completions',respond)
  assert.equal(called,1)
  assert.deepEqual(await result.json(),{choices:[]})
})

test('relay preserves only the allowed drawing-recovery budget',async()=>{
  let calls=0
  const respond:typeof fetch=async(_url,options)=>{
    calls++
    assert.equal(JSON.parse(String(options?.body)).max_tokens,8192)
    return Response.json({choices:[]})
  }
  assert.equal((await providerRelay(streamingRequest({...payload,stream:true,max_tokens:8192}),'chat/completions',respond)).status,200)
  for(const invalid of [8193,99999,'8192']){
    assert.equal((await providerRelay(streamingRequest({...payload,stream:true,max_tokens:invalid}),'chat/completions',respond)).status,400)
  }
  assert.equal(calls,1)
})

test('SSE relay passes a split UTF-8 event before upstream closes and discards upstream headers',async()=>{
  let source!:ReadableStreamDefaultController<Uint8Array>
  const stream=new ReadableStream<Uint8Array>({start(controller){source=controller}})
  const data=utf8.encode('data: {"piece":"图"}\n\ndata: [DONE]\n\n')
  const split=data.indexOf(0xe5)+1
  assert.ok(split>0)
  const result=await providerRelay(streamingRequest(),'chat/completions',async()=>
    new Response(stream,{headers:sseHeaders}))
  assert.equal(result.headers.get('content-type'),'text/event-stream; charset=utf-8')
  assert.match(result.headers.get('cache-control')??'',/no-store/)
  for(const name of ['set-cookie','access-control-allow-origin','x-upstream','content-length'])
    assert.equal(result.headers.get(name),null)
  const reader=result.body!.getReader()
  source.enqueue(data.subarray(0,split))
  assert.deepEqual((await reader.read()).value,data.subarray(0,split))
  source.enqueue(data.subarray(split))
  assert.deepEqual((await reader.read()).value,data.subarray(split))
  source.close()
  assert.equal((await reader.read()).done,true)
})

test('SSE relay caps cumulative response bytes and closes its upstream',async()=>{
  let source!:ReadableStreamDefaultController<Uint8Array>
  let canceled=false
  const result=await providerRelay(streamingRequest(),'chat/completions',async()=>new Response(
    new ReadableStream({start(controller){source=controller},cancel(){canceled=true}}),{headers:sseHeaders}))
  const reader=result.body!.getReader()
  source.enqueue(new Uint8Array(750_000))
  assert.equal((await reader.read()).value?.byteLength,750_000)
  source.enqueue(new Uint8Array(250_001))
  await assert.rejects(reader.read())
  assert.equal(canceled,true)
})

test('deployed Node adapter delivers SSE before upstream EOF and closes upstream on browser abort',{timeout:5000},async()=>{
  const downstream=new AbortController()
  let upstreamSignal:AbortSignal|undefined
  let markCancel!:()=>void
  const canceled=new Promise<void>(resolve=>markCancel=resolve)
  // Test-only transport injection; production entry points use the one-argument adapter.
  const makeHandler=handleProviderRelay as (op:'chat/completions',send:typeof fetch)=>ReturnType<typeof handleProviderRelay>
  const server=createServer(makeHandler('chat/completions',async(_url,opts)=>{
    upstreamSignal=opts?.signal??undefined
    return new Response(new ReadableStream({
      start(controller){controller.enqueue(utf8.encode('data: {"first":true}\n\n'))},
      cancel(){markCancel()},
    }),{headers:sseHeaders})
  }))
  try{
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject)
      server.listen(0,'127.0.0.1',resolve)
    })
    const bound=server.address()
    assert.ok(bound&&typeof bound==='object')
    const origin='http://127.0.0.1:'+bound.port
    const response=await fetch(origin+'/api/provider-relay/chat/completions',{
      method:'POST',headers:withKey({'content-type':'application/json','x-forwarded-proto':'http',Origin:origin}),
      body:JSON.stringify({...payload,stream:true}),signal:downstream.signal,
    })
    assert.equal(response.status,200)
    assert.equal(response.headers.get('content-type'),'text/event-stream; charset=utf-8')
    const reader=response.body!.getReader()
    assert.equal(new TextDecoder().decode((await reader.read()).value),'data: {"first":true}\n\n')
    assert.equal(upstreamSignal?.aborted,false)
    downstream.abort()
    await canceled
    assert.equal(upstreamSignal?.aborted,true)
  }finally{
    downstream.abort()
    server.closeAllConnections()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  }
})
