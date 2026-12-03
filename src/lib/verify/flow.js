import { project, dispatch, STATUS, currentSide } from '../../state/projects.js'
import { ui, setUi, toast } from '../../state/ui.js'
import { captureStill, streamFor, torchState, switchTorch } from '../camera.js'
import { startAlign, alignmentFor, syncAlign } from './align.js'
import { sequenceOf } from '../plan/plan.js'
import { verifyPart, crops } from './verify.js'
import { speak, sayRef } from '../voice/speech.js'
import { ISSUE_LABELS } from '../ai/tasks/verify.js'
import { personalityOn, onCheck } from '../voice/personality.js'

// Orchestrates checks so buttons and voice behave identically.

let checkCtrl = null

const hasCamera = (p) => Boolean(streamFor(p.settings.cameraSource))

// What would help the next photo, from the check's hint (see hintFor in tasks/verify.js).
const HINTS = {
  light: (torch) =>
    torch?.supported && !torch.on ? 'Turn the flashlight on, then retake.' : 'Add light: a desk lamp from the side works well. Then retake.',
  glare: (torch) => (torch?.on ? 'There’s glare: turn the flashlight off or tilt the camera a little.' : 'There’s glare: tilt the light or the camera a little.'),
  steady: () => 'The photo is blurry: hold the camera still, then retake.',
  closer: () => 'It’s too small to see its marks: move the camera closer, then retake.',
  board: () => 'The board’s printed mark and the design file point different ways: check it against the board’s mark.',
  led: () => 'I can’t see a mark on top of this LED. Many show the cathode only underneath: check the reel or the datasheet.',
}

export const hintText = (hint, torch) => HINTS[hint]?.(torch) ?? 'Move closer or add light, then retake.'

function summarize(ref, r, torch) {
  const fun = personalityOn(project.get())
  if (!r.ok) return fun ? `I couldn’t check ${sayRef(ref)} this time. Have a look yourself, or say check to try again.` : `${sayRef(ref)}: not checked.`
  const d = r.data
  if (d.verdict === 'problem') return `${sayRef(ref)}: ${d.issues.map((i) => ISSUE_LABELS[i.type]).join(', ')}.${fun ? ` ${onCheck(ref, 'problem')}` : ''}`
  if (d.verdict === 'unclear') return fun ? `Hmm, I can’t quite see ${sayRef(ref)}. ${hintText(d.hint, torch)}` : `${sayRef(ref)}: can't tell. ${hintText(d.hint, torch)}`
  if (fun) {
    const fixed = onCheck(ref, 'ok')
    return fixed ? `${sayRef(ref)} looks right now. ${fixed}` : `${sayRef(ref)} looks great to me. Give it a quick look to confirm.`
  }
  return `${sayRef(ref)} looks right. Confirm it.`
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * When the light stopped a check, fix it with the flashlight if the camera has one: on when it
 * was too dark, off when it caused glare. Returns 'on' / 'off' when it switched, else null.
 */
export async function fixLight(source, hint) {
  const torch = torchState(source)
  if (!torch?.supported) return null
  if (hint === 'light' && !torch.on) return (await switchTorch(source, true)) ? 'on' : null
  if (hint === 'glare' && torch.on) return (await switchTorch(source, false)) ? 'off' : null
  return null
}
const RELIT = { on: 'It’s a bit dark, so I’ve turned the flashlight on. Checking again.', off: 'The flashlight was causing glare, so I’ve turned it off. Checking again.' }
// The camera needs a moment to settle its exposure after the light changes.
const SETTLE_MS = 1200

/** Check one part (default: the part just placed). Shows the result over the video. */
export async function checkPart(ref, { relit = false } = {}) {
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
  // Can't tell because of the light: switch the flashlight and take one more photo.
  if (r.ok && r.data.verdict === 'unclear' && !relit) {
    const changed = await fixLight(p.settings.cameraSource, r.data.hint)
    if (changed && !ctrl.signal.aborted && ui.get().check?.ref === ref) {
      speak(RELIT[changed])
      setUi({ check: { ref, status: 'capturing', note: changed === 'on' ? 'Flashlight on' : 'Flashlight off' } })
      await pause(SETTLE_MS)
      if (ctrl.signal.aborted || ui.get().check?.ref !== ref) return
      return checkPart(ref, { relit: true })
    }
  }
  if (r.ok) dispatch({ type: 'verification', ref, result: { verdict: r.data.verdict, orientation: r.data.orientation, soldering: r.data.soldering, issues: r.data.issues, user: null } })
  setUi({ check: { ref, status: r.ok ? 'done' : 'error', result: r, error: r.error } })
  speak(summarize(ref, r, torchState(p.settings.cameraSource)))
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
  const checkAll = async (list, frame) => {
    let next = 0
    const worker = async () => {
      while (next < list.length && !ctrl.signal.aborted) {
        const ref = list[next++]
        update(ref, { status: 'checking' })
        const r = await verifyPart({ project: project.get(), ref, still: frame, signal: ctrl.signal })
        if (ctrl.signal.aborted) return
        if (r.ok) dispatch({ type: 'verification', ref, result: { verdict: r.data.verdict, orientation: r.data.orientation, soldering: r.data.soldering, issues: r.data.issues } })
        update(ref, { status: r.ok ? r.data.verdict : 'error', result: r })
      }
    }
    await Promise.all([worker(), worker()])
  }
  await checkAll(refs, still)
  if (ctrl.signal.aborted) return
  // The light kept some parts unreadable: fix it with the flashlight and check those again.
  const unread = (ui.get().review?.items ?? []).filter((i) => i.status === 'unclear' && ['light', 'glare'].includes(i.result?.data?.hint))
  if (unread.length) {
    const dark = unread.filter((i) => i.result.data.hint === 'light').length
    const changed = await fixLight(p.settings.cameraSource, dark * 2 >= unread.length ? 'light' : 'glare')
    if (changed && !ctrl.signal.aborted) {
      speak(changed === 'on' ? `${unread.length} were too dark to read. Flashlight on, checking them again.` : `${unread.length} had glare. Flashlight off, checking them again.`)
      await pause(SETTLE_MS)
      try {
        const again = (await captureStill(p.settings.cameraSource)).canvas
        if (!ctrl.signal.aborted) await checkAll(unread.map((i) => i.ref), again)
      } catch {
        // keep the first results
      }
      if (ctrl.signal.aborted) return
    }
  }
  const items = ui.get().review?.items ?? []
  const bad = items.filter((i) => i.status === 'problem').map((i) => i.ref)
  const unclear = items.filter((i) => i.status === 'unclear' || i.status === 'error')
  setUi({ review: { ...ui.get().review, status: 'done', activeRef: null } })
  const tip = unclear.length ? hintText(unclear.find((i) => i.result?.data?.hint)?.result.data.hint, torchState(p.settings.cameraSource)) : ''
  speak(bad.length ? `Check ${bad.map(sayRef).join(', ')}.` : unclear.length ? `${unclear.length} parts unclear. No problems seen; confirm by eye. ${tip}` : 'No problems seen. Confirm by eye.')
}

export function closeReview() {
  reviewCtrl?.abort()
  setUi({ review: null })
}
