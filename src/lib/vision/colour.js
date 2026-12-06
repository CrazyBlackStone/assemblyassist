import { convexHull, toQuad, orderCorners, polyArea } from './board.js'

// Finding and following the board by its colour: a circuit board is (nearly always) green
// soldermask, and a bench rarely is. Each look:
//  1. the pixels of the board's colour (green to start with; the exact shade is learned from
//     inside the lined-up outline, and kept up to date as the light changes);
//  2. small gaps closed and holes filled (parts, pads, silkscreen, glare on the board), so
//     only the board's outer edge is left;
//  3. the region over the board (the one overlapping the last outline most);
//  4. a straight line fitted to each of the board's four edges, ignoring points that don't
//     lie on it (a hand or tweezers over an edge leaves a notch, a rounded corner bends away),
//     and the corners where neighbouring lines meet. An edge that can't be seen (a hand along
//     all of it, or out of the picture) is placed from the other three.
// Works on small frames (about 320 px wide): { width, height, data } RGBA (canvas ImageData).
// Corners are in image px, in the order of the previous outline (or top-left first,
// clockwise on screen, when there is none).

/** Soldermask green: any shade from yellow-green to teal, not too grey or dark. */
export const GREEN = { hue: 140, tol: 45, minSat: 0.2, minVal: 0.08 }

const hueDist = (a, b) => {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

/** Hue (degrees), saturation and value (0..1) of one RGB pixel. */
export function hsv(r, g, b) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, max ? d / max : 0, max / 255]
}

/** 1 where a pixel is the board's colour. */
export function colourMask(img, colour) {
  const { width: W, height: H, data } = img
  const m = new Uint8Array(W * H)
  const { hue, tol, minSat, minVal } = colour
  for (let i = 0, j = 0; i < m.length; i++, j += 4) {
    const r = data[j]
    const g = data[j + 1]
    const b = data[j + 2]
    const max = r > g ? (r > b ? r : b) : g > b ? g : b
    if (max < minVal * 255) continue
    const min = r < g ? (r < b ? r : b) : g < b ? g : b
    const d = max - min
    if (!d || d < minSat * max) continue
    let h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    h *= 60
    m[i] = hueDist(h, hue) <= tol ? 1 : 0
  }
  return m
}

const centroid = (q) => ({ x: q.reduce((s, p) => s + p.x, 0) / q.length, y: q.reduce((s, p) => s + p.y, 0) / q.length })
const scaleQuad = (q, k) => {
  const c = centroid(q)
  return q.map((p) => ({ x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k }))
}

/** Is (x, y) inside the convex quad? */
export function insideQuad(q, x, y) {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = q[i]
    const b = q[(i + 1) % 4]
    const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)
    if (c === 0) continue
    if (!sign) sign = Math.sign(c)
    else if (Math.sign(c) !== sign) return false
  }
  return true
}

/** Visit the pixel centres inside a quad: fn(x, y, i). */
function eachInside(q, W, H, fn) {
  const x0 = Math.max(0, Math.floor(Math.min(...q.map((p) => p.x))))
  const x1 = Math.min(W - 1, Math.ceil(Math.max(...q.map((p) => p.x))))
  const y0 = Math.max(0, Math.floor(Math.min(...q.map((p) => p.y))))
  const y1 = Math.min(H - 1, Math.ceil(Math.max(...q.map((p) => p.y))))
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (insideQuad(q, x + 0.5, y + 0.5)) fn(x, y, y * W + x)
}

/**
 * The board's own colour, from inside its outline (quad, image px): the most common hue among
 * coloured pixels, and how saturated and bright the board is. Null when the board isn't one
 * clear colour (a black or white board): then it can't be followed by its colour.
 */
