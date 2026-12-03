// Hands-free listens for its name, like "Hey Siri": speech counts only when it starts with
// "Parvis" ("Parvis, next", "Hey Parvis, where is C8") or ends with it ("next, Parvis").
// "Parvis" on its own opens a short window for one command. Everything else (people talking
// nearby, the radio, thinking aloud) is ignored. Push-to-talk needs no name.

export const WAKE_WINDOW_MS = 8000

// How speech-to-text spells the name: Parvis, Parvez, Purvis, Pervis, Par vis, Parvus,
// Jarvis, Paris (the browser recognizer's favourite)...
const NAME = String.raw`(?:p[aeu]r+[\s-]?v[aeiouy]+[sz]+|parvi|par\s?fis|pavis|jarvis|harvis|marvis|paris)`
const FILLER = String.raw`(?:(?:hey|hi|ok|okay|oh|yo|um|uh|so)[\s,.!?-]+)*`
const START = new RegExp(String.raw`^\s*${FILLER}${NAME}\b[\s,.!?:;-]*`, 'i')
const END = new RegExp(String.raw`[\s,.!?-]+(?:hey\s+)?${NAME}[\s.!?]*$`, 'i')
const ONLY = new RegExp(String.raw`^\s*${FILLER}${NAME}[\s.!?]*$`, 'i')

/**
 * Is this addressed to Parvis? Returns { addressed, rest } where rest is the command without
 * the name ("" when only the name was said).
 */
export function addressed(text) {
  const t = String(text ?? '').trim()
  if (!t) return { addressed: false, rest: '' }
  if (ONLY.test(t)) return { addressed: true, rest: '' }
  if (START.test(t)) return { addressed: true, rest: tidy(t.replace(START, '')) }
  if (END.test(t)) return { addressed: true, rest: tidy(t.replace(END, '')) }
  return { addressed: false, rest: t }
}

const tidy = (s) =>
  s
    .trim()
    .replace(/^[,.!?:;-]+\s*/, '')
    .replace(/^\w/, (c) => c.toUpperCase())

/**
 * The hands-free gate. `awakeUntil` is when the window opened by a bare "Parvis" closes.
 * Returns { act: 'command', text } | { act: 'wake' } | { act: 'ignore' }.
 */
export function gate(text, { now = Date.now(), awakeUntil = 0 } = {}) {
  const a = addressed(text)
  if (a.addressed) return a.rest ? { act: 'command', text: a.rest } : { act: 'wake' }
  if (now < awakeUntil && a.rest) return { act: 'command', text: a.rest }
  return { act: 'ignore' }
}

// The browser recognizer's confidence for far-away or overlapping voices is low; a command
// spoken near the microphone is usually above 0.6. 0 means "not reported".
const MIN_CONFIDENCE = 0.4

/** From a browser recognizer result: the alternative that names Parvis, or null for a low-confidence (distant) voice. */
export function pickHeard({ transcript, alternatives = [], confidence }) {
  if (typeof confidence === 'number' && confidence > 0 && confidence < MIN_CONFIDENCE) return null
  const all = [transcript, ...alternatives].filter(Boolean)
  return all.find((t) => addressed(t).addressed) ?? transcript ?? null
}
