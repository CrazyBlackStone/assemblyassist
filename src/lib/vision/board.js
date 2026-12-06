import { applyH, solveHomography, fitAffine } from './homography.js'

// Finding and following the board in the camera image, without AI. Works on small frames
// (about 320 px wide) taken from the live video:
//  - detectBoard: the board is the largest region that differs from the background around
//    the frame edge; its outline is reduced to four corners;
//  - matchView: which of the four turns (and which side, front or back) makes the camera
//    image look like the board's own render, compared by edges;
//  - tracker: small patches of the board followed from frame to frame, so the alignment
//    follows the board when it is nudged, and tells when it has lost it.
// Images: { width, height, data } with RGBA bytes (canvas ImageData), or gray Float32Array.

export function toGray({ width, height, data }) {
  const g = new Float32Array(width * height)
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]
  return g
}

// ---------------- board detection ----------------

function otsu(values) {
  const max = values.reduce((m, v) => Math.max(m, v), 0) || 1
  const bins = new Array(64).fill(0)
  for (const v of values) bins[Math.min(63, Math.floor((v / max) * 63))]++
  const total = values.length
  let sum = 0
  for (let i = 0; i < 64; i++) sum += i * bins[i]
  let sumB = 0
  let wB = 0
  let best = 0
  let threshold = 32
  for (let i = 0; i < 64; i++) {
    wB += bins[i]
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += i * bins[i]
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const between = wB * wF * (mB - mF) ** 2
    if (between > best) [best, threshold] = [between, i]
  }
  return ((threshold + 0.5) / 63) * max
}

export function convexHull(pts) {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y)
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower = []
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop()
    lower.push(q)
  }
  const upper = []
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop()
    upper.push(q)
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}

const triArea = (a, b, c) => Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2
export const polyArea = (q) => Math.abs(q.reduce((s, p, i) => s + p.x * q[(i + 1) % q.length].y - q[(i + 1) % q.length].x * p.y, 0)) / 2

/** Reduce a convex polygon to 4 corners, dropping the corner that loses the least area each time. */
export function toQuad(hull) {
  const q = [...hull]
  while (q.length > 4) {
    let k = 0
    let least = Infinity
    for (let i = 0; i < q.length; i++) {
      const a = triArea(q[(i - 1 + q.length) % q.length], q[i], q[(i + 1) % q.length])
      if (a < least) [least, k] = [a, i]
    }
    q.splice(k, 1)
  }
  return q
}

/** Corners in image order: top-left, top-right, bottom-right, bottom-left. */
export function orderCorners(q) {
  const cx = q.reduce((s, p) => s + p.x, 0) / q.length
  const cy = q.reduce((s, p) => s + p.y, 0) / q.length
  const sorted = [...q].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)) // clockwise on screen (y down)
  // Start at the corner nearest the top-left.
  let start = 0
  for (let i = 1; i < 4; i++) if (sorted[i].x + sorted[i].y < sorted[start].x + sorted[start].y) start = i
  return [0, 1, 2, 3].map((i) => sorted[(start + i) % 4])
}

/**
 * Find the board: returns { quad: [TL, TR, BR, BL] in normalized image coordinates, fill } or
 * null. `fill` is how much of the four-corner shape the found region fills (a board is ~1).
 */