export function learnColour(img, quad) {
  const { width: W, data } = img
  const hues = []
  let total = 0
  eachInside(scaleQuad(quad, 0.8), W, img.height, (x, y, i) => {
    total++
    const j = i * 4
    const [h, s, v] = hsv(data[j], data[j + 1], data[j + 2])
    if (s >= 0.15 && v >= 0.06) hues.push([h, s, v])
  })
  if (total < 50 || !hues.length) return null
  const bins = new Array(36).fill(0)
  for (const [h] of hues) bins[Math.floor(h / 10) % 36]++
  let peak = 0
  for (let i = 0; i < 36; i++) if (bins[i] + bins[(i + 35) % 36] + bins[(i + 1) % 36] > bins[peak] + bins[(peak + 35) % 36] + bins[(peak + 1) % 36]) peak = i
  const centre = peak * 10 + 5
  const near = hues.filter(([h]) => hueDist(h, centre) <= 25)
  if (near.length / total < 0.35) return null
  // Circular mean of the hues near the peak.
  let sx = 0
  let sy = 0
  for (const [h] of near) (sx += Math.cos((h * Math.PI) / 180)), (sy += Math.sin((h * Math.PI) / 180))
  const hue = ((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360
  const sats = near.map((n) => n[1]).sort((a, b) => a - b)
  const vals = near.map((n) => n[2]).sort((a, b) => a - b)
  const medSat = sats[sats.length >> 1]
  const lowVal = vals[Math.floor(vals.length * 0.1)]
  return { hue: Math.round(hue * 10) / 10, tol: 30, minSat: Math.max(0.1, medSat * 0.45), minVal: Math.max(0.03, lowVal * 0.35), share: near.length / total }
}

/** Ease a learned colour towards a new reading (the light changes slowly). */
export function blendColour(a, b, k = 0.2) {
  if (!a) return b
  if (!b) return a
  const d = ((b.hue - a.hue + 540) % 360) - 180
  // A very different reading is something over the board (a hand), not the light changing.
  if (Math.abs(d) > 20) return a
  return { ...a, hue: (a.hue + k * d + 360) % 360, minSat: a.minSat + k * (b.minSat - a.minSat), minVal: a.minVal + k * (b.minVal - a.minVal) }
}

// ---------- mask clean-up ----------

function dilate(m, W, H) {
  const t = new Uint8Array(m.length)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x
      t[i] = m[i] | (x > 0 ? m[i - 1] : 0) | (x < W - 1 ? m[i + 1] : 0)
    }
  const o = new Uint8Array(m.length)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x
      o[i] = t[i] | (y > 0 ? t[i - W] : 0) | (y < H - 1 ? t[i + W] : 0)
    }
  return o
}
function erode(m, W, H) {
  const t = new Uint8Array(m.length)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x
      t[i] = m[i] & (x > 0 ? m[i - 1] : 1) & (x < W - 1 ? m[i + 1] : 1)
    }
  const o = new Uint8Array(m.length)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x
      o[i] = t[i] & (y > 0 ? t[i - W] : 1) & (y < H - 1 ? t[i + W] : 1)
    }
  return o
}
const times = (f, m, W, H, n) => {
  for (let k = 0; k < n; k++) m = f(m, W, H)
  return m
}

/** Fill every hole: what can't be reached from the frame edge without crossing the board. */
function fillHoles(m, W, H) {
  const out = new Uint8Array(m.length)
  const stack = []
  const push = (i) => {
    if (!m[i] && !out[i]) (out[i] = 1), stack.push(i)
  }
  for (let x = 0; x < W; x++) push(x), push((H - 1) * W + x)
  for (let y = 0; y < H; y++) push(y * W), push(y * W + W - 1)
  while (stack.length) {
    const i = stack.pop()
    const x = i % W
    if (x > 0) push(i - 1)
    if (x < W - 1) push(i + 1)
    if (i >= W) push(i - W)
    if (i < (H - 1) * W) push(i + W)
  }
  for (let i = 0; i < out.length; i++) out[i] = out[i] ? 0 : 1
  return out
}

/** The board's colour, cleaned: gaps closed, holes filled, thin links (a green wire) cut. */
export function boardMask(img, colour) {
  const { width: W, height: H } = img
  let m = colourMask(img, colour)
  m = times(erode, times(dilate, m, W, H, 2), W, H, 2)
  m = fillHoles(m, W, H)
  m = times(dilate, times(erode, m, W, H, 2), W, H, 2)
  return m
}

