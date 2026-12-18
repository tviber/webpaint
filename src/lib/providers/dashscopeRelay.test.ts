import assert from 'node:assert/strict'
import {test} from 'node:test'
import {dashscopeRelay} from './dashscopeRelay.ts'
import {DASHSCOPE_PAYG_BASE,compatibleRequest,isRestrictedAlibabaPlan,relayPath,DASHSCOPE_BODY_LIMIT} from './transport.ts'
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
const request=(path:string,init?:RequestInit)=>new Request(origin+'/api/dashscope/'+path,init)
const withKey=(headers?:Record<string,string>)=>({...headers,Authorization:'Bearer '+mockKey})

test('only the exact Beijing pay-as-you-go URL maps to the same-origin relay',()=>{
  assert.equal(relayPath(new URL(upstream+'/models'),'models'),'/api/dashscope/models')
  assert.equal(relayPath(new URL(upstream+'/chat/completions'),'chat/completions'),'/api/dashscope/chat/completions')
  for(const url of ['https://other.example/v1/models',upstream+'/models?url=https://other.example',upstream.replace('dashscope.', 'dashscope-intl.')+'/models'])
    assert.equal(relayPath(new URL(url),'models'),null)
  assert.equal(String(compatibleRequest(new URL('https://other.example/v1/models'),'models')),'https://other.example/v1/models')
})
test('relay only sends the key to the fixed vendor path and strips other headers and cacheability',async()=>{
  const res=await dashscopeRelay(request('models',{headers:withKey({Cookie:'secret',Origin:origin,'Sec-Fetch-Site':'same-origin'})}),'models',async(url,opts)=>{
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
    [request('models',{headers:{Authorization:'Bearer sk-sp-not-a-real-key'}}),'models',400],
    [request('models',{headers:withKey({Origin:'https://other.example'})}),'models',403],
    [request('models',{headers:withKey({'Sec-Fetch-Site':'same-site'})}),'models',403],
    [request('models?url=https://evil.example',{headers:withKey()}),'models',400],
    [request('models',{method:'POST',headers:withKey()}),'models',405],
    [request('chat/completions',{method:'POST',headers:withKey({'Content-Type':'application/json','Content-Length':String(DASHSCOPE_BODY_LIMIT+1)})}),'chat/completions',413],
    [request('chat/completions',{method:'POST',headers:withKey({'Content-Type':'application/json'}),body:' '.repeat(DASHSCOPE_BODY_LIMIT+1)}),'chat/completions',413],
  ] as const
  for(const [req,op,expected] of statuses)assert.equal((await dashscopeRelay(req,op,noCall)).status,expected)
})
test('recognition forwards only bounded inline image and text; refuses external image URLs',async()=>{
  const post=(body:unknown)=>request('chat/completions',{method:'POST',headers:withKey({'content-type':'application/json'}),body:JSON.stringify(body)})
  const result=await dashscopeRelay(post(payload),'chat/completions',async(url,opts)=>{
    assert.equal(url,upstream+'/chat/completions')
    assert.equal(opts?.method,'POST')
    assert.deepEqual(JSON.parse(String(opts?.body)),payload)
    return Response.json({choices:[{message:{content:'{}'}}]})
  })
  assert.equal(result.status,200)
  const external=structuredClone(payload)
  ;(external.messages[1].content as {type:string;image_url:{url:string}}[])[0].image_url.url='https://evil.example/image'
  assert.equal((await dashscopeRelay(post(external),'chat/completions')).status,400)
})
test('non-JSON redirect responses are not forwarded; bounded provider failures return status safely',async()=>{
  const req=request('models',{headers:withKey()})
  const redirect=await dashscopeRelay(req,'models',async()=>Response.redirect('https://evil.example'))
  assert.equal(redirect.status,502)
  assert.equal(redirect.headers.get('location'),null)
  const denied=await dashscopeRelay(req,'models',async()=>Response.json({error:{message:'invalid key'}},{status:401}))
  assert.equal(denied.status,401)
  const huge=await dashscopeRelay(req,'models',async()=>new Response(' '.repeat(1_000_001)))
  assert.equal(huge.status,502)
})
test('app sends list and image/text requests via same origin and blocks oversize before upload',async()=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'location',{configurable:true,value:new URL(origin)})
  try {
    const signal=new AbortController().signal
    const discovered=await fetchModels(upstream,mockKey,signal,async(url,opts)=>{
      assert.equal(String(url),origin+'/api/dashscope/models')
      assert.equal(new Headers(opts?.headers).get('authorization'),'Bearer '+mockKey)
      return Response.json({data:[{id:'qwen-vl-max'}]})
    })
    assert.equal(discovered[0].id,'qwen-vl-max')
    const settings={base:upstream,token:mockKey,model:'qwen-vl-max'}
    await analyzeCrop(image,settings,signal,async(url,opts)=>{
      assert.equal(String(url),origin+'/api/dashscope/chat/completions')
      assert.equal(opts?.redirect,'error')
      const body=JSON.parse(String(opts?.body))
      assert.equal(body.messages[1].content[0].image_url.url,image)
      assert.match(body.messages[1].content[1].text,/\[1,4\]/)
      return Response.json({choices:[{message:{content:'{"transcription":"[1,4]"}'}}]})
    },{width:100,height:100,notes:[{text:'[1,4]',rect:{x:2,y:2,width:30,height:10}}]})
    await assert.rejects(analyzeCrop('data:image/png;base64,'+'A'.repeat(DASHSCOPE_BODY_LIMIT),settings,signal,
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
    assert.equal(relayPath(new URL(base+'/models'),'models'),null)
    await assert.rejects(fetchModels(base,mockKey,signal,rejects),/按量付费/)
    await assert.rejects(analyzeCrop(image,{base,token:mockKey,model:'test'},signal,rejects),/按量付费/)
  }
  const wrongKey='sk-sp-not-a-real-key'
  await assert.rejects(fetchModels(upstream,wrongKey,signal,rejects),/按量付费/)
  await assert.rejects(analyzeCrop(image,{base:upstream,token:wrongKey,model:'test'},signal,rejects),/按量付费/)
})
