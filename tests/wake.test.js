import { describe, it, expect } from 'vitest'
import { addressed, gate, pickHeard } from '../src/lib/voice/wake.js'
import { nearEnough, normalise } from '../src/lib/voice/recorder.js'

describe('wake word', () => {
  const known = (t) => /^(next|skip|where is c8)[.?!]*$/i.test(t)
  it('hears its name at the start, however speech-to-text spells it', () => {
    for (const t of ['Parvis, next', 'Hey Parvis next', 'Parvez next', 'Purvis next', 'Par vis, next', 'OK Parvis, next', 'parvis. next'])
      expect(addressed(t)).toEqual({ addressed: true, rest: 'Next', sure: true })
    expect(addressed('Hey Parvis, where is C8?').rest).toBe('Where is C8?')
    expect(addressed('Parvis.')).toEqual({ addressed: true, rest: '', sure: true })
  })
  it('only takes commands that start with the name', () => {
    for (const t of ['next', 'I said next week', 'next, Parvis', 'Next Parvis.', 'can you ask Parvis to skip', 'Travis, pass the solder', 'parse this file', 'the parvises are here']) expect(gate(t, { known }).act).toBe('ignore')
    expect(gate('Parvis, skip', { known })).toEqual({ act: 'command', text: 'Skip' })
    // Anything after the real name goes on (to the assistant if it isn't a command).
    expect(gate('Parvis, how do I solder this?', { known })).toEqual({ act: 'command', text: 'How do I solder this?' })
  })
  it('takes look-alike words ("Paris", "Jarvis") as the name only before one of its commands', () => {
    expect(addressed('Paris, next')).toEqual({ addressed: true, rest: 'Next', sure: false })
    expect(gate('Paris, next', { known })).toEqual({ act: 'command', text: 'Next' })
    expect(gate('Jarvis next', { known })).toEqual({ act: 'command', text: 'Next' })
    expect(gate('Paris is lovely in spring', { known }).act).toBe('ignore')
    expect(gate('Jarvis, can you pass the flux', { known }).act).toBe('ignore')
    expect(gate('Jarvis', { known }).act).toBe('ignore')
    expect(gate('we flew to Paris', { known }).act).toBe('ignore')
  })
  it('hears the name at the start of a later sentence, after someone else’s chatter', () => {
    // Speech-to-text writes the neighbour's words down too.
    expect(gate('I think we should order lunch soon. Parvis, next. What do you want?', { known })).toEqual({ act: 'command', text: 'Next.' })
    expect(gate('Can you pass me the flask? Parvis next', { known })).toEqual({ act: 'command', text: 'Next' })
    expect(gate('What do you want? Parvis, skip', { known })).toEqual({ act: 'command', text: 'Skip' })
    // Not in the middle of someone's sentence.
    expect(gate('I think we should order more Parvis, where is R5? What do you want?', { known }).act).toBe('ignore')
    expect(gate('My sister just got back from Paris, next week she goes to Rome.', { known }).act).toBe('ignore')
    // A command followed by chatter keeps just the command; a question keeps everything.
    expect(gate('Parvis, next. What do you want?', { known })).toEqual({ act: 'command', text: 'Next.' })
    expect(gate('Parvis, I can’t find it. Where is it?', { known })).toEqual({ act: 'command', text: 'I can’t find it. Where is it?' })
  })
  it('takes “Harvest” (a common mishearing) as the name before a command only', () => {
    expect(gate('Harvest next.', { known })).toEqual({ act: 'command', text: 'Next.' })
    expect(gate('Harvest, where is C8?', { known })).toEqual({ act: 'command', text: 'Where is C8?' })
    expect(gate('Harvest season is early this year', { known }).act).toBe('ignore')
    expect(gate('The harvest is in. Next we need rain.', { known }).act).toBe('ignore')
  })
  it('a bare name opens a short window for the next thing said', () => {
    expect(gate('Parvis')).toEqual({ act: 'wake' })
    expect(gate('next')).toEqual({ act: 'ignore' })
    expect(gate('next', { now: 1000, awakeUntil: 5000 })).toEqual({ act: 'command', text: 'next' })
    expect(gate('next', { now: 6000, awakeUntil: 5000 })).toEqual({ act: 'ignore' })
  })
  it('picks the alternative that names Parvis, and drops distant (low-confidence) voices', () => {
    expect(pickHeard({ transcript: 'Paris next', alternatives: ['Paris next', 'Parvis next'], confidence: 0.8 })).toBe('Parvis next')
    expect(pickHeard({ transcript: 'Paris next', alternatives: ['Paris next'], confidence: 0.8 })).toBe('Paris next')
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
