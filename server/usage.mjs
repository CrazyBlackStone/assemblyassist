// Global AI cost: every call made through the key proxy, from every user, added up on the
// server. For the EC2 server (/opt/aa-server), next to the /ai/openrouter proxy. No
// dependencies (Node 18+). See server/README.md for the three lines that wire it in.
//
//  - record(requestBody, responseText): after each proxied call, with the upstream answer
//    (JSON, or the event stream of a streamed call). Adds its cost to today's total per model.
//  - handle(req, res): serves GET /ai/usage to the app's cost sheet.
//
// Totals are kept per UTC day and model in one JSON file. The OpenRouter key's own spending
// (all calls on the key, including ones made before this was set up) is fetched with the key
// and cached for a minute. Nothing about the key itself (its label shows part of it) and no
// prompts, users or addresses are stored or returned.

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { dirname } from 'node:path'

const DAY_MS = 86400000

/** The usage block of an answer: plain JSON, or the last event of a stream that carries one. */
export function usageFrom(text) {
  const t = String(text ?? '').trim()
  if (!t) return null
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t)
      return { model: j.model ?? null, usage: j.usage ?? null }
    } catch {
      return null
    }
  }
  let found = null
  for (const line of t.split('\n')) {
    const m = /^data:\s*(\{.*\})\s*$/.exec(line.trim())
    if (!m) continue
    try {
      const j = JSON.parse(m[1])
      if (j.usage) found = { model: j.model ?? found?.model ?? null, usage: j.usage }
      else if (j.model && !found) found = { model: j.model, usage: null }
    } catch {
      // a partial line: skip it
    }
  }
  return found
}

const dayOf = (d) => d.toISOString().slice(0, 10)
const empty = () => ({ calls: 0, cost: 0, unknown: 0, promptTokens: 0, completionTokens: 0 })
const add = (a, b) => ({
  calls: a.calls + b.calls,
  cost: a.cost + b.cost,
  unknown: a.unknown + b.unknown,
  promptTokens: a.promptTokens + b.promptTokens,
  completionTokens: a.completionTokens + b.completionTokens,
})
const round = (s) => ({ ...s, cost: Math.round(s.cost * 1e6) / 1e6 })

export function createUsage({
  file = process.env.AA_USAGE_FILE || '/var/lib/aa-server/usage.json',
  apiKey = process.env.OPENROUTER_API_KEY,
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
  keepDays = 400,
  saveDelayMs = 5000,
} = {}) {
  let state = { since: null, days: {} } // days: { 'YYYY-MM-DD': { [model]: totals } }
  let loading = null
  let timer = null
  let keyCache = { at: 0, value: null }

  const load = () =>
    (loading ??= readFile(file, 'utf8')
      .then((t) => {
        const j = JSON.parse(t)
        if (j && typeof j.days === 'object') state = { since: j.since ?? null, days: j.days }
      })
      .catch(() => {}))

  async function flush() {
    clearTimeout(timer)
    timer = null
    if (!file) return
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(state))
    await rename(tmp, file)
  }

  function prune() {
    const cut = dayOf(new Date(now().getTime() - keepDays * DAY_MS))
    for (const d of Object.keys(state.days)) if (d < cut) delete state.days[d]
  }

  /** Count one proxied call. `requestBody` is the parsed request (for the model name if the answer has none). */
  async function record(requestBody, responseText) {
    await load()
    const u = usageFrom(responseText)
    const model = String(u?.model ?? requestBody?.model ?? 'unknown').slice(0, 120)
    const cost = typeof u?.usage?.cost === 'number' ? u.usage.cost : null
    const day = dayOf(now())
    state.since ??= day
    const byModel = (state.days[day] ??= {})
    byModel[model] = add(byModel[model] ?? empty(), {
      calls: 1,
      cost: cost ?? 0,
      unknown: cost == null ? 1 : 0,
      promptTokens: Number(u?.usage?.prompt_tokens) || 0,
      completionTokens: Number(u?.usage?.completion_tokens) || 0,
    })
    prune()
    if (!timer && file) timer = setTimeout(() => flush().catch(() => {}), saveDelayMs)
  }

  /** What the OpenRouter key has spent (all calls, also ones from before this was set up). */
  async function keySpend() {
    if (!apiKey || !fetchImpl) return null
    if (Date.now() - keyCache.at < 60000) return keyCache.value
    try {
      const r = await fetchImpl('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${apiKey}` } })
      const d = r.ok ? (await r.json())?.data : null
      const n = (v) => (typeof v === 'number' ? v : null)
      keyCache = {
        at: Date.now(),
        value: d ? { total: n(d.usage), today: n(d.usage_daily), week: n(d.usage_weekly), month: n(d.usage_monthly), limit: n(d.limit), remaining: n(d.limit_remaining) } : null,
      }
    } catch {
      keyCache = { at: Date.now(), value: null }
    }
    return keyCache.value
  }

  async function summary() {
    await load()
    const today = now()
    const sinceDay = (n) => dayOf(new Date(today.getTime() - (n - 1) * DAY_MS))
    const sum = (from) => {
      let s = empty()
      for (const [d, models] of Object.entries(state.days)) if (!from || d >= from) for (const t of Object.values(models)) s = add(s, t)
      return round(s)
    }
    const month = sinceDay(30)
    const models = {}
    for (const [d, byModel] of Object.entries(state.days)) {
      if (d < month) continue
      for (const [m, t] of Object.entries(byModel)) models[m] = add(models[m] ?? empty(), t)
    }
    const days = []
    for (let i = 29; i >= 0; i--) {
      const d = dayOf(new Date(today.getTime() - i * DAY_MS))
      let s = empty()
      for (const t of Object.values(state.days[d] ?? {})) s = add(s, t)
      days.push({ day: d, calls: s.calls, cost: Math.round(s.cost * 1e6) / 1e6 })
    }
    return {
      updatedAt: today.toISOString(),
      since: state.since,
      periods: { today: sum(dayOf(today)), week: sum(sinceDay(7)), month: sum(month), total: sum(null) },
      byModel: Object.entries(models)
        .map(([model, t]) => ({ model, ...round(t) }))
        .sort((a, b) => b.cost - a.cost),
      days,
      key: await keySpend(),
    }
  }

  /** GET /ai/usage (and its CORS preflight). Anyone with the app can read the totals. */
  async function handle(req, res) {
    const head = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Cache-Control': 'no-store' }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, head)
      return res.end()
    }
    if (req.method !== 'GET') {
      res.writeHead(405, head)
      return res.end()
    }
    try {
      const body = JSON.stringify(await summary())
      res.writeHead(200, { ...head, 'Content-Type': 'application/json' })
      res.end(body)
    } catch {
      res.writeHead(500, head)
      res.end()
    }
  }

  return { record, summary, handle, flush }
}
