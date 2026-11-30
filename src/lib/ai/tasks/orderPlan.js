import { shortFootprint } from '../../bom/footprint.js'
import { defaultPlan, validatePlan } from '../../plan/plan.js'
import { placementProfile } from '../../plan/difficulty.js'

// Language task: the model plans the build order its own way. It defines its own blocks (as
// many as it likes, grouped however it judges best) in a plain-text format the app parses:
//
//   BLOCK: short name
//   WHY: one line
//   PARTS: U1, C3, C4, g7
//
// It sees every part with the facts the app measured from the pads, and may use a value
// group id (g7) for all parts of that group. The app keeps its order inside each block; it
// only drops parts that don't exist, adds any left out at the end, and splits blocks by side
// (each side is built separately). Pure module: no network here.

export const TASK = 'orderPlan'

export function inputSummary(board) {
  return `${board.name}: ${Object.keys(board.parts).length} parts in ${board.groups.length} value groups${board.hasLocations ? ', with locations' : ''}.`
}

function partLine(board, p) {
  const f = placementProfile(p)
  const facts = [f.size, `${f.pins} pins`, f.pitch ? `pitch ${f.pitch} mm` : null, `${f.area} mm²`, `h ${Math.round(f.height * 10) / 10} mm`, f.hidden ? 'pads underneath' : null, f.tht ? 'through-hole' : null, p.polarity?.polarized ? 'polarized' : null].filter(Boolean).join(', ')
  const at = p.loc ? `${p.loc.side === 'bottom' ? 'back' : 'front'} (${p.loc.x.toFixed(1)}, ${p.loc.y.toFixed(1)})` : 'no position'
  return `${p.ref} | ${p.value || '?'} | ${shortFootprint(p.footprint) || '?'} | ${facts} | ${at} | ${p.group}`
}

export function buildMessages(board) {
  const system = [
    'You plan the order for hand-soldering a circuit board, one part at a time.',
    'Decide the blocks yourself: as many as are useful, grouped however makes placement easiest and most reliable',
    '(by difficulty, size, board region, circuit, value or height: your call). There are no fixed categories.',
    'General advice from the team: large or difficult parts usually go first, while nothing is in the way, and tall parts last;',
    'but arrange the parts as you judge best for this board.',
    'Blocks are in build order, and parts inside a block are in placement order.',
    'Use only references from the list, copied exactly. A group id (g3) means every part of that value group;',
    'to place one part of a group somewhere else, name that part where you want it and the group id covers the rest.',
    'Every part exactly once. The app builds one side at a time: it keeps your order but separates front and back parts.',
    'Reply in exactly this format and nothing else, with a blank line between blocks:',
    'BLOCK: short name',
    'WHY: one line, at most 15 words',
    'PARTS: comma-separated references or group ids',
  ].join('\n')
  const groups = board.groups.map((g) => `${g.id} = ${g.value} ${shortFootprint(g.footprint)}: ${g.refs.join(' ')}`)
  const user = [
    `Board: ${board.name}, ${Object.keys(board.parts).length} parts.`,
    'Parts (ref | value | footprint | measured facts | side and position in mm | value group):',
    ...Object.values(board.parts).map((p) => partLine(board, p)),
    '',
    'Value groups:',
    ...groups,
  ].join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

/** Parse the BLOCK / WHY / PARTS text (forgiving about colons, bullets and markdown). */
export function parseBlocks(text) {
  const blocks = []
  let cur = null
  let inParts = false
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/[*`#>]/g, '').replace(/^\s*[-•]\s*/, '').trim()
    if (!line) {
      inParts = false
      continue
    }
    const m = /^(block|why|parts)\b\s*[:=\-–]?\s*(.*)$/i.exec(line)
    if (m) {
      const key = m[1].toLowerCase()
      if (key === 'block') {
        cur = { name: m[2].trim(), reason: '', items: [] }
        blocks.push(cur)
        inParts = false
      } else if (cur && key === 'why') {
        cur.reason = m[2].trim()
        inParts = false
      } else if (cur && key === 'parts') {
        cur.items.push(...tokens(m[2]))
        inParts = true
      }
    } else if (cur && inParts) {
      cur.items.push(...tokens(line))
    }
  }
  return blocks
}

const tokens = (s) =>
  String(s)
    .split(/[\s,;]+/)
    .map((t) => t.replace(/[.()[\]]/g, '').trim())
    .filter(Boolean)

/** "R1-R5" or "R1–R5" -> R1 … R5 (only parts that exist count; the rest are reported). */
function expandRange(token) {
  const m = /^([A-Z]+)(\d+)[-–]([A-Z]*)(\d+)$/i.exec(token)
  if (!m || (m[3] && m[3].toUpperCase() !== m[1].toUpperCase())) return null
  const [a, b] = [Number(m[2]), Number(m[4])]
  if (b < a || b - a > 200) return null
  return Array.from({ length: b - a + 1 }, (_, i) => `${m[1].toUpperCase()}${a + i}`)
}

/**
 * Turn the model's blocks into a plan: group ids expand to their parts, ranges expand, unknown
 * references are dropped, left-out parts are added at the end, blocks are split by side.
 * JSON answers ({"categories":[{name, reason, refs|groups}]}) are accepted too.
 */
export function validate(board, value) {
  const blocks = typeof value === 'string' ? parseBlocks(value) : (value?.categories ?? value?.blocks ?? []).map((c) => ({ name: c?.name, reason: c?.reason, items: [...(c?.groups ?? []), ...(c?.refs ?? [])] }))
  if (!blocks.length) throw new Error('Plan unusable: no blocks found in the answer.')
  const byGroup = new Map(board.groups.map((g) => [g.id.toLowerCase(), g]))
  const notes = []
  // A part named on its own is placed where it is named; a group id covers the rest of its
  // group. So "g7" in one block and "R29" (a member of g7) in another moves R29, rather than
  // listing it twice. A group named twice only counts once.
  const isGroup = (item) => byGroup.has(String(item).toLowerCase())
  const named = new Set(blocks.flatMap((b) => b.items.filter((i) => !isGroup(i)).flatMap((i) => expandRange(i) ?? [String(i).toUpperCase()])))
  const coveredByGroup = new Set()
  const categories = blocks.map((b) => {
    const refs = []
    for (const item of b.items) {
      const g = byGroup.get(String(item).toLowerCase())
      if (g) {
        const rest = g.refs.filter((r) => !named.has(r) && !coveredByGroup.has(r))
        rest.forEach((r) => coveredByGroup.add(r))
        refs.push(...rest)
      } else if (/^g\d+$/i.test(item)) notes.push(`"${b.name}" listed group ${item}, which is not on this board. Removed.`)
      else refs.push(...(expandRange(item) ?? [item]))
    }
    return { name: b.name, reason: b.reason, refs }
  })
  const { plan, issues } = validatePlan(board, categories, 'ai', { keepOrder: true })
  if (!plan) throw new Error(`Plan unusable: ${[...notes, ...issues].join(' ')}`)
  return { data: plan, issues: [...notes, ...issues] }
}

/** Simulated output for keyless demo: the rule-based plan, in the model's format. */
export function simulate(board) {
  return defaultPlan(board)
    .categories.map((c) => `BLOCK: ${c.name}\nWHY: ${c.reason} (simulated)\nPARTS: ${c.refs.join(', ')}`)
    .join('\n\n')
}
