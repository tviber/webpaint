export const DASHSCOPE_PAYG_BASE='https://dashscope.aliyuncs.com/compatible-mode/v1'
export const DASHSCOPE_BODY_LIMIT=4_000_000
const RESTRICTED_ALIBABA_HOSTS=new Set(['token-plan.cn-beijing.maas.aliyuncs.com','coding.dashscope.aliyuncs.com'])
export const ALIBABA_PLAN_ERROR='百炼 Token Plan / Coding Plan 不支持在 WebPaint 使用。请改用百炼北京按量付费地址和对应的 API Key。'
export function isRestrictedAlibabaPlan(base:string):boolean {
  try {return RESTRICTED_ALIBABA_HOSTS.has(new URL(base.trim()).hostname.toLowerCase().replace(/\.$/,''))}
  catch {return false}
}
export function assertSupportedCompatibleProvider(base:string,token:string):void {
  if(isRestrictedAlibabaPlan(base)||/^sk-sp-/i.test(token.trim()))throw Error(ALIBABA_PLAN_ERROR)
}
export type CompatibleOperation='models'|'chat/completions'

export function relayPath(upstream:URL,op:CompatibleOperation):string|null {
  return upstream.href===DASHSCOPE_PAYG_BASE+'/'+op ? '/api/dashscope/'+op : null
}
export function compatibleRequest(upstream:URL,op:CompatibleOperation):URL {
  const path=relayPath(upstream,op)
  return path&&typeof location!=='undefined' ? new URL(path,location.origin) : upstream
}
