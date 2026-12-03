import { toGray } from './board.js'

// Small frames from the live video for finding and following the board, and the board's own
// render as small gray images to compare against. Browser only; nothing is kept beyond this
// session (frames live in memory while they are compared, then are dropped).

let canvas = null
/** The current video frame, `width` px wide (keeps the aspect ratio). Null before the first frame. */
export function grabFrame(video, width = 320) {
  if (!video?.videoWidth) return null
  const w = width
  const h = Math.round((width * video.videoHeight) / video.videoWidth)
  canvas ??= document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(video, 0, 0, w, h)
  const img = ctx.getImageData(0, 0, w, h)
  return { img, gray: toGray(img), w, h }
}

export const svgDataUrl = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

/** The render of one side as it looks from the camera, sized w × h px (SVG text in, image out). */
export async function svgToGray(svg, w, h) {
  const img = new Image()
  img.src = svgDataUrl(svg.replace(/preserveAspectRatio="[^"]*"/, 'preserveAspectRatio="none"').replace('<svg ', `<svg width="${w}" height="${h}" `))
  await img.decode()
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.fillStyle = '#1d1c17'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)
  return { gray: toGray(ctx.getImageData(0, 0, w, h)), w, h }
}

const refCache = new WeakMap()
/** Both sides' renders as small gray images (cached per render). */
export function renderRefs(render) {
  if (!render?.svg) return Promise.resolve(null)
  if (!refCache.has(render)) {
    const [, , vw, vh] = render.viewBox
    const w = 96
    const h = Math.max(8, Math.round((w * vh) / vw))
    refCache.set(
      render,
      Promise.all([svgToGray(render.svg, w, h), render.svgBottom ? svgToGray(render.svgBottom, w, h) : null])
        .then(([top, bottom]) => ({ top, bottom }))
        .catch(() => null),
    )
  }
  return refCache.get(render)
}
