import { describe, it, expect } from 'vitest'
import { projectReducer, newProject, nextPending, progress, nextAfterCurrent } from '../src/state/projects.js'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'
import { defaultPlan, validatePlan, sequenceOf, moveRefs, moveCategory } from '../src/lib/plan/plan.js'

const board = loadBoardFromText({ ...demoBoardText })
const run = (actions, p = newProject('t')) => actions.reduce(projectReducer, p)

describe('project reducer', () => {
  it('starts on the first part of the default order (the back: only small parts there)', () => {
    const p = run([{ type: 'load-board', board }])
    expect(p.current).toBe('C9')
    expect(p.plan.sides).toEqual(['bottom', 'top'])
    expect(p.plan.categories.map((c) => `${c.side} ${c.name}`)).toEqual([
      'bottom Capacitors', 'bottom Resistors', 'top Chips', 'top Capacitors', 'top Resistors', 'top Diodes & LEDs', 'top Other', 'top Connectors',
    ])
  })
  it('marks, advances and undoes in one step', () => {
    let p = run([{ type: 'load-board', board }, { type: 'mark', status: 'placed' }])
    expect(p.status.C9).toBe('placed')
    expect(p.current).toBe('C10')
    p = projectReducer(p, { type: 'undo' })
    expect(p.status.C9).toBeUndefined()
    expect(p.current).toBe('C9')
  })
  it('moves parts and categories to right after the current part (same side only)', () => {
    let p = run([{ type: 'load-board', board }, { type: 'move-next', refs: ['R5'] }])
    expect(nextAfterCurrent(p)).toBe('R5')
    p = run([{ type: 'load-board', board }, { type: 'jump', ref: 'U1' }])
    const leds = p.plan.categories.find((c) => c.name === 'Diodes & LEDs')
    p = projectReducer(p, { type: 'move-category-next', categoryId: leds.id })
    const chips = p.plan.categories.findIndex((c) => c.name === 'Chips')
    expect(p.plan.categories[chips + 1].name).toBe('Diodes & LEDs')
    p = projectReducer(p, { type: 'undo' })
    expect(p.plan.categories[chips + 1].name).not.toBe('Diodes & LEDs')
  })
  it('records verifications and progress', () => {
    const p = run([{ type: 'load-board', board }, { type: 'mark', status: 'placed' }, { type: 'verification', ref: 'C9', result: { verdict: 'ok' } }, { type: 'verification', ref: 'C9', result: { user: 'ok' } }])
    expect(p.verifications.C9).toMatchObject({ verdict: 'ok', user: 'ok' })
    expect(progress(p)).toMatchObject({ total: 23, placed: 1, pending: 22 })
  })
  it('nextPending wraps and ends', () => {
    expect(nextPending(['A', 'B', 'C'], { B: 'placed' }, 'A')).toBe('C')
    expect(nextPending(['A', 'B'], { A: 'placed', B: 'skipped' }, 'A')).toBe(null)
  })
})

describe('plan', () => {
  it('default plan covers every part once', () => {
    const seq = sequenceOf(defaultPlan(board))
    expect(new Set(seq).size).toBe(23)
  })
  it('validatePlan drops invented parts, dedupes, and collects the rest', () => {
    const { plan, issues } = validatePlan(board, [{ name: 'A', refs: ['U1', 'Z9', 'C3'] }, { name: 'B', refs: ['c3', 'U2'] }], 'ai')
    const seq = sequenceOf(plan)
    expect(seq).not.toContain('Z9')
    expect(new Set(seq).size).toBe(23)
    expect(plan.categories.at(-1).appAdded).toBe(true)
    // Removed Z9, de-duplicated C3, added the rest, and split "Remaining" by side.
    expect(issues).toHaveLength(4)
    expect(issues.at(-1)).toMatch(/front and back/)
  })
  it('moveRefs / moveCategory keep every part', () => {
    const plan = defaultPlan(board)
    const a = moveRefs(plan, ['J2', 'D1'], 'U1')
    const seq = sequenceOf(a)
    expect(seq.slice(seq.indexOf('U1'), seq.indexOf('U1') + 3)).toEqual(['U1', 'J2', 'D1'])
    expect(new Set(seq).size).toBe(23)
    const b = moveCategory(plan, plan.categories.at(-1).id, 'U1')
    expect(b.categories[b.categories.findIndex((c) => c.name === 'Chips') + 1].name).toBe('Connectors')
  })
})
