import { describe, it, expect } from 'vitest'
import { addressed, gate, pickHeard } from '../src/lib/voice/wake.js'
import { nearEnough, normalise } from '../src/lib/voice/recorder.js'

describe('wake word', () => {
  it('hears its name at the start or the end, however it is spelled', () => {
    for (const t of ['Parvis, next', 'Hey Parvis next', 'Parvez next', 'Purvis next', 'Par vis, next', 'Jarvis next', 'Paris, next', 'OK Parvis, next', 'next, Parvis', 'Next Parvis.'])
      expect(addressed(t)).toEqual({ addressed: true, rest: 'Next' })
    expect(addressed('Hey Parvis, where is C8?').rest).toBe('Where is C8?')
    expect(addressed('Parvis.')).toEqual({ addressed: true, rest: '' })
  })
  it('ignores talk that is not for it', () => {
    for (const t of ['next', 'I said next week', 'Travis, pass the solder', 'parse this file', 'the parvises are here']) expect(addressed(t).addressed).toBe(false)
  })
  it('a bare name opens a window for one command', () => {
    expect(gate('Parvis')).toEqual({ act: 'wake' })
    expect(gate('next')).toEqual({ act: 'ignore' })
    expect(gate('next', { now: 1000, awakeUntil: 5000 })).toEqual({ act: 'command', text: 'next' })
    expect(gate('next', { now: 6000, awakeUntil: 5000 })).toEqual({ act: 'ignore' })
    expect(gate('Parvis, skip')).toEqual({ act: 'command', text: 'Skip' })
  })
  it('picks the alternative that names Parvis, and drops distant (low-confidence) voices', () => {
    expect(pickHeard({ transcript: 'Paris next', alternatives: ['Paris next', 'Parvis next'], confidence: 0.8 })).toBe('Paris next')
    expect(pickHeard({ transcript: 'carvers next', alternatives: ['carvers next', 'Parvis next'], confidence: 0.8 })).toBe('Parvis next')
    expect(pickHeard({ transcript: 'Parvis next', confidence: 0.2 })).toBe(null)
    expect(pickHeard({ transcript: 'Parvis next', confidence: 0 })).toBe('Parvis next')
  })
})

describe('background voices', () => {
  it('drops hands-free clips much quieter than the user, once it knows the user', () => {
    expect(nearEnough(-40, [])).toBe(true) // not learned yet
    expect(nearEnough(-40, [-20])).toBe(true)
    expect(nearEnough(-25, [-20, -22, -21])).toBe(true)
    expect(nearEnough(-35, [-20, -22, -21], 0)).toBe(false)
    expect(nearEnough(-35, [-20, -22, -21], 1)).toBe(false)
    // every third one in a row goes through, in case the user moved away
    expect(nearEnough(-35, [-20, -22, -21], 2)).toBe(true)
  })
  it('raises quiet clips, at most 8 times', () => {
    expect(Math.max(...normalise(new Float32Array([0.1, -0.3])))).toBeCloseTo(0.3)
    expect(Math.min(...normalise(new Float32Array([0.1, -0.3])))).toBeCloseTo(-0.9)
    expect(normalise(new Float32Array([0.01]))[0]).toBeCloseTo(0.08)
    const loud = new Float32Array([0.95])
    expect(normalise(loud)).toBe(loud)
  })
})
