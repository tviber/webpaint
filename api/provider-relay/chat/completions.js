import { handleProviderRelay } from '../../../server/providerRelay.mjs'

export const config={maxDuration:60}
export default handleProviderRelay('chat/completions')
