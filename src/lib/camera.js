import { createStore } from './store.js'
import { pairing, requestStill, sendToPhone } from './pairing/pairing.js'
import { torchSupported, setTorch } from './torch.js'
import { frameToCanvas } from './imaging/image.js'
import { createCropper, cleanCrop, toWhole } from './crop.js'
import { focusState as readFocus, autoFocus, applyFocus } from './focus.js'

// Which camera feeds the live view. In memory only: no frames are kept.
// Stills are frames of the same video track (not ImageCapture photos), so their field
// of view and aspect ratio match the live view the calibration taps were made on.

export const camera = createStore({ key: null, storage: null, initial: { localStream: null, error: null, localTorch: null, localFocus: null } })
const setC = (patch) => camera.set((s) => ({ ...s, ...patch }))

let videoEl = null
export const registerVideo = (el) => {
  videoEl = el
}
/** The live video element (for small frames to find and follow the board). */
export const getVideo = () => videoEl

// This device's camera: the camera's own stream (for the flashlight and the crop editor) and,
// when the picture is cropped, the cropped stream the live view shows (src/lib/crop.js).
let localRaw = null
let localCropper = null
let localCrop = null

export async function openLocalCamera() {
  if (camera.get().localStream) return camera.get().localStream
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
      audio: false,
    })
    localRaw = stream
    localCropper = createCropper(stream, { onStream: (s) => setC({ localStream: s }) })
    localCropper.setCrop(localCrop)
    const track = stream.getVideoTracks()[0]
    setC({ localStream: localCropper.stream, error: null, localTorch: { supported: torchSupported(track), on: false } })
    // Keep refocusing by itself where the camera allows it (some start with a fixed focus).
    const auto = await autoFocus(track)
    setC({ localFocus: readFocus(track, auto ? 'auto' : null) })
    return localCropper.stream
  } catch (e) {
    const msg = e.name === 'NotAllowedError' ? 'Camera permission was denied.' : `Camera: ${e.message}`
    setC({ error: msg })
    throw new Error(msg)
  }
}

export function closeLocalCamera() {
  localCropper?.stop()
  localCropper = null
  localRaw?.getTracks().forEach((t) => t.stop())
  localRaw = null
  setC({ localStream: null, localTorch: null, localFocus: null })
}

/**
 * Crop the camera picture at its source: the phone (it answers with what it applied) or this
 * device's camera. null = the whole picture (also while the crop is being chosen).
 */
export function setSourceCrop(source, crop) {
  const c = cleanCrop(crop)
  if (source === 'phone') return sendToPhone({ type: 'crop', crop: c })
  localCrop = c
  localCropper?.setCrop(c)
}

/** The whole camera picture, for the crop editor (the phone sends it whole while editing). */
export const wholeStream = (source) => (source === 'phone' ? pairing.get().stream : (localRaw ?? camera.get().localStream))

/** The flashlight of the camera feeding the live view: { supported, on } or null. */
export const torchState = (source) => (source === 'phone' ? pairing.get().phoneTorch : camera.get().localTorch)

/** Switch the flashlight: the phone's (it answers with its new state) or this device's camera. */
export async function switchTorch(source, on) {
  if (source === 'phone') {
    sendToPhone({ type: 'torch', on: Boolean(on) })
    return Boolean(pairing.get().phoneTorch?.supported)
  }
  const track = (localRaw ?? camera.get().localStream)?.getVideoTracks()[0]
  const ok = await setTorch(track, on)
  setC({ localTorch: { supported: torchSupported(track) || ok, on: ok && Boolean(on) } })
  return ok
}

/** The focus of the camera feeding the live view (src/lib/focus.js), or null while unknown. */
export const focusState = (source) => (source === 'phone' ? pairing.get().phoneFocus : camera.get().localFocus)

/**
 * Focus the camera feeding the live view: { mode: 'auto' } | { mode: 'point', at } (at in the
 * picture as shown, i.e. cropped) | { mode: 'manual', distance }. The phone answers with its
 * new state. True when this device's camera did it (or the phone was asked).
 */
export async function focusCamera(source, req) {
  if (source === 'phone') {
    sendToPhone({ type: 'focus', ...req })
    return Boolean(pairing.get().stream)
  }
  const track = localRaw?.getVideoTracks()[0]
  // The camera knows its whole picture; the point was picked in the cropped one.
  const r = req.mode === 'point' && req.at ? { ...req, at: toWhole(localCrop, req.at) } : req
  const ok = await applyFocus(track, r)
  setC({ localFocus: readFocus(track, ok ? req.mode : null) })
  return ok
}

/** Use another of the phone's lenses (the phone answers with lens-changed). */
export const chooseLens = (id) => sendToPhone({ type: 'lens', id })

export const streamFor = (source) => (source === 'phone' ? pairing.get().stream : camera.get().localStream)

/** Full-resolution frame. Returns { canvas, source } so the UI can say when it fell back. */
export async function captureStill(source) {
  if (source === 'phone') {
    try {
      const blob = await requestStill()
      return { canvas: frameToCanvas(await createImageBitmap(blob)), source: 'phone' }
    } catch (e) {
      if (!videoEl?.videoWidth) throw e
      return { canvas: frameToCanvas(videoEl), source: 'stream' }
    }
  }
  if (localCropper?.crop()) return { canvas: localCropper.still(), source: 'local' }
  if (!videoEl?.videoWidth) throw new Error('No camera frame yet.')
  return { canvas: frameToCanvas(videoEl), source: 'local' }
}
