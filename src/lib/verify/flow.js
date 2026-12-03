import { project, dispatch, STATUS, currentSide } from '../../state/projects.js'
import { ui, setUi, toast } from '../../state/ui.js'
import { captureStill, streamFor } from '../camera.js'
import { startAlign, alignmentFor, syncAlign } from './align.js'
import { sequenceOf } from '../plan/plan.js'
import { verifyPart, crops } from './verify.js'
import { speak, sayRef } from '../voice/speech.js'
import { ISSUE_LABELS } from '../ai/tasks/verify.js'
import { personalityOn, onCheck } from '../voice/personality.js'

// Orchestrates checks so buttons and voice behave identically.

let checkCtrl = null

const hasCamera = (p) => Boolean(streamFor(p.settings.cameraSource))

function summarize(ref, r) {
  const fun = personalityOn(project.get())
  if (!r.ok) return fun ? `I couldn’t check ${sayRef(ref)} this time. Have a look yourself, or say check to try again.` : `${sayRef(ref)}: not checked.`
  const d = r.data
  if (d.verdict === 'problem') return `${sayRef(ref)}: ${d.issues.map((i) => ISSUE_LABELS[i.type]).join(', ')}.${fun ? ` ${onCheck(ref, 'problem')}` : ''}`
  if (d.verdict === 'unclear') return fun ? `Hmm, I can’t quite see ${sayRef(ref)}. Could you bring the light or the camera a little closer?` : `${sayRef(ref)}: can't tell. Move closer or add light.`
  if (fun) {
    const fixed = onCheck(ref, 'ok')
    return fixed ? `${sayRef(ref)} looks right now. ${fixed}` : `${sayRef(ref)} looks great to me. Give it a quick look to confirm.`
  }
  return `${sayRef(ref)} looks right. Confirm it.`
}

/** Check one part (default: the part just placed). Shows the result over the video. */
export async function checkPart(ref) {
  const p = project.get()
  if (!p || !ref) return
  if (!hasCamera(p)) return toast('Connect the camera to check parts')
  checkCtrl?.abort()
  const ctrl = new AbortController()
  checkCtrl = ctrl
  setUi({ check: { ref, status: 'capturing' }, review: null })
  await syncAlign() // the board may have moved since the last look
  let still
  try {
    still = (await captureStill(p.settings.cameraSource)).canvas
  } catch (e) {
    setUi({ check: { ref, status: 'error', error: e.message } })
    return
  }
  const side = p.board.parts[ref]?.loc?.side === 'bottom' ? 'bottom' : 'top'
  if (!alignmentFor(p, side)) {
    // Line the board up first; the check carries on once the outline is saved.
    setUi({ check: null })
    speak(`Let's line up the ${side === 'bottom' ? 'back' : 'front'} of the board first. Drag the outline onto the board, or tap Find Board.`)
    return startAlign(side, { then: { type: 'check', ref } })
  }
  setUi({ check: { ref, status: 'checking' } })
  const r = await verifyPart({ project: project.get(), ref, still, signal: ctrl.signal })
  if (ctrl.signal.aborted || ui.get().check?.ref !== ref) return
  if (r.kind === 'cancelled') return setUi({ check: null })
  if (r.ok) dispatch({ type: 'verification', ref, result: { verdict: r.data.verdict, orientation: r.data.orientation, soldering: r.data.soldering, issues: r.data.issues, user: null } })
  setUi({ check: { ref, status: r.ok ? 'done' : 'error', result: r, error: r.error } })
  speak(summarize(ref, r))
}

export function closeCheck() {
  checkCtrl?.abort()
  setUi({ check: null })
}

/** The user's own call on a checked part. */
export function confirmCheck(user) {
  const c = ui.get().check
  if (!c) return false
  dispatch({ type: 'verification', ref: c.ref, result: { user } })
  setUi({ check: null })
  return true
}

/** Mark the current part placed, move on, and check it in the background. */
export function placeCurrent() {
  const p = project.get()
  const ref = p?.current
  if (!ref) return null
  dispatch({ type: 'mark', ref, status: STATUS.placed })
  if (hasCamera(p)) checkPart(ref)
  return ref
}

// ---------------- calibration ----------------
// Lining the camera up with the board lives in align.js (outline editor and following).

export { startAlign as startCalibration } from './align.js'

// ---------------- final review ("Done") ----------------

let reviewCtrl = null

export async function runReview() {
  const p = project.get()
  if (!p) return
  if (!hasCamera(p)) return toast('Connect the camera to review')
  const side = currentSide(p)
  if (!alignmentFor(p, side)) {
    speak(`Let's line up the ${side === 'bottom' ? 'back' : 'front'} of the board first.`)
    return startAlign(side, { then: { type: 'review' } })
  }
  closeCheck()
  await syncAlign()
  reviewCtrl?.abort()
  const ctrl = new AbortController()
  reviewCtrl = ctrl
  // Review the side that is facing the camera.
  const refs = sequenceOf(p.plan).filter((r) => p.status[r] === STATUS.placed && (p.board.parts[r].loc?.side === 'bottom') === (side === 'bottom'))
  if (!refs.length) return toast('Nothing placed on this side yet')
  crops.reset()
  setUi({ review: { status: 'capturing', items: refs.map((ref) => ({ ref, status: 'wait' })), activeRef: null } })
  let still
  try {
    still = (await captureStill(p.settings.cameraSource)).canvas
  } catch (e) {
    setUi({ review: null })
    return toast(e.message)
  }
  speak(`Checking ${refs.length} parts.`)
  const update = (ref, patch) => {
    const rv = ui.get().review
    if (!rv) return
    setUi({ review: { ...rv, status: 'running', activeRef: patch.status === 'checking' ? ref : rv.activeRef, items: rv.items.map((it) => (it.ref === ref ? { ...it, ...patch } : it)) } })
  }
  // Two at a time: parts light up in order on the board while their checks run.
  let next = 0
  const worker = async () => {
    while (next < refs.length && !ctrl.signal.aborted) {
      const ref = refs[next++]
      update(ref, { status: 'checking' })
      const r = await verifyPart({ project: project.get(), ref, still, signal: ctrl.signal })
      if (ctrl.signal.aborted) return
      if (r.ok) dispatch({ type: 'verification', ref, result: { verdict: r.data.verdict, orientation: r.data.orientation, soldering: r.data.soldering, issues: r.data.issues } })
      update(ref, { status: r.ok ? r.data.verdict : 'error', result: r })
    }
  }
  await Promise.all([worker(), worker()])
  if (ctrl.signal.aborted) return
  const items = ui.get().review?.items ?? []
  const bad = items.filter((i) => i.status === 'problem').map((i) => i.ref)
  const unclear = items.filter((i) => i.status === 'unclear' || i.status === 'error').length
  setUi({ review: { ...ui.get().review, status: 'done', activeRef: null } })
  speak(bad.length ? `Check ${bad.map(sayRef).join(', ')}.` : unclear ? `${unclear} parts unclear. No problems seen; confirm by eye.` : 'No problems seen. Confirm by eye.')
}

export function closeReview() {
  reviewCtrl?.abort()
  setUi({ review: null })
}
