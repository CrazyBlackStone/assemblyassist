import { shortFootprint, describeFootprint } from './footprint.js'
import { refPrefix } from './refs.js'

// Package geometry in mm, in the part's own frame at rotation 0, Y up, origin = the
// pick-and-place position. Follows KiCad footprint conventions (pin 1 at the left /
// top-left; through-hole headers have their origin on pin 1). Used for the board
// render, the package drawing, the demo Gerbers and the size of verification crops.

// Chip sizes (L × W, mm) for every EIA imperial code, and the metric code for each.
export const CHIP_SIZES = {
  '008004': [0.25, 0.125], '01005': [0.4, 0.2], '0201': [0.6, 0.3], '0402': [1.0, 0.5], '0603': [1.6, 0.8],
  '0805': [2.0, 1.25], '1008': [2.5, 2.0], '1206': [3.2, 1.6], '1210': [3.2, 2.5], '1806': [4.5, 1.6],
  '1808': [4.5, 2.0], '1812': [4.5, 3.2], '1825': [4.5, 6.4], '2010': [5.0, 2.5], '2220': [5.7, 5.0],
  '2225': [5.7, 6.3], '2512': [6.3, 3.2], '2920': [7.4, 5.1],
}
const METRIC_TO_IMPERIAL = {
  '0201M': '008004', '0402M': '01005', '0603M': '0201', 1005: '0402', 1608: '0603', 2012: '0805', 2520: '1008', 3216: '1206',
  3225: '1210', 4516: '1806', 4520: '1808', 4532: '1812', 4564: '1825', 5025: '2010', 5750: '2220', 5764: '2225', 6332: '2512', 7451: '2920',
}

export const IMPERIAL_TO_METRIC = Object.fromEntries(Object.entries(METRIC_TO_IMPERIAL).map(([m, i]) => [i, String(m).replace(/M$/, '')]))

/** The EIA chip code whose L × W is closest to the given size (within 25 %), or null. */
export function nearestChipCode(L, W) {
  let best = null
  for (const [code, [l, w]] of Object.entries(CHIP_SIZES)) {
    const err = Math.abs(L - l) / l + Math.abs(W - w) / w
    if (!best || err < best.err) best = { code, err }
  }
  return best && best.err < 0.5 ? best.code : null
}

/** Pads for a chip of length L, width W (land pattern close to IPC-7351 nominal). */
function chipPads(L, W) {
  const pw = Math.max(0.2, 0.3 * L + 0.25)
  return { pw, ph: W * 1.1 + 0.15, px: L / 2 - 0.05 + pw * 0.05 }
}

export function chipCode(fp) {
  const ipc = ipc7351(fp)
  if (ipc?.kind === 'chip') return nearestChipCode(ipc.L, ipc.W)
  const imperial = /(?:^|[^0-9])(008004|01005|0201|0402|0603|0805|1008|1206|1210|1806|1808|1812|1825|2010|2220|2225|2512|2920)(?![0-9])/.exec(fp)?.[1]
  if (imperial) return imperial
  const metric = /(\d{4}M?)_?Metric/i.exec(fp)?.[1] ?? /\b[RCL](\d{4})\b/.exec(fp)?.[1]
  return METRIC_TO_IMPERIAL[metric] ?? null
}

// Tantalum case letters (KEMET/AVX): EIA size and height.
const TANT_CASE = { R: [2012, 1.2], S: [3216, 1.2], A: [3216, 1.8], T: [3528, 1.2], B: [3528, 2.1], U: [6032, 1.5], C: [6032, 2.8], W: [7343, 1.5], V: [7343, 2.0], D: [7343, 3.1], Y: [7343, 2.0], X: [7343, 4.3], E: [7343, 4.3] }

/**
 * IPC-7351 footprint names spell out the package: RESC1608X55N, CAPC2012X125N, CAPMP3216X180N,
 * CAPAE530X610N, DIOM5226X230N, SOD3716X135N, SOIC127P600X175-8N, SOT95P280X145-5N,
 * QFN50P400X400X100-21N, QFP50P1200X1200X160-64N. Used by Altium, Allegro libraries,
 * Ultra Librarian and SnapEDA. Returns dimensions in mm or null.
 */
export function ipc7351(fp) {
  const n = String(fp).toUpperCase()
  let m
  if ((m = /\b(RES|CAP|IND|LED|DIO|FUS|BEAD)(C|MP)(\d{4,6})X(\d{2,3})/.exec(n))) {
    const d = m[3]
    const half = d.length / 2
    return { kind: m[2] === 'MP' ? 'tant' : 'chip', what: m[1], L: Number(d.slice(0, half)) / 10, W: Number(d.slice(half)) / 10, H: Number(m[4]) / 100 }
  }
  if ((m = /\bCAPAE(\d{3,4})X(\d{3,4})/.exec(n))) return { kind: 'elec', L: Number(m[1]) / 100, W: Number(m[1]) / 100, H: Number(m[2]) / 100 }
  if ((m = /\b(DIOM|DIOMELF|SOD|SODFL)(\d{4})X(\d{2,3})/.exec(n))) return { kind: 'diode', L: Number(m[2].slice(0, 2)) / 10, W: Number(m[2].slice(2)) / 10, H: Number(m[3]) / 100 }
  if ((m = /\b(SOIC|SOP|SSOP|TSOP|TSSOP|MSOP)(\d+)P(\d+)X(\d+)-(\d+)/.exec(n)))
    return { kind: 'soic', pitch: Number(m[2]) / 100, span: Number(m[3]) / 100, H: Number(m[4]) / 100, pins: Number(m[5]) }
  if ((m = /\b(QFN|DFN|SON|VQFN|WQFN|UQFN)(\d+)P(\d+)X(\d+)X(\d+)-(\d+)/.exec(n)))
    return { kind: 'qfn', pitch: Number(m[2]) / 100, L: Number(m[3]) / 100, W: Number(m[4]) / 100, H: Number(m[5]) / 100, pins: Number(m[6]) }
  if ((m = /\b(QFP|LQFP|TQFP)(\d+)P(\d+)X(\d+)X(\d+)-(\d+)/.exec(n)))
    return { kind: 'qfp', pitch: Number(m[2]) / 100, L: Number(m[3]) / 100, W: Number(m[4]) / 100, H: Number(m[5]) / 100, pins: Number(m[6]) }
  if ((m = /\bSOT(\d+)P(\d+)X(\d+)-(\d+)/.exec(n))) return { kind: 'sot', pitch: Number(m[1]) / 100, span: Number(m[2]) / 100, H: Number(m[3]) / 100, pins: Number(m[4]) }
  return null
}

