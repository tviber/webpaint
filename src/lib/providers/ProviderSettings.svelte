<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { Check, Plus, Search } from '@lucide/svelte'
  import { Button } from '@ui-sdk/svelte/button'
  import { Checkbox } from '@ui-sdk/svelte/checkbox'
  import { Input } from '@ui-sdk/svelte/input'
  import FieldSelect from '../ui/FieldSelect.svelte'
  import ProviderModelList from './ProviderModelList.svelte'
  import { connectionMode, type ConnectionMode } from './transport'
  import { defaultVision, deleteProvider, providerBase, replaceProvider, type ProviderState } from './settings'

  let {settings,onchange}: {settings:ProviderState; onchange:(settings:ProviderState)=>boolean|void}=$props()
  const uid=$props.id()
  let active=$state('')
  let adding=$state(false)
  let query=$state('')
  let connection:HTMLFormElement
  let providerBar=$state<HTMLElement>()
  let chosen=$derived(adding?undefined:(settings.providers.find(p=>p.id===active)??settings.providers[0]))
  let target=$derived(defaultVision(settings))
  let visible=$derived(settings.providers.filter(p=>[p.name,p.base].some(v=>v.toLowerCase().includes(query.trim().toLowerCase()))))
  let name=$state(''), base=$state(''), token=$state(''), remember=$state(false), mode=$state<ConnectionMode>('direct')
  let warning=$state(''), status=$state(''), pendingDelete=$state(false)
  let changedConnection=$derived(!!chosen&&(chosen.base!==base.trim()||chosen.token!==token.trim()||connectionMode(chosen)!==mode))
  const connectionOptions=[
    {value:'direct',label:'浏览器直连'},
    {value:'relay',label:'同源转发（经 WebPaint）'},
  ] as const

  let editingId=$derived(chosen?.id)
  let editingName=$derived(chosen?.name)
  let editingBase=$derived(chosen?.base)
  let editingToken=$derived(chosen?.token)
  let editingRemember=$derived(chosen?.remember)
  let editingMode=$derived(chosen?connectionMode(chosen):'direct')
  $effect(()=>{
    const args=[editingId,editingName,editingBase,editingToken,editingRemember,editingMode] as const
    untrack(()=>syncConnection(...args))
  })

  function syncConnection(_id?:string,nextName?:string,nextBase?:string,nextToken?:string,nextRemember?:boolean,nextMode:ConnectionMode='direct'){
    pendingDelete=false
    name=nextName??'';base=nextBase??'';token=nextToken??'';remember=nextRemember??false;mode=nextMode
  }
  function choose(id:string){
    if(chosen?.id===id&&!adding)return
    adding=false;active=id;status='';warning='';pendingDelete=false
  }
  async function startAdd(){
    if(settings.providers.length>=20)return
    adding=true;status='';warning=''
    await tick()
    const field=connection?.elements.namedItem('provider-name')
    if(field instanceof HTMLInputElement)field.focus()
  }
  async function cancelAdd(){
    adding=false;status='';warning=''
    await tick()
    providerBar?.querySelector<HTMLButtonElement>('[data-add-provider]')?.focus()
  }
  function save(e:SubmitEvent){
    e.preventDefault()
    warning='';status=''
    if(!name.trim()){warning='请输入服务商名称。';return}
    try{
      const url=providerBase(base), current=chosen
      const id=current?.id??crypto.randomUUID()
      const changed=!!current&&current.base!==url
      const provider={...current,id,name:name.trim(),base:url,token:token.trim(),remember,connection:mode,models:current?.models??[]}
      const stored=onchange(replaceProvider(settings,provider))
      active=id;adding=false
      if(!current)query=''
      if(stored===false)warning='浏览器未保存设置，关闭页面后可能丢失。'
      else status=changed?'地址已更新，请重新填写 API Key 并添加模型。':'已保存服务商。'
    }catch(error){
      warning=error instanceof TypeError?'请输入有效的 HTTPS 地址。':error instanceof Error?error.message:'未能保存服务商。'
    }
  }
  async function remove(){
    if(!chosen||!pendingDelete)return
    const old=chosen.id, index=settings.providers.findIndex(p=>p.id===old)
    const next=deleteProvider(settings,old)
    const stored=onchange(next)
    active=next.providers[Math.min(index,next.providers.length-1)]?.id??''
    query='';pendingDelete=false
    if(stored===false)warning='浏览器未保存删除。'
    else {warning='';status='已删除服务商。'}
    await tick()
    const focus=active?providerBar?.querySelector<HTMLButtonElement>('[aria-current="true"]'):providerBar?.querySelector<HTMLButtonElement>('[data-add-provider]')
    focus?.focus()
  }
