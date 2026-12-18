export const DASHSCOPE_PAYG_BASE='https://dashscope.aliyuncs.com/compatible-mode/v1'
export const RELAY_BODY_LIMIT=4_000_000
export const relayProviders=[
  {base:DASHSCOPE_PAYG_BASE,suggested:'relay'},
  {base:'https://api.openai.com/v1'},
  {base:'https://openrouter.ai/api/v1'},
  {base:'https://api.deepseek.com/v1'},
  {base:'https://generativelanguage.googleapis.com/v1beta/openai'},
]
const restrictedHosts=new Set(['token-plan.cn-beijing.maas.aliyuncs.com','token-plan.ap-southeast-1.maas.aliyuncs.com','coding.dashscope.aliyuncs.com','coding-intl.dashscope.aliyuncs.com'])
export const ALIBABA_PLAN_ERROR='百炼 Token Plan / Coding Plan 不支持在 WebPaint 使用。请改用百炼北京按量付费地址和对应的 API Key。'

/** @param {string} input */
export function providerBase(input){
  const url=new URL(input.trim())
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)
    throw Error('请输入不带账号密码、查询参数或锚点的 HTTPS 地址。')
  const path=url.pathname.replace(/\/+$/,'').replace(/\/(?:chat\/completions|models)$/,'')
  return url.origin+(path||'/v1')
}

/** @param {string} base */
export function isRestrictedAlibabaPlan(base){
  try{return restrictedHosts.has(new URL(base.trim()).hostname.toLowerCase().replace(/\.$/,''))}
  catch{return false}
}

/** @param {string} base @param {string} token */
export function assertSupportedCompatibleProvider(base,token){
  if(isRestrictedAlibabaPlan(base)||/^sk-sp-/i.test(token.trim()))throw Error(ALIBABA_PLAN_ERROR)
}
