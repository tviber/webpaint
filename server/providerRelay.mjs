import {providerBase,RELAY_BODY_LIMIT} from '../src/lib/providers/providerEndpoints.js'
import {isPublicApiBase,NonPublicDestination,sendPublic} from './publicHttps.mjs'
import {Readable} from 'node:stream'

export function allowedRelayBases(config=process.env.WEBPAINT_RELAY_BASES){
  if(config===undefined||config.trim()==='*')return null
  const approved=new Set()
  for(const candidate of config.split(/[,\s]+/)){
    if(!candidate.trim())continue
    try {
      const base=providerBase(candidate)
      if(isPublicApiBase(base))approved.add(base)
    }catch{/* Invalid configuration never broadens the allowlist. */}
  }
  return approved
}

const noCache={'cache-control':'private, no-store, max-age=0','x-content-type-options':'nosniff','content-type':'application/json; charset=utf-8'}
const fail=(status,message)=>Response.json({error:{message}},{status,headers:noCache})
class LimitError extends Error {}

async function readText(body,limit) {
  if(!body)return ''
  const reader=body.getReader(),decoder=new TextDecoder()
  let bytes=0,text=''
  try {
    for(;;){
      const {done,value}=await reader.read()
      if(done)return text+decoder.decode()
      bytes+=value.byteLength
      if(bytes>limit)throw new LimitError()
      text+=decoder.decode(value,{stream:true})
    }
  } finally {
    void reader.cancel().catch(()=>{})
  }
}
const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v)?v:{}
function recognitionPayload(body) {
  let payload
  try {payload=record(JSON.parse(body))}catch{return null}
  const allowed=new Set(['model','messages','max_tokens','max_completion_tokens'])
  if(Object.keys(payload).some(key=>!allowed.has(key)) || typeof payload.model!=='string' ||
     !/^[^\s\u0000-\u001f\u007f]{1,240}$/u.test(payload.model))return null
  if((payload.max_tokens!==4500&&payload.max_completion_tokens!==4500) ||
     (payload.max_tokens!==undefined&&payload.max_completion_tokens!==undefined))return null
  if(!Array.isArray(payload.messages)||payload.messages.length!==2)return null
  const system=record(payload.messages[0]), user=record(payload.messages[1])
  if(system.role!=='system'||typeof system.content!=='string'||system.content.length>16_000||
     user.role!=='user'||!Array.isArray(user.content)||user.content.length<1||user.content.length>2)return null
  const image=record(user.content[0]), url=record(image.image_url).url
  if(image.type!=='image_url'||typeof url!=='string'||!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z\d+/=]+$/.test(url))return null
  const content=[{type:'image_url',image_url:{url}}]
  if(user.content.length===2){
    const text=record(user.content[1])
    if(text.type!=='text'||typeof text.text!=='string'||text.text.length>128_000)return null
    content.push({type:'text',text:text.text})
  }
  return JSON.stringify({model:payload.model,...(payload.max_tokens!==undefined?{max_tokens:4500}:{max_completion_tokens:4500}),
    messages:[{role:'system',content:system.content},{role:'user',content}]})
}

