#!/usr/bin/env node
// Writes Gerber + Excellon files, an assembly drawing and an IPC-D-356 netlist for the bundled
// demo board, from the demo BOM/CPL and the real KiCad footprints of its parts
// (scripts/demo-footprints, KiCad library, CC-BY-SA 4.0). So the pads, silkscreen and body
// outlines are KiCad's own, and the KiCad 3D models sit exactly on them. Both sides: the back
// carries a few small SMD parts. Refuses to write a board whose courtyards overlap.
// Re-run after changing the demo parts:
//   node scripts/make-demo-gerbers.mjs

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { toBoard } from '../src/lib/bom/packages.js'
import { parseKicadMod, parseSexpr, kicadName } from '../src/lib/models/kicad.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const demo = join(root, 'src/data/demo')
const out = join(demo, 'gerbers')
const W = 40
const H = 30

const board = loadBoardFromText({
  bomText: await readFile(join(demo, 'demo-bom.csv'), 'utf8'),
  pnpText: await readFile(join(demo, 'demo-pnp.csv'), 'utf8'),
})

/** Line segments of a footprint layer, part frame (Y up): lines, rectangles, circles, arcs, polygons. */
function layerLines(text, layer) {
  const root = parseSexpr(text)
  const pt = (node, key) => {
    const c = node.find((x) => Array.isArray(x) && x[0] === key)
    return c ? { x: Number(c[1]), y: -Number(c[2]) } : null
  }
  const segs = []
  for (const g of root) {
    if (!Array.isArray(g) || !/^fp_(line|rect|circle|arc|poly)$/.test(g[0])) continue
    const l = g.find((x) => Array.isArray(x) && x[0] === 'layer')
    if (!l || l[1] !== layer) continue
    if (g[0] === 'fp_line') segs.push([pt(g, 'start'), pt(g, 'end')])
    else if (g[0] === 'fp_rect') {
      const [a, b] = [pt(g, 'start'), pt(g, 'end')]
      const c = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]
      c.forEach((p, i) => segs.push([p, c[(i + 1) % 4]]))
    } else if (g[0] === 'fp_circle') {
      const [c, e] = [pt(g, 'center'), pt(g, 'end')]
      const r = Math.hypot(e.x - c.x, e.y - c.y)
      for (let i = 0; i < 24; i++) {
        const [a0, a1] = [(i / 24) * 2 * Math.PI, ((i + 1) / 24) * 2 * Math.PI]
        segs.push([{ x: c.x + r * Math.cos(a0), y: c.y + r * Math.sin(a0) }, { x: c.x + r * Math.cos(a1), y: c.y + r * Math.sin(a1) }])
      }
    } else if (g[0] === 'fp_arc') {
      const [s, m, e] = [pt(g, 'start'), pt(g, 'mid'), pt(g, 'end')]
      if (m) segs.push([s, m], [m, e])
    } else if (g[0] === 'fp_poly') {
      const pts = (g.find((x) => Array.isArray(x) && x[0] === 'pts') ?? []).filter((x) => Array.isArray(x) && x[0] === 'xy').map((x) => ({ x: Number(x[1]), y: -Number(x[2]) }))
      pts.forEach((p, i) => segs.push([p, pts[(i + 1) % pts.length]]))
    }
  }
  return segs
}

const parts = []
for (const p of Object.values(board.parts)) {
  const { lib, name } = kicadName(p.footprint)
  const text = await readFile(join(root, 'scripts/demo-footprints', `${lib}__${name}.kicad_mod`), 'utf8')
  const fp = parseKicadMod(text)
  parts.push({ ...p, fp, pads: fp.pads, tht: fp.pads.some((x) => x.drill), silk: layerLines(text, 'F.SilkS'), fab: layerLines(text, 'F.Fab') })
}
const sideOf = (p) => (p.loc.side === 'bottom' ? 'bottom' : 'top')