/** Connected regions: [{ area, pixels: Int32Array-ish list }], biggest first. */
function regions(m, W, H, minArea) {
  const label = new Int32Array(m.length).fill(-1)
  const out = []
  const stack = []
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || label[s] >= 0) continue
    const id = out.length
    const pixels = []
    label[s] = id
    stack.push(s)
    while (stack.length) {
      const i = stack.pop()
      pixels.push(i)
      const x = i % W
      for (const n of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) if (n >= 0 && n < m.length && m[n] && label[n] < 0) (label[n] = id), stack.push(n)
    }
    out.push({ id, area: pixels.length, pixels })
  }
  return { label, list: out.filter((r) => r.area >= minArea).sort((a, b) => b.area - a.area) }
}

// ---------- lines ----------

let seed = 1
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)

/** Total least squares line through points: { x, y (a point), dx, dy (unit direction) }. */
function fitLine(pts) {
  const n = pts.length
  const mx = pts.reduce((s, p) => s + p.x, 0) / n
  const my = pts.reduce((s, p) => s + p.y, 0) / n
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const p of pts) {
    const dx = p.x - mx
    const dy = p.y - my
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  return { x: mx, y: my, dx: Math.cos(a), dy: Math.sin(a) }
}
const lineDist = (L, p) => Math.abs((p.x - L.x) * L.dy - (p.y - L.y) * L.dx)

function intersect(a, b) {
  const den = a.dx * b.dy - a.dy * b.dx
  if (Math.abs(den) < 1e-6) return null
  const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / den
  return { x: a.x + t * a.dx, y: a.y + t * a.dy }
}

/**
 * The line along one edge of the board (from corner a to corner b, roughly), from the region's
 * edge points near it. Null when too little of the edge can be seen.
 */
function fitSide(pts, a, b, inside) {
  const len = Math.hypot(b.x - a.x, b.y - a.y)
  if (len < 10) return null
  const ux = (b.x - a.x) / len
  const uy = (b.y - a.y) / len
  const band = Math.max(3, len * 0.07)
  const near = pts.filter((p) => {
    const t = (p.x - a.x) * ux + (p.y - a.y) * uy
    return t > -0.05 * len && t < 1.05 * len && Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux) <= band
  })
  const need = Math.max(8, len * 0.2)
  if (near.length < need) return null
  // RANSAC: the line through two edge points that most others lie on. The board's edge is
  // its outermost line: a line along a hand's outline (a notch in the board) has board beyond
  // it, so points outside a line count heavily against it.
  seed = 7
  let best = null
  for (let k = 0; k < 120; k++) {
    const p = near[Math.floor(rand() * near.length)]
    const q = near[Math.floor(rand() * near.length)]
    const d = Math.hypot(q.x - p.x, q.y - p.y)
    if (d < len * 0.15) continue
    const L = { x: p.x, y: p.y, dx: (q.x - p.x) / d, dy: (q.y - p.y) / d }
    const inward = Math.sign((inside.x - L.x) * L.dy - (inside.y - L.y) * L.dx)
    let n = 0
    let beyond = 0
    for (const r of near) {
      const sd = (r.x - L.x) * L.dy - (r.y - L.y) * L.dx
      if (Math.abs(sd) < 1.2) n++
      else if (sd * inward < -1.5) beyond++
    }
    const score = n - 3 * beyond
    if (!best || score > best.score) best = { L, n, score }
  }
  if (!best || best.n < need || best.score < need) return null
  const inl = near.filter((r) => lineDist(best.L, r) < 1.2)
  // The points must spread along the edge, not bunch up in one place.
  const ts = inl.map((p) => (p.x - a.x) * ux + (p.y - a.y) * uy)
  if (Math.max(...ts) - Math.min(...ts) < len * 0.3) return null
  const L = fitLine(inl)
  // Edge pixels' centres are half a pixel inside the board: move the line out to the edge.
  const nx = -L.dy
  const ny = L.dx
  const out = (inside.x - L.x) * nx + (inside.y - L.y) * ny > 0 ? -0.5 : 0.5
  return { ...L, x: L.x + nx * out, y: L.y + ny * out, n: inl.length, density: inl.length / len }
}

