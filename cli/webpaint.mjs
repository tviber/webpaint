#!/usr/bin/env node
import {createReadStream} from 'node:fs'
import {mkdtemp,rename,rm,writeFile} from 'node:fs/promises'
import {basename,dirname,extname,join,resolve} from 'node:path'
import {drawingFileSchema,maxDrawingFileBytes,parseDrawingFile} from '../src/lib/drawing-file/format.mjs'
import {renderSvg} from './render.mjs'

const help=`WebPaint CLI

用法：
  node cli/webpaint.mjs render <input.json|-> -o <file.png|file.svg>
                         [--font <local-font.ttf|otf|ttc>] [--font-family <family>] [--force]
  node cli/webpaint.mjs validate <input.json|->
  node cli/webpaint.mjs schema
  node cli/webpaint.mjs --help

用 - 从标准输入读取 JSON。输出文件默认不覆盖。
PNG 使用系统字体；中文文字需要本机有支持中文字形的字体，
也可以自己指定 --font 和 --font-family。SVG 不内嵌字体。
退出码：0 成功，1 文件或渲染错误，2 参数或绘图数据错误。
`
class UsageError extends Error {}

async function readInput(path){
  const input=path==='-'?process.stdin:createReadStream(path)
  const chunks=[]
  let size=0
  for await(const chunk of input){
    size+=chunk.length
    if(size>maxDrawingFileBytes)throw new UsageError('画图文件不能超过 512 KiB。')
    chunks.push(chunk)
  }
  let text
  try {text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size))}
  catch {throw new UsageError('画图文件必须是 UTF-8 JSON。')}
  try {return parseDrawingFile(text)}
  catch(error){throw new UsageError(error.message)}
}

function parseRenderOptions(args){
  const [input,...rest]=args
  if(!input||(input!=='-'&&input.startsWith('-')))throw new UsageError('缺少输入文件；用 - 读取标准输入。')
  const options={input,output:undefined,fonts:[],fontFamily:undefined,force:false}
  for(let i=0;i<rest.length;i++){
    const flag=rest[i]
    if(flag==='--force'&&!options.force){options.force=true;continue}
    if(!['-o','--output','--font','--font-family'].includes(flag))throw new UsageError('不支持或重复的参数：'+flag)
    const value=rest[++i]
    if(!value||value.startsWith('-'))throw new UsageError(flag+' 缺少值。')
    if(flag==='--font'){
      if(options.fonts.length>=8)throw new UsageError('最多指定 8 个字体文件。')
      if(!/\.(?:tt[fc]|otf)$/i.test(value))throw new UsageError('仅支持本机 TTF、TTC、OTF 字体。')
      options.fonts.push(value)
    }else if(flag==='--font-family'){
      if(options.fontFamily||value.length>80||/[\u0000-\u001f\u007f\ufffe\uffff\p{Surrogate}]/u.test(value))
        throw new UsageError('字体名称无效或重复。')
      options.fontFamily=value
    }else {
      if(options.output)throw new UsageError('只能指定一个输出文件。')
      options.output=value
    }
  }
  if(!options.output)throw new UsageError('请用 -o 指定输出 PNG 或 SVG 文件。')
  options.format=extname(options.output).toLowerCase()
  if(!['.png','.svg'].includes(options.format))throw new UsageError('输出文件扩展名应为 .png 或 .svg。')
  if(input!=='-'&&resolve(input)===resolve(options.output))throw new UsageError('输入与输出不能是同一个文件。')
  if(options.format==='.svg'&&options.fonts.length)throw new UsageError('SVG 不内嵌字体，请使用 --font-family。')
  return options
}
async function renderPng(svg,options){
  let Resvg
  try {({Resvg}=await import('@resvg/resvg-js'))}
  catch {throw Error('PNG 渲染器未安装或不支持此平台。请运行 npm ci 安装可选依赖，或输出 SVG。')}
  for(const font of options.fonts){
    const reader=createReadStream(font)
    // Verify that explicitly requested font paths actually open; resvg can silently skip a missing file.
    try {for await(const _chunk of reader)break}
    catch {throw Error('无法读取指定字体文件。')}
  }
  return new Resvg(svg,{font:{
    loadSystemFonts:true,
    ...(options.fonts.length?{fontFiles:options.fonts.map(path=>resolve(path))}:{}),
    ...(options.fontFamily?{defaultFontFamily:options.fontFamily,sansSerifFamily:options.fontFamily}:{}),
  }}).render().asPng()
}
async function save(path,data,force){
  if(!force){
    try {await writeFile(path,data,{flag:'wx'})}
    catch(error){if(error.code==='EEXIST')throw Error('输出文件已存在；如果确认覆盖，请加 --force。');throw error}
    return
  }
  const dir=await mkdtemp(join(dirname(resolve(path)),'.webpaint-'))
  try {
    const temp=join(dir,basename(path))
    await writeFile(temp,data,{flag:'wx'})
    await rename(temp,path)
  }finally{await rm(dir,{recursive:true,force:true})}
}
async function main(args){
  const [cmd,...rest]=args
  if(!cmd||cmd==='--help'||cmd==='-h'||cmd==='help'){process.stdout.write(help);return}
  if(cmd==='schema'&&!rest.length){console.log(JSON.stringify(drawingFileSchema,null,2));return}
  if(cmd==='validate'&&rest.length===1&&(rest[0]==='-'||!rest[0].startsWith('-'))){
    const file=await readInput(rest[0])
    console.log(`有效：${file.width} × ${file.height}，${file.commands.length} 条命令。`)
    return
  }
  if(cmd==='render'){
    const options=parseRenderOptions(rest)
    const file=await readInput(options.input)
    const svg=renderSvg(file,options.fontFamily)
    const data=options.format==='.png'?await renderPng(svg,options):svg
    await save(options.output,data,options.force)
    console.log(options.output)
    return
  }
  throw new UsageError('用法不正确，请运行 --help。')
}
main(process.argv.slice(2)).catch(error=>{
  console.error('webpaint: '+(error instanceof Error?error.message:'操作失败。'))
  process.exitCode=error instanceof UsageError?2:1
})
