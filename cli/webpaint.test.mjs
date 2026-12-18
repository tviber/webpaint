import assert from 'node:assert/strict'
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync,spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {test} from 'node:test'
import {parseDrawingFile} from '../src/lib/drawing-file/format.mjs'
import {renderSvg} from './render.mjs'

const cli=fileURLToPath(new URL('./webpaint.mjs',import.meta.url))
const example=fileURLToPath(new URL('./example.json',import.meta.url))
const run=(args,input)=>spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8'})
const xmlText={version:1,width:140,height:100,background:null,commands:[
  {kind:'rect',x1:1,y1:2,x2:30,y2:40,stroke:'#aabbcc80',fill:'#aabbcc20',width:2},
  {kind:'text',x:4,y:45,text:'</text><script>注入 & "测试"</script>\n两行',size:8,color:'#182334'},
]}

test('CLI supports stdin validation, unique output, safely escaped SVG, and schema/help',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'webpaint-test-'))
  try{
    const validated=run(['validate','-'],JSON.stringify(xmlText))
    assert.equal(validated.status,0,validated.stderr)
    assert.match(validated.stdout,/140 × 100，2 条命令/)
    assert.equal(run(['--help']).status,0)
    assert.equal(JSON.parse(run(['schema']).stdout).properties.commands.maxItems,160)
    const output=join(dir,'input.svg'), input=JSON.stringify(xmlText)
    const rendered=run(['render','-','-o',output],input)
    assert.equal(rendered.status,0,rendered.stderr)
    assert.equal(rendered.stdout.trim(),output)
    const svg=await readFile(output,'utf8')
    assert.ok(svg.startsWith('<svg '))
    assert.match(svg,/width="140" height="100"/)
    assert.doesNotMatch(svg,/<script/)
    assert.match(svg,/&lt;script&gt;注入 &amp; &quot;测试&quot;&lt;\/script&gt;/)
    assert.match(svg,/stroke="#aabbcc" stroke-opacity="0\.50/)
    assert.match(svg,/fill="#aabbcc" fill-opacity="0\.12/)
    assert.equal(run(['render','-','-o',output],input).status,1)
    assert.equal(run(['render','-','-o',output,'--force'],input).status,0)
    assert.equal(run(['render',output,'-o',output,'--force']).status,2)
    assert.equal(run(['validate','-'],'{"script":"x"}').status,2)
    assert.equal(run(['validate','-'],Buffer.from([0xc0,0x80])).status,2)
    const missing=join(dir,'missing.json')
    assert.equal(run(['validate',missing]).status,1)
    await writeFile(missing,'not json')
    assert.equal(run(['validate',missing]).status,2)
  } finally{await rm(dir,{recursive:true,force:true})}
})
test('generated SVG clips at canvas and emits every supported primitive',()=>{
  const common={x1:10,y1:10,x2:70,y2:40,stroke:'#abc',width:2}
  const file=parseDrawingFile(JSON.stringify({...xmlText,commands:[
    ...xmlText.commands,...['line','arrow','triangle','ellipse'].map(kind=>({kind,...common})),
    {kind:'path',points:[{x:4,y:4},{x:9,y:9}],stroke:'#abc',width:2},
  ]}))
  const svg=renderSvg(file)
  for(const tag of ['rect','text','path','ellipse','polygon','polyline'])assert.ok(svg.includes('<'+tag+' '))
  assert.ok(svg.includes('overflow="hidden"'))
})

test('optional native PNG renderer creates correctly sized PNG without SVG executables',async(t)=>{
  try{await import('@resvg/resvg-js')}
  catch{t.skip('PNG native package unavailable; SVG is still supported.');return}
  const dir=await mkdtemp(join(tmpdir(),'webpaint-png-'))
  try{
    const output=join(dir,'drawing.png')
    execFileSync(process.execPath,[cli,'render',example,'--output',output])
    const png=await readFile(output)
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
    assert.equal(png.readUInt32BE(16),640)
    assert.equal(png.readUInt32BE(20),320)
  }finally{await rm(dir,{recursive:true,force:true})}
})
