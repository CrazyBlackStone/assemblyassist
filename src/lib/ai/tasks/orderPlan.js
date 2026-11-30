import { shortFootprint } from '../../bom/footprint.js'
import { defaultPlan, validatePlan } from '../../plan/plan.js'
import { placementProfile } from '../../plan/difficulty.js'

// Language task: propose a build order as categories, each with a one-line reason.
// Pure module: builds messages, validates output, simulates. No network here.

export const TASK = 'orderPlan'

export function inputSummary(board) {
  return `${board.name}: ${Object.keys(board.parts).length} parts in ${board.groups.length} value groups${board.hasLocations ? ', with locations' : ''}.`
}

export function buildMessages(board) {
  // Facts the app measured from the pads, so the model doesn't guess sizes or pitch.
  const lines = Object.values(board.parts).map((p) => {
    const f = placementProfile(p)
    const loc = p.loc ? ` | @(${p.loc.x.toFixed(1)},${p.loc.y.toFixed(1)}) ${p.loc.side}` : ''
    const facts = [f.size, `${f.pins} pins`, f.pitch ? `pitch ${f.pitch} mm` : null, `${f.area} mm²`, `h ${Math.round(f.height * 10) / 10} mm`, f.hidden ? 'pads underneath' : null, f.tht ? 'through-hole' : null].filter(Boolean).join(', ')
    return `${p.ref} | ${p.value || '?'} | ${shortFootprint(p.footprint) || '?'} | ${facts} | stage: ${f.stage}${p.polarity.polarized ? ' | polarized' : ''}${loc}`
  })
  const system = [
    'You plan the hand-soldering order for a circuit board, by placement difficulty, not by part type.',
    'Use ONLY the parts listed. Never invent parts, values or functions that are not supported by the list.',
    'Principles: place large or difficult parts first, while nothing is in the way (fine pitch, pads underneath, many pins, big copper);',
    'then small parts, smallest first; tall and through-hole parts last, because they block the iron.',
    'Each part has a measured "stage" (fine, large, small, tall) that follows these rules; keep to it unless the positions show a reason',
    '(for example, a small part hemmed in by a tall one must go first). Keep parts with the same value and package together.',
    'Do each side separately: never put front and back parts in one category.',
    'Group parts into 3 to 7 categories in build order. Category names: 1 to 3 words, saying what makes them easy or hard.',
    'Every listed reference must appear in exactly one category.',
    'Reply with JSON only, no prose: {"categories":[{"name":"short name","reason":"one line, max 15 words","refs":["U1","C3"]}]}',
  ].join(' ')
  const user = `Board: ${board.name}\nColumns: ref | value | footprint | measured facts | stage | polarized? | position in mm (x,y) side\n${lines.join('\n')}`
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

export function validate(board, value) {
  const { plan, issues } = validatePlan(board, value?.categories ?? value?.blocks, 'ai')
  if (!plan) throw new Error(`Plan unusable: ${issues.join(' ')}`)
  return { data: plan, issues }
}

/** Simulated output for keyless demo: the rule-based plan, phrased as a model would. */
export function simulate(board) {
  const base = defaultPlan(board)
  return JSON.stringify({
    categories: base.categories.map((c) => ({ name: c.name, reason: `${c.reason} (simulated)`, refs: c.refs })),
  })
}
