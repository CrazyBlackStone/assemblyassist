import { describe, it, expect } from 'vitest'
import { parseCommand, findRef, parseValue } from '../src/lib/voice/grammar.js'
import { encodeWav, downsample } from '../src/lib/voice/recorder.js'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'
import { defaultPlan } from '../src/lib/plan/plan.js'
import { solveCalibration, boardToImage, describeLocation } from '../src/lib/geometry/board.js'

const board = loadBoardFromText({ ...demoBoardText })
const plan = defaultPlan(board)
const cmd = (t) => parseCommand(t, board, plan)

describe('voice grammar', () => {
  it('finds refs however they are spelled', () => {
    expect(findRef('where is see eight', Object.keys(board.parts))).toBe('C8')
    expect(findRef('C 8', Object.keys(board.parts))).toBe('C8')
  })
  it('handles the simple controls', () => {
    expect(cmd('next').type).toBe('placed')
    expect(cmd('okay next').type).toBe('placed')
    expect(cmd('skip').type).toBe('skip')
    expect(cmd('undo').type).toBe('back')
    expect(cmd('looks good').type).toBe('confirm')
    expect(cmd('all done').type).toBe('review')
  })
  it('chooses what to place next', () => {
    expect(cmd('C8 next')).toEqual({ type: 'move-next', refs: ['C8'] })
    // Part types move those parts (on the current side) right after the current one.
    expect(parseCommand('do the LEDs next', board, plan, 'U1')).toEqual({ type: 'move-next', refs: ['D1', 'D2'], label: 'LEDs' })
    expect(parseCommand('capacitors next', board, plan, 'C9').refs).toEqual(['C9', 'C10'])
    expect(parseCommand('capacitors next', board, plan, 'U1').refs).toContain('C3')
    // Stages by name; "Small parts" exists on both sides: the current part's side wins.
    expect(parseCommand('large parts next', board, plan, 'C3').categoryId).toBe('cat_top_large')
    expect(parseCommand('small parts next', board, plan, 'C9').categoryId).toBe('cat_bottom_small')
    expect(parseCommand('small parts next', board, plan, 'U1').categoryId).toBe('cat_top_small')
    expect(cmd('go to U2')).toEqual({ type: 'jump', ref: 'U2' })
  })
  it('controls the board view and sides', () => {
    expect(cmd('zoom in')).toEqual({ type: 'view', view: 'zoom-in' })
    expect(cmd('zoom on C8')).toEqual({ type: 'view', view: 'focus', ref: 'C8' })
    expect(cmd('show the whole board').view).toBe('fit')
    expect(cmd('show the back')).toEqual({ type: 'view-side', side: 'bottom' })
    expect(cmd('do the back first')).toEqual({ type: 'side-first', side: 'bottom' })
    expect(cmd('back').type).toBe('back')
  })
  it('sends anything longer to the language model', () => {
    expect(cmd('next do the resistors before the LEDs').type).toBe('unknown')
    expect(cmd('how do I fix a bridge').type).toBe('unknown')
  })
  it('answers where-is questions', () => {
    expect(cmd('where is C8')).toEqual({ type: 'where', ref: 'C8' })
    // 100 nF comes in two sizes on the demo board: both groups answer.
    const groups = cmd('where are the 100 nanofarad').groups
    expect(groups.map((g) => g.value)).toEqual(['100nF', '100nF'])
    expect(new Set(groups.map((g) => g.footprint)).size).toBe(2)
    expect(parseValue('4k7').num).toBeCloseTo(4700)
  })
})

describe('audio', () => {
  it('encodes 16 kHz mono WAV', async () => {
    const pcm = downsample(new Float32Array(48000).fill(0.5), 48000)
    expect(pcm.length).toBe(16000)
    const wav = encodeWav(pcm)
    const head = new Uint8Array(await wav.arrayBuffer()).slice(0, 4)
    expect(String.fromCharCode(...head)).toBe('RIFF')
    expect(wav.size).toBe(44 + 16000 * 2)
  })
})

describe('geometry', () => {
  it('describes a location', () => {
    expect(describeLocation(board, 'C8')).toMatch(/C8 is at the .* of the top side/)
  })
  it('two-point calibration maps both points back exactly', () => {
    const pairs = [
      { board: { x: 0, y: 0 }, image: { x: 0.2, y: 0.8 } },
      { board: { x: 40, y: 30 }, image: { x: 0.8, y: 0.2 } },
    ]
    const cal = solveCalibration(pairs, 16 / 9)
    for (const p of pairs) {
      const q = boardToImage(cal, p.board)
      expect(q.x).toBeCloseTo(p.image.x)
      expect(q.y).toBeCloseTo(p.image.y)
    }
  })
})

describe('flashlight commands', () => {
  it('switches the light on and off in everyday words', () => {
    for (const t of ['flashlight on', 'turn on the flashlight', 'turn the light on', 'switch on the torch', "turn on the phone's flash", 'lights on please', "it's too dark", 'I need more light'])
      expect(cmd(t)).toEqual({ type: 'torch', on: true })
    for (const t of ['flashlight off', 'turn off the light', 'turn the flash off', 'torch off'])
      expect(cmd(t)).toEqual({ type: 'torch', on: false })
  })
  it('leaves other sentences alone', () => {
    expect(cmd('turn it').type).toBe('turn-outline')
    expect(cmd('where is the LED').type).not.toBe('torch')
    expect(cmd('how do I keep the light from glaring').type).not.toBe('torch')
  })
})
