import { makeCanvas } from './raster.ts'
import type { Point, Rect } from './types.ts'

const TILE = 256
const MAX_IMAGE_SIDE = 16384
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024
export type SavedTile = { column: number; row: number; png: string }
const encodedTiles = new WeakMap<HTMLCanvasElement,string>()
const pngPrefix='data:image/png;base64,'
const maxTileIndex=Math.floor(Number.MAX_SAFE_INTEGER/TILE)-1
type Tile = { column: number; row: number; canvas: HTMLCanvasElement; shared: boolean }

function tileKey(column: number, row: number) {
  return `${column},${row}`
}

function checkRect(rect: Rect) {
  const {x,y,width,height} = rect
  if (width < 0 || height < 0 || ![x,y,width,height,x+width,y+height].every(n => Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('无效的画布范围。')
  }
}

export function canFlattenRaster(rect: Rect) {
  const {width,height} = rect
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) &&
    width > 0 && height > 0 &&
    width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE && width * height <= MAX_IMAGE_PIXELS
}

function tileBounds({x,y,width,height}: Rect) {
  return {
    minCol:Math.floor(x/TILE), maxCol:Math.ceil((x+width)/TILE)-1,
    minRow:Math.floor(y/TILE), maxRow:Math.ceil((y+height)/TILE)-1,
  }
}

export class SparseRaster {
  private tiles = new Map<string, Tile>()

  get estimatedBytes() {
    return this.tiles.size*TILE*TILE*4
  }

  serialize(): SavedTile[] {
    return Array.from(this.tiles.values(),({column,row,canvas})=>{
      let png=encodedTiles.get(canvas)
      if (!png) {
        png=canvas.toDataURL('image/png')
        if (!png.startsWith(pngPrefix)) throw new Error('无法保存画布图块。')
        encodedTiles.set(canvas,png)
      }
      return {column,row,png}
    })
  }

