import { packageGeometry, sizeInfo } from '../bom/packages.js'
import { shortFootprint } from '../bom/footprint.js'

// How hard a part is to place by hand, from its real geometry (pads, pitch, size, height).
// The default build order puts the hardest and largest parts first, while nothing is in the
// way, small parts smallest first, and tall or through-hole parts last.

export const STAGES = [
  {
    id: 'fine',
    name: 'Fine pitch & hidden pads',
    reason: 'Hardest joints first, while nothing blocks the iron or hot air.',
  },
  {
    id: 'large',
    name: 'Large parts',
    reason: 'Many pins or lots of copper: align and heat them before small parts crowd in.',
  },
  {
    id: 'small',
    name: 'Small parts',
    reason: 'Smallest first, while their neighbours are still open. Same values together.',
  },
  {
    id: 'tall',
    name: 'Tall & through-hole',
    reason: 'They block the iron and tip the board, so they go on last.',
  },
]

const HIDDEN = /QFN|DFN|SON\b|BGA|LGA|LLP|WLCSP|PowerPAD|_EP\b|ThermalVias/i

/** Smallest centre-to-centre distance between pads of similar size (the lead pitch), in mm. */
export function pitchOf(pads) {
  const leads = pads.filter((p) => p.pin !== 0 && p.pin !== '0')
  if (leads.length < 3) return null
  // Ignore a big exposed pad: it isn't a lead.
  const areas = leads.map((p) => p.w * p.h).sort((a, b) => a - b)
  const median = areas[Math.floor(areas.length / 2)]
  const small = leads.filter((p) => p.w * p.h <= median * 3)
  let best = Infinity
  for (let i = 0; i < small.length; i++)
    for (let j = i + 1; j < small.length; j++) best = Math.min(best, Math.hypot(small[i].x - small[j].x, small[i].y - small[j].y))
  return Number.isFinite(best) ? Math.round(best * 100) / 100 : null
}

/**
 * Placement profile of one part:
 * { stage, score, pins, pitch, area, height, hidden, tht, size, why }
 * `score` ranks parts inside a stage (higher = earlier).
 */
export function placementProfile(part) {
  const g = packageGeometry(part)
  const size = sizeInfo(part, g)
  const pads = g.pads.filter((p) => !p.drill)
  const pins = g.pads.filter((p) => p.pin !== 0 && p.pin !== '0').length
  // Pitch of the surface-mount leads: a USB-C has 0.5 mm signal pads even though its shell
  // legs are through-hole.
  const pitch = pitchOf(pads.length >= 3 ? pads : g.pads)
  const area = Math.round(g.body.w * g.body.h * 10) / 10
  const hidden = g.family === 'qfn' || HIDDEN.test(shortFootprint(part.footprint))
  const tall = g.tht || g.height > 3
  let stage = 'small'
  let why = `${size.code}`
  // Difficulty wins over height: fine-pitch or hidden pads go first even on a tall part.
  // Tight through-hole rows (≤ 1 mm, e.g. a USB-C's) and USB-C connectors count too; a
  // netlist lists only connected pins, so the name backs up the pads.
  const usbC = g.style === 'usb' && /TYPE.?C|USB.?C|CX70|\bC\d{2}M/i.test(part.footprint ?? '')
  if (hidden || usbC || (pitch != null && pins >= 3 && (pitch <= 0.65 || (g.tht && pitch <= 1.0)))) {
    stage = 'fine'
    why = hidden ? 'pads underneath' : usbC ? 'USB-C, fine pitch' : `${pitch} mm pitch`
  } else if (tall) {
    stage = 'tall'
    why = g.tht ? 'through-hole' : `${Math.round(g.height * 10) / 10} mm tall`
  } else if (pins >= 5 || area >= 10) {
    stage = 'large'
    why = pins >= 5 ? `${pins} pins` : `${area} mm² body`
  }
  // Inside a stage: fine = smallest pitch and most pins first; large = biggest first;
  // small = smallest first; tall = lowest first (so the board stays steady longest).
  const score =
    stage === 'fine'
      ? (hidden ? 50 : 0) + (pitch ? 10 / pitch : 0) + pins / 10
      : stage === 'large'
        ? area + pins
        : stage === 'small'
          ? -area
          : -g.height
  return { stage, score, pins, pitch, area, height: g.height, hidden, tht: g.tht, size: size.code, why }
}