export function detectBoard(img) {
  const { width: W, height: H, data } = img
  // Background colour: the median of a ring of pixels at the frame edge.
  const ring = []
  const m = Math.max(2, Math.round(Math.min(W, H) * 0.03))
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (x >= m && y >= m && x < W - m && y < H - m) continue
      const j = (y * W + x) * 4
      ring.push([data[j], data[j + 1], data[j + 2]])
    }
  const med = [0, 1, 2].map((c) => ring.map((r) => r[c]).sort((a, b) => a - b)[ring.length >> 1])
  // Compare colour (chromaticity) more than brightness: uneven light or a vignette changes how
  // bright the desk is, but hardly its hue, while a board's soldermask differs in hue.
  const chroma = (r, g, b) => {
    const s = r + g + b + 1
    return [r / s, g / s, s / 3]
  }
  const [mr, mg, mi] = chroma(...med)
  const dist = new Float32Array(W * H)
  for (let i = 0, j = 0; i < dist.length; i++, j += 4) {
    const [r, g, l] = chroma(data[j], data[j + 1], data[j + 2])
    dist[i] = 400 * Math.hypot(r - mr, g - mg) + 0.35 * Math.abs(l - mi)
  }
  const thr = Math.max(28, otsu(dist))
  let mask = new Uint8Array(W * H)
  for (let i = 0; i < mask.length; i++) mask[i] = dist[i] > thr ? 1 : 0
  // Close small gaps (dark parts and pads on the board), then drop specks.
  const morph = (src, keep) => {
    const out = new Uint8Array(src.length)
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        let n = 0
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) n += src[(y + dy) * W + x + dx]
        out[y * W + x] = keep(n, src[y * W + x]) ? 1 : 0
      }
    return out
  }
  mask = morph(mask, (n) => n >= 3) // dilate-ish
  mask = morph(mask, (n) => n >= 3) // and again (bridges components on the board)
  mask = morph(mask, (n) => n >= 7) // erode-ish: drop thin noise
  mask = morph(mask, (n) => n >= 9) // erode: cut thin links to similar background (a dark stripe)
  mask = morph(mask, (n, self) => n >= 2 || self) // and grow back
  // Largest connected region that is not the frame edge itself.
  const label = new Int32Array(W * H).fill(-1)
  let best = null
  const stack = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start] >= 0) continue
    const id = start
    let area = 0
    let edge = 0
    const pts = []
    stack.push(start)
    label[start] = id
    while (stack.length) {
      const i = stack.pop()
      const x = i % W
      const y = (i / W) | 0
      area++
      if (x === 1 || y === 1 || x === W - 2 || y === H - 2) edge++
      // Boundary pixels are enough for the outline.
      if (!mask[i - 1] || !mask[i + 1] || !mask[i - W] || !mask[i + W]) pts.push({ x, y })
      for (const n of [i - 1, i + 1, i - W, i + W]) if (n >= 0 && n < mask.length && mask[n] && label[n] < 0) (label[n] = id), stack.push(n)
    }
    if (area < W * H * 0.03 || area > W * H * 0.92) continue
    if (edge > 2 * (W + H) * 0.25) continue // mostly the frame edge: background, not a board
    if (!best || area > best.area) best = { area, pts }
  }
  if (!best) return null
  const quad = orderCorners(toQuad(convexHull(best.pts)))
  const fill = best.area / Math.max(1, polyArea(quad))
  if (fill < 0.7) return null
  return { quad: quad.map((p) => ({ x: (p.x + 0.5) / W, y: (p.y + 0.5) / H })), fill }
}

// ---------------- matching the board's render ----------------

export function gradient(gray, W, H) {
  const g = new Float32Array(W * H)
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x
      const gx = gray[i + 1] - gray[i - 1] + 0.5 * (gray[i - W + 1] - gray[i - W - 1] + gray[i + W + 1] - gray[i + W - 1])
      const gy = gray[i + W] - gray[i - W] + 0.5 * (gray[i + W - 1] - gray[i - W - 1] + gray[i + W + 1] - gray[i - W + 1])
      g[i] = Math.hypot(gx, gy)
    }
  return g
}

export function ncc(a, b) {
  const n = a.length
  let ma = 0
  let mb = 0
  for (let i = 0; i < n; i++) (ma += a[i]), (mb += b[i])
  ma /= n
  mb /= n
  let sab = 0
  let saa = 0
  let sbb = 0
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma
    const db = b[i] - mb
    sab += da * db
    saa += da * da
    sbb += db * db
  }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0
}

/** Sample `gray` (W×H) bilinearly at the image of each output pixel under H (output px -> image px). */
export function warp(gray, W, H, Hm, outW, outH) {
  const out = new Float32Array(outW * outH)
  for (let y = 0; y < outH; y++)
    for (let x = 0; x < outW; x++) {
      const p = applyH(Hm, { x: x + 0.5, y: y + 0.5 })
      const fx = p.x - 0.5
      const fy = p.y - 0.5
      const x0 = Math.floor(fx)
      const y0 = Math.floor(fy)
      if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) continue
      const ax = fx - x0
      const ay = fy - y0
      const i = y0 * W + x0
      out[y * outW + x] = gray[i] * (1 - ax) * (1 - ay) + gray[i + 1] * ax * (1 - ay) + gray[i + W] * (1 - ax) * ay + gray[i + W + 1] * ax * ay
    }
  return out
}

