import { describe, it, expect } from 'vitest'
import { read } from '@tracespace/core'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'
import { packageGeometry, sizeInfo, sizeTwins, chipSizesOnBoard, toBoard, markerOutside } from '../src/lib/bom/packages.js'
import { parseIpc356 } from '../src/lib/bom/ipc356.js'
import { fitPastePads } from '../src/lib/bom/fit.js'
import { renderRead, alignToRender } from '../src/lib/gerber/render.js'
import { boardToScreen, boardToSvgMatrix, directionOf } from '../src/lib/view.js'
import { orientationText } from '../src/components/Closeup.jsx'
import * as Verify from '../src/lib/ai/tasks/verify.js'

const demo = loadBoardFromText({ ...demoBoardText })
const dir = 'src/data/demo/gerbers'
const demoRender = async () => renderRead(await read(readdirSync(dir).map((f) => join(dir, f))))

describe('package sizes people can tell apart', () => {
  it('names every chip by its EIA code, whatever the footprint is called', () => {
    for (const [fp, code] of [['C_0402_1005Metric', '0402'], ['RESC1608X55N', '0603'], ['CAPC2012X125N', '0805'], ['R1206', '1206'], ['C1005', '0402']]) {
      const s = sizeInfo({ ref: 'C1', value: '1u', footprint: fp })
      expect(s.code).toBe(code)
      expect(s.family).toBe('chip')
    }
    expect(sizeInfo({ ref: 'C1', value: '1u', footprint: 'C_0603_1608Metric' }).label).toBe('0603 (1608 metric)')
  })
  it('reads the chip size from the pads when the name says nothing', () => {
    // An 0603 land pattern (pads 0.73 × 1.03 mm, 1.55 mm apart) under a made-up footprint name.
    const part = { ref: 'R9', value: '1k', footprint: 'MYLIB_RES_SMALL', loc: { x: 10, y: 10, rot: 0, side: 'top' }, pads: [{ x: 9.225, y: 10, w: 0.73, h: 1.03 }, { x: 10.775, y: 10, w: 0.73, h: 1.03 }] }
    const s = sizeInfo(part)
    expect(s.code).toBe('0603')
    expect(s.inferred).toBe(true)
    // Turned 90°: the body follows the pads.
    const turned = { ...part, pads: part.pads.map((p) => ({ x: p.y, y: p.x, w: p.h, h: p.w })) }
    const g = packageGeometry(turned)
    expect(g.body.h).toBeGreaterThan(g.body.w)
  })
  it('flags a named size whose pads fit another size', () => {
    const part = { ref: 'C9', value: '1u', footprint: 'C_0402_1005Metric', loc: { x: 0, y: 0, rot: 0, side: 'top' }, pads: [{ x: -0.95, y: 0, w: 0.9, h: 1.45 }, { x: 0.95, y: 0, w: 0.9, h: 1.45 }] }
    expect(sizeInfo(part).conflict).toEqual({ named: '0402', pads: '0805' })
  })
  it('finds values that come in more than one size, and the sizes on the board', () => {
    const twins = sizeTwins(demo)
    expect(twins.C3).toEqual([{ code: '0603', refs: ['C5', 'C6'] }])
    expect(twins.C5[0].code).toBe('0402')
    expect(twins.R1).toBeUndefined()
    expect(chipSizesOnBoard(demo, 'C')).toEqual(['0402', '0603', '0805', '1206'])
  })
})

describe('pin 1 and cathodes from the netlist', () => {
  const { pads } = parseIpc356(demoBoardText.netlistText)
  const withPads = loadBoardFromText({ ...demoBoardText, pads })
  it('the demo netlist covers every placed part', () => {
    expect(Object.keys(pads).sort()).toEqual(Object.keys(demo.parts).sort())
    expect(pads.C9.every((p) => p.side === 'bottom')).toBe(true)
  })
  it('puts the mark on the pad the netlist names', () => {
    const d3 = packageGeometry(withPads.parts.D3)
    expect(d3.mark).toMatchObject({ type: 'cathode', fromPins: true })
    expect(d3.mark.x).toBeLessThan(d3.body.cx) // pin 1 (cathode) is the left pad
    const u1 = packageGeometry(withPads.parts.U1)
    expect(u1.mark.fromPins).toBe(true)
    expect(u1.mark.x).toBeLessThan(0)
    expect(u1.mark.y).toBeGreaterThan(0) // top-left, next to pin 1
  })
  it('uses a pin named K for the cathode, whatever its number', () => {
    const loc = { x: 0, y: 0, rot: 0, side: 'top' }
    const part = { ref: 'D7', value: 'LED', footprint: 'LED_0603_1608Metric', polarity: { polarized: true, marking: 'cathode-band' }, loc, pads: [{ pin: 'A', x: -0.775, y: 0, w: 0.73, h: 1.03 }, { pin: 'K', x: 0.775, y: 0, w: 0.73, h: 1.03 }] }
    expect(packageGeometry(part).mark.x).toBeGreaterThan(0)
  })
})

