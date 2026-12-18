import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CompatibleOperation } from '../src/lib/providers/transport'
export function allowedRelayBases(config?:string):Set<string>|null
export function providerRelay(request:Request,operation:CompatibleOperation,send?:typeof fetch,allowed?:Set<string>|null):Promise<Response>
export function handleProviderRelay(operation:CompatibleOperation,send?:typeof fetch):(request:IncomingMessage,response:ServerResponse)=>Promise<void>
