import { createStore } from '../store.js'
import { project, dispatch, currentSide, calibrationFor } from '../../state/projects.js'
import { ui, setUi, toast } from '../../state/ui.js'
import { getVideo } from '../camera.js'
import { boardOutline, sideCorners, calibrationFromCorners, defaultCorners, boardToImage } from '../geometry/board.js'
import { detectBoard, matchView, refineQuad, createTracker, trackStep, polyArea } from '../vision/board.js'
import { grabFrame, renderRefs } from '../vision/frames.js'
import { speak } from '../voice/speech.js'

// Lining the camera image up with the board, and keeping it lined up.
//  - The user drags the four corners of the board outline onto the board (the board's own
//    render is drawn inside the outline, every part as a dot), or lets the app find the board.
//  - While building, small patches of the board are followed from frame to frame: a nudged
//    board is followed; a board that has gone (moved far, turned over) is searched for again,
//    and if it can't be found the user is asked to line it up again.
// Each side has its own alignment; the back is the board turned over left to right.

const SIDE = { top: 'front', bottom: 'back' }

/** Live state of the alignment for the camera panel. */
export const tracking = createStore({ key: null, storage: null, initial: { status: 'idle', note: null, at: 0 } })
const setT = (patch) => tracking.set((s) => ({ ...s, ...patch, at: Date.now() }))

/** A calibration with corners (older two-tap calibrations are converted on the fly). */
export function alignmentFor(p, side) {
  const cal = calibrationFor(p, side)
  if (!cal || !p?.render) return null
  if (cal.version === 2) return cal
  const outline = boardOutline(p.render)
  return calibrationFromCorners(outline, side, sideCorners(outline, side).map((pt) => boardToImage(cal, pt)))
}

const aspectOf = (video) => (video?.videoWidth ? video.videoWidth / video.videoHeight : 16 / 9)

/**
 * Open the outline editor for a side. `then` continues what asked for it once the outline is
 * saved: { type: 'check', ref } or { type: 'review' }.
 */
export function startAlign(sideArg, { then = null } = {}) {
  const p = project.get()
  if (!p?.render) return toast('Load the Gerbers first: the outline comes from them.')
  const side = sideArg ?? currentSide(p)
  const outline = boardOutline(p.render)
  const existing = alignmentFor(p, side)
  setUi({ aligning: { side, corners: existing?.corners ?? defaultCorners(outline, aspectOf(getVideo())), then, auto: existing ? null : 'searching', sideHint: null }, check: null, review: null })
  if (!existing) autoAlign()
}

/** Find the board in the frame and put the outline on it (the right way round for the side). */
export async function autoAlign() {
  const a = ui.get().aligning
  const p = project.get()
  if (!a || !p?.render) return
  setUi({ aligning: { ...a, auto: 'searching', sideHint: null } })
  const found = await findBoard(p, a.side, { tries: 4 })
  const now = ui.get().aligning
  if (!now) return
  if (!found) return setUi({ aligning: { ...now, auto: 'none' } })
  setUi({ aligning: { ...now, corners: found.corners, auto: 'found', sideHint: found.wrongSide ? found.seen : null } })
}

/**
 * Look for the board: its four corners, turned so they match `side`'s render best. Also says
 * when the other side matches better (the board is the other way up).
 * Returns { corners, score, seen, wrongSide } or null.
 */
async function findBoard(p, side, { tries = 1 } = {}) {
  // Right after the camera opens there may be no picture yet, and exposure is still settling:
  // wait for a frame, and look a few times.
  let frame = null
  let det = null
  for (let i = 0; i < tries && !det; i++) {
    if (i) await new Promise((r) => setTimeout(r, 500))
    for (let wait = 0; wait < 20 && !(frame = grabFrame(getVideo())); wait++) await new Promise((r) => setTimeout(r, 150))
    if (frame) det = detectBoard(frame.img)
  }
  if (!frame || !det) return null
  const quadPx = det.quad.map((q) => ({ x: q.x * frame.w, y: q.y * frame.h }))
  const refs = await renderRefs(p.render)
  let turn = 0
  let seen = side
  let score = null
  if (refs) {
    const forSide = matchView(frame.gray, frame.w, frame.h, quadPx, { [side]: refs[side] })
    const both = matchView(frame.gray, frame.w, frame.h, quadPx, refs)
    if (forSide) [turn, score] = [forSide.turn, forSide.score]
    // Only call it the other side when that is clearly better.
    if (both && both.side !== side && both.score > (forSide?.score ?? 0) + 0.08) seen = both.side
  }
  let corners = [0, 1, 2, 3].map((i) => det.quad[(i + turn) % 4])
  // Sharpen the corners against the render (to about a pixel of the small frame).
  if (refs?.[side]) {
    const fine = refineQuad(frame.gray, frame.w, frame.h, corners.map((q) => ({ x: q.x * frame.w, y: q.y * frame.h })), refs[side])
    if (fine.gain > 0) [corners, score] = [fine.quad.map((q) => ({ x: q.x / frame.w, y: q.y / frame.h })), fine.score]
  }
  return { corners, score, seen, wrongSide: seen !== side, fill: det.fill }
}

export function setAlignCorners(corners) {
  const a = ui.get().aligning
  if (a) setUi({ aligning: { ...a, corners, auto: a.auto === 'searching' ? null : a.auto } })
}

