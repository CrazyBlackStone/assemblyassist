import { loadBoardFromText, BoardFileError, refreshSizes } from '../bom/board.js'
import { renderTop, fallbackRender, alignToRender, sortFiles } from '../gerber/render.js'
import { identifyFile } from '../gerber/identify.js'
import { parseIpc356 } from '../bom/ipc356.js'
import { fitPastePads } from '../bom/fit.js'
import { readAssembly, fitBodies } from '../gerber/assembly.js'
import { isStaleBuild, STALE_MESSAGE } from '../freshImport.js'
import { newProject, saveProject, readProject, projectReducer, workspace } from '../../state/projects.js'
import { demoBoardText } from '../../data/demoBoard.js'

/**
 * Rebuild a project's board and render from its files.
 * Returns { project, errors: { gerber?, bom?, cpl? }, notes: [] }.
 * The build order and progress reset only when the BOM or CPL changed.
 */
// Bump when reading or drawing uploaded files changes in a way saved projects should get:
// opening an older project then regenerates it from its saved files (see regenerateIfStale).
// 2: Allegro header blocks no longer lose pads; netlist pin names like A12; assembly outlines.
export const RENDER_VERSION = 2

export async function rebuild(project, { bomChanged = true } = {}) {
  const errors = {}
  const notes = []
  const { bom, cpl, netlist } = project.files
  const gerbers = project.files.gerbers.map((g) => (g.type ? g : { ...g, ...identifyFile(g.name, g.text) }))
  let p = project
  let board = project.board

  let pads = null
  if (netlist) {
    try {
      pads = parseIpc356(netlist.text).pads
      notes.push(`Footprints from ${netlist.name}: ${Object.keys(pads).length} parts.`)
    } catch {
      notes.push(`Could not read ${netlist.name}; using package sizes from names.`)
    }
  }

  if ((bom || cpl) && bomChanged) {
    try {
      board = loadBoardFromText({ name: project.name, bomText: bom?.text ?? null, pnpText: cpl?.text ?? null, pads })
      p = projectReducer(p, { type: 'load-board', board })
    } catch (e) {
      const msg = e instanceof BoardFileError ? e.message : `Could not read the files: ${e.message}`
      if (/^Pick-and-place/.test(msg)) errors.cpl = msg.replace(/^Pick-and-place file: /, '')
      else errors.bom = msg.replace(/^BOM file: /, '')
      return { project: p, errors, notes }
    }
  }
  if (!board) return { project: p, errors, notes }

  let render = null
  if (gerbers.length) {
    try {
      render = await renderTop(gerbers)
    } catch (e) {
      errors.gerber = isStaleBuild(e) ? STALE_MESSAGE : e.message
    }
  }
  if (render) {
    const aligned = alignToRender(p.board, render)
    if (aligned.note) notes.push(aligned.note)
    const fitted = fitPastePads(aligned.board, render.pads)
    notes.push(...fitted.notes)
    const bodies = await bodiesFromAssembly(fitted.board, project.files.assembly)
    notes.push(...bodies.notes)
    p = projectReducer(p, { type: 'set-render', render, board: bodies.board })
  } else {
    p = projectReducer(p, { type: 'set-render', render: board.hasLocations ? fallbackRender(p.board) : null })
  }
  if (cpl && !board.hasLocations) errors.cpl = 'No positions matched the BOM.'
  notes.push(...board.warnings.filter((w) => !notes.includes(w)))
  return { project: { ...p, renderVersion: RENDER_VERSION }, errors, notes }
}

/**
 * A project saved by an older version of the app is regenerated from its own saved files: in
 * full when nothing has been placed yet, otherwise only the drawing and pads (progress kept).
 * Returns the new project, or null when nothing needed doing.
 */
