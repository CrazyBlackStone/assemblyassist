import { project, currentSide } from '../../state/projects.js'
import { alignmentFor } from './align.js'
import { boardToImage } from '../geometry/board.js'
import { packageGeometry, packageExtent, toBoard } from '../bom/packages.js'
import { focusState, focusCamera } from '../camera.js'

// Focusing the camera on what is being built (src/lib/focus.js does the camera side): on the
// current part once the board is lined up, else on the board, else on the middle of the picture.

const inside = (q) => q && q.x >= 0 && q.x <= 1 && q.y >= 0 && q.y <= 1

/** Where to focus, in the picture as shown: { at: { x, y }, what } (what: a ref, 'board' or null). */
export function focusTarget(p) {
  const side = currentSide(p)
  const cal = alignmentFor(p, side)
  if (cal) {
    const part = p.current ? p.board?.parts?.[p.current] : null
    if (part?.loc && (part.loc.side === 'bottom' ? 'bottom' : 'top') === side) {
      const e = packageExtent(packageGeometry(part))
      const at = boardToImage(cal, toBoard({ x: e.cx, y: e.cy }, part.loc))
      if (inside(at)) return { at, what: part.ref }
    }
    const at = { x: cal.corners.reduce((s, c) => s + c.x, 0) / cal.corners.length, y: cal.corners.reduce((s, c) => s + c.y, 0) / cal.corners.length }
    if (inside(at)) return { at, what: 'board' }
  }
  return { at: { x: 0.5, y: 0.5 }, what: null }
}

/**
 * Focus the camera on the current part (or the board) and hold it there. Where the camera can
 * only focus by itself, its auto focus is switched on. Returns { ok, what, state }.
 */
export async function focusOnBoard() {
  const p = project.get()
  if (!p) return { ok: false, what: null, state: null }
  const source = p.settings.cameraSource
  const state = focusState(source)
  const target = focusTarget(p)
  if (state && !state.can.point && !state.can.auto) return { ok: false, what: target.what, state }
  // An unknown phone (it hasn't said what its camera can do yet) is asked to focus on the spot anyway.
  const ok = await focusCamera(source, !state || state.can.point ? { mode: 'point', at: target.at } : { mode: 'auto' })
  return { ok, what: target.what, state }
}
