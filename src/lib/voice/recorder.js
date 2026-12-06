// Microphone capture for speech-to-text. Raw PCM (not MediaRecorder) so every clip is a
// clean 16 kHz mono WAV that any transcription API accepts, on Chrome and Safari alike.
//
// Push-to-talk: begin() / end() mark a clip.
// Hands-free: an energy detector with an adaptive noise floor (the room is loud) starts a
// clip when sound stays well above the floor for a quarter of a second and ends it after a
// short silence. 0.4 s of audio before the trigger is kept so first syllables are not cut off.
// A clip goes on to speech-to-text only if it has at least half a second of sound in it:
// tool clinks, a tap on the desk or a cough are shorter, and sent anyway they could come back
// from the model as words.
//
// Background voices: the microphone runs without automatic gain, so a voice across the room
// stays much quieter than the user's (and voice isolation is asked for where the browser has
// it). Each clip's loudness is measured; once a few commands addressed to Parvis have taught
// it how loud its user is (calibrate), hands-free clips more than NEAR_DB quieter are dropped
// before they are sent anywhere. Every third clip in a row that would be dropped goes through
// anyway, so a user who moved away from the microphone is learned again.

import { isSpeaking } from './speech.js'

const TARGET_RATE = 16000
const PREROLL_S = 0.4
const HANG_S = 0.7
const MAX_S = 10
const MIN_S = 0.35
const START_S = 0.25 // sound for this long starts a hands-free clip
const VOICED_S = 0.5 // a hands-free clip needs this much sound in it ("Parvis, next" has ~0.7 s)
const RISE = 3.2 // sound is this many times louder than the room's noise floor
const MIN_RMS = 0.01
const NEAR_DB = 10
const PROBE_EVERY = 3

const db = (rms) => 20 * Math.log10(Math.max(rms, 1e-6))
const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y)
  return a.length ? a[Math.floor(a.length / 2)] : null
}

/** Is a hands-free clip long enough, with enough sound in it, to be speech? */
export const speechLike = (seconds, voiced) => seconds >= MIN_S && voiced >= VOICED_S

/**
 * Should a hands-free clip at `level` dB go on to transcription? `heard` is the loudness of
 * recent commands from the user; `dropped` how many clips in a row were held back.
 */
export function nearEnough(level, heard, dropped = 0) {
  if (heard.length < 2 || level == null) return true
  if (level >= median(heard) - NEAR_DB) return true
  return (dropped + 1) % PROBE_EVERY === 0
}

/** Raise a quiet clip (no automatic gain) so speech-to-text hears it well; at most 8×. */
export function normalise(samples, target = 0.9, maxGain = 8) {
  let peak = 0
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]))
  const g = peak > 0 ? Math.min(maxGain, target / peak) : 1
  if (g <= 1) return samples
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * g
  return out
}

export function encodeWav(samples, rate = TARGET_RATE) {
  const buf = new ArrayBuffer(44 + samples.length * 2)
  const v = new DataView(buf)
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Blob([buf], { type: 'audio/wav' })
}

export function downsample(input, fromRate, toRate = TARGET_RATE) {
  if (fromRate === toRate) return input
  const ratio = fromRate / toRate
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j]
    out[i] = sum / Math.max(1, end - start)
  }
  return out
}

/**
 * @param {{ onClip(blob, seconds, { mode, level }), onLevel?(level 0..1, speaking), onError?(msg), onDrop?(level) }} handlers
 */
