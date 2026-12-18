import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {test} from 'node:test'
import {allowedRelayBases,handleProviderRelay,providerRelay} from '../../../server/providerRelay.mjs'
import {DASHSCOPE_PAYG_BASE,defaultConnection,isRestrictedAlibabaPlan,requestProvider,RELAY_BODY_LIMIT} from './transport.ts'
import {analyzeCrop} from '../formalize/model.ts'
import {fetchModels} from './settings.ts'

const origin='https://webpaint.cp4.fun'
const upstream=DASHSCOPE_PAYG_BASE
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

test('relay destinations are deployment configuration, never picked by arbitrary client URLs',()=>{
  assert.equal(defaultConnection(upstream),'relay')
  assert.equal(defaultConnection('https://other.example/v1'),'direct')
  assert.ok(allowedRelayBases().has(upstream))
  assert.deepEqual([...allowedRelayBases('https://another.example/workspace/v1, https://10.1.2.3/v1, http://insecure.example/v1, https://localhost/v1')],['https://another.example/workspace/v1'])
  assert.equal(allowedRelayBases('').size,0)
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
    [request('models',{headers:{...withKey(),Authorization:'Bearer sk-sp-not-a-real-key'}}),'models',400],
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
  for(const [req,op,expected] of statuses)assert.equal((await providerRelay(req,op,noCall)).status,expected)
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
    })
    assert.equal(discovered[0].id,'qwen-vl-max')
    const settings={base:upstream,token:mockKey,model:'qwen-vl-max'}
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

test('official restricted plans and sk-sp keys are rejected locally without contacting any provider',async()=>{
  const signal=new AbortController().signal
  const rejects=async()=>{throw Error('network must not run')}
  for(const base of ['https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1','https://coding.dashscope.aliyuncs.com/v1']){
    assert.ok(isRestrictedAlibabaPlan(base))
    await assert.rejects(fetchModels(base,mockKey,signal,rejects),/按量付费/)
    await assert.rejects(analyzeCrop(image,{base,token:mockKey,model:'test'},signal,rejects),/按量付费/)
  }
  const wrongKey='sk-sp-not-a-real-key'
  await assert.rejects(fetchModels(upstream,wrongKey,signal,rejects),/按量付费/)
  await assert.rejects(analyzeCrop(image,{base:upstream,token:wrongKey,model:'test'},signal,rejects),/按量付费/)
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
      'X-WebPaint-Provider':'https://121.0.0.1/v1',
    }})
    assert.equal(forbidden.status,403)
    assert.equal(forbidden.headers.get('x-webpaint-relay'),'provider-not-allowed')
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  }
})
