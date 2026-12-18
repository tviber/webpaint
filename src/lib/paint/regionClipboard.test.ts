import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeRegionMetadata, readRegionMetadata, regionClipboardType } from './regionClipboard.ts'

const note={text:'[1,4]',rect:{x:2,y:3,width:20,height:14}}
function item(blob:Blob,types=[regionClipboardType]) {
  return {types,getType:async()=>blob}
}

test('selection clipboard sidecar round-trips accepted text and coordinates',async()=>{
  const metadata={width:30,height:30,notes:[note]}
  assert.deepEqual(await readRegionMetadata(item(encodeRegionMetadata(metadata)!)),metadata)
  assert.equal(encodeRegionMetadata({...metadata,notes:[]}),null)
  assert.equal(await readRegionMetadata(item(encodeRegionMetadata(metadata)!,['image/png'])),null)
})

test('invalid, overlong or clipped third-party notes never appear in a pasted selection',async()=>{
  const blob=new Blob([JSON.stringify({version:1,width:30,height:30,notes:[
    note,null,{...note,text:'x'.repeat(4001)},
    {...note,rect:{...note.rect,x:20}}, {...note,rect:{...note.rect,y:-1}},
    {...note,rect:{...note.rect,width:1.5}},
    {...note,rect:{...note.rect,width:0}},
  ]})])
  assert.deepEqual(await readRegionMetadata(item(blob)),{width:30,height:30,notes:[note]})
  assert.equal(await readRegionMetadata(item(new Blob(['x'.repeat(512001)]))),null)
})
