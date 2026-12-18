<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import { Check, Pencil, Plus, RefreshCw, Trash2 } from '@lucide/svelte'
  import { Button } from '@ui-sdk/svelte/button'
  import { Checkbox } from '@ui-sdk/svelte/checkbox'
  import { Input } from '@ui-sdk/svelte/input'
  import { connectionMode } from './transport'
  import { addProviderModel, fetchModels, mergeProviderCatalog, removeProviderModel, renameProviderModel, replaceProvider,
    type Provider, type ProviderModel, type ProviderState } from './settings'

  let {provider,settings,changedConnection,onchange}: {
    provider:Provider;settings:ProviderState;changedConnection:boolean;onchange:(settings:ProviderState)=>boolean|void
  }=$props()
  let manual=$state(''), query=$state('')
  let editing=$state<string>(), nextId=$state(''), deleting=$state<string>()
  let editForm=$state<HTMLFormElement>()
  let modelList=$state<HTMLUListElement>()
  let addForm:HTMLFormElement
  let busy=$state(false), warning=$state(''), status=$state('')
  let request:AbortController|undefined
  let filtered=$derived(provider.models.filter(m=>m.id.toLowerCase().includes(query.trim().toLowerCase())))
  let configuredBase=$derived(provider.base)
  let configuredToken=$derived(provider.token)
  let configuredMode=$derived(connectionMode(provider))

  function cancelFetch(){
    request?.abort()
    request=undefined
    busy=false
  }
  onDestroy(cancelFetch)
  $effect(()=>{
    configuredBase;configuredToken;configuredMode
    untrack(cancelFetch)
  })

  function commit(next:ProviderState,message=''){
    warning='';status=''
    if(onchange(next)===false)warning='浏览器未保存模型设置。'
    else status=message
  }
  function patchModel(id:string,patch:Partial<ProviderModel>){
    commit(replaceProvider(settings,{...provider,models:provider.models.map(m=>m.id===id?{...m,...patch}:m)}))
  }
  function enableAll(enabled:boolean){
    commit(replaceProvider(settings,{...provider,models:provider.models.map(model=>({...model,enabled}))}))
  }
  function setDefault(model:ProviderModel){
    if(model.vision&&model.enabled)commit({...settings,defaultModel:{providerId:provider.id,modelId:model.id}},'默认模型已更新。')
  }
  async function retrieve(){
    if(request||changedConnection)return
    const p=provider,current=new AbortController()
    request=current
    const timeout=setTimeout(()=>current.abort(),15_000)
    busy=true;warning='';status=''
    try{
      const models=await fetchModels(p.base,p.token,current.signal,fetch,p.connection)
      if(request!==current||provider.id!==p.id||provider.base!==p.base||provider.token!==p.token||connectionMode(provider)!==connectionMode(p))return
      const next=mergeProviderCatalog(settings,p.id,models)
      const count=next.providers.find(item=>item.id===p.id)?.models.length??0
      commit(next,models.length?`模型列表已更新，共 ${count} 个模型。`:'服务商没有返回模型。')
    }catch(error){
      if(request===current)warning=current.signal.aborted?'获取模型超时。':error instanceof Error?error.message:'无法获取模型。'
    }finally{
      clearTimeout(timeout)
      if(request===current){request=undefined;busy=false}
    }
  }
  function addModel(e:SubmitEvent){
    e.preventDefault()
    warning='';status=''
    try{
      commit(addProviderModel(settings,provider.id,manual),'已添加模型。')
      manual='';query=''
    }catch(e){warning=e instanceof Error?e.message:'未能添加模型。'}
  }
  async function startEdit(id:string){
    deleting=undefined;editing=id;nextId=id;warning='';status=''
    await tick()
    const field=editForm?.elements.namedItem('new-model-id')
    if(field instanceof HTMLInputElement){field.focus();field.select()}
  }
  async function focusEdit(id:string){
    await tick()
    const button=Array.from(modelList?.querySelectorAll<HTMLButtonElement>('[data-edit-model]')??[]).find(el=>el.dataset.editModel===id)
    if(button)button.focus()
    else {
      const field=addForm?.elements.namedItem('add-model-id')
      if(field instanceof HTMLInputElement)field.focus()
    }
  }
  async function stopEdit(){
    const id=editing
    editing=undefined;warning=''
    if(id)await focusEdit(id)
  }
  async function rename(e:SubmitEvent){
    e.preventDefault()
    if(!editing)return
    try{
      commit(renameProviderModel(settings,provider.id,editing,nextId),'模型 ID 已更新。')
      const id=nextId.trim()
      editing=undefined;query=''
      await focusEdit(id)
    }catch(error){warning=error instanceof Error?error.message:'未能更新模型。'}
  }
  function startRemove(id:string){
    editing=undefined;deleting=id;warning='';status=''
  }
  async function remove(id:string){
    const index=filtered.findIndex(m=>m.id===id)
    commit(removeProviderModel(settings,provider.id,id),'已删除模型。')
    deleting=undefined
    const next=filtered.filter(m=>m.id!==id)
    await focusEdit(next[Math.min(index,next.length-1)]?.id??'')
  }