const rect = (x, y, w, h, pin, shape = 'rect') => ({ x, y, w, h, pin, shape })

function twoTerminal({ L, W, pw, ph, px }) {
  return {
    body: { w: L, h: W },
    pads: [rect(-px, 0, pw, ph, 1), rect(px, 0, pw, ph, 2)],
  }
}

function dualRow(n, pitch, padX, pw, ph, bodyW, bodyH) {
  const per = n / 2
  const top = ((per - 1) * pitch) / 2
  const pads = []
  for (let i = 0; i < per; i++) pads.push(rect(-padX, top - i * pitch, pw, ph, i + 1))
  for (let i = 0; i < per; i++) pads.push(rect(padX, -top + i * pitch, pw, ph, per + i + 1))
  return { body: { w: bodyW, h: bodyH }, pads }
}

// RF modules by name: body width (across the pin columns), length (with the antenna) and
// height, from the makers' datasheets. U variants have an antenna connector instead of a PCB
// antenna, so they are shorter.
const MODULES = [
  [/ESP32-(S3-)?WROOM-(1|2|32[DE]?)U/i, 18, 19.2, 3.2],
  [/ESP32-S3-WROOM-[12]|ESP32-WROOM-32[DE]?|ESP32-S2-WROOM/i, 18, 25.5, 3.1],
  [/ESP32-WROVER/i, 18, 31.4, 3.3],
  [/ESP32-C3-WROOM-02|ESP-WROOM-02/i, 18, 20, 3.2],
  [/ESP-12[EFS]?(?![0-9])/i, 16, 24, 3.0],
  [/ESP32-S[23]-MINI-1(?!U)/i, 15.4, 20.5, 2.4],
  [/ESP32-C[36]-MINI-1(?!U)/i, 13.2, 16.6, 2.4],
]
const MODULE_WORDS = /ESP32|ESP8266|ESP-\d|WROOM|WROVER|RF_Module|(^|[^A-Z])MODULE|NINA-|RFM9\d|XBEE/i

/** { w, l, h } for a known module, { generic: true } for another module, else null. */
export function moduleSpec(part) {
  const text = `${shortFootprint(part.footprint)} ${part.footprint ?? ''} ${part.value ?? ''}`
  const known = MODULES.find(([re]) => re.test(text))
  if (known) return { w: known[1], l: known[2], h: known[3] }
  return ['U', 'IC', 'M', 'MOD'].includes(refPrefix(part.ref)) && MODULE_WORDS.test(text) ? { generic: true } : null
}

/**
 * A known module's body placed on its pads: centred across the pin columns, starting at the
 * end with the most pads, the antenna end reaching past the side that has no pads.
 */
function moduleBody(g, spec) {
  const e = packageExtent({ ...g, body: { w: 0, h: 0, cx: g.pads[0].x, cy: g.pads[0].y } })
  const acrossX = Math.abs(e.w - spec.w) <= Math.abs(e.h - spec.w)
  const [lo, hi] = acrossX ? [e.minY, e.maxY] : [e.minX, e.maxX]
  const near = (v) => g.pads.filter((p) => Math.abs((acrossX ? p.y : p.x) - v) < 2).length
  // More pads at the low end: the body starts there and the antenna sticks out past the high end.
  const start = near(lo) >= near(hi) ? lo : hi
  const end = start === lo ? lo + spec.l : hi - spec.l
  const mid = (start + end) / 2
  return acrossX ? { w: spec.w, h: spec.l, cx: e.cx, cy: mid, source: 'module datasheet' } : { w: spec.l, h: spec.w, cx: mid, cy: e.cy, source: 'module datasheet' }
}

/**
 * Geometry for a part: library footprint by package name, replaced by the real pads when a
 * netlist provides them, plus a body height and a model style for the 3D view.
 * @returns {{ family, style, body: {w,h,cx,cy}, height, pads, mark: {type,x,y}|null, tht }}
 */
export function packageGeometry(part) {
  const g = libraryGeometry(part)
  const real = Boolean(part.pads?.length && part.loc)
  // The KiCad footprint file, when the part names one: its exact land pattern (unless the
  // board's own pads are known) and its body outline (F.Fab).
  if (part.fp?.pads?.length && !real) applyFootprintPads(g, part)
  if (real) {
    applyRealPads(g, part)
    if (g.family === 'generic' || g.family === 'chip2') chipFromRealPads(g, part)
  }
  // The real body, best source first: the design's assembly drawing, then the footprint's
  // fabrication outline. Both beat a size guessed from the name or the pad field.
  const mod = moduleSpec(part)
  const body = part.body ?? fabBody(part) ?? (mod?.l && g.pads.length > 2 && (real || part.fp?.pads?.length) ? moduleBody(g, mod) : mod?.l ? { w: mod.w, h: mod.l, cx: 0, cy: 0, source: 'module datasheet' } : null)
  if (body) setBody(g, body, part)
  if (real || part.fp?.pads?.length) {
    // Unknown packages (connectors, modules) get a pin-1 mark wherever the pads put pin 1.
    if (g.family === 'generic' && !g.mark && g.pads.some((p) => PIN1.test(String(p.pin ?? '')))) g.mark = { type: 'pin1', x: g.body.cx, y: g.body.cy }
    const fromPins = markFromPins(g, part)
    if (fromPins !== undefined) g.mark = fromPins
  }
  g.style = mod ? 'module' : styleFor(g, part)
  g.height = mod?.h ?? (mod ? 3.1 : heightFor(g, part))
  if (mod) g.shield = shieldOf(g)
  return g
}

