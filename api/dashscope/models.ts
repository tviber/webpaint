import { dashscopeRelay } from '../../src/lib/providers/dashscopeRelay.ts'

export default { fetch: (request:Request)=>dashscopeRelay(request,'models') }