const sideLengths = (q) => [0, 1, 2, 3].map((i) => Math.hypot(q[(i + 1) % 4].x - q[i].x, q[(i + 1) % 4].y - q[i].y))

/**
 * A board doesn't change shape between two looks: when one of the four lines makes the board's
 * sides much longer or shorter than last time (allowing for it coming nearer or going further
 * as a whole), that line was fitted to something else (a forearm laid along the edge). An edge
 * sets the lengths of its two neighbours. Returns the index of the edge to drop, or -1.
 */
function oddSide(quad, prev, lines) {
  const a = sideLengths(quad)
  const b = sideLengths(prev)
  const ratio = a.map((v, i) => v / Math.max(1, b[i]))
  const k = [...ratio].sort((x, y) => x - y)
  const scale = (k[1] + k[2]) / 2
  const dev = ratio.map((r) => Math.abs(r - scale) / scale)
  if (Math.max(...dev) < 0.035) return -1
  let worst = -1
  let score = -1
  for (let j = 0; j < 4; j++) {
    const s = dev[(j + 3) % 4] + dev[(j + 1) % 4] - 0.01 * lines[j].density
    if (s > score) [score, worst] = [s, j]
  }
  return worst
}

/** Put q's corners in the order of `prev` (the same corner first), however the board turned a little. */
export function matchOrder(q, prev) {
  let best = null
  for (const dir of [1, -1])
    for (let r = 0; r < 4; r++) {
      const c = [0, 1, 2, 3].map((i) => q[(((r + dir * i) % 4) + 4) % 4])
      const cost = c.reduce((s, p, i) => s + Math.hypot(p.x - prev[i].x, p.y - prev[i].y), 0)
      if (!best || cost < best.cost) best = { c, cost }
    }
  return best.c
}

const isConvex = (q) => {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = q[i]
    const b = q[(i + 1) % 4]
    const c = q[(i + 2) % 4]
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (!z) return false
    if (!sign) sign = Math.sign(z)
    else if (Math.sign(z) !== sign) return false
  }
  return true
}

/**
 * Find the board's four corners by its colour. `prev` (image px) is the last outline, if any:
 * the region over it is followed, and the corners come back in its order. With `sameShape`,
 * `prev` is also the board's true shape (it came from the board's own edges): an edge that
 * would change that shape is dropped, and one hidden edge is placed from the other three.
 * Returns { ok: true, quad, fill, seen (edges fitted, of 4) } or { ok: false, reason }:
 *  'none' (no region of the board's colour), 'background' (the bench is the same colour),
 *  'edges' (too little of the board's edge visible), 'shape' (not a board shape).
 */
