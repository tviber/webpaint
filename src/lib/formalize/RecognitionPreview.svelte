<script lang="ts">
  import { Button } from '@ui-sdk/svelte/button'
  import { sceneSegment } from './scene'
  import type { Recognition } from './model'

  let { report, applied, generated, busy, onlabel, onapply }: {report:Recognition;applied:boolean;generated:boolean;busy:boolean;onlabel:(id:string,label:string)=>void;onapply:()=>void} = $props()
  let message=$state('')
  const nodeMap=$derived(new Map(report.diagram?.nodes.map(n=>[n.id,n])))
  const links=$derived((report.diagram?.edges??[]).flatMap(edge=>{
    const a=nodeMap.get(edge.from),b=nodeMap.get(edge.to)
    return a&&b?[{...edge,...sceneSegment(a,b)}]:[]
  }))

  async function copy(){
    try{
      await navigator.clipboard.writeText(JSON.stringify(report.diagram,null,2))
      message='已复制结构。'
    }catch{message='无法访问剪贴板。'}
  }
</script>

<section class="recognition" aria-label="识别结果">
  <div class="heading">
    <strong>{report.title||'识别结果'}</strong>
    {#if report.diagram}<small>{report.diagram.nodes.length} 节点 · {report.diagram.edges.length} 连线</small>{/if}
  </div>
  {#if report.diagram}
    <svg viewBox="0 0 1000 1000" role="img" aria-label="识别结构预览">
      {#each links as l}
        <line x1={l.x1} x2={l.x2} y1={l.y1} y2={l.y2} stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>
        {#if l.arrow}
          <path d={`M ${l.x2},${l.y2} l ${-18*Math.cos(l.angle-.45)},${-18*Math.sin(l.angle-.45)} M ${l.x2},${l.y2} l ${-18*Math.cos(l.angle+.45)},${-18*Math.sin(l.angle+.45)}`} fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>
        {/if}
        {#if l.label}<text x={l.x} y={l.y-12} class="edge-text">{l.label}</text>{/if}
      {/each}
      {#each report.diagram.nodes as node (node.id)}
        {@const b=node.bounds}
        {@const x=b.x+b.width/2}
        {@const y=b.y+b.height/2}
        {#if node.shape==='box'}
          <rect class="shape" {...b} rx={6} vector-effect="non-scaling-stroke"/>
        {:else if node.shape==='ellipse'}
          <ellipse class="shape" cx={x} cy={y} rx={b.width/2} ry={b.height/2} vector-effect="non-scaling-stroke"/>
        {:else if node.shape==='diamond'}
          <polygon class="shape" points={`${x},${b.y} ${b.x+b.width},${y} ${x},${b.y+b.height} ${b.x},${y}`} vector-effect="non-scaling-stroke"/>
        {/if}
        {#if node.label}
          <text {x} {y} dominant-baseline="middle"
            style:font-size={Math.max(8,Math.min(38,b.height*.46,b.width*1.5/Array.from(node.label).length))+'px'}>{node.label}</text>
        {/if}
      {/each}
    </svg>
    <div class="options">
      <details>
        <summary>编辑节点文字</summary>
        {#each report.diagram.nodes as node,i (node.id)}
          <label><span>节点 {i+1}</span><input value={node.label} maxlength="180" oninput={event=>onlabel(node.id,event.currentTarget.value)}/></label>
        {/each}
      </details>
      <Button type="button" onclick={copy}>复制结构</Button>
    </div>
    {#if message}<small role="status">{message}</small>{/if}
  {/if}
  {#if !applied}
    {#each report.fields as row}
      <div><strong>{row.label}</strong><pre>{row.value}</pre></div>
    {/each}
    <Button type="button" disabled={busy} onclick={onapply}>{generated?'用练习新建卡片':'应用识别结果'}</Button>
  {/if}
  {#if report.transcription}
    <details open={!report.diagram}>
      <summary>识别文字</summary>
      <pre>{report.transcription}</pre>
    </details>
  {/if}
</section>

<style>
  .recognition { display:grid; gap:8px; padding:10px; border:1px solid var(--border,#dce2eb); border-radius:8px; margin:10px 0; }
  .heading,.options { display:flex; flex-wrap:wrap; gap:7px; align-items:center; justify-content:space-between; }
  .options details:not([open]) { flex:1; }
  details[open] { flex-basis:100%; }
  summary { cursor:pointer; color:#355275; }
  small { color:#52647d; }
  svg { width:100%; max-height:260px; color:#315584; background:#f8faff; border-radius:5px; display:block; overflow:hidden; }
  .shape { fill:white; stroke:currentColor; stroke-width:1.35; }
  text { fill:currentColor; text-anchor:middle; font-family:system-ui,sans-serif; }
  .edge-text { font-size:25px; paint-order:stroke; stroke:#f8faff; stroke-width:9; }
  label { display:grid; gap:5px; grid-template-columns:58px 1fr; align-items:center; margin:5px 0; }
  input { min-width:0; font:inherit; padding:4px 6px; border:1px solid var(--border,#dce2eb); border-radius:4px; }
  pre { font:inherit; white-space:pre-wrap; overflow-wrap:anywhere; max-height:240px; overflow:auto; margin:7px 0 0; }
</style>
