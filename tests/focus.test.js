import { describe, it, expect, vi, afterEach } from 'vitest'
import { focusAbilities, focusState, focusAt, autoFocus, setFocusDistance, applyFocus, lensName, closeUpLens, ownFocusTip } from '../src/lib/focus.js'
import { phoneFocusOf } from '../src/lib/pairing/pairing.js'
import { parseCommand } from '../src/lib/voice/grammar.js'
import { focusTarget } from '../src/lib/verify/focusing.js'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'
import { boardOutline, calibrationFromCorners, boardToImage } from '../src/lib/geometry/board.js'
import { packageGeometry, packageExtent, toBoard } from '../src/lib/bom/packages.js'

// A camera track as browsers present it. Chrome on Android lists what it can do with the focus;
// Safari on iPhone lists nothing and focuses by itself.
function fakeTrack({ modes = ['manual', 'single-shot', 'continuous'], distance = { min: 0.1, max: 2.5, step: 0.01 }, rejectPoints = false } = {}) {
  const settings = { focusMode: 'continuous', focusDistance: 0.3 }
  const applied = []
  return {
    applied,
    readyState: 'live',
    getCapabilities: () => ({ ...(modes.length ? { focusMode: modes } : {}), ...(distance ? { focusDistance: distance } : {}) }),
    getSettings: () => settings,
    applyConstraints: async (c) => {
      const set = c.advanced[0]
      if (set.focusMode && !modes.includes(set.focusMode)) throw new Error('OverconstrainedError')
      if (rejectPoints && set.pointsOfInterest) throw new Error('OverconstrainedError')
      applied.push(set)
      Object.assign(settings, set)
    },
  }
}
const iphone = () => fakeTrack({ modes: [], distance: null })

afterEach(() => vi.unstubAllGlobals())
const withPoints = (on = true) => vi.stubGlobal('navigator', { mediaDevices: { getSupportedConstraints: () => ({ pointsOfInterest: on }) } })

