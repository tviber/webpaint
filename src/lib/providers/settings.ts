import { assertSupportedCompatibleProvider, compatibleRequest, relayPath } from './transport.ts'

export type ProviderModel = {id: string; enabled: boolean; vision: boolean; manual?: boolean; visionOverride?: boolean}
export type Provider = {id: string; name: string; base: string; token: string; remember: boolean; models: ProviderModel[]}
export type ProviderState = {providers: Provider[]; defaultModel: {providerId: string; modelId: string} | null}
export type VisionTarget = {base: string; model: string; token: string; providerName: string}

const KEY='webpaint:providers:1', MAX_MODELS=1000, MAX_PROVIDERS=20
const object=(v:unknown)=>v && typeof v==='object' && !Array.isArray(v) ? v as Record<string,unknown> : {}
const str=(v:unknown,max:number)=>typeof v==='string' ? v.trim().slice(0,max) : ''
export const emptyProviders=():ProviderState=>({providers:[],defaultModel:null})

export function providerBase(input:string): string {
  const url=new URL(input.trim())
  if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash)
    throw Error('请输入不带账号密码、查询参数或锚点的 HTTPS 地址。')
  let path=url.pathname.replace(/\/+$/,'').replace(/\/(?:chat\/completions|models)$/,'')
  if(!path)path='/v1'
  return url.origin+path
}
export function modelId(v:unknown): string {
  return typeof v==='string' && /^[^\s\u0000-\u001f\u007f]{1,240}$/u.test(v.trim())?v.trim():''
}
export function defaultVision(settings:ProviderState):VisionTarget|null {
  const picked=settings.defaultModel
  if(!picked)return null
  const provider=settings.providers.find(p=>p.id===picked.providerId)
  const model=provider?.models.find(m=>m.id===picked.modelId && m.vision && m.enabled)
  if(!provider||!model)return null
  try {
    assertSupportedCompatibleProvider(provider.base,provider.token)
    return {base:providerBase(provider.base),model:model.id,token:provider.token,providerName:provider.name}
  }catch{return null}
}
export function replaceProvider(settings:ProviderState,provider:Provider):ProviderState {
  const exists=settings.providers.find(p=>p.id===provider.id)
  const base=providerBase(provider.base)
  const next=exists&&exists.base!==base ? {...provider,base,token:'',remember:false,models:[]} : {...provider,base}
  const updated={...settings,providers:exists?settings.providers.map(p=>p.id===next.id?next:p):[...settings.providers,next]}
  return defaultVision(updated)?updated:{...updated,defaultModel:null}
}
export function deleteProvider(settings:ProviderState,id:string):ProviderState {
  return {providers:settings.providers.filter(p=>p.id!==id),defaultModel:settings.defaultModel?.providerId===id?null:settings.defaultModel}
}

function sanitized(raw:unknown):ProviderState {
  const {providers,defaultModel}=object(raw)
  const result=emptyProviders()
  const keys=new Set<string>()
  if(Array.isArray(providers))for(const item of providers.slice(0,MAX_PROVIDERS)){
    const entry=object(item), id=str(entry.id,120), name=str(entry.name,120)
    if(!id||!name||keys.has(id))continue
    let base:string
    try {base=providerBase(str(entry.base,1000))}catch{continue}
    keys.add(id)
    const models:ProviderModel[]=[], ids=new Set<string>()
    if(Array.isArray(entry.models))for(const raw of entry.models.slice(0,MAX_MODELS)){
      const m=object(raw), mId=modelId(m.id)
      if(!mId||ids.has(mId))continue
      ids.add(mId)
      models.push({id:mId,enabled:m.enabled===true,vision:m.vision===true,manual:m.manual===true,visionOverride:m.visionOverride===true})
    }
    result.providers.push({id,name,base,token:entry.remember===true?str(entry.token,4096):'',remember:entry.remember===true,models})
  }
  const d=object(defaultModel)
  if(typeof d.providerId==='string' && typeof d.modelId==='string'){
    result.defaultModel={providerId:d.providerId,modelId:d.modelId}
    if(!defaultVision(result))result.defaultModel=null
  }
  return result
}
export function readProviders():ProviderState {
  let result=emptyProviders()
  try {result=sanitized(JSON.parse(localStorage.getItem(KEY)??'null'))}catch{}
  try {
    const tokens:unknown=JSON.parse(sessionStorage.getItem(KEY)??'null')
    const available=new Map<string,{base:string;token:string}>()
    if(Array.isArray(tokens))for(const entry of tokens.slice(0,MAX_PROVIDERS)){
      const v=object(entry)
      if(typeof v.id==='string'&&typeof v.base==='string')available.set(v.id,{base:v.base,token:str(v.token,4096)})
    }
    for(const p of result.providers){
      const saved=available.get(p.id)
      if(!p.remember&&saved?.base===p.base)p.token=saved.token
    }
  }catch{}
  return result
}
export function writeProviders(settings:ProviderState):void {
  let saved=true
  try {
    localStorage.setItem(KEY,JSON.stringify({...settings,providers:settings.providers.map(p=>p.remember?p:{...p,token:''})}))
  }catch{saved=false}
  try {
    sessionStorage.setItem(KEY,JSON.stringify(settings.providers.filter(p=>p.token&&!p.remember).map(({id,base,token})=>({id,base,token}))))
  }catch{saved=false}
  if(!saved)throw Error('无法保存模型设置。')
}

