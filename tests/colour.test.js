import { describe, it, expect } from 'vitest'
import { findByColour, learnColour, colourSeparates, GREEN } from '../src/lib/vision/colour.js'
import { solveHomography, applyH } from '../src/lib/vision/homography.js'

// Camera frames drawn from scratch, so where the board's corners are is known exactly: a
// green 40 × 30 mm board with rounded corners, black chips, gold pads and white silkscreen,
// on a wooden bench (or a green cutting mat), with a hand reaching in where asked.
const W = 320
const H = 180
let seed = 3
const noise = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 2

function scene(corners, { bench = 'wood', hands = [], light = 1 } = {}) {
  const board = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 30 },
    { x: 0, y: 30 },
  ]
  const toBoard = solveHomography(corners, board)
  const chips = [
    [4, 4, 9, 9],
    [20, 6, 27, 11],
    [30, 18, 37, 26],
    [6, 19, 12, 23],
  ]
  const data = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const b = applyH(toBoard, { x: x + 0.5, y: y + 0.5 })
      let c
      const n = noise() * 6
      const cornerR = 1.2
      const cx = Math.min(Math.max(b.x, cornerR), 40 - cornerR)
      const cy = Math.min(Math.max(b.y, cornerR), 30 - cornerR)
      const onBoard = b.x >= 0 && b.x <= 40 && b.y >= 0 && b.y <= 30 && Math.hypot(b.x - cx, b.y - cy) <= cornerR
      if (onBoard) {
        c = [16 + n, 78 + n, 50 + n] // soldermask
        if (chips.some(([x0, y0, x1, y1]) => b.x > x0 && b.x < x1 && b.y > y0 && b.y < y1)) c = [28 + n, 28 + n, 32 + n]
        else if ((Math.floor(b.x * 1.5) + Math.floor(b.y * 1.5)) % 11 === 0) c = [212 + n, 160 + n, 60 + n] // pads
        else if (Math.abs(b.y - 15) < 0.15 || Math.abs(b.x - 17) < 0.15) c = [225 + n, 225 + n, 220 + n] // silkscreen
      } else if (bench === 'mat') c = [52 + n, 110 + n, 78 + n]
      else c = [150 + 20 * Math.sin(y * 0.35) + n, 115 + 15 * Math.sin(y * 0.35) + n, 80 + n] // wood
      for (const h of hands) if (((x - h.x) / h.rx) ** 2 + ((y - h.y) / h.ry) ** 2 <= 1) c = [214 + n, 160 + n, 128 + n]
      const j = (y * W + x) * 4
      data[j] = c[0] * light
      data[j + 1] = c[1] * light
      data[j + 2] = c[2] * light
      data[j + 3] = 255
    }
  return { width: W, height: H, data }
}

const quad = [
  { x: 70, y: 35 },
  { x: 245, y: 40 },
  { x: 240, y: 152 },
  { x: 74, y: 148 },
]
const moved = (q, dx, dy, deg) => {
  const c = { x: q.reduce((s, p) => s + p.x, 0) / 4, y: q.reduce((s, p) => s + p.y, 0) / 4 }
  const r = (deg * Math.PI) / 180
  return q.map((p) => ({ x: c.x + dx + (p.x - c.x) * Math.cos(r) - (p.y - c.y) * Math.sin(r), y: c.y + dy + (p.x - c.x) * Math.sin(r) + (p.y - c.y) * Math.cos(r) }))
}
const worst = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)))

