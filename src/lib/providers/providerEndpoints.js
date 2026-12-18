export const RELAY_BODY_LIMIT=4_000_000

/** @param {string} input */
export function providerBase(input){
  const url=new URL(input.trim())
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)
    throw Error('请输入不带账号密码、查询参数或锚点的 HTTPS 地址。')
  const path=url.pathname.replace(/\/+$/,'').replace(/\/(?:chat\/completions|models)$/,'')
  return url.origin+(path||'/v1')
}
