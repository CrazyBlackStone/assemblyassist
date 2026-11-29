#!/usr/bin/env node
// Writes Gerber + Excellon files and an IPC-D-356 netlist for the bundled demo board,
// generated from the demo BOM/CPL and the package geometry the app uses. Both sides: the
// back carries a few small SMD parts. Re-run after changing the demo parts:
//   node scripts/make-demo-gerbers.mjs

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { packageGeometry, toBoard } from '../src/lib/bom/packages.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const demo = join(root, 'src/data/demo')
const out = join(demo, 'gerbers')
const W = 40
const H = 30

const board = loadBoardFromText({
  bomText: await readFile(join(demo, 'demo-bom.csv'), 'utf8'),
  pnpText: await readFile(join(demo, 'demo-pnp.csv'), 'utf8'),
})
const parts = Object.values(board.parts).map((p) => ({ ...p, g: packageGeometry(p) }))
const sideOf = (p) => (p.loc.side === 'bottom' ? 'bottom' : 'top')

const n = (v) => Math.round(v * 1e6)
const xy = (p) => `X${n(p.x)}Y${n(p.y)}`

function header(func) {
  return [`%TF.GenerationSoftware,AssemblyAssist,demo*%`, `%TF.FileFunction,${func}*%`, '%FSLAX46Y46*%', '%MOMM*%', '%LPD*%']
}

function rectRegion(cx, cy, w, h, rotDeg, loc) {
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
    if (p.g.tht ? !includeTht : sideOf(p) !== side) continue
    for (const pad of p.g.pads) {
      if (pad.shape === 'circle') {
        const d = (pad.w + grow * 2).toFixed(3)
        if (!circles.has(d)) circles.set(d, 10 + circles.size)
        body.push(`D${circles.get(d)}*`, `${xy(toBoard(pad, p.loc))}D03*`)
      } else {
        body.push(...rectRegion(pad.x, pad.y, pad.w + grow * 2, pad.h + grow * 2, p.loc.rot, p.loc))
      }
    }
  }
  for (const [d, code] of circles) lines.push(`%ADD${code}C,${d}*%`)
  return [...lines, ...body]
}

// A few traces so the render looks like a board (visual only).
const TRACES = [
  ['U1', 1, 'C4', 2], ['U1', 8, 'C3', 1], ['U1', 4, 'C6', 1], ['U1', 5, 'C8', 2],
  ['U2', 3, 'C2', 1], ['U2', 1, 'C1', 2], ['R3', 2, 'D1', 1], ['R4', 1, 'D2', 2], ['U1', 7, 'R4', 2],
  ['R1', 1, 'SW1', 1], ['U1', 6, 'R1', 2], ['C5', 1, 'U2', 2],
]
function padPos(ref, pin) {
  const p = parts.find((q) => q.ref === ref)
  return toBoard(p.g.pads.find((x) => x.pin === pin), p.loc)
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

// Silkscreen: body outline, pin-1 dot, cathode bar, + sign (each side its own parts).
const silkLayer = (side) => {
const silk = [...header(`Legend,${side === 'top' ? 'Top' : 'Bot'}`), '%ADD10C,0.150*%', '%ADD11C,0.500*%', 'D10*', 'G01*']
for (const p of parts) {
  if (sideOf(p) !== side) continue
  const { w, h, cx, cy } = p.g.body
  const m = 0.25
  const c = [
    [cx - w / 2 - m, cy - h / 2 - m],
    [cx + w / 2 + m, cy - h / 2 - m],
    [cx + w / 2 + m, cy + h / 2 + m],
    [cx - w / 2 - m, cy + h / 2 + m],
  ].map(([x, y]) => toBoard({ x, y }, p.loc))
  silk.push(`${xy(c[0])}D02*`, ...c.slice(1).map((q) => `${xy(q)}D01*`), `${xy(c[0])}D01*`)
  const mk = p.g.mark
  if (!mk) continue
  if (mk.type === 'pin1') {
    const dot = toBoard({ x: cx - w / 2 - 0.8, y: cy + h / 2 + 0.4 }, p.loc)
    silk.push('D11*', `${xy(dot)}D03*`, 'D10*')
  } else if (mk.type === 'cathode' || mk.type === 'plus') {
    const x = cx - w / 2 - m - 0.35
    silk.push(`${xy(toBoard({ x, y: cy - h / 2 }, p.loc))}D02*`, `${xy(toBoard({ x, y: cy + h / 2 }, p.loc))}D01*`)
    if (mk.type === 'plus') {
      const px = cx - w / 2 - 1.1
      silk.push(`${xy(toBoard({ x: px - 0.4, y: cy + h / 2 + 0.6 }, p.loc))}D02*`, `${xy(toBoard({ x: px + 0.4, y: cy + h / 2 + 0.6 }, p.loc))}D01*`)
      silk.push(`${xy(toBoard({ x: px, y: cy + h / 2 + 0.2 }, p.loc))}D02*`, `${xy(toBoard({ x: px, y: cy + h / 2 + 1.0 }, p.loc))}D01*`)
    }
  }
}
silk.push('M02*')
return silk
}

// IPC-D-356 netlist (CUST 1 = 0.001 mm): every pad with its pin number, so the app knows
// exactly where pin 1 and each cathode are.
const ipc = ['P  JOB   ASSEMBLY-ASSIST-DEMO', 'P  UNITS CUST 1', 'P  DIM   N']
const num = (v) => `${v < 0 ? '-' : '+'}${String(Math.round(Math.abs(v) * 1000)).padStart(6, '0')}`
const size4 = (v) => String(Math.round(v * 1000)).padStart(4, '0')
for (const p of parts) {
  for (const pad of p.g.pads) {
    const at = toBoard(pad, p.loc)
    const tht = p.g.tht
    const net = `N_${p.ref}_${pad.pin}`.slice(0, 14).padEnd(14)
    const access = tht ? `D${size4(1.0)}PA00` : `      A0${sideOf(p) === 'top' ? 1 : 2}`
    ipc.push(`${tht ? '317' : '327'}${net}   ${p.ref.padEnd(6)}-${String(pad.pin).padEnd(4)} ${access}X${num(at.x)}Y${num(at.y)}X${size4(pad.w)}Y${size4(pad.h)}R${String(Math.round(p.loc.rot) % 360).padStart(3, '0')} S0`)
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

const drills = parts.filter((q) => q.g.tht).flatMap((p) => p.g.pads.map((pad) => toBoard(pad, p.loc)))
const drl = ['M48', 'METRIC,TZ', 'T1C1.000', '%', 'G90', 'G05', 'T1', ...drills.map((d) => `X${d.x.toFixed(3)}Y${d.y.toFixed(3)}`), 'M30']

await mkdir(out, { recursive: true })
const files = {
  'demo-F_Cu.gbr': cu,
  'demo-B_Cu.gbr': bcu,
  'demo-F_Mask.gbr': mask,
  'demo-B_Mask.gbr': bmask,
  'demo-F_Paste.gbr': paste,
  'demo-B_Paste.gbr': bpaste,
  'demo-F_Silkscreen.gbr': silkLayer('top'),
  'demo-B_Silkscreen.gbr': silkLayer('bottom'),
  'demo-Edge_Cuts.gbr': edge,
  'demo-PTH.drl': drl,
}
for (const [name, lines] of Object.entries(files)) await writeFile(join(out, name), lines.join('\n') + '\n')
await writeFile(join(demo, 'demo.ipc'), ipc.join('\n') + '\n')
console.log(`Wrote ${Object.keys(files).length} files to ${out}`)
