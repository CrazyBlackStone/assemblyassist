// Spoken commands count only when they start with "Parvis" ("Parvis, next", "Hey Parvis,
// where is C8"), like "Hey Siri", whether hands-free or holding the mic. Everything else
// (people talking nearby, the radio, thinking aloud) is ignored. "Parvis" on its own opens a
// short window for the next thing said. Tapped and typed commands need no name.

export const WAKE_WINDOW_MS = 5000

// How speech-to-text spells the name: Parvis, Parvez, Purvis, Pervis, Par vis, Parvus...
const NAME = String.raw`(?:p[aeu]r+[\s-]?v[aeiouy]+[sz]+|parvi)`
// Real words and names it is sometimes heard as (the browser recognizer's favourite is
// "Paris"; speech-to-text models often hear "Harvest"). Someone else saying these is likely,
// so they count only before a known command.
const LOOKALIKE = String.raw`(?:paris|jarvis|harvis|marvis|pavis|par\s?fis|harvest|harv)`
const FILLER = String.raw`(?:(?:hey|hi|ok|okay|oh|yo|um|uh|so)[\s,.!?-]+)*`
const START = new RegExp(String.raw`^\s*${FILLER}${NAME}\b[\s,.!?:;-]*`, 'i')
const START_LIKE = new RegExp(String.raw`^\s*${FILLER}${LOOKALIKE}\b[\s,.!?:;-]*`, 'i')
const ONLY = new RegExp(String.raw`^\s*${FILLER}${NAME}[\s.!?]*$`, 'i')

/**
 * Is this addressed to Parvis? Returns { addressed, rest, sure } where rest is the command
 * without the name ("" when only the name was said) and `sure` is false when the name was
 * heard as a look-alike word ("Paris, next").
 */
export function addressed(text) {
  const t = String(text ?? '').trim()
  if (!t) return { addressed: false, rest: '', sure: false }
  if (ONLY.test(t)) return { addressed: true, rest: '', sure: true }
  if (START.test(t)) return { addressed: true, rest: tidy(t.replace(START, '')), sure: true }
  if (START_LIKE.test(t)) {
    const rest = tidy(t.replace(START_LIKE, ''))
    if (rest) return { addressed: true, rest, sure: false }
  }
  return { addressed: false, rest: t, sure: false }
}

// Where a new sentence starts, after someone else's words ("…lunch soon. Parvis, next.").
const SENTENCE = /[.!?]+\s+(?=\S)/g

/**
 * Like addressed(), but the name may also start a later sentence: speech-to-text writes down
 * the neighbour's chatter too, so "I think we should order lunch. Parvis, next." is still
 * "next". The name must still come first in its sentence ("order more Parvis" doesn't count).
 */
export function addressedIn(text) {
  const t = String(text ?? '').trim()
  const whole = addressed(t)
  if (whole.addressed) return whole
  for (const m of t.matchAll(SENTENCE)) {
    const a = addressed(t.slice(m.index + m[0].length))
    if (a.addressed) return a
  }
  return whole
}

/** The first sentence of `text` when it is a command on its own ("Next. What do you want?" → "Next."). */
function firstCommand(text, known) {
  const m = /^(.+?[.!?]+)\s+\S/.exec(text)
  return m && known(m[1]) ? m[1] : text
}

const tidy = (s) =>
  s
    .trim()
    .replace(/^[,.!?:;-]+\s*/, '')
    .replace(/^\w/, (c) => c.toUpperCase())

/**
 * The gate for anything spoken. `awakeUntil` is when the window opened by a bare "Parvis"
 * closes; `known(text)` says whether the text is one of the app's own commands (a look-alike
 * name counts only before one of those, not before a question for the AI).
 * Returns { act: 'command', text } | { act: 'wake' } | { act: 'ignore' }.
 */
export function gate(text, { now = Date.now(), awakeUntil = 0, known = () => false } = {}) {
  const a = addressedIn(text)
  if (a.addressed && a.sure) return a.rest ? { act: 'command', text: firstCommand(a.rest, known) } : { act: 'wake' }
  if (a.addressed && known(firstCommand(a.rest, known))) return { act: 'command', text: firstCommand(a.rest, known) }
  if (now < awakeUntil && !a.addressed && a.rest) return { act: 'command', text: a.rest }
  return { act: 'ignore' }
}

// The browser recognizer's confidence for far-away or overlapping voices is low; a command
// spoken near the microphone is usually above 0.6. 0 means "not reported".
const MIN_CONFIDENCE = 0.4

/** From a browser recognizer result: the alternative that names Parvis, or null for a low-confidence (distant) voice. */
export function pickHeard({ transcript, alternatives = [], confidence }) {
  if (typeof confidence === 'number' && confidence > 0 && confidence < MIN_CONFIDENCE) return null
  const all = [transcript, ...alternatives].filter(Boolean)
  const heard = all.map((t) => [t, addressed(t)])
  return (heard.find(([, a]) => a.addressed && a.sure) ?? heard.find(([, a]) => a.addressed))?.[0] ?? transcript ?? null
}
