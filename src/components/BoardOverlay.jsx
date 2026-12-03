import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../lib/store.js'
import { ui } from '../state/ui.js'
import { boardOutline, calibrationFromCorners, boardToImage, turnCorners } from '../lib/geometry/board.js'
import { solveHomography, cssMatrix3d } from '../lib/vision/homography.js'
import { svgDataUrl } from '../lib/vision/frames.js'
import { packageGeometry, packageExtent, toBoard } from '../lib/bom/packages.js'
import { autoAlign, cancelAlign, setAlignCorners, setAlignSide } from '../lib/verify/align.js'
import { runCommand } from '../lib/voice/controller.js'
import { Icon, Seg } from './ui.jsx'

// The board drawn over the camera image.
//  - AlignBoard: the outline editor. The board's own render sits inside an outline with four
//    corner handles; drag the corners onto the board's corners (or drag inside to move it).
//    Every part is a dot; the current part is outlined, so you can see where it goes.
//  - LiveOutline: once lined up, a faint outline and the current part's spot on the video.

const SIDE_NAME = { top: 'front', bottom: 'back' }

/** Where the video is drawn inside its box (object-fit: contain). */
export function useVideoRect(boxRef, aspect) {
  const [rect, setRect] = useState(null)
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      const boxAspect = r.width / r.height
      const dispW = boxAspect > aspect ? r.height * aspect : r.width
      const dispH = boxAspect > aspect ? r.height : r.width / aspect
      setRect({ w: r.width, h: r.height, offX: (r.width - dispW) / 2, offY: (r.height - dispH) / 2, dispW, dispH })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [boxRef, aspect])
  return rect
}

const partSide = (p) => (p.loc?.side === 'bottom' ? 'bottom' : 'top')

/** Board-mm points of a part's footprint outline (four corners) and its centre. */
function footprintPoints(part) {
  const e = packageExtent(packageGeometry(part))
  const corners = [
    [e.minX, e.minY],
    [e.maxX, e.minY],
    [e.maxX, e.maxY],
    [e.minX, e.maxY],
  ].map(([x, y]) => toBoard({ x, y }, part.loc))
  return { corners, centre: toBoard({ x: e.cx, y: e.cy }, part.loc) }
}

