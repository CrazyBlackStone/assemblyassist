import { packageGeometry, packageExtent, toBoard } from '../bom/packages.js'

// Gerber handling: unzip uploads, render the top side with tracespace, and line the
// pick-and-place coordinates up with the board outline.
// All geometry here is in mm, "screen" orientation: X right, Y down (svgY = -boardY).

import { identifyFile, canonicalName } from './identify.js'

const BINARY = /\.(pdf|png|jpe?g|gif|bmp|xlsx?|docx?|step|stp|wrl|zip|7z|rar|brd|pcbdoc|schdoc|kicad_pcb|dsn)$/i

/**
 * Turn uploaded files (loose files and/or .zip archives) into identified files:
 * [{ name, text, type, side }]. Nothing is skipped by extension alone except binaries,
 * because e.g. Altium drill files end in .TXT and Allegro artwork in .art.
 */
export async function collectFiles(fileList) {
  const raw = []
  for (const f of fileList) {
    if (/\.zip$/i.test(f.name)) {
      const { default: JSZip } = await import('jszip')
      const zip = await JSZip.loadAsync(f)
      for (const entry of Object.values(zip.files)) {
        const base = entry.name.split('/').pop()
        if (entry.dir || !base || entry.name.includes('__MACOSX') || base.startsWith('.') || BINARY.test(base)) continue
        raw.push({ name: base, text: await entry.async('string') })
      }
    } else if (!BINARY.test(f.name)) {
      raw.push({ name: f.name, text: await f.text() })
    }
  }
  return raw.map((r) => ({ ...r, ...identifyFile(r.name, r.text) }))
}

const BOARD_LAYERS = new Set(['copper', 'soldermask', 'silkscreen', 'solderpaste', 'outline', 'drill'])

/** Split identified files into what the board render needs and the extras found alongside. */
export function sortFiles(files) {
  return {
    gerbers: files.filter((f) => BOARD_LAYERS.has(f.type)),
    placement: files.find((f) => f.type === 'placement') ?? null,
    bom: files.find((f) => f.type === 'bom') ?? null,
    netlist: files.find((f) => f.type === 'netlist') ?? null,
    // Assembly drawings: not drawn, but they outline each part's body (see assembly.js).
    assembly: files.filter((f) => f.type === 'assembly' && (f.side === 'top' || f.side === 'bottom')),
    unused: files.filter((f) => !BOARD_LAYERS.has(f.type) && !['placement', 'bom', 'netlist'].includes(f.type) && !(f.type === 'assembly' && f.side)),
  }
}

function recolor(svg) {
  return svg
    .replace(/fill="#666"/g, 'fill="#1d1c17"') // bare substrate
    .replace(/color="#c93"/g, 'color="#d8b45a"') // exposed copper (ENIG-like)
    .replace(/fill="#004200" opacity="0.8"/g, 'fill="#0d3a2b" opacity="0.93"') // soldermask
    .replace(/color="#fff"/g, 'color="#e9ece4"') // silkscreen
    .replace(/<g color="#999"/g, '<g color="#999" opacity="0"') // paste: hidden
    .replace(/<svg ([^>]*?)>/, (m, attrs) => `<svg ${attrs} preserveAspectRatio="xMidYMid meet">`)
}

/**
 * Allegro (and some older CAM tools) write several image parameters in one block:
 * %IR0*IPPOS*OFA0.00000B0.00000*MIA0B0*SFA1.00000B1.00000*%. tracespace misreads that block and
 * swallows the aperture defined right after it, so every pad flashed with that aperture
 * disappears (a USB-C connector's signal pads, for one). Parameters that change nothing are
 * dropped; the others get one block each. Aperture macros (%AM…%) are never touched.
 */
