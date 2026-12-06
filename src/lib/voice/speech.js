import { speakAI, canSpeakAI, isSpeakingAI, stopAI, unlockAI } from './tts.js'
// Thin wrappers over the browser Web Speech API (speech in) and speechSynthesis (speech out).
// These run in the browser and are free; they are not routed through the model provider.

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null

export const canRecognize = () => Boolean(Recognition)
export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window

/**
 * Start listening. continuous=true for hands-free mode (restarts itself until stopped).
 * onResult({ transcript, alternatives, isFinal, confidence })
 * Returns { stop() }.
 */
const REPEAT_MS = 3000

export function listen({ continuous = false, onResult, onState, onError }) {
  if (!Recognition) {
    onError?.('Speech recognition is not supported in this browser. Use Chrome or Edge, or the buttons.')
    return { stop() {} }
  }
  let stopped = false
  let rec = null
  let last = { text: '', at: 0 } // the last final result passed on

  const start = () => {
    const done = new Set() // final results of this session already passed on
    rec = new Recognition()
    rec.lang = 'en-US'
    rec.interimResults = true
    rec.maxAlternatives = 3
    rec.continuous = continuous
    rec.onstart = () => onState?.('listening')
    // Chrome (on Android especially) can report the same final result more than once, in
    // later events or again after restarting: each is passed on once, and the same words again
    // within a few seconds are dropped, so one "Parvis, next" can't become two.
    rec.onresult = (e) => {
      for (let i = e.resultIndex ?? 0; i < e.results.length; i++) {
        const r = e.results[i]
        const alternatives = Array.from(r).map((a) => a.transcript.trim())
        if (!r.isFinal) {
          if (i === e.results.length - 1) onResult({ transcript: alternatives[0], alternatives, isFinal: false, confidence: r[0].confidence })
          continue
        }
        if (done.has(i)) continue
        done.add(i)
        const text = alternatives[0].toLowerCase()
        if (text && text === last.text && Date.now() - last.at < REPEAT_MS) continue
        last = { text, at: Date.now() }
        onResult({ transcript: alternatives[0], alternatives, isFinal: true, confidence: r[0].confidence })
      }
    }
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return
      onError?.(e.error === 'not-allowed' ? 'Microphone permission was denied.' : `Speech recognition error: ${e.error}`)
      if (e.error === 'not-allowed') stopped = true
    }
    rec.onend = () => {
      if (continuous && !stopped) {
        setTimeout(() => !stopped && start(), 250)
      } else {
        onState?.('idle')
      }
    }
    try {
      rec.start()
    } catch (err) {
      onError?.(err.message)
    }
  }
  start()
  return {
    stop() {
      stopped = true
      try {
        rec?.stop()
      } catch {
        /* already stopped */
      }
      onState?.('idle')
    },
  }
}

let lastSpoken = ''
let speaking = false

// Replies can be heard on the paired phone instead of here: { say(text, rate) -> true if the phone
// took it, speaking() -> true while the phone is talking }. Set by the app from the settings.
let remote = null
export function setRemoteVoice(r) {
  remote = r
}

/** True while the app is talking (here or on the phone), so hands-free capture can ignore its own voice. */
export const isSpeaking = () => speaking || chiming() || isSpeakingAI() || (canSpeak() && window.speechSynthesis.speaking) || Boolean(remote?.speaking())

let chimeCtx = null
let chimeUntil = 0
/** True while the wake chime plays (hands-free capture ignores it like the app's voice). */
const chiming = () => Date.now() < chimeUntil

/**
 * The short rising two-note chime after "Parvis": I'm listening. Plays where the replies are
 * heard (the phone, when it talks for the laptop).
 */
export function chime() {
  if (remote?.chime?.()) return
  try {
    chimeCtx ??= new (window.AudioContext || window.webkitAudioContext)()
    const ctx = chimeCtx
    if (ctx.state === 'suspended') ctx.resume()
    const t = ctx.currentTime + 0.02
    ;[
      [880, 0],
      [1318.5, 0.11],
    ].forEach(([f, at]) => {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = 'sine'
      o.frequency.value = f
      g.gain.setValueAtTime(0, t + at)
      g.gain.linearRampToValueAtTime(0.12, t + at + 0.015)
      g.gain.exponentialRampToValueAtTime(0.0005, t + at + 0.16)
      o.connect(g).connect(ctx.destination)
      o.start(t + at)
      o.stop(t + at + 0.18)
    })
    chimeUntil = Date.now() + 400
  } catch {
    /* no audio here */
  }
}

/** Inside a tap: let this page speak later (phones block sound a page starts on its own). */
export function unlockSpeech() {
  unlockAI()
  try {
    chimeCtx ??= new (window.AudioContext || window.webkitAudioContext)()
    chimeCtx.resume?.()
  } catch {
    /* no audio here */
  }
  if (!canSpeak()) return
  try {
    const u = new SpeechSynthesisUtterance(' ')
    u.volume = 0
    window.speechSynthesis.speak(u)
  } catch {
    /* no voice here */
  }
}

/**
 * Say something. The AI voice (OpenRouter's audio model) is used when configured; if it can't
 * speak (no provider, network error, no audio in time) the browser's voice says it instead.
 */
export function speak(text, { rate = 1, enabled = true } = {}) {
  lastSpoken = text
  if (!enabled || !text) return
  if (canSpeak()) window.speechSynthesis.cancel()
  if (remote?.say(text, rate)) {
    stopAI()
    return
  }
  if (canSpeakAI()) {
    speakAI(text).then((ok) => {
      if (!ok && lastSpoken === text) browserSpeak(text, rate)
    })
    return
  }
  browserSpeak(text, rate)
}

function browserSpeak(text, rate) {
  if (!canSpeak()) return
  stopAI()
  window.speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(text)
  u.rate = rate
  u.lang = 'en-US'
  speaking = true
  u.onend = u.onerror = () => {
    speaking = false
  }
  window.speechSynthesis.speak(u)
}
export const getLastSpoken = () => lastSpoken

/** Spell a reference so synthesis reads "C 8" rather than "see-eight" as a word. */
export const sayRef = (ref) => ref.replace(/^([A-Z]+)(\d+)$/, '$1 $2')
