import { project, dispatch, currentSide } from '../../state/projects.js'
import { ui, setUi, toast } from '../../state/ui.js'
import { alignmentFor, pauseFollow, resetFollow } from './align.js'
import { boardOutline, calibrationFromCorners } from '../geometry/board.js'
import { cleanCrop, sameCrop, recropCorners, toWhole } from '../crop.js'
import { setSourceCrop } from '../camera.js'

// Choosing the camera crop (src/lib/crop.js) for a board. The crop is saved with the board
// (settings.cameraCrop) and applied where the picture is taken. The board's outline was lined
// up in the old picture, so it is moved into the new one; if the board is no longer in the
// picture, that side has to be lined up again.

export const cropOf = (p) => cleanCrop(p?.settings?.cameraCrop)

/** A frame around the lined-up board with a margin, in the whole picture; null if not lined up. */
export function fitToBoard(p, side = currentSide(p)) {
  const cal = alignmentFor(p, side)
  if (!cal) return null
  const pts = cal.corners.map((c) => toWhole(cropOf(p), c))
  const xs = pts.map((q) => q.x)
  const ys = pts.map((q) => q.y)
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const mx = (x1 - x0) * 0.12 + 0.02
  const my = (y1 - y0) * 0.12 + 0.02
  const x = Math.max(0, x0 - mx)
  const y = Math.max(0, y0 - my)
  return cleanCrop({ x, y, w: Math.min(1, x1 + mx) - x, h: Math.min(1, y1 + my) - y })
}

/** Open the crop editor: the camera sends the whole picture until it is saved or cancelled. */
export function startCrop() {
  const p = project.get()
  if (!p) return
  setUi({ cropping: { crop: cropOf(p), fit: fitToBoard(p) }, check: null, review: null, aligning: null })
  setSourceCrop(p.settings.cameraSource, null)
}

export function cancelCrop() {
  const p = project.get()
  setUi({ cropping: null })
  if (p) setSourceCrop(p.settings.cameraSource, cropOf(p))
  pauseFollow()
}

export function saveCrop(next) {
  setUi({ cropping: null })
  changeCrop(next)
}

/**
 * Use `next` as the board's crop. `applied`: the camera has already applied it (it was chosen
 * on the phone). Returns the sides that must be lined up again.
 */
export function changeCrop(next, { applied = false } = {}) {
  const p = project.get()
  if (!p) return []
  const old = cropOf(p)
  const crop = cleanCrop(next)
  const lost = []
  if (!sameCrop(old, crop)) {
    const outline = p.render ? boardOutline(p.render) : null
    for (const side of ['top', 'bottom']) {
      const cal = alignmentFor(p, side)
      if (!cal || !outline) continue
      const corners = recropCorners(cal.corners, old, crop)
      const moved = corners && calibrationFromCorners(outline, side, corners)
      if (!moved) lost.push(side)
      dispatch({ type: 'calibration', side, calibration: moved ?? null })
    }
    dispatch({ type: 'setting', key: 'cameraCrop', value: crop })
  }
  if (!applied) setSourceCrop(p.settings.cameraSource, crop)
  else if (ui.get().cropping) setUi({ cropping: null }) // chosen on the phone meanwhile
  pauseFollow()
  if (lost.length) toast(`The board is outside the new crop: line up the ${lost.map((s) => (s === 'top' ? 'front' : 'back')).join(' and ')} again.`, 5000)
  else toast(crop ? 'Camera cropped' : 'Using the whole camera picture')
  return lost
}

/**
 * The phone switched to another lens: the board is now elsewhere in the picture, at another
 * size, so the crop and the outline start again.
 */
export function lensChanged() {
  const p = project.get()
  if (p?.settings.cameraSource !== 'phone') return
  const redo = Boolean(cropOf(p) || alignmentFor(p, 'top') || alignmentFor(p, 'bottom'))
  for (const side of ['top', 'bottom']) if (alignmentFor(p, side)) dispatch({ type: 'calibration', side, calibration: null })
  if (cropOf(p)) dispatch({ type: 'setting', key: 'cameraCrop', value: null })
  if (ui.get().cropping) setUi({ cropping: null })
  resetFollow()
  toast(redo ? 'The phone switched lens: crop and line up the board again.' : 'The phone switched lens.', 5000)
}