export function sanitizeGerber(text) {
  return String(text).replace(/%((?:(?:IR|IP|OF|MI|SF|AS|IN|LN|FS|MO)[^*%]*\*){2,})%/g, (_, body) => {
    const cmds = body.split('*').filter(Boolean)
    const noop = /^(IR0|IPPOS|OFA0(\.0+)?B0(\.0+)?|MIA0B0|SFA1(\.0+)?B1(\.0+)?|ASAXBY)$/
    return cmds
      .filter((c) => !noop.test(c))
      .map((c) => `%${c}*%`)
      .join('')
  })
}

/**
 * Render both sides. `gerbers` are identified files ({ name, text, type, side }); they are
 * passed to tracespace under canonical names so every EDA tool's naming works.
 * Returns { svg (top), svgBottom, viewBox: [x, y, w, h] in mm (screen orientation), size, layers, hasOutline }.
 */
export async function renderTop(gerbers) {
  const usable = gerbers.filter((g) => BOARD_LAYERS.has(g.type))
  if (!usable.length) throw new Error('No copper, mask, silkscreen, outline or drill layers found.')
  if (!usable.some((g) => g.type === 'copper')) throw new Error('No top or bottom copper layer found.')
  const { read } = await import('@tracespace/core')
  const files = usable.map((g, i) => new File([sanitizeGerber(g.text)], canonicalName(g.type, g.side, i), { type: 'text/plain' }))
  const result = await renderRead(await read(files))
  return { ...result, layers: usable.map((g) => ({ name: g.name, type: g.type, side: g.side })) }
}

/** Plot and render an already-read set of layers (split out so tests can read from disk). */
export async function renderRead(readResult) {
  const { plot, renderLayers, renderBoard, stringifySvg } = await import('@tracespace/core')
  const known = readResult.layers.filter((l) => l.type)
  if (!known.length) throw new Error('None of the files look like Gerber or drill files.')
  const plotResult = plot(readResult)
  const units = Object.values(plotResult.plotTreesById)[0]?.units ?? 'mm'
  const perMm = units === 'in' ? 1 / 25.4 : 1
  const layersResult = renderLayers(plotResult)
  const board = renderBoard(layersResult)
  const [vx, vy, vw, vh] = layersResult.boardShapeRender.viewBox
  return {
    pads: pastePads(readResult, plotResult),
    svg: recolor(stringifySvg(board.top)),
    // Seen from below (tracespace mirrors it left-right), the way the board looks when flipped over.
    svgBottom: recolor(stringifySvg(board.bottom)),
    viewBox: [vx / perMm, vy / perMm, vw / perMm, vh / perMm],
    size: { w: vw / perMm, h: vh / perMm },
    layers: readResult.layers.map((l) => ({ name: l.filename, type: l.type, side: l.side })),
    hasOutline: readResult.layers.some((l) => l.type === 'outline'),
  }
}

/** Bounding box of one plotted shape or region (Gerber units, Y up), or null for strokes. */
function shapeBox(node) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  const add = (x, y) => {
    box.minX = Math.min(box.minX, x)
    box.maxX = Math.max(box.maxX, x)
    box.minY = Math.min(box.minY, y)
    box.maxY = Math.max(box.maxY, y)
  }
  const addShape = (sh) => {
    if (sh.type === 'rectangle') (add(sh.x, sh.y), add(sh.x + sh.xSize, sh.y + sh.ySize))
    else if (sh.type === 'circle') (add(sh.cx - sh.r, sh.cy - sh.r), add(sh.cx + sh.r, sh.cy + sh.r))
    else if (sh.type === 'polygon') sh.points.forEach(([x, y]) => add(x, y))
    else if (sh.type === 'outline') sh.segments.forEach((g) => (add(...g.start), add(...g.end)))
    else if (sh.type === 'layeredShape') sh.shapes.filter((x) => !x.erase).forEach(addShape)
  }
  if (node.type === 'imageShape') addShape(node.shape)
  else if (node.type === 'imageRegion') node.segments.forEach((g) => (add(...g.start), add(...g.end)))
  else return null
  return Number.isFinite(box.minX) ? box : null
}