  static async deserialize(tiles: SavedTile[]) {
    const raster=new SparseRaster()
    if (!Array.isArray(tiles)) throw new Error('无效的画布图块。')
    for (const tile of tiles) {
      if (!tile) throw new Error('无效的画布图块。')
      const {column,row,png}=tile
      if (![column,row].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=maxTileIndex) ||
          typeof png!=='string' || !png.startsWith(pngPrefix) || png.length>400000) {
        throw new Error('无效的画布图块。')
      }
      const key=tileKey(column,row)
      if (raster.tiles.has(key)) throw new Error('画布图块位置重复。')

      // Reject oversized or non-PNG sources before the browser allocates decode pixels.
      const header=atob(png.slice(pngPrefix.length,pngPrefix.length+32))
      if (header.slice(0,8)!=='\x89PNG\r\n\x1a\n' || header.slice(12,16)!=='IHDR' ||
          header.slice(16,24)!=='\x00\x00\x01\x00\x00\x00\x01\x00') throw new Error('无效的画布图块尺寸。')
      const image=new Image()
      image.src=png
      await image.decode()
      if (image.naturalWidth!==TILE || image.naturalHeight!==TILE) throw new Error('无效的画布图块尺寸。')
      const canvas=makeCanvas(TILE,TILE)
      canvas.getContext('2d')!.drawImage(image,0,0)
      encodedTiles.set(canvas,png)
      raster.tiles.set(key,{column,row,canvas,shared:false})
    }
    return raster
  }

  /** Keep the snapshot cheap; only the next edit to each shared tile copies pixels. */
  clone() {
    const snapshot = new SparseRaster()
    snapshot.tiles = new Map(this.tiles)
    for (const tile of this.tiles.values()) tile.shared = true
    return snapshot
  }

  clear() {
    this.tiles.clear()
  }

  private writable(column: number, row: number) {
    const key = tileKey(column,row)
    const current = this.tiles.get(key)
    if (current && !current.shared) {
      encodedTiles.delete(current.canvas)
      return current
    }
    const canvas = makeCanvas(TILE,TILE)
    if (current) canvas.getContext('2d')!.drawImage(current.canvas,0,0)
    const tile = { column, row, canvas, shared:false }
    this.tiles.set(key,tile)
    return tile
  }

  private *existing(rect: Rect) {
    if (!rect.width || !rect.height) return
    const {minCol,maxCol,minRow,maxRow} = tileBounds(rect)
    // A wide sparse document should not require a walk of every blank tile.
    if ((maxCol-minCol+1) * (maxRow-minRow+1) > this.tiles.size) {
      for (const tile of this.tiles.values()) {
        if (tile.column>=minCol && tile.column<=maxCol && tile.row>=minRow && tile.row<=maxRow) yield tile
      }
    } else {
      for (let row=minRow; row<=maxRow; row++) {
        for (let col=minCol; col<=maxCol; col++) {
          const tile=this.tiles.get(tileKey(col,row))
          if (tile) yield tile
        }
      }
    }
  }

  /** Paint in world coordinates. The callback must not read the tile or alter the clip. */
  draw(rect: Rect, paint: (ctx: CanvasRenderingContext2D) => void) {
    checkRect(rect)
    if (!rect.width || !rect.height) return
    const {minCol,maxCol,minRow,maxRow} = tileBounds(rect)
    for (let row=minRow; row<=maxRow; row++) {
      for (let col=minCol; col<=maxCol; col++) {
        const ctx=this.writable(col,row).canvas.getContext('2d')!
        ctx.save()
        try {
          ctx.translate(-col*TILE,-row*TILE)
          ctx.beginPath()
          ctx.rect(rect.x,rect.y,rect.width,rect.height)
          ctx.clip()
          ctx.beginPath()
          paint(ctx)
        } finally {
          ctx.restore()
          ctx.beginPath()
        }
      }
    }
  }

  clearRect(rect: Rect) {
    checkRect(rect)
    for (const {column,row} of this.existing(rect)) {
      const x=column*TILE, y=row*TILE
      if (rect.x<=x && rect.y<=y && rect.x+rect.width>=x+TILE && rect.y+rect.height>=y+TILE) {
        this.tiles.delete(tileKey(column,row))
      } else {
        this.writable(column,row).canvas.getContext('2d')!.clearRect(rect.x-x,rect.y-y,rect.width,rect.height)
      }
    }
  }

  render(ctx: CanvasRenderingContext2D, rect: Rect) {
    checkRect(rect)
    for (const {column,row,canvas} of this.existing(rect)) {
      const tx=column*TILE, ty=row*TILE
      const x=Math.max(rect.x,tx), y=Math.max(rect.y,ty)
      const width=Math.min(rect.x+rect.width,tx+TILE)-x
      const height=Math.min(rect.y+rect.height,ty+TILE)-y
      ctx.drawImage(canvas,x-tx,y-ty,width,height,x,y,width,height)
    }
  }

  /** Source-over composite to another world position, skipping missing source tiles. */
  blit(source: SparseRaster, rect: Rect, destination: Point) {
    checkRect(rect)
    checkRect({...rect,...destination})
    const dx=destination.x-rect.x, dy=destination.y-rect.y
    if (source===this) source=source.clone()
    for (const tile of source.existing(rect)) {
      const tx=tile.column*TILE, ty=tile.row*TILE
      const x=Math.max(rect.x,tx), y=Math.max(rect.y,ty)
      const width=Math.min(rect.x+rect.width,tx+TILE)-x
      const height=Math.min(rect.y+rect.height,ty+TILE)-y
      const target={x:x+dx,y:y+dy,width,height}
      if (width===TILE && height===TILE && target.x%TILE===0 && target.y%TILE===0) {
        const column=target.x/TILE, row=target.y/TILE
        const key=tileKey(column,row)
        if (!this.tiles.has(key)) {
          tile.shared=true
          this.tiles.set(key,{column,row,canvas:tile.canvas,shared:true})
          continue
        }
      }
      this.draw(target,ctx=>ctx.drawImage(tile.canvas,x-tx,y-ty,width,height,target.x,target.y,width,height))
    }
  }

  image(rect: Rect) {
    checkRect(rect)
    if (!canFlattenRaster(rect)) throw new RangeError('范围太大，请缩小选区或画布范围。')
    const canvas=makeCanvas(rect.width,rect.height)
    const ctx=canvas.getContext('2d')!
    ctx.translate(-rect.x,-rect.y)
    this.render(ctx,rect)
    ctx.resetTransform()
    return canvas
  }

  pixel(x: number, y: number) {
    x=Math.floor(x);y=Math.floor(y)
    const column=Math.floor(x/TILE), row=Math.floor(y/TILE)
    return this.tiles.get(tileKey(column,row))?.canvas.getContext('2d')!
      .getImageData(x-column*TILE,y-row*TILE,1,1).data ?? new Uint8ClampedArray(4)
  }
}
