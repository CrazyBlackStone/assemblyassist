import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { handleUtterance, voice } from '../src/lib/voice/controller.js'
import { project, projectReducer, newProject } from '../src/state/projects.js'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'
import { cleanTranscript } from '../src/lib/voice/stt.js'
import { speechLike } from '../src/lib/voice/recorder.js'
import { parseCommand } from '../src/lib/voice/grammar.js'

// The clock moves on between commands, as when someone is actually placing parts.
let now = Date.parse('2026-12-06T10:00:00Z')
const wait = (ms) => {
  now += ms
  vi.setSystemTime(now)
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  wait(60000)
})
afterEach(() => vi.useRealTimers())
const fresh = () => {
  const board = loadBoardFromText({ ...demoBoardText })
  project.set(projectReducer(newProject('t'), { type: 'load-board', board }))
  return project.get().current
}

describe('spoken commands need the wake word', () => {
  it('ignores talk without "Parvis", acts on talk with it, and keeps the window for one command', async () => {
    const first = fresh()
    await handleUtterance('next', null, { handsFree: true })
    expect(project.get().current).toBe(first)
    expect(voice.get().ignored).toBe(1)
    expect(voice.get().heard).toBe('') // someone else's words are not shown

    await handleUtterance('Parvis, next', null, { handsFree: true })
    const second = project.get().current
    expect(second).not.toBe(first)

    wait(6000)
    await handleUtterance('Parvis', null, { handsFree: true })
    expect(voice.get().awakeUntil).toBeGreaterThan(Date.now())
    wait(1000)
    await handleUtterance('next', null, { handsFree: true })
    expect(project.get().current).not.toBe(second)
    expect(voice.get().awakeUntil).toBe(0) // one command per wake
    const third = project.get().current
    wait(6000)
    await handleUtterance('next', null, { handsFree: true })
    expect(project.get().current).toBe(third)

    // Tapped suggestions need no name.
    await handleUtterance('next')
    const fourth = project.get().current
    expect(fourth).not.toBe(third)

    // Nor does "next" said at the end, or someone saying "Paris" in passing.
    wait(6000)
    await handleUtterance('ok next, Parvis', null, { handsFree: true })
    await handleUtterance('Paris is lovely', null, { handsFree: true })
    expect(project.get().current).toBe(fourth)
    // "Paris" before one of its own commands is the name misheard.
    await handleUtterance('Paris, next', null, { handsFree: true })
    expect(project.get().current).not.toBe(fourth)
  })

  it('holding the mic needs the name too, and says so', async () => {
    const first = fresh()
    await handleUtterance('next', null, { spoken: true })
    expect(project.get().current).toBe(first)
    expect(voice.get().say).toMatch(/Start with my name/)
    await handleUtterance('Parvis, next', null, { spoken: true })
    expect(project.get().current).not.toBe(first)
  })
})

describe('accidental nexts', () => {
  it('takes "next" said twice within a few seconds once', async () => {
    const first = fresh()
    await handleUtterance('Parvis, next', null, { handsFree: true })
    const second = project.get().current
    expect(second).not.toBe(first)
    wait(1500)
    await handleUtterance('Parvis, next', null, { handsFree: true, from: 'phone' }) // the other mic, or an echo
    expect(project.get().current).toBe(second)
    expect(voice.get().say).toMatch(/took it once/)
    wait(5000)
    await handleUtterance('Parvis, next', null, { handsFree: true })
    expect(project.get().current).not.toBe(second)
    // A different step straight after is fine ("next", then "back" to undo it).
    const third = project.get().current
    wait(500)
    await handleUtterance('Parvis, back', null, { handsFree: true })
    expect(project.get().current).toBe(second)
    expect(third).not.toBe(second)
  })

  it('"okay" on its own is not "next"', () => {
    const board = loadBoardFromText({ ...demoBoardText })
    expect(parseCommand('okay', board).type).not.toBe('placed')
    expect(parseCommand('ok', board).type).not.toBe('placed')
    expect(parseCommand('okay next', board).type).toBe('placed')
    expect(parseCommand('done', board).type).toBe('placed')
  })

  it('drops what the transcription model says for noise, or when it repeats its instructions', () => {
    for (const t of ['', '[none]', '[None].', '(no speech)', 'Silence', 'inaudible', 'Context: hand-soldering a circuit board; the assistant’s name is spelled Parvis.', 'Part names you may hear: C8, R5']) expect(cleanTranscript(t)).toBe('')
    expect(cleanTranscript('"Parvis, next."')).toBe('Parvis, next.')
  })

  it('sends a hands-free clip on only when there is half a second of sound in it', () => {
    expect(speechLike(0.6, 0.2)).toBe(false) // a clink and the room
    expect(speechLike(0.3, 0.3)).toBe(false)
    expect(speechLike(1.2, 0.7)).toBe(true) // "Parvis, next"
  })
})

describe('the browser recognizer', () => {
  it('passes each final result on once, even when Chrome reports it again', async () => {
    let rec = null
    class FakeRecognition {
      constructor() {
        rec = this
      }
      start() {}
      stop() {}
    }
    vi.stubGlobal('window', { SpeechRecognition: FakeRecognition })
    vi.resetModules()
    const { listen } = await import('../src/lib/voice/speech.js')
    const heard = []
    listen({ continuous: true, onResult: (r) => r.isFinal && heard.push(r.transcript) })
    const result = (text, isFinal) => Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal })
    const fire = (resultIndex, results) => rec.onresult({ resultIndex, results })
    fire(0, [result('Parvis', false)])
    fire(0, [result('Parvis next', true)])
    fire(0, [result('Parvis next', true)]) // the same result again (Chrome on Android)
    fire(0, [result('Parvis next', true), result('and', false)])
    expect(heard).toEqual(['Parvis next'])
    // After a restart, the same words straight away are a repeat too.
    rec.onend()
    await new Promise((r) => setTimeout(r, 300))
    fire(0, [result('Parvis next', true)])
    expect(heard).toEqual(['Parvis next'])
    // Later, the same words again are a new command.
    wait(4000)
    rec.onend()
    await new Promise((r) => setTimeout(r, 300))
    fire(0, [result('Parvis next', true)])
    expect(heard).toEqual(['Parvis next', 'Parvis next'])
    vi.unstubAllGlobals()
  })
})
