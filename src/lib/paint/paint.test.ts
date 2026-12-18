import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bounds, clampDimensions, contains, has, overlaps, remapRect, resizeFromAnchor, translate } from './geometry.ts';
import { floodFill } from './raster.ts';

test('reverse drag normalizes to half-open pixel bounds and translates without resizing', () => {
  const r = bounds({x:19,y:17},{x:3,y:9});
  assert.deepEqual(r,{x:3,y:9,width:16,height:8});
  assert.equal(has(r,{x:18,y:16}),true);
  assert.equal(has(r,{x:19,y:17}),false);
  assert.equal(contains(r,{x:17,y:16,width:2,height:1}),true);
  assert.equal(overlaps(r,{x:19,y:9,width:5,height:5}),false);
  assert.equal(overlaps(r,{x:18,y:9,width:5,height:5}),true);
  assert.deepEqual(translate(r,{x:-3,y:-9}),{x:0,y:0,width:16,height:8});
  assert.deepEqual(clampDimensions(Infinity,6000),[1,4096]);
});

test('flood fill keeps walls and diagonally adjacent components unchanged', () => {
  const pixels = new Uint8ClampedArray([
    255,255,255,255, 35,35,35,255, 255,255,255,255,
    35,35,35,255, 255,255,255,255, 255,255,255,255,
  ]);
  const image = {width:3,height:2,data:pixels} as ImageData;
  assert.equal(floodFill(image,{x:0,y:0},[30,90,220,255]),true);
  assert.deepEqual([...pixels.slice(0,8)],[30,90,220,255,35,35,35,255]);
  assert.deepEqual([...pixels.slice(8)],[255,255,255,255,35,35,35,255,255,255,255,255,255,255,255,255]);
  assert.equal(floodFill(image,{x:0,y:0},[30,90,220,255]),false);
  assert.equal(floodFill(image,{x:3,y:0},[30,90,220,255]),false);
});

test('flood fill treats alpha as part of the boundary', () => {
  const data=new Uint8ClampedArray([0,0,0,0, 0,0,0,255, 0,0,0,0]);
  assert.equal(floodFill({width:3,height:1,data} as ImageData,{x:0,y:0},[2,4,6,255]),true);
  assert.deepEqual([...data],[2,4,6,255,0,0,0,255,0,0,0,0]);
});

test('all selection resize handles anchor the opposite edges, even in signed world coordinates', () => {
  const source={x:-20,y:-10,width:30,height:40};
  const area={x:-30,y:-20,width:60,height:60};
  for(const x of [-1,0,1] as const)for(const y of [-1,0,1] as const){
    if(!x&&!y)continue;
    const result=resizeFromAnchor(source,{x,y},{x:100*x,y:100*y},area);
    assert.equal(result.x,x<0?-30:-20);
    assert.equal(result.y,y<0?-20:-10);
    assert.equal(result.x+result.width,x>0?30:10);
    assert.equal(result.y+result.height,y>0?40:30);
    const collapsed=resizeFromAnchor(source,{x,y},{x:-100*x,y:-100*y},area);
    assert.equal(collapsed.width,x?1:30);
    assert.equal(collapsed.height,y?1:40);
  }
  assert.deepEqual(
    remapRect({x:-18,y:-8,width:5,height:6},source,{x:5,y:10,width:15,height:60}),
    {x:6,y:13,width:3,height:9},
  );
});
