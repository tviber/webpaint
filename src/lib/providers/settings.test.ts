import assert from 'node:assert/strict'
import {test} from 'node:test'
import {defaultVision, emptyProviders, fetchModels, mergeModelList, providerBase,
  readProviders, replaceProvider, writeProviders, type Provider} from './settings.ts'

const provider:Provider={
  id:'one',name:'Provider',base:'https://provider.example/v1',token:'test-secret',remember:false,
  models:[{id:'vision',enabled:true,vision:true}],
}
const settings={providers:[provider],defaultModel:{providerId:provider.id,modelId:'vision'}}

test('provider endpoint normalizes common pasted paths without weakening HTTPS or changing case',()=>{
  assert.equal(providerBase('https://PROVIDER.example/Case/v1/chat/completions/'),'https://provider.example/Case/v1')
  assert.equal(providerBase('https://provider.example/models'),'https://provider.example/v1')
  for(const address of ['http://provider.example/v1','https://a:b@provider.example','https://provider.example?x=1','https://provider.example/#x'])
    assert.throws(()=>providerBase(address),/HTTPS/)
})
test('default target is bound to one enabled vision model and credential does not cross endpoints',()=>{
  assert.deepEqual(defaultVision(settings),{base:provider.base,model:'vision',token:'test-secret',providerName:'Provider'})
  assert.equal(defaultVision(replaceProvider(settings,{...provider,models:[{id:'vision',enabled:true,vision:false}]})),null)
  const changed=replaceProvider(settings,{...provider,base:'https://other.example/v1'})
  assert.equal(changed.providers[0].token,'')
  assert.deepEqual(changed.providers[0].models,[])
  assert.equal(changed.defaultModel,null)
  assert.deepEqual(emptyProviders(),{providers:[],defaultModel:null})
})
test('discovery sends only the saved credential and avoids following redirects',async()=>{
  const models=await fetchModels(provider.base,provider.token,new AbortController().signal,async(url,opts)=>{
    assert.equal(String(url),'https://provider.example/v1/models')
    assert.equal(opts?.redirect,'error')
    assert.equal(opts?.credentials,'omit')
    assert.equal(new Headers(opts?.headers).get('authorization'),'Bearer test-secret')
    return Response.json({data:[
      {id:'gpt-4o',input_modalities:['text']},
      {id:'unknown',architecture:{modality:'text+image->text'}},
      {id:'bare-model'},
      {id:'gpt-4o-mini'},
      {id:'gpt-4o-mini'},
      {id:'bad id'},
    ]})
  })
  assert.deepEqual(models.map(x=>[x.id,x.vision,x.enabled]),[
    ['bare-model',false,false],['gpt-4o',false,false],['gpt-4o-mini',true,false],['unknown',true,false],
  ])
  const updated=mergeModelList([{id:'gpt-4o-mini',vision:false,enabled:true,visionOverride:true}],models)
  assert.deepEqual(updated.find(x=>x.id==='gpt-4o-mini'),{id:'gpt-4o-mini',vision:false,enabled:true,visionOverride:true})
})
test('unremembered secrets are session-bound and rejected on local-state endpoint mismatch',()=>{
  const savedLocal=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  const savedSession=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage')
  const local=new Map<string,string>(),session=new Map<string,string>()
  const set=(key:string,value:Map<string,string>)=>Object.defineProperty(globalThis,key,{configurable:true,value:{getItem:value.get.bind(value),setItem:value.set.bind(value)}})
  set('localStorage',local);set('sessionStorage',session)
  try {
    writeProviders(settings)
    assert.ok(!JSON.stringify([...local.values()]).includes('test-secret'))
    assert.equal(defaultVision(readProviders())?.token,'test-secret')
    const key=[...local.keys()][0]!
    local.set(key,local.get(key)!.replace(provider.base,'https://evil.example/v1'))
    assert.equal(defaultVision(readProviders())?.token,'')
    writeProviders({...settings,providers:[{...provider,remember:true}]})
    assert.ok(JSON.stringify([...local.values()]).includes('test-secret'))
    assert.equal(defaultVision(readProviders())?.token,'test-secret')
  } finally {
    if(savedLocal)Object.defineProperty(globalThis,'localStorage',savedLocal)
    else Reflect.deleteProperty(globalThis,'localStorage')
    if(savedSession)Object.defineProperty(globalThis,'sessionStorage',savedSession)
    else Reflect.deleteProperty(globalThis,'sessionStorage')
  }
})