</script>

<section class="providers" aria-label="模型服务商">
  <div class="summary">
    <span>默认视觉模型</span>
    <strong>{target ? target.providerName+' · '+target.model : '未设置'}</strong>
  </div>
  <div class="provider-layout" class:has-providers={settings.providers.length>0}>
    {#if settings.providers.length}
      <nav class="provider-list" aria-label="已保存的服务商" bind:this={providerBar}>
        <div class="list-heading">
          <h3>服务商 <small>{settings.providers.length}</small></h3>
          <Button type="button" class="provider-button add-provider" data-add-provider aria-label="添加服务商"
            onclick={startAdd} disabled={adding||settings.providers.length>=20}><Plus size={14} aria-hidden="true"/> 新增</Button>
        </div>
        {#if settings.providers.length>1}
          <div class="provider-search"><Search size={13} aria-hidden="true"/><Input class="provider-input" bind:value={query} aria-label="搜索服务商" placeholder="搜索服务商" /></div>
        {/if}
        <ul aria-label="服务商列表">
          {#each visible as p (p.id)}
            <li>
              <Button type="button" class="provider-entry" aria-label={p.name} aria-current={chosen?.id===p.id?'true':undefined} onclick={()=>choose(p.id)}>
                <span class="provider-entry-name">{p.name}</span>
                <span class="provider-entry-meta"><span>{new URL(p.base).host}</span><span>{p.models.length} 模型</span></span>
              </Button>
            </li>
          {:else}
            <li class="empty">没有匹配的服务商。</li>
          {/each}
        </ul>
      </nav>
    {/if}

    <div class="provider-detail">
      <div class="detail-head">
        <h3>{chosen?'连接设置':'添加服务商'}</h3>
        {#if adding&&settings.providers.length}<Button type="button" class="provider-button" onclick={cancelAdd}>取消添加</Button>{/if}
      </div>
      <form class="connection" bind:this={connection} onsubmit={save}>
        <div class="row">
          <label><span>服务商名称</span><Input name="provider-name" class="provider-input" bind:value={name} maxlength={120} required placeholder="例如 OpenAI" /></label>
          <label><span>API 地址</span><Input class="provider-input" bind:value={base} maxlength={1000} required placeholder="https://api.openai.com/v1" /></label>
        </div>
        <label><span>API Key</span><Input name="provider-key" class="provider-input" bind:value={token} maxlength={4096} type="password" placeholder="按服务商要求填写" autocomplete="off" /></label>
        <div class="connect-mode">
          <label for={uid+'-connection'}>连接方式</label>
          <FieldSelect id={uid+'-connection'} label="连接方式" options={connectionOptions} stretch bind:value={mode} />
        </div>
        <div class="actions">
          <label class="check-line">
            <Checkbox class="provider-checkbox" aria-label="在此设备记住 API Key" bind:checked={remember}>
              {#if remember}<Check size={12} />{/if}
            </Checkbox><span>在此设备记住 API Key</span>
          </label>
          <Button type="submit" class="provider-button primary">保存服务商</Button>
        </div>
      </form>

      {#if chosen}
        {#key chosen.id}
          <ProviderModelList provider={chosen} {settings} {changedConnection} {onchange} />
        {/key}
        <div class="provider-remove">
          {#if pendingDelete}
            <p>删除「{chosen.name}」及其 {chosen.models.length} 个模型？</p>
            <Button type="button" class="provider-button" onclick={()=>pendingDelete=false}>取消</Button>
            <Button type="button" class="provider-button danger" onclick={remove}>确认删除服务商</Button>
          {:else}
            <Button type="button" class="provider-button danger" onclick={()=>pendingDelete=true}>删除服务商</Button>
          {/if}
        </div>
      {/if}
      {#if warning}<p role="alert" class="warning">{warning}</p>{:else if status}<p role="status">{status}</p>{/if}
    </div>
  </div>
</section>

<style>
  .providers { display:grid; gap:12px; min-width:0; color:var(--ink,#182334); font-size:13px; }
  .summary { display:flex; flex-wrap:wrap; align-items:baseline; gap:5px 12px; padding:8px 10px; border-radius:var(--field-radius,5px); background:var(--hover,#f3f6fa); }
  .summary span, label span, .provider-entry-meta, small, p, .empty { color:var(--muted,#526175); }
  .summary strong { overflow-wrap:anywhere; font-weight:600; }
  .provider-layout { display:grid; min-width:0; gap:14px; }
  .has-providers { grid-template-columns:minmax(164px,.48fr) minmax(0,1fr); }
  .provider-list { min-width:0; display:grid; gap:8px; align-content:start; border-right:1px solid var(--line); padding-right:12px; }
  .list-heading,.detail-head,.actions { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px; min-height:var(--field-height,32px); }
  h3,p { margin:0; font-size:inherit; }
  .list-heading small { font-weight:500; margin-left:2px; }
  .provider-search { position:relative; color:var(--muted); }
  .provider-search :global(svg) { position:absolute; left:8px; top:50%; transform:translateY(-50%); pointer-events:none; }
  .providers .provider-search :global(.provider-input) { padding-left:26px; }
  .provider-list ul { list-style:none; min-width:0; margin:0; padding:2px; display:grid; gap:3px; max-height:22rem; overflow:auto; }
  .provider-list :global(.provider-entry) { display:grid; text-align:left; gap:3px; background:transparent; border:0; padding:6px 8px; width:100%; min-width:0; border-radius:var(--field-radius,5px); color:var(--ink); }
  .provider-list :global(.provider-entry:hover) { background:var(--hover); }
  .provider-list :global(.provider-entry[aria-current="true"]) { color:#2449ac; background:var(--tint); }
  .provider-entry-name { display:block; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .provider-entry-meta { font-size:11px; display:flex; justify-content:space-between; gap:6px; min-width:0; white-space:nowrap; }
  .provider-entry-meta span:first-child { overflow:hidden; text-overflow:ellipsis; min-width:0; }
  .empty { padding:7px; }
  .provider-detail,.connection { display:grid; gap:10px; align-content:start; min-width:0; }
  .connect-mode { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center; gap:8px; }
  .connect-mode label { color:var(--muted,#526175); font-size:12px; }
  .row { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.55fr); gap:8px; }
  label { display:grid; gap:3px; min-width:0; }
  .check-line,.provider-remove { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
  .provider-remove { justify-content:flex-end; border-top:1px solid var(--line); padding-top:10px; }
  .provider-remove p { margin-right:auto; overflow-wrap:anywhere; min-width:0; }
  .providers :global(.provider-input) { min-width:0; width:100%; height:var(--field-height,32px); box-sizing:border-box; padding:5px 8px; border:1px solid var(--line,#dce3ec); border-radius:var(--field-radius,5px); background:var(--paper,#fff); color:var(--ink,#182334); font:inherit; }
  .providers :global(.provider-input:focus) { border-color:var(--focus,#376fb3); outline:1px solid transparent; outline-offset:0; box-shadow:none; }
  .providers :global(.provider-button) { display:inline-flex; align-items:center; justify-content:center; gap:5px; min-height:var(--field-height,32px); white-space:nowrap; font-size:12px; border:1px solid var(--line,#dce3ec); padding:4px 8px; border-radius:var(--field-radius,5px); background:var(--paper,#fff); color:var(--ink,#182334); }
  .providers :global(.provider-button:not(:disabled):hover) { background:var(--hover,#f3f6fa); }
  .providers :global(.provider-button.primary) { background:var(--blue,#3158da); color:white; border-color:transparent; }
  .providers :global(.provider-button.primary:not(:disabled):hover) { filter:brightness(.95); background:var(--blue,#3158da); }
  .providers :global(.provider-button:disabled) { opacity:.55; }
  .providers :global(.provider-button.small) { min-height:27px; padding:3px 5px; }
  .providers :global(.provider-button.danger) { color:#96333e; }
  .providers :global(.provider-checkbox) { display:inline-grid; place-items:center; width:15px; height:15px; flex:none; padding:0; border:1px solid var(--focus,#376fb3); border-radius:3px; background:var(--paper,#fff); color:var(--blue,#3158da); }
  p.warning { color:#a63340; }
  @media(max-width:590px){
    .has-providers { grid-template-columns:minmax(0,1fr); gap:10px; }
    .provider-list { border-right:0; border-bottom:1px solid var(--line); padding:0 0 8px; gap:5px; }
    .provider-list ul { max-height:8.5rem; }
  }
  @media(max-width:470px){.row { grid-template-columns:1fr; }}
</style>
