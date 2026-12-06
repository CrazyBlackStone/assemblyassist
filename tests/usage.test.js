import { describe, it, expect } from 'vitest'
import { createUsage, usageFrom } from '../server/usage.mjs'
import { normaliseUsage, callsForModel } from '../src/lib/ai/globalUsage.js'

describe('global cost (server)', () => {
  it('reads the cost from a JSON answer and from a stream', () => {
    expect(usageFrom('{"model":"m/a","usage":{"cost":0.002,"prompt_tokens":10}}')).toEqual({ model: 'm/a', usage: { cost: 0.002, prompt_tokens: 10 } })
    const sse = 'data: {"model":"m/b","choices":[]}\n\ndata: {"model":"m/b","usage":{"cost":0.0005}}\n\ndata: [DONE]\n'
    expect(usageFrom(sse)).toEqual({ model: 'm/b', usage: { cost: 0.0005 } })
    expect(usageFrom('not json')).toBe(null)
  })
  it('adds calls up per day and model, and never returns the key label', async () => {
    let t = new Date('2026-12-01T10:00:00Z')
    const fetchImpl = async () => ({ ok: true, json: async () => ({ data: { label: 'sk-or-v1-abc...xyz', usage: 12.5, usage_monthly: 3, limit: 50, limit_remaining: 37.5 } }) })
    const u = createUsage({ file: null, apiKey: 'k', fetchImpl, now: () => t })
    await u.record({ model: 'm/a' }, '{"model":"m/a","usage":{"cost":0.001,"prompt_tokens":5,"completion_tokens":2}}')
    await u.record({ model: 'm/a' }, '{"model":"m/a","usage":{"cost":0.002}}')
    t = new Date('2026-12-03T10:00:00Z')
    await u.record({ model: 'm/b' }, '{"error":"x"}')
    await u.record({ model: 'm/b' }, '{"model":"m/b","usage":{"cost":0.01}}')
    const s = await u.summary()
    expect(s.periods.today).toMatchObject({ calls: 2, cost: 0.01, unknown: 1 })
    expect(s.periods.week).toMatchObject({ calls: 4, cost: 0.013 })
    expect(s.since).toBe('2026-12-01')
    expect(s.byModel[0]).toMatchObject({ model: 'm/b', calls: 2 })
    expect(s.days).toHaveLength(30)
    expect(s.key).toEqual({ total: 12.5, today: null, week: null, month: 3, limit: 50, remaining: 37.5 })
    expect(JSON.stringify(s)).not.toMatch(/sk-or/)
  })
  it('counts a speech-to-text answer under the model asked for', async () => {
    const u = createUsage({ file: null, apiKey: null, now: () => new Date('2026-12-06T10:00:00Z') })
    await u.record({ model: 'x-ai/grok-stt-2.0' }, '{"text":"Parvis, next.","usage":{"seconds":2.2,"cost":0.00006}}')
    const s = await u.summary()
    expect(s.byModel[0]).toMatchObject({ model: 'x-ai/grok-stt-2.0', calls: 1, cost: 0.00006, unknown: 0 })
  })
  it('serves GET with CORS and refuses other methods', async () => {
    const u = createUsage({ file: null, apiKey: null })
    const res = (sink) => ({ writeHead: (code, head) => Object.assign(sink, { code, head }), end: (body) => (sink.body = body) })
    const a = {}
    await u.handle({ method: 'GET' }, res(a))
    expect(a.code).toBe(200)
    expect(a.head['Access-Control-Allow-Origin']).toBe('*')
    expect(JSON.parse(a.body).periods.total.calls).toBe(0)
    const b = {}
    await u.handle({ method: 'POST' }, res(b))
    expect(b.code).toBe(405)
  })
})

describe('global cost (app)', () => {
  it('turns a malformed answer into zeros, and refuses one without totals', () => {
    const d = normaliseUsage({ periods: { today: { calls: 'x', cost: 0.5 } }, byModel: [{ model: 'a', cost: 1 }, null], key: { total: 2 } })
    expect(d.periods.today).toEqual({ calls: 0, cost: 0.5, unknown: 0 })
    expect(d.periods.week).toEqual({ calls: 0, cost: 0, unknown: 0 })
    expect(d.byModel).toEqual([{ model: 'a', calls: 0, cost: 1, unknown: 0 }])
    expect(d.key.total).toBe(2)
    expect(() => normaliseUsage({})).toThrow()
  })
  it('names the app calls behind a model', () => {
    expect(callsForModel('google/gemini-3.8-flash')).toEqual(['Placement check, second look'])
    expect(callsForModel('google/gemini-3.5-flash-lite')).toEqual(expect.arrayContaining(['Placement check', 'Speech to text']))
    expect(callsForModel('someone/else')).toEqual([])
  })
})
