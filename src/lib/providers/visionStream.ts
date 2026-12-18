function record(value:unknown):Record<string,unknown>{
  return value!==null && typeof value==='object' && !Array.isArray(value)?value as Record<string,unknown>:{}
}

export function completionText(value:unknown):string {
  if(typeof value==='string')return value
  if(!Array.isArray(value))return ''
  return value.map(part=>{
    const {type,text}=record(part)
    return (type==='text'||type==='output_text')&&typeof text==='string'?text:''
  }).join('')
}

export class VisionOutputLimit extends Error {}

export function requireComplete(reason:unknown):void{
  if(reason==='length')throw new VisionOutputLimit('模型输出没有写完。请缩小范围，或把绘图要求分成几步。')
  if(reason==='content_filter')throw Error('服务商没有返回可用内容。请修改要求后重试。')
}

export async function readVisionStream(response:Response,signal:AbortSignal,onUpdate:(text:string)=>void):Promise<string>{
  const reader=response.body?.getReader()
  if(!reader)throw Error('模型没有返回内容。')
  const decoder=new TextDecoder()
  const abort=()=>{void reader.cancel(signal.reason).catch(()=>{})}
  signal.addEventListener('abort',abort,{once:true})
  let bytes=0,buffer='',lines:string[]=[],answer='',finished=false,doneMarker=false
  function dispatch(){
    if(!lines.length)return
    const data=lines.join('\n')
    lines=[]
    if(data.trim()==='[DONE]'){doneMarker=true;return}
    let event:Record<string,unknown>
    try{event=record(JSON.parse(data))}catch{throw Error('收到格式异常的模型回复。请重试。')}
    if(event.error)throw Error('服务商中断了回复。请重试。')
    if(!Array.isArray(event.choices)||!event.choices.length)return
    const choice=record(event.choices[0])
    if(choice.finish_reason==='stop')finished=true
    const delta=record(choice.delta)
    // Only the model's shared public answer, never vendor reasoning_content.
    const text=completionText(delta.content)
    if(text){
      answer+=text
      if(answer.length>32_000)throw new VisionOutputLimit('模型回复没能在当前长度内完成。')
      onUpdate(answer)
    }
    requireComplete(choice.finish_reason)
  }
  function line(raw:string){
    const value=raw.endsWith('\r')?raw.slice(0,-1):raw
    if(!value){dispatch();return}
    if(value==='data'||value.startsWith('data:'))lines.push(value.slice(5).replace(/^ /,''))
  }
  try{
    for(;;){
      signal.throwIfAborted()
      const chunk=await reader.read()
      signal.throwIfAborted()
      if(chunk.done){buffer+=decoder.decode();break}
      bytes+=chunk.value.byteLength
      if(bytes>1_000_000)throw Error('模型回复太长，请把绘图要求分成几步。')
      buffer+=decoder.decode(chunk.value,{stream:true})
      let end:number
      while((end=buffer.indexOf('\n'))>=0){
        line(buffer.slice(0,end));buffer=buffer.slice(end+1)
        if(doneMarker)break
      }
      if(doneMarker)break
    }
    if(!doneMarker&&buffer)line(buffer)
    if(!doneMarker)dispatch()
    if(!finished&&!doneMarker)throw Error('模型回复中途断开，未生成画布草稿。请重试。')
    if(!answer.trim())throw Error('模型没有返回可见内容。请重试。')
    return answer
  } finally { signal.removeEventListener('abort',abort);void reader.cancel().catch(()=>{}) }
}
