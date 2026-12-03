import { refPrefix } from '../bom/refs.js'
import { shortFootprint } from '../bom/footprint.js'
import { IMPERIAL_TO_METRIC, USB_MICRO_B, USB_A, USB_C } from '../bom/packages.js'
import { findModel } from './kicad.js'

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

/** Every plausible model with its score and what its name agrees on, best first. */
function scoreModels(index, part, facts) {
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
      let shared = 0
      for (const w of new Set(words(name)))
        if (mine.has(w)) {
          s += /^\d+$/.test(w) ? 1 : 2
          if (!/^\d+$/.test(w)) shared++
        }
      const pins = Boolean(facts.pins && new RegExp(`(^|[^0-9.x])${facts.pins}(?![0-9.])`).test(n))
      if (pins) s += 2
      const namedPitch = /_p(\d+(?:\.\d+)?)mm/.exec(n)
      const pitch = namedPitch ? Boolean(facts.pitch && Math.abs(Number(namedPitch[1]) - facts.pitch) < 0.03) : null
      if (pitch) s += 2
      if (facts.chip) s += n.includes(`_${facts.chip}_`) || (metric && n.includes(`${metric}metric`)) ? 5 : -5
      const dm = /_(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)mm/.exec(n)
      let dims = null
      if (dm && facts.body) {
        const [a, b] = [Number(dm[1]), Number(dm[2])].sort((x, y) => y - x)
        const [w, h] = [facts.body.w, facts.body.h].sort((x, y) => y - x)
        const err = Math.abs(a - w) / w + Math.abs(b - h) / h
        dims = err < 0.2
        s += err < 0.15 ? 3 : err > 0.6 ? -2 : 0
      }
      if (s > 3) scored.push({ s, path: findModel(index, `${lib}.3dshapes/${name}`) ?? `${lib}.3dshapes/${name}.wrl`, lib: libBonus > 0, shared, pins, pitch, dims })
    }
  }
  return scored.sort((a, b) => b.s - a.s || a.path.length - b.path.length)
}

/**
 * Up to `limit` model paths ("Lib.3dshapes/Name.wrl") for a part.
 * @param facts { pins, pitch, chip (EIA code), body: { w, h }, style, height }
 */
export function modelCandidates(index, part, facts, limit = 8) {
  return scoreModels(index, part, facts)
    .slice(0, limit)
    .map((c) => c.path)
}

const CHIP_LIBS = { res: ['Resistor_SMD', 'R'], cap: ['Capacitor_SMD', 'C'], ind: ['Inductor_SMD', 'L'], led: ['LED_SMD', 'LED'], diode: ['Diode_SMD', 'D'] }

/**
 * The standard KiCad model for a part, decided without AI, or null:
 *  - chip parts by size code and kind: an 0402 capacitor is Capacitor_SMD C_0402_1005Metric,
 *    whatever the footprint is called (C0402, CAPC1005X55N, 0402_C ...);
 *  - tantalum capacitors by EIA case and height;
 *  - other packages only when one model's name agrees on everything the app measured: its
 *    library fits the part, it shares a package word, and pin count, pitch and body size match.
 * Whatever this picks is still measured against the pads before it is used.
 */
export function standardModel(index, part, facts) {
  const prefix = refPrefix(part.ref)
  const text = `${shortFootprint(part.footprint)} ${part.value ?? ''}`
  if (facts.chip) {
    const metric = IMPERIAL_TO_METRIC[facts.chip]
    if (facts.style === 'tant' && metric) {
      const tants = (index.libs.Capacitor_Tantalum_SMD ?? []).filter((n) => n.startsWith(`CP_EIA-${metric}-`))
      const byHeight = (n) => Math.abs(Number(/CP_EIA-\d{4}-(\d+)/.exec(n)?.[1] ?? 0) / 10 - (facts.height ?? 0))
      const best = tants.sort((a, b) => byHeight(a) - byHeight(b) || Number(!/Kemet/.test(a)) - Number(!/Kemet/.test(b)))[0]
      if (best) return `Capacitor_Tantalum_SMD.3dshapes/${best}.wrl`
    }
    let kind = facts.style
    if (/\bLED/i.test(text) || prefix === 'LED') kind = 'led'
    else if (/^(R|RN)$/.test(prefix)) kind = 'res'
    else if (/^(L|FB)$/.test(prefix)) kind = 'ind'
    else if (prefix === 'F') return findModel(index, `Fuse.3dshapes/Fuse_${facts.chip}_${metric}Metric.wrl`) ?? findModel(index, `Resistor_SMD.3dshapes/R_${facts.chip}_${metric}Metric.wrl`)
    else if (prefix === 'D' && kind !== 'led') kind = 'diode'
    else if (/^C/.test(prefix) && kind !== 'tant') kind = 'cap'
    const [lib, pre] = CHIP_LIBS[kind] ?? []
    return lib ? findModel(index, `${lib}.3dshapes/${pre}_${facts.chip}_${metric}Metric.wrl`) : null
  }
  return packageRule(index, part, facts)
}

