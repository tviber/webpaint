import { dashscopeRelay } from '../../../src/lib/providers/dashscopeRelay.ts'

export const config={maxDuration:60}
export default { fetch: (request:Request)=>dashscopeRelay(request,'chat/completions') }
