import { createStore } from '../store.js'
import { project, dispatch, currentSide, calibrationFor } from '../../state/projects.js'
import { ui, setUi, toast } from '../../state/ui.js'
import { getVideo } from '../camera.js'
import { boardOutline, sideCorners, calibrationFromCorners, defaultCorners, boardToImage } from '../geometry/board.js'
import { detectBoard, matchView, refineQuad, createTracker, trackStep, polyArea } from '../vision/board.js'
import { findByColour, learnColour, blendColour, colourSeparates, matchOrder, GREEN } from '../vision/colour.js'
import { grabFrame, renderRefs } from '../vision/frames.js'
import { speak } from '../voice/speech.js'

// Lining the camera image up with the board, and keeping it lined up.
//  - The user drags the four corners of the board outline onto the board (the board's own
//    render is drawn inside the outline, every part as a dot), or lets the app find the board.
//  - While building, the board is followed by its colour (green soldermask; the exact shade is
//    learned from inside the lined-up outline): its four edges are found in each look, so a
//    moved board is followed however far it went, and hands over it don't pull the outline
//    away (src/lib/vision/colour.js). Where the bench is the board's colour too (a green mat),
//    or the board isn't one clear colour, small patches of the board are followed from frame
//    to frame instead. A board that can't be found is searched for again, and if it stays
//    lost the user is asked to line it up again.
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
    if (frame) det = byColour(frame.img) ?? detectBoard(frame.img)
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
  // Sharpen the corners against the render (to about a pixel of the small frame). Edges found by
  // colour are that sharp already, and a render that looks different from the board (parts on
  // it, or the other side up) would only pull them off.
  if (refs?.[side] && !det.byColour) {
    const fine = refineQuad(frame.gray, frame.w, frame.h, corners.map((q) => ({ x: q.x * frame.w, y: q.y * frame.h })), refs[side])
    if (fine.gain > 0) [corners, score] = [fine.quad.map((q) => ({ x: q.x / frame.w, y: q.y / frame.h })), fine.score]
  }
  return { corners, score, seen, wrongSide: seen !== side, fill: det.fill }
}

/** The board found by its colour (the learned shade, or soldermask green): { quad (0..1), fill } or null. */
function byColour(img) {
  const r = findByColour(img, lastColour ?? GREEN)
  return r.ok && r.seen === 4 ? { quad: r.quad.map((q) => ({ x: q.x / img.width, y: q.y / img.height })), fill: r.fill, byColour: true } : null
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
  // Found for the other side ("this looks like the front"): find it again for this one, so the
  // outline is the right way round.
  if (!existing && a.auto === 'found') autoAlign()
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

let tracker = null // { key, side, colour, locked, looks, otherSide } (by colour) or { key, side, t } (by patches)
let fails = 0
let searching = false
let lastColour = null // the board's shade, once learned (also used to find it again)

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
    // Lined up (again): learn the board's colour from inside the outline, if it has one the
    // bench doesn't.
    const quad = quadOf(cal, frame.w, frame.h)
    const learned = learnColour(frame.img, quad)
    const colour = learned && colourSeparates(frame.img, quad, learned) ? learned : colourSeparates(frame.img, quad, GREEN) ? GREEN : null
    fails = 0
    if (colour) {
      tracker = { key, side, colour, locked: false, looks: 0, otherSide: 0 }
      lastColour = colour
      if (!['ok', 'followed'].includes(tracking.get().status)) setT({ status: 'ok', note: null })
      return
    }
    tracker = { key, side, t: createTracker(frame.gray, frame.w, frame.h, quad) }
    if (tracker.t.patches.length < 5) setT({ status: 'weak', note: 'Not much to follow on this board; line it up again if it moves.' })
    else if (tracking.get().status !== 'ok') setT({ status: 'ok', note: null })
    return
  }
  if (tracker.colour) return followByColour(p, side, frame)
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