export async function providerRelay(request,op,send=sendPublic,allowed=allowedRelayBases()) {
  if(op!=='models'&&op!=='chat/completions')return fail(404,'此转发操作不存在。')
  const method=op==='models'?'GET':'POST', requestUrl=new URL(request.url)
  if(request.method!==method)return new Response(null,{status:405,headers:{...noCache,allow:method}})
  // Browsers' forbidden Sec-Fetch-Site header also covers GETs without Origin.
  const origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site')
  if((origin&&origin!==requestUrl.origin)||(site&&site!=='same-origin'))return fail(403,'仅允许同源请求。')
  if(requestUrl.search)return fail(400,'此接口不接受查询参数。')
  const auth=request.headers.get('authorization')??''
  if(!/^Bearer [\x21-\x7E]{1,4096}$/.test(auth))return fail(401,'请填写服务商 API Key。')
  const base=request.headers.get('x-webpaint-provider')??''
  if(!isPublicApiBase(base)){
    return Response.json({error:{message:'同源转发只支持公网 HTTPS 地址。'}},
      {status:403,headers:{...noCache,'x-webpaint-relay':'destination-not-public'}})
  }
  if(allowed&&!allowed.has(base)){
    return Response.json({error:{message:'此服务商未加入本站转发允许列表。'}},
      {status:403,headers:{...noCache,'x-webpaint-relay':'provider-not-allowed'}})
  }

  const headers={Authorization:auth,Accept:'application/json'}
  let payload
  if(op==='chat/completions'){
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')??''))
      return fail(415,'请使用 JSON 请求。')
    const large='选区图片太大，请缩小选区再识别。'
    if(Number(request.headers.get('content-length'))>RELAY_BODY_LIMIT)return fail(413,large)
    try {
      const validated=recognitionPayload(await readText(request.body,RELAY_BODY_LIMIT))
      if(!validated)return fail(400,'识别请求格式不正确。')
      payload=validated
    }catch(error){return error instanceof LimitError?fail(413,large):fail(400,'未能读取识别请求。')}
    headers['Content-Type']='application/json'
  }

  const timeout=AbortSignal.timeout(op==='models'?10_000:45_000)
  try {
    const upstream=await send(base+'/'+op,{method,headers,body:payload,redirect:'error',cache:'no-store',
      signal:AbortSignal.any([request.signal,timeout])})
    if(upstream.status>=300&&upstream.status<400 || upstream.status===204 || upstream.status===205){
      void upstream.body?.cancel().catch(()=>{})
      return fail(502,'服务商未返回可读结果。')
    }
    const output=await readText(upstream.body,1_000_000)
    if(!/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('content-type')??'') || !output)
      return fail(upstream.ok?502:upstream.status,'服务商未返回 JSON。')
    return new Response(output,{status:upstream.status,headers:noCache})
  }catch(error){
    if(error instanceof NonPublicDestination)return Response.json({error:{message:'服务商域名指向受限网络。'}},
      {status:403,headers:{...noCache,'x-webpaint-relay':'destination-not-public'}})
    if(timeout.aborted)return fail(504,'连接服务商超时，请重试。')
    return error instanceof LimitError?fail(502,'服务商返回的数据太大。'):fail(502,'无法连接服务商，请重试。')
  }
}

// Vercel Node adapter: use the stable IncomingMessage/ServerResponse contract.
export function handleProviderRelay(operation){
  return async (req,res)=>{
    try{
      const requestHeaders=new Headers()
      for(const [key,value] of Object.entries(req.headers)){
        if(Array.isArray(value))for(const item of value)requestHeaders.append(key,item)
        else if(value!==undefined)requestHeaders.set(key,value)
      }
      const protocol=req.headers['x-forwarded-proto']==='http'?'http':'https'
      const underlying=new URL(protocol+'://'+req.headers.host)
      const url=new URL(underlying.origin)
      // Keep the actual host, even if a client sends absolute-form request-target syntax.
      const target=new URL(req.url,underlying.origin)
      url.pathname=target.pathname
      url.search=target.search
      const init={method:req.method,headers:requestHeaders}
      if(req.method==='POST'){
        if(Buffer.isBuffer(req.body)||typeof req.body==='string')init.body=req.body
        else if(req.body!==undefined)init.body=JSON.stringify(req.body)
        else if(!req.readableEnded){init.body=Readable.toWeb(req);init.duplex='half'}
      }
      const result=await providerRelay(new Request(url,init),operation)
      res.statusCode=result.status
      for(const [key,value] of result.headers)res.setHeader(key,value)
      res.end(result.body?await result.text():'')
    }catch{
      res.statusCode=400
      for(const [key,value] of Object.entries(noCache))res.setHeader(key,value)
      res.end(JSON.stringify({error:{message:'未能读取转发请求。'}}))
    }
  }
}
