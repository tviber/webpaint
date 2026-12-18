import assert from 'node:assert/strict'
import {test} from 'node:test'
import {CanvasEdits} from './canvasEdits.ts'

function deferred<T>(){
  let resolve!:(value:T)=>void
  const promise=new Promise<T>(done=>{resolve=done})
  return {promise,resolve}
}

test('prepared writes apply in invocation order after the gesture releases',async()=>{
  let active=true
  const queue=new CanvasEdits(()=>active)
  const order:string[]=[]
  const first=deferred<string>(),second=deferred<string>()
  const a=queue.enqueue(()=>first.promise,value=>order.push(value))
  const b=queue.enqueue(()=>second.promise,value=>order.push(value))
  second.resolve('second')
  first.resolve('first')
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(order,[])
  active=false
  queue.gestureEnded()
  await Promise.all([a,b])
  assert.deepEqual(order,['first','second'])
  assert.equal(queue.canApplyNow,true)
})

test('reset fences old edits, releases their images, and does not stall the new document',async()=>{
  const queue=new CanvasEdits(()=>false)
  const order:string[]=[]
  const previous=deferred<string>()
  const a=queue.enqueue(()=>previous.promise,value=>order.push('draw '+value),value=>order.push('close '+value))
  queue.reset()
  await queue.enqueue(async()=>'new',value=>order.push('draw '+value))
  previous.resolve('old')
  assert.equal(await a,undefined)
  assert.deepEqual(order,['draw new','close old'])
})