export function setAlignSide(side) {
  const a = ui.get().aligning
  const p = project.get()
  if (!a || !p) return
  const existing = alignmentFor(p, side)
  setUi({ aligning: { ...a, side, corners: existing?.corners ?? a.corners, sideHint: null } })
}

export function cancelAlign() {
  setUi({ aligning: null })
}

/**
 * Save the outline as this side's alignment, then carry on with whatever asked for it.
 * Returns what to say (spoken here unless `quiet`, when the caller says it).
 */
export function saveAlign({ quiet = false } = {}) {
  const a = ui.get().aligning
  const p = project.get()
  if (!a || !p?.render) return ''
  const cal = calibrationFromCorners(boardOutline(p.render), a.side, a.corners)
  if (!cal) {
    const msg = 'Those corners don’t make a board shape. Drag them onto the board’s corners.'
    toast(msg)
    return msg
  }
  dispatch({ type: 'calibration', side: a.side, calibration: cal })
  tracker = null
  setT({ status: 'ok', note: null })
  setUi({ aligning: null })
  const msg = `Got it, the ${SIDE[a.side]} is lined up.`
  if (!quiet) speak(msg)
  if (a.then) import('./flow.js').then((f) => (a.then.type === 'check' ? f.checkPart(a.then.ref) : f.runReview()))
  return msg
}

// ---------------- following the board ----------------

let tracker = null // { key, t, side }
let fails = 0
let searching = false

const quadOf = (cal, w, h) => cal.corners.map((q) => ({ x: q.x * w, y: q.y * h }))

/**
 * One look at the board (the camera panel calls this about twice a second while building).
 * Moves the outline with the board, and searches for the board when it has gone.
 */
let pausedUntil = 0
/** Stop following for a moment (the camera picture is changing, e.g. a new crop). */
export function pauseFollow(ms = 2000) {
  pausedUntil = Date.now() + ms
  resetFollow()
}

export async function followBoard() {
  const p = project.get()
  const u = ui.get()
  if (!p?.render || u.aligning || u.cropping || u.check || u.review || searching || Date.now() < pausedUntil) return
  const side = currentSide(p)
  const cal = alignmentFor(p, side)
  if (!cal) {
    tracker = null
    return setT({ status: 'none', note: null })
  }
  const frame = grabFrame(getVideo())
  if (!frame) return
  const key = `${side}:${cal.at}`
  if (!tracker || tracker.key !== key) {
    tracker = { key, side, t: createTracker(frame.gray, frame.w, frame.h, quadOf(cal, frame.w, frame.h)) }
    fails = 0
    if (tracker.t.patches.length < 5) setT({ status: 'weak', note: 'Not much to follow on this board; line it up again if it moves.' })
    else if (tracking.get().status !== 'ok') setT({ status: 'ok', note: null })
    return
  }
  const r = trackStep(tracker.t, frame.gray)
  if (r.affine) {
    fails = 0
    if (r.shift > 1) {
      const A = r.affine
      const moved = cal.corners.map((q) => {
        const x = q.x * frame.w
        const y = q.y * frame.h
        return { x: (A[0] * x + A[1] * y + A[2]) / frame.w, y: (A[3] * x + A[4] * y + A[5]) / frame.h }
      })
      const next = calibrationFromCorners(boardOutline(p.render), side, moved)
      if (next) {
        dispatch({ type: 'calibration', side, calibration: next })
        tracker = null // start again from this frame
        setT({ status: 'followed', note: 'Followed the board.' })
      }
    } else if (tracking.get().status !== 'ok' && tracking.get().status !== 'followed') setT({ status: 'ok', note: null })
    return
  }
  // Not found where it was: hands over the board, or the board moved. Give it a moment.
  fails++
  if (fails < 4) return
  searching = true
  try {
    const found = await findBoard(p, side)
    const area = (c) => polyArea(c.map((q) => ({ x: q.x * frame.w, y: q.y * frame.h })))
    const plausible = found && found.fill > 0.85 && area(found.corners) > area(cal.corners) * 0.6 && area(found.corners) < area(cal.corners) * 1.6
    if (plausible && found.wrongSide) {
      setT({ status: 'wrong-side', note: `This looks like the ${SIDE[found.seen]} of the board. The next part goes on the ${SIDE[side]}: turn the board over.` })
    } else if (plausible && (found.score ?? 0) > 0.2) {
      const next = calibrationFromCorners(boardOutline(p.render), side, found.corners)
      if (next) {
        dispatch({ type: 'calibration', side, calibration: next })
        tracker = null
        fails = 0
        setT({ status: 'followed', note: 'Found the board again.' })
      }
    } else if (fails >= 8) {
      setT({ status: 'lost', note: 'The board moved. Line the outline up again.' })
    }
  } finally {
    searching = false
  }
}

/** Bring the alignment up to date right before a photo is checked. */
export async function syncAlign() {
  if (!tracker) return
  const before = tracker.key
  await followBoard()
  if (tracker === null && before) await followBoard() // re-anchor after a move
}

/** Forget the tracker (a new board, or the camera changed). */
export function resetFollow() {
  tracker = null
  fails = 0
  setT({ status: 'idle', note: null })
}
