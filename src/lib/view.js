// One mapping from board coordinates to the screen, shared by the 3D board (panel 2) and the
// close-up (panel 1), so a part points the same way in both.
//
// heading: angle (degrees) of the screen's right-hand direction on the board, as the 3D
//          camera reports it. 0 = board +X points right; it changes when the view is turned.
// side:    'bottom' when the board is turned over. It turns about its Y axis, so left and
//          right swap (like turning a real board over).
// Screen coordinates here are Y up.

/** Board point -> screen point (Y up), relative to the centre point c. */
export function boardToScreen(p, c, side, heading) {
  const m = side === 'bottom' ? -1 : 1
  const vx = (p.x - c.x) * m
  const vy = p.y - c.y
  const t = (-heading * Math.PI) / 180
  return { x: vx * Math.cos(t) - vy * Math.sin(t), y: vx * Math.sin(t) + vy * Math.cos(t) }
}

/** The same mapping as an SVG matrix (board coords in, SVG coords with Y down out). */
export function boardToSvgMatrix(c, side, heading) {
  const m = side === 'bottom' ? -1 : 1
  const t = (-heading * Math.PI) / 180
  const a = Math.cos(t) * m
  const cc = -Math.sin(t)
  const b = -Math.sin(t) * m
  const d = -Math.cos(t)
  return [a, b, cc, d, -(a * c.x + cc * c.y), -(b * c.x + d * c.y)]
}

const WORDS = ['right', 'top-right', 'top', 'top-left', 'left', 'bottom-left', 'bottom', 'bottom-right']
const ARROWS = ['→', '↗', '↑', '↖', '←', '↙', '↓', '↘']

/** A screen direction (Y up) in words and an arrow: 'top-left', '↖'. */
export function directionOf(dx, dy) {
  if (Math.hypot(dx, dy) < 1e-9) return { word: 'centre', arrow: '•' }
  const i = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8
  return { word: WORDS[i], arrow: ARROWS[i] }
}

/** Default heading for a view turned by `viewRotation` degrees (before the camera reports one). */
export const headingFor = (viewRotation = 0) => -viewRotation
