import { describe, it, expect } from 'vitest'
import { solveHomography, applyH, invertH, multiplyH, fitAffine, cssMatrix3d } from '../src/lib/vision/homography.js'
import { detectBoard, matchView, createTracker, trackStep, toGray } from '../src/lib/vision/board.js'
import { boardOutline, sideCorners, calibrationFromCorners, boardToImage, defaultCorners, turnCorners } from '../src/lib/geometry/board.js'

const near = (a, b, tol = 1e-6) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(tol)

describe('homography', () => {
  const src = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 30 },
    { x: 0, y: 30 },
  ]
  const dst = [
    { x: 0.21, y: 0.18 },
    { x: 0.83, y: 0.22 },
    { x: 0.79, y: 0.86 },
    { x: 0.17, y: 0.8 },
  ]
  it('maps four corners exactly, and the inverse maps them back', () => {
    const H = solveHomography(src, dst)
    src.forEach((p, i) => near(applyH(H, p), dst[i], 1e-9))
    const Hi = invertH(H)
    dst.forEach((p, i) => near(applyH(Hi, p), src[i], 1e-9))
    const I = multiplyH(Hi, H)
    near(applyH(I, { x: 12, y: 7 }), { x: 12, y: 7 }, 1e-9)
  })
  it('refuses degenerate corners', () => {
    expect(solveHomography(src, [dst[0], dst[0], dst[0], dst[0]])).toBeNull()
  })
  it('fits an affine map and writes a CSS matrix', () => {
    const A = fitAffine(src, src.map((p) => ({ x: 2 * p.x + 3, y: p.y - 1 })))
    expect(A.map((v) => +v.toFixed(6))).toEqual([2, 0, 3, 0, 1, -1])
    expect(cssMatrix3d([1, 0, 5, 0, 1, 6, 0, 0, 1])).toBe('matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,5,6,0,1)')
  })
})

describe('outline calibration', () => {
  const render = { viewBox: [0, -30, 40, 30] } // a 40 × 30 mm board from (0,0) to (40,30)
  const o = boardOutline(render)
  it('the outline and its corners per side', () => {
    expect(o).toMatchObject({ minX: 0, maxX: 40, minY: 0, maxY: 30 })
    expect(sideCorners(o, 'top')[0]).toEqual({ x: 0, y: 30 }) // front: top-left is the board's top-left
    expect(sideCorners(o, 'bottom')[0]).toEqual({ x: 40, y: 30 }) // back: turned over left to right
  })
  it('maps board points through the four corners, with perspective', () => {
    const corners = [
      { x: 0.2, y: 0.15 },
      { x: 0.8, y: 0.2 },
      { x: 0.78, y: 0.85 },
      { x: 0.22, y: 0.8 },
    ]
    const cal = calibrationFromCorners(o, 'top', corners)
    near(boardToImage(cal, { x: 0, y: 30 }), corners[0], 1e-9)
    near(boardToImage(cal, { x: 40, y: 0 }), corners[2], 1e-9)
    const back = calibrationFromCorners(o, 'bottom', corners)
    near(boardToImage(back, { x: 40, y: 30 }), corners[0], 1e-9) // seen from below, the right edge is on the left
  })
  it('starts centred with the board shape, and turns a quarter turn keeping the shape', () => {
    const c = defaultCorners(o, 16 / 9)
    const wPx = (c[1].x - c[0].x) * 16
    const hPx = (c[3].y - c[0].y) * 9
    expect(wPx / hPx).toBeCloseTo(40 / 30, 6)
    const t = turnCorners(c, 16 / 9)
    // After a clockwise quarter turn the top-left corner sits where the top-right was, rotated.
    expect(t[0].x).toBeGreaterThan(0.5)
    expect(Math.abs((t[1].y - t[0].y) * 9)).toBeCloseTo(wPx, 6) // the long edge now runs down the screen
  })
})

// ---------- synthetic camera frames ----------

