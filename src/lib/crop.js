// Cropping the camera picture to the part of the bench that matters (usually the board).
//
// The crop is applied where the camera is: the phone (or this device's camera) draws only the
// chosen area, at the camera's full resolution, into the stream it sends. So the board gets
// more of the streamed picture's pixels, and every check photo is cut from the full-resolution
// frame. Everything downstream (lining up, following, checks) just sees a smaller picture.
//
// A crop is { x, y, w, h } in fractions of the whole picture, or null for the whole picture.

const MIN = 0.15 // the smallest crop, as a fraction of each side

/** A usable crop, or null for "the whole picture" (also for anything malformed). */
export function cleanCrop(r) {
  if (!r || typeof r !== 'object') return null
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN)
  let [x, y, w, h] = [n(r.x), n(r.y), n(r.w), n(r.h)]
  if ([x, y, w, h].some(Number.isNaN)) return null
  w = Math.min(1, Math.max(MIN, w))
  h = Math.min(1, Math.max(MIN, h))
  x = Math.min(1 - w, Math.max(0, x))
  y = Math.min(1 - h, Math.max(0, y))
  if (w > 0.97 && h > 0.97) return null
  const r4 = (v) => Math.round(v * 10000) / 10000
  return { x: r4(x), y: r4(y), w: r4(w), h: r4(h) }
}

export const sameCrop = (a, b) => JSON.stringify(cleanCrop(a)) === JSON.stringify(cleanCrop(b))

/** A point in the cropped picture → the same point in the whole picture. */
export const toWhole = (crop, p) => (crop ? { x: crop.x + p.x * crop.w, y: crop.y + p.y * crop.h } : { x: p.x, y: p.y })
/** A point in the whole picture → the cropped picture (may fall outside 0..1). */
export const toCrop = (crop, p) => (crop ? { x: (p.x - crop.x) / crop.w, y: (p.y - crop.y) / crop.h } : { x: p.x, y: p.y })

/**
 * Corners measured in a picture cropped to `from`, moved to one cropped to `to`. Null when the
 * board would be mostly outside the new crop (it must be lined up again).
 */
export function recropCorners(corners, from, to) {
  const out = corners.map((p) => toCrop(to, toWhole(from, p)))
  const inside = out.filter((p) => p.x >= -0.02 && p.x <= 1.02 && p.y >= -0.02 && p.y <= 1.02).length
  return inside >= 3 ? out : null
}

/** The crop in pixels of a `vw` × `vh` frame: whole even numbers, at least 2. */
export function cropPixels(crop, vw, vh) {
  const c = crop ?? { x: 0, y: 0, w: 1, h: 1 }
  const sx = Math.round(c.x * vw)
  const sy = Math.round(c.y * vh)
  const sw = Math.max(2, Math.min(vw - sx, Math.round(c.w * vw)) & ~1)
  const sh = Math.max(2, Math.min(vh - sy, Math.round(c.h * vh)) & ~1)
  return { sx, sy, sw, sh }
}

/** Fit (w, h) inside `max` on the longer side, keeping the shape. */
export function fitSize(w, h, max) {
  const k = Math.min(1, max / Math.max(w, h))
  return { w: Math.max(2, Math.round(w * k) & ~1), h: Math.max(2, Math.round(h * k) & ~1) }
}

/**
 * Crop a camera stream. `stream` is the camera's own stream (keep it for the flashlight).
 * Returns { stream, setCrop(crop), still(), crop(), stop() }: `stream` is the cropped picture
 * (the camera's own stream while there's no crop); `still()` is a canvas of the crop at the
 * camera's full resolution. `onStream(stream)` is called when the output stream changes.
 */
export function createCropper(source, { maxSide = 2560, fps = 30, onStream = null } = {}) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = source
  video.play().catch(() => {})
  let crop = null
  let canvas = null
  let ctx = null
  let out = source
  let raf = 0
  let running = false

  const draw = () => {
    if (!running) return
    if (video.videoWidth && ctx) {
      const { sx, sy, sw, sh } = cropPixels(crop, video.videoWidth, video.videoHeight)
      const size = fitSize(sw, sh, maxSide)
      if (canvas.width !== size.w || canvas.height !== size.h) {
        canvas.width = size.w
        canvas.height = size.h
      }
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, size.w, size.h)
    }
    // Animation frames, not video-frame callbacks: those need the video on screen.
    raf = requestAnimationFrame(draw)
  }

  const start = () => {
    if (running) return
    canvas = document.createElement('canvas')
    canvas.width = 2
    canvas.height = 2
    ctx = canvas.getContext('2d')
    running = true
    draw()
    out = canvas.captureStream(fps)
    onStream?.(out)
  }
  const halt = () => {
    if (!running) return
    running = false
    cancelAnimationFrame(raf)
    out.getTracks().forEach((t) => t.stop())
    out = source
    onStream?.(out)
  }

  return {
    get stream() {
      return out
    },
    crop: () => crop,
    setCrop(next) {
      crop = cleanCrop(next)
      if (crop) start()
      else halt()
    },
    /** The cropped picture at the camera's full resolution. */
    still() {
      const vw = video.videoWidth
      const vh = video.videoHeight
      if (!vw) throw new Error('No camera frame yet.')
      const { sx, sy, sw, sh } = cropPixels(crop, vw, vh)
      const c = document.createElement('canvas')
      c.width = sw
      c.height = sh
      c.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh)
      return c
    },
    stop() {
      halt()
      video.srcObject = null
    },
  }
}
