import { sequenceOf, categoryOf } from '../plan/plan.js'

// Parvis, the build companion: how it talks, and what it suggests you could say.
// Warm and encouraging, but short: the user is holding an iron and tweezers. Every fact it
// says comes from the board files; the friendliness is only in the wording.

export const NAME = 'Parvis'

const CHEERS = ['Nice.', 'Got it.', 'Lovely.', 'Nice work.', 'Done.', 'Great.']
let cheerIndex = 0
/** A short "nice" that varies, so it doesn't sound like a machine saying the same word. */
export function cheer() {
  cheerIndex = (cheerIndex + 1) % CHEERS.length
  return CHEERS[cheerIndex]
}

/** A milestone worth mentioning after a part is placed, or ''. */
export function milestone(p) {
  const seq = sequenceOf(p.plan)
  const done = seq.filter((r) => p.status[r]).length
  const left = seq.length - done
  if (left === 0) return ''
  if (left <= 3) return left === 1 ? 'Last one!' : `${left} to go.`
  if (done === Math.ceil(seq.length / 2)) return 'Halfway there!'
  return ''
}

export const GREETING = `Hi, I’m ${NAME}. I’ll walk you through each part. Start with my name: say “${NAME}, next” when one’s placed, or “${NAME},” and ask me something.`

/** What a side is called out loud. */
export const sideWord = (side) => (side === 'bottom' ? 'back' : 'front')

/**
 * Three or four things worth saying right now, as tappable examples. They change with what is
 * on screen: lining up the board, a check result, the build, or the end of it.
 */
export function suggestions(p, u) {
  if (!p?.board) return []
  if (u.aligning) return ['find the board', 'turn it', 'save']
  if (u.check?.status === 'done') return ['looks good', 'there’s a problem', 'check again']
  if (u.review) return ['close the review']
  const cur = p.current
  if (!cur) return ['review', 'show the back', 'what can I say?']
  const side = p.board.parts[cur]?.loc?.side === 'bottom' ? 'bottom' : 'top'
  const here = categoryOf(p.plan, cur)
  const other = p.plan.categories.find((c) => c !== here && (c.side ?? 'top') === side && c.refs.some((r) => !p.status[r]))
  const upcoming = sequenceOf(p.plan).filter((r) => !p.status[r] && r !== cur)
  const out = ['next']
  if (other) out.push(`${other.name.toLowerCase()} next`)
  else if (upcoming[0]) out.push(`where is ${upcoming[0]}`)
  out.push(`which way does ${cur} go?`)
  out.push('what can I say?')
  return out
}

/**
 * Everything you can say, grouped, with examples taken from this board's own parts.
 * Shown in the "What can I say?" sheet.
 */
export function phrasebook(p) {
  const refs = Object.keys(p?.board?.parts ?? {})
  const pick = (re, fallback) => refs.find((r) => re.test(r)) ?? fallback
  const c = pick(/^C\d/, 'C8')
  const r = pick(/^R\d/, 'R3')
  const u = pick(/^U\d/, 'U1')
  const d = pick(/^D\d/, 'D1')
  const cat = p?.plan?.categories?.[1]?.name?.toLowerCase() ?? 'small parts'
  const value = p?.board?.groups?.find((g) => /^[CR]/.test(g.refs[0] ?? '') && /^\d/.test(g.value))?.value ?? '100nF'
  return [
    { title: 'Moving along', items: [['next', 'this part is placed'], ['skip', 'come back to it later'], ['back', 'undo the last step'], [`go to ${u}`, 'jump to a part']] },
    { title: 'Changing the order', items: [[`${c} next`, 'do that part right after this one'], ['capacitors next', 'a kind of part next'], [`${cat} next`, 'a whole group next'], ['do the back first', 'swap the sides']] },
    { title: 'Finding parts', items: [[`where is ${r}`, 'shows it on the board'], [`where’s the ${value}`, 'every part with that value'], ['what’s this part?', 'value and size']] },
    { title: 'The board view', items: [['zoom in', ''], ['whole board', ''], ['show the back', 'turn the 3D board over'], [`zoom in on ${u}`, '']] },
    { title: 'Checking your work', items: [['check', 'look at the part you just placed'], [`check ${c}`, 'any part'], ['looks good', 'you agree with the check'], ['there’s a problem', 'flag it'], ['review', 'check every placed part']] },
    { title: 'The camera', items: [['line up the board', 'put the outline on the board'], ['find the board', 'let me find it'], ['save', 'keep the outline'], ['flashlight on', 'or off; the phone’s light'], ['focus', 'sharpen the picture on the board']] },
    { title: 'Ask me anything', items: [['how do I fix a solder bridge?', ''], [`which way does ${d} go?`, ''], ['any tips for tiny parts?', ''], ['say that again', '']] },
  ]
}