/** The metal can of a module: the part of the body over its pads (the rest is the antenna). */
function shieldOf(g) {
  const b = g.body
  const e = g.pads.length ? packageExtent({ ...g, body: { w: 0, h: 0, cx: g.pads[0].x, cy: g.pads[0].y } }) : null
  const box = { minX: b.cx - b.w / 2, maxX: b.cx + b.w / 2, minY: b.cy - b.h / 2, maxY: b.cy + b.h / 2 }
  if (e && e.w > 1 && e.h > 1) {
    box.minX = Math.max(box.minX, e.minX)
    box.maxX = Math.min(box.maxX, e.maxX)
    box.minY = Math.max(box.minY, e.minY)
    box.maxY = Math.min(box.maxY, e.maxY)
  }
  const inset = 0.5
  const w = Math.max(0.5, box.maxX - box.minX - 2 * inset)
  const h = Math.max(0.5, box.maxY - box.minY - 2 * inset)
  return { w, h, cx: (box.minX + box.maxX) / 2, cy: (box.minY + box.maxY) / 2 }
}

/** Body from the footprint's F.Fab outline (KiCad footprints), or null. */
function fabBody(part) {
  const f = part.fp?.fab
  if (!f) return null
  return { w: f.maxX - f.minX, h: f.maxY - f.minY, cx: (f.minX + f.maxX) / 2, cy: (f.minY + f.maxY) / 2, source: 'footprint' }
}

function setBody(g, body, part) {
  g.body = { w: body.w, h: body.h, cx: body.cx, cy: body.cy }
  g.bodySource = body.source ?? 'footprint'
  // Re-place the polarity mark on the new body (pins, when named, move it again later).
  g.mark = markFor(g, part.polarity, refPrefix(part.ref), String(part.footprint ?? ''))
}

/** Land pattern from the KiCad footprint file (part frame already). */
function applyFootprintPads(g, part) {
  g.pads = part.fp.pads.map((p) => ({ ...p }))
  g.tht = g.pads.some((p) => p.drill)
  g.fromFootprint = true
  if (g.family === 'generic') {
    const e = packageExtent({ ...g, body: { w: 0, h: 0, cx: g.pads[0].x, cy: g.pads[0].y } })
    g.body = { w: Math.max(0.6, e.w * 0.9), h: Math.max(0.6, e.h * 0.9), cx: e.cx, cy: e.cy }
  }
}

/**
 * Two SMD pads and no recognisable package name: the land pattern tells the chip size.
 * A named chip whose pads fit a different size keeps its name but records the conflict.
 */
function chipFromRealPads(g, part) {
  if (!['R', 'C', 'L', 'D', 'LED', 'FB', 'F', 'CP'].includes(refPrefix(part.ref))) return
  const smd = g.pads.filter((p) => !p.drill)
  if (smd.length !== 2 || g.pads.length !== 2) return
  const [a, b] = smd
  const along = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 'x' : 'y'
  const span = along === 'x' ? Math.max(a.x + a.w / 2, b.x + b.w / 2) - Math.min(a.x - a.w / 2, b.x - b.w / 2) : Math.max(a.y + a.h / 2, b.y + b.h / 2) - Math.min(a.y - a.h / 2, b.y - b.h / 2)
  const padH = along === 'x' ? Math.max(a.h, b.h) : Math.max(a.w, b.w)
  let best = null
  for (const [code, [L, W]] of Object.entries(CHIP_SIZES)) {
    const { pw, ph, px } = chipPads(L, W)
    const err = Math.abs(span - (2 * px + pw)) / (2 * px + pw) + 0.5 * (Math.abs(padH - ph) / ph)
    if (!best || err < best.err) best = { code, err }
  }
  if (!best || best.err > 0.45) return
  const named = g.family === 'chip2' ? chipCode(shortFootprint(part.footprint)) : null
  if (named && named !== best.code) {
    g.sizeConflict = { named, pads: best.code }
    return
  }
  if (g.family === 'generic') {
    const [L, W] = CHIP_SIZES[best.code]
    const { cx, cy } = g.body
    g.family = 'chip2'
    g.body = { w: L, h: W, cx, cy }
    g.inferredCode = best.code
    g.mark = markFor(g, part.polarity, refPrefix(part.ref), String(part.footprint ?? ''))
    if (along === 'y') {
      // Pads run along Y: turn the body (and its mark) a quarter turn.
      g.body = { w: W, h: L, cx, cy }
      if (g.mark) g.mark = { ...g.mark, x: cx, y: cy + (g.mark.x - cx), axis: 'y' }
    }
  }
}

const PIN1 = /^(1|A1|P1|PIN1)$/i
/**
 * With named pads (netlist), the mark goes where the netlist says: pin 1, the cathode (K, or
 * pin 1 by the IPC convention), the plus pin of a tantalum, the minus pin of an electrolytic.
 * Returns undefined when the pads carry no pin names.
 */
function markFromPins(g, part) {
  if (!g.mark || !g.pads.some((p) => p.pin != null && p.pin !== '')) return undefined
  const { w, h, cx, cy } = g.body
  const pin = (re) => g.pads.find((p) => re.test(String(p.pin ?? '')))
  if (g.mark.type === 'pin1') {
    const p1 = pin(PIN1)
    if (!p1) return g.mark
    const inset = Math.min(w, h) * 0.2
    return { type: 'pin1', x: Math.min(Math.max(p1.x, cx - w / 2 + inset), cx + w / 2 - inset), y: Math.min(Math.max(p1.y, cy - h / 2 + inset), cy + h / 2 - inset), fromPins: true }
  }
  const target =
    g.mark.type === 'cathode' ? (pin(/^(K|C|CATHODE)$/i) ?? pin(PIN1)) : g.mark.type === 'plus' ? (pin(/^(\+|P|POS|PLUS)$/i) ?? pin(PIN1)) : (pin(/^(-|N|NEG|MINUS)$/i) ?? pin(/^2$/))
  if (!target) return g.mark
  const alongX = Math.abs(target.x - cx) >= Math.abs(target.y - cy)
  return alongX
    ? { type: g.mark.type, x: cx + Math.sign(target.x - cx || -1) * w * 0.32, y: cy, fromPins: true }
    : { type: g.mark.type, x: cx, y: cy + Math.sign(target.y - cy || 1) * h * 0.32, axis: 'y', fromPins: true }
}

/**
 * What a person at the bench needs to tell this package from others: the size code, the
 * metric code, real dimensions, and whether the size was read from the name or the pads.
 */
