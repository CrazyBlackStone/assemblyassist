import { STT, hasProvider } from '../../config/ai.js'
import { baseUrl, authHeaders, fetchModel, resolveCost } from '../ai/provider.js'
import { modelFor } from '../ai/catalog.js'
import { recordCall, logFailure } from '../../state/logs.js'

// Speech to text through a model (the speech-in modality). The engines in config/ai.js are
// tried in order: a dedicated speech-to-text model first, then a chat model that takes audio
// if that fails. The browser recognizer is only the fallback when no engine has a key.

// A server that doesn't pass dedicated speech-to-text requests through answers 404: then use
// the next engine for a while instead of asking it again for every clip.
const ROUTE_RETRY_MS = 10 * 60 * 1000
let routeMissingUntil = 0
const routeMissing = () => Date.now() < routeMissingUntil

/** The engines that can be used now, in the order to try them. */
export function sttEngines() {
  return STT.engines
    .filter((x) => hasProvider(x.provider) && !(x.kind === 'openrouter-stt' && routeMissing()))
    .map((e) => ({ ...e, model: e.provider === 'openrouter' && e.kind === 'chat-audio' ? modelFor('stt', e.model) : e.model }))
}

export const sttEngine = () => sttEngines()[0] ?? null

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

// What the chat model is asked to reply for a clip with no clear speech. The hint names no
// command phrases: a model unsure of a noisy clip (a tool clinking, a cough) tends to reply
// with words from its instructions, and an example like "Parvis, next" came back as a phantom
// command.
const NONE = '[none]'

/** The model's reply, or '' when it heard nothing clear or just repeated its instructions. */
export function cleanTranscript(text) {
  const t = String(text ?? '')
    .trim()
    .replace(/^["“]|["”]$/g, '')
    .trim()
  if (!t) return ''
  if (/^[[(]?\s*(none|no speech|silence|inaudible|blank|nothing|no clear speech|unclear)\s*[\])]?\.?$/i.test(t)) return ''
  if (/\[none\]|spelled parvis|hand-soldering|part names you may hear|transcribe/i.test(t)) return ''
  return t
}

/**
 * Words to listen out for (a dedicated model's "keyterms"): the name, then the board's part
 * references and group names. Providers cap the list, so it is kept short.
 */
export const keyterms = (vocab = [], max = 100) => [...new Set(['Parvis', ...vocab.map((v) => String(v).trim()).filter((v) => v && v.length <= 50)])].slice(0, max)

const audioSeconds = (s) => Math.round(s * 10) / 10