/** First model in `lib` passing `test`, preferring plain names (no hand-solder or SMD-pin variants). */
function pick(index, lib, test) {
  const odd = /Handsoldering|HandSolder|ThermalVias|Pin1Left|Pin1Right|_SMD|Pitch\d/i
  const names = (index.libs[lib] ?? []).filter(test).sort((a, b) => Number(odd.test(a)) - Number(odd.test(b)) || a.length - b.length)
  return names.length ? findModel(index, `${lib}.3dshapes/${names[0]}`) : null
}

// Body size and pitch from a name: "3.9x4.9mm", "P1.27mm", or EasyEDA / LCSC's
// "SOP-8_L4.9-W3.9-P1.27-LS6.0" (length, width, pitch, lead span).
const dimsOf = (t) => {
  const m = /(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)MM/.exec(t)
  if (m) return [Number(m[1]), Number(m[2])]
  const e = /(?:^|[-\s])L(\d+(?:\.\d+)?)-W(\d+(?:\.\d+)?)(?![\d.])/.exec(t)
  return e ? [Number(e[2]), Number(e[1])] : null
}
const pitchIn = (t) => Number(/_P(\d+(?:\.\d+)?)MM|PITCH(\d+(?:\.\d+)?)|-W\d+(?:\.\d+)?-P(\d+(?:\.\d+)?)(?![\d.])/.exec(t)?.slice(1).find(Boolean) ?? 0) || null
// Sizes in names are rounded differently (5.3x5.3mm vs 5.275x5.275mm): equal within 0.15 mm.
const sameDims = (name, d) => {
  if (!d) return true
  const m = /_(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)mm/i.exec(name)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  const near = (x, y) => Math.abs(x - y) <= 0.15
  return (near(a, d[0]) && near(b, d[1])) || (near(a, d[1]) && near(b, d[0]))
}
const samePitch = (name, p) => !p || new RegExp(`_P${p}mm|Pitch${p}mm`, 'i').test(name)

/**
 * Standard packages by their names, whatever tool named the footprint: SOT-23-3 is SOT-23,
 * SO-8 / SOIC-8 / SOIC127P600X175-8N is SOIC-8_3.9x4.9mm, DO-214AC is D_SMA, and so on.
 * Only names that say the package; anything else is left to the AI check.
 */
