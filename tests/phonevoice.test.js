import { describe, it, expect, afterEach } from 'vitest'
import { speak, setRemoteVoice, isSpeaking, getLastSpoken } from '../src/lib/voice/speech.js'
import { pairing, phoneIsSpeaking, sayOnPhone } from '../src/lib/pairing/pairing.js'

describe('voice from the phone', () => {
  afterEach(() => setRemoteVoice(null))
  it('replies go to the phone when it takes them, and count as the app talking', () => {
    const said = []
    let talking = false
    setRemoteVoice({ say: (text, rate) => (said.push([text, rate]), (talking = true)), speaking: () => talking })
    speak('Next up: C 8.')
    expect(said).toEqual([['Next up: C 8.', 1]])
    expect(getLastSpoken()).toBe('Next up: C 8.')
    expect(isSpeaking()).toBe(true) // hands-free listening on the laptop ignores the phone's voice
    talking = false
    expect(isSpeaking()).toBe(false)
  })
  it('with no phone connected, it is said here instead', () => {
    expect(sayOnPhone('Hello')).toBe(false)
  })
  it('the phone counts as talking while it says so, for at most 10 s without word', () => {
    pairing.set((s) => ({ ...s, phoneSpeaking: 1000 }))
    expect(phoneIsSpeaking(5000)).toBe(true)
    expect(phoneIsSpeaking(12000)).toBe(false)
    pairing.set((s) => ({ ...s, phoneSpeaking: 0 }))
    expect(phoneIsSpeaking(1500)).toBe(false)
  })
})
