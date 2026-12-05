import { useEffect, useState } from 'react'
import { ownFocusTip } from '../lib/focus.js'
import { focusCamera, chooseLens } from '../lib/camera.js'
import { Icon } from './ui.jsx'

// Focus controls (src/lib/focus.js): on the phone under its picture, and on the laptop's camera
// panel for whichever camera feeds it (the phone is controlled from there too, so it can stay
// propped up over the board).

/** Manual focus: near on the left, far on the right. */
export function FocusSlider({ focus, onFocus }) {
  const m = focus.can.manual
  const [value, setValue] = useState(focus.distance ?? (m.min + m.max) / 2)
  useEffect(() => {
    if (focus.mode !== 'manual' && typeof focus.distance === 'number') setValue(focus.distance)
  }, [focus.mode, focus.distance])
  return (
    <label className="focus-row">
      <span className="t-subhead">Near</span>
      <input
        type="range"
        min={m.min}
        max={m.max}
        step={m.step}
        value={value}
        onChange={(e) => {
          const v = Number(e.target.value)
          setValue(v)
          onFocus({ mode: 'manual', distance: v })
        }}
        aria-label="Manual focus"
      />
      <span className="t-subhead">Far</span>
    </label>
  )
}

function LensPicker({ lenses, lens, onLens }) {
  if (lenses.length < 2) return null
  return (
    <label className="focus-row">
      <Icon name="camera" />
      <span className="t-subhead">Lens</span>
      <select value={lens ?? ''} onChange={(e) => onLens(e.target.value)} aria-label="Lens">
        {!lenses.some((l) => l.id === lens) && <option value="">This lens</option>}
        {lenses.map((l) => (
          <option key={l.id} value={l.id}>
            {l.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** The phone's focus controls under its picture, and the lens picker. */
export function PhoneFocus({ focus, lenses, lens, onFocus, onLens }) {
  if (!focus) return null
  const { can, mode } = focus
  return (
    <div className="phone-focus">
      {can.point || can.auto ? (
        <div className="focus-row">
          <Icon name="focus" />
          <span className="t-subhead grow">{!can.point ? 'The camera keeps focusing by itself.' : mode === 'point' ? 'Focus held. Tap the board again if it moves.' : 'Blurry? Tap the board in the picture to focus on it.'}</span>
          {can.auto && (
            <button className={`btn sm ${mode === 'auto' ? 'on' : ''}`} onClick={() => onFocus({ mode: 'auto' })} aria-pressed={mode === 'auto'} title="Keep focusing by itself">
              Auto
            </button>
          )}
        </div>
      ) : (
        !can.manual && <p className="section-foot" style={{ margin: 0 }}>{ownFocusTip(lenses, { lens })}</p>
      )}
      {can.manual && <FocusSlider focus={focus} onFocus={onFocus} />}
      <LensPicker lenses={lenses} lens={lens} onLens={onLens} />
    </div>
  )
}

/**
 * The laptop's focus panel, opened by the camera panel's Focus button (which focuses on the
 * current part straight away). `focus`: the camera's focus state, null while the phone hasn't
 * said what its camera can do.
 */
export function FocusPanel({ source, focus, last, onFocusBoard, onClose }) {
  const phone = source === 'phone'
  const what = last ? (last.what === 'board' ? 'the board' : (last.what ?? 'the middle of the picture')) : null
  let status
  if (!focus) status = phone ? 'Asked the phone to focus. If nothing changes, reload the PARVIS page on the phone: an older page can’t take focus requests.' : 'Waiting for the camera…'
  else if (focus.mode === 'point') status = focus.tapped ? 'Focused where you tapped on the phone, and held there.' : what ? `Focused on ${what}, and held there while you work. Press Focus again if you move the board.` : 'Focus held.'
  else if (focus.mode === 'auto') status = focus.can.point ? 'Auto focus: it refocuses by itself. Hands over the board can pull it away; Focus holds it on the board.' : 'Auto focus: it refocuses by itself.'
  else if (focus.mode === 'manual') status = 'Manual focus: slide until the parts look sharp.'
  else status = ownFocusTip(focus.lenses ?? [], { phone, lens: focus.lens })
  return (
    <div className="focus-panel glass" role="dialog" aria-label="Focus">
      <div className="card-row">
        <Icon name="focus" />
        <b>Focus</b>
        <span className="spacer" />
        <button className="btn icon sm plain" onClick={onClose} aria-label="Close focus">
          <Icon name="x" />
        </button>
      </div>
      <p className="t-subhead" style={{ margin: 0 }}>
        {status}
      </p>
      {(!focus || focus.can.point || focus.can.auto) && (
        <div className="card-row">
          {(!focus || focus.can.point) && (
            <button className="btn sm primary" onClick={onFocusBoard}>
              <Icon name="focus" /> Focus on the Board
            </button>
          )}
          {focus?.can.auto && (
            <button className={`btn sm ${focus.mode === 'auto' ? 'on' : ''}`} onClick={() => focusCamera(source, { mode: 'auto' })} aria-pressed={focus.mode === 'auto'}>
              Auto
            </button>
          )}
        </div>
      )}
      {focus?.can.manual && <FocusSlider focus={focus} onFocus={(req) => focusCamera(source, req)} />}
      {phone && focus && <LensPicker lenses={focus.lenses ?? []} lens={focus.lens} onLens={chooseLens} />}
      {phone && focus?.lenses?.length > 1 && <p className="faint t-footnote" style={{ margin: 0 }}>Another lens shows the board at another size: crop and line it up again after switching.</p>}
    </div>
  )
}
