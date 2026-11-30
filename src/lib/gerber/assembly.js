import { packageGeometry, packageExtent, toBoard, toLocal } from '../bom/packages.js'
import { sanitizeGerber } from './render.js'

// Part bodies from the assembly drawing (Allegro ASSEMBLY_TOP/BOTTOM, KiCad F.Fab/B.Fab, Altium
// assembly layers). The drawing outlines each part's real body, so the 3D view and close-up can
// size a part from the design itself instead of guessing from its pads or name. No AI: the
// outlines are matched to parts by where they sit relative to each part's pads.

const KEY = (x, y) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`

/** Points along a plotted segment (arcs sampled), in Gerber units. */
function segmentPoints(s) {
  if (s.type !== 'arc' || !s.center) return [s.start, s.end]
  const [cx, cy] = s.center
  const a0 = s.start[2] ?? Math.atan2(s.start[1] - cy, s.start[0] - cx)
  const a1 = s.end[2] ?? Math.atan2(s.end[1] - cy, s.end[0] - cx)
  const r = s.radius ?? Math.hypot(s.start[0] - cx, s.start[1] - cy)
  const pts = []
  for (let i = 0; i <= 16; i++) {
    const a = a0 + ((a1 - a0) * i) / 16
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
  }
  return pts
}

/**
 * Closed outlines on one plotted layer: strokes joined end to end into loops, plus filled
 * regions. Text is drawn with strokes too, but its loops are small and are filtered out when
 * outlines are matched to parts. Returns boxes in mm, Y up: [{ minX, maxX, minY, maxY }].
 */
export function outlinesOf(tree) {
  const k = tree.units === 'in' ? 25.4 : 1
  const segs = []
  const boxes = []
  for (const node of tree.children ?? []) {
    if (node.type === 'imagePath') segs.push(...(node.segments ?? []))
    else if (node.type === 'imageRegion' && node.segments?.length) {
      const pts = node.segments.flatMap(segmentPoints)
      boxes.push(boxOf(pts, k))
    }
  }
  // Union-find over segment end points: a loop is a component where every end point is shared.
  const parent = new Map()
  const find = (a) => {
    while (parent.get(a) !== a) {
      parent.set(a, parent.get(parent.get(a)))
      a = parent.get(a)
    }
    return a
  }
  const add = (a) => parent.has(a) || parent.set(a, a)
  const degree = new Map()
  const ends = segs.map((s) => [KEY(s.start[0], s.start[1]), KEY(s.end[0], s.end[1])])
  for (const [a, b] of ends) {
    add(a)
    add(b)
    parent.set(find(a), find(b))
    degree.set(a, (degree.get(a) ?? 0) + 1)
    degree.set(b, (degree.get(b) ?? 0) + 1)
  }
  const comps = new Map()
  segs.forEach((s, i) => {
    const root = find(ends[i][0])
    if (!comps.has(root)) comps.set(root, { pts: [], keys: new Set() })
    const c = comps.get(root)
    c.pts.push(...segmentPoints(s))
    c.keys.add(ends[i][0])
    c.keys.add(ends[i][1])
  })
  for (const c of comps.values()) {
    // Closed: every end point joins two strokes (a full circle starts and ends on one point).
    if ([...c.keys].every((key) => (degree.get(key) ?? 0) % 2 === 0)) boxes.push(boxOf(c.pts, k))
  }
  return boxes.filter((b) => b.maxX - b.minX > 0.2 && b.maxY - b.minY > 0.2)
}

function boxOf(pts, k) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const [x, y] of pts) {
    minX = Math.min(minX, x * k)
    maxX = Math.max(maxX, x * k)
    minY = Math.min(minY, y * k)
    maxY = Math.max(maxY, y * k)
  }
  return { minX, maxX, minY, maxY }
}

/** Outlines per side from tracespace's read() result of the assembly files. */
export async function assemblyFromRead(readResult, sideOf) {
  const { plot } = await import('@tracespace/core')
  const out = { top: [], bottom: [] }
  for (const layer of readResult.layers) {
    const side = sideOf(layer)
    if (!(side in out)) continue
    // tracespace only plots layers it has a type for; the type does not change the geometry.
    const one = { ...readResult, layers: [{ ...layer, type: 'copper', side: 'top' }] }
    const tree = plot(one).plotTreesById[layer.id]
    if (tree) out[side].push(...outlinesOf(tree))
  }
  return out.top.length || out.bottom.length ? out : null
}

/** Read the assembly drawings among uploaded files ({ name, text, type, side }). Browser only. */
export async function readAssembly(files) {
  const usable = (files ?? []).filter((f) => f.type === 'assembly' && (f.side === 'top' || f.side === 'bottom'))
  if (!usable.length || typeof File === 'undefined') return null
  const { read } = await import('@tracespace/core')
  const named = usable.map((f, i) => new File([sanitizeGerber(f.text)], `assembly${i}.gbr`, { type: 'text/plain' }))
  const result = await read(named)
  const sides = new Map(result.layers.map((l, i) => [l.id, usable[i]?.side]))
  return assemblyFromRead(result, (l) => sides.get(l.id))
}

const area = (b) => Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY)
const overlap = (a, b) => area({ minX: Math.max(a.minX, b.minX), maxX: Math.min(a.maxX, b.maxX), minY: Math.max(a.minY, b.minY), maxY: Math.min(a.maxY, b.maxY) })
const contains = (b, x, y, m = 0) => x >= b.minX - m && x <= b.maxX + m && y >= b.minY - m && y <= b.maxY + m

/** Where a part's pads are on the board (real pads when known, else its land pattern). */
function padField(part) {
  if (part.pads?.length) {
    const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
    for (const p of part.pads) {
      b.minX = Math.min(b.minX, p.x - p.w / 2)
      b.maxX = Math.max(b.maxX, p.x + p.w / 2)
      b.minY = Math.min(b.minY, p.y - p.h / 2)
      b.maxY = Math.max(b.maxY, p.y + p.h / 2)
    }
    return b
  }
  const e = packageExtent(packageGeometry(part))
  const pts = [[e.minX, e.minY], [e.maxX, e.maxY], [e.minX, e.maxY], [e.maxX, e.minY]].map(([x, y]) => toBoard({ x, y }, part.loc))
  return { minX: Math.min(...pts.map((q) => q.x)), maxX: Math.max(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)), maxY: Math.max(...pts.map((q) => q.y)) }
}

/**
 * Give each part the body outline drawn around it. An outline belongs to a part when it overlaps
 * the part's pads best, covers the placement point or the pads' centre, holds no other part's
 * placement point, and is neither tiny (text) nor huge (the board outline) next to the pads.
 * Only parts turned by a multiple of 90° (an axis-aligned box is their body).
 * Returns { board, notes, matched }.
 */
export function fitBodies(board, outlines) {
  if (!outlines) return { board, notes: [], matched: 0 }
  const parts = Object.values(board.parts).filter((p) => p.loc)
  const out = {}
  let matched = 0
  for (const part of parts) {
    const rot = ((part.loc.rot % 360) + 360) % 360
    if (Math.abs(rot - Math.round(rot / 90) * 90) > 1) continue
    const field = padField(part)
    const fa = Math.max(area(field), 0.01)
    const fc = [(field.minX + field.maxX) / 2, (field.minY + field.maxY) / 2]
    let best = null
    for (const o of outlines[part.loc.side === 'bottom' ? 'bottom' : 'top'] ?? []) {
      const oa = area(o)
      if (oa < fa * 0.2 || oa > fa * 10) continue
      if (!contains(o, part.loc.x, part.loc.y, 0.05) && !contains(o, fc[0], fc[1], 0.05)) continue
      if (parts.some((q) => q !== part && q.loc.side === part.loc.side && contains(o, q.loc.x, q.loc.y, -0.05))) continue
      const iou = overlap(o, field) / (fa + oa - overlap(o, field))
      if (iou >= 0.15 && (!best || iou > best.iou)) best = { o, iou }
    }
    if (!best) continue
    const { o } = best
    const corners = [[o.minX, o.minY], [o.maxX, o.maxY], [o.minX, o.maxY], [o.maxX, o.minY]].map(([x, y]) => toLocal({ x, y }, part.loc))
    const minX = Math.min(...corners.map((c) => c.x))
    const maxX = Math.max(...corners.map((c) => c.x))
    const minY = Math.min(...corners.map((c) => c.y))
    const maxY = Math.max(...corners.map((c) => c.y))
    const r3 = (n) => Math.round(n * 1000) / 1000
    out[part.ref] = { ...part, body: { w: r3(maxX - minX), h: r3(maxY - minY), cx: r3((minX + maxX) / 2), cy: r3((minY + maxY) / 2), source: 'assembly drawing' } }
    matched++
  }
  const notes = matched ? [`Body outlines for ${matched} of ${parts.length} parts come from the assembly drawing.`] : []
  return { board: { ...board, parts: { ...board.parts, ...out } }, notes, matched }
}
