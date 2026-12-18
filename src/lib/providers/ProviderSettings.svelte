<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import { Check, Plus, RefreshCw } from '@lucide/svelte'
  import { Button } from '@ui-sdk/svelte/button'
  import { Checkbox } from '@ui-sdk/svelte/checkbox'
  import { Input } from '@ui-sdk/svelte/input'
  import FieldSelect from '../ui/FieldSelect.svelte'
  import { connectionMode, defaultConnection, DASHSCOPE_PAYG_BASE, isRestrictedAlibabaPlan, type ConnectionMode } from './transport'
  import { defaultVision, deleteProvider, fetchModels, mergeModelList, modelId, providerBase, replaceProvider,
    type Provider, type ProviderModel, type ProviderState } from './settings'

  let {settings,onchange}: {settings:ProviderState; onchange:(settings:ProviderState)=>boolean|void}=$props()
  const uid=$props.id()
  const pickerId=uid+'-provider'
  let active=$state('')
  let adding=$state(false)
  let connection:HTMLFormElement
  let providerBar:HTMLElement
  let chosen=$derived(adding?undefined:(settings.providers.find(p=>p.id===active)??settings.providers[0]))
  let target=$derived(defaultVision(settings))
  let options=$derived(settings.providers.map(p=>({value:p.id,label:p.name})))
  let name=$state(''), base=$state(''), token=$state(''), remember=$state(false)
  let connectionChoice=$state<ConnectionMode>()
  let mode=$derived(connectionChoice??defaultConnection(base))
  const connectionOptions=[
    {value:'direct',label:'浏览器直连'},
    {value:'relay',label:'同源转发（经 WebPaint）'},
  ] as const
  let manual=$state(''), query=$state('')
  let restricted=$derived(isRestrictedAlibabaPlan(base)||/^sk-sp-/i.test(token.trim()))
  let chosenRestricted=$derived(!!chosen&&(isRestrictedAlibabaPlan(chosen.base)||/^sk-sp-/i.test(chosen.token)))
  let changedConnection=$derived(chosen?.base!==base.trim()||chosen?.token!==token.trim()||(chosen&&connectionMode(chosen)!==mode))
  let filter=$derived(chosen?.models.filter(m=>m.id.toLowerCase().includes(query.trim().toLowerCase()))??[])
  let busy=$state(false), warning=$state(''), status=$state(''), pendingDelete=$state(false)
  let request:AbortController|undefined

  function cancelFetch(){
    request?.abort()
    request=undefined
    busy=false
  }
  onDestroy(cancelFetch)
  let editingId=$derived(chosen?.id)
  let editingName=$derived(chosen?.name)
  let editingBase=$derived(chosen?.base)
  let editingToken=$derived(chosen?.token)
  let editingRemember=$derived(chosen?.remember)
  let editingConnection=$derived(chosen?.connection)
  $effect(()=>{
    const args=[editingId,editingName,editingBase,editingToken,editingRemember,editingConnection] as const
    untrack(()=>syncConnection(...args))
  })

  function syncConnection(id?:string,nextName?:string,nextBase?:string,nextToken?:string,nextRemember?:boolean,nextConnection?:ConnectionMode) {
    cancelFetch()
    pendingDelete=false;manual='';query=''
    name=nextName??'';base=nextBase??'';token=nextToken??'';remember=nextRemember??false;connectionChoice=nextConnection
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
  async function usePayg(){
    if(chosen)await startAdd()
    if(chosen)return
    name='百炼按量';base=DASHSCOPE_PAYG_BASE;token='';remember=false;connectionChoice='relay'
    await tick()
    const field=connection?.elements.namedItem('provider-key')
    if(field instanceof HTMLInputElement)field.focus()
  }
  function save(e:SubmitEvent) {
    e.preventDefault()
    warning='';status=''
    if(restricted)return
    if(!name.trim()){warning='请输入服务商名称。';return}
    try {
      const url=providerBase(base)
      const current=chosen
      const id=current?.id??crypto.randomUUID()
      const changed=!!current && current.base!==url
      // Never forward the previous API Key to a new host. A second save can set the new key.
      const provider={id,name:name.trim(),base:url,token:token.trim(),remember,connection:mode,models:current?.models??[]}
      const stored=onchange(replaceProvider(settings,provider))
      active=id
      adding=false
      if(stored===false)warning='浏览器未保存设置，关闭页面后可能丢失。'
      else status=changed?'地址已更新，请重新填写 API Key 并添加模型。':'已保存服务商。'
    } catch (error) {
      warning=error instanceof TypeError?'请输入有效的 HTTPS 地址。':error instanceof Error?error.message:'未能保存服务商。'
    }
  }
  function updateModels(models:ProviderModel[]){
    if(!chosen)return
    onchange(replaceProvider(settings,{...chosen,models}))
  }
  function patchModel(id:string,patch:Partial<ProviderModel>){
    updateModels(chosen?.models.map(m=>m.id===id?{...m,...patch}:m)??[])
  }
  async function retrieve(){
    const p=chosen
    if(!p||request||chosenRestricted)return
    request=new AbortController()
    const current=request
    const timeout=setTimeout(()=>current.abort(),15_000)
    busy=true;warning='';status=''
    try {
      const models=await fetchModels(p.base,p.token,current.signal,fetch,p.connection)
      if(request!==current||chosen?.id!==p.id||chosen.base!==p.base||chosen.token!==p.token||connectionMode(chosen)!==connectionMode(p))return
      updateModels(mergeModelList(chosen.models,models))
      status=models.length?'已获取 '+models.length+' 个模型。':'服务商没有返回模型。'
    } catch(error){
      if(request!==current)return
      warning=current.signal.aborted?'获取模型超时。':error instanceof TypeError?'无法连接服务商。检查地址、网络及跨域设置。':error instanceof Error?error.message:'无法获取模型。'
    } finally {
      clearTimeout(timeout)
      if(request===current){request=undefined;busy=false}
    }
  }
  function addModel(e:SubmitEvent){
    e.preventDefault()
    warning='';status=''
    if(!chosen)return
    const id=modelId(manual)
    if(!id){warning='请输入模型 ID，例如 gpt-4o-mini。';return}
    if(chosen.models.some(m=>m.id===id)){warning='这个模型已在列表中。';return}
    if(chosen.models.length>=1000){warning='模型列表已满。';return}
    updateModels([...chosen.models,{id,enabled:true,vision:true,visionOverride:true,manual:true}].sort((a,b)=>a.id.localeCompare(b.id)))
    manual=''
    query=''
  }
  function setDefault(model:ProviderModel){
    if(chosen&&!chosenRestricted&&model.vision&&model.enabled)onchange({...settings,defaultModel:{providerId:chosen.id,modelId:model.id}})
  }
  function remove(){
    if(!chosen)return
    if(!pendingDelete){pendingDelete=true;return}
    onchange(deleteProvider(settings,chosen.id))
    active=''
  }
</script>

<section class="providers" aria-label="模型服务商">
  <div class="summary">
    <span>默认视觉模型</span>
    <strong>{target ? target.providerName+' · '+target.model : '未设置'}</strong>
  </div>
  <div class="provider-picker" bind:this={providerBar}>
    {#if chosen}
      <div class="provider-current">
        {#if options.length>1}
          <label class="switch-label" for={pickerId}>服务商</label>
          <FieldSelect id={pickerId} label="服务商" {options} stretch
            bind:value={() => chosen?.id??'', (value:string) => { active=value; status=''; warning='' }} />
        {:else}
          <div class="provider-name"><span class="switch-label">服务商</span><strong title={chosen.name}>{chosen.name}</strong></div>
        {/if}
      </div>
      <Button type="button" data-add-provider class="provider-button add-provider" onclick={startAdd} disabled={settings.providers.length>=20}>
        <Plus size={14} strokeWidth={1.8} aria-hidden="true"/> 添加服务商
      </Button>
    {:else}
      <h3>添加服务商</h3>
      {#if adding}<Button type="button" class="provider-button" onclick={cancelAdd}>取消添加</Button>{/if}
    {/if}
  </div>
  <form class="connection" bind:this={connection} onsubmit={save}>
    <div class="row">
      <label><span>服务商名称</span><Input name="provider-name" class="provider-input" bind:value={name} maxlength={120} required placeholder="例如 OpenAI" /></label>
      <label><span>API 地址</span><Input class="provider-input" bind:value={base} maxlength={1000} required placeholder="https://api.openai.com/v1" /></label>
    </div>
    <label><span>API Key</span><Input name="provider-key" class="provider-input" bind:value={token} maxlength={4096} type="password" placeholder="按服务商要求填写" autocomplete="off" /></label>
    <div class="connect-mode">
      <label for={uid+'-connection'}>连接方式</label>
      <FieldSelect id={uid+'-connection'} label="连接方式" options={connectionOptions} stretch
        bind:value={() => mode, (value:ConnectionMode) => { connectionChoice=value; warning='';status='' }} />
    </div>
    {#if restricted}
      <div class="plan-warning" role="note">
        <span>Token Plan 和 Coding Plan 不支持 WebPaint。按量版需使用对应的 API Key。</span>
        <Button type="button" class="provider-button" onclick={usePayg} disabled={!!chosen&&settings.providers.length>=20}>填写按量地址</Button>
      </div>
    {/if}
    <div class="actions">
      <div class="check-line">
        <Checkbox class="provider-checkbox" aria-label="在此设备记住 API Key" bind:checked={remember}>
          {#if remember}<Check size={12} />{/if}
        </Checkbox><span>在此设备记住 API Key</span>
      </div>
      <Button type="submit" class="provider-button primary" disabled={restricted}>保存服务商</Button>
    </div>
  </form>
  {#if chosen}
    <div class="section-head">
      <h3>模型</h3>
      <Button type="button" class="provider-button" onclick={retrieve} disabled={busy||changedConnection||chosenRestricted}><RefreshCw size={13} /> {busy?'获取中…':'获取模型'}</Button>
    </div>
    <form class="inline" onsubmit={addModel}>
      <Input class="provider-input" bind:value={manual} aria-label="模型 ID" maxlength={240} placeholder="手动添加视觉模型 ID" />
      <Button type="submit" class="provider-button" disabled={!manual.trim()}><Plus size={14} /> 添加</Button>
    </form>
    {#if chosen.models.length}
      <div class="inline">
        <Input class="provider-input" bind:value={query} aria-label="筛选模型" placeholder="筛选模型" />
        <Button type="button" class="provider-button" onclick={()=>updateModels(chosen!.models.map(m=>({...m,enabled:true})))}>全选</Button>
        <Button type="button" class="provider-button" onclick={()=>updateModels(chosen!.models.map(m=>({...m,enabled:false})))}>全不选</Button>
      </div>
      <ul class="models" aria-label="模型列表">
        {#each filter as model (model.id)}
          {@const isDefault = settings.defaultModel?.providerId===chosen.id && settings.defaultModel.modelId===model.id}
          <li>
            <div class="model-name">
              <Checkbox class="provider-checkbox" aria-label={'启用 '+model.id} checked={model.enabled} onCheckedChange={checked=>patchModel(model.id,{enabled:checked===true})}>
                {#if model.enabled}<Check size={12} />{/if}
              </Checkbox>
              <span title={model.id}>{model.id}</span>
            </div>
            <div class="model-actions">
              <Checkbox class="provider-checkbox" aria-label={model.id+' 支持图片'} checked={model.vision} onCheckedChange={checked=>patchModel(model.id,{vision:checked===true,visionOverride:true})}>
                {#if model.vision}<Check size={12} />{/if}
              </Checkbox><span>图片</span>
              <Button type="button" class="provider-button small" aria-label={isDefault ? model.id+' 是默认模型' : '设 '+model.id+' 为默认模型'} disabled={chosenRestricted||isDefault||!model.enabled||!model.vision} onclick={()=>setDefault(model)}>{isDefault?'默认':'设默认'}</Button>
            </div>
          </li>
        {:else}
          <li class="empty">未找到匹配的模型。</li>
        {/each}
      </ul>
    {/if}
    <div class="remove">
      {#if pendingDelete}<Button type="button" class="provider-button" onclick={()=>pendingDelete=false}>取消</Button>{/if}
      <Button type="button" class="provider-button" onclick={remove}>{pendingDelete?'确认移除':'移除服务商'}</Button>
    </div>
  {/if}
  {#if warning}<p role="alert" class="warning">{warning}</p>{:else if status}<p role="status">{status}</p>{/if}
</section>

<style>
  .providers { display:grid; gap:12px; min-width:0; color:var(--ink,#182334); font-size:13px; }
  .summary { display:flex; flex-wrap:wrap; align-items:baseline; gap:5px 12px; padding:8px 10px; border-radius:6px; background:var(--hover,#f3f6fa); }
  .summary span, label span, .model-actions span, p, .empty { color:var(--muted,#526175); }
  .summary strong { overflow-wrap:anywhere; font-weight:600; }
  .provider-picker { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:8px; }
  .provider-current { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center; gap:8px; min-width:0; }
  .provider-name { grid-column:1/-1; min-width:0; display:flex; align-items:baseline; gap:8px; }
  .provider-name strong { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600; }
  .switch-label { color:var(--muted,#526175); font-size:12px; }
  .provider-picker :global(.add-provider) { color:var(--blue,#3158da); }
  .connection { display:grid; gap:10px; }
  .connect-mode { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center; gap:8px; }
  .connect-mode label { color:var(--muted,#526175); font-size:12px; }
  .row { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.55fr); gap:8px; }
  label { display:grid; gap:3px; min-width:0; }
  .providers :global(.provider-input) { min-width:0; width:100%; height:var(--field-height,32px); box-sizing:border-box; padding:5px 8px; border:1px solid var(--line,#dce3ec); border-radius:var(--field-radius,5px); background:var(--paper,#fff); color:var(--ink,#182334); font:inherit; }
  .providers :global(.provider-input:focus) { border-color:var(--focus,#376fb3); outline:1px solid transparent; outline-offset:0; }
  .providers :global(.provider-button) { display:inline-flex; align-items:center; justify-content:center; gap:5px; min-height:var(--field-height,32px); white-space:nowrap; font-size:12px; border:1px solid var(--line,#dce3ec); padding:4px 8px; border-radius:var(--field-radius,5px); background:var(--paper,#fff); color:var(--ink,#182334); }
  .providers :global(.provider-button:not(:disabled):hover) { background:var(--hover,#f3f6fa); }
  .providers :global(.provider-button.primary) { background:var(--blue,#3158da); color:white; border-color:transparent; }
  .providers :global(.provider-button.primary:not(:disabled):hover) { filter:brightness(.95); background:var(--blue,#3158da); }
  .providers :global(.provider-button:disabled) { opacity:.55; }
  .providers :global(.provider-button.small) { min-height:25px; padding:3px 5px; }
  .providers :global(.provider-checkbox) { display:inline-grid; place-items:center; width:15px; height:15px; flex:none; padding:0; border:1px solid var(--focus,#376fb3); border-radius:3px; background:var(--paper,#fff); color:var(--blue,#3158da); }
  .section-head,.actions { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; }
  .section-head { border-top:1px solid var(--line,#dce3ec); padding-top:8px; }
  h3,p { margin:0; font-size:inherit; }
  .inline { display:flex; align-items:center; gap:6px; min-width:0; }
  .models { list-style:none; margin:0; padding:0; max-height:14rem; overflow:auto; border:1px solid var(--line,#dce3ec); border-radius:6px; }
  li { display:flex; min-width:0; justify-content:space-between; gap:6px; padding:5px 7px; }
  li+li { border-top:1px solid var(--line,#dce3ec); }
  .model-name,.model-actions,.check-line,.remove { display:flex; align-items:center; gap:5px; }
  .model-name { min-width:0; }
  .model-name span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .model-actions { flex:none; font-size:12px; }
  .remove { justify-content:flex-end; }
  .plan-warning { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding:8px; border-radius:var(--field-radius,5px); background:#fff7e9; color:#734b16; }
  p.warning { color:#a63340; }
  @media(max-width:470px){
    .row { grid-template-columns:1fr; }
    .provider-current { grid-template-columns:minmax(0,1fr); gap:3px; }
    .provider-picker { align-items:end; }
  }
</style>
