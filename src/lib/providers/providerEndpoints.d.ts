export const DASHSCOPE_PAYG_BASE:string
export const RELAY_BODY_LIMIT:number
export const ALIBABA_PLAN_ERROR:string
export const relayProviders:ReadonlyArray<{base:string;suggested?:'relay'}>
export function providerBase(input:string):string
export function isRestrictedAlibabaPlan(base:string):boolean
export function assertSupportedCompatibleProvider(base:string,token:string):void
