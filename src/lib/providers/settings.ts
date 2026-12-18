import { connectionMode, providerBase, requestProvider, type ConnectionMode } from './transport.ts'
export { providerBase } from './transport.ts'

export type ProviderModel = {id: string; enabled: boolean; vision: boolean; manual?: boolean; visionOverride?: boolean}
export type Provider = {id: string; name: string; base: string; token: string; remember: boolean; connection?: ConnectionMode; models: ProviderModel[]; excludedModels?: string[]}
export type ModelRef = {providerId: string; modelId: string}
export type ProviderState = {providers: Provider[]; defaultModel: ModelRef | null}
export type VisionTarget = {base: string; model: string; token: string; providerName: string; connection?:ConnectionMode}

const KEY='webpaint:providers:1', MAX_MODELS=1000, MAX_PROVIDERS=20, MAX_EXCLUSIONS=4000
const object=(v:unknown)=>v && typeof v==='object' && !Array.isArray(v) ? v as Record<string,unknown> : {}
const str=(v:unknown,max:number)=>typeof v==='string' ? v.trim().slice(0,max) : ''
export const emptyProviders=():ProviderState=>({providers:[],defaultModel:null})

export function modelId(v:unknown): string {
  return typeof v==='string' && /^[^\s\u0000-\u001f\u007f]{1,240}$/u.test(v.trim())?v.trim():''
}
export function visualModelChoices(settings:ProviderState) {
  return settings.providers.flatMap(p=>p.models.filter(m=>m.vision&&m.enabled).map(m=>({
    value:JSON.stringify([p.id,m.id]),
    label:`${m.id} · ${p.name}`,
    ref:{providerId:p.id,modelId:m.id},
  })))
}
export function defaultVision(settings:ProviderState):VisionTarget|null {
  return resolveVision(settings,settings.defaultModel)
}
export function resolveVision(settings:ProviderState,picked:ModelRef|null):VisionTarget|null {
  if(!picked)return null
  const provider=settings.providers.find(p=>p.id===picked.providerId)
  const model=provider?.models.find(m=>m.id===picked.modelId && m.vision && m.enabled)
  if(!provider||!model)return null
  try {
    const connection=connectionMode(provider)
    return {base:providerBase(provider.base),model:model.id,token:provider.token,providerName:provider.name,...(connection==='relay'||provider.connection?{connection}:{})}
  }catch{return null}
}
export function replaceProvider(settings:ProviderState,provider:Provider):ProviderState {
  const exists=settings.providers.find(p=>p.id===provider.id)
  const base=providerBase(provider.base)
  const next=exists&&exists.base!==base
    ? {...provider,base,token:'',remember:false,models:[],excludedModels:[]}
    : {...provider,base,excludedModels:provider.excludedModels??exists?.excludedModels}
  const updated={...settings,providers:exists?settings.providers.map(p=>p.id===next.id?next:p):[...settings.providers,next]}
  return defaultVision(updated)?updated:{...updated,defaultModel:null}
}
export function deleteProvider(settings:ProviderState,id:string):ProviderState {
  return {providers:settings.providers.filter(p=>p.id!==id),defaultModel:settings.defaultModel?.providerId===id?null:settings.defaultModel}
}

function getProvider(settings:ProviderState,providerId:string):Provider {
  const provider=settings.providers.find(p=>p.id===providerId)
  if(!provider)throw Error('服务商已不存在。')
  return provider
}
function requiredModelId(value:string):string {
  const id=modelId(value)
  if(!id)throw Error('请输入有效的模型 ID，不能包含空格或控制字符。')
  return id
}
function sortedModels(models:ProviderModel[]):ProviderModel[] {
  return models.sort((a,b)=>a.id.localeCompare(b.id))
}
function excludedAfterChange(provider:Provider,removed:string,added?:string):string[] {
  const exclusions=new Set(provider.excludedModels)
  if(added)exclusions.delete(added)
  exclusions.add(removed)
  if(exclusions.size>MAX_EXCLUSIONS)throw Error('已移除的模型记录太多，无法再添加。')
  return [...exclusions].sort()
}
export function addProviderModel(settings:ProviderState,providerId:string,value:string):ProviderState {
  const provider=getProvider(settings,providerId), id=requiredModelId(value)
  if(provider.models.some(m=>m.id===id))throw Error('这个模型 ID 已在列表中。')
  if(provider.models.length>=MAX_MODELS)throw Error('模型列表已满。')
  const model={id,enabled:true,vision:true,visionOverride:true,manual:true}
  return replaceProvider(settings,{...provider,models:sortedModels([...provider.models,model]),
    excludedModels:provider.excludedModels?.filter(excluded=>excluded!==id)})
}
export function renameProviderModel(settings:ProviderState,providerId:string,oldId:string,value:string):ProviderState {
  const provider=getProvider(settings,providerId), id=requiredModelId(value)
  const model=provider.models.find(m=>m.id===oldId)
  if(!model)throw Error('模型已不存在。')
  if(id===oldId)return settings
  if(provider.models.some(m=>m.id===id))throw Error('这个模型 ID 已在列表中。')
  const current=settings.defaultModel
  const next=current?.providerId===providerId&&current.modelId===oldId
    ? {...settings,defaultModel:{providerId,modelId:id}} : settings
  const models=sortedModels(provider.models.map(m=>m.id===oldId ? {...m,id,manual:true,visionOverride:true} : m))
  return replaceProvider(next,{...provider,models,excludedModels:excludedAfterChange(provider,oldId,id)})
}
export function removeProviderModel(settings:ProviderState,providerId:string,id:string):ProviderState {
  const provider=settings.providers.find(p=>p.id===providerId)
  if(!provider||!provider.models.some(m=>m.id===id))return settings
  return replaceProvider(settings,{...provider,models:provider.models.filter(m=>m.id!==id),
    excludedModels:excludedAfterChange(provider,id)})
}
export function mergeProviderCatalog(settings:ProviderState,providerId:string,fetched:ProviderModel[]):ProviderState {
  const provider=settings.providers.find(p=>p.id===providerId)
  if(!provider)return settings
  const ignored=new Set(provider.excludedModels)
  const catalog=fetched.flatMap(model=>{
    const id=modelId(model.id)
    return !id||ignored.has(id)?[]:[{...model,id}]
  })
  return replaceProvider(settings,{...provider,models:mergeModelList(provider.models,catalog)})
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
    const excludedModels=Array.isArray(entry.excludedModels)
      ? [...new Set(entry.excludedModels.slice(0,MAX_EXCLUSIONS).map(modelId).filter(id=>id&&!ids.has(id)))].sort()
      : undefined
    result.providers.push({id,name,base,token:entry.remember===true?str(entry.token,4096):'',remember:entry.remember===true,models:sortedModels(models),...(excludedModels?.length?{excludedModels}:{}),
      ...(entry.connection==='relay'||entry.connection==='direct'?{connection:entry.connection}:{})})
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
export async function fetchModels(base:string,token:string,signal:AbortSignal,send=fetch,connection?:ConnectionMode):Promise<ProviderModel[]> {
  const response=await requestProvider({base,token,connection},'models',signal,undefined,send)
  if(response.status===404||response.status===405)throw Error('此地址没有返回模型列表。请检查 API 地址，或手动添加模型 ID。')
  if(!response.ok)throw Error('无法获取模型列表（HTTP '+response.status+'）。')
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
