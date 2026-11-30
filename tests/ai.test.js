import { describe, it, expect } from 'vitest'
import { extractJson } from '../src/lib/ai/json.js'
import * as Verify from '../src/lib/ai/tasks/verify.js'
import * as Assistant from '../src/lib/ai/tasks/assistant.js'
import * as Order from '../src/lib/ai/tasks/orderPlan.js'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'
import { projectReducer, newProject } from '../src/state/projects.js'

const board = loadBoardFromText({ ...demoBoardText })
const project = projectReducer(newProject('t'), { type: 'load-board', board })

describe('json', () => {
  it('handles fences, prose and trailing commas', () => {
    expect(extractJson('Sure\n```json\n{"a":[1,2,],}\n```').value).toEqual({ a: [1, 2] })
    expect(extractJson('nope').ok).toBe(false)
  })
})

describe('placement check', () => {
  const pol = Verify.buildContext(board, 'D1', { canonical: true })
  const plain = Verify.buildContext(board, 'C3', { canonical: true, checkSoldering: false })
  it('tells the model where the mark must be in a rotated crop', () => {
    expect(pol.markWhere).toBe('left')
    expect(Verify.buildContext(board, 'U1', { canonical: true }).markWhere).toBe('top-left')
    expect(Verify.buildMessages(pol, 'data:x')[1].content[0].text).toMatch(/cathode|Cathode/)
  })
  it('never shows "no problem" at low confidence', () => {
    expect(Verify.validate({ orientation: 'correct', soldering: 'good', confidence: 'low', issues: [] }, pol).data.verdict).toBe('unclear')
  })
  it('listed issues force a problem; a flip forces orientation wrong', () => {
    const { data } = Verify.validate({ orientation: 'correct', soldering: 'good', confidence: 'high', issues: [{ type: 'flipped' }] }, pol)
    expect(data).toMatchObject({ verdict: 'problem', orientation: 'wrong' })
  })
  it('ignores solder issues when the soldering check is off, and flips on non-polarized parts', () => {
    const { data, issues } = Verify.validate({ orientation: 'wrong', soldering: 'problem', confidence: 'high', issues: [{ type: 'bridged' }, { type: 'flipped' }] }, plain)
    expect(data).toMatchObject({ verdict: 'ok', orientation: 'correct', soldering: 'not_checked' })
    expect(issues).toHaveLength(2)
  })
  it('simulated answers validate', () => {
    for (let i = 0; i < 4; i++) expect(() => Verify.validate(JSON.parse(Verify.simulate(pol)), pol)).not.toThrow()
  })
})

describe('assistant', () => {
  it('drops refs that are not on the board', () => {
    const { data, issues } = Assistant.validate({ action: 'move_next', refs: ['C8', 'Q9'], say: 'ok' }, project)
    expect(data.refs).toEqual(['C8'])
    expect(issues).toHaveLength(1)
  })
  it('turns an action without a valid target into "none"', () => {
    expect(Assistant.validate({ action: 'goto', ref: 'X1' }, project).data.action).toBe('none')
    expect(Assistant.validate({ action: 'category_next', category: 'Widgets' }, project).data.action).toBe('none')
  })
  it('matches categories by name and keeps only real library sources', () => {
    const { data } = Assistant.validate({ action: 'category_next', category: 'large parts', say: 'ok', sources: ['braid-bridge', 'made-up'] }, project)
    expect(data.categoryId).toBe(project.plan.categories.find((c) => c.name === 'Large parts').id)
    // "Small parts" is on both sides: the current part (C9) is on the back.
    expect(Assistant.validate({ action: 'category_next', category: 'Small parts', say: 'ok' }, project).data.categoryId).toBe('cat_bottom_small')
    expect(data.sources).toEqual(['braid-bridge'])
  })
  it('prompt carries the board state and library', () => {
    const [sys, user] = Assistant.buildMessages('do the LEDs first', project)
    expect(sys.content).toMatch(/braid-bridge/)
    expect(user.content).toMatch(/Current part: C9/)
  })
  it('simulated answers validate', () => {
    for (const t of ['capacitors next', 'how do I fix a bridge']) expect(() => Assistant.validate(JSON.parse(Assistant.simulate(t, project)), project)).not.toThrow()
  })
})

describe('order suggestion', () => {
  it('simulated plan validates and covers every part', () => {
    const { data } = Order.validate(board, Order.simulate(board))
    expect(data.categories.flatMap((c) => c.refs)).toHaveLength(23)
  })
  it('reads the model\'s own blocks and keeps its order inside each one', () => {
    const g100n = board.parts.C3.group // 100nF 0402: C3, C4, C9
    const text = [
      'Here is my plan:',
      '',
      '**BLOCK: Regulator corner**',
      'WHY: Power first so the board can be tested early',
      'PARTS: U2, C2, D3',
      '',
      'BLOCK: Decoupling',
      'WHY: Tiny caps around the chip',
      `PARTS: ${g100n}, C8,`,
      'R3-R4',
      '',
      'Block - Everything big',
      'Why: the chip',
      'Parts: U1 R16 R17',
    ].join('\n')
    const { data, issues } = Order.validate(board, text)
    const front = data.categories.filter((c) => c.side === 'top')
    expect(front.map((c) => c.name).slice(0, 3)).toEqual(['Regulator corner', 'Decoupling', 'Everything big'])
    expect(front[0].refs).toEqual(['U2', 'C2', 'D3']) // the model's order, not re-sorted
    expect(front[1].refs).toEqual(['C3', 'C4', 'C8', 'R3', 'R4']) // group and range expanded; C9 is on the back
    expect(issues.join(' ')).toMatch(/R16, which is not on this board/)
    expect(issues.join(' ')).toMatch(/left out/)
    expect(new Set(data.categories.flatMap((c) => c.refs)).size).toBe(23)
  })
  it('a part named on its own moves out of its group instead of counting twice', () => {
    const g = board.parts.R1.group // 10k 0603: R1, R2
    const text = `BLOCK: Resistors\nWHY: one reel\nPARTS: ${g}, ${g}\n\nBLOCK: Later\nWHY: next to the switch\nPARTS: R2`
    const { data, issues } = Order.validate(board, text)
    const cat = (name) => data.categories.find((c) => c.name === name && c.side === 'top').refs
    expect(cat('Resistors')).toEqual(['R1'])
    expect(cat('Later')).toEqual(['R2'])
    expect(issues.join(' ')).not.toMatch(/twice/)
  })
  it('still accepts JSON answers', () => {
    const { data } = Order.validate(board, { categories: [{ name: 'All', refs: ['U1'], groups: [board.parts.R1.group] }] })
    const all = data.categories.find((c) => c.name === 'All' && c.side === 'top')
    expect(all.refs).toEqual(['R1', 'R2', 'U1'])
  })
})
