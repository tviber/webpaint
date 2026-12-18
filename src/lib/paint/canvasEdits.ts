/**
 * Decode/read immediately (browser clipboard reads need the user gesture), but
 * apply ready edits in invocation order, only when no drawing gesture owns pixels.
 * An explicit document reset fences all unfinished edits from the old document.
 */
export class CanvasEdits {
  private state={tail:Promise.resolve(),pending:0}
  private idle=new Set<()=>void>()

  private readonly gestureActive:()=>boolean
  constructor(gestureActive:()=>boolean) {this.gestureActive=gestureActive}

  get canApplyNow(){return !this.state.pending&&!this.gestureActive()}

  gestureEnded(){
    if(this.gestureActive())return
    for(const resolve of this.idle)resolve()
    this.idle.clear()
  }

  reset(){
    this.state={tail:Promise.resolve(),pending:0}
    // Wake old queued edits to discard their prepared resources.
    for(const resolve of this.idle)resolve()
    this.idle.clear()
  }

  enqueue<T,R>(prepare:()=>Promise<T>,apply:(value:T)=>R,cleanup?:(value:T)=>void):Promise<R|undefined>{
    const state=this.state
    state.pending++
    let result:Promise<T>
    try {result=prepare()}
    catch(error){result=Promise.reject(error)}
    const prepared=result.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}))
    const next=state.tail.then(async()=>{
      const value=await prepared
      if(!value.ok){
        if(this.state===state)throw value.error
        return
      }
      try {
        while(this.state===state&&this.gestureActive())await new Promise<void>(resolve=>this.idle.add(resolve))
        if(this.state===state)return apply(value.value)
      } finally {cleanup?.(value.value)}
    })
    state.tail=next.then(()=>{state.pending--},()=>{state.pending--})
    return next
  }
}
