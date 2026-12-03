// Plane-to-plane maps (homographies) as flat 3×3 arrays [h0 … h8]:
//   x' = (h0·x + h1·y + h2) / (h6·x + h7·y + h8),  y' = (h3·x + h4·y + h5) / (h6·x + h7·y + h8)
// The board is a flat plane seen by a camera at an angle, so a homography maps board
// millimetres to image coordinates exactly (lens distortion aside); four corners fix it.

export function applyH(H, p) {
  const w = H[6] * p.x + H[7] * p.y + H[8]
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / w, y: (H[3] * p.x + H[4] * p.y + H[5]) / w }
}

/** A∘B: apply B first, then A. */
export function multiplyH(A, B) {
  const r = new Array(9)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]
  return r
}

export function invertH(H) {
  const [a, b, c, d, e, f, g, h, i] = H
  const A = e * i - f * h
  const B = -(d * i - f * g)
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  if (Math.abs(det) < 1e-15) return null
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d]
  return inv.map((v) => v / det)
}

/** Solve n×n linear system (Gaussian elimination, partial pivoting). Returns null if singular. */
function solve(M, v) {
  const n = v.length
  const A = M.map((row, i) => [...row, v[i]])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    if (Math.abs(A[p][c]) < 1e-12) return null
    ;[A[c], A[p]] = [A[p], A[c]]
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const k = A[r][c] / A[c][c]
      if (k) for (let j = c; j <= n; j++) A[r][j] -= k * A[c][j]
    }
  }
  return A.map((row, i) => row[n] / row[i])
}

/** Similarity that moves the points' centroid to 0 and their mean distance to √2 (for stability). */
function normalizer(pts) {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length
  const d = pts.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / pts.length || 1
  const k = Math.SQRT2 / d
  return [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1]
}

/**
 * Homography taking src[i] to dst[i] (4 points exactly, or more for a least-squares fit).
 * Returns null for degenerate input (three points in a line, repeated points).
 */
export function solveHomography(src, dst) {
  if (src.length < 4 || src.length !== dst.length) return null
  const Ts = normalizer(src)
  const Td = normalizer(dst)
  const s = src.map((p) => applyH(Ts, p))
  const d = dst.map((p) => applyH(Td, p))
  // Normal equations of the 2n×8 system (h8 = 1).
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0))
  const Atb = new Array(8).fill(0)
  for (let i = 0; i < s.length; i++) {
    const { x, y } = s[i]
    const { x: u, y: v } = d[i]
    const rows = [
      [[x, y, 1, 0, 0, 0, -u * x, -u * y], u],
      [[0, 0, 0, x, y, 1, -v * x, -v * y], v],
    ]
    for (const [r, b] of rows) {
      for (let a = 0; a < 8; a++) {
        Atb[a] += r[a] * b
        for (let c = 0; c < 8; c++) AtA[a][c] += r[a] * r[c]
      }
    }
  }
  const h = solve(AtA, Atb)
  if (!h || h.some((x) => !Number.isFinite(x))) return null
  const Hn = [...h, 1]
  const TdInv = invertH(Td)
  const H = multiplyH(TdInv, multiplyH(Hn, Ts))
  return H.map((x) => x / H[8])
}

/** Affine map [a, b, c, d, e, f] (x' = a·x + b·y + c, y' = d·x + e·y + f) as a homography. */
export const affineToH = ([a, b, c, d, e, f]) => [a, b, c, d, e, f, 0, 0, 1]

/** Least-squares affine map taking src[i] to dst[i] (3 points or more). */
export function fitAffine(src, dst) {
  if (src.length < 3) return null
  const AtA = Array.from({ length: 3 }, () => new Array(3).fill(0))
  const bx = [0, 0, 0]
  const by = [0, 0, 0]
  for (let i = 0; i < src.length; i++) {
    const r = [src[i].x, src[i].y, 1]
    for (let a = 0; a < 3; a++) {
      bx[a] += r[a] * dst[i].x
      by[a] += r[a] * dst[i].y
      for (let c = 0; c < 3; c++) AtA[a][c] += r[a] * r[c]
    }
  }
  const px = solve(AtA, bx)
  const py = solve(AtA, by)
  return px && py ? [...px, ...py] : null
}

/** CSS matrix3d() that maps an element's own px box (origin top-left) by H (element px -> parent px). */
export function cssMatrix3d(H) {
  const [a, b, c, d, e, f, g, h, i] = H
  return `matrix3d(${[a, d, 0, g, b, e, 0, h, 0, 0, 1, 0, c, f, 0, i].map((v) => +v.toFixed(10)).join(',')})`
}