export function sizeInfo(part, g = packageGeometry(part)) {
  const fp = shortFootprint(part.footprint)
  const fmt = (n) => String(Math.round(n * 100) / 100)
  const H = g.height
  const L = Math.max(g.body.w, g.body.h)
  const W = Math.min(g.body.w, g.body.h)
  const dims = `${fmt(L)} × ${fmt(W)} × ${fmt(H)} mm`
  const code = g.family === 'chip2' ? (chipCode(fp) ?? g.inferredCode ?? null) : null
  if (code) {
    const metric = IMPERIAL_TO_METRIC[code]
    return { code, metric, family: 'chip', L, W, H, dims, inferred: !chipCode(fp), tiny: ['008004', '01005', '0201', '0402'].includes(code), label: `${code}${metric ? ` (${metric} metric)` : ''}`, conflict: g.sizeConflict ?? null }
  }
  const d = describeFootprint(part.footprint)
  const known = d.code && d.code !== fp
  return { code: known ? d.code : g.real ? 'Custom' : d.code || '—', metric: null, family: g.family, L, W, H, dims, inferred: false, tiny: d.tiny, label: known ? d.label : fp || 'Unknown package', conflict: g.sizeConflict ?? null }
}

/** Value as a comparable number for R, C and L ("100nF", "0.1u", "100n" are equal), else text. */
export function valueKey(part) {
  const p = refPrefix(part.ref)
  const v = String(part.value ?? '').trim()
  if (['R', 'C', 'L', 'CP', 'FB'].includes(p)) {
    const m = /^([\d.]+)\s*([pnuµmkKMR]?)(\d*)/.exec(v.replace(',', '.'))
    if (m) {
      const mult = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, R: 1, '': 1 }[m[2]] ?? 1
      const n = Number(m[3] ? `${m[1]}.${m[3]}` : m[1]) * mult
      return `${p[0]}:${Number(n.toPrecision(4))}`
    }
  }
  return `${p}:${v.toLowerCase()}`
}

/**
 * Parts whose value appears on the board in more than one size (100 nF in 0402 and 0805):
 * ref -> [{ code, refs }] for the other sizes. These are easy to mix up at the bench.
 */
export function sizeTwins(board) {
  const byValue = new Map()
  for (const part of Object.values(board.parts)) {
    const code = sizeInfo(part).code
    const k = valueKey(part)
    if (!byValue.has(k)) byValue.set(k, new Map())
    const m = byValue.get(k)
    if (!m.has(code)) m.set(code, [])
    m.get(code).push(part.ref)
  }
  const out = {}
  for (const m of byValue.values()) {
    if (m.size < 2) continue
    for (const [code, refs] of m) for (const r of refs) out[r] = [...m].filter(([c]) => c !== code).map(([c, rs]) => ({ code: c, refs: rs }))
  }
  return out
}

/** Chip sizes used on the board for the same kind of part (R, C, L, D), smallest first. */
export function chipSizesOnBoard(board, prefix) {
  const codes = new Set()
  for (const part of Object.values(board.parts)) {
    if (refPrefix(part.ref)[0] !== prefix[0]) continue
    const s = sizeInfo(part)
    if (s.family === 'chip') codes.add(s.code)
  }
  return [...codes].sort((a, b) => CHIP_SIZES[a][0] - CHIP_SIZES[b][0])
}