/**
 * Which way round is the board? For each reference render (front and back, each as the side is
 * seen from the camera) and each of the four turns, warp the camera image onto the render and
 * compare edges. quad: four corners in image px (any start). refs: { top, bottom }: { gray, w, h }.
 * Returns the best { side, turn, score } and the runner-up's score for the other side.
 */
export function matchView(gray, W, H, quad, refs) {
  const results = []
  for (const side of ['top', 'bottom']) {
    const ref = refs[side]
    if (!ref) continue
    const refEdge = gradient(ref.gray, ref.w, ref.h)
    const view = [
      { x: 0, y: 0 },
      { x: ref.w, y: 0 },
      { x: ref.w, y: ref.h },
      { x: 0, y: ref.h },
    ]
    for (let turn = 0; turn < 4; turn++) {
      const corners = [0, 1, 2, 3].map((i) => quad[(i + turn) % 4])
      const Hm = solveHomography(view, corners)
      if (!Hm) continue
      const w = warp(gray, W, H, Hm, ref.w, ref.h)
      results.push({ side, turn, score: ncc(gradient(w, ref.w, ref.h), refEdge) })
    }
  }
  results.sort((a, b) => b.score - a.score)
  const best = results[0] ?? null
  if (!best) return null
  const otherSide = results.find((r) => r.side !== best.side)
  const sameSideNext = results.find((r) => r !== best && r.side === best.side)
  return { ...best, otherSide: otherSide?.score ?? null, nextTurn: sameSideNext?.score ?? null }
}

/**
 * Nudge each corner (a pixel at a time) while the camera image, warped onto the render, matches
 * the render's edges better. Sharpens a found outline to about a pixel. quad: image px, in the
 * render's corner order (top-left of that side first).
 */
export function refineQuad(gray, W, H, quad, ref, { rounds = 6, steps = [8, 4, 2, 1] } = {}) {
  const refEdge = gradient(ref.gray, ref.w, ref.h)
  const view = [
    { x: 0, y: 0 },
    { x: ref.w, y: 0 },
    { x: ref.w, y: ref.h },
    { x: 0, y: ref.h },
  ]
  const score = (q) => {
    const Hm = solveHomography(view, q)
    return Hm ? ncc(gradient(warp(gray, W, H, Hm, ref.w, ref.h), ref.w, ref.h), refEdge) : -1
  }
  let best = quad.map((p) => ({ ...p }))
  let bestScore = score(best)
  const start = bestScore
  // Coarse to fine: big steps first (a corner pulled off by a shadow), then single pixels.
  for (const step of steps)
    for (let r = 0; r < rounds; r++) {
      let improved = false
      for (let i = 0; i < 4; i++)
        for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
          const q = best.map((p, k) => (k === i ? { x: p.x + dx, y: p.y + dy } : p))
          const s = score(q)
          if (s > bestScore + 1e-4) [best, bestScore, improved] = [q, s, true]
        }
      if (!improved) break
    }
  return { quad: best, score: bestScore, gain: bestScore - start }
}

// ---------------- following the board ----------------

const PATCH = 6 // patch half-size (13×13 px)
const SEARCH = 18 // how far a patch may move between two looks (px)

