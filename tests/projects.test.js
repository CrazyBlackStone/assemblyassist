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
    expect(p.plan.categories.map((c) => `${c.side} ${c.name}`)).toEqual(['bottom Small parts', 'top Large parts', 'top Small parts', 'top Tall & through-hole'])
  })
  it('orders by placement difficulty: large first, small parts smallest first, tall last', () => {
    const p = run([{ type: 'load-board', board }])
    const cat = (side, name) => p.plan.categories.find((c) => c.side === side && c.name === name).refs
    expect(cat('top', 'Large parts')).toEqual(['U1', 'U2', 'D3'])
    // 0402 first (same values together), then 0603, 0805 and the tantalum caps.
    expect(cat('top', 'Small parts')).toEqual(['C3', 'C4', 'C8', 'R3', 'R4', 'C5', 'C6', 'R1', 'R2', 'D1', 'D2', 'C7', 'C1', 'C2'])
    expect(cat('top', 'Tall & through-hole')).toEqual(['J1', 'J2', 'SW1'])
    expect(cat('bottom', 'Small parts')).toEqual(['C9', 'R5', 'C10'])
  })
  it('marks, advances and undoes in one step', () => {
    let p = run([{ type: 'load-board', board }, { type: 'mark', status: 'placed' }])
    expect(p.status.C9).toBe('placed')
    expect(p.current).toBe('R5')
    p = projectReducer(p, { type: 'undo' })
    expect(p.status.C9).toBeUndefined()
    expect(p.current).toBe('C9')
  })
  it('moves parts and categories to right after the current part (same side only)', () => {
    let p = run([{ type: 'load-board', board }, { type: 'move-next', refs: ['C10'] }])
    expect(nextAfterCurrent(p)).toBe('C10')
    p = run([{ type: 'load-board', board }, { type: 'jump', ref: 'U1' }])
    const tall = p.plan.categories.find((c) => c.name === 'Tall & through-hole')
    p = projectReducer(p, { type: 'move-category-next', categoryId: tall.id })
    const large = p.plan.categories.findIndex((c) => c.name === 'Large parts')
    expect(p.plan.categories[large + 1].name).toBe('Tall & through-hole')
    p = projectReducer(p, { type: 'undo' })
    expect(p.plan.categories[large + 1].name).not.toBe('Tall & through-hole')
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
    expect(b.categories[b.categories.findIndex((c) => c.name === 'Large parts') + 1].name).toBe('Tall & through-hole')
  })
})
