import type { SavedTile } from './sparseRaster.ts'
import type { Rect } from './types.ts'

export type LocalDocument = {
  version: 1
  area: Rect
  paper: string | null
  selection: Rect | null
  notes: Array<{rect:Rect;text:string}>
  tiles: SavedTile[]
}

type Record = {order:number; doc:LocalDocument|null}
type Entry = Record & {doc:LocalDocument}
const key='webpaint.local-document.v1'
const databaseName='webpaint-local'
const storeName='documents'
const smallBudget=2_000_000
let recentOrder=0

function isRect(value: unknown): value is Rect {
  if (!value || typeof value!=='object') return false
  const {x,y,width,height}=value as Rect
  return [x,y,width,height,x+width,y+height].every(Number.isSafeInteger) && width>0 && height>0
}

function recordOf(value: unknown): Record|null {
  if (!value || typeof value!=='object') return null
  const {order,doc}=value as Record
  if (!Number.isSafeInteger(order) || order<=0) return null
  if (doc===null) return {order,doc}
  if (!doc || doc.version!==1 || !isRect(doc.area) ||
      !(doc.paper===null || (typeof doc.paper==='string' && doc.paper.length<=128)) ||
      !(doc.selection===null || isRect(doc.selection)) || !Array.isArray(doc.tiles) || !Array.isArray(doc.notes) ||
      !doc.notes.every(note=>note && isRect(note.rect) && typeof note.text==='string')) return null
  return {order,doc}
}

function readSmall() {
  try { return recordOf(JSON.parse(localStorage.getItem(key)??'null')) }
  catch { return null }
}

function open() {
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open(databaseName,1)
    let blocked=false
    req.onupgradeneeded=()=>req.result.createObjectStore(storeName)
    req.onsuccess=()=>blocked?req.result.close():resolve(req.result)
    req.onerror=()=>reject(req.error)
    req.onblocked=()=>{blocked=true;reject(new Error('画布存储正在升级。'))}
  })
}

async function readLarge() {
  try {
    const db=await open()
    try {
      return await new Promise<Record|null>((resolve,reject)=>{
        const req=db.transaction(storeName).objectStore(storeName).get(key)
        req.onsuccess=()=>resolve(recordOf(req.result))
        req.onerror=()=>reject(req.error)
      })
    } finally { db.close() }
  } catch { return null }
}

async function updateLarge(entry:Entry, clearOld=false) {
  try {
    const db=await open()
    try {
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(storeName,'readwrite')
        const store=tx.objectStore(storeName)
        const req=store.get(key)
        req.onsuccess=()=>{
          if ((recordOf(req.result)?.order??0)>entry.order) return
          // A delayed older large write cannot become current after a small save.
          try { store.put(clearOld ? {order:entry.order,doc:null} : entry,key) }
          catch { tx.abort() }
        }
        tx.oncomplete=()=>resolve()
        tx.onabort=()=>reject(tx.error)
      })
    } finally { db.close() }
    return true
  } catch { return false }
}

export async function readLocalDocument(): Promise<LocalDocument|null> {
  const large=await readLarge()
  const small=readSmall()
  const latest=!small || (large && large.order>small.order) ? large : small
  if (latest) recentOrder=Math.max(recentOrder,latest.order)
  return latest?.doc??null
}

export async function saveLocalDocument(doc:LocalDocument): Promise<void> {
  const entry={order:recentOrder=Math.max(Date.now()*1024,recentOrder+1,(readSmall()?.order??0)+1),doc}
  let json:string
  try { json=JSON.stringify(entry) }
  catch { throw new Error('无法保存画布。') }
  if (json.length<=smallBudget) {
    try {
      // Commit small documents before yielding; ordinary refreshes need not wait for a database write.
      localStorage.setItem(key,json)
      await updateLarge(entry,true)
      return
    } catch { /* Retry in IndexedDB. */ }
  }
  // Use plain data even when callers supply reactive proxies.
  if (!(await updateLarge(JSON.parse(json)))) throw new Error('无法保存画布。')
}
