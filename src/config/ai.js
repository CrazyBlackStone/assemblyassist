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
 *  - verify: gemini-3.5-flash-lite caught every reversed part and passed every correct one in
 *    calibrated crops (12/12, ~1.2 s, ~$0.0006 a check).
 *  - verifySecond: a second look at polarized parts (diodes, LEDs, tantalums, chips) when the
 *    first check says "wrong way round", can't tell for a reason other than the light, or
 *    could not see the board's printed mark. Benchmarked on 56 close-ups of diodes, LEDs,
 *    MELFs and tantalums (clear, dim, glare, low resolution; Dec 2026), with the board's
 *    printed mark read and compared by the app: gemini-3.8-flash with low reasoning read
 *    every printed mark (54/54) and gave no wrong answer (~3.8 s, ~$0.002). claude-sonnet-5.5
 *    read 48/54 at ~$0.004; claude-haiku-5.5 49/54 at ~$0.0003 but missed one reversed part;
 *    the first model reads 44/54, so it runs first and this one only when needed.
 *  - assistant: deepseek-v4.1-flash: right action every time (12/12), ~0.8 s, ~$0.00014.
 *  - orderPlan: claude-haiku-5.5. On a 73-part board: no invented or missing parts, hard ICs
 *    first, tall parts last, ~9 s, ~$0.002 a plan. gemini-3.5-flash-lite was faster but
 *    listed the back-side parts twice in 2 of 3 plans. (The app keeps a part named on its
 *    own where it is named, so repeats don't reach the list.) The order task is text only,
 *    so Haiku's inputs (text, image, file) don't limit it.
 * A task may add `reasoning` (OpenRouter's reasoning setting), e.g. { effort: 'low' }.
 */
export const TASKS = {
  verify: {
    label: 'Placement check',
    modality: 'image',
    provider: 'openrouter',
    model: 'google/gemini-3.5-flash-lite',
    needs: 'image',
    timeoutMs: 40000,
    maxTokens: 500,
    temperature: 0,
  },
  verifySecond: {
    label: 'Placement check, second look',
    modality: 'image',
    provider: 'openrouter',
    model: 'google/gemini-3.8-flash',
    needs: 'image',
    timeoutMs: 40000,
    maxTokens: 3000, // it reasons before answering
    temperature: 0,
    reasoning: { effort: 'low' },
  },
  assistant: {
    label: 'Voice assistant',
    modality: 'language',
    provider: 'openrouter',
    model: 'deepseek/deepseek-v4.1-flash',
    needs: 'text',
    timeoutMs: 20000,
    maxTokens: 500,
    temperature: 0.1,
  },
  orderPlan: {
    label: 'Order suggestion',
    modality: 'language',
    provider: 'openrouter',
    model: 'anthropic/claude-haiku-5.5',
    needs: 'text',
    timeoutMs: 45000,
    maxTokens: 3000,
    temperature: 0.2,
  },
  // During setup: is each downloaded 3D model the right package? Text only (names and
  // measured sizes). Whatever it picks is then measured against the pads (no AI) before use.
  modelCheck: {
    label: '3D model check',
    modality: 'language',
    provider: 'openrouter',
    model: 'anthropic/claude-haiku-5.5',
    needs: 'text',
    timeoutMs: 45000,
    maxTokens: 2500,
    temperature: 0,
  },
}

/**
 * Speech to text, through OpenRouter. Benchmarked on 142 spoken clips (build commands in six
 * voices, quiet ones in a noisy room, commands with someone else talking over them, other
 * people's chatter, and desk noise: clinks, coughs, thumps, hum), scored by what the app did
 * with each transcript (wake word, then command):
 *   x-ai/grok-stt-2.0              138/142  ~0.35 s  ~$0.10 per hour of speech
 *   google/gemini-3.5-transcribe   136/142  ~1.2 s
 *   openai/gpt-transcribe          131/142  ~0.65 s
 *   google/gemini-3.5-flash-lite   114/142  ~0.95 s  (a chat model told to transcribe)
 * None of them turned noise or other people's talk into a command.
 * The engines are tried in order, skipping those whose provider has no key; with none, the
 * browser's recognizer is the fallback.
 *  - 'openrouter-stt': OpenRouter's dedicated /audio/transcriptions (JSON, keyterms)
 *  - 'transcriptions': OpenAI-compatible /audio/transcriptions with a form upload (OpenAI, Groq, ...)
 *  - 'chat-audio': a chat model that accepts audio input, via OpenRouter
 */
export const STT = {
  label: 'Speech to text',
  modality: 'speech',
  timeoutMs: 15000,
  engines: [
    { provider: 'openai', kind: 'transcriptions', model: 'gpt-4o-mini-transcribe', pricePerMinute: 0.003 },
    { provider: 'openrouter', kind: 'openrouter-stt', model: 'x-ai/grok-stt-2.0', timeoutMs: 6000 },
    { provider: 'openrouter', kind: 'openrouter-stt', model: 'google/gemini-3.5-transcribe', timeoutMs: 6000 },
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

const origin = (u) => {
  try {
    return new URL(u).origin
  } catch {
    return ''
  }
}

/** Accounts (server/accounts.mjs): each user's boards, kept on the server. Defaults to /accounts on the AI proxy's host. */
export const ACCOUNTS_URL = (env.VITE_ACCOUNTS_URL || (PROXY_URL && origin(PROXY_URL) ? `${origin(PROXY_URL)}/accounts` : '')).replace(/\/$/, '')
