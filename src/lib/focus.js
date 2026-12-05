// Focusing the camera on the board.
//
// Browsers that can drive a camera's focus (Chrome on Android, some webcams in desktop Chrome)
// list it in the video track's capabilities: `focusMode` ('continuous', 'single-shot',
// 'manual'), `focusDistance` (manual focus) and, among the supported constraints,
// `pointsOfInterest` (where to focus). Others (Safari on iPhone) focus by themselves and take no
// orders; there the lens is what helps, as some lenses focus much closer than others.
//
// The focus as the app shows it:
//   { can: { auto, point, manual: { min, max, step } | null }, mode, distance }
// mode: 'auto' (keeps refocusing), 'point' (focused once on a spot, then held), 'manual' (a
// set distance) or 'own' (the browser can't be told: the camera focuses by itself).

const caps = (track) => {
  try {
    return track?.getCapabilities?.() ?? {}
  } catch {
    return {}
  }
}
const settings = (track) => {
  try {
    return track?.getSettings?.() ?? {}
  } catch {
    return {}
  }
}
const pointsSupported = () => {
  try {
    return Boolean(globalThis.navigator?.mediaDevices?.getSupportedConstraints?.().pointsOfInterest)
  } catch {
    return false
  }
}

/** What this camera lets the app do with its focus. */
export function focusAbilities(track) {
  const c = caps(track)
  const modes = Array.isArray(c.focusMode) ? c.focusMode : []
  const d = c.focusDistance
  const manual = d && Number.isFinite(d.min) && Number.isFinite(d.max) && d.max > d.min && (modes.includes('manual') || !modes.length) ? { min: d.min, max: d.max, step: d.step > 0 ? d.step : (d.max - d.min) / 100 } : null
  return {
    auto: modes.includes('continuous'),
    point: modes.includes('single-shot') || (modes.includes('continuous') && pointsSupported()),
    manual,
  }
}

/** The focus state to show for `track`; `mode` is what was last asked for. */
export function focusState(track, mode = null) {
  const can = focusAbilities(track)
  if (!can.auto && !can.point && !can.manual) return { can, mode: 'own', distance: null }
  const s = settings(track)
  const asked = mode === 'auto' && !can.auto ? null : mode
  const now = asked ?? (s.focusMode === 'manual' ? 'manual' : s.focusMode === 'single-shot' ? 'point' : can.auto ? 'auto' : 'own')
  return { can, mode: now, distance: typeof s.focusDistance === 'number' ? s.focusDistance : null }
}

async function apply(track, set) {
  if (!track || track.readyState === 'ended') return false
  try {
    await track.applyConstraints({ advanced: [set] })
    return true
  } catch {
    return false
  }
}

/** Keep refocusing by itself (the default wherever the camera allows it). */
export async function autoFocus(track) {
  if (!focusAbilities(track).auto) return false
  return apply(track, { focusMode: 'continuous' })
}

/**
 * Focus once on `at` ({ x, y } in fractions of the camera's whole picture), then hold it, so
 * hands and tweezers moving over the board don't pull the focus away.
 */
export async function focusAt(track, at) {
  const can = focusAbilities(track)
  if (!can.point && !can.auto) return false
  const mode = can.point && caps(track).focusMode.includes('single-shot') ? 'single-shot' : 'continuous'
  const spot = at && pointsSupported() ? { pointsOfInterest: [{ x: clamp01(at.x), y: clamp01(at.y) }] } : {}
  // Some cameras need to leave single-shot before they focus again.
  if (mode === 'single-shot' && settings(track).focusMode === 'single-shot' && can.auto) await apply(track, { focusMode: 'continuous' })
  if (await apply(track, { focusMode: mode, ...spot })) return true
  return apply(track, { focusMode: mode })
}

/** Manual focus at `distance` (in the camera's own units, within its min..max). */
export async function setFocusDistance(track, distance) {
  const m = focusAbilities(track).manual
  if (!m) return false
  const d = Math.min(m.max, Math.max(m.min, distance))
  return apply(track, caps(track).focusMode?.includes('manual') ? { focusMode: 'manual', focusDistance: d } : { focusDistance: d })
}

/** Carry out a focus request: { mode: 'auto' } | { mode: 'point', at } | { mode: 'manual', distance }. */
export async function applyFocus(track, req) {
  if (req?.mode === 'point') return focusAt(track, req.at)
  if (req?.mode === 'manual') return setFocusDistance(track, req.distance)
  return autoFocus(track)
}

const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.5))

// ---------- lenses ----------

/** The back cameras this device has, as { id, label }. Needs camera permission for the labels. */
export async function listLenses() {
  try {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.deviceId)
    const lenses = all.map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}`, front: /front|selfie|facing user/i.test(d.label) }))
    const back = lenses.filter((l) => !l.front)
    return (back.length ? back : lenses).map(({ id, label }, k) => ({ id, label: lensName(label, k) }))
  } catch {
    return []
  }
}

/** Android names its cameras "camera2 0, facing back": called "Back lens 1, 2…" in list order instead. */
export const lensName = (label = '', k = 0) => (/^camera2 \d+, facing back$/i.test(label) ? `Back lens ${k + 1}` : label)

/** iPhones with several back lenses: these switch to the close-up lens by themselves. */
export const closeUpLens = (lenses) => lenses.find((l) => /dual wide|triple/i.test(l.label)) ?? lenses.find((l) => /ultra ?wide/i.test(l.label)) ?? null

/** For a camera that can't be told how to focus: what to suggest instead. */
export function ownFocusTip(lenses = [], { phone = true, lens = null } = {}) {
  if (!phone) return 'This camera focuses by itself (or not at all). If the board is blurry, move the camera a little further from it, then crop the picture to the board.'
  const close = closeUpLens(lenses)
  return close && close.id !== lens
    ? `This phone focuses by itself. If the board stays blurry, the phone is closer than it can focus: try the “${close.label}” lens, or raise the phone a little and crop to the board.`
    : 'This phone focuses by itself. If the board stays blurry, the phone is closer than it can focus: raise it a little (about 25–30 cm), then crop the picture to the board.'
}
