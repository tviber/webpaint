import { ALIBABA_PLAN_ERROR, DASHSCOPE_PAYG_BASE, DASHSCOPE_BODY_LIMIT, type CompatibleOperation } from './transport.ts'

const noCache={'cache-control':'private, no-store, max-age=0','x-content-type-options':'nosniff','content-type':'application/json; charset=utf-8'}
const fail=(status:number,message:string)=>Response.json({error:{message}},{status,headers:noCache})
class LimitError extends Error {}

async function readText(body:ReadableStream<Uint8Array>|null,limit:number):Promise<string> {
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
type JsonRecord=Record<string,unknown>
const record=(v:unknown):JsonRecord=>!!v&&typeof v==='object'&&!Array.isArray(v)?v as JsonRecord:{}
function recognitionPayload(body:string):string|null {
  let payload:JsonRecord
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
  const content:Array<{type:'image_url';image_url:{url:string}}|{type:'text';text:string}>=[{type:'image_url',image_url:{url}}]
  if(user.content.length===2){
    const text=record(user.content[1])
    if(text.type!=='text'||typeof text.text!=='string'||text.text.length>128_000)return null
    content.push({type:'text',text:text.text})
  }
  return JSON.stringify({model:payload.model,...(payload.max_tokens!==undefined?{max_tokens:4500}:{max_completion_tokens:4500}),
    messages:[{role:'system',content:system.content},{role:'user',content}]})
}

export async function dashscopeRelay(request:Request,op:CompatibleOperation,send=fetch):Promise<Response> {
  const method=op==='models'?'GET':'POST', requestUrl=new URL(request.url)
  if(request.method!==method)return new Response(null,{status:405,headers:{...noCache,allow:method}})
  // Browsers' forbidden Sec-Fetch-Site header also covers GETs without Origin.
  const origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site')
  if((origin&&origin!==requestUrl.origin)||(site&&site!=='same-origin'))return fail(403,'仅允许同源请求。')
  if(requestUrl.search)return fail(400,'此接口不接受查询参数。')
  const auth=request.headers.get('authorization')??''
  if(!/^Bearer [\x21-\x7E]{1,4096}$/.test(auth))return fail(401,'请填写百炼北京按量付费 API Key。')
  if(/^Bearer sk-sp-/i.test(auth))return fail(400,ALIBABA_PLAN_ERROR)

  const headers:Record<string,string>={Authorization:auth,Accept:'application/json'}
  let payload:string|undefined
  if(op==='chat/completions'){
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')??''))
      return fail(415,'请使用 JSON 请求。')
    const large='选区图片太大，请缩小选区再识别。'
    if(Number(request.headers.get('content-length'))>DASHSCOPE_BODY_LIMIT)return fail(413,large)
    try {
      const validated=recognitionPayload(await readText(request.body,DASHSCOPE_BODY_LIMIT))
      if(!validated)return fail(400,'识别请求格式不正确。')
      payload=validated
    }catch(error){return error instanceof LimitError?fail(413,large):fail(400,'未能读取识别请求。')}
    headers['Content-Type']='application/json'
  }

  const timeout=AbortSignal.timeout(op==='models'?10_000:45_000)
  try {
    const upstream=await send(DASHSCOPE_PAYG_BASE+'/'+op,{method,headers,body:payload,redirect:'error',cache:'no-store',
      signal:AbortSignal.any([request.signal,timeout])})
    if(upstream.status>=300&&upstream.status<400 || upstream.status===204 || upstream.status===205){
      void upstream.body?.cancel().catch(()=>{})
      return fail(502,'百炼服务未返回可读结果。')
    }
    const output=await readText(upstream.body,1_000_000)
    if(!/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('content-type')??'') || !output)
      return fail(upstream.ok?502:upstream.status,'百炼服务未返回 JSON。')
    return new Response(output,{status:upstream.status,headers:noCache})
  }catch(error){
    if(timeout.aborted)return fail(504,'连接百炼超时，请重试。')
    return error instanceof LimitError?fail(502,'百炼返回的数据太大。'):fail(502,'无法连接百炼服务，请重试。')
  }
}
