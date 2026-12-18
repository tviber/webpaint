import {lookup} from 'node:dns/promises'
import {request} from 'node:https'
import {BlockList,isIP} from 'node:net'
import {Readable} from 'node:stream'
import {providerBase} from '../src/lib/providers/providerEndpoints.js'

export class NonPublicDestination extends Error {}
const blocked4=new BlockList()
for(const [address,prefix] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3],
  ['168.63.129.16',32],
])blocked4.addSubnet(address,prefix,'ipv4')
const global6=new BlockList()
global6.addSubnet('2000::',3,'ipv6')
const blocked6=new BlockList()
for(const [address,prefix] of [
  ['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20],
])blocked6.addSubnet(address,prefix,'ipv6')

export function isPublicAddress(address){
  const family=isIP(address)
  return family===4?!blocked4.check(address,'ipv4'):
    family===6&&global6.check(address,'ipv6')&&!blocked6.check(address,'ipv6')
}

const hostPart=url=>url.hostname.replace(/^\[|\]$/g,'').toLowerCase()
function safeHost(host){
  if(isIP(host))return isPublicAddress(host)
  return host.includes('.')&&!host.endsWith('.')&&
    !/(?:^|\.)(?:localhost|local|internal|lan|home|localdomain)$|(?:^|\.)home\.arpa$/i.test(host)
}

export function isPublicApiBase(base){
  try{
    if(!base||base.length>1000||providerBase(base)!==base)return false
    const url=new URL(base)
    return !url.port&&safeHost(hostPart(url))&&
      /^\/[A-Za-z0-9._~!$&'()+,;=:@/-]+$/.test(url.pathname)
  }catch{return false}
}

export async function resolvePublicAddress(host,signal,dnsLookup=lookup){
  signal?.throwIfAborted()
  if(!safeHost(host))throw new NonPublicDestination()
  const direct=isIP(host)
  if(direct)return {address:host,family:direct}
  let abort
  try{
    const queries=[dnsLookup(host,{all:true,verbatim:true})]
    if(signal)queries.push(new Promise((_,reject)=>{
      abort=()=>reject(signal.reason)
      signal.addEventListener('abort',abort,{once:true})
      if(signal.aborted)abort()
    }))
    const addresses=await Promise.race(queries)
    if(!addresses.length||addresses.some(row=>row.family!==isIP(row.address)||!isPublicAddress(row.address)))throw new NonPublicDestination()
    return addresses.find(row=>row.family===4)??addresses[0]
  }finally{
    if(abort)signal?.removeEventListener('abort',abort)
  }
}

export function pinLookup(host,pinned){
  return (requested,options,done)=>{
    if(requested!==host)return done(new NonPublicDestination())
    if(options?.all)return done(null,[pinned])
    done(null,pinned.address,pinned.family)
  }
}

// The TLS connection keeps the origin host for certificate validation, but the
// socket only gets the already-verified address. Never allow a second DNS lookup.
export async function sendPublic(input,options){
  const url=new URL(input),host=hostPart(url)
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.search||url.hash||
    !isPublicApiBase(providerBase(url.href)))throw new NonPublicDestination()
  const pinned=await resolvePublicAddress(host,options.signal)
  return new Promise((resolve,reject)=>{
    const outgoing=request(url,{
      method:options.method,headers:options.headers,signal:options.signal,agent:false,
      family:pinned.family,autoSelectFamily:false,lookup:pinLookup(host,pinned),
      rejectUnauthorized:true,...(!isIP(host)?{servername:host}:{}),
    },incoming=>{
      if(!incoming.statusCode||incoming.statusCode<200||incoming.statusCode>599){
        incoming.destroy()
        reject(new Error('Invalid upstream status'))
      }else if([204,205,304].includes(incoming.statusCode)){
        incoming.resume()
        resolve(new Response(null,{status:incoming.statusCode??502,headers:incoming.headers}))
      }else{
        resolve(new Response(Readable.toWeb(incoming),{status:incoming.statusCode,headers:incoming.headers}))
      }
    })
    outgoing.on('upgrade',(_response,socket)=>{socket.destroy();reject(new Error('Unexpected upstream upgrade'))})
    outgoing.on('error',reject)
    outgoing.end(options.body)
  })
}
