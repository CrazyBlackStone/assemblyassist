import { shortFootprint } from '../../bom/footprint.js'
import { findModel } from '../../models/kicad.js'

// Language task: is the 3D model the app downloaded the right package for each part? One item
// per footprint group (parts that share a footprint share a model). The model sees the parts,
// the measured size, the downloaded model and similar models that exist in the KiCad library,
// and answers per item: keep it, use another (only one that exists), or have the app draw the
// part from its pads. The app then measures whatever model is chosen against the pads before
// using it (src/lib/models/fit.js), so a wrong pick can't put a mis-sized model on the board.
// Pure module: no network here.

export const TASK = 'modelCheck'

export function inputSummary(items) {
  return `${items.length} footprints, ${items.reduce((n, i) => n + i.refs.length, 0)} parts.`
}

const short = (path) => String(path ?? '').replace(/\.wrl$/i, '')

export function buildMessages(items) {
  const system = [
    'You check the 3D model chosen for each component on a circuit board.',
    'Each item gives the parts, their value and footprint name, the size the app measured on the board, the KiCad 3D model the app downloaded (or none), and similar models that exist in the KiCad 3D library.',
    'Decide whether the downloaded model is the right package for these parts: same kind of part, pin count, pitch and size.',
    'Reply with one line per item, in exactly this format and nothing else:',
    'm3: ok | reason',
    'm3: use Library.3dshapes/Name | reason',
    'm3: generated | reason',
    '"use" names a better model, copied exactly from the item\'s candidates: those are the models that exist in the library the app downloads from (a 2020 KiCad library).',
    '"downloaded: none found" means the model for this footprint is not in that library, so don\'t name the footprint\'s own model; pick a candidate of the same package, or "generated".',
    '"generated" means no candidate is the right package; the app then draws the part from its pads and its outline.',
    'A model of the right package from another maker is fine; a model of a different package or size is worse than generated.',
    'Reasons: at most 12 words. Every item exactly once.',
  ].join('\n')
  const user = items
    .map((i) =>
      [
        `${i.id} | ${i.refs.slice(0, 8).join(' ')}${i.refs.length > 8 ? ` (+${i.refs.length - 8})` : ''} | value ${i.value || '?'} | footprint ${i.footprint || '?'}`,
        `   measured: ${i.facts}`,
        `   downloaded: ${i.model ? short(i.model) : 'none found'}`,
        `   candidates: ${i.candidates.length ? i.candidates.map(short).join('; ') : 'none'}`,
      ].join('\n'),
    )
    .join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

/** Parse the answer lines -> Map id -> { verdict: 'ok'|'use'|'generated', model?, reason }. */
export function parseAnswer(text) {
  const out = new Map()
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/[*`]/g, '').replace(/^\s*[-•]\s*/, '').trim()
    const m = /^(m\d+)\s*[:.)-]\s*(ok|use|generated)\b\s*([^|]*?)\s*(?:\|\s*(.*))?$/i.exec(line)
    if (!m || out.has(m[1].toLowerCase())) continue
    out.set(m[1].toLowerCase(), { verdict: m[2].toLowerCase(), model: m[3]?.trim() || null, reason: (m[4] ?? '').trim() })
  }
  return out
}

/**
 * Turn the answer into decisions per item. A "use" must name a model in the library; anything
 * else is reported and the app's own choice stands. Items left out keep the app's choice too.
 * Returns { data: Map id -> { verdict, model, reason }, issues }.
 */
export function validate(items, index, text) {
  const answer = parseAnswer(text)
  if (!answer.size) throw new Error('No answers found.')
  const issues = []
  const data = new Map()
  for (const item of items) {
    const a = answer.get(item.id)
    if (!a) {
      issues.push(`${item.id} (${item.refs[0]}) was left out; kept the downloaded model.`)
      continue
    }
    if (a.verdict === 'use') {
      const exact = findModel(index, a.model)
      if (!exact) {
        issues.push(`${item.id} (${item.refs[0]}): "${a.model}" is not in the KiCad library; kept the downloaded model.`)
        continue
      }
      if (exact === item.model) {
        data.set(item.id, { verdict: 'ok', model: exact, reason: a.reason })
        continue
      }
      data.set(item.id, { verdict: 'use', model: exact, reason: a.reason })
    } else if (a.verdict === 'ok' && !item.model) {
      issues.push(`${item.id} (${item.refs[0]}) said ok, but no model was downloaded; drawn from its pads.`)
      data.set(item.id, { verdict: 'generated', model: null, reason: a.reason })
    } else data.set(item.id, { verdict: a.verdict, model: a.verdict === 'ok' ? item.model : null, reason: a.reason })
  }
  const extra = [...answer.keys()].filter((id) => !items.some((i) => i.id === id))
  if (extra.length) issues.push(`Answers for items that don't exist (${extra.join(', ')}) were ignored.`)
  return { data, issues }
}

/** Simulated output (no AI): keep every downloaded model, draw the rest. */
export function simulate(items) {
  return items.map((i) => (i.model ? `${i.id}: ok | simulated` : `${i.id}: generated | simulated`)).join('\n')
}

/** One line of measured facts for the prompt. */
export function factsLine(part, g, size, pins, pitch) {
  const pads = g.real ? 'board pads' : g.fromFootprint ? 'footprint pads' : 'pads guessed from the name'
  return [size.code && size.code !== '—' ? `package ${size.code}` : null, `${pins} pins`, pitch ? `pitch ${pitch} mm` : null, `body ${size.dims}${g.bodySource ? ` (${g.bodySource})` : ''}`, pads, g.tht ? 'through-hole' : 'SMD', `footprint text "${shortFootprint(part.footprint)}"`].filter(Boolean).join(', ')
}
