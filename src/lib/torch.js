// The camera's flashlight (torch). Browsers that can drive it (Chrome on Android) list `torch`
// in the video track's capabilities; where it isn't listed the switch is hidden.

/** Can this video track switch its flashlight? */
export function torchSupported(track) {
  try {
    return Boolean(track?.getCapabilities?.().torch)
  } catch {
    return false
  }
}

/** Switch the flashlight; true when the camera did what was asked. */
export async function setTorch(track, on) {
  if (!track || track.readyState === 'ended') return false
  try {
    await track.applyConstraints({ advanced: [{ torch: Boolean(on) }] })
    const s = track.getSettings?.()
    return s && 'torch' in s ? s.torch === Boolean(on) : true
  } catch {
    return false
  }
}
