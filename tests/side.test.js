import { describe, it, expect } from 'vitest'

const { currentSide, STATUS } = await import('../src/state/projects.js')

const board = (sides) => ({ parts: Object.fromEntries(Object.entries(sides).map(([ref, side]) => [ref, { ref, loc: { x: 0, y: 0, side } }])) })
const plan = (refs, sides = ['top', 'bottom']) => ({ sides, categories: [{ id: 'a', side: 'top', refs }] })

describe('which side faces the camera', () => {
  it('stays on the front when the board is done and nothing goes on the back', () => {
    const p = { board: board({ R1: 'top', R2: 'top' }), plan: plan(['R1', 'R2']), status: { R1: STATUS.placed, R2: STATUS.placed }, current: null }
    expect(currentSide(p)).toBe('top')
  })
  it('starts on a side that has parts, even when the back comes first in the order', () => {
    const p = { board: board({ R1: 'top' }), plan: plan(['R1'], ['bottom', 'top']), status: {}, current: null }
    expect(currentSide(p)).toBe('top')
  })
  it('ends on the back when parts were placed there last', () => {
    const p = { board: board({ R1: 'top', R2: 'bottom' }), plan: { sides: ['top', 'bottom'], categories: [{ id: 'a', side: 'top', refs: ['R1'] }, { id: 'b', side: 'bottom', refs: ['R2'] }] }, status: { R1: STATUS.placed, R2: STATUS.placed }, current: null }
    expect(currentSide(p)).toBe('bottom')
    // Back parts skipped, none placed there: review the front.
    expect(currentSide({ ...p, status: { R1: STATUS.placed, R2: STATUS.skipped } })).toBe('top')
  })
})