export async function regenerateIfStale(p) {
  if (!p || p.demo || (p.renderVersion ?? 1) >= RENDER_VERSION) return null
  if (!p.files?.gerbers?.length && !p.files?.cpl && !p.files?.bom) return null
  const fresh = !Object.keys(p.status ?? {}).length
  const { project } = await rebuild(p, { bomChanged: fresh })
  return project
}

/** Part bodies from the assembly drawing, when the upload has one (sizes refreshed to match). */
async function bodiesFromAssembly(board, assembly) {
  if (!assembly?.length) return { board, notes: [] }
  try {
    const fitted = fitBodies(board, await readAssembly(assembly))
    if (fitted.matched) refreshSizes(fitted.board.parts)
    return fitted
  } catch {
    return { board, notes: ['Could not read the assembly drawing; part sizes come from pads and names.'] }
  }
}

const demoGerbers = import.meta.glob('../../data/demo/gerbers/*', { query: '?raw', import: 'default', eager: true })

/**
 * Put files from one upload into the project's slots. A fabrication zip often carries the
 * placement file, BOM and netlist too; they fill empty slots (or the slot that was targeted).
 */
export function assignFiles(current, sorted, target) {
  const files = { ...current }
  if (sorted.gerbers.length) files.gerbers = sorted.gerbers
  if (sorted.netlist) files.netlist = { name: sorted.netlist.name, text: sorted.netlist.text }
  if (sorted.placement && (target === 'cpl' || !files.cpl)) files.cpl = { name: sorted.placement.name, text: sorted.placement.text }
  if (sorted.bom && (target === 'bom' || !files.bom)) files.bom = { name: sorted.bom.name, text: sorted.bom.text }
  if (sorted.gerbers.length) files.assembly = (sorted.assembly ?? []).map((f) => ({ name: f.name, text: f.text, type: f.type, side: f.side }))
  files.unused = sorted.unused.map((f) => ({ name: f.name, type: f.type }))
  return files
}

// Bump when the demo board's files change: saved demo projects without progress are rebuilt.
// 2: real KiCad land patterns and an assembly drawing; parts no longer overlap.
export const DEMO_VERSION = 2

function demoFiles() {
  const sorted = sortFiles(Object.entries(demoGerbers).map(([path, text]) => ({ name: path.split('/').pop(), text, ...identifyFile(path, text) })))
  return {
    gerbers: sorted.gerbers,
    assembly: sorted.assembly,
    bom: { name: 'demo-bom.csv', text: demoBoardText.bomText },
    cpl: { name: 'demo-cpl.csv', text: demoBoardText.pnpText },
    netlist: { name: 'demo.ipc', text: demoBoardText.netlistText },
  }
}

export async function createDemoProject() {
  const base = newProject('Demo board')
  base.demo = DEMO_VERSION
  base.settings = { ...base.settings, personality: true } // the demo shows Parvis at its friendliest
  base.files = demoFiles()
  const { project } = await rebuild(base)
  await saveProject(project)
  return project
}

/** Rebuild saved demo projects from an older demo, unless someone has started building them. */
async function refreshDemos() {
  for (const summary of workspace.get().projects) {
    if (!summary.demo || summary.demo === DEMO_VERSION || summary.placed > 0) continue
    const old = await readProject(summary.id)
    if (!old || Object.keys(old.status ?? {}).length) continue
    const { project } = await rebuild({ ...old, demo: DEMO_VERSION, files: demoFiles(), models: null })
    await saveProject(project)
  }
}

let seeding = null
/** First visit: create the demo so the app works with no uploads. Runs once even if called twice. */
export function ensureDemo() {
  seeding ??= seedDemo()
  return seeding
}

async function seedDemo() {
  await refreshDemos().catch(() => {})
  let seeded = false
  try {
    seeded = localStorage.getItem('aa:demoSeeded') === '1'
  } catch {
    /* ignore */
  }
  if (seeded || workspace.get().projects.length) return
  await createDemoProject()
  try {
    localStorage.setItem('aa:demoSeeded', '1')
  } catch {
    /* ignore */
  }
}
