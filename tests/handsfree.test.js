import { describe, it, expect } from 'vitest'
import { handleUtterance, voice } from '../src/lib/voice/controller.js'
import { project, projectReducer, newProject } from '../src/state/projects.js'
import { loadBoardFromText } from '../src/lib/bom/board.js'
import { demoBoardText } from '../src/data/demoBoard.js'

describe('hands-free needs the wake word', () => {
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

    // Push-to-talk and buttons need no name.
    await handleUtterance('next')
    expect(project.get().current).not.toBe(third)
  })
})
