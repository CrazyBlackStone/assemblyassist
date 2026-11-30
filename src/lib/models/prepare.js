import { packageGeometry, sizeInfo, chipCode, IMPERIAL_TO_METRIC } from '../bom/packages.js'
import { refreshSizes } from '../bom/board.js'
import { pitchOf } from '../plan/difficulty.js'
import { kicadName, parseKicadMod, fetchFootprint, fetchModel, loadModelIndex, findModel, wrlBox, placedBox, footprintForModel } from './kicad.js'
import { fitModel } from './fit.js'
import { modelCandidates } from './candidates.js'
import { factsLine } from '../ai/tasks/modelCheck.js'

// The 3D models for a board, decided once during setup:
//  1. KiCad footprint files for parts that name one: exact land pattern and body outline;
//  2. the model each footprint names (or the model named like the footprint);
//  3. optionally an AI check of the names (is it the right package?), which can pick another
//     model from the library or ask for a model drawn from the pads;
//  4. a measured fit of every chosen model against the part's pads and body (no AI). A model
//     that doesn't fit is not used; the part is drawn from its pads instead.
// Result per part: { status: 'kicad' | 'generated', path, transform, adjust, reason, source }.

export const MODELS_VERSION = 1

export const modelsKey = (board, index) => `${board.id}:${Object.keys(board.parts).length}:${index?.commit ?? ''}:v${MODELS_VERSION}`

/** Were these models decided for this board (by this version of the check)? */
export const modelsCurrent = (models, board) => Boolean(models?.key && board && models.key.startsWith(`${board.id}:${Object.keys(board.parts).length}:`) && models.key.endsWith(`:v${MODELS_VERSION}`))

async function pool(items, n, fn) {
  const out = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k], k)
      }
    }),
  )
  return out
}

/** "Capacitor_SMD.3dshapes/C_0603_1608Metric.wrl" with 0603 -> 0402: the same model in the other size, if it exists. */
export function swapChipSize(index, path, from, to) {
  const fm = IMPERIAL_TO_METRIC[from]
  const tm = IMPERIAL_TO_METRIC[to]
  if (!fm || !tm) return null
  return findModel(index, path.replace(`_${from}_`, `_${to}_`).replace(`${fm}Metric`, `${tm}Metric`))
}

const identity = { offset: [0, 0, 0], scale: [1, 1, 1], rotate: [0, 0, 0] }

/**
 * @param board  the project's board
 * @param opts.aiCheck  async (items) => { data: Map id -> { verdict, model, reason }, issues, meta } | null
 * @param opts.onStep   (label) => void, for progress
 * @returns { board, models: { key, byRef, groups, counts, ai }, notes }
 */
