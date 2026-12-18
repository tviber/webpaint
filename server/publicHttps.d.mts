import type {LookupAddress} from 'node:dns'
export class NonPublicDestination extends Error {}
export function isPublicAddress(address:string):boolean
export function isPublicApiBase(base:string):boolean
export function resolvePublicAddress(host:string,signal?:AbortSignal,lookup?:(hostname:string,options:{all:true;verbatim:true})=>Promise<LookupAddress[]>):Promise<LookupAddress>
export function pinLookup(host:string,pinned:LookupAddress):(requested:string,options:{all?:boolean},done:(err:Error|null,address?:unknown,family?:number)=>void)=>void
export function sendPublic(input:string,options:RequestInit):Promise<Response>
