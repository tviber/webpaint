import { assertSupportedCompatibleProvider, providerBase, RELAY_BODY_LIMIT, relayProviders } from './providerEndpoints.js'
export { assertSupportedCompatibleProvider, providerBase, RELAY_BODY_LIMIT, isRestrictedAlibabaPlan, DASHSCOPE_PAYG_BASE, ALIBABA_PLAN_ERROR } from './providerEndpoints.js'

export type CompatibleOperation='models'|'chat/completions'
export type ConnectionMode='direct'|'relay'
export type ProviderConnection={base:string;token:string;connection?:ConnectionMode}

export function defaultConnection(base:string):ConnectionMode {
  try{return relayProviders.some(p=>p.base===providerBase(base)&&p.suggested==='relay')?'relay':'direct'}
  catch{return 'direct'}
}
export function connectionMode(connection:ProviderConnection):ConnectionMode {
  return connection.connection??defaultConnection(connection.base)
}

export async function requestProvider(provider:ProviderConnection,op:CompatibleOperation,signal:AbortSignal,body?:string,send=fetch):Promise<Response>{
  const base=providerBase(provider.base),token=provider.token.trim()
  assertSupportedCompatibleProvider(base,token)
  const relay=connectionMode(provider)==='relay'
  const headers:Record<string,string>={}
  let url=new URL(base+'/'+op)
  if(token)headers.Authorization='Bearer '+token
  if(body!==undefined)headers['Content-Type']='application/json'
  if(relay){
    if(!token)throw Error('同源转发需要填写服务商 API Key。')
    if(body!==undefined&&new TextEncoder().encode(body).byteLength>RELAY_BODY_LIMIT)
      throw Error('选区图片太大，请缩小选区再识别。')
    const origin=typeof location!=='undefined'?location.origin:''
    if(!/^https?:\/\//.test(origin))throw Error('请通过 WebPaint 网站使用同源转发。')
    url=new URL('/api/provider-relay/'+op,origin)
    headers['X-WebPaint-Provider']=base
  }
  let response:Response
  try{
    response=await send(url,{method:op==='models'?'GET':'POST',headers,body,signal,
      credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'})
  }catch(error){
    if(signal.aborted)throw error
    throw Error(relay?'未能连接 WebPaint 同源转发，请检查网络。':'浏览器无法直连服务商。检查 API 地址，或在模型设置中选择「同源转发」。')
  }
  if(relay){
    if(response.headers.get('x-webpaint-relay')==='provider-not-allowed'){
      void response.body?.cancel().catch(()=>{})
      throw Error('该服务商未加入此部署的转发允许列表。请用浏览器直连，或请站点管理员添加 API 地址。')
    }
    if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){
      void response.body?.cancel().catch(()=>{})
      throw Error('此部署没有可用的同源转发服务。')
    }
  }
  return response
}
