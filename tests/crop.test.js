import { describe, it, expect } from 'vitest'
import { cleanCrop, sameCrop, toWhole, toCrop, recropCorners, cropPixels, fitSize } from '../src/lib/crop.js'
import { dragFrame } from '../src/components/CropEditor.jsx'
import { boardOutline, calibrationFromCorners, boardToImage } from '../src/lib/geometry/board.js'
import { projectReducer, newProject } from '../src/state/projects.js'

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps

describe('camera crop', () => {
  it('keeps a crop inside the picture, not too small, and treats nearly-whole as whole', () => {
    expect(cleanCrop(null)).toBe(null)
    expect(cleanCrop({ x: 'a' })).toBe(null)
    expect(cleanCrop({ x: 0, y: 0, w: 1, h: 1 })).toBe(null)
    expect(cleanCrop({ x: 0.9, y: -0.2, w: 0.3, h: 0.5 })).toEqual({ x: 0.7, y: 0, w: 0.3, h: 0.5 })
    expect(cleanCrop({ x: 0.5, y: 0.5, w: 0.01, h: 0.01 })).toEqual({ x: 0.5, y: 0.5, w: 0.15, h: 0.15 })
    expect(sameCrop(null, { x: 0, y: 0, w: 1, h: 1 })).toBe(true)
  })

  it('moves points between the whole picture and a crop', () => {
    const c = { x: 0.2, y: 0.1, w: 0.5, h: 0.6 }
    const p = { x: 0.3, y: 0.7 }
    const back = toCrop(c, toWhole(c, p))
    expect(near(back.x, p.x) && near(back.y, p.y)).toBe(true)
    expect(toWhole(null, p)).toEqual(p)
  })

  it('carries a lined-up board into a new crop, so every part still lands on the same spot', () => {
    const outline = boardOutline({ viewBox: [0, -40, 60, 40] })
    const corners = [
      { x: 0.3, y: 0.3 },
      { x: 0.7, y: 0.32 },
      { x: 0.68, y: 0.7 },
      { x: 0.32, y: 0.68 },
    ]
    const cal = calibrationFromCorners(outline, 'top', corners)
    const crop = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 }
    const moved = calibrationFromCorners(outline, 'top', recropCorners(corners, null, crop))
    for (const pt of [
      { x: 10, y: 10 },
      { x: 45, y: 30 },
      { x: 59, y: 1 },
    ]) {
      const before = boardToImage(cal, pt)
      const after = toWhole(crop, boardToImage(moved, pt))
      expect(near(before.x, after.x, 1e-6) && near(before.y, after.y, 1e-6)).toBe(true)
    }
    // A crop that leaves the board out: it has to be lined up again.
    expect(recropCorners(corners, null, { x: 0.8, y: 0.8, w: 0.2, h: 0.2 })).toBe(null)
  })

  it('works in whole, even pixels and fits a size limit', () => {
    expect(cropPixels({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 3840, 2160)).toEqual({ sx: 960, sy: 540, sw: 1920, sh: 1080 })
    expect(cropPixels(null, 1281, 721)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720 })
    expect(fitSize(3840, 2160, 2560)).toEqual({ w: 2560, h: 1440 })
    expect(fitSize(800, 600, 2560)).toEqual({ w: 800, h: 600 })
  })

  it('drags the frame inside the picture and never smaller than the minimum', () => {
    const r = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }
    expect(dragFrame(r, 'move', 0.8, -0.5)).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 })
    const shrunk = dragFrame(r, 'br', -0.9, -0.9)
    expect(near(shrunk.w, 0.15) && near(shrunk.h, 0.15)).toBe(true)
    const grown = dragFrame(r, 'tl', -0.5, -0.5)
    expect(grown).toEqual({ x: 0, y: 0, w: 0.6, h: 0.6 })
  })

  it('is saved with the board', () => {
    const p = projectReducer(newProject('t'), { type: 'setting', key: 'cameraCrop', value: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } })
    expect(p.settings.cameraCrop).toEqual({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 })
  })
})
