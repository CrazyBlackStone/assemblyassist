import { useEffect, useMemo, useRef, useState } from 'react'
import { packageGeometry, packageExtent, toBoard, markerOutside } from '../lib/bom/packages.js'
import { boardToScreen, boardToSvgMatrix, directionOf } from '../lib/view.js'
import { PartBody } from './PartGlyph.jsx'

// Panel 1's picture: the real board around the current part (from the Gerbers), seen exactly
// as panel 2 shows it, turned with the 3D view and mirrored when the board is turned over.
// The part is drawn seated on its pads with its mark lit, plus the same amber marker the 3D
// board shows, and a scale bar so sizes can be told apart.

const MARK_NAMES = { pin1: 'Pin 1', cathode: 'Cathode band', plus: 'Plus (+) band', minus: 'Minus (−) stripe' }
const urlCache = new WeakMap()

function boardImages(render) {
  if (!render?.svg) return null
  let u = urlCache.get(render)
  if (!u) {
    const url = (svg) => (svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : null)
    u = { top: url(render.svg), bottom: url(render.svgBottom) }
    urlCache.set(render, u)
  }
  return u
}

/** Where the mark is, in words, as the part appears on screen. */
export function orientationText(part, g, heading) {
  if (!g.mark) return null
  const loc = part.loc
  const side = loc.side === 'bottom' ? 'bottom' : 'top'
  const centre = toBoard({ x: g.body.cx, y: g.body.cy }, loc)
  const mark = toBoard({ x: g.mark.x, y: g.mark.y }, loc)
  const s = boardToScreen(mark, centre, side, heading)
  const { word, arrow } = directionOf(s.x, s.y)
  return { name: MARK_NAMES[g.mark.type] ?? 'Mark', word, arrow }
}

const NICE = [0.25, 0.5, 1, 2, 5, 10, 20, 50]

export function Closeup({ project, part, heading }) {
  const boxRef = useRef(null)
  const [box, setBox] = useState({ w: 300, h: 300 })
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width || 300, h: e.contentRect.height || 300 }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { render, board } = project
  const loc = part.loc
  const side = loc.side === 'bottom' ? 'bottom' : 'top'
  const g = useMemo(() => packageGeometry(part), [part])
  const ex = packageExtent(g)
  const marker = markerOutside(g, ex)
  const c = toBoard({ x: ex.cx, y: ex.cy }, loc)

  // Neighbours' pads, for boards without Gerbers.
  const others = useMemo(() => {
    if (render?.svg) return []
    return Object.values(board.parts)
      .filter((p) => p.loc && p.ref !== part.ref && (p.loc.side === 'bottom') === (side === 'bottom'))
      .flatMap((p) => packageGeometry(p).pads.map((pad) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => toBoard({ x: pad.x + (sx * pad.w) / 2, y: pad.y + (sy * pad.h) / 2 }, p.loc))))
  }, [board, render, part.ref, side])

  // View span: the footprint and its neighbours (about 2.4× its size, at least 4 mm), matched
  // to the panel's shape.
  const S = Math.min(60, Math.max(4, Math.max(ex.w, ex.h) * 2.4))
  const aspect = box.w / Math.max(1, box.h)
  const vw = aspect >= 1 ? S * aspect : S
  const vh = aspect >= 1 ? S : S / aspect
  const M = boardToSvgMatrix(c, side, heading)
  const imgs = boardImages(render)
  const [bx, by, bw, bh] = render?.viewBox ?? [0, 0, 0, 0]
  const scale = NICE.filter((n) => n <= vw * 0.28).pop() ?? NICE[0]
  const pxPerMm = box.w / vw
  const mirror = side === 'bottom' ? -1 : 1

  return (
    <div className="closeup" ref={boxRef}>
      <svg viewBox={`${-vw / 2} ${-vh / 2} ${vw} ${vh}`} role="img" aria-label={`${part.ref} on the board`}>
        <rect x={-vw / 2} y={-vh / 2} width={vw} height={vh} fill="#123d2e" />
        <g transform={`matrix(${M.join(' ')})`}>
          {imgs?.[side] && (
            <g transform={side === 'bottom' ? `matrix(-1 0 0 -1 ${2 * bx + bw} 0)` : 'matrix(1 0 0 -1 0 0)'}>
              <image href={imgs[side]} x={bx} y={by} width={bw} height={bh} preserveAspectRatio="xMidYMid meet" />
            </g>
          )}
          {others.map((poly, i) => (
            <polygon key={i} points={poly.map((q) => `${q.x},${q.y}`).join(' ')} fill="#b8a46a" opacity="0.7" />
          ))}
          <g transform={`translate(${loc.x} ${loc.y}) rotate(${loc.rot}) scale(${mirror} -1)`}>
            {!imgs && g.pads.map((pad, i) => <rect key={i} x={pad.x - pad.w / 2} y={-pad.y - pad.h / 2} width={pad.w} height={pad.h} fill="#d8b45a" />)}
            <g opacity="0.92">
              <PartBody part={part} g={g} highlight scale={S / 12} />
            </g>
            {marker?.shape === 'dot' && <circle cx={marker.x} cy={-marker.y} r={marker.r} fill="#ffb000" className="lit" />}
            {marker?.shape === 'bar' && <rect x={marker.x - marker.w / 2} y={-marker.y - marker.h / 2} width={marker.w} height={marker.h} rx={Math.min(marker.w, marker.h) / 2} fill="#ffb000" className="lit" />}
          </g>
        </g>
      </svg>
      <div className="scalebar" aria-label={`Scale: ${scale} mm`}>
        <span>{scale} mm</span>
        <i style={{ width: scale * pxPerMm }} />
      </div>
    </div>
  )
}
