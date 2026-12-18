import assert from 'node:assert/strict'
import {test} from 'node:test'
import {prepareDrawing} from './drawingCommands.ts'
import type {DrawCommand} from './types.ts'

const measure={measureText(text:string){return {width:text.length*8,actualBoundingBoxDescent:12}}} as CanvasRenderingContext2D
const scope={x:-30,y:125,width:80,height:60}
const text:DrawCommand={kind:'text',x:8,y:12,text:'A',size:14,color:'#123456'}
const line:DrawCommand={kind:'line',x1:0,y1:0,x2:80,y2:60,stroke:'#123',width:6}

test('bounded instructions are translated to the captured area and clipped without losing local text bounds',()=>{
  const plan=prepareDrawing([line,text],scope,measure)!
  assert.deepEqual(plan.entries[0].touched,scope)
  assert.deepEqual(plan.entries[1].note,{text:'A',rect:{x:-22,y:137,width:8,height:14}})
  assert.equal(prepareDrawing([{...text,x:76}],scope,measure)?.entries[0].note,undefined)
  assert.equal(prepareDrawing([{...line,x2:81}],scope,measure),null)
  assert.equal(prepareDrawing([{...line,width:Infinity}],scope,measure),null)
  assert.equal(prepareDrawing([{...line,stroke:'url(https://example.com/image.svg)'}],scope,measure),null)
})

test('large sparse scopes accept small real edits but reject expensive plans before allocating tiles',()=>{
  const huge={x:0,y:0,width:40000,height:40000}
  assert.ok(prepareDrawing([text],huge,measure))
  const fill:DrawCommand={kind:'rect',x1:3,y1:3,x2:40000,y2:40000,stroke:'#fff',width:2,fill:'#000'}
  assert.equal(prepareDrawing([fill],huge,measure),null)
  const diagonal:DrawCommand={kind:'path',points:[{x:2,y:2},{x:38000,y:39000}],stroke:'#123456',width:2}
  assert.equal(prepareDrawing([diagonal],huge,measure),null)
  assert.equal(prepareDrawing(Array(161).fill(text),huge,measure),null)
})
