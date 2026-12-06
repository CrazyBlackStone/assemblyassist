import { refPrefix } from '../bom/refs.js'
// Turn a transcript into a command. Deterministic (no model): fast, free, and
// every answer it triggers comes from the user's board data.

const NUMBER_WORDS = {
  zero: 0, oh: 0, one: 1, won: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5, six: 6,
  seven: 7, eight: 8, ate: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
}

// How recognizers commonly spell single letters.
const LETTER_WORDS = {
  see: 'C', sea: 'C', si: 'C', cee: 'C', c: 'C',
  are: 'R', our: 'R', ar: 'R', r: 'R',
  you: 'U', u: 'U',
  dee: 'D', d: 'D',
  jay: 'J', j: 'J',
  queue: 'Q', cue: 'Q', q: 'Q',
  el: 'L', l: 'L',
  why: 'Y', y: 'Y',
  ex: 'X', x: 'X',
  pee: 'P', p: 'P',
  ess: 'S', s: 'S',
  led: 'LED', sw: 'SW', switch: 'SW', ic: 'IC', fb: 'FB', tp: 'TP',
}

function wordsToNumber(tokens, i) {
  // Reads "12", "twelve", "twenty three", "one two" (digit by digit). Returns { value, used }.
  if (/^\d+$/.test(tokens[i] ?? '')) return { value: Number(tokens[i]), used: 1 }
  let total = null
  let used = 0
  while (i + used < tokens.length) {
    const n = NUMBER_WORDS[tokens[i + used]]
    if (n == null) break
    if (total == null) total = n
    else if (total >= 20 && total % 10 === 0 && n < 10) total += n
    else if (n === 100) total *= 100
    else total = Number(`${total}${n}`)
    used++
  }
  return total == null ? null : { value: total, used }
}

/** Find a known reference in the transcript ("c 8", "see eight", "C8", "c-8"). */
export function findRef(text, knownRefs) {
  const known = new Set(knownRefs.map((r) => r.toUpperCase()))
  const compact = text.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ')
  for (const m of compact.matchAll(/\b([A-Z]{1,3})\s?(\d{1,4})\b/g)) {
    const ref = `${m[1]}${m[2]}`
    if (known.has(ref)) return ref
  }
  const tokens = text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
  for (let i = 0; i < tokens.length - 1; i++) {
    const letter = LETTER_WORDS[tokens[i]]
    if (!letter) continue
    const num = wordsToNumber(tokens, i + 1)
    if (num && known.has(`${letter}${num.value}`)) return `${letter}${num.value}`
  }
  return null
}

// ---------- values: "100nF" vs "100 nano farad" vs "0.1 microfarad" ----------

const PREFIX = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, R: 1, r: 1 }

/** Parse "100nF", "4k7", "0.1uF", "330", "10k" -> { num, unit } or null. */
export function parseValue(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, '').replace(/Ω|ohms?/gi, '')
  let m = /^(\d+)([pnuµmkKMRr])(\d+)([a-zA-Z]*)$/.exec(s) // 4k7, 2R2
  if (m) return { num: Number(`${m[1]}.${m[3]}`) * PREFIX[m[2]], unit: unitOf(m[4], m[2]) }
  m = /^(\d*\.?\d+)([pnuµmkKMRr]?)([a-zA-Z]*)$/.exec(s)
  if (!m) return null
  const mult = m[2] ? PREFIX[m[2]] : 1
  return { num: Number(m[1]) * mult, unit: unitOf(m[3], m[2]) }
}

function unitOf(suffix, prefix) {
  const u = suffix.toLowerCase()
  if (u.startsWith('f')) return 'F'
  if (u.startsWith('h')) return 'H'
  if (prefix === 'R' || prefix === 'r') return 'ohm'
  return u ? u : 'ohm?'
}