const W = 320
const H = 240
// A board pattern in board mm: green mask, gold pads in a layout that differs front to back.
const PADS = {
  top: [[5, 24, 6, 3], [20, 15, 6, 6], [32, 5, 4, 8], [8, 6, 3, 3], [28, 24, 8, 2], [14, 3, 2, 2], [36, 18, 2, 6]],
  bottom: [[10, 10, 8, 3], [30, 24, 3, 3], [5, 3, 5, 5], [24, 8, 2, 10], [15, 22, 6, 4]],
}
const boardColour = (side, x, y) => {
  for (const [px, py, w, h] of PADS[side]) if (x >= px && x <= px + w && y >= py && y <= py + h) return [214, 178, 90]
  return [20, 92, 52]
}
/** Camera frame: a textured desk with the board seen through `cal` (board mm -> normalized image). */
function frame(side, corners, shift = { x: 0, y: 0 }) {
  const o = { minX: 0, maxX: 40, minY: 0, maxY: 30, w: 40, h: 30 }
  const moved = corners.map((p) => ({ x: p.x + shift.x / W, y: p.y + shift.y / H }))
  const Hinv = invertH(calibrationFromCorners(o, side, moved).H)
  const data = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const b = applyH(Hinv, { x: (x + 0.5) / W, y: (y + 0.5) / H })
      const inBoard = b.x >= 0 && b.x <= 40 && b.y >= 0 && b.y <= 30
      const desk = 128 + 18 * Math.sin(x * 0.7) * Math.cos(y * 0.5)
      const c = inBoard ? boardColour(side, b.x, b.y) : [desk, desk - 8, desk - 16]
      const j = (y * W + x) * 4
      ;[data[j], data[j + 1], data[j + 2], data[j + 3]] = [...c, 255]
    }
  return { width: W, height: H, data }
}
/** The board's render as the app draws it for a side (view px, top-left = that side's top-left). */
function render(side, w = 80, h = 60) {
  const o = { minX: 0, maxX: 40, minY: 0, maxY: 30 }
  const [tl, tr, , bl] = sideCorners(o, side)
  const gray = new Float32Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w
      const v = (y + 0.5) / h
      const bx = tl.x + (tr.x - tl.x) * u
      const by = tl.y + (bl.y - tl.y) * v
      const c = boardColour(side, bx, by)
      gray[y * w + x] = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]
    }
  return { gray, w, h }
}

const corners = [
  { x: 0.22, y: 0.2 },
  { x: 0.78, y: 0.16 },
  { x: 0.8, y: 0.82 },
  { x: 0.2, y: 0.78 },
]

describe('finding the board', () => {
  it('finds the four corners of a board seen at an angle', () => {
    const found = detectBoard(frame('top', corners))
    expect(found).not.toBeNull()
    found.quad.forEach((p, i) => expect(Math.hypot((p.x - corners[i].x) * W, (p.y - corners[i].y) * H)).toBeLessThan(6))
  })
  it('tells which way round and which side is up', () => {
    const quadPx = corners.map((p) => ({ x: p.x * W, y: p.y * H }))
    const refs = { top: render('top'), bottom: render('bottom') }
    const front = matchView(toGray(frame('top', corners)), W, H, quadPx, refs)
    expect(front).toMatchObject({ side: 'top', turn: 0 })
    expect(front.score).toBeGreaterThan(front.otherSide + 0.1)
    // The same board turned over: the back is up.
    const back = matchView(toGray(frame('bottom', corners)), W, H, quadPx, refs)
    expect(back).toMatchObject({ side: 'bottom', turn: 0 })
    // Turned a half turn on the desk: same side, turn 2.
    const turned = [corners[2], corners[3], corners[0], corners[1]]
    expect(matchView(toGray(frame('top', turned)), W, H, quadPx, refs)).toMatchObject({ side: 'top', turn: 2 })
  })
})

describe('following the board', () => {
  it('follows a nudge and reports it', () => {
    const a = toGray(frame('top', corners))
    const quadPx = corners.map((p) => ({ x: p.x * W, y: p.y * H }))
    const t = createTracker(a, W, H, quadPx)
    expect(t.patches.length).toBeGreaterThanOrEqual(6)
    const still = trackStep(t, a)
    expect(still.shift).toBeLessThan(0.5)
    const r = trackStep(t, toGray(frame('top', corners, { x: 6, y: -4 })))
    expect(r.affine).not.toBeNull()
    const p = { x: 160, y: 120 }
    const q = { x: r.affine[0] * p.x + r.affine[1] * p.y + r.affine[2], y: r.affine[3] * p.x + r.affine[4] * p.y + r.affine[5] }
    expect(q.x - p.x).toBeCloseTo(6, 0)
    expect(q.y - p.y).toBeCloseTo(-4, 0)
  })
  it('says when it has lost the board', () => {
    const a = toGray(frame('top', corners))
    const t = createTracker(a, W, H, corners.map((p) => ({ x: p.x * W, y: p.y * H })))
    const gone = new Float32Array(W * H).fill(120)
    expect(trackStep(t, gone).affine).toBeNull()
  })
})

describe('sharpening a found outline', () => {
  it('moves rough corners onto the board', async () => {
    const { refineQuad } = await import('../src/lib/vision/board.js')
    const gray = toGray(frame('top', corners))
    const truth = corners.map((p) => ({ x: p.x * W, y: p.y * H }))
    const rough = truth.map((p, i) => ({ x: p.x + [3, -2, 2, -3][i], y: p.y + [-2, 3, 2, -2][i] }))
    const r = refineQuad(gray, W, H, rough, render('top', 96, 72))
    const err = (q) => Math.max(...q.map((p, i) => Math.hypot(p.x - truth[i].x, p.y - truth[i].y)))
    expect(err(r.quad)).toBeLessThan(err(rough))
    expect(err(r.quad)).toBeLessThan(2.5)
  })
})
