import { packageExtent, sizeInfo, chipCode } from '../bom/packages.js'

// Does a 3D model fit the part on this board? Checked by measurement only, no AI:
//  - chip size: a model named for one chip size (C_0603...) on a part of another size fails;
//  - alignment: when the model is not the part's own KiCad footprint model, it is turned and
//    moved so its footprint's pads land on the board's pads (pin names break the 180° tie);
//  - size: the placed model must be about the size of the part's body and pads.
// The reference is the best size the app has: the board's own pads (netlist or paste layer),
// the body from the assembly drawing or the footprint's fabrication outline. A size guessed
// only from the package name is not trusted over a KiCad model, so it is not checked against.

const ROTS = [0, 90, 180, 270]

function turn(pt, deg) {
  switch (deg) {
    case 90:
      return { x: -pt.y, y: pt.x }
    case 180:
      return { x: -pt.x, y: -pt.y }
    case 270:
      return { x: pt.y, y: -pt.x }
    default:
      return { x: pt.x, y: pt.y }
  }
}

/** A box turned by a multiple of 90° and moved. */
export function moveBox(b, rot = 0, dx = 0, dy = 0) {
  const pts = [turn({ x: b.minX, y: b.minY }, rot), turn({ x: b.maxX, y: b.maxY }, rot)]
  return {
    minX: Math.min(pts[0].x, pts[1].x) + dx,
    maxX: Math.max(pts[0].x, pts[1].x) + dx,
    minY: Math.min(pts[0].y, pts[1].y) + dy,
    maxY: Math.max(pts[0].y, pts[1].y) + dy,
    maxZ: b.maxZ,
  }
}

const centre = (pads) => {
  const e = packageExtent({ body: { w: 0, h: 0, cx: pads[0].x, cy: pads[0].y }, pads })
  return { x: e.cx, y: e.cy, w: e.w, h: e.h }
}
const named = (p) => p.pin != null && p.pin !== ''

/**
 * Best quarter turn and shift that lay `fpPads` (the model's footprint) onto `boardPads`.
 * Returns { rot, dx, dy, err (mean mm), pinsAgree (0..1 or null) } or null.
 */
export function alignPads(fpPads, boardPads) {
  if (!fpPads?.length || !boardPads?.length) return null
  const target = centre(boardPads)
  const withNames = boardPads.filter(named).length >= boardPads.length / 2 && fpPads.filter(named).length >= fpPads.length / 2
  let best = null
  for (const rot of ROTS) {
    const turned = fpPads.map((p) => ({ ...p, ...turn(p, rot) }))
    const c = centre(turned)
    const [dx, dy] = [target.x - c.x, target.y - c.y]
    let sum = 0
    let agree = 0
    let compared = 0
    for (const b of boardPads) {
      let near = null
      let d = Infinity
      for (const f of turned) {
        const dd = Math.hypot(f.x + dx - b.x, f.y + dy - b.y)
        if (dd < d) [d, near] = [dd, f]
      }
      sum += d
      if (withNames && named(b) && near && named(near)) {
        compared++
        if (String(near.pin).toUpperCase() === String(b.pin).toUpperCase()) agree++
      }
    }
    const err = sum / boardPads.length
    const pinsAgree = compared ? agree / compared : null
    // Pin names decide between turns that fit equally well (a symmetric land pattern).
    const score = err + (pinsAgree == null ? 0 : (1 - pinsAgree) * Math.max(0.3, Math.min(target.w, target.h) * 0.25))
    if (!best || score < best.score - 1e-6) best = { rot, dx, dy, err, pinsAgree, score }
  }
  return best
}

const fmt = (n) => (Math.round(n * 10) / 10).toFixed(1)
const dims = (w, h) => `${fmt(w)} × ${fmt(h)} mm`

/**
 * Check one model against one part.
 * @param box   the model's box in the part frame after its footprint's transform (mm)
 * @param g     packageGeometry(part)
 * @param opts  { native: the part's own KiCad footprint model, fpPads: that model's footprint pads, modelName }
 * @returns { ok, adjust: { rot, dx, dy }, reason, model: [w, h], body: [w, h] }
 */