export function createRecorder({ onClip, onLevel, onError, onDrop }) {
  let ctx = null
  let stream = null
  let node = null
  let mode = 'ptt'
  let recording = false
  let chunks = []
  let preroll = []
  let prerollLen = 0
  let floor = 0.01
  let loudFor = 0
  let quietFor = 0
  let clipLen = 0
  let frames = [] // loudness of each block in the clip
  let voiced = 0 // seconds of sound in the clip
  const heard = [] // loudness (dB) of the user's recent commands
  let dropped = 0

  const flush = () => {
    recording = false
    const len = chunks.reduce((n, c) => n + c.length, 0)
    const seconds = len / ctx.sampleRate
    const all = new Float32Array(len)
    let o = 0
    for (const c of chunks) {
      all.set(c, o)
      o += c.length
    }
    chunks = []
    clipLen = 0
    // The clip's loudness: its loud part (80th percentile of blocks), so pauses don't count.
    const sorted = frames.sort((a, b) => a - b)
    const level = sorted.length ? Math.round(db(sorted[Math.floor(sorted.length * 0.8)]) * 10) / 10 : null
    frames = []
    const sound = voiced
    voiced = 0
    if (seconds < MIN_S) return
    if (mode === 'handsfree' && !speechLike(seconds, sound)) return
    if (mode === 'handsfree' && !nearEnough(level, heard, dropped)) {
      dropped++
      onDrop?.(level)
      return
    }
    dropped = 0
    onClip(encodeWav(normalise(downsample(all, ctx.sampleRate))), seconds, { mode, level })
  }

  const onAudio = (e) => {
    const data = new Float32Array(e.inputBuffer.getChannelData(0))
    const dt = data.length / ctx.sampleRate
    let sum = 0
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
    const rms = Math.sqrt(sum / data.length)
    const muted = isSpeaking() // don't transcribe the app's own voice
    if (!recording) floor = floor * 0.97 + Math.min(rms, floor * 3) * 0.03
    const speech = !muted && rms > Math.max(MIN_RMS, floor * RISE)
    onLevel?.(Math.min(1, rms * 8), recording)

    if (recording) {
      chunks.push(data)
      frames.push(rms)
      clipLen += dt
      if (speech) voiced += dt
    } else {
      preroll.push(data)
      prerollLen += dt
      while (prerollLen > PREROLL_S && preroll.length > 1) prerollLen -= preroll.shift().length / ctx.sampleRate
    }

    if (mode !== 'handsfree') {
      if (recording && clipLen > MAX_S * 2) flush()
      return
    }
    if (!recording) {
      loudFor = speech ? loudFor + dt : 0
      if (loudFor >= START_S) {
        recording = true
        chunks = [...preroll]
        frames = []
        clipLen = prerollLen
        voiced = loudFor
        quietFor = 0
      }
    } else {
      quietFor = speech ? 0 : quietFor + dt
      if (quietFor > HANG_S || clipLen > MAX_S || muted) flush()
    }
  }

  return {
    async start(nextMode = 'ptt') {
      mode = nextMode
      if (ctx) return
      try {
        // No automatic gain: it would lift a distant voice to the user's level. Voice isolation
        // (where offered) and noise suppression keep the user's voice and drop the rest.
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, voiceIsolation: true, channelCount: 1 } })
      } catch (e) {
        onError?.(e.name === 'NotAllowedError' ? 'Microphone permission was denied.' : `Microphone: ${e.message}`)
        throw e
      }
      ctx = new (window.AudioContext || window.webkitAudioContext)()
      const src = ctx.createMediaStreamSource(stream)
      node = ctx.createScriptProcessor(4096, 1, 1)
      node.onaudioprocess = onAudio
      src.connect(node)
      node.connect(ctx.destination)
    },
    setMode(m) {
      mode = m
      if (m !== 'handsfree' && recording) flush()
    },
    begin() {
      if (!ctx) return
      recording = true
      chunks = [...preroll]
      frames = []
      voiced = 0
      clipLen = prerollLen
    },
    /** A clip at this loudness was a command for Parvis: that's how loud the user is. */
    calibrate(level) {
      if (typeof level !== 'number' || !Number.isFinite(level)) return
      heard.push(level)
      if (heard.length > 6) heard.shift()
    },
    end() {
      if (ctx && recording) flush()
    },
    get active() {
      return Boolean(ctx)
    },
    stop() {
      node?.disconnect()
      stream?.getTracks().forEach((t) => t.stop())
      ctx?.close()
      ctx = null
      recording = false
    },
  }
}