// Order matters: unit words first ("nanofarad" -> "nanoF"), then prefixes ("nanoF" -> "nF").
const SPOKEN_PREFIX = [
  [/farads?\b/g, 'F'], [/henr(y|ies)\b/g, 'H'], [/\s?k\s?ohms?\b/g, 'k'], [/\s?kilo\s?ohms?\b/g, 'k'],
  [/\bohms?\b/g, ''], [/\bpico\s?/g, 'p'], [/\bnano\s?/g, 'n'], [/\bmicro\s?/g, 'u'], [/\bmilli\s?/g, 'm'],
  [/\bkilo\s?/g, 'k'], [/\bmega\s?/g, 'M'], [/\bthousand\b/g, 'k'],
]

/** Board groups whose value matches a spoken value in the transcript. */
export function findValueGroups(text, groups) {
  let t = ` ${text.toLowerCase()} `
  for (const [re, rep] of SPOKEN_PREFIX) t = t.replace(re, rep)
  t = t.replace(/(\d)\s+(?=[pnumkMFH]\b|[pnumkM]F)/g, '$1')
  const spoken = (t.match(/\d*\.?\d+[pnumkMRr]?\d*[FHfh]?/g) ?? []).map(parseValue).filter(Boolean)
  const hits = []
  for (const g of groups) {
    const v = parseValue(g.value)
    if (!v) {
      if (g.value && t.includes(g.value.toLowerCase())) hits.push(g)
      continue
    }
    const match = spoken.some((sv) => Math.abs(sv.num - v.num) <= v.num * 0.01 && (sv.unit === v.unit || sv.unit.startsWith('ohm') || v.unit.startsWith('ohm')))
    if (match) hits.push(g)
  }
  return hits
}

// ---------- commands ----------

// "next" only means "this part is placed" when nothing else of substance was said.
const FILLER = new Set(['next', 'done', 'placed', 'finished', 'ok', 'okay', 'got', 'it', 'im', "i'm", 'that', 'thats', "that's", 'this', 'one', 'part', 'go', 'please', 'and', 'the', 'is', 'in', 'on'])

const has = (t, ...words) => words.some((w) => new RegExp(`\\b${w}\\b`).test(t))

// Part types people name out loud ("do the LEDs next"), matched by reference prefix.
const PART_TYPES = [
  ['Capacitors', /\b(caps?|capacitors?)\b/, (p, pre) => ['C', 'CP'].includes(pre)],
  ['Resistors', /\bresistors?\b/, (p, pre) => ['R', 'RN'].includes(pre)],
  ['LEDs', /\bl ?e ?ds?\b|\bleds?\b/, (p, pre) => pre === 'LED' || (pre === 'D' && /LED/i.test(p.footprint))],
  ['Diodes', /\bdiodes?\b/, (p, pre) => pre === 'D' && !/LED/i.test(p.footprint)],
  ['Inductors', /\binductors?\b/, (p, pre) => ['L', 'FB'].includes(pre)],
  ['Chips', /\b(chips?|ics?)\b/, (p, pre) => ['U', 'IC'].includes(pre)],
  ['Transistors', /\btransistors?\b/, (p, pre) => pre === 'Q'],
  ['Connectors', /\b(connectors?|headers?)\b/, (p, pre) => ['J', 'P', 'CN', 'CON'].includes(pre)],
  ['Switches', /\bswitch(es)?\b/, (p, pre) => pre === 'SW'],
]

/**
 * Simple, fast commands. Anything this does not recognise goes to the language model.
 * @returns {{type: string, ref?: string, refs?: string[], groups?: object[], categoryId?: string}}
 *  types: placed, skip, back, jump, move-next, category-next, where, where-value, value,
 *         check, confirm, problem, review, repeat, help, unknown
 */
// How speech-to-text sometimes writes the one-word commands ("Parvis, Nest"). Only for a
// command said on its own, after the name.
const SOUNDALIKE = { nest: 'next', necks: 'next', nex: 'next', dunn: 'done', dun: 'done', dunne: 'done', skips: 'skip', skit: 'skip', sketch: 'skip', bask: 'back', bak: 'back', bath: 'back', bass: 'back' }

