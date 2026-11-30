import { refPrefix } from '../bom/refs.js'
import { shortFootprint } from '../bom/footprint.js'
import { IMPERIAL_TO_METRIC } from '../bom/packages.js'

// Models from the KiCad library that could be right for a part, ranked by how well their names
// match what the app knows about it (footprint words, pin count, pitch, chip size, body size).
// The AI name check picks from these, so it can only choose models that exist.

const LIBS_BY_PREFIX = {
  R: [/^Resistor_/],
  RN: [/^Resistor_/],
  C: [/^Capacitor_/],
  CP: [/^Capacitor_/],
  L: [/^Inductor_/],
  FB: [/^Inductor_/, /^Ferrite/],
  D: [/^Diode_/, /^LED_/, /^Package_TO_SOT_SMD$/],
  LED: [/^LED_/],
  U: [/^Package_/, /^Module/, /^Sensor/, /^RF_/],
  IC: [/^Package_/, /^Module/],
  Q: [/^Package_TO_SOT/, /^Package_SO$/, /^Package_DFN_QFN$/],
  J: [/^Connector/],
  P: [/^Connector/],
  CN: [/^Connector/],
  SW: [/^Button_Switch/],
  Y: [/^Crystal$/, /^Oscillator$/],
  X: [/^Crystal$/, /^Oscillator$/],
  F: [/^Fuse$/],
  BZ: [/^Buzzer_Beeper$/],
  LS: [/^Buzzer_Beeper$/],
  BT: [/^Battery$/],
}

const STYLE_WORDS = { usb: ['usb', 'receptacle', 'type', 'c'], fpc: ['fpc', 'ffc', 'fh12', 'fh19'], header: ['pinheader'], switch: ['sw', 'switch'], elec: ['cp', 'elec'], led: ['led'] }

const words = (s) =>
  String(s)
    .toLowerCase()
    .split(/[^a-z0-9.]+/)
    .flatMap((w) => [w, ...w.split(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/)])
    .filter((w) => w.length > 1 || /\d/.test(w))

/**
 * Up to `limit` model paths ("Lib.3dshapes/Name.wrl") for a part.
 * @param facts { pins, pitch, chip (EIA code), body: { w, h }, style }
 */
export function modelCandidates(index, part, facts, limit = 8) {
  const fp = shortFootprint(part.footprint)
  const mine = new Set([...words(fp), ...words(part.value ?? ''), ...(STYLE_WORDS[facts.style] ?? [])])
  const libs = LIBS_BY_PREFIX[refPrefix(part.ref)] ?? LIBS_BY_PREFIX[refPrefix(part.ref).slice(0, 1)] ?? []
  const metric = facts.chip ? IMPERIAL_TO_METRIC[facts.chip] : null
  const scored = []
  for (const [lib, names] of Object.entries(index.libs)) {
    const libBonus = libs.some((re) => re.test(lib)) ? 3 : 0
    if (!libBonus && libs.length && facts.chip) continue // a chip part only ever needs a chip library
    for (const name of names) {
      let s = libBonus
      const n = name.toLowerCase()
      for (const w of new Set(words(name))) if (mine.has(w)) s += /^\d+$/.test(w) ? 1 : 2
      if (facts.pins && new RegExp(`(^|[^0-9.x])${facts.pins}(?![0-9.])`).test(n)) s += 2
      if (facts.pitch && n.includes(`p${facts.pitch}mm`)) s += 2
      if (facts.chip) s += n.includes(`_${facts.chip}_`) || (metric && n.includes(`${metric}metric`)) ? 5 : -5
      const dm = /_(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)mm/.exec(n)
      if (dm && facts.body) {
        const [a, b] = [Number(dm[1]), Number(dm[2])].sort((x, y) => y - x)
        const [w, h] = [facts.body.w, facts.body.h].sort((x, y) => y - x)
        const err = Math.abs(a - w) / w + Math.abs(b - h) / h
        s += err < 0.15 ? 3 : err > 0.6 ? -2 : 0
      }
      if (s > 3) scored.push([s, `${lib}.3dshapes/${name}.wrl`])
    }
  }
  return scored
    .sort((a, b) => b[0] - a[0] || a[1].length - b[1].length)
    .slice(0, limit)
    .map(([, p]) => p)
}
