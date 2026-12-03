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
 * @param opts  { native: the part's own KiCad footprint model, fpPads: that model's footprint pads, modelName,
 *                edge: the nearest board edge from the part, a unit vector in the part's frame }
 * @returns { ok, adjust: { rot, dx, dy }, reason, model: [w, h], body: [w, h] }
 */
export function fitModel(box, part, g, { native = false, fpPads = null, modelName = '', edge = null } = {}) {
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
  const conn = ['usb', 'connector', 'fpc'].includes(g.style)
  if (!native) {
    // Pads read from the paste layer have no holes (a USB port's shell tabs are missing): compare
    // them with the footprint's surface pads only.
    if (fpPads?.length && g.pads.length && !g.pads.some((p) => p.drill) && fpPads.some((p) => !p.drill)) fpPads = fpPads.filter((p) => !p.drill)
    // Only measured pads (the board's or the footprint file's) can line a model up; pads guessed
    // from a name could turn it the wrong way.
    const a = fpPads?.length && g.pads.length && (g.real || g.fromFootprint) ? alignPads(fpPads, g.pads) : null
    // Connectors from different makers share a land pattern only roughly; with a measured body
    // the outline lines them up better, so the pads must then match closely.
    const tol = Math.max(conn && !measuredBody ? 0.5 : 0.3, Math.min(pads.w, pads.h) * 0.15)
    if (a && a.err <= tol) adjust = { rot: a.rot, dx: a.dx, dy: a.dy, byPads: true }
    else if (a && !measuredBody && g.style === 'usb' && edge) {
      // A port from another maker on a board known only from its Gerbers: its pads differ and its
      // body wasn't measured, but ports sit at the board edge. Centre it on the pads and turn it
      // so the part of the model past its pads (the opening) faces the nearest edge.
      const fpC = centre(fpPads)
      const has = { x: (box.minX + box.maxX) / 2 - fpC.x, y: (box.minY + box.maxY) / 2 - fpC.y }
      let rot = a.rot
      if (Math.hypot(has.x, has.y) > 0.5) {
        let best = -Infinity
        for (const r of ROTS) {
          const v = turn(has, r)
          const dot = (v.x * edge.x + v.y * edge.y) / Math.hypot(v.x, v.y)
          if (dot > best + 1e-6) [best, rot] = [dot, r]
        }
      }
      const bc = centre(g.pads)
      const tc = turn(fpC, rot)
      adjust = { rot, dx: bc.x - tc.x, dy: bc.y - tc.y, byPads: true, byEdge: true }
    } else if (a && !measuredBody) return out(false, `Its footprint's pads don't line up with this part's pads (off by ${fmt(a.err)} mm on average).`)
    else if (a) {
      // Another variant of the package (an ESP32-S3-WROOM-1 on an ESP32-WROOM-32 model, one
      // maker's USB-C for another's): the pads differ, but the body was measured from the design.
      // Turn it so it overhangs its pads the way the real body does (a connector's mouth at the
      // board edge); otherwise keep the turn that fits the pads best. Then centre it on the body.
      let rot = a.rot
      const fpC = centre(fpPads)
      const bc = centre(g.pads)
      const want = { x: body.cx - bc.x, y: body.cy - bc.y }
      const has = { x: (box.minX + box.maxX) / 2 - fpC.x, y: (box.minY + box.maxY) / 2 - fpC.y }
      if (Math.hypot(want.x, want.y) > 0.5 && Math.hypot(has.x, has.y) > 0.5) {
        let best = -Infinity
        for (const r of ROTS) {
          const v = turn(has, r)
          const dot = (v.x * want.x + v.y * want.y) / (Math.hypot(v.x, v.y) * Math.hypot(want.x, want.y))
          if (dot > best + 1e-6) [best, rot] = [dot, r]
        }
      }
      const turned = moveBox(box, rot)
      adjust = { rot, dx: body.cx - (turned.minX + turned.maxX) / 2, dy: body.cy - (turned.minY + turned.maxY) / 2, byOutline: true }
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
  // A connector whose footprint pads match the board's (or its own KiCad model): its body was only
  // guessed from the pad field, and a port overhangs its pads by far (a USB-C shell is 7 mm deep
  // over a 1 mm pad row).
  const padsDecide = (adjust.byPads || native) && conn && !measuredBody
  for (const [m, b, p, axis] of [[mw, body.w, pads.w, 'long'], [mh, body.h, pads.h, 'short']]) {
    const low = 0.6 * Math.min(b, p)
    const high = padsDecide ? Infinity : (tall ? 2.5 : 1.5) * Math.max(b, p) + 0.6
    if (m < low || m > high) return out(false, `The model is ${dims(mw, mh)}; the part is ${dims(body.w, body.h)} with pads over ${dims(pads.w, pads.h)} (${axis === 'long' ? 'length' : 'width'} doesn't fit).`, adjust, placed)
    // Lined up by outline only: then the outline itself must match the body closely.
    // Connectors vary more between makers (flanges, mid-mount): allow them more.
    const slack = ['usb', 'connector', 'fpc'].includes(g.style) ? 0.3 : 0.15
    if (adjust.byOutline && Math.abs(m - b) > slack * b + 0.5) return out(false, `Its pads differ from this part's and its outline (${dims(mw, mh)}) isn't the body's (${dims(body.w, body.h)}).`, adjust, placed)
  }
  // The model must sit over the part, not beside it (a port lined up by its pads overhangs them).
  const off = Math.hypot((placed.minX + placed.maxX) / 2 - body.cx, (placed.minY + placed.maxY) / 2 - body.cy)
  if (!padsDecide && off > Math.max(0.5, 0.35 * Math.max(body.w, body.h))) return out(false, `The model sits ${fmt(off)} mm off the part's centre.`, adjust, placed)
  if (adjust.byEdge) return out(true, `Another maker's land pattern: centred on its pads, the opening toward the board edge${adjust.rot ? ` (turned ${adjust.rot}°)` : ''}.`, adjust, placed)
  if (adjust.byOutline) return out(true, `Same outline; its pads differ a little, so it is lined up by the body${adjust.rot ? ` (turned ${adjust.rot}°)` : ''}.`, adjust, placed)
  return out(true, adjust.rot || Math.hypot(adjust.dx, adjust.dy) > 0.05 ? `Fits after ${adjust.rot ? `turning ${adjust.rot}° and ` : ''}centring on the pads.` : 'Fits the pads and body.', adjust, placed)
}
