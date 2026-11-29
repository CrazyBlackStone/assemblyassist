import { packageGeometry, packageExtent, toBoard } from './packages.js'
import { refreshSizes } from './board.js'

// Real pads from the Gerber paste layers, matched to parts. A netlist gives pads with pin
// names; without one, the paste openings still show exactly where each SMD part sits, how big
// its land pattern is, and (for asymmetric packages) which way round it goes.

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

/** Library geometry for the part (ignoring any pads already attached), in board coordinates. */
function expected(part, rot = part.loc.rot) {
  const loc = { ...part.loc, rot }
  const g = packageGeometry({ ...part, pads: null })
  const ex = packageExtent(g)
  return {
    g,
    centre: toBoard({ x: ex.cx, y: ex.cy }, loc),
    reach: Math.hypot(ex.w, ex.h) / 2 + 0.6,
    pads: g.pads.filter((p) => !p.drill).map((p) => toBoard(p, loc)),
  }
}

/** Mean distance from each expected pad to the nearest real pad. */
function fitError(exp, pads) {
  if (!exp.pads.length || !pads.length) return Infinity
  return exp.pads.reduce((s, e) => s + Math.min(...pads.map((p) => dist(p, e))), 0) / exp.pads.length
}

/**
 * Attach paste pads to the parts that have no netlist pads.
 * @param board  board after alignment to the Gerbers
 * @param padsBySide  { top: [{x,y,w,h}], bottom: [...] } from the paste layers
 * @returns {{ board, notes: string[] }}
 */
export function fitPastePads(board, padsBySide) {
  const notes = []
  if (!padsBySide || (!padsBySide.top?.length && !padsBySide.bottom?.length)) return { board, notes }
  const parts = Object.fromEntries(Object.entries(board.parts).map(([r, p]) => [r, { ...p }]))
  let matched = 0
  let candidates = 0
  const turned = []

  for (const side of ['top', 'bottom']) {
    const pads = padsBySide[side] ?? []
    if (!pads.length) continue
    const onSide = Object.values(parts).filter((p) => p.loc && (p.loc.side === 'bottom' ? 'bottom' : 'top') === side && p.padSource !== 'netlist')

    // First, is any placement rotation a quarter (or half) turn off from the pads around it?
    // Checked against every nearby pad, before pads are handed out by expected position.
    for (const p of onSide) {
      const e0 = expected(p)
      if (e0.g.family === 'generic' || e0.g.tht || e0.pads.length < 2) continue
      const near = pads.filter((q) => dist(q, e0.centre) <= e0.reach + 0.5)
      if (near.length < e0.pads.length) continue
      const errs = [0, 90, 180, 270].map((k) => fitError(expected(p, (p.loc.rot + k) % 360), near))
      const k = errs.indexOf(Math.min(...errs))
      if (k > 0 && errs[k] < errs[0] * 0.5 && errs[k] < 0.3) {
        p.loc = { ...p.loc, rot: (p.loc.rot + k * 90) % 360, rotFixed: k * 90 }
        turned.push(`${p.ref} (${k * 90}°)`)
      }
    }
    const exp = new Map(onSide.map((p) => [p.ref, expected(p)]))
    const owner = new Array(pads.length).fill(null)

    // Pass 1: parts with a known package claim the pads closest to where their pads should be.
    pads.forEach((pad, i) => {
      let best = null
      for (const p of onSide) {
        const e = exp.get(p.ref)
        if (e.g.family === 'generic' || dist(pad, e.centre) > e.reach + 1) continue
        const d = Math.min(...e.pads.map((q) => dist(pad, q)))
        const tol = Math.max(0.35, Math.min(pad.w, pad.h) * 0.75)
        if (d <= tol && (!best || d < best.d)) best = { ref: p.ref, d }
      }
      owner[i] = best?.ref ?? null
    })
    // Pass 2: unknown packages take the leftover pads around them.
    pads.forEach((pad, i) => {
      if (owner[i]) return
      let best = null
      for (const p of onSide) {
        const e = exp.get(p.ref)
        if (e.g.family !== 'generic') continue
        const d = dist(pad, p.loc)
        if (d <= 8 && (!best || d < best.d)) best = { ref: p.ref, d }
      }
      owner[i] = best?.ref ?? null
    })

    for (const p of onSide) {
      const mine = pads.filter((_, i) => owner[i] === p.ref)
      const e = exp.get(p.ref)
      if (!e.pads.length || e.g.tht) continue
      candidates++
      if (!mine.length) continue
      // Paste windows can be split (exposed pads), so allow a few extra; too few means no match.
      if (e.g.family !== 'generic' && (mine.length < Math.ceil(e.pads.length * 0.8) || mine.length > e.pads.length * 2 + 1)) continue
      // An unknown package sized from one or two paste windows would be a sliver (mid-mount
      // connectors often paste only their tabs); passives with two pads are fine.
      const passive = /^(R|C|L|D|LED|FB|F|CP)\d/i.test(p.ref)
      if (e.g.family === 'generic' && mine.length < 3 && !passive) continue

      p.pads = mine.map((q) => ({ ...q, side }))
      p.padSource = 'paste'
      matched++
    }
  }

  if (!matched) return { board, notes }
  const warnings = [...board.warnings]
  refreshSizes(parts, warnings)
  notes.push(`Pads from the paste layer: matched ${matched} of ${candidates} SMD parts.`)
  if (turned.length) notes.push(`Rotation corrected from the pads: ${turned.join(', ')}.`)
  return { board: { ...board, parts, warnings: [...warnings, ...notes] }, notes }
}