/** Pick up to `n` well-textured, spread-out patches inside the quad (image px). */
export function createTracker(gray, W, H, quad, n = 16) {
  const edge = gradient(gray, W, H)
  const inside = (x, y) => {
    // Inside a convex quad: same side of all four edges.
    let sign = 0
    for (let i = 0; i < 4; i++) {
      const a = quad[i]
      const b = quad[(i + 1) % 4]
      const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)
      if (c === 0) continue
      if (!sign) sign = Math.sign(c)
      else if (Math.sign(c) !== sign) return false
    }
    return true
  }
  const cands = []
  const step = 4
  const margin = PATCH + SEARCH + 1
  for (let y = margin; y < H - margin; y += step)
    for (let x = margin; x < W - margin; x += step) {
      if (!inside(x, y)) continue
      // Corner-like texture: strong edges in more than one direction around the point.
      let sx = 0
      let sy = 0
      let sxy = 0
      for (let dy = -PATCH; dy <= PATCH; dy += 2)
        for (let dx = -PATCH; dx <= PATCH; dx += 2) {
          const i = (y + dy) * W + x + dx
          const gx = gray[i + 1] - gray[i - 1]
          const gy = gray[i + W] - gray[i - W]
          sx += gx * gx
          sy += gy * gy
          sxy += gx * gy
        }
      const tr = sx + sy
      const det = sx * sy - sxy * sxy
      const minEig = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det))
      if (minEig > 50) cands.push({ x, y, s: minEig + edge[y * W + x] })
    }
  cands.sort((a, b) => b.s - a.s)
  const minDist = Math.max(10, Math.sqrt(polyArea(quad) / n) * 0.7)
  const picked = []
  for (const c of cands) {
    if (picked.every((p) => Math.hypot(p.x - c.x, p.y - c.y) >= minDist)) picked.push(c)
    if (picked.length >= n) break
  }
  const patches = picked.map((p) => ({ x: p.x, y: p.y, data: cut(gray, W, p.x, p.y) }))
  return { W, H, patches }
}

function cut(gray, W, cx, cy) {
  const s = 2 * PATCH + 1
  const out = new Float32Array(s * s)
  for (let dy = -PATCH; dy <= PATCH; dy++) for (let dx = -PATCH; dx <= PATCH; dx++) out[(dy + PATCH) * s + dx + PATCH] = gray[(cy + dy) * W + cx + dx]
  return out
}

/**
 * Where did the patches go? Returns { affine (reference px -> current px), inliers, total,
 * shift (largest move, px) } or { affine: null } when too few patches were found again
 * (hands over the board, or the board moved further than a patch can follow).
 */
export function trackStep(tracker, gray) {
  const { W, H, patches } = tracker
  const s = 2 * PATCH + 1
  const found = []
  const buf = new Float32Array(s * s)
  for (const p of patches) {
    let best = { score: -1 }
    const look = (x, y) => {
      if (x - PATCH < 1 || y - PATCH < 1 || x + PATCH > W - 2 || y + PATCH > H - 2) return
      for (let dy = -PATCH; dy <= PATCH; dy++) for (let dx = -PATCH; dx <= PATCH; dx++) buf[(dy + PATCH) * s + dx + PATCH] = gray[(y + dy) * W + x + dx]
      const score = ncc(buf, p.data)
      if (score > best.score) best = { x, y, score }
    }
    for (let dy = -SEARCH; dy <= SEARCH; dy += 2) for (let dx = -SEARCH; dx <= SEARCH; dx += 2) look(p.x + dx, p.y + dy)
    const c = best
    if (c.score < 0) continue
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) look(c.x + dx, c.y + dy)
    if (best.score > 0.8) found.push({ from: { x: p.x, y: p.y }, to: { x: best.x, y: best.y }, score: best.score })
  }
  if (found.length < 4) return { affine: null, inliers: found.length, total: patches.length }
  // Fit, drop the worst matches (a hand, a reflection), fit again.
  let use = found
  let A = null
  for (let round = 0; round < 3; round++) {
    A = fitAffine(
      use.map((f) => f.from),
      use.map((f) => f.to),
    )
    if (!A) break
    const err = (f) => Math.hypot(A[0] * f.from.x + A[1] * f.from.y + A[2] - f.to.x, A[3] * f.from.x + A[4] * f.from.y + A[5] - f.to.y)
    const keep = found.filter((f) => err(f) < 2)
    if (keep.length === use.length && round > 0) break
    if (keep.length < 4) {
      A = null
      break
    }
    use = keep
  }
  if (!A) return { affine: null, inliers: 0, total: patches.length }
  const shift = Math.max(...use.map((f) => Math.hypot(f.to.x - f.from.x, f.to.y - f.from.y)))
  return { affine: A, inliers: use.length, total: patches.length, shift }
}