export function AlignBoard({ project, rect, aspect }) {
  const a = useStore(ui, (u) => u.aligning)
  const outline = useMemo(() => boardOutline(project.render), [project.render])
  const drag = useRef(null)
  const layer = useRef(null)
  if (!a || !rect) return null
  const side = a.side
  const toPx = (n) => ({ x: rect.offX + n.x * rect.dispW, y: rect.offY + n.y * rect.dispH })
  const toNorm = (p) => ({ x: (p.x - rect.offX) / rect.dispW, y: (p.y - rect.offY) / rect.dispH })
  const px = a.corners.map(toPx)
  const cal = calibrationFromCorners(outline, side, a.corners)
  const svg = side === 'bottom' ? (project.render.svgBottom ?? null) : project.render.svg
  const vw = 400
  const vh = (400 * outline.h) / outline.w
  const Himg = solveHomography(
    [
      { x: 0, y: 0 },
      { x: vw, y: 0 },
      { x: vw, y: vh },
      { x: 0, y: vh },
    ],
    px,
  )
  const parts = Object.values(project.board.parts).filter((p) => p.loc && (partSide(p) === side || packageGeometry(p).tht))
  const cur = project.current && project.board.parts[project.current]?.loc ? project.board.parts[project.current] : null
  const at = (pt) => toPx(boardToImage(cal, pt))

  const local = (e) => {
    const r = layer.current.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const down = (e, which) => {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = { which, start: local(e), corners: a.corners }
  }
  const move = (e) => {
    const d = drag.current
    if (!d) return
    const p = local(e)
    const dx = (p.x - d.start.x) / rect.dispW
    const dy = (p.y - d.start.y) / rect.dispH
    const clamp = (q) => ({ x: Math.min(1.2, Math.max(-0.2, q.x)), y: Math.min(1.2, Math.max(-0.2, q.y)) })
    if (d.which === 'all') setAlignCorners(d.corners.map((q) => clamp({ x: q.x + dx, y: q.y + dy })))
    else setAlignCorners(d.corners.map((q, i) => (i === d.which ? clamp(toNorm(p)) : q)))
  }
  const up = () => (drag.current = null)

  const hint =
    a.sideHint && a.sideHint !== side
      ? `This looks like the ${SIDE_NAME[a.sideHint]} of the board. Turn it over, or switch to ${SIDE_NAME[a.sideHint] === 'back' ? 'Back' : 'Front'}.`
      : a.auto === 'searching'
        ? 'Looking for the board…'
        : a.auto === 'found'
          ? 'Found it! Check the outline sits on the board’s edges, then Save.'
          : a.auto === 'none'
            ? 'I couldn’t spot the board. Drag the four corners onto its corners.'
            : 'Drag the corners onto the board’s corners. Drag inside to move it.'

  return (
    <div className="align-layer" ref={layer} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {svg && Himg && <img className="align-img" src={svgDataUrl(svg)} alt="" width={vw} height={vh} style={{ width: vw, height: vh, transform: cssMatrix3d(Himg) }} draggable={false} />}
      <svg className="align-svg" width={rect.w} height={rect.h}>
        <polygon className="align-body" points={px.map((p) => `${p.x},${p.y}`).join(' ')} onPointerDown={(e) => down(e, 'all')} />
        {cal &&
          parts.map((p) => {
            const c = at(footprintPoints(p).centre)
            return <circle key={p.ref} cx={c.x} cy={c.y} r={p.ref === cur?.ref ? 0 : 2.2} className="align-dot" />
          })}
        {cal && cur && partSide(cur) === side && <CurrentPart part={cur} at={at} />}
        {px.map((p, i) => (
          <g key={i} className="align-handle" onPointerDown={(e) => down(e, i)} transform={`translate(${p.x} ${p.y})`}>
            <circle r="16" />
            <path d="M-6 0H6M0 -6V6" />
          </g>
        ))}
      </svg>
      <div className="align-hint glass">
        <Icon name="board" />
        <span>
          <b>Line up the {SIDE_NAME[side]}</b> {hint}
        </span>
      </div>
      <div className="align-bar glass" onPointerDown={(e) => e.stopPropagation()}>
        <div className="align-row">
          <Seg value={side} options={[['top', 'Front'], ['bottom', 'Back']]} onChange={setAlignSide} />
          <button className="btn sm" onClick={() => setAlignCorners(turnCorners(a.corners, aspect))} title="Turn the outline a quarter turn">
            <Icon name="rotate" /> Turn
          </button>
          <button className="btn sm" onClick={autoAlign} disabled={a.auto === 'searching'}>
            {a.auto === 'searching' ? <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} /> : <Icon name="target" />} Find Board
          </button>
        </div>
        <div className="align-row end">
          <button className="btn sm plain" onClick={cancelAlign}>
            Cancel
          </button>
          <button className="btn sm primary" onClick={() => runCommand({ type: 'save-align' })}>
            <Icon name="check" /> Save
          </button>
        </div>
      </div>
    </div>
  )
}

function CurrentPart({ part, at, lost = false }) {
  const { corners, centre } = footprintPoints(part)
  const pts = corners.map(at)
  const c = at(centre)
  const top = Math.min(...pts.map((p) => p.y))
  return (
    <g className={`align-cur ${lost ? 'lost' : ''}`}>
      <polygon points={pts.map((p) => `${p.x},${p.y}`).join(' ')} />
      <text x={c.x} y={top - 8}>
        {part.ref}
      </text>
    </g>
  )
}

/** The outline and the current part's spot over the live video, once the board is lined up. */
export function LiveOutline({ project, cal, rect, lost }) {
  if (!cal || !rect) return null
  const toPx = (n) => ({ x: rect.offX + n.x * rect.dispW, y: rect.offY + n.y * rect.dispH })
  const at = (pt) => toPx(boardToImage(cal, pt))
  const px = cal.corners.map(toPx)
  const cur = project.current ? project.board.parts[project.current] : null
  return (
    <svg className={`live-outline ${lost ? 'lost' : ''}`} width={rect.w} height={rect.h}>
      <polygon points={px.map((p) => `${p.x},${p.y}`).join(' ')} />
      {cur?.loc && partSide(cur) === cal.side && <CurrentPart part={cur} at={at} lost={lost} />}
    </svg>
  )
}
