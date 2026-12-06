import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Only OpenRouter has a key (through the proxy, as on the live site).
vi.mock('../src/config/ai.js', async (orig) => ({ ...(await orig()), hasProvider: (p) => p === 'openrouter' }))
const calls = []
vi.mock('../src/state/logs.js', () => ({ recordCall: (c) => calls.push(c), logFailure: () => {} }))

const { transcribe, sttEngines, keyterms, resetSttRoute } = await import('../src/lib/voice/stt.js')
const { parseCommand } = await import('../src/lib/voice/grammar.js')
const { gate } = await import('../src/lib/voice/wake.js')
const { loadBoardFromText } = await import('../src/lib/bom/board.js')
const { demoBoardText } = await import('../src/data/demoBoard.js')

const clip = () => new Blob([new Uint8Array(64)], { type: 'audio/wav' })
const answer = (status, body) => ({ ok: status < 300, status, statusText: status === 404 ? 'Not Found' : 'Error', json: async () => body })

let sent
function serve(handler) {
  sent = []
  vi.stubGlobal('fetch', async (url, init) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
    sent.push({ url, body })
    return handler(url, body)
  })
}
beforeEach(() => {
  calls.length = 0
  resetSttRoute()
})
afterEach(() => vi.unstubAllGlobals())

describe('speech to text', () => {
  it('uses the dedicated speech model first, with the name and part references as keyterms', async () => {
    serve(() => answer(200, { text: 'Parvis, next.', usage: { seconds: 2.2, cost: 0.00006 } }))
    const { text, meta } = await transcribe(clip(), 2.2, ['C8', 'R5', 'Chips'])
    expect(text).toBe('Parvis, next.')
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toMatch(/\/audio\/transcriptions$/)
    expect(sent[0].body).toMatchObject({ model: 'x-ai/grok-stt-2.0', language: 'en', input_audio: { format: 'wav' }, keyterms: ['Parvis', 'C8', 'R5', 'Chips'] })
    expect(meta).toMatchObject({ model: 'x-ai/grok-stt-2.0', cost: 0.00006, costSource: 'provider', ok: true })
  })

  it('falls back to the chat model while the server doesn’t pass speech requests through, and stops asking', async () => {
    serve((url) => (url.endsWith('/audio/transcriptions') ? answer(404, null) : answer(200, { choices: [{ message: { content: 'Parvis, skip.' } }], usage: { cost: 0.0001 } })))
    expect((await transcribe(clip(), 1.5)).text).toBe('Parvis, skip.')
    // One 404, then straight to the chat model (not the second dedicated model, same route).
    expect(sent.map((s) => s.url.split('/').slice(-2).join('/'))).toEqual(['audio/transcriptions', 'chat/completions'])
    expect(sttEngines().map((e) => e.kind)).toEqual(['chat-audio'])
    sent.length = 0
    expect((await transcribe(clip(), 1.5)).text).toBe('Parvis, skip.')
    expect(sent).toHaveLength(1)
  })

  it('tries the next speech model when one fails, and turns “[none]” into nothing heard', async () => {
    serve((url, body) => (body.model === 'x-ai/grok-stt-2.0' ? answer(500, { error: { message: 'provider down' } }) : answer(200, { text: '' })))
    const r = await transcribe(clip(), 1)
    expect(r.text).toBe('')
    expect(r.meta.model).toBe('google/gemini-3.5-transcribe')
    expect(calls.map((c) => c.ok)).toEqual([false, true])
    serve((url) => (url.endsWith('/audio/transcriptions') ? answer(404, null) : answer(200, { choices: [{ message: { content: '[none]' } }] })))
    expect((await transcribe(clip(), 1)).text).toBe('')
  })

  it('keeps the keyterm list short and without repeats', () => {
    expect(keyterms(['Parvis', 'C1', 'C1', ' ', 'x'.repeat(60)])).toEqual(['Parvis', 'C1'])
    expect(keyterms(Array.from({ length: 300 }, (_, i) => `R${i}`))).toHaveLength(100)
  })
})

describe('what speech-to-text writes, as commands', () => {
  const board = loadBoardFromText({ ...demoBoardText })
  const known = (t) => parseCommand(t, board).type !== 'unknown'
  const run = (heard) => {
    const g = gate(heard, { known })
    return g.act === 'command' ? parseCommand(g.text, board) : g
  }
  it('reads sound-alikes of the one-word commands, after the name only', () => {
    expect(run('Parvis Nest')).toEqual({ type: 'placed' })
    expect(run('Parvis Dunn')).toEqual({ type: 'placed' })
    expect(run('Harvest Bask.')).toEqual({ type: 'back' })
    expect(run('Parvis sketch.')).toMatchObject({ type: 'skip' })
    expect(run('nest').act).toBe('ignore')
    expect(parseCommand('a bird’s nest', board).type).toBe('unknown')
  })
  it('sends a question about a part to the assistant instead of jumping to it', () => {
    expect(run('Hey Parvis, which way does D2 go?').type).toBe('unknown')
    expect(run('Parvis, how does U2 go in?').type).toBe('unknown')
    expect(run('Parvis, go to U2.')).toEqual({ type: 'jump', ref: 'U2' })
    expect(run('Parvis, where is C10?')).toEqual({ type: 'where', ref: 'C10' })
  })
})