// Courtyards must not overlap (same side, or any side for through-hole parts) or leave the board.
const box = (p) => {
  const c = p.fp.courtyard
  const pts = [[c.minX, c.minY], [c.maxX, c.maxY], [c.minX, c.maxY], [c.maxX, c.minY]].map(([x, y]) => toBoard({ x, y }, p.loc))
  return { minX: Math.min(...pts.map((q) => q.x)), maxX: Math.max(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)), maxY: Math.max(...pts.map((q) => q.y)) }
}
const problems = []
for (const [i, a] of parts.entries()) {
  const ba = box(a)
  if (ba.minX < 0.5 || ba.minY < 0.5 || ba.maxX > W - 0.5 || ba.maxY > H - 0.5) problems.push(`${a.ref} is too close to the board edge`)
  for (const b of parts.slice(i + 1)) {
    if (sideOf(a) !== sideOf(b) && !a.tht && !b.tht) continue
    const bb = box(b)
    if (Math.min(ba.maxX, bb.maxX) - Math.max(ba.minX, bb.minX) > -0.2 && Math.min(ba.maxY, bb.maxY) - Math.max(ba.minY, bb.minY) > -0.2) problems.push(`${a.ref} and ${b.ref} overlap`)
  }
}
if (problems.length) {
  console.error(`Not written: ${problems.join('; ')}.`)
  process.exit(1)
}

const n = (v) => Math.round(v * 1e6)
const xy = (p) => `X${n(p.x)}Y${n(p.y)}`

function header(func) {
  return [`%TF.GenerationSoftware,AssemblyAssist,demo*%`, `%TF.FileFunction,${func}*%`, '%FSLAX46Y46*%', '%MOMM*%', '%LPD*%']
}

function rectRegion(cx, cy, w, h, loc) {
  const pts = [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ].map(([dx, dy]) => toBoard({ x: cx + dx, y: cy + dy }, loc))
  return ['G36*', `${xy(pts[0])}D02*`, ...pts.slice(1).map((p) => `${xy(p)}D01*`), `${xy(pts[0])}D01*`, 'G37*']
}

function padLayer(func, grow, side, includeTht = true) {
  const lines = header(func)
  const circles = new Map()
  const body = ['G01*']
  for (const p of parts) {
    if (p.tht ? !includeTht : sideOf(p) !== side) continue
    for (const pad of p.pads) {
      if (pad.shape === 'circle' || (pad.drill && pad.shape !== 'rect')) {
        const d = (Math.min(pad.w, pad.h) + grow * 2).toFixed(3)
        if (!circles.has(d)) circles.set(d, 10 + circles.size)
        body.push(`D${circles.get(d)}*`, `${xy(toBoard(pad, p.loc))}D03*`)
      } else {
        body.push(...rectRegion(pad.x, pad.y, pad.w + grow * 2, pad.h + grow * 2, p.loc))
      }
    }
  }
  for (const [d, code] of circles) lines.push(`%ADD${code}C,${d}*%`)
  return [...lines, ...body]
}

// A few traces so the render looks like a board (visual only).
const TRACES = [
  ['U1', '1', 'C4', '2'], ['U1', '8', 'C3', '1'], ['U1', '4', 'C6', '1'], ['U1', '5', 'C8', '2'],
  ['U2', '3', 'C2', '1'], ['U2', '1', 'C1', '2'], ['R3', '2', 'D1', '1'], ['R4', '1', 'D2', '2'], ['U1', '7', 'R4', '2'],
  ['R1', '1', 'SW1', '2'], ['U1', '6', 'R2', '2'], ['C5', '1', 'U2', '1'], ['J1', '1', 'D3', '2'],
]
function padPos(ref, pin) {
  const p = parts.find((q) => q.ref === ref)
  return toBoard(p.pads.find((x) => String(x.pin) === pin), p.loc)
}

const cu = padLayer('Copper,L1,Top', 0, 'top')
cu.push('%ADD20C,0.300*%', 'D20*')
for (const [a, pa, b, pb] of TRACES) {
  const s = padPos(a, pa)
  const e = padPos(b, pb)
  cu.push(`${xy(s)}D02*`, `${xy({ x: e.x, y: s.y })}D01*`, `${xy(e)}D01*`)
}
cu.push('M02*')

const mask = [...padLayer('Soldermask,Top', 0.05, 'top'), 'M02*']
const paste = [...padLayer('Paste,Top', 0, 'top', false), 'M02*']
const bcu = [...padLayer('Copper,L2,Bot', 0, 'bottom'), 'M02*']
const bmask = [...padLayer('Soldermask,Bot', 0.05, 'bottom'), 'M02*']
const bpaste = [...padLayer('Paste,Bot', 0, 'bottom', false), 'M02*']