/**
 * Every pad on the top and bottom paste layers, in board mm (Y up): { top: [{x,y,w,h}], bottom }.
 * Paste openings are exactly the SMD pads, with no traces or vias, so they show where each
 * part really sits even without a netlist.
 */
export function pastePads(readResult, plotResult) {
  const out = { top: [], bottom: [] }
  const r3 = (n) => Math.round(n * 1000) / 1000
  for (const layer of readResult.layers) {
    if (layer.type !== 'solderpaste' || !(layer.side in out)) continue
    const tree = plotResult.plotTreesById[layer.id]
    if (!tree) continue
    const k = tree.units === 'in' ? 25.4 : 1
    for (const node of tree.children) {
      const b = shapeBox(node)
      if (!b) continue
      const w = (b.maxX - b.minX) * k
      const h = (b.maxY - b.minY) * k
      if (w <= 0 || h <= 0 || w > 30 || h > 30) continue
      out[layer.side].push({ x: r3(((b.minX + b.maxX) / 2) * k), y: r3(((b.minY + b.maxY) / 2) * k), w: r3(w), h: r3(h) })
    }
  }
  return out
}

/** Board box from part extents when there are no Gerbers. */
export function fallbackRender(board) {
  const pts = []
  for (const p of Object.values(board.parts)) {
    if (!p.loc) continue
    const e = packageExtent(packageGeometry(p))
    for (const [x, y] of [
      [e.minX, e.minY],
      [e.maxX, e.maxY],
      [e.minX, e.maxY],
      [e.maxX, e.minY],
    ])
      pts.push(toBoard({ x, y }, p.loc))
  }
  if (!pts.length) return null
  const m = 2.5
  const minX = Math.min(...pts.map((q) => q.x)) - m
  const maxX = Math.max(...pts.map((q) => q.x)) + m
  const minY = Math.min(...pts.map((q) => q.y)) - m
  const maxY = Math.max(...pts.map((q) => q.y)) + m
  return { svg: null, viewBox: [minX, -maxY, maxX - minX, maxY - minY], size: { w: maxX - minX, h: maxY - minY }, layers: [], hasOutline: false }
}

const inside = (render, x, y) => {
  const [vx, vy, vw, vh] = render.viewBox
  return x >= vx && x <= vx + vw && -y >= vy && -y <= vy + vh
}

/**
 * Pick-and-place files sometimes use a different origin or a flipped Y. If most parts
 * fall outside the Gerber outline, try a flipped Y, then centre the parts on the board.
 * Returns { board, note } where note explains any correction (or null).
 */
export function alignToRender(board, render) {
  const parts = Object.values(board.parts).filter((p) => p.loc)
  if (!parts.length || !render?.svg) return { board, note: null }
  const score = (fx) => parts.filter((p) => inside(render, ...fx(p.loc))).length / parts.length
  const asIs = score((l) => [l.x, l.y])
  if (asIs >= 0.8) return { board, note: null }
  const flipped = score((l) => [l.x, -l.y])
  let fx = (l) => ({ ...l, y: -l.y, rot: (360 - l.rot) % 360 })
  let note = 'Pick-and-place Y axis was flipped to match the Gerbers.'
  if (flipped < 0.8) {
    const xs = parts.map((p) => p.loc.x)
    const ys = parts.map((p) => p.loc.y)
    const [vx, vy, vw, vh] = render.viewBox
    const dx = vx + vw / 2 - (Math.min(...xs) + Math.max(...xs)) / 2
    const dy = -(vy + vh / 2) - (Math.min(...ys) + Math.max(...ys)) / 2
    fx = (l) => ({ ...l, x: l.x + dx, y: l.y + dy })
    note = 'Pick-and-place positions did not line up with the Gerbers; centred them on the board. Check the board view.'
  }
  const partsOut = Object.fromEntries(Object.entries(board.parts).map(([r, p]) => [r, p.loc ? { ...p, loc: fx(p.loc) } : p]))
  return { board: { ...board, parts: partsOut, warnings: [...board.warnings, note] }, note }
}