describe('camera focus', () => {
  it('knows what each camera lets the app do', () => {
    withPoints()
    expect(focusAbilities(fakeTrack())).toEqual({ auto: true, point: true, manual: { min: 0.1, max: 2.5, step: 0.01 } })
    expect(focusAbilities(fakeTrack({ modes: ['continuous'], distance: null }))).toEqual({ auto: true, point: true, manual: null })
    expect(focusState(iphone())).toEqual({ can: { auto: false, point: false, manual: null }, mode: 'own', distance: null })
    expect(focusState(fakeTrack()).mode).toBe('auto')
    expect(focusState(null).mode).toBe('own')
    withPoints(false)
    expect(focusAbilities(fakeTrack({ modes: ['continuous'], distance: null })).point).toBe(false)
  })

  it('focuses once on a spot and holds it there', async () => {
    withPoints()
    const t = fakeTrack()
    expect(await focusAt(t, { x: 0.25, y: 0.8 })).toBe(true)
    expect(t.applied.at(-1)).toEqual({ focusMode: 'single-shot', pointsOfInterest: [{ x: 0.25, y: 0.8 }] })
    expect(focusState(t).mode).toBe('point')
    // Focusing again leaves single-shot first, so the camera really refocuses.
    await focusAt(t, { x: 2, y: -1 })
    expect(t.applied.slice(-2)).toEqual([{ focusMode: 'continuous' }, { focusMode: 'single-shot', pointsOfInterest: [{ x: 1, y: 0 }] }])
    // A camera that refuses the spot still refocuses.
    const r = fakeTrack({ rejectPoints: true })
    expect(await focusAt(r, { x: 0.5, y: 0.5 })).toBe(true)
    expect(r.applied.at(-1)).toEqual({ focusMode: 'single-shot' })
    // An iPhone can't be told.
    expect(await focusAt(iphone(), { x: 0.5, y: 0.5 })).toBe(false)
  })

  it('switches auto focus on, and sets a manual distance within range', async () => {
    withPoints()
    const t = fakeTrack()
    expect(await autoFocus(t)).toBe(true)
    expect(t.applied.at(-1)).toEqual({ focusMode: 'continuous' })
    expect(await autoFocus(iphone())).toBe(false)
    expect(await setFocusDistance(t, 9)).toBe(true)
    expect(t.applied.at(-1)).toEqual({ focusMode: 'manual', focusDistance: 2.5 })
    expect(focusState(t)).toMatchObject({ mode: 'manual', distance: 2.5 })
    expect(await applyFocus(t, { mode: 'auto' })).toBe(true)
    expect(await setFocusDistance(iphone(), 0.2)).toBe(false)
    expect(await applyFocus({ ...t, readyState: 'ended' }, { mode: 'auto' })).toBe(false)
  })

  it('takes the phone’s report only in the expected shape', () => {
    const f = phoneFocusOf({ type: 'focus-state', can: { auto: 1, point: true, manual: { min: 0.1, max: 2, step: 'x' } }, mode: 'point', distance: 0.4, lenses: [{ id: 'a', label: 'Back Camera' }, { id: 'b', label: 'Back Ultra Wide Camera' }, { id: 3 }], lens: 'b' })
    expect(f).toEqual({ can: { auto: true, point: true, manual: { min: 0.1, max: 2, step: 0.019 } }, mode: 'point', distance: 0.4, tapped: false, lenses: [{ id: 'a', label: 'Back Camera' }, { id: 'b', label: 'Back Ultra Wide Camera' }], lens: 'b' })
    expect(phoneFocusOf({ mode: 'hack', lens: 'zz', can: { manual: { min: 2, max: 1 } } })).toEqual({ can: { auto: false, point: false, manual: null }, mode: 'own', distance: null, tapped: false, lenses: [], lens: null })
  })

  it('names lenses and suggests the close-up one when focus can’t be set', () => {
    expect(lensName('camera2 2, facing back', 1)).toBe('Back lens 2')
    expect(lensName('Back Camera')).toBe('Back Camera')
    const iphoneLenses = [{ id: '1', label: 'Back Camera' }, { id: '2', label: 'Back Ultra Wide Camera' }, { id: '3', label: 'Back Dual Wide Camera' }]
    expect(closeUpLens(iphoneLenses).label).toBe('Back Dual Wide Camera')
    expect(closeUpLens(iphoneLenses.slice(0, 2)).label).toBe('Back Ultra Wide Camera')
    expect(closeUpLens([{ id: '1', label: 'Back Camera' }])).toBe(null)
    expect(ownFocusTip(iphoneLenses)).toContain('“Back Dual Wide Camera”')
    expect(ownFocusTip(iphoneLenses, { lens: '3' })).not.toContain('lens')
    expect(ownFocusTip([])).toContain('25–30 cm')
    expect(ownFocusTip([], { phone: false })).toContain('camera')
  })

  it('understands “focus”, “it’s blurry” and “auto focus”, but leaves “zoom in on C8” to the 3D view', () => {
    const board = loadBoardFromText({ ...demoBoardText })
    expect(parseCommand('focus', board)).toEqual({ type: 'focus' })
    expect(parseCommand('refocus please', board)).toEqual({ type: 'focus' })
    expect(parseCommand('Focus the camera.', board)).toEqual({ type: 'focus' })
    expect(parseCommand("it's blurry", board)).toEqual({ type: 'focus' })
    expect(parseCommand('the picture is out of focus', board)).toEqual({ type: 'focus' })
    expect(parseCommand('auto focus', board)).toEqual({ type: 'focus', auto: true })
    expect(parseCommand('zoom in on C8', board)).toMatchObject({ type: 'view', view: 'focus', ref: 'C8' })
  })

  it('focuses on the part being placed once the board is lined up', () => {
    const board = loadBoardFromText({ ...demoBoardText })
    const ref = Object.keys(board.parts).find((r) => board.parts[r].loc && board.parts[r].loc.side !== 'bottom')
    const xs = Object.values(board.parts).filter((p) => p.loc).map((p) => p.loc.x)
    const ys = Object.values(board.parts).filter((p) => p.loc).map((p) => p.loc.y)
    const [x0, y0] = [Math.min(...xs) - 5, Math.min(...ys) - 5]
    const render = { viewBox: [x0, -(Math.max(...ys) + 5), Math.max(...xs) + 5 - x0, Math.max(...ys) + 5 - y0] }
    const cal = calibrationFromCorners(boardOutline(render), 'top', [
      { x: 0.2, y: 0.2 },
      { x: 0.8, y: 0.22 },
      { x: 0.78, y: 0.8 },
      { x: 0.22, y: 0.78 },
    ])
    const p = { board, render, current: ref, status: {}, plan: null, calibration: { top: cal } }
    const t = focusTarget(p)
    const part = board.parts[ref]
    const e = packageExtent(packageGeometry(part))
    const want = boardToImage(cal, toBoard({ x: e.cx, y: e.cy }, part.loc))
    expect(t.what).toBe(ref)
    expect(t.at.x).toBeCloseTo(want.x, 6)
    expect(t.at.y).toBeCloseTo(want.y, 6)
    // Not lined up yet: the middle of the picture.
    expect(focusTarget({ ...p, calibration: null })).toEqual({ at: { x: 0.5, y: 0.5 }, what: null })
  })
})
