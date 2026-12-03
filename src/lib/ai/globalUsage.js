import { PROXY_URL, TASKS, STT, TTS } from '../../config/ai.js'
import { createStore } from '../store.js'

// Cost across everyone using the app: the key proxy adds up every call it forwards and serves
// the totals at /ai/usage (server/usage.mjs). This device's own calls stay in state/logs.js.

export const globalUsage = createStore({ key: null, storage: null, initial: { status: 'idle', data: null, at: 0, error: null } })

export const usageUrl = () => (PROXY_URL ? `${PROXY_URL}/usage` : '')

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const period = (p) => ({ calls: num(p?.calls), cost: num(p?.cost), unknown: num(p?.unknown) })

/** The server's answer, with anything missing or malformed turned into zeros. */
export function normaliseUsage(j) {
  if (!j || typeof j !== 'object' || !j.periods) throw new Error('The server sent no totals.')
  const k = j.key && typeof j.key === 'object' ? j.key : null
  const opt = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return {
    updatedAt: String(j.updatedAt ?? ''),
    since: j.since ? String(j.since) : null,
    periods: { today: period(j.periods.today), week: period(j.periods.week), month: period(j.periods.month), total: period(j.periods.total) },
    byModel: (Array.isArray(j.byModel) ? j.byModel : []).filter((m) => m && m.model).map((m) => ({ model: String(m.model), ...period(m) })),
    days: (Array.isArray(j.days) ? j.days : []).filter((d) => d && d.day).map((d) => ({ day: String(d.day), calls: num(d.calls), cost: num(d.cost) })),
    key: k ? { total: opt(k.total), today: opt(k.today), week: opt(k.week), month: opt(k.month), limit: opt(k.limit), remaining: opt(k.remaining) } : null,
  }
}

/** Fetch the totals. Status: no-server (no proxy configured), not-set-up (route missing), ok, error. */
export async function refreshGlobalUsage({ fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const url = usageUrl()
  if (!url) return globalUsage.set({ status: 'no-server', data: null, at: Date.now(), error: null })
  globalUsage.set((s) => ({ ...s, status: s.data ? 'refreshing' : 'loading', error: null }))
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal, cache: 'no-store' })
    if (res.status === 404) return globalUsage.set({ status: 'not-set-up', data: null, at: Date.now(), error: null })
    if (!res.ok) throw new Error(`The server answered ${res.status}.`)
    globalUsage.set({ status: 'ok', data: normaliseUsage(await res.json()), at: Date.now(), error: null })
  } catch (e) {
    globalUsage.set((s) => ({ ...s, status: s.data ? 'ok' : 'error', error: ctrl.signal.aborted ? 'The server took too long.' : e.message }))
  } finally {
    clearTimeout(t)
  }
}

/** Which of the app's calls use a model, to label the server's per-model totals. */
export function callsForModel(model) {
  const m = String(model ?? '')
  const same = (x) => x && (m === x || m.startsWith(`${x}-`) || m.startsWith(`${x}:`))
  const names = Object.values(TASKS)
    .filter((t) => same(t.model))
    .map((t) => t.label)
  for (const e of STT.engines) if (same(e.model)) names.push(STT.label)
  if (same(TTS.model)) names.push(TTS.label)
  return [...new Set(names)]
}