describe('pads from the paste layer', () => {
  it('matches every SMD part on both sides of the demo board', async () => {
    const render = await demoRender()
    expect(render.pads.top.length).toBeGreaterThan(40)
    expect(render.pads.bottom).toHaveLength(6)
    const { board, notes } = fitPastePads(alignToRender(demo, render).board, render.pads)
    expect(notes[0]).toBe('Pads from the paste layer: matched 21 of 21 SMD parts.')
    expect(board.parts.C9.padSource).toBe('paste')
    expect(board.parts.J1.pads).toBeNull() // through-hole: no paste
    expect(board.parts.C10.size.code).toBe('1206')
  })
  it('corrects a placement rotation that is a quarter turn off', async () => {
    const render = await demoRender()
    const off = { ...demo, parts: { ...demo.parts, U2: { ...demo.parts.U2, loc: { ...demo.parts.U2.loc, rot: 90 } } } }
    const { board, notes } = fitPastePads(off, render.pads)
    expect(board.parts.U2.loc.rot).toBe(0)
    expect(notes.join(' ')).toMatch(/Rotation corrected from the pads: U2 \(270°\)/)
  })
})

describe('one view for both panels', () => {
  it('turns with the heading and mirrors left-right when the board is turned over', () => {
    const c = { x: 0, y: 0 }
    expect(boardToScreen({ x: 1, y: 0 }, c, 'top', 0)).toMatchObject({ x: 1, y: 0 })
    const turned = boardToScreen({ x: 1, y: 0 }, c, 'top', 90) // screen right is board +Y
    expect(turned.x).toBeCloseTo(0)
    expect(turned.y).toBeCloseTo(-1)
    expect(boardToScreen({ x: 1, y: 2 }, c, 'bottom', 0)).toMatchObject({ x: -1, y: 2 })
  })
  it('the SVG matrix is the same mapping with Y down', () => {
    const c = { x: 5, y: 3 }
    for (const [side, h] of [['top', 0], ['top', 37], ['bottom', -90]]) {
      const [a, b, cc, d, e, f] = boardToSvgMatrix(c, side, h)
      const p = { x: 7.5, y: 1.25 }
      const s = boardToScreen(p, c, side, h)
      expect(a * p.x + cc * p.y + e).toBeCloseTo(s.x)
      expect(b * p.x + d * p.y + f).toBeCloseTo(-s.y)
    }
  })
  it('describes the mark as it appears on screen, including on the back', () => {
    const { pads } = parseIpc356(demoBoardText.netlistText)
    const b = loadBoardFromText({ ...demoBoardText, pads })
    const u1 = b.parts.U1
    expect(orientationText(u1, packageGeometry(u1), 0)).toMatchObject({ name: 'Pin 1', word: 'top-left' })
    // View turned 90° (heading -90: board +X points up): top-left turns to bottom-left.
    expect(orientationText(u1, packageGeometry(u1), -90).word).toBe('bottom-left')
    expect(directionOf(-1, -1)).toEqual({ word: 'bottom-left', arrow: '↙' })
    // A pin-1 part on the back: seen with the board turned over, left and right swap.
    const back = { ...u1, loc: { ...u1.loc, side: 'bottom' }, pads: null }
    expect(orientationText(back, packageGeometry(back), 0).word).toBe('top-left')
    const mk = markerOutside(packageGeometry(u1))
    expect(mk.shape).toBe('dot')
    expect(toBoard(mk, u1.loc).x).toBeLessThan(u1.loc.x)
  })
})

describe('placement check knows the size', () => {
  it('tells the model the scale, the expected size and the twin sizes', () => {
    const ctx = Verify.buildContext(demo, 'C3', { canonical: true, pxPerMm: 120 })
    expect(ctx.size).toMatch(/^0402 \(1005 metric\), body 1 × 0.5/)
    expect(ctx.scale).toMatch(/1 mm is about 120 px: the body should be about 120 × 60 px/)
    expect(ctx.twins).toBe('0603 (C5, C6)')
    const text = Verify.buildMessages(ctx, 'data:image/jpeg;base64,x')[1].content[0].text
    expect(text).toMatch(/wrong reel/)
    expect(Verify.validate({ orientation: 'correct', soldering: 'good', confidence: 'high', issues: [{ type: 'wrong_size', where: 'too big for pads' }] }, ctx).data.verdict).toBe('problem')
  })
})
