import { sequenceOf } from '../plan/plan.js'
import { placementProfile } from '../plan/difficulty.js'
import { packageGeometry, sizeTwins } from '../bom/packages.js'
import { refPrefix } from '../bom/refs.js'
import library from '../../data/techniques.json'

// Parvis's personality: what it says around the facts, and when it speaks up on its own.
// On (the demo, or the Setup toggle): cheers, milestones, "that looked hard but you did it",
// heads-ups before tricky parts, tips when a part takes a while, a nudge after a long pause,
// a break reminder. Off: short, plain replies and no unprompted talk.
// Everything here is decided locally from the board and the build so far (no AI, no cost);
// the session memory lives in memory only.

export const personalityOn = (p) => Boolean(p?.settings?.personality)

const MIN = 60_000

/** Session memory: when each part became current, streaks, trouble, what was already said. */
export function newMood(now = Date.now()) {
  return { projectId: null, sessionStart: now, lastActivity: now, lastSpokeAt: 0, partRef: null, partSince: now, streak: 0, placedThisSession: 0, troubles: {}, said: new Set(), idleNoted: false, lastBreakAt: now }
}
export let mood = newMood()
export function resetMood(p, now = Date.now()) {
  mood = newMood(now)
  mood.projectId = p?.id ?? null
  mood.partRef = p?.current ?? null
  return mood
}

// ---------------- lines ----------------

const POOLS = {
  praise: ['Nice work!', 'Keep it up!', 'Lovely.', 'That’s the way.', 'Looking good.', 'Nailed it.', 'Smooth.', 'Great job.', 'Nice and neat.'],
  hardWin: ['That one looked hard, but you got it!', 'Tricky one, and you did it. Nice!', 'That took some patience, and you got there. Well done!', 'Tough one done. Steady hands!'],
  comeback: ['Fixed it! Nice.', 'There we go, much better.', 'Good fix!', 'That’s sorted. Nice one.'],
  comfort: ['No stress, that happens to everyone.', 'Easy fix, don’t worry.', 'All part of the job.', 'Happens to the best of us.'],
  skip: ['No problem, we’ll come back to it.', 'Sure, we’ll circle back.', 'Fine by me, later then.'],
  undo: ['No worries, undone.', 'All good, one step back.', 'Sure, undone.'],
}
const lastPick = {}
/** A line from a pool, never the same one twice in a row. `rand` is injectable for tests. */
export function pick(pool, rand = Math.random) {
  const list = POOLS[pool]
  let i = Math.floor(rand() * list.length)
  if (i === lastPick[pool]) i = (i + 1) % list.length
  lastPick[pool] = i
  return list[i]
}

const stageOf = (part) => {
  try {
    return placementProfile(part).stage
  } catch {
    return 'small'
  }
}

/** How long a part of this kind usually takes before a tip is welcome (ms). */
export const patienceMs = (stage) => ({ fine: 2.5 * MIN, large: 2 * MIN, tall: 1.5 * MIN }[stage] ?? 1.25 * MIN)

function progressOf(p) {
  const seq = sequenceOf(p.plan)
  const done = seq.filter((r) => p.status[r]).length
  return { done, total: seq.length, left: seq.length - done }
}

/** A milestone just reached (after a placement), or ''. */
export function milestone(p) {
  const { done, total, left } = progressOf(p)
  if (!total || left === 0) return ''
  if (left === 1) return 'Last one!'
  if (left <= 3) return `Only ${left} to go!`
  if (done === 1) return 'First one down!'
  if (done === Math.ceil(total / 2)) return 'Halfway there!'
  if (total >= 12 && done === Math.ceil(total / 4)) return 'A quarter of the way!'
  if (total >= 12 && done === Math.ceil((total * 3) / 4)) return 'Three quarters done!'
  return ''
}

// ---------------- reacting ----------------

/** The current part changed: note when, so its time can be judged later. */
export function noteCurrent(ref, now = Date.now()) {
  if (ref === mood.partRef) return
  mood.partRef = ref
  mood.partSince = now
}

/** Someone did something (a command, a placement): resets the "still there?" clock. Returns how long it had been. */
export function touch(now = Date.now()) {
  const away = now - mood.lastActivity
  mood.lastActivity = now
  mood.idleNoted = false
  return away
}

/**
 * What to say before "Next up: …" after `ref` was placed. `p` is the project after placing.
 * Priority: welcome back, a milestone, a hard part done, a streak, otherwise sometimes praise.
 */
export function onPlaced(p, ref, { now = Date.now(), away = 0, rand = Math.random } = {}) {
  const part = p.board.parts[ref]
  const took = mood.partRef === ref ? now - mood.partSince : 0
  const stage = stageOf(part)
  const hard = stage === 'fine' || (mood.troubles[ref] ?? 0) > 0 || took > patienceMs(stage)
  mood.streak++
  mood.placedThisSession++
  const lines = []
  if (away > 5 * MIN) lines.push('Welcome back!')
  const m = milestone(p)
  if (m) lines.push(m)
  else if (hard) lines.push(pick('hardWin', rand))
  else if (mood.streak > 0 && mood.streak % 5 === 0) lines.push(`${mood.streak} in a row. You’re on a roll!`)
  else if (rand() < 0.65) lines.push(pick('praise', rand))
  return lines.join(' ')
}