/** Prefer explicit capability metadata; unknown IDs stay unmarked unless edited. */
export function isVisionModel(entry:Record<string,unknown>,id:string):boolean {
  const architecture=object(entry.architecture),capabilities=object(entry.capabilities)
  if(typeof capabilities.vision==='boolean')return capabilities.vision
  if(typeof capabilities.image_input==='boolean')return capabilities.image_input
  for(const raw of [entry.input_modalities,entry.inputModalities,architecture.input_modalities]){
    if(Array.isArray(raw))return raw.some(v=>typeof v==='string'&&['image','vision'].includes(v.toLowerCase()))
  }
  if(typeof architecture.modality==='string')return /(?:^|\+)image(?:\+|$)/i.test(architecture.modality.split('->')[0])
  const name=id.toLowerCase().split('/').at(-1)??''
  return /^(?:gpt-(?:4o|4\.1|5)(?:$|[-.])|gemini-(?:2\.5|3)(?:$|[-.])|(?:qwen[23](?:\.5)?[-_]?vl|qwen[-_]vl)(?:$|[-_])|claude-(?:3|sonnet-4|opus-4|haiku-4)(?:$|[-.]))/.test(name)
    && !/(?:audio|transcrib|realtime|tts|image-generation|embedding)/.test(name)
}
export async function fetchModels(base:string,token:string,signal:AbortSignal,send=fetch):Promise<ProviderModel[]> {
  assertSupportedCompatibleProvider(base,token)
  const upstream=new URL(providerBase(base)+'/models')
  const relay=relayPath(upstream,'models')
  if(relay&&!token.trim())throw Error('请填写百炼北京按量付费 API Key。')
  const response=await send(relay?compatibleRequest(upstream,'models'):upstream.href,{
    headers:token?{Authorization:'Bearer '+token}:{}, credentials:'omit', redirect:'error', signal,
    referrerPolicy:'no-referrer',
  })
  if(response.status===404||response.status===405)throw Error('此地址没有返回模型列表。请检查 API 地址，或手动添加模型 ID。')
  if(!response.ok)throw Error('无法获取模型列表（HTTP '+response.status+'）。')
  if(relay && !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))
    throw Error('此部署未启用百炼连接，请用 Vercel 部署或 vercel dev。')
  const {data}=object(await response.json())
  if(!Array.isArray(data))throw Error('模型列表格式不正确。')
  const models:ProviderModel[]=[], found=new Set<string>()
  for(const raw of data){
    if(models.length>=MAX_MODELS)break
    const entry=object(raw),id=modelId(entry.id)
    if(!id||found.has(id))continue
    found.add(id)
    models.push({id,vision:isVisionModel(entry,id),enabled:false})
  }
  return models.sort((a,b)=>a.id.localeCompare(b.id))
}
export function mergeModelList(current:ProviderModel[], fetched:ProviderModel[]):ProviderModel[] {
  const merged=new Map(current.map(m=>[m.id,m]))
  for(const m of fetched){
    const old=merged.get(m.id)
    if(old)merged.set(m.id,{...old,vision:old.visionOverride?old.vision:m.vision})
    else if(merged.size<MAX_MODELS) merged.set(m.id,m)
  }
  return Array.from(merged.values()).sort((a,b)=>a.id.localeCompare(b.id))
}