</script>

<section class="model-section" aria-label="模型管理">
  <div class="section-head">
    <h3>模型 <small>{provider.models.length}</small></h3>
    <Button type="button" class="provider-button" onclick={retrieve} disabled={busy||changedConnection}>
      <RefreshCw size={13} aria-hidden="true"/> {busy?'获取中…':'获取模型'}
    </Button>
  </div>
  <form class="inline" bind:this={addForm} onsubmit={addModel}>
    <Input class="provider-input" name="add-model-id" bind:value={manual} aria-label="模型 ID" maxlength={240} placeholder="手动添加模型 ID" />
    <Button type="submit" class="provider-button" disabled={!manual.trim()}><Plus size={14} aria-hidden="true"/> 添加</Button>
  </form>
  {#if provider.models.length}
    <div class="inline">
      <Input class="provider-input" bind:value={query} aria-label="筛选模型" placeholder="筛选模型" />
      <Button type="button" class="provider-button" onclick={()=>enableAll(true)}>全选</Button>
      <Button type="button" class="provider-button" onclick={()=>enableAll(false)}>全不选</Button>
    </div>
    <ul class="models" aria-label="模型列表" bind:this={modelList}>
      {#each filtered as model (model.id)}
        {@const isDefault = settings.defaultModel?.providerId===provider.id && settings.defaultModel.modelId===model.id}
        <li>
          {#if editing===model.id}
            <form class="inline edit" bind:this={editForm} onsubmit={rename}>
              <Input class="provider-input" name="new-model-id" aria-label="新模型 ID" bind:value={nextId} maxlength={240} required
                onkeydown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();void stopEdit()}}} />
              <Button type="submit" class="provider-button small" disabled={!nextId.trim()}>保存模型</Button>
              <Button type="button" class="provider-button small" onclick={stopEdit}>取消</Button>
            </form>
          {:else}
            <div class="model-row">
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
                <Button type="button" class="provider-button small" aria-label={isDefault?model.id+' 是默认模型':'设 '+model.id+' 为默认模型'}
                  disabled={isDefault||!model.enabled||!model.vision} onclick={()=>setDefault(model)}>{isDefault?'默认':'设默认'}</Button>
                <Button type="button" class="plain icon-action model-icon" data-edit-model={model.id} aria-label={'编辑 '+model.id} title="编辑模型 ID" onclick={()=>startEdit(model.id)}><Pencil size={13} aria-hidden="true"/></Button>
                <Button type="button" class="plain icon-action model-icon danger" aria-label={'删除 '+model.id} title="删除模型" onclick={()=>startRemove(model.id)}><Trash2 size={13} aria-hidden="true"/></Button>
              </div>
            </div>
            {#if deleting===model.id}
              <div class="confirm">
                <p>{isDefault?'删除后将取消默认模型。':'删除这个模型？'}</p>
                <Button type="button" class="provider-button small" onclick={()=>{deleting=undefined}}>取消</Button>
                <Button type="button" class="provider-button small danger" onclick={()=>remove(model.id)}>确认删除模型</Button>
              </div>
            {/if}
          {/if}
        </li>
      {:else}
        <li class="empty">没有匹配的模型。</li>
      {/each}
    </ul>
  {/if}
  {#if warning}<p role="alert" class="warning">{warning}</p>{:else if status}<p role="status">{status}</p>{/if}
</section>

<style>
  .model-section { border-top:1px solid var(--line); padding-top:9px; display:grid; gap:8px; min-width:0; }
  .section-head,.model-row,.confirm { display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap; }
  h3,p { margin:0; font-size:inherit; }
  p,small,.model-actions span,.empty { color:var(--muted,#526175); }
  small { font-weight:500; margin-left:2px; }
  .inline,.model-name,.model-actions { display:flex; align-items:center; gap:6px; min-width:0; }
  .inline :global(input) { flex:1 1 auto; min-width:0; }
  .models { list-style:none; margin:0; padding:0; max-height:16rem; overflow:auto; border:1px solid var(--line); border-radius:var(--field-radius,5px); }
  li { min-width:0; padding:5px 7px; }
  li+li { border-top:1px solid var(--line); }
  .model-name { flex:1 1 100px; }
  .model-name span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .model-actions { flex:none; font-size:12px; }
  .model-actions :global(.model-icon) { width:26px; min-height:26px; margin:0; padding:0; }
  .model-actions :global(.danger) { color:#96333e; }
  .confirm { justify-content:flex-end; padding-top:5px; }
  .confirm p { margin-right:auto; }
  .warning { color:#a63340; }
</style>