/** A dedicated speech-to-text model through OpenRouter (JSON, base64 audio, keyterms). */
async function openrouterStt(e, blob, seconds, vocab) {
  const json = await fetchModel(
    `${baseUrl(e.provider)}/audio/transcriptions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(e.provider) },
      body: JSON.stringify({ model: e.model, input_audio: { data: await blobToBase64(blob), format: 'wav' }, language: 'en', temperature: 0, keyterms: keyterms(vocab) }),
    },
    { timeoutMs: e.timeoutMs ?? STT.timeoutMs },
  )
  const usage = json?.usage ?? {}
  return { text: String(json?.text ?? ''), meta: { ...resolveCost(e.provider, e.model, usage), audioSeconds: audioSeconds(seconds) } }
}

/** OpenAI-compatible /audio/transcriptions with a key of its own (OpenAI, Groq, ...). */
async function formStt(e, blob, seconds, hint) {
  const form = new FormData()
  form.append('file', blob, 'clip.wav')
  form.append('model', e.model)
  form.append('language', 'en')
  form.append('prompt', hint.slice(0, 800))
  const json = await fetchModel(`${baseUrl(e.provider)}/audio/transcriptions`, { method: 'POST', headers: authHeaders(e.provider), body: form }, { timeoutMs: e.timeoutMs ?? STT.timeoutMs })
  const cost = e.pricePerMinute != null ? (seconds / 60) * e.pricePerMinute : null
  return { text: String(json?.text ?? ''), meta: { cost, costSource: cost == null ? 'unknown' : 'price table', audioSeconds: audioSeconds(seconds) } }
}

/** A chat model that accepts audio, told to transcribe. */
async function chatStt(e, blob, seconds, hint, handsFree) {
  // Other people may be talking in the room: only the person at the microphone matters.
  const mainOnly = handsFree
    ? ` Transcribe only the main speaker, who is close to the microphone. Leave out quieter voices in the background and other conversations; if there is only background talk, reply with exactly ${NONE}.`
    : ''
  const json = await fetchModel(
    `${baseUrl(e.provider)}/chat/completions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(e.provider) },
      body: JSON.stringify({
        model: e.model,
        temperature: 0,
        max_tokens: 120,
        usage: { include: true },
        messages: [
          { role: 'system', content: `Transcribe the speech in the audio exactly as it was said. Reply with the words only, no quotes or commentary. If there is no clear speech (silence, tool or desk noise, a cough, mumbling), reply with exactly ${NONE}. Never guess, and never add words that were not clearly spoken.${mainOnly} ${hint}` },
          { role: 'user', content: [{ type: 'input_audio', input_audio: { data: await blobToBase64(blob), format: 'wav' } }] },
        ],
      }),
    },
    { timeoutMs: e.timeoutMs ?? STT.timeoutMs },
  )
  const c = json?.choices?.[0]?.message?.content
  const usage = json?.usage ?? {}
  return {
    text: String(Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : (c ?? '')),
    meta: { promptTokens: usage.prompt_tokens ?? null, completionTokens: usage.completion_tokens ?? null, ...resolveCost(e.provider, e.model, usage), audioSeconds: audioSeconds(seconds) },
  }
}

/**
 * Transcribe one WAV clip. `vocab` (reference designators, group names) helps a lot with "C8"
 * vs "see eight". Tries each engine in turn; returns { text, meta } or throws the last
 * engine's ModelError.
 */
export async function transcribe(blob, seconds, vocab = [], { handsFree = false } = {}) {
  let engines = sttEngines()
  if (!engines.length) throw new Error('No speech-to-text engine configured')
  const hint = `Context: hand-soldering a circuit board; the assistant's name is spelled Parvis.${vocab.length ? ` Part names you may hear: ${vocab.join(', ')}.` : ''}`
  let lastErr = null
  for (let i = 0; i < engines.length; i++) {
    const e = engines[i]
    const started = performance.now()
    const base = { task: 'stt', provider: e.provider, model: e.model }
    try {
      const r = e.kind === 'openrouter-stt' ? await openrouterStt(e, blob, seconds, vocab) : e.kind === 'transcriptions' ? await formStt(e, blob, seconds, hint) : await chatStt(e, blob, seconds, hint, handsFree)
      const meta = { ...base, ...r.meta, ms: Math.round(performance.now() - started), ok: true }
      recordCall(meta)
      return { text: cleanTranscript(r.text), meta }
    } catch (err) {
      lastErr = err
      if (err.kind === 'cancelled') throw err
      recordCall({ ...base, ms: Math.round(performance.now() - started), ok: false, cost: null, costSource: 'unknown', error: err.message })
      // Not passed through by the server (yet): every dedicated engine goes the same way, so
      // skip them all for a while and go straight to the chat model.
      if (e.kind === 'openrouter-stt' && err.kind === 'http' && /^(404|405)\b/.test(err.message)) {
        routeMissingUntil = Date.now() + ROUTE_RETRY_MS
        engines = [...engines.slice(0, i + 1), ...engines.slice(i + 1).filter((x) => x.kind !== 'openrouter-stt')]
        continue
      }
      const more = i < engines.length - 1
      logFailure({ task: 'stt', model: e.model, kind: err.kind === 'timeout' ? 'timeout' : 'error', inputSummary: `${seconds.toFixed(1)} s of audio`, modelSaid: err.message, uiAction: more ? 'Tried the next speech-to-text model.' : 'Showed "not heard"; buttons still work.' })
    }
  }
  throw lastErr
}

/** For tests: forget that the server lacked the route. */
export const resetSttRoute = () => {
  routeMissingUntil = 0
}