export function findByColour(img, colour = GREEN, prev = null, { sameShape = true } = {}) {
  const { width: W, height: H } = img
  const m = boardMask(img, colour)
  const { label, list } = regions(m, W, H, W * H * 0.015)
  if (!list.length) return { ok: false, reason: 'none' }
  // The region over the last outline (most of its pixels inside it), else the biggest.
  let reg = list[0]
  if (prev) {
    let bestIn = -1
    for (const r of list) {
      let n = 0
      for (let k = 0; k < r.pixels.length; k += 3) {
        const i = r.pixels[k]
        if (insideQuad(prev, (i % W) + 0.5, Math.floor(i / W) + 0.5)) n++
      }
      if (n > bestIn) [bestIn, reg] = [n, r]
    }
  }
  if (reg.area > W * H * 0.95) return { ok: false, reason: 'background' }
  // Its outer edge (holes were filled), apart from where it runs along the frame's edge.
  const edge = []
  const all = []
  for (const i of reg.pixels) {
    const x = i % W
    const y = (i / W) | 0
    const onFrame = x === 0 || y === 0 || x === W - 1 || y === H - 1
    if (!onFrame && label[i - 1] === reg.id && label[i + 1] === reg.id && label[i - W] === reg.id && label[i + W] === reg.id) continue
    const p = { x: x + 0.5, y: y + 0.5 }
    all.push(p)
    if (!onFrame && x > 1 && y > 1 && x < W - 2 && y < H - 2) edge.push(p)
  }
  let rough = orderCorners(toQuad(convexHull(all)))
  if (rough.length < 4) return { ok: false, reason: 'shape' }
  if (prev) rough = matchOrder(rough, prev)
  const mid = centroid(rough)
  const lines = [0, 1, 2, 3].map((i) => fitSide(edge, rough[i], rough[(i + 1) % 4], mid))
  let quad = null
  if (lines.every(Boolean)) {
    quad = [0, 1, 2, 3].map((i) => intersect(lines[(i + 3) % 4], lines[i]))
    const odd = prev && sameShape && quad.every(Boolean) ? oddSide(quad, prev, lines) : -1
    if (odd >= 0) lines[odd] = null
  }
  const seen = lines.filter(Boolean).length
  if (seen === 4) quad = [0, 1, 2, 3].map((i) => intersect(lines[(i + 3) % 4], lines[i]))
  else if (seen === 3 && prev && sameShape) {
    // One edge hidden (a hand along it, or out of the picture): its two corners lie on the
    // neighbouring edges, as far along them as before (scaled like the opposite edge).
    const j = lines.findIndex((l) => !l)
    const c = [0, 1, 2, 3].map((i) => (i === j || i === (j + 1) % 4 ? null : intersect(lines[(i + 3) % 4], lines[i])))
    const o1 = (j + 2) % 4
    const o2 = (j + 3) % 4
    if (c[o1] && c[o2]) {
      const dPrev = (a, b) => Math.hypot(prev[a].x - prev[b].x, prev[a].y - prev[b].y)
      const k = Math.hypot(c[o1].x - c[o2].x, c[o1].y - c[o2].y) / Math.max(1, dPrev(o1, o2))
      const along = (from, line, to) => {
        // From corner `from` along `line`, in the direction the old outline went, to corner `to`.
        const want = { x: prev[to].x - prev[from].x, y: prev[to].y - prev[from].y }
        const s = Math.sign(want.x * line.dx + want.y * line.dy) || 1
        const d = dPrev(from, to) * k
        return { x: c[from].x + s * d * line.dx, y: c[from].y + s * d * line.dy }
      }
      c[j] = along(o2, lines[(j + 3) % 4], j)
      c[(j + 1) % 4] = along(o1, lines[(j + 1) % 4], (j + 1) % 4)
      quad = c
    }
  }
  if (!quad || quad.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return { ok: false, reason: 'edges' }
  if (!isConvex(quad) || quad.some((p) => p.x < -0.25 * W || p.x > 1.25 * W || p.y < -0.25 * H || p.y > 1.25 * H)) return { ok: false, reason: 'shape' }
  const area = polyArea(quad)
  const fill = reg.area / Math.max(1, area)
  if (fill < 0.5 || fill > 1.2) return { ok: false, reason: 'shape' }
  // The bench right around the board must not be the board's colour too.
  const raw = colourMask(img, colour)
  let ring = 0
  let ringN = 0
  const outer = scaleQuad(quad, 1.15)
  eachInside(outer, W, H, (x, y, i) => {
    if (insideQuad(scaleQuad(quad, 1.03), x + 0.5, y + 0.5)) return
    ringN++
    ring += raw[i]
  })
  if (ringN > 20 && ring / ringN > 0.4) return { ok: false, reason: 'background' }
  return { ok: true, quad, fill, seen }
}

/**
 * Can the board be told from the bench by its colour, given its outline (image px)? Most of
 * the board is that colour, and little of the bench around it is.
 */
export function colourSeparates(img, quad, colour) {
  const { width: W, height: H } = img
  const raw = colourMask(img, colour)
  let inside = 0
  let insideN = 0
  eachInside(scaleQuad(quad, 0.85), W, H, (x, y, i) => {
    insideN++
    inside += raw[i]
  })
  let ring = 0
  let ringN = 0
  const big = scaleQuad(quad, 1.25)
  eachInside(big, W, H, (x, y, i) => {
    if (insideQuad(scaleQuad(quad, 1.05), x + 0.5, y + 0.5)) return
    ringN++
    ring += raw[i]
  })
  return insideN > 50 && inside / insideN > 0.4 && (ringN < 20 || ring / ringN < 0.25)
}