export function parseCommand(transcript, board, plan = null, current = null) {
  let t = String(transcript ?? '').toLowerCase().replace(/[.!?,]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!t) return { type: 'unknown' }
  if (SOUNDALIKE[t]) t = SOUNDALIKE[t]
  const refs = board ? Object.keys(board.parts) : []
  const ref = board ? findRef(t, refs) : null
  const words = t.split(' ')

  // Small talk and help (whole-utterance greetings only, so "hey next" still means next).
  if (/^(hi|hello|hey|hiya|morning|good morning)( (parvis|there|again))?$/.test(t)) return { type: 'greet' }
  if (/^(thanks|thank you|thank you parvis|thanks parvis|cheers|nice|awesome|great)$/.test(t)) return { type: 'thanks' }
  if (/\bwhat can i (say|do)\b|\bwhat do i say\b|\bshow (me )?(the )?commands\b/.test(t)) return { type: 'help' }

  // The companion's personality.
  if (/^(be )?quiet( please)?$|\b(shush|hush|less chatty|stop chatting|stop talking so much|keep it short|personality off)\b/.test(t)) return { type: 'personality', on: false }
  if (/\b(talk to me|be chatty|cheer me on|personality on|keep me company)\b/.test(t)) return { type: 'personality', on: true }

  // The camera's flashlight ("flashlight on", "turn the light off", "it's too dark").
  const LIGHT = '(?:flash ?light|torch|flash|lights?|lamp)'
  const sw = new RegExp(`\\b(?:turn|switch|put)(?: the)? ${LIGHT} (on|off)\\b|\\b(?:turn|switch|put) (on|off)(?: the)?(?: phone'?s?)? ${LIGHT}\\b|^(?:the )?${LIGHT} (on|off)(?: please)?$`).exec(t)
  if (sw) return { type: 'torch', on: (sw[1] ?? sw[2] ?? sw[3]) === 'on' }
  if (/\b(too dark|can'?t see (it|anything)|more light)\b/.test(t)) return { type: 'torch', on: true }

  // The camera's focus ("focus", "it's blurry", "auto focus"). Not "focus on C8": the 3D view.
  if (/^(auto ?focus|(turn |switch )?auto ?focus on|focus by itself)( please)?$/.test(t)) return { type: 'focus', auto: true }
  if (/^(re ?focus|focus|focus (the )?(camera|picture|phone|board)|focus it)( again)?( please)?$/.test(t) || /\b(blurry|out of focus|not in focus|can'?t focus|won'?t focus)\b/.test(t)) return { type: 'focus' }

  // Lining the camera up with the board.
  if (/\b(line up|re-?align|align|calibrate)\b/.test(t)) return { type: 'align' }
  if (/\bfind (the )?board\b/.test(t)) return { type: 'find-board' }
  if (/^(turn it|turn the outline|rotate( it)?)$/.test(t)) return { type: 'turn-outline' }
  if (/^(save|save it|keep it|that'?s it|that'?s good)$/.test(t)) return { type: 'save-align' }
  if (/\bclose( the)? review\b/.test(t)) return { type: 'close-review' }

  // Board view (before "back", which alone means undo).
  if (has(t, 'zoom', 'magnify', 'closer')) {
    if (ref) return { type: 'view', view: 'focus', ref }
    return { type: 'view', view: has(t, 'out', 'away') ? 'zoom-out' : 'zoom-in' }
  }
  if (/\b(whole|entire|full) board\b|\bfit\b|\bzoom out all\b/.test(t)) return { type: 'view', view: 'fit' }
  if (/\bflip (the )?(view|board view)\b|\bturn (it )?over\b/.test(t)) return { type: 'view-side', side: 'toggle' }
  if (/\b(show|view|see) (the )?(back|bottom)\b/.test(t)) return { type: 'view-side', side: 'bottom' }
  if (/\b(show|view|see) (the )?(front|top)\b/.test(t)) return { type: 'view-side', side: 'top' }
  if (/\b(back|bottom) (side )?(first|next)\b|\bdo the (back|bottom)\b/.test(t)) return { type: 'side-first', side: 'bottom' }
  if (/\b(front|top) (side )?(first|next)\b|\bdo the (front|top)\b/.test(t)) return { type: 'side-first', side: 'top' }
  if (has(t, 'where')) {
    if (ref) return { type: 'where', ref }
    const groups = board ? findValueGroups(t, board.groups) : []
    return groups.length ? { type: 'where-value', groups } : { type: 'unknown' }
  }
  if (has(t, 'what') && has(t, 'value', 'this', 'part')) return { type: 'value', ref }
  if (has(t, 'review', 'verify all', 'check all', 'check everything', 'all done', 'finish', 'finished')) return { type: 'review' }
  if (has(t, 'check', 'verify', 'inspect')) return { type: 'check', ref }
  if (has(t, 'looks good', 'confirm', 'confirmed', 'correct', 'yes', 'good')) return { type: 'confirm' }
  if (has(t, 'problem', 'bad', 'wrong')) return { type: 'problem' }
  if (has(t, 'skip', 'later')) return { type: 'skip', ref }
  if (has(t, 'back', 'undo', 'oops')) return { type: 'back' }
  if (has(t, 'repeat', 'again', 'say that')) return { type: 'repeat' }
  if (has(t, 'help', 'commands')) return { type: 'help' }
  if (has(t, 'next') && plan && !ref && words.length <= 5) {
    const cats = plan.categories.filter((c) =>
      c.name
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter((w) => w.length >= 3 && !['and', 'the', 'part', 'parts'].includes(w))
        .some((w) => new RegExp(`\\b${w.replace(/s$/, '')}s?\\b`).test(t)),
    )
    if (cats.length === 1) return { type: 'category-next', categoryId: cats[0].id }
    // The same category on both sides ("Small parts" front and back): the current part's side.
    const side = current && board?.parts[current]?.loc?.side === 'bottom' ? 'bottom' : 'top'
    if (cats.length > 1 && new Set(cats.map((c) => c.name)).size === 1) {
      const pick = cats.find((c) => (c.side ?? 'top') === side) ?? cats[0]
      return { type: 'category-next', categoryId: pick.id }
    }
    // A part type ("capacitors next"): those parts on this side, in their current order.
    const type = PART_TYPES.find(([, re]) => re.test(t))
    if (type) {
      const seq = plan.categories.filter((c) => (c.side ?? 'top') === side).flatMap((c) => c.refs)
      const refs = seq.filter((r) => type[2](board.parts[r], refPrefix(r)))
      if (refs.length) return { type: 'move-next', refs, label: type[0] }
    }
  }
  // A question about a part ("which way does D2 go?") is for the language model, not a jump.
  const question = /^(which|what|how|why|does|do|is|are|should|can|could|will|would)\b/.test(t)
  if (ref && !question && has(t, 'next', 'after this', 'then')) return { type: 'move-next', refs: [ref] }
  if (ref && !question && has(t, 'go', 'jump', 'show', 'open', 'now', 'switch')) return { type: 'jump', ref }
  // Not "okay" on its own: people say it all the time without meaning "placed".
  if (has(t, 'next', 'done', 'placed', 'finished') && words.every((w) => FILLER.has(w))) return { type: 'placed' }
  if (ref && words.length <= 3) return { type: 'jump', ref }
  return { type: 'unknown' }
}

export const HELP_TEXT = 'Start with my name, then the command: Parvis, next. Parvis, skip. Parvis, where is C8. Parvis, check. Or Parvis, and ask me how to do something. I’ve put the full list on screen.'