describe('following the board by its colour', () => {
  it('finds a green board’s corners to within a pixel', () => {
    const r = findByColour(scene(quad))
    expect(r.ok).toBe(true)
    expect(worst(r.quad, quad)).toBeLessThan(1)
    expect(r.seen).toBe(4)
  })

  it('follows it when it is moved and turned, keeping the same corner first', () => {
    const now = moved(quad, 18, -6, 9)
    const r = findByColour(scene(now), GREEN, quad)
    expect(r.ok).toBe(true)
    expect(worst(r.quad, now)).toBeLessThan(1)
    // Turned the other way round (corner order from the last outline, not the picture).
    const turned = [quad[2], quad[3], quad[0], quad[1]]
    expect(worst(findByColour(scene(quad), GREEN, turned).quad, turned)).toBeLessThan(1)
  })

  it('isn’t pulled off by a hand over an edge or a corner', () => {
    const edge = findByColour(scene(quad, { hands: [{ x: 160, y: 175, rx: 40, ry: 40 }] }), GREEN, quad)
    expect(edge.ok).toBe(true)
    expect(worst(edge.quad, quad)).toBeLessThan(1.5)
    const corner = findByColour(scene(quad, { hands: [{ x: 250, y: 160, rx: 30, ry: 28 }] }), GREEN, quad)
    expect(corner.ok).toBe(true)
    expect(worst(corner.quad, quad)).toBeLessThan(2)
  })

  it('places a hidden edge from the other three', () => {
    // A forearm along the whole bottom edge, or the left one, also while the board moves.
    const r = findByColour(scene(quad, { hands: [{ x: 157, y: 178, rx: 200, ry: 40 }] }), GREEN, quad)
    expect(r.ok).toBe(true)
    expect(r.seen).toBe(3)
    expect(worst(r.quad, quad)).toBeLessThan(1)
    for (const now of [quad, moved(quad, 6, -4, 3), moved(quad, -10, 5, -6)]) {
      const l = findByColour(scene(now, { hands: [{ x: 60, y: 90, rx: 30, ry: 70 }] }), GREEN, quad)
      expect(l.ok).toBe(true)
      expect(worst(l.quad, now)).toBeLessThan(1)
    }
    // Partly out of the picture.
    const out = moved(quad, 0, 40, 0)
    const o = findByColour(scene(out), GREEN, moved(quad, 0, 36, 0))
    expect(o.ok).toBe(true)
    expect(worst(o.quad.slice(0, 2), out.slice(0, 2))).toBeLessThan(1)
  })

  it('snaps an outline dragged roughly into place onto the board’s edges', () => {
    // Off by 6–10 px at each corner: the shape is wrong too, so it isn't held to that shape.
    const rough = quad.map((p, i) => ({ x: p.x + [8, -6, 9, -7][i], y: p.y + [-7, 9, 6, -10][i] }))
    const r = findByColour(scene(quad), GREEN, rough, { sameShape: false })
    expect(r.ok).toBe(true)
    expect(r.seen).toBe(4)
    expect(worst(r.quad, quad)).toBeLessThan(1)
    // Corners come back in the outline's order, even if it started at another corner.
    const turned = [rough[1], rough[2], rough[3], rough[0]]
    expect(worst(findByColour(scene(quad), GREEN, turned, { sameShape: false }).quad, [quad[1], quad[2], quad[3], quad[0]])).toBeLessThan(1)
  })

  it('learns the board’s shade and still finds it in dim light', () => {
    const c = learnColour(scene(quad), quad)
    expect(c.hue).toBeGreaterThan(140)
    expect(c.hue).toBeLessThan(170)
    const r = findByColour(scene(moved(quad, 5, 5, 3), { light: 0.55 }), c, quad)
    expect(r.ok).toBe(true)
    expect(worst(r.quad, moved(quad, 5, 5, 3))).toBeLessThan(1)
  })

  it('says so when the bench is green too, and finds nothing on a bare bench', () => {
    const mat = scene(quad, { bench: 'mat' })
    expect(colourSeparates(mat, quad, GREEN)).toBe(false)
    expect(findByColour(mat, GREEN, quad).ok).toBe(false)
    expect(colourSeparates(scene(quad), quad, GREEN)).toBe(true)
    const bare = scene([
      { x: -50, y: -50 },
      { x: -40, y: -50 },
      { x: -40, y: -40 },
      { x: -50, y: -40 },
    ])
    expect(findByColour(bare)).toEqual({ ok: false, reason: 'none' })
  })
})
