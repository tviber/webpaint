import {requestProvider, type ProviderConnection} from './transport.ts'
import {completionText,readVisionStream,requireComplete} from './visionStream.ts'

export type VisionSettings = ProviderConnection & {model:string}

function record(value: unknown): Record<string,unknown> {
  return value!==null && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {}
}

async function boundedText(response:Response,maxBytes:number,limitMessage:string):Promise<string>{
  const reader=response.body?.getReader()
  if(!reader)return ''
  const decoder=new TextDecoder()
  let bytes=0, text=''
  try {
    for(;;){
      const {value,done}=await reader.read()
      if(done)return text+decoder.decode()
      bytes+=value.byteLength
      if(bytes>maxBytes)throw Error(limitMessage)
      text+=decoder.decode(value,{stream:true})
    }
  } finally {
    void reader.cancel().catch(()=>{})
  }
}

// One scoped image and optional text, shared by all OpenAI-compatible vision features.
export async function visionChat(settings:VisionSettings, image:string, rules:string, data:string,
  signal:AbortSignal, send=fetch, action='识别', onUpdate?:(text:string)=>void,outputTokens:4500|8192=4500):Promise<string> {
  if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z\d+/=]+$/.test(image) || image.length > 8_000_000) {
    throw Error('无法发送选区，请缩小选区再试。')
  }
  if (!settings.model.trim()) throw Error('请设置默认视觉模型。')
  const limitMessage=`${action}结果太长，请缩小范围再试。`
  const messages=[
    {role:'system',content:rules},
    {role:'user',content:[
      {type:'image_url',image_url:{url:image}},
      ...(data?[{type:'text',text:data}]:[]),
    ]},
  ]
  let stream=!!onUpdate, limit:'max_tokens'|'max_completion_tokens'='max_tokens'
  function request(){
    const body=JSON.stringify({model:settings.model.trim(),[limit]:outputTokens,messages,...(stream?{stream:true}:{})})
    return requestProvider(settings,'chat/completions',signal,body,send,stream)
  }

  let response=await request()
  // Only retry explicit parameter rejections, never an uncertain inference.
  for(let retry=0;retry<2&&response.status===400;retry++){
    let detail:Record<string,unknown>={}
    try{detail=record(record(JSON.parse(await boundedText(response,12_000,limitMessage))).error)}catch{}
    const message=typeof detail.message==='string'?detail.message.slice(0,1600):''
    if(limit==='max_tokens'&&detail.param==='max_tokens'&&/unsupported|not supported|invalid|max_completion_tokens/i.test(message)){
      limit='max_completion_tokens'
    }else if(stream&&detail.param==='stream'&&/unsupported|not supported|invalid/i.test(message)){
      stream=false
    }else break
    response=await request()
  }
  if (!response.ok) {
    void response.body?.cancel().catch(()=>{})
    throw Error(`${action}失败（HTTP ${response.status}）。`)
  }
  if(onUpdate&&/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type')??''))
    return readVisionStream(response,signal,onUpdate)
  const text=await boundedText(response,200_000,limitMessage)
  let body: Record<string, unknown>
  try { body = record(JSON.parse(text)) } catch { throw Error(`无法读取${action}结果，请重试。`) }
  const choice=Array.isArray(body.choices)?record(body.choices[0]):{}
  const dataText=completionText(record(choice.message).content)
  if(dataText.trim())onUpdate?.(dataText)
  requireComplete(choice.finish_reason)
  if (!dataText.trim()) throw Error(`没有收到${action}结果，请重试。`)
  return dataText
}