function libraryGeometry({ ref, footprint, polarity }) {
  const fp = shortFootprint(footprint)
  const full = String(footprint ?? '')
  const prefix = refPrefix(ref)
  let g

  const ipc = ipc7351(fp)
  const header = /PinHeader_(\d+)x(\d+)_P([\d.]+)mm/i.exec(fp)
  const axial = /Axial.*?L([\d.]+)mm_D([\d.]+)mm_P([\d.]+)mm(?:_(Horizontal|Vertical))?/i.exec(fp) ?? (/AXIAL-?0?\.(\d)/i.test(fp) ? [null, 6.3, 2.5, Number(/AXIAL-?0?\.(\d)/i.exec(fp)[1]) * 2.54, 'Horizontal'] : null)
  const disc = /C_Disc_D([\d.]+)mm_W([\d.]+)mm_P([\d.]+)mm/i.exec(fp)
  const film = /C_Rect_L([\d.]+)mm_W([\d.]+)mm_P([\d.]+)mm/i.exec(fp)
  const radial = /CP_Radial_D([\d.]+)mm_P([\d.]+)mm/i.exec(fp) ?? (/\bRB([\d.]+)-([\d.]+)/i.exec(fp) ? [null, /\bRB([\d.]+)-([\d.]+)/i.exec(fp)[2], /\bRB([\d.]+)-([\d.]+)/i.exec(fp)[1]] : null)
  const tantCase = /(?:Case|Tant\w*)[_ -]?([RSATBUCWVDYXE])\b/i.exec(fp)
  const soic = /(?:SOIC|SO|TSSOP|MSOP|SSOP)-?(\d+)(?:_([\d.]+)x([\d.]+)mm)?(?:.*_P([\d.]+)mm)?/i.exec(fp)
  const son = /(?:^|[^A-Z])(?:[UVWX]?DFN|[VWUT]?SON)-?(\d+)(?:.*?_([\d.]+)x([\d.]+)mm)?/i.exec(fp)
  const qfn = /(?:QFN)-?(\d+)(?:.*?_([\d.]+)x([\d.]+)mm)?/i.exec(fp)
  const eia = /EIA-(\d{2})(\d{2})/i.exec(fp)

  const thtPads = (P, d) => [{ ...rect(0, 0, d + 0.8, d + 0.8, 1), drill: d }, { ...rect(P, 0, d + 0.8, d + 0.8, 2, 'circle'), drill: d }]
  if (ipc?.kind === 'chip' || ipc?.kind === 'tant' || ipc?.kind === 'diode') {
    const { pw, ph, px } = chipPads(ipc.L, ipc.W)
    g = { family: 'chip2', body: { w: ipc.L, h: ipc.W }, pads: [rect(-px, 0, pw, ph, 1), rect(px, 0, pw, ph, 2)], H: ipc.H }
  } else if (ipc?.kind === 'elec') {
    g = { family: 'chip2', body: { w: ipc.L, h: ipc.W }, pads: [rect(-ipc.L * 0.42, 0, ipc.L * 0.4, ipc.L * 0.3, 1), rect(ipc.L * 0.42, 0, ipc.L * 0.4, ipc.L * 0.3, 2)], H: ipc.H, elec: true }
  } else if (ipc?.kind === 'soic') {
    const bodyW = Math.max(1, ipc.span - 2.1)
    g = { family: 'soic', ...dualRow(ipc.pins, ipc.pitch, ipc.span / 2 - 0.5, 1.3, ipc.pitch * 0.47, bodyW, (ipc.pins / 2) * ipc.pitch + 0.4), H: ipc.H }
  } else if (ipc?.kind === 'qfn' || ipc?.kind === 'qfp') {
    const per = Math.max(1, Math.floor(ipc.pins / 4))
    const s2 = ipc.kind === 'qfn' ? ipc.L : ipc.L - 2.0
    const pads = []
    const off = ((per - 1) * ipc.pitch) / 2
    const edge = ipc.kind === 'qfn' ? ipc.L / 2 : ipc.L / 2 - 0.5
    let pin = 1
    for (let i = 0; i < per; i++) pads.push(rect(-edge, off - i * ipc.pitch, 0.8, ipc.pitch * 0.5, pin++))
    for (let i = 0; i < per; i++) pads.push(rect(-off + i * ipc.pitch, -edge, ipc.pitch * 0.5, 0.8, pin++))
    for (let i = 0; i < per; i++) pads.push(rect(edge, -off + i * ipc.pitch, 0.8, ipc.pitch * 0.5, pin++))
    for (let i = 0; i < per; i++) pads.push(rect(off - i * ipc.pitch, edge, ipc.pitch * 0.5, 0.8, pin++))
    g = { family: 'qfn', body: { w: s2, h: s2 }, pads, H: ipc.H }
  } else if (ipc?.kind === 'sot') {
    const pads = ipc.pins === 3 ? [rect(-ipc.span / 2 + 0.3, ipc.pitch, 1.1, 0.6, 1), rect(-ipc.span / 2 + 0.3, -ipc.pitch, 1.1, 0.6, 2), rect(ipc.span / 2 - 0.3, 0, 1.1, 0.6, 3)] : dualRow(ipc.pins % 2 ? ipc.pins + 1 : ipc.pins, ipc.pitch, ipc.span / 2 - 0.3, 1.1, 0.6, 1.6, 2.9).pads.slice(0, ipc.pins)
    g = { family: 'sot23', body: { w: Math.max(1.2, ipc.span - 1.2), h: (Math.ceil(ipc.pins / 2) - 1) * ipc.pitch + 1.0 }, pads, H: ipc.H }
  } else if (axial) {
    const [, L, D, P, orient] = axial
    const vertical = /Vertical/i.test(orient ?? '')
    g = { family: 'axial', body: vertical ? { w: Number(D), h: Number(D), cx: 0, cy: 0 } : { w: Number(L), h: Number(D), cx: Number(P) / 2, cy: 0 }, pads: thtPads(Number(P), 0.8), tht: true, H: vertical ? Number(L) + 1 : Number(D) + 0.6, vertical }
  } else if (disc) {
    const [, D, W, P] = disc
    g = { family: 'disc', body: { w: Number(D), h: Number(W), cx: Number(P) / 2, cy: 0 }, pads: thtPads(Number(P), 0.8), tht: true, H: Number(D) + 1.5 }
  } else if (film) {
    const [, L, W, P] = film
    g = { family: 'film', body: { w: Number(L), h: Number(W), cx: Number(P) / 2, cy: 0 }, pads: thtPads(Number(P), 0.8), tht: true, H: Math.max(4, Number(W) * 2.4) }
  } else if (radial) {
    const D = Number(radial[1])
    const P = Number(radial[2])
    const heightByD = [[4, 7], [5, 11], [6.3, 11], [8, 11.5], [10, 16], [12.5, 20], [16, 25], [18, 35], [Infinity, 40]].find(([d]) => D <= d)[1]
    g = { family: 'radial', body: { w: D, h: D, cx: P / 2, cy: 0 }, pads: thtPads(P, D >= 10 ? 1.0 : 0.8), tht: true, H: heightByD }
  } else if (header) {
    const cols = Number(header[1])
    const rows = Number(header[2])
    const p = Number(header[3])
    const pads = []
    let pin = 1
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) pads.push(rect(c * p, 0 - r * p, 1.7, 1.7, pin, pin++ === 1 ? 'rect' : 'circle'))
    const w = cols * p
    const h = rows * p
    g = { family: 'header', body: { w, h, cx: ((cols - 1) * p) / 2, cy: (-(rows - 1) * p) / 2 }, pads, tht: true, drill: 1.0 }
  } else if (/SOT-?223/i.test(fp)) {
    g = {
      family: 'sot223',
      body: { w: 3.5, h: 6.5 },
      pads: [rect(-3.15, 2.3, 2.0, 1.5, 1), rect(-3.15, 0, 2.0, 1.5, 2), rect(-3.15, -2.3, 2.0, 1.5, 3), rect(3.15, 0, 2.0, 3.8, 4)],
    }
  } else if (/SOT-?23/i.test(fp)) {
    const n = Number(/SOT-?23-(\d)/i.exec(fp)?.[1] ?? 3)
    const pads =
      n === 3
        ? [rect(-1.14, 0.95, 1.3, 0.6, 1), rect(-1.14, -0.95, 1.3, 0.6, 2), rect(1.14, 0, 1.3, 0.6, 3)]
        : dualRow(n === 5 ? 6 : n, 0.95, 1.14, 1.3, 0.6, 1.6, 2.9).pads.slice(0, n)
    g = { family: 'sot23', body: { w: 1.6, h: 2.9 }, pads }
  } else if (soic && !/QFN|DFN/i.test(fp)) {
    const n = Number(soic[1])
    const bodyW = Number(soic[2] ?? 3.9)
    const bodyL = Number(soic[3] ?? (n / 2) * 1.27 + 0.1)
    const pitch = Number(soic[4] ?? (/TSSOP|MSOP|SSOP/i.test(fp) ? 0.65 : 1.27))
    const padX = bodyW / 2 + (pitch >= 1 ? 0.75 : 0.6)
    g = { family: 'soic', ...dualRow(n, pitch, padX, pitch >= 1 ? 1.55 : 1.2, pitch * 0.47, bodyW, bodyL) }
  } else if (son) {
    // DFN / SON: pins on two sides, an exposed pad under the middle.
    const n = Number(son[1])
    const [a, b] = [Number(son[2] ?? 3), Number(son[3] ?? son[2] ?? 3)]
    const pitch = Number(/_P([\d.]+)mm/i.exec(fp)?.[1] ?? 0.5)
    const [bw, bl] = [Math.min(a, b), Math.max(a, b)]
    const per = Math.floor(n / 2)
    const rows = dualRow(per * 2, pitch, bw / 2 - 0.2, 0.6, pitch * 0.55, bw, bl)
    g = { family: 'qfn', ...rows, pads: [...rows.pads, rect(0, 0, bw * 0.45, Math.min(bl * 0.8, per * pitch * 0.9), 0)] }
  } else if (qfn) {
    const n = Number(qfn[1])
    const s = Number(qfn[2] ?? 4)
    const per = Math.max(1, Math.round(n / 4))
    const pitch = Math.min(0.65, (s - 0.6) / per)
    const pads = []
    const off = ((per - 1) * pitch) / 2
    let pin = 1
    for (let i = 0; i < per; i++) pads.push(rect(-s / 2, off - i * pitch, 0.7, pitch * 0.5, pin++))
    for (let i = 0; i < per; i++) pads.push(rect(-off + i * pitch, -s / 2, pitch * 0.5, 0.7, pin++))
    for (let i = 0; i < per; i++) pads.push(rect(s / 2, -off + i * pitch, 0.7, pitch * 0.5, pin++))
    for (let i = 0; i < per; i++) pads.push(rect(off - i * pitch, s / 2, pitch * 0.5, 0.7, pin++))
    pads.push(rect(0, 0, s * 0.55, s * 0.55, 0))
    g = { family: 'qfn', body: { w: s, h: s }, pads }
  } else if (/\bD_SMA\b|DO-?214AC/i.test(fp)) {
    g = { family: 'chip2', body: { w: 4.3, h: 2.6 }, pads: [rect(-2.0, 0, 2.5, 1.7, 1), rect(2.0, 0, 2.5, 1.7, 2)] }
  } else if (/\bD_SMB\b|DO-?214AA/i.test(fp)) {
    g = { family: 'chip2', body: { w: 4.3, h: 3.6 }, pads: [rect(-2.15, 0, 2.5, 2.3, 1), rect(2.15, 0, 2.5, 2.3, 2)] }
  } else if (eia || tantCase) {
    const [code, caseH] = eia ? [`${eia[1]}${eia[2]}`, null] : TANT_CASE[tantCase[1].toUpperCase()].map(String)
    const L = Number(code.slice(0, 2)) / 10
    const W = Number(code.slice(2)) / 10
    g = { family: 'chip2', ...twoTerminal({ L, W, pw: L * 0.42, ph: W * 0.9, px: L * 0.44 }), H: caseH ? Number(caseH) : undefined }
  } else if (/PTS645|SW_SPST|6x6/i.test(fp)) {
    g = {
      family: 'switch',
      body: { w: 6, h: 6 },
      pads: [rect(-3.98, 2.25, 1.55, 1.3, 1), rect(3.98, 2.25, 1.55, 1.3, 2), rect(-3.98, -2.25, 1.55, 1.3, 3), rect(3.98, -2.25, 1.55, 1.3, 4)],
    }
  } else if (chipCode(fp)) {
    const [L, W] = CHIP_SIZES[chipCode(fp)]
    const { pw, ph, px } = chipPads(L, W)
    g = { family: 'chip2', body: { w: L, h: W }, pads: [rect(-px, 0, pw, ph, 1), rect(px, 0, pw, ph, 2)] }
  } else if (/SOT-?89/i.test(fp)) {
    g = { family: 'sot223', body: { w: 2.5, h: 4.5 }, pads: [rect(-1.8, 1.5, 1.2, 0.6, 1), rect(-1.8, 0, 1.2, 0.6, 2), rect(-1.8, -1.5, 1.2, 0.6, 3), rect(1.2, 0, 2.6, 2.2, 4)] }
  } else if (/CP_Elec_([\d.]+)x([\d.]+)/i.test(fp)) {
    const d = Number(/CP_Elec_([\d.]+)x/i.exec(fp)[1])
    g = { family: 'chip2', body: { w: d, h: d }, pads: [rect(-d * 0.42, 0, d * 0.4, d * 0.3, 1), rect(d * 0.42, 0, d * 0.4, d * 0.3, 2)] }
  } else if (/(?:^|[_-])([\d.]+)x([\d.]+)mm/i.test(fp)) {
    // Unknown package that states its size (…_6x6mm, …_3.2x2.5mm): use it rather than a guess.
    const [, a, b] = /(?:^|[_-])([\d.]+)x([\d.]+)mm/i.exec(fp)
    const [L, W] = [Number(a), Number(b)]
    g = { family: 'generic', body: { w: L, h: W }, pads: [rect(-L * 0.4, 0, L * 0.2, W * 0.6, 1), rect(L * 0.4, 0, L * 0.2, W * 0.6, 2)] }
  } else {
    const [L, W] = CHIP_SIZES['1206']
    const { pw, ph, px } = chipPads(L, W)
    g = { family: 'generic', body: { w: L, h: W }, pads: [rect(-px, 0, pw, ph, 1), rect(px, 0, pw, ph, 2)] }
  }

  g.tht ??= false
  g.body.cx ??= 0
  g.body.cy ??= 0
  g.mark = markFor(g, polarity, prefix, full)
  return g
}

