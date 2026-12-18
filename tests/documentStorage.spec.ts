import { expect, test } from '@playwright/test'

test('stores signed tiles and prevents old large documents from resurfacing after a small save', async ({page}) => {
  await page.goto('/')
  const result=await page.evaluate(async()=>{
    const rasterPath='/src/lib/paint/sparseRaster.ts'
    const storagePath='/src/lib/paint/documentStorage.ts'
    const {SparseRaster}=await import(rasterPath)
    const {readLocalDocument,saveLocalDocument}=await import(storagePath)
    const raster=new SparseRaster()
    const area={x:-2000,y:3000,width:100,height:100}
    raster.draw(area,(ctx:CanvasRenderingContext2D)=>{
      ctx.fillStyle='#12a9d4'
      ctx.fillRect(-2000,3000,2,2)
    })
    const tiles=raster.serialize()
    const snapshot=raster.clone()
    raster.clearRect({x:-2000,y:3000,width:1,height:1})
    const originalCacheRetained=snapshot.serialize()[0].png===tiles[0].png
    const pixelCacheInvalidated=raster.serialize()[0].png!==tiles[0].png
    const doc={version:1,area,paper:null,selection:null,notes:[],tiles}
    const small=saveLocalDocument(doc)
    const wroteBeforeYield=await readSmallValue()
    await small
    const large={...doc,notes:[{rect:area,text:'x'.repeat(2_000_001)}]}
    await saveLocalDocument(large)
    const savedInDatabase=(await readLocalDocument()).notes[0].text.length===2_000_001
    await Promise.all([saveLocalDocument(large),saveLocalDocument({...doc,paper:'#fff'})])
    const latest=await readLocalDocument()
    const restored=await SparseRaster.deserialize(latest.tiles)
    const pixel=Array.from(restored.pixel(-2000,3000))
    localStorage.removeItem('webpaint.local-document.v1')
    const noStaleFallback=await readLocalDocument()===null
    return {originalCacheRetained,pixelCacheInvalidated,wroteBeforeYield,savedInDatabase,
      paper:latest.paper,pixel,noStaleFallback}

    function readSmallValue() { return !!localStorage.getItem('webpaint.local-document.v1') }
  })
  expect(result).toEqual({
    originalCacheRetained:true,pixelCacheInvalidated:true,wroteBeforeYield:true,savedInDatabase:true,
    paper:'#fff',pixel:[18,169,212,255],noStaleFallback:true,
  })
})

test('uses IndexedDB when localStorage is denied and reports when both are denied', async ({page}) => {
  await page.goto('/')
  const result=await page.evaluate(async()=>{
    const storagePath='/src/lib/paint/documentStorage.ts'
    const {readLocalDocument,saveLocalDocument}=await import(storagePath)
    const doc={version:1,area:{x:0,y:0,width:960,height:600},paper:'#fff',selection:null,notes:[],tiles:[]}
    Object.defineProperty(Storage.prototype,'setItem',{value:()=>{throw new Error('Denied')}})
    await saveLocalDocument(doc)
    const fallback=(await readLocalDocument())?.area.width===960
    Object.defineProperty(indexedDB,'open',{value:()=>{throw new Error('Denied')}})
    let reported=false
    try { await saveLocalDocument(doc) } catch { reported=true }
    return {fallback,reported}
  })
  expect(result).toEqual({fallback:true,reported:true})
})