export function fitModel(box, part, g, { native = false, fpPads = null, modelName = '' } = {}) {
  const pads = packageExtent({ ...g, body: { w: 0, h: 0, cx: g.pads[0]?.x ?? 0, cy: g.pads[0]?.y ?? 0 } })
  const body = g.body
  const strong = Boolean(g.real || g.fromFootprint || g.bodySource)
  // A body measured from the design (assembly drawing, footprint outline), not guessed.
  const measuredBody = Boolean(g.bodySource)
  const out = (ok, reason, adjust = { rot: 0, dx: 0, dy: 0 }, b = box) => ({ ok, reason, adjust, model: [b.maxX - b.minX, b.maxY - b.minY], body: [body.w, body.h] })

  // 1. Chip size by name: a 0603 model is wrong for a 0402 part, whatever else fits.
  const partCode = sizeInfo(part, g).family === 'chip' ? sizeInfo(part, g).code : null
  const modelCode = chipCode(String(modelName).split('/').pop() ?? '')
  if (partCode && modelCode && partCode !== modelCode) return out(false, `The model is a ${modelCode} part; this part is ${partCode}.`)

  // The part's own KiCad model on a KiCad board: same origin and orientation by definition.
  if (native && !g.real && !g.bodySource) return out(true, 'KiCad model of this footprint.')
  if (!strong) return out(true, 'No measured size to check against; using the model as named.')

  // 2. Alignment: footprint pads onto the board's pads, else the model's box onto the body.
  let adjust = { rot: 0, dx: 0, dy: 0 }
  if (!native) {
    // Only measured pads (the board's or the footprint file's) can line a model up; pads guessed
    // from a name could turn it the wrong way.
    const a = fpPads?.length && g.pads.length && (g.real || g.fromFootprint) ? alignPads(fpPads, g.pads) : null
    const tol = Math.max(0.3, Math.min(pads.w, pads.h) * 0.15)
    if (a && a.err <= tol) adjust = { rot: a.rot, dx: a.dx, dy: a.dy }
    else if (a && !measuredBody) return out(false, `Its footprint's pads don't line up with this part's pads (off by ${fmt(a.err)} mm on average).`)
    else if (a) {
      // Another variant of the package (an ESP32-S3-WROOM-1 on an ESP32-WROOM-32 model): the pads
      // differ, but the body was measured from the design. Keep the turn that fits the pads best
      // (it puts the antenna or tab at the right end) and centre the model on the body.
      const turned = moveBox(box, a.rot)
      adjust = { rot: a.rot, dx: body.cx - (turned.minX + turned.maxX) / 2, dy: body.cy - (turned.minY + turned.maxY) / 2, byOutline: true }
    } else {
      // No footprint pads: pick the quarter turn whose shape matches the body, then centre it.
      const same = Math.abs(Math.log((box.maxX - box.minX) / (box.maxY - box.minY) / (body.w / body.h)))
      const swapped = Math.abs(Math.log((box.maxY - box.minY) / (box.maxX - box.minX) / (body.w / body.h)))
      const rot = swapped + 0.15 < same ? 90 : 0
      const turned = moveBox(box, rot)
      adjust = { rot, dx: body.cx - (turned.minX + turned.maxX) / 2, dy: body.cy - (turned.minY + turned.maxY) / 2 }
    }
  }
  const placed = moveBox(box, adjust.rot, adjust.dx, adjust.dy)
  const [mw, mh] = [placed.maxX - placed.minX, placed.maxY - placed.minY]

  // 3. Size: not much smaller than the body or the pads, not much bigger than both.
  const tall = g.tht || ['header', 'connector', 'usb', 'switch', 'elec', 'radial'].includes(g.style)
  for (const [m, b, p, axis] of [[mw, body.w, pads.w, 'long'], [mh, body.h, pads.h, 'short']]) {
    const low = 0.6 * Math.min(b, p)
    const high = (tall ? 2.5 : 1.5) * Math.max(b, p) + 0.6
    if (m < low || m > high) return out(false, `The model is ${dims(mw, mh)}; the part is ${dims(body.w, body.h)} with pads over ${dims(pads.w, pads.h)} (${axis === 'long' ? 'length' : 'width'} doesn't fit).`, adjust, placed)
    // Lined up by outline only: then the outline itself must match the body closely.
    if (adjust.byOutline && Math.abs(m - b) > 0.15 * b + 0.5) return out(false, `Its pads differ from this part's and its outline (${dims(mw, mh)}) isn't the body's (${dims(body.w, body.h)}).`, adjust, placed)
  }
  // The model must sit over the part, not beside it.
  const off = Math.hypot((placed.minX + placed.maxX) / 2 - body.cx, (placed.minY + placed.maxY) / 2 - body.cy)
  if (off > Math.max(0.5, 0.35 * Math.max(body.w, body.h))) return out(false, `The model sits ${fmt(off)} mm off the part's centre.`, adjust, placed)
  if (adjust.byOutline) return out(true, `Same outline; its pads differ a little, so it is lined up by the body${adjust.rot ? ` (turned ${adjust.rot}°)` : ''}.`, adjust, placed)
  return out(true, adjust.rot || Math.hypot(adjust.dx, adjust.dy) > 0.05 ? `Fits after ${adjust.rot ? `turning ${adjust.rot}° and ` : ''}centring on the pads.` : 'Fits the pads and body.', adjust, placed)
}