/** Strokes of one footprint layer for every part on a side (silkscreen, or fabrication outlines). */
function strokeLayer(func, side, key, width) {
  const lines = [...header(func), `%ADD10C,${width.toFixed(3)}*%`, 'D10*', 'G01*']
  for (const p of parts) {
    if (sideOf(p) !== side) continue
    for (const [a, b] of p[key]) lines.push(`${xy(toBoard(a, p.loc))}D02*`, `${xy(toBoard(b, p.loc))}D01*`)
  }
  return [...lines, 'M02*']
}

// IPC-D-356 netlist (CUST 1 = 0.001 mm): every pad with its pin number, so the app knows
// exactly where pin 1 and each cathode are.
const ipc = ['P  JOB   ASSEMBLY-ASSIST-DEMO', 'P  UNITS CUST 1', 'P  DIM   N']
const num = (v) => `${v < 0 ? '-' : '+'}${String(Math.round(Math.abs(v) * 1000)).padStart(6, '0')}`
const size4 = (v) => String(Math.round(v * 1000)).padStart(4, '0')
for (const p of parts) {
  for (const pad of p.pads) {
    const at = toBoard(pad, p.loc)
    const net = `N_${p.ref}_${pad.pin}`.slice(0, 14).padEnd(14)
    const access = p.tht ? `D${size4(pad.drill ?? 1.0)}PA00` : `      A0${sideOf(p) === 'top' ? 1 : 2}`
    // Pad sizes are given before rotation (readers turn them by the record's rotation).
    ipc.push(`${p.tht ? '317' : '327'}${net}   ${p.ref.padEnd(6)}-${String(pad.pin).padEnd(4)} ${access}X${num(at.x)}Y${num(at.y)}X${size4(pad.w)}Y${size4(pad.h)}R${String(Math.round(p.loc.rot) % 360).padStart(3, '0')} S0`)
  }
}
ipc.push('999')

const edge = [...header('Profile,NP'), '%ADD10C,0.100*%', 'D10*', 'G01*']
const corners = [
  [0, 0],
  [W, 0],
  [W, H],
  [0, H],
  [0, 0],
]
edge.push(`X${n(0)}Y${n(0)}D02*`, ...corners.slice(1).map(([x, y]) => `X${n(x)}Y${n(y)}D01*`), 'M02*')

const drills = parts.filter((q) => q.tht).flatMap((p) => p.pads.map((pad) => ({ ...toBoard(pad, p.loc), d: pad.drill ?? 1 })))
const tools = [...new Set(drills.map((d) => d.d.toFixed(3)))]
const drl = ['M48', 'METRIC,TZ', ...tools.map((d, i) => `T${i + 1}C${d}`), '%', 'G90', 'G05']
tools.forEach((d, i) => drl.push(`T${i + 1}`, ...drills.filter((x) => x.d.toFixed(3) === d).map((x) => `X${x.x.toFixed(3)}Y${x.y.toFixed(3)}`)))
drl.push('M30')

await mkdir(out, { recursive: true })
const files = {
  'demo-F_Cu.gbr': cu,
  'demo-B_Cu.gbr': bcu,
  'demo-F_Mask.gbr': mask,
  'demo-B_Mask.gbr': bmask,
  'demo-F_Paste.gbr': paste,
  'demo-B_Paste.gbr': bpaste,
  'demo-F_Silkscreen.gbr': strokeLayer('Legend,Top', 'top', 'silk', 0.12),
  'demo-B_Silkscreen.gbr': strokeLayer('Legend,Bot', 'bottom', 'silk', 0.12),
  'demo-F_Fab.gbr': strokeLayer('AssemblyDrawing,Top', 'top', 'fab', 0.1),
  'demo-B_Fab.gbr': strokeLayer('AssemblyDrawing,Bot', 'bottom', 'fab', 0.1),
  'demo-Edge_Cuts.gbr': edge,
  'demo-PTH.drl': drl,
}
for (const [name, lines] of Object.entries(files)) await writeFile(join(out, name), lines.join('\n') + '\n')
await writeFile(join(demo, 'demo.ipc'), ipc.join('\n') + '\n')
console.log(`Wrote ${Object.keys(files).length} files to ${out}`)
