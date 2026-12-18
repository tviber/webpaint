import assert from 'node:assert/strict'
import {test} from 'node:test'
import {drawingFileSchema,maxDrawingFileBytes,parseDrawingFile} from './format.mjs'

const blank={version:1,width:640,height:320,commands:[]}
const line={kind:'line',x1:0,y1:0,x2:640,y2:320,stroke:'#AbC',width:2}
const path={kind:'path',stroke:'#11223344',width:.25,points:[{x:1,y:1},{x:12,y:12}]}
const doc=(commands=[],overrides={})=>JSON.stringify({...blank,...overrides,commands})

test('versioned drawing accepts zero strokes, transparency, fractional points and normalizes safe attributes',()=>{
  assert.deepEqual(parseDrawingFile('\uFEFF'+doc()),blank)
  const data=parseDrawingFile(doc([line,path,{kind:'text',x:40.5,y:30,text:'画图\r\n😀\tOK',size:20,color:'#AABBCC'}],{background:null}))
  assert.equal(data.background,null)
  assert.equal(data.commands[0].stroke,'#abc')
  assert.equal(data.commands[1].stroke,'#11223344')
  assert.deepEqual(data.commands[2],{kind:'text',x:40.5,y:30,text:'画图\n😀    OK',size:20,color:'#aabbcc'})
  assert.equal(drawingFileSchema.properties.version.const,1)
  assert.equal(drawingFileSchema.properties.commands.items.oneOf.length,4)
})

test('rejects arbitrary fields/resources, unsupported commands, invalid coordinates and invalid colors',()=>{
  for(const command of [
    {...line,src:'https://example.com/foo'},
    {...line,__proto__:null,kind:'image'},
    {...line,x2:641},
    {...line,x1:'0'},
    {...line,width:-1},
    {...line,stroke:'url(https://example.com/foo)'},
    {...line,stroke:'#ff00'},
    {...line,fill:'#fff'},
    {...line,x2:0,y2:0},
    {...line,kind:'ellipse',x2:0},
    {...path,points:[{x:1,y:1,evil:'bad'},{x:2,y:2}]},
    {kind:'text',x:1,y:1,size:20,color:'#fff',text:'\0'},
    {kind:'text',x:1,y:1,size:20,color:'#fff',text:'\ud800'},
  ])assert.throws(()=>parseDrawingFile(doc([command])),/commands\[0\]/)
  assert.throws(()=>parseDrawingFile('<svg />'),/JSON/)
  assert.throws(()=>parseDrawingFile(doc([], {image:'https://example.com'})),/不支持的字段/)
  assert.throws(()=>parseDrawingFile(doc([], {version:2})),/version/)
  assert.throws(()=>parseDrawingFile(doc([], {width:4096,height:4096})),/总面积/)
  assert.throws(()=>parseDrawingFile(doc([], {width:10.2,height:10})),/整数/)
})
test('defends command, input, point, total text and line budgets',()=>{
  assert.throws(()=>parseDrawingFile(doc(Array(161).fill(line))),/160/)
  assert.throws(()=>parseDrawingFile(' '.repeat(maxDrawingFileBytes+1)),/512 KiB/)
  const pathPoints=Array.from({length:128},(_,i)=>({x:i,y:i}))
  assert.throws(()=>parseDrawingFile(doc(Array(19).fill({...path,points:pathPoints}))),/2,400/)
  const command={kind:'text',x:1,y:1,size:20,color:'#fff',text:'测'.repeat(420)}
  assert.throws(()=>parseDrawingFile(doc(Array(9).fill(command))),/3,600/)
  assert.throws(()=>parseDrawingFile(doc([{...command,text:'x\n'.repeat(17)}])),/16 行/)
})