function markFor(g, polarity, prefix, full) {
  if (g.family === 'header') return { type: 'pin1', x: 0, y: 0 }
  if (!polarity?.polarized && !['U', 'IC', 'Q'].includes(prefix)) return null
  const m = polarity?.marking
  const { w, h, cx, cy } = g.body
  if (g.family === 'chip2' || g.family === 'generic') {
    if (m === 'electrolytic') return { type: 'minus', x: cx + w * 0.32, y: cy }
    if (m === 'tantalum') return { type: 'plus', x: cx - w * 0.32, y: cy }
    return { type: 'cathode', x: cx - w * 0.32, y: cy }
  }
  // Chips: dot near pin 1 (top-left in KiCad orientation).
  return { type: 'pin1', x: cx - w / 2 + Math.min(w, h) * 0.22, y: cy + h / 2 - Math.min(w, h) * 0.22 }
}

/**
 * Where the alignment marker goes, in the part frame: just outside the footprint, a dot at the
 * pin-1 corner or a bar at the banded end (cathode, + or −). Shared by the 3D board and the
 * close-up so both panels show the same mark in the same place.
 */
export function markerOutside(g, ex = packageExtent(g)) {
  const mk = g.mark
  if (!mk) return null
  const gap = Math.max(0.25, Math.min(ex.w, ex.h) * 0.15) + 0.45
  const sx = Math.sign(mk.x - ex.cx) || -1
  const sy = Math.sign(mk.y - ex.cy) || 1
  if (mk.type === 'pin1') {
    const r = Math.min(0.8, Math.max(0.2, Math.min(ex.w, ex.h) * 0.1))
    return { shape: 'dot', x: ex.cx + sx * (ex.w / 2 + gap * 0.8), y: ex.cy + sy * (ex.h / 2 + gap * 0.8), r }
  }
  if (mk.axis === 'y') {
    const t = Math.min(0.5, Math.max(0.14, ex.h * 0.08))
    return { shape: 'bar', x: ex.cx, y: ex.cy + sy * (ex.h / 2 + gap), w: ex.w, h: t }
  }
  const t = Math.min(0.5, Math.max(0.14, ex.w * 0.08))
  return { shape: 'bar', x: ex.cx + sx * (ex.w / 2 + gap), y: ex.cy, w: t, h: ex.h }
}

