import { describe, it, expect, beforeEach } from 'vitest'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'
import { defaultPlan, sequenceOf } from '../src/lib/plan/plan.js'
import { resetMood, mood, onPlaced, headsUp, onUndone, onCheck, decideRemark, spoke, touch, noteCurrent, milestone, patienceMs } from '../src/lib/voice/personality.js'

const board = loadBoardFromText({ ...demoBoardText })
const plan = defaultPlan(board)
const seq = sequenceOf(plan)
const MIN = 60_000
const project = (placedCount, extra = {}) => {
  const status = Object.fromEntries(seq.slice(0, placedCount).map((r) => [r, 'placed']))
  return { id: 'p1', board, plan, status, current: seq[placedCount] ?? null, settings: { personality: true }, ...extra }
}
const always = () => 0.01 // a "random" that always passes chance checks

describe('Parvis cheers you on', () => {
  beforeEach(() => resetMood(project(0), 0))

  it('celebrates milestones: first part, halfway, the last few', () => {
    expect(milestone(project(1))).toBe('First one down!')
    expect(milestone(project(Math.ceil(seq.length / 2)))).toBe('Halfway there!')
    expect(milestone(project(seq.length - 3))).toBe('Only 3 to go!')
    expect(milestone(project(seq.length - 1))).toBe('Last one!')
  })

  it('says a hard part was hard: one that took a while, or one that had to be redone', () => {
    const ref = seq[3]
    noteCurrent(ref, 0)
    const line = onPlaced(project(4), ref, { now: patienceMs('small') * 3, rand: always })
    expect(line).toMatch(/hard|Tricky|patience|Tough/)
    resetMood(project(0), 0)
    onUndone(seq[4])
    noteCurrent(seq[4], 0)
    expect(onPlaced(project(5), seq[4], { now: 1000, rand: always })).toMatch(/hard|Tricky|patience|Tough/)
  })

  it('notices a streak, and welcomes you back after a break', () => {
    for (let i = 0; i < 4; i++) onPlaced(project(i + 2), seq[i + 1], { now: 1000, rand: () => 0.99 })
    expect(onPlaced(project(7), seq[6], { now: 1000, rand: () => 0.99 })).toMatch(/5 in a row/)
    expect(onPlaced(project(8), seq[7], { now: 1000, away: 10 * MIN, rand: always })).toMatch(/^Welcome back!/)
  })

  it('gives a heads-up before a value that comes in two sizes, once', () => {
    const twin = seq.find((r) => ['C3', 'C4', 'C9', 'C5', 'C6'].includes(r))
    const first = headsUp(project(0), twin)
    expect(first).toMatch(/also comes in/)
    expect(headsUp(project(0), twin)).not.toMatch(/also comes in/)
  })

  it('takes a problem gently and celebrates the fix', () => {
    expect(onCheck('C8', 'problem', always)).toMatch(/how do I fix it/)
    expect(onCheck('C8', 'ok', always)).toMatch(/Fix|fix|better|sorted/)
  })
})

describe('Parvis speaks up on its own', () => {
  beforeEach(() => resetMood(project(0), 0))

  it('offers a tip when a part takes a while, then a kind way out', () => {
    const p = project(0)
    noteCurrent(p.current, 0)
    touch(0)
    const wait = patienceMs('fine') // the longest wait any part gets
    expect(decideRemark(p, 30_000)).toBeNull()
    touch(wait)
    const tip = decideRemark(p, wait + 1000)
    expect(tip.text).toMatch(new RegExp(`Take your time with ${p.current}`))
    spoke(tip.id, wait + 1000)
    expect(decideRemark(p, wait + 5000)).toBeNull() // not again so soon, and not twice
    touch(2.3 * wait)
    expect(decideRemark(p, 2.3 * wait).text).toMatch(/say skip/)
  })

  it('checks in after a long quiet spell, and suggests a break every 45 minutes', () => {
    const p = project(0)
    noteCurrent(p.current, 0)
    mood.said.add(`stuck:${p.current}`).add(`stuck2:${p.current}`)
    expect(decideRemark(p, 6 * MIN).text).toMatch(/Still with me/)
    touch(50 * MIN)
    expect(decideRemark(p, 50 * MIN + 1000).text).toMatch(/stretch your hands/)
  })

  it('tells you when the board moved', () => {
    expect(decideRemark(project(0), 30_000, { trackingLost: 123 }).text).toMatch(/board moved/)
  })

  it('stays quiet with the personality off', () => {
    const p = project(0, { settings: { personality: false } })
    expect(decideRemark(p, 60 * MIN, { trackingLost: 1 })).toBeNull()
  })
})