/** One look at the board by its colour: its edges found again, the outline moved onto them. */
async function followByColour(p, side, frame) {
  const cal = alignmentFor(p, side)
  const prev = quadOf(cal, frame.w, frame.h)
  const diag = Math.hypot(prev[2].x - prev[0].x, prev[2].y - prev[0].y)
  // Until the outline has sat on the board's own edges once, it is only roughly right (dragged
  // by hand): take all four edges as they are found, using the outline only to pick the board
  // and to say which corner is which. From then on the board keeps its shape, which tells a
  // hand or forearm laid along an edge from the edge itself.
  let r = findByColour(frame.img, tracker.colour, prev, { sameShape: tracker.locked })
  if (r.ok && !tracker.locked && !(r.seen === 4 && r.quad.every((q, i) => Math.hypot(q.x - prev[i].x, q.y - prev[i].y) < diag * 0.15))) r = { ok: false }
  let foundAgain = false
  if (!r.ok && fails >= 3) {
    // Not where it was for a while (moved while covered, or the outline was well off): look for
    // the whole board anywhere in the picture. Which way round it is then comes from its render.
    const any = findByColour(frame.img, tracker.colour)
    const ratio = any.ok ? polyArea(any.quad) / Math.max(1, polyArea(prev)) : 0
    if (any.ok && any.seen === 4 && any.fill > 0.85 && ratio > 0.5 && ratio < 2) [r, foundAgain] = [{ ...any, quad: matchOrder(any.quad, prev) }, true]
  }
  if (!r.ok) {
    // Hands over most of it, or out of view. It is found again as soon as it can be seen.
    fails++
    if (fails === 8) setT({ status: 'lost', note: 'I can’t see the board. Put it back under the camera, or line the outline up again.' })
    return
  }
  fails = 0
  tracker.looks++
  tracker.locked = true
  let quad = r.quad
  let moves = quad.map((q, i) => Math.hypot(q.x - prev[i].x, q.y - prev[i].y))
  // Turned a lot since the last look (or found again somewhere else): which way round it is
  // comes from the board's render, not from where the corners were.
  if (foundAgain || Math.max(...moves) > diag * 0.25) {
    quad = await settleTurn(p, side, frame, quad)
    moves = quad.map((q, i) => Math.hypot(q.x - prev[i].x, q.y - prev[i].y))
  }
  if (tracker.looks % 6 === 0) await checkSide(p, side, frame, quad)
  const status = tracking.get().status
  // Still (within a pixel of the small frame): leave the outline where it is.
  if (moves.reduce((a, b) => a + b, 0) / 4 < 0.7 && Math.max(...moves) < 1.2) {
    if (!['ok', 'followed', 'wrong-side'].includes(status)) setT({ status: 'ok', note: null })
    return
  }
  const next = calibrationFromCorners(boardOutline(p.render), side, quad.map((q) => ({ x: q.x / frame.w, y: q.y / frame.h })))
  if (!next) return
  dispatch({ type: 'calibration', side, calibration: next })
  tracker.key = `${side}:${next.at}`
  tracker.colour = blendColour(tracker.colour, learnColour(frame.img, quad))
  lastColour = tracker.colour
  if (status !== 'wrong-side') setT({ status: 'followed', note: status === 'lost' ? 'Found the board again.' : 'Followed the board.' })
}

/** The corners turned to match the board's render best, when that is clear. */
async function settleTurn(p, side, frame, quad) {
  const refs = await renderRefs(p.render)
  if (!refs?.[side]) return quad
  const m = matchView(frame.gray, frame.w, frame.h, quad, { [side]: refs[side] })
  if (!m || m.turn === 0 || m.score - (m.nextTurn ?? 0) < 0.05) return quad
  return [0, 1, 2, 3].map((i) => quad[(i + m.turn) % 4])
}

/** Every few seconds: is this still the side being built, or was the board turned over? */
async function checkSide(p, side, frame, quad) {
  const refs = await renderRefs(p.render)
  if (!refs?.top || !refs?.bottom || !tracker) return
  const m = matchView(frame.gray, frame.w, frame.h, quad, refs)
  const other = Boolean(m && m.side !== side && m.score > (m.otherSide ?? 0) + 0.1)
  tracker.otherSide = other ? tracker.otherSide + 1 : 0
  if (tracker.otherSide >= 2) setT({ status: 'wrong-side', note: `This looks like the ${SIDE[m.side]} of the board. The next part goes on the ${SIDE[side]}: turn the board over.` })
  else if (!other && tracking.get().status === 'wrong-side') setT({ status: 'ok', note: null })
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