/** Axis-aligned extent of body + pads in the part frame (before rotation). */
export function packageExtent(g) {
  let minX = g.body.cx - g.body.w / 2
  let maxX = g.body.cx + g.body.w / 2
  let minY = g.body.cy - g.body.h / 2
  let maxY = g.body.cy + g.body.h / 2
  for (const p of g.pads) {
    minX = Math.min(minX, p.x - p.w / 2)
    maxX = Math.max(maxX, p.x + p.w / 2)
    minY = Math.min(minY, p.y - p.h / 2)
    maxY = Math.max(maxY, p.y + p.h / 2)
  }
  return { minX, maxX, minY, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY }
}

/**
 * Part frame -> board (top view, Y up): mirror for bottom-side parts (KiCad/Allegro flip the
 * footprint left-right), rotate `rot` degrees counter-clockwise, move to the placement point.
 */
export function toBoard(pt, loc) {
  const a = (loc.rot * Math.PI) / 180
  const x = loc.side === 'bottom' ? -pt.x : pt.x
  return { x: loc.x + x * Math.cos(a) - pt.y * Math.sin(a), y: loc.y + x * Math.sin(a) + pt.y * Math.cos(a) }
}

/** Inverse of toBoard. */
export function toLocal(pt, loc) {
  const a = (-loc.rot * Math.PI) / 180
  const dx = pt.x - loc.x
  const dy = pt.y - loc.y
  const x = dx * Math.cos(a) - dy * Math.sin(a)
  return { x: loc.side === 'bottom' ? -x : x, y: dx * Math.sin(a) + dy * Math.cos(a) }
}

// ---------------- real pads (IPC-356) ----------------

function applyRealPads(g, part) {
  const local = part.pads.map((p) => {
    const c = toLocal(p, part.loc)
    // Pad sizes come in board axes; swap them back when the part is turned 90/270.
    const turned = Math.round(part.loc.rot / 90) % 2 === 1
    return { x: c.x, y: c.y, w: turned ? p.h : p.w, h: turned ? p.w : p.h, pin: p.pin, shape: p.shape, drill: p.drill }
  })
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of local) {
    minX = Math.min(minX, p.x - p.w / 2)
    maxX = Math.max(maxX, p.x + p.w / 2)
    minY = Math.min(minY, p.y - p.h / 2)
    maxY = Math.max(maxY, p.y + p.h / 2)
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  if (g.family === 'generic') {
    // Unknown package: the body covers the pad field (a little inside it).
    g.body = { w: Math.max(0.6, (maxX - minX) * 0.9), h: Math.max(0.6, (maxY - minY) * 0.9), cx, cy }
  } else {
    const dx = cx - (g.body.cx ?? 0)
    const dy = cy - (g.body.cy ?? 0)
    g.body = { ...g.body, cx, cy }
    if (g.mark) g.mark = { ...g.mark, x: g.mark.x + dx, y: g.mark.y + dy }
  }
  g.pads = local
  g.tht = local.some((p) => p.drill)
  g.real = true
}

// ---------------- 3D: style and height ----------------

/** USB receptacles known by maker part number only ("CONN_10118192-0002LF_AMP"): micro-B, A and C. */
export const USB_MICRO_B = /1011819\d|1010359\d|10104110|47346|47589|105017|105133|USB30[78]\d|USB3140|ZX62/i
export const USB_A = /67643|48037|292303|1001-011-01101|61400826021|USB10[46]\d/i
export const USB_C = /USB4[01]\d5|CX70|1240161\d|1240154\d|1240183\d|DX07|TYPE-?C-?31-?M/i
const USB_PART = new RegExp([USB_MICRO_B, USB_A, USB_C].map((r) => r.source).join('|'), 'i')

