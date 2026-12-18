export const maxDrawingFileBytes = 512 * 1024

const maxSide = 4096
const maxPixels = 8 * 1024 * 1024
const maxCommands = 160
const maxPath = 128
const maxPoints = 2400
const maxText = 420
const maxTextLines = 16
const maxAllText = 3600
const colorPattern = '^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$'
const colorRE = new RegExp(colorPattern)
const shapeKinds = ['line','arrow','rect','ellipse','triangle']

const fail = (path, reason) => { throw new Error(path + '：' + reason) }
const boundedNumber = (value, min, max) => Number.isFinite(value) && value >= min && value <= max

function object(value,keys,path) {
  if(!value || typeof value!=='object' || Array.isArray(value))fail(path,'应当是对象。')
  if(Object.keys(value).some(key=>!keys.includes(key)))fail(path,'有不支持的字段。')
  return value
}
function number(value,min,max,path) {
  if(!boundedNumber(value,min,max))fail(path,'数值应在 '+min+' 到 '+max+' 之间。')
  return value===0?0:value
}
function color(value,path) {
  if(typeof value!=='string'||!colorRE.test(value))fail(path,'颜色应为 #RGB、#RRGGBB 或 #RRGGBBAA。')
  return value.toLowerCase()
}

export function parseDrawingFile(text) {
  if(typeof text!=='string')fail('画图文件','应当是 JSON 文本。')
  if(text.length>maxDrawingFileBytes||new TextEncoder().encode(text).byteLength>maxDrawingFileBytes)
    fail('画图文件','不能超过 512 KiB。')
  let raw
  try {raw=JSON.parse(text.replace(/^\uFEFF/,''))}
  catch {fail('画图文件','无法解析 JSON。')}
  const file=object(raw,['version','width','height','background','commands'],'画图文件')
  if(file.version!==1)fail('绘图版本（version）','只支持版本 1。')
  const width=number(file.width,1,maxSide,'width'), height=number(file.height,1,maxSide,'height')
  if(!Number.isInteger(width)||!Number.isInteger(height)||width*height>maxPixels)fail('画布尺寸','宽高必须为整数，总面积不能超过 8,388,608 像素。')
  const background=file.background===undefined||file.background===null?file.background:color(file.background,'background')
  if(!Array.isArray(file.commands)||file.commands.length>maxCommands)fail('commands','应当是数组，且最多有 160 条命令。')
  let pointCount=0, textCount=0
  const commands=file.commands.map((cmd,index)=>{
    const path='commands['+index+']'
    const x=(v,k)=>number(v,0,width,path+'.'+k)
    const y=(v,k)=>number(v,0,height,path+'.'+k)
    const stroke=(v)=>color(v,path+'.stroke')
    const strokeWidth=(v)=>number(v,.25,128,path+'.width')
    if(cmd?.kind==='text'){
      object(cmd,['kind','x','y','text','size','color'],path)
      if(typeof cmd.text!=='string'||cmd.text.length>maxText||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff\p{Surrogate}]/u.test(cmd.text))
        fail(path+'.text','文字最多 420 字符，不能包含控制字符。')
      const text=cmd.text.replace(/\r\n?/g,'\n').replace(/\t/g,'    ')
      textCount+=text.length
      if(!text.trim()||text.length>maxText||text.split('\n').length>maxTextLines||textCount>maxAllText)
        fail(path+'.text','每条文字须非空、最多 420 字符和 16 行；总文字最多 3,600 字符。')
      return {kind:'text',x:x(cmd.x,'x'),y:y(cmd.y,'y'),text,size:number(cmd.size,6,220,path+'.size'),color:color(cmd.color,path+'.color')}
    }
    if(cmd?.kind==='path'){
      object(cmd,['kind','points','stroke','width'],path)
      if(!Array.isArray(cmd.points)||cmd.points.length<2||cmd.points.length>maxPath||(pointCount+=cmd.points.length)>maxPoints)
        fail(path+'.points','每条路径需要 2 到 128 个点，总计不能超过 2,400 个点。')
      const points=cmd.points.map((v,i)=>{
        const p=object(v,['x','y'],path+'.points['+i+']')
        return {x:x(p.x,'points['+i+'].x'),y:y(p.y,'points['+i+'].y')}
      })
      if(!points.some(p=>p.x!==points[0].x||p.y!==points[0].y))fail(path+'.points','所有点不能完全重合。')
      return {kind:'path',points,stroke:stroke(cmd.stroke),width:strokeWidth(cmd.width)}
    }
    if(!shapeKinds.includes(cmd?.kind))fail(path+'.kind','不是受支持的图形。')
    const line=cmd.kind==='line'||cmd.kind==='arrow'
    object(cmd,['kind','x1','y1','x2','y2','stroke','width',...(!line?['fill']:[])],path)
    const x1=x(cmd.x1,'x1'),y1=y(cmd.y1,'y1'),x2=x(cmd.x2,'x2'),y2=y(cmd.y2,'y2')
    if(line?x1===x2&&y1===y2:x1===x2||y1===y2)fail(path,'图形不能没有面积或长度。')
    return {kind:cmd.kind,x1,y1,x2,y2,stroke:stroke(cmd.stroke),width:strokeWidth(cmd.width),
      ...(cmd.fill!==undefined?{fill:color(cmd.fill,path+'.fill')}:{})}
  })
  return {version:1,width,height,...(background!==undefined?{background}:{}),commands}
}

const enumOf=(values)=>({enum:values})
const closed=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required})
const interval=(minimum,maximum,type='number')=>({type,minimum,maximum})
const coord=interval(0,maxSide)
const colorSchema={type:'string',pattern:colorPattern}
const styled={stroke:colorSchema,width:interval(.25,128)}
const ends={x1:coord,y1:coord,x2:coord,y2:coord,...styled}

export const drawingFileSchema={
  $schema:'https://json-schema.org/draft/2020-12/schema',
  title:'WebPaint drawing file (version 1)',
  description:'Absolute document pixels. Origin at the top left; +x goes right, +y down. Commands are painted in array order, clipped to the canvas.',
  $comment:'Runtime additionally validates coordinates against document width/height, non-degenerate geometry, total area (8,388,608 pixels), total path points (2,400), total text length (3,600), and input bytes (512 KiB).',
  ...closed({
    version:{const:1},width:interval(1,maxSide,'integer'),height:interval(1,maxSide,'integer'),
    background:{anyOf:[colorSchema,{type:'null'}],default:'#ffffff',description:'Omit for white. Use null for a transparent canvas.'},
    commands:{type:'array',maxItems:maxCommands,items:{oneOf:[
      closed({kind:enumOf(['line','arrow']),...ends}),
      closed({kind:enumOf(['rect','ellipse','triangle']),...ends,fill:colorSchema},['kind',...Object.keys(ends)]),
      closed({kind:{const:'path'},points:{type:'array',minItems:2,maxItems:maxPath,items:closed({x:coord,y:coord})},...styled}),
      closed({kind:{const:'text'},x:coord,y:coord,text:{type:'string',minLength:1,maxLength:maxText},size:interval(6,220),color:colorSchema}),
    ]}},
  },['version','width','height','commands']),
}
