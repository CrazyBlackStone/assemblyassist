import { describe, it, expect } from 'vitest'
import { torchSupported, setTorch } from '../src/lib/torch.js'
import { camera, switchTorch, torchState } from '../src/lib/camera.js'
import { pairing } from '../src/lib/pairing/pairing.js'

// A video track as a phone browser presents it: `torch` in its capabilities when it can light up.
function fakeTrack({ torch = true, fails = false } = {}) {
  const settings = {}
  return {
    readyState: 'live',
    getCapabilities: () => (torch ? { torch: true } : {}),
    getSettings: () => settings,
    applyConstraints: async (c) => {
      if (fails || !torch) throw new Error('OverconstrainedError')
      settings.torch = c.advanced[0].torch
    },
  }
}

describe('flashlight', () => {
  it('knows which cameras have one, and switches it', async () => {
    expect(torchSupported(fakeTrack())).toBe(true)
    expect(torchSupported(fakeTrack({ torch: false }))).toBe(false)
    expect(torchSupported({})).toBe(false)
    expect(torchSupported(null)).toBe(false)
    const t = fakeTrack()
    expect(await setTorch(t, true)).toBe(true)
    expect(t.getSettings().torch).toBe(true)
    expect(await setTorch(fakeTrack({ fails: true }), true)).toBe(false)
    expect(await setTorch({ ...fakeTrack(), readyState: 'ended' }, true)).toBe(false)
  })
  it('this device\'s camera: switched here, state kept for the camera panel', async () => {
    const track = fakeTrack()
    camera.set((s) => ({ ...s, localStream: { getVideoTracks: () => [track] }, localTorch: { supported: true, on: false } }))
    expect(await switchTorch('local', true)).toBe(true)
    expect(torchState('local')).toEqual({ supported: true, on: true })
    await switchTorch('local', false)
    expect(torchState('local')).toEqual({ supported: true, on: false })
  })
  it('the phone\'s camera: its last reported state', () => {
    pairing.set((s) => ({ ...s, phoneTorch: { supported: true, on: true } }))
    expect(torchState('phone')).toEqual({ supported: true, on: true })
  })
})
