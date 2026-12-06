import { describe, it, expect } from 'vitest'
import { handleUtterance, voice } from '../src/lib/voice/controller.js'
import { project, projectReducer, newProject } from '../src/state/projects.js'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'

describe('spoken commands need the wake word', () => {
  it('ignores talk without "Parvis", acts on talk with it, and keeps the window for one command', async () => {
    const board = loadBoardFromText({ ...demoBoardText })
    project.set(projectReducer(newProject('t'), { type: 'load-board', board }))
    const first = project.get().current
    await handleUtterance('next', null, { handsFree: true })
    expect(project.get().current).toBe(first)
    expect(voice.get().ignored).toBe(1)
    expect(voice.get().heard).toBe('') // someone else's words are not shown

    await handleUtterance('Parvis, next', null, { handsFree: true })
    const second = project.get().current
    expect(second).not.toBe(first)

    await handleUtterance('Parvis', null, { handsFree: true })
    expect(voice.get().awakeUntil).toBeGreaterThan(Date.now())
    await handleUtterance('next', null, { handsFree: true })
    expect(project.get().current).not.toBe(second)
    expect(voice.get().awakeUntil).toBe(0) // one command per wake
    const third = project.get().current
    await handleUtterance('next', null, { handsFree: true })
    expect(project.get().current).toBe(third)

    // Tapped suggestions need no name.
    await handleUtterance('next')
    const fourth = project.get().current
    expect(fourth).not.toBe(third)

    // Nor does "next" said at the end, or someone saying "Paris" in passing.
    await handleUtterance('ok next, Parvis', null, { handsFree: true })
    await handleUtterance('Paris is lovely', null, { handsFree: true })
    expect(project.get().current).toBe(fourth)
    // "Paris" before one of its own commands is the name misheard.
    await handleUtterance('Paris, next', null, { handsFree: true })
    expect(project.get().current).not.toBe(fourth)
  })

  it('holding the mic needs the name too, and says so', async () => {
    const board = loadBoardFromText({ ...demoBoardText })
    project.set(projectReducer(newProject('t'), { type: 'load-board', board }))
    const first = project.get().current
    await handleUtterance('next', null, { spoken: true })
    expect(project.get().current).toBe(first)
    expect(voice.get().say).toMatch(/Start with my name/)
    await handleUtterance('Parvis, next', null, { spoken: true })
    expect(project.get().current).not.toBe(first)
  })
})
