// ============================================================================
// AI configuration. Defined in code only: nothing here is shown or editable in the app.
//
// Keys come from build-time environment variables (Vite inlines VITE_* at build):
//   local dev:  put them in .env.local (gitignored)
//   GitHub Pages: add them as repository secrets; .github/workflows/deploy.yml passes them in.
//
// WARNING: anything inlined into a static site can be read by anyone who opens it.
// Put a spending limit on these keys, or set VITE_AI_PROXY_URL to a server (e.g. the
// EC2 backend) that adds the key itself, so no key ships to the browser at all.
// With no key and no proxy, every AI call runs in simulated mode.
// ============================================================================

const env = (typeof import.meta !== 'undefined' && import.meta.env) || {}

export const KEYS = {
  openrouter: env.VITE_OPENROUTER_API_KEY || '',
  openai: env.VITE_OPENAI_API_KEY || '',
}

/** Optional proxy: requests go to `${PROXY_URL}/${provider}/...` without an Authorization header. */
export const PROXY_URL = (env.VITE_AI_PROXY_URL || '').replace(/\/$/, '')
/** Which providers the proxy has keys for (comma list). Unset = every provider. */
export const PROXY_PROVIDERS = (env.VITE_AI_PROXY_PROVIDERS || '').split(',').map((s) => s.trim()).filter(Boolean)

export const PROVIDERS = {
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', extraBody: { usage: { include: true } } },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', extraBody: {} },
}

export const hasProvider = (p) => (PROXY_URL ? !PROXY_PROVIDERS.length || PROXY_PROVIDERS.includes(p) : Boolean(KEYS[p]))

/**
 * Model per call, chosen by benchmark on the app's own prompts (Nov 2026, OpenRouter):
 *  - verify: gemini-2.5-flash caught every reversed part and passed every correct one in
 *    calibrated crops (12/12, ~1.1 s, ~$0.0004 a check). gemini-2.5-flash-lite is the cheaper
 *    fallback (11/12, ~0.6 s, ~$0.0001); its miss said "can't tell", not "fine".
 *  - assistant: gemini-2.5-flash-lite: right action every time (8/8), ~0.45 s, ~$0.00014.
 *  - orderPlan: gemini-2.5-flash-lite: valid plan that follows the difficulty order every
 *    time (3/3), ~1.2 s, ~$0.0003. (llama-3.3-70b took 7–20 s; glm-5.3-flash needs
 *    reasoning on, ~4 s, and was valid 2/3.)
 * A task may add `reasoning` (OpenRouter's reasoning setting), e.g. { effort: 'low' }.
 */
export const TASKS = {
  verify: {
    label: 'Placement check',
    modality: 'image',
    provider: 'openrouter',
    model: 'google/gemini-2.5-flash',
    needs: 'image',
    timeoutMs: 40000,
    maxTokens: 500,
    temperature: 0,
  },
  assistant: {
    label: 'Voice assistant',
    modality: 'language',
    provider: 'openrouter',
    model: 'google/gemini-2.5-flash-lite',
    needs: 'text',
    timeoutMs: 20000,
    maxTokens: 500,
    temperature: 0.1,
  },
  orderPlan: {
    label: 'Order suggestion',
    modality: 'language',
    provider: 'openrouter',
    model: 'google/gemini-2.5-flash-lite',
    needs: 'text',
    timeoutMs: 45000,
    maxTokens: 1500,
    temperature: 0.2,
  },
}

/**
 * Speech to text, through OpenRouter. Benchmarked on 24 spoken build commands, scored by whether
 * the app's command parser reads the transcript like the original: gemini-3.5-flash-lite 23/24
 * at ~0.8 s (its miss was harmless: "go to U2" -> "go to YouTube", not a command);
 * qwen3.8-omni-flash 24/24 at ~1.8 s is the more accurate, slower alternative.
 * The first entry whose provider has a key is used; with none, the browser's recognizer is the fallback.
 *  - 'transcriptions': OpenAI-compatible /audio/transcriptions (OpenAI, Groq, ...)
 *  - 'chat-audio': a chat model that accepts audio input, via OpenRouter
 */
export const STT = {
  label: 'Speech to text',
  modality: 'speech',
  timeoutMs: 15000,
  engines: [
    { provider: 'openai', kind: 'transcriptions', model: 'gpt-4o-mini-transcribe', pricePerMinute: 0.003 },
    { provider: 'openrouter', kind: 'chat-audio', model: 'google/gemini-3.5-flash-lite' },
  ],
}

/**
 * Spoken replies (speech out): OpenRouter's audio-output model, streamed as 24 kHz 16-bit PCM
 * so playback starts after about half a second (~$0.0005 per sentence; repeated phrases are
 * cached). The browser's voice is the fallback.
 */
export const TTS = {
  label: 'Spoken replies',
  modality: 'speech',
  provider: 'openrouter',
  model: 'openai/gpt-audio-mini',
  voice: 'alloy',
  sampleRate: 24000,
  timeoutMs: 8000,
}

/** Fallback prices (USD per 1M tokens) when the provider reports no cost. Unknown stays "unknown". */
export const PRICE_TABLE = {
  // 'openai/gpt-4o-mini': { input: 0.15, output: 0.6 },
}

/** Phone pairing. Leave empty for the public PeerJS server; set a TURN relay (e.g. coturn on EC2) if campus Wi-Fi blocks WebRTC. */
function iceServers() {
  try {
    if (env.VITE_ICE_SERVERS) return JSON.parse(env.VITE_ICE_SERVERS)
  } catch {
    console.warn('VITE_ICE_SERVERS is not valid JSON; using the default STUN server.')
  }
  return [{ urls: 'stun:stun.l.google.com:19302' }]
}

export const PAIRING = {
  peerHost: env.VITE_PEER_HOST || '',
  peerPort: Number(env.VITE_PEER_PORT || 443),
  peerPath: env.VITE_PEER_PATH || '/',
  iceServers: iceServers(),
  /** Optional URL returning {"iceServers": [...]} with short-lived TURN credentials (e.g. the EC2 server's /turn). */
  iceUrl: env.VITE_ICE_URL || '',
}
