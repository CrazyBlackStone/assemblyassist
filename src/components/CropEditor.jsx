import { useEffect, useRef, useState } from 'react'
import { useVideoRect } from './BoardOverlay.jsx'
import { cleanCrop } from '../lib/crop.js'
import { Icon } from './ui.jsx'

// Choose the part of the camera picture to use: a frame over the whole picture, dragged by its
// middle and resized by its corners. Used on the laptop's camera panel and on the phone.

const WHOLE = { x: 0, y: 0, w: 1, h: 1 }
const MIN = 0.15

/** The frame after dragging `handle` (move, tl, tr, br, bl) by (dx, dy), kept inside the picture. */
export function dragFrame(r, handle, dx, dy) {
  let { x, y, w, h } = r
  if (handle === 'move') {
    x = Math.min(1 - w, Math.max(0, x + dx))
    y = Math.min(1 - h, Math.max(0, y + dy))
    return { x, y, w, h }
  }
  let x2 = x + w
  let y2 = y + h
  if (handle.includes('l')) x = Math.min(x2 - MIN, Math.max(0, x + dx))
  if (handle.includes('r')) x2 = Math.max(x + MIN, Math.min(1, x2 + dx))
  if (handle.includes('t')) y = Math.min(y2 - MIN, Math.max(0, y + dy))
  if (handle.includes('b')) y2 = Math.max(y + MIN, Math.min(1, y2 + dy))
  return { x, y, w: x2 - x, h: y2 - y }
}

/**
 * `stream`: the whole camera picture. `crop`: the current crop (null = whole). `fit`: a frame
 * around the board when its outline is known (for "Fit to Board"). onSave(crop|null), onCancel().
 */
export function CropEditor({ stream, crop, fit = null, onSave, onCancel, note = 'Drag the frame around the board. Only this part of the picture is sent and checked.' }) {
  const boxRef = useRef(null)
  const videoRef = useRef(null)
  const [aspect, setAspect] = useState(16 / 9)
  const [r, setR] = useState(cleanCrop(crop) ?? fit ?? { x: 0.1, y: 0.1, w: 0.8, h: 0.8 })
  const drag = useRef(null)
  const rect = useVideoRect(boxRef, aspect)

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.srcObject = stream ?? null
    v.play().catch(() => {})
    const onMeta = () => v.videoWidth && setAspect(v.videoWidth / v.videoHeight)
    v.addEventListener('loadedmetadata', onMeta)
    v.addEventListener('resize', onMeta)
    return () => {
      v.removeEventListener('loadedmetadata', onMeta)
      v.removeEventListener('resize', onMeta)
    }
  }, [stream])

  const down = (handle) => (e) => {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = { handle, x: e.clientX, y: e.clientY, start: r }
  }
  const move = (e) => {
    const d = drag.current
    if (!d || !rect) return
    setR(dragFrame(d.start, d.handle, (e.clientX - d.x) / rect.dispW, (e.clientY - d.y) / rect.dispH))
  }
  const up = () => {
    drag.current = null
  }

  const style = rect && { left: rect.offX + r.x * rect.dispW, top: rect.offY + r.y * rect.dispH, width: r.w * rect.dispW, height: r.h * rect.dispH }
  const whole = r.w > 0.97 && r.h > 0.97
  return (
    <div className="crop-editor" onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div className="crop-stage" ref={boxRef}>
        <video ref={videoRef} muted playsInline autoPlay />
        {style && (
          <div className="crop-frame" style={style} onPointerDown={down('move')} role="group" aria-label="Crop frame">
            {['tl', 'tr', 'br', 'bl'].map((h) => (
              <span key={h} className={`crop-handle ${h}`} onPointerDown={down(h)} aria-label={`Resize from the ${h} corner`} />
            ))}
          </div>
        )}
      </div>
      <div className="crop-bar glass">
        <p className="t-subhead" style={{ margin: 0 }}>
          <Icon name="crop" /> {note}
        </p>
        <div className="crop-actions">
          {fit && (
            <button className="btn sm" onClick={() => setR(fit)}>
              <Icon name="board" /> Fit to Board
            </button>
          )}
          <button className="btn sm" onClick={() => setR(WHOLE)} disabled={whole}>
            Whole Picture
          </button>
          <span className="spacer" />
          <button className="btn sm plain" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn sm primary" onClick={() => onSave(cleanCrop(r))}>
            <Icon name="check" /> Save
          </button>
        </div>
      </div>
    </div>
  )
}