export async function prepareModels(board, { aiCheck = null, onStep = () => {} } = {}) {
  const index = await loadModelIndex()
  const placed = Object.values(board.parts).filter((p) => p.loc)

  // 1. Footprint files.
  onStep('Reading KiCad footprints')
  const names = [...new Set(placed.map((p) => p.footprint).filter((f) => kicadName(f)))]
  const files = new Map()
  await pool(names, 6, async (f) => {
    const { lib, name } = kicadName(f)
    const text = await fetchFootprint(lib, name)
    const parsed = text ? parseKicadMod(text) : null
    if (parsed) files.set(f, parsed)
  })
  const parts = { ...board.parts }
  for (const p of placed) {
    const fp = files.get(p.footprint)
    if (fp) parts[p.ref] = { ...p, fp: { pads: fp.pads, fab: fp.fab, model: fp.model } }
  }
  refreshSizes(parts)
  const next = { ...board, parts }

  // 2. The model each footprint names.
  const groups = new Map()
  for (const p of Object.values(parts)) {
    if (!p.loc) continue
    const key = p.footprint || `?${p.ref}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(p)
  }
  const items = [...groups.entries()].map(([footprint, ps], i) => {
    const p0 = ps[0]
    const g = packageGeometry(p0)
    const size = sizeInfo(p0, g)
    const kn = kicadName(footprint)
    const fp = files.get(footprint)
    let resolved = null
    const own = fp?.model && findModel(index, fp.model.path)
    if (own) resolved = { path: own, transform: fp.model, native: true, source: 'footprint' }
    else if (kn && findModel(index, `${kn.lib}.3dshapes/${kn.name}.wrl`)) resolved = { path: findModel(index, `${kn.lib}.3dshapes/${kn.name}.wrl`), transform: identity, native: true, source: 'footprint name' }
    const smd = g.pads.filter((x) => !x.drill)
    const pitch = pitchOf(smd.length >= 3 ? smd : g.pads)
    const pins = g.pads.length
    return {
      id: `m${i + 1}`,
      refs: ps.map((x) => x.ref),
      value: p0.value,
      footprint,
      facts: factsLine(p0, g, size, pins, pitch),
      model: resolved?.path ?? null,
      candidates: modelCandidates(index, p0, { pins, pitch, chip: size.family === 'chip' ? size.code : null, body: g.body, style: g.style }),
      resolved,
      chip: size.family === 'chip' ? size.code : null,
    }
  })

  // 3. AI name check (optional).
  let ai = null
  if (aiCheck && items.length) {
    onStep('Checking model names (AI)')
    ai = await aiCheck(items).catch(() => null)
  }

  // 4. Measure every chosen model against its parts.
  onStep('Measuring models against the pads')
  const byRef = {}
  const groupResults = []
  await pool(items, 4, async (item) => {
    const decision = ai?.data?.get(item.id) ?? null
    let path = item.model
    let source = item.resolved?.source ?? null
    let native = Boolean(item.resolved?.native)
    let transform = item.resolved?.transform ?? identity
    let fpPads = native ? (files.get(item.footprint)?.pads ?? null) : null
    let why = decision?.reason ?? ''
    if (decision?.verdict === 'generated') path = null
    if (decision?.verdict === 'use') [path, source, native] = [decision.model, 'ai', false]
    // A model named for another chip size: swap in the same model at the part's size.
    const mc = path && chipCode(path.split('/').pop())
    if (path && item.chip && mc && mc !== item.chip) {
      const swapped = swapChipSize(index, path, mc, item.chip)
      if (swapped) [path, source, native, why] = [swapped, 'size fix', false, `${mc} model swapped for the ${item.chip} one.`]
    }
    if (path && !native) {
      const f = footprintForModel(path)
      const parsed = f ? parseKicadMod((await fetchFootprint(f.lib, f.name)) ?? '') : null
      transform = parsed?.model && findModel(index, parsed.model.path) === path ? parsed.model : identity
      fpPads = parsed?.pads ?? null
    }
    let box = null
    if (path) {
      const text = await fetchModel(path)
      box = text ? wrlBox(text) : null
      if (!box) why = `Could not download ${path.split('/').pop()}.`
    }
    const placedModel = box ? placedBox(box, transform) : null
    let used = 0
    for (const ref of item.refs) {
      const part = parts[ref]
      if (!placedModel) {
        byRef[ref] = { status: 'generated', reason: why || (decision ? 'AI: no KiCad model is the right package.' : 'No KiCad model for this footprint.'), source: decision?.verdict === 'generated' ? 'ai' : source, tried: path }
        continue
      }
      const fit = fitModel(placedModel, part, packageGeometry(part), { native, fpPads, modelName: path })
      byRef[ref] = fit.ok
        ? { status: 'kicad', path, transform, adjust: fit.adjust, reason: [why, fit.reason].filter(Boolean).join(' '), source }
        : { status: 'generated', reason: fit.reason, source: 'size check', tried: path }
      if (fit.ok) used++
    }
    groupResults.push({ id: item.id, footprint: item.footprint, refs: item.refs, path, source, used, ai: decision ?? null })
  })

  const counts = { kicad: 0, generated: 0, ai: 0, sizeCheck: 0 }
  for (const r of Object.values(byRef)) {
    counts[r.status]++
    if (r.source === 'ai') counts.ai++
    if (r.source === 'size check') counts.sizeCheck++
  }
  const notes = []
  if (counts.sizeCheck) notes.push(`${counts.sizeCheck} part${counts.sizeCheck > 1 ? 's' : ''} didn't fit their 3D model and are drawn from their pads.`)
  return {
    board: next,
    models: { key: modelsKey(next, index), checkedAt: Date.now(), byRef, groups: groupResults.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))), counts, ai: ai ? { meta: ai.meta, issues: ai.issues ?? [] } : null },
    notes,
  }
}