function styleFor(g, part) {
  const p = refPrefix(part.ref)
  const fp = String(part.footprint ?? '')
  const m = part.polarity?.marking
  if (g.family === 'header') return 'header'
  if (g.family === 'axial') return p === 'D' ? 'axial-diode' : 'axial'
  if (g.family === 'disc') return 'disc'
  if (g.family === 'film') return 'film'
  if (g.family === 'radial' || g.elec) return 'elec'
  if (g.family === 'switch') return 'switch'
  if (/CP_Elec/i.test(fp) || m === 'electrolytic') return 'elec'
  if (m === 'tantalum') return 'tant'
  if (p === 'LED' || /LED/i.test(fp)) return 'led'
  if (['soic', 'qfn', 'sot23', 'sot223'].includes(g.family)) return 'ic'
  if (p === 'D') return 'diode'
  if (g.family === 'chip2') return p === 'C' ? 'cap' : p === 'L' || p === 'FB' ? 'ind' : 'res'
  if (/USB|CX70|TYPE.?C|HDMI|RJ45|DC.?JACK/i.test(fp) || USB_PART.test(fp)) return 'usb'
  if (/FPC|FFC|DF56|FH12|FH19|FH26|ZIF/i.test(fp)) return 'fpc'
  if (['J', 'P', 'CN', 'CON'].includes(p)) return 'connector'
  if (['U', 'IC'].includes(p)) return 'ic'
  return 'generic'
}

// Seated heights (mm), typical datasheet values. Thick-film resistors by size:
const RES_H = { '008004': 0.1, '01005': 0.13, '0201': 0.23, '0402': 0.35, '0603': 0.45, '0805': 0.5, 1008: 0.55, 1206: 0.55, 1210: 0.55, 1806: 0.55, 1808: 0.55, 1812: 0.55, 1825: 0.55, 2010: 0.55, 2220: 0.6, 2225: 0.6, 2512: 0.55, 2920: 0.6 }
// MLCC thickness grows with capacitance for each size: [limit in farads, height] steps.
const CAP_H = {
  '008004': [[Infinity, 0.125]], '01005': [[Infinity, 0.2]], '0201': [[Infinity, 0.3]], '0402': [[Infinity, 0.5]],
  '0603': [[1e-6, 0.8], [Infinity, 0.8]],
  '0805': [[10e-9, 0.6], [1e-6, 0.85], [Infinity, 1.25]],
  1008: [[Infinity, 1.6]],
  1206: [[100e-9, 0.85], [2.2e-6, 1.15], [Infinity, 1.6]],
  1210: [[1e-6, 1.25], [10e-6, 2.0], [Infinity, 2.5]],
  1806: [[Infinity, 1.25]], 1808: [[Infinity, 1.6]], 1812: [[1e-6, 1.6], [Infinity, 2.0]], 1825: [[Infinity, 2.0]],
  2010: [[Infinity, 1.6]], 2220: [[Infinity, 2.5]], 2225: [[Infinity, 2.5]], 2512: [[Infinity, 1.6]], 2920: [[Infinity, 2.5]],
}
const LED_H = { '0402': 0.4, '0603': 0.6, '0805': 0.8, 1206: 1.1 }
const IND_H = { '0201': 0.3, '0402': 0.5, '0603': 0.8, '0805': 1.0, 1008: 1.8, 1206: 1.1, 1210: 2.0, 1812: 3.0, 2220: 3.5 }

/** "100nF", "4.7u", "4u7", "10 µF" -> farads (or the bare number). */
function engValue(v) {
  const m = /([\d.]+)\s*([pnuµmk]?)(\d*)\s*F?/i.exec(String(v ?? '').replace(',', '.'))
  if (!m) return null
  const mult = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, m: 1e-3, k: 1e3, '': 1 }[m[2].toLowerCase() === 'µ' ? 'µ' : m[2].toLowerCase()] ?? 1
  return Number(m[3] ? `${m[1]}.${m[3]}` : m[1]) * mult
}

/** Typical seated height in mm, from datasheet values for each package family. */
function heightFor(g, part) {
  const fp = String(part.footprint ?? '')
  if (g.H) return g.H
  const code = chipCode(fp)
  switch (g.style) {
    case 'res':
      return RES_H[code] ?? 0.5
    case 'cap': {
      const steps = CAP_H[code]
      if (!steps) return 1.0
      const f = engValue(part.value)
      return (steps.find(([limit]) => f == null || f <= limit) ?? steps[steps.length - 1])[1]
    }
    case 'led':
      return LED_H[code] ?? 0.8
    case 'ind':
      return IND_H[code] ?? 1.0
    case 'tant': {
      const named = /EIA-\d{4}-(\d{2})/i.exec(fp)
      if (named) return Number(named[1]) / 10
      return { 3216: 1.6, 3528: 1.9, 6032: 2.5, 7343: 2.8 }[/EIA-(\d{4})/i.exec(fp)?.[1]] ?? 1.8
    }
    case 'elec':
      return Number(/CP_Elec_[\d.]+x([\d.]+)/i.exec(fp)?.[1] ?? 5.4)
    case 'diode':
      return /SMC/i.test(fp) ? 2.5 : /SMA|SMB|DO-?214/i.test(fp) ? 2.3 : /SOD-?123/i.test(fp) ? 1.1 : /SOD-?323/i.test(fp) ? 0.9 : 1.0
    case 'ic':
      if (g.family === 'sot23') return 1.0
      if (g.family === 'sot223') return /SOT-?89/i.test(fp) ? 1.5 : 1.65
      if (g.family === 'qfn') return 0.85
      if (/TSSOP|MSOP/i.test(fp)) return 1.0
      if (/QFP/i.test(fp)) return 1.4
      if (/SOIC|SO-/i.test(fp)) return g.body.w > 4.5 ? 1.8 : 1.5
      return 1.2
    case 'header':
      return 2.5
    case 'switch':
      return 3.5
    case 'usb':
      return 3.2
    case 'fpc':
      return 1.0
    case 'connector':
      return 3.0
    default:
      return 1.0
  }
}

/** Where the polarity mark sits, in words, for the part frame after rotation (Y up). */
export function markDirection(g, rotDeg) {
  if (!g.mark) return null
  const a = (rotDeg * Math.PI) / 180
  const dx = g.mark.x - g.body.cx
  const dy = g.mark.y - g.body.cy
  const x = dx * Math.cos(a) - dy * Math.sin(a)
  const y = dx * Math.sin(a) + dy * Math.cos(a)
  const h = Math.abs(x) < 0.25 * Math.hypot(x, y) ? '' : x < 0 ? 'left' : 'right'
  const v = Math.abs(y) < 0.25 * Math.hypot(x, y) ? '' : y > 0 ? 'top' : 'bottom'
  return [v, h].filter(Boolean).join('-') || 'centre'
}
