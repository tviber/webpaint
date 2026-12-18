import type { RegionNote } from './types.ts'

const clipboardMime = 'application/x-webpaint-selection+json'
export const regionClipboardType = 'web ' + clipboardMime
const maxMetadataBytes = 512_000

export type RegionMetadata = { width:number; height:number; notes:RegionNote[] }

export function encodeRegionMetadata(metadata:RegionMetadata):Blob|null {
  if (!metadata.notes.length) return null
  const blob=new Blob([JSON.stringify({version:1,...metadata})],{type:clipboardMime})
  return blob.size<=maxMetadataBytes ? blob : null
}

export async function readRegionMetadata(item:Pick<ClipboardItem,'types'|'getType'>):Promise<RegionMetadata|null> {
  if (!item.types.includes(regionClipboardType)) return null
  try {
    const blob=await item.getType(regionClipboardType)
    if (blob.size>maxMetadataBytes) return null
    const value=JSON.parse(await blob.text())
    if (value?.version!==1 || !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height) ||
        value.width<1 || value.height<1 || !Array.isArray(value.notes) || value.notes.length>2048) return null
    const {width,height}=value
    const notes:RegionNote[]=[]
    for (const note of value.notes) {
      if (typeof note?.text!=='string' || !note.text.trim() || note.text.length>4000 || !note.rect) continue
      const {x,y,width:w,height:h}=note.rect
      if (![x,y,w,h,x+w,y+h].every(Number.isSafeInteger) || x<0 || y<0 || w<1 || h<1 || x+w>width || y+h>height) continue
      notes.push({text:note.text,rect:{x,y,width:w,height:h}})
    }
    return notes.length ? {width,height,notes} : null
  } catch {
    return null
  }
}

export function clipboardImageType(item:ClipboardItem) {
  return item.types.find(t=>['image/png','image/jpeg','image/webp'].includes(t))
}