/**
 * A heads-up about the next part, at most one, when it is worth one: a fine-pitch or big part,
 * a value that comes in two sizes on this board, or the first part of a polarized kind.
 */
export function headsUp(p, nextRef) {
  const part = p.board.parts[nextRef]
  if (!part) return ''
  const stage = stageOf(part)
  const said = (id) => (mood.said.has(id) ? true : (mood.said.add(id), false))
  if (stage === 'fine' && !said(`fine:${nextRef}`)) return 'Heads up, this one’s fine pitch. Take a breath; a little flux first makes it much easier.'
  const twins = sizeTwins(p.board)[nextRef]
  if (twins?.length && !said(`twin:${part.value}:${part.size?.code}`)) return `Careful: ${part.value} also comes in ${twins.map((t) => t.code).join(' and ')} on this board. This one’s the ${part.size?.code}.`
  if (part.polarity?.polarized && !said(`pol:${refPrefix(nextRef)}`)) {
    const what = /LED/i.test(part.footprint) || refPrefix(nextRef) === 'LED' ? 'LEDs' : refPrefix(nextRef) === 'D' ? 'diodes' : 'this kind'
    return `Watch the direction on ${what}: the mark goes where the amber marker is.`
  }
  if (stage === 'large' && !said(`large:${nextRef}`)) return 'A bigger one next. Tack one corner first, then check it’s straight.'
  return ''
}

export function onSkipped(rand = Math.random) {
  mood.streak = 0
  return pick('skip', rand)
}

export function onUndone(ref, rand = Math.random) {
  mood.streak = 0
  if (ref) mood.troubles[ref] = (mood.troubles[ref] ?? 0) + 1
  return pick('undo', rand)
}

/** A check came back: problems are taken gently, and a fix after a problem is celebrated. */
export function onCheck(ref, verdict, rand = Math.random) {
  if (verdict === 'problem') {
    mood.troubles[ref] = (mood.troubles[ref] ?? 0) + 1
    return `${pick('comfort', rand)} Say “how do I fix it” and I’ll walk you through it.`
  }
  if (verdict === 'ok' && (mood.troubles[ref] ?? 0) > 0) return pick('comeback', rand)
  return ''
}

// ---------------- speaking up ----------------

const tipFor = (part) => {
  const tips = library.tips ?? {}
  return tips[packageGeometry(part).family] ?? tips.generic ?? ''
}

/**
 * Something worth saying unprompted right now, or null. Called every few seconds while
 * building; the caller makes sure nobody is talking and nothing is on screen in the way.
 * Returns { id, text }. Each remark is said once (per part, per pause, per break).
 */
export function decideRemark(p, now = Date.now(), { trackingLost = null } = {}) {
  if (!p?.board || !personalityOn(p)) return null
  if (now - mood.lastSpokeAt < 25_000) return null
  const fresh = (id) => !mood.said.has(id)
  // The board moved out from under the camera.
  if (trackingLost && fresh(`lost:${trackingLost}`)) return { id: `lost:${trackingLost}`, text: 'Looks like the board moved. Could you line it up again? The button’s on the camera.' }
  const ref = p.current
  if (!ref) return null
  const part = p.board.parts[ref]
  const took = mood.partRef === ref ? now - mood.partSince : 0
  const wait = patienceMs(stageOf(part))
  // Been a while on this part: a tip, then later a kind way out.
  if (took > 2.2 * wait && fresh(`stuck2:${ref}`)) return { id: `stuck2:${ref}`, text: `Still on ${ref}? No rush at all. If it’s fighting you, say skip and we’ll come back to it.` }
  if (took > wait && fresh(`stuck:${ref}`)) {
    const tip = tipFor(part)
    return { id: `stuck:${ref}`, text: tip ? `Take your time with ${ref}. A tip: ${tip}` : `Take your time with ${ref}. Ask me if you want a tip.` }
  }
  // A long quiet spell.
  if (now - mood.lastActivity > 5 * MIN && !mood.idleNoted) {
    mood.idleNoted = true
    return { id: `idle:${Math.floor(now / MIN)}`, text: `Still with me? Whenever you’re ready, we’re on ${ref}.` }
  }
  // A break every 45 minutes of building.
  if (now - mood.lastBreakAt > 45 * MIN && now - mood.lastActivity < 2 * MIN) {
    mood.lastBreakAt = now
    const mins = Math.round((now - mood.sessionStart) / MIN)
    return { id: `break:${mins}`, text: `You’ve been at it for ${mins} minutes. Good moment to stretch your hands and rest your eyes. I’ll be right here.` }
  }
  return null
}

/** Record that Parvis just said something (so it doesn't talk again too soon). */
export function spoke(id, now = Date.now()) {
  mood.lastSpokeAt = now
  if (id) mood.said.add(id)
}
