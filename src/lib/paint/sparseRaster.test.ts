import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canFlattenRaster, SparseRaster } from './sparseRaster.ts'

type Call = [string, ...unknown[]]
function recordingContext() {
  const calls:Call[]=[]
  const record=(method:string)=>(...args:unknown[]) => {calls.push([method,...args])}
  return {
    calls, save:record('save'), restore:record('restore'),
    rect:record('rect'), clip:record('clip'), beginPath:record('beginPath'),
    translate:record('translate'), resetTransform:record('resetTransform'),
    drawImage:record('drawImage'), clearRect:record('clearRect'),
  }
}

Object.defineProperty(globalThis,'document',{
  configurable:true,
  value:{createElement(tag:string) {
    assert.equal(tag,'canvas')
    const ctx=recordingContext()
    return {width:0,height:0,getContext:()=>ctx}
  }},
})

const context=() => recordingContext() as ReturnType<typeof recordingContext> & CanvasRenderingContext2D
const bytesPerTile=256*256*4

test('signed drawing clips at all four tiles and renders clipped world coordinates',()=>{
  const raster=new SparseRaster()
  const rect={x:-4,y:-3,width:7,height:6}
  const translations:Call[]=[]
  raster.draw(rect,ctx => {
    const calls=(ctx as unknown as ReturnType<typeof recordingContext>).calls
    translations.push(calls.find(call=>call[0]==='translate')!)
    assert.deepEqual(calls.find(call=>call[0]==='rect'),['rect',-4,-3,7,6])
  })
  assert.deepEqual(translations.map(call=>call.slice(1).map(value=>Number(value)+0)),[[256,256],[0,256],[256,0],[0,0]])
  assert.equal(raster.estimatedBytes,4*bytesPerTile)

  const output=context()
  raster.render(output,{x:-1,y:-1,width:2,height:2})
  assert.deepEqual(output.calls.map(call=>call.slice(2)),[
    [255,255,1,1,-1,-1,1,1],[0,255,1,1,0,-1,1,1],
    [255,0,1,1,-1,0,1,1],[0,0,1,1,0,0,1,1],
  ])
})

test('edits copy only shared tiles; clearing one raster leaves its snapshot intact',()=>{
  const raster=new SparseRaster()
  const tile={x:0,y:0,width:256,height:256}
  raster.draw(tile,()=>{})
  const history=raster.clone()
  const draw=(source:SparseRaster)=>{
    const output=context()
    source.render(output,tile)
    return output.calls[0]?.[1]
  }
  const original=draw(raster)
  assert.equal(draw(history),original)
  raster.draw({x:0,y:0,width:1,height:1},()=>{})
  assert.notEqual(draw(raster),original)
  assert.equal(draw(history),original)
  raster.clearRect(tile)
  assert.equal(raster.estimatedBytes,0)
  assert.equal(draw(history),original)
  raster.clearRect({x:-1000000,y:-1000000,width:2000000,height:2000000})
  assert.equal(raster.estimatedBytes,0)
})

test('blit skips distant blank tiles and shares aligned tiles until edited',()=>{
  const src=new SparseRaster(), dest=new SparseRaster()
  src.draw({x:256,y:-256,width:1,height:1},()=>{})
  const original=context(), pasted=context()
  src.render(original,{x:256,y:-256,width:256,height:256})
  dest.blit(src,{x:0,y:-1000000,width:1000000,height:1000256},{x:4096,y:-1000256})
  assert.equal(dest.estimatedBytes,bytesPerTile)
  const target={x:4352,y:-512,width:256,height:256}
  dest.render(pasted,target)
  assert.equal(pasted.calls[0]?.[1],original.calls[0]?.[1])
  dest.draw({x:4352,y:-512,width:1,height:1},()=>{})
  const changed=context()
  dest.render(changed,target)
  assert.notEqual(changed.calls[0]?.[1],original.calls[0]?.[1])
})

test('flattening rejects a giant bitmap without allocating it',()=>{
  const raster=new SparseRaster()
  assert.equal(canFlattenRaster({x:-100000,y:30000,width:4096,height:4096}),true)
  assert.equal(canFlattenRaster({x:0,y:0,width:4097,height:4096}),false)
  assert.throws(()=>raster.image({x:0,y:0,width:50000,height:50000}), RangeError)
})
