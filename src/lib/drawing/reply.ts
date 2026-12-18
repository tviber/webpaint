// Some compatible providers place reasoning tags in the answer rather than in a
// separate field. Neither a completed nor a partial hidden block is displayed.
export function publicText(raw:string):string {
  const text=raw.replace(/<(think|analysis|reasoning)(?:\s[^>]*)?>[\s\S]*?(?:<\/\1\s*>|$)/gi,'')
  const tail=text.match(/<\/?([a-z]*)$/i)
  return tail&&['think','analysis','reasoning'].some(tag=>tag.startsWith(tail[1].toLowerCase()))?
    text.slice(0,tail.index):text
}

export class IncompleteDrawing extends Error {}

export function drawingUpdate(raw:string):string {
  const visible=publicText(raw)
  const prefix=visible.split(/\s*(?:`{3}|\{)/u,1)[0].replace(/`+$/,'').trim()
  if(prefix)return prefix.slice(0,2400)
  // Models that go directly to JSON can still show the public description early.
  const description=visible.match(/\{\s*"description"\s*:\s*("(?:[^"\\]|\\.)*")/u)?.[1]
  if(!description)return ''
  try {return String(JSON.parse(description)).trim().slice(0,2400)}catch{return ''}
}

export function drawingObject(raw:string):Record<string,unknown>{
  // Skip tagged reasoning outside JSON, without rewriting literal text that
  // happens to contain the same characters inside a drawing instruction.
  const visible=raw
  const hidden=/<(think|analysis|reasoning)(?:\s[^>]*)?>[\s\S]*?(?:<\/\1\s*>|$)/iy
  const result:Record<string,unknown>[]=[]
  let start=-1,depth=0,quoted=false,escaped=false
  for(let i=0;i<visible.length;i++){
    const char=visible[i]
    if(start<0){
      if(char==='<'){
        hidden.lastIndex=i
        const privateBlock=hidden.exec(visible)
        if(privateBlock){i=hidden.lastIndex-1;continue}
      }
      if(char==='{'){start=i;depth=1}
      continue
    }
    if(quoted){
      if(escaped)escaped=false
      else if(char==='\\')escaped=true
      else if(char==='"')quoted=false
      continue
    }
    if(char==='"'){quoted=true;continue}
    if(char==='{')depth++
    if(char!=='}'||--depth!==0)continue
    try{
      const object=JSON.parse(visible.slice(start,i+1))
      if(object&&typeof object==='object'&&!Array.isArray(object)&&('commands' in object||'inspect' in object))result.push(object)
    }catch{ /* Prose can include other quoted or braced text. */ }
    start=-1
  }
  if(result.length!==1){
    if(depth>0)throw new IncompleteDrawing('画图方案没有写完。请缩小范围，或把绘图要求分成几步。')
    throw Error(result.length?'模型返回了多个画图方案，未改动画布。请一次描述一个任务。':
      '模型没有返回可用的画图指令。可查看上面的回复，再试一次或换个视觉模型。')
  }
  return result[0]
}