function packageRule(index, part, facts) {
  const t = `${shortFootprint(part.footprint)} ${part.footprint ?? ''}`.toUpperCase().replace(/_/g, '-')
  const prefix = refPrefix(part.ref)
  const SOT = 'Package_TO_SOT_SMD'
  let m
  // SOT and SC packages (most specific first).
  if ((m = /TSOT-?23(?:-(\d))?(?!\d)/.exec(t))) return findModel(index, `${SOT}.3dshapes/TSOT-23${m[1] && m[1] !== '3' ? `-${m[1]}` : ''}.wrl`)
  if (/SOT-?223/.test(t)) return findModel(index, `${SOT}.3dshapes/SOT-223.wrl`)
  if (/SOT-?89(?!\d)/.test(t)) return findModel(index, `${SOT}.3dshapes/SOT-89-3.wrl`)
  if (/SOT-?143/.test(t)) return findModel(index, `${SOT}.3dshapes/SOT-143.wrl`)
  if (/SOT-?363|SC-?70-6|SC-?88(?!\d)/.test(t)) return findModel(index, `${SOT}.3dshapes/SOT-363_SC-70-6.wrl`)
  if (/SOT-?353|SC-?70-5/.test(t)) return findModel(index, `${SOT}.3dshapes/SOT-353_SC-70-5.wrl`)
  if (/SOT-?343|SC-?70-4/.test(t)) return findModel(index, `${SOT}.3dshapes/SOT-343_SC-70-4.wrl`)
  if (/SOT-?323|SC-?70(?![-\d])/.test(t)) return findModel(index, `${SOT}.3dshapes/SOT-323_SC-70.wrl`)
  if ((m = /SOT-?(523|543|553|563|665|666|883|886|963)(?!\d)/.exec(t))) return findModel(index, `${SOT}.3dshapes/SOT-${m[1]}.wrl`)
  if (/SC-?59/.test(t)) return findModel(index, `${SOT}.3dshapes/SC-59.wrl`)
  if ((m = /SOT-?23(?:-?(\d))?(?!\d)/.exec(t))) {
    const n = m[1] ?? (facts.pins > 3 && facts.pins <= 8 ? String(facts.pins) : '3')
    return findModel(index, `${SOT}.3dshapes/${n === '3' ? 'SOT-23' : `SOT-23-${n}`}.wrl`)
  }
  // Diode packages.
  if ((m = /SOD-?(123F|123|323F|323|523|923|110)(?!\d)/.exec(t))) return findModel(index, `Diode_SMD.3dshapes/D_SOD-${m[1]}.wrl`)
  if (/^(D|TVS|ZD)$/.test(prefix) || facts.style === 'diode') {
    if (/DO-?214AC|(^|[^A-Z])SMA(?![A-Z0-9])/.test(t)) return findModel(index, 'Diode_SMD.3dshapes/D_SMA.wrl')
    if (/DO-?214AA|(^|[^A-Z])SMB(?![A-Z0-9])/.test(t)) return findModel(index, 'Diode_SMD.3dshapes/D_SMB.wrl')
    if (/DO-?214AB|(^|[^A-Z])SMC(?![A-Z0-9])/.test(t)) return findModel(index, 'Diode_SMD.3dshapes/D_SMC.wrl')
    if (/MINIMELF|SOD-?80/.test(t)) return findModel(index, 'Diode_SMD.3dshapes/D_MiniMELF.wrl')
    if (/MELF/.test(t)) return findModel(index, 'Diode_SMD.3dshapes/D_MELF.wrl')
  }
  // Gull-wing ICs. SOP is SOIC by another name; ESOP / HSOP / "-EP" have a thermal pad.
  const ipc = /SOIC(\d+)P(\d+)X\d+-(\d+)/.exec(t)
  if (ipc || (m = /(^|[^A-Z])(?:[EH]?SOP|SO(?:IC)?)-?(\d+)(?!\d)/.exec(t))) {
    const n = ipc ? ipc[3] : m[2]
    const d = dimsOf(t)
    if (/(^|[^A-Z])[EH]SOP|-EP(?![A-Z])|-1EP|POWERPAD/.test(t)) {
      const ep = pick(index, 'Package_SO', (x) => new RegExp(`^(SOIC|SOP)-${n}-1EP_`).test(x) && sameDims(x, d ?? [3.9, 4.9]))
      if (ep) return ep
    }
    if (d) return pick(index, 'Package_SO', (x) => new RegExp(`^SOIC-${n}W?_`).test(x) && sameDims(x, d))
    const wide = ipc ? Number(ipc[2]) / 100 > 8 : /(^|[^A-Z])W(?![A-Z])|-W-|300MIL|7\.5X|SOIC-?\d+W/.test(t)
    return pick(index, 'Package_SO', (x) => new RegExp(`^SOIC-${n}${wide ? 'W' : ''}_${wide ? '7\\.5' : '3\\.9'}x`).test(x))
  }
  if ((m = /HTSSOP-?(\d+)/.exec(t))) {
    const ep = pick(index, 'Package_SO', (x) => x.startsWith(`HTSSOP-${m[1]}-1EP_`) && samePitch(x, pitchIn(t) ?? 0.65) && sameDims(x, dimsOf(t)))
    if (ep) return ep
  }
  if ((m = /TSSOP-?(\d+)/.exec(t))) return pick(index, 'Package_SO', (x) => x.startsWith(`TSSOP-${m[1]}_`) && samePitch(x, pitchIn(t) ?? 0.65) && sameDims(x, dimsOf(t)))
  if ((m = /MSOP-?(\d+)/.exec(t))) return pick(index, 'Package_SO', (x) => x.startsWith(`MSOP-${m[1]}_`) && samePitch(x, pitchIn(t)))
  if ((m = /SSOP-?(\d+)/.exec(t))) return pick(index, 'Package_SO', (x) => x.startsWith(`SSOP-${m[1]}_`) && samePitch(x, pitchIn(t)) && sameDims(x, dimsOf(t)))
  // No-lead packages: QFN (four sides) and DFN / SON (two sides), by pins, size and pitch.
  if ((m = /(?:^|[^A-Z])(?:[VWUT]?QFN)-?(\d+)/.exec(t))) {
    const d = dimsOf(t)
    return d ? pick(index, 'Package_DFN_QFN', (x) => x.startsWith(`QFN-${m[1]}`) && sameDims(x, d) && samePitch(x, pitchIn(t))) : null
  }
  if ((m = /(?:^|[^A-Z])(?:[UVWX]?DFN|[VWUT]?SON)-?(\d+)/.exec(t))) {
    const d = dimsOf(t)
    return d ? pick(index, 'Package_DFN_QFN', (x) => x.startsWith(`DFN-${m[1]}`) && sameDims(x, d) && samePitch(x, pitchIn(t))) : null
  }
  if ((m = /(LQFP|TQFP|(?:^|[^A-Z])QFP)-?(\d+)/.exec(t))) {
    const d = dimsOf(t)
    return pick(index, 'Package_QFP', (x) => /^(LQFP|TQFP)-/.test(x) && x.includes(`-${m[2]}_`) && sameDims(x, d) && samePitch(x, pitchIn(t)))
  }
  // Crystals by case size, pin headers by rows, columns and pitch.
  if (/^(Y|X|XTAL)$/.test(prefix)) {
    // The case code (3225 = 3.2 x 2.5 mm), or the size in an EasyEDA name ("L3.2-W2.5").
    const d = dimsOf(t)
    const code = /(3225|2520|2016|1612|5032|7050|6035)(?!\d)/.exec(t)?.[1] ?? (d ? `${Math.round(Math.max(...d) * 10)}${Math.round(Math.min(...d) * 10)}` : null)
    if (code) {
      const four = /4P|4-?PIN/.test(t) || facts.pins === 4
      const hit = pick(index, 'Crystal', (x) => x.startsWith(`Crystal_SMD_${code}-${four ? '4' : '2'}Pin`)) ?? pick(index, 'Crystal', (x) => x.startsWith(`Crystal_SMD_${code}-`))
      if (hit) return hit
    }
  }
  if ((m = /(?:HDR|HEADER|PINHEAD|PIN-?HEADER)[^0-9]*(\d{1,2})X(\d{1,2})/.exec(t))) {
    const pitch = /1\.27/.test(t) ? '1.27' : /2\.00|P2\.0(?!\d)|2MM/.test(t) ? '2.00' : '2.54'
    const [a, b] = [m[1], m[2].padStart(2, '0')]
    return findModel(index, `Connector_PinHeader_${pitch}mm.3dshapes/PinHeader_${a}x${b}_P${pitch}mm_Vertical.wrl`)
  }
  // USB receptacles, by name or by maker part number (KiCad has a dozen USB models, so another
  // maker's port gets the nearest one; it is still measured against the pads).
  // USB-C by how many contacts it has: 6 (power only, chargers), 16 or 24.
  if (/USB-?C(?![A-Z0-9])|TYPE-?C(?![A-Z0-9])|USB-?TYPE-?C/.test(t) || USB_C.test(t)) {
    const named = Number(/(?:^|[^0-9.])(6|16|24)-?P(?:IN)?(?![A-Z])/.exec(t)?.[1] ?? 0)
    const contacts = named || (facts.pins ? Math.max(6, facts.pins - 4) : 16)
    const order =
      contacts <= 10
        ? ['USB_C_Receptacle_GCT_USB4125-xx-x_6P_TopMnt_Horizontal', 'USB_C_Receptacle_GCT_USB4135-GF-A_6P_TopMnt_Horizontal']
        : contacts <= 18
          ? ['USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal']
          : ['USB_C_Receptacle_Amphenol_12401610E4-2A', 'USB_C_Receptacle_GCT_USB4085']
    for (const n of order) {
      const hit = findModel(index, `Connector_USB.3dshapes/${n}`)
      if (hit) return hit
    }
  }
  if (/USB-?A(?![A-Z0-9])|USB-?AF(?![A-Z0-9])|USB-?A-?F(?![A-Z0-9])|TYPE-?A(?![A-Z0-9])/.test(t) || USB_A.test(t)) return pick(index, 'Connector_USB', (x) => x.startsWith('USB_A_') && /Horizontal/.test(x))
  if (/MICRO-?USB|USB-?MICRO|MICRO-?B(?![A-Z0-9])|MICROUSB/.test(t) || USB_MICRO_B.test(t)) return findModel(index, 'Connector_USB.3dshapes/USB_Micro-B_Molex_47346-0001')
  if (/MINI-?USB|USB-?MINI|MINI-?B(?![A-Z0-9])/.test(t)) return findModel(index, 'Connector_USB.3dshapes/USB_Mini-B_Lumberg_2486_01_Horizontal')

  // Espressif modules: the WROOM-32 can and antenna outline is the same across WROOM variants.
  if (/WROOM-?(1|2|32)[A-Z]*U/.test(t)) return findModel(index, 'RF_Module.3dshapes/ESP32-WROOM-32U.wrl')
  if (/ESP32-?(S2-|S3-)?WROOM/.test(t)) return findModel(index, 'RF_Module.3dshapes/ESP32-WROOM-32.wrl')
  if (/ESP-?12[EFS]?(?!\d)/.test(t)) return findModel(index, 'RF_Module.3dshapes/ESP-12E.wrl')
  if (/ESP-?WROOM-?02|ESP32-?C3-?WROOM-?02/.test(t)) return findModel(index, 'RF_Module.3dshapes/ESP-WROOM-02.wrl')
  return null
}
