import { TTS, hasProvider } from '../../config/ai.js'
import { baseUrl, authHeaders, resolveCost } from '../ai/provider.js'
import { recordCall, logFailure } from '../../state/logs.js'

// Spoken replies through an AI voice (speech out), streamed from OpenRouter's audio model as
// 16-bit PCM and played as it arrives. Repeated phrases are cached so they cost nothing the
// second time. Returns false when it can't speak, so the caller falls back to the browser voice.

let audioCtx = null
let playing = [] // scheduled AudioBufferSourceNodes
let runId = 0
let endsAt = 0
let abort = null
const cache = new Map() // text -> Float32Array (most recent last)

export const canSpeakAI = () => typeof window !== 'undefined' && 'AudioContext' in window && hasProvider(TTS.provider)

/** True while AI speech is playing (so hands-free listening ignores the app's own voice). */
export const isSpeakingAI = () => audioCtx != null && audioCtx.currentTime < endsAt

export function stopAI() {
  runId++
  abort?.abort()
  abort = null
  for (const s of playing) {
    try {
      s.stop()
    } catch {
      /* already stopped */
    }
  }
  playing = []
  endsAt = 0
}

/** Inside a tap: let this page play sound later (phones block audio a page starts on its own). */
export function unlockAI() {
  if (!canSpeakAI()) return
  try {
    const ctx = context()
    const src = ctx.createBufferSource()
    src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate)
    src.connect(ctx.destination)
    src.start()
  } catch {
    /* no audio here */
  }
}

function context() {
  audioCtx ??= new AudioContext({ sampleRate: TTS.sampleRate })
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
  return audioCtx
}

/** Queue samples to play right after what is already queued. */
function schedule(samples) {
  const ctx = context()
  const buf = ctx.createBuffer(1, samples.length, TTS.sampleRate)
  buf.copyToChannel(samples, 0)
  const src = ctx.createBufferSource()
  src.buffer = buf
  src.connect(ctx.destination)
  const at = Math.max(ctx.currentTime + 0.03, endsAt)
  src.start(at)
  endsAt = at + buf.duration
  playing.push(src)
  src.onended = () => (playing = playing.filter((x) => x !== src))
}

function pcm16ToFloat(bytes) {
  const n = Math.floor(bytes.length / 2)
  const out = new Float32Array(n)
  const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2)
  for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}

const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))

/** Speak `text` with the AI voice. Resolves true once audio has started, false if it couldn't. */
export async function speakAI(text) {
  if (!canSpeakAI() || !text) return false
  stopAI()
  const id = runId
  const cached = cache.get(text)
  if (cached) {
    schedule(cached)
    return true
  }
  const started = performance.now()
  const ctrl = new AbortController()
  abort = ctrl
  const timer = setTimeout(() => ctrl.abort(), TTS.timeoutMs)
  const chunks = []
  let usage = null
  let gotAudio = false
  let pending = new Uint8Array(0) // odd byte carried between chunks
  try {
    const res = await fetch(`${baseUrl(TTS.provider)}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...authHeaders(TTS.provider) },
      body: JSON.stringify({
        model: TTS.model,
        stream: true,
        modalities: ['text', 'audio'],
        audio: { voice: TTS.voice, format: 'pcm16' },
        usage: { include: true },
        messages: [
          { role: 'system', content: 'You are the voice of Parvis, a friendly build companion. Read the user message aloud exactly as written, in a warm, upbeat, relaxed voice, clearly and not too fast. Do not add, drop or change any words.' },
          { role: 'user', content: text },
        ],
      }),
    })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line.startsWith('data:') || line === 'data: [DONE]') continue
        let evt
        try {
          evt = JSON.parse(line.slice(5))
        } catch {
          continue
        }
        if (evt.usage) usage = evt.usage
        const data = evt.choices?.[0]?.delta?.audio?.data
        if (!data || id !== runId) continue
        let bytes = b64ToBytes(data)
        if (pending.length) bytes = Uint8Array.from([...pending, ...bytes])
        pending = bytes.length % 2 ? bytes.slice(-1) : new Uint8Array(0)
        const samples = pcm16ToFloat(bytes.length % 2 ? bytes.slice(0, -1) : bytes)
        if (samples.length) {
          chunks.push(samples)
          schedule(samples)
          gotAudio = true
        }
      }
    }
    clearTimeout(timer)
    if (!gotAudio) throw new Error('No audio in the response')
    // Cache the whole phrase for next time (short phrases repeat a lot: "Next", "Placed").
    const total = new Float32Array(chunks.reduce((n, c) => n + c.length, 0))
    let o = 0
    for (const c of chunks) (total.set(c, o), (o += c.length))
    cache.set(text, total)
    if (cache.size > 60) cache.delete(cache.keys().next().value)
    recordCall({ task: 'tts', provider: TTS.provider, model: TTS.model, ms: Math.round(performance.now() - started), ok: true, ...resolveCost(TTS.provider, TTS.model, usage ?? {}), chars: text.length })
    return true
  } catch (e) {
    clearTimeout(timer)
    if (id !== runId) return true // replaced by a newer reply: not a failure
    recordCall({ task: 'tts', provider: TTS.provider, model: TTS.model, ms: Math.round(performance.now() - started), ok: false, cost: null, costSource: 'unknown', error: e.message })
    logFailure({ task: 'tts', model: TTS.model, kind: e.name === 'AbortError' ? 'timeout' : 'error', inputSummary: `"${text.slice(0, 60)}"`, modelSaid: e.message, uiAction: 'Spoke with the browser voice instead.' })
    return gotAudio
  }
}
