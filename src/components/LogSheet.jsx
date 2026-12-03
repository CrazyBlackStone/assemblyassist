import { useEffect } from 'react'
import { useStore } from '../lib/store.js'
import { ui, setUi } from '../state/ui.js'
import { usage, failureLog, feedback, costSummary, formatUsd, failuresToCsv, callsToCsv, download } from '../state/logs.js'
import { catalog } from '../lib/ai/catalog.js'
import { TASKS, STT, TTS, hasProvider } from '../config/ai.js'
import { globalUsage, refreshGlobalUsage, callsForModel } from '../lib/ai/globalUsage.js'

const KIND = { 'marked-wrong': 'Marked wrong', timeout: 'Timed out', error: 'Failed', 'invalid-output': 'Unreadable', corrected: 'App corrected' }
const TYPES = [...Object.entries(TASKS).map(([k, t]) => [k, t.label, t.modality]), ['stt', STT.label, STT.modality], ['tts', TTS.label, TTS.modality]]

/** Cost per call type, model replacements, and the failure log with exports. */
export function LogSheet() {
  const open = useStore(ui, (s) => s.logOpen)
  const calls = useStore(usage, (s) => s.calls)
  const entries = useStore(failureLog, (s) => s.entries)
  const fb = useStore(feedback, (s) => s.items)
  const overrides = useStore(catalog, (s) => s.overrides)
  const all = useStore(globalUsage)
  useEffect(() => {
    if (open) refreshGlobalUsage()
  }, [open])
  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'Escape') setUi({ logOpen: false })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  if (!open) return null
  const sum = costSummary(calls)
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const simulated = !Object.values(TASKS).some((t) => hasProvider(t.provider))
  const label = Object.fromEntries(TYPES.map(([k, l]) => [k, l]))

  return (
    <div className="scrim" onClick={() => setUi({ logOpen: false })}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Cost and failure log">
        <div className="card-row" style={{ alignItems: 'flex-start' }}>
          <div>
            <div className="t-footnote muted" style={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.02em' }}>
              AI Cost on This Device
            </div>
            <div className="total">{formatUsd(sum.known)}</div>
            <div className="t-subhead muted">
              {sum.calls} AI calls{sum.unknownCalls ? `, ${sum.unknownCalls} with unknown cost` : ''}
              {simulated && ' · simulated (no key configured)'}
            </div>
          </div>
          <span className="spacer" />
          <button className="btn sm plain" onClick={() => setUi({ logOpen: false })}>
            Done
          </button>
        </div>

        <AllUsers state={all} />

        <section className="group">
          <h2 className="section-title">By Call on This Device</h2>
          <div className="table">
            <table>
              <thead>
                <tr>
                  <th>Call</th>
                  <th>Modality</th>
                  <th>Calls</th>
                  <th>Failed</th>
                  <th>Tokens</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody className="tnum">
                {TYPES.map(([k, l, m]) => {
                  const t = sum.byTask[k] ?? { calls: 0, failed: 0, tokens: 0, cost: 0, unknown: 0 }
                  return (
                    <tr key={k}>
                      <td>{l}</td>
                      <td className="muted">{m}</td>
                      <td>{t.calls}</td>
                      <td>{t.failed}</td>
                      <td>{t.tokens.toLocaleString()}</td>
                      <td>
                        {formatUsd(t.cost)}
                        {t.unknown > 0 && <span style={{ color: 'var(--mark)' }}> + {t.unknown} unknown</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {Object.keys(overrides).length > 0 && (
            <p className="section-foot">
              Model replaced (no longer listed): {Object.entries(overrides).map(([k, o]) => `${label[k] ?? k}: ${o.from} → ${o.to}`).join('; ')}
            </p>
          )}
        </section>

        <section className="group">
          <div className="section-title">
            Failure Log
            <span className="t-subhead muted" style={{ fontWeight: 400 }}>
              {entries.length} entries · {fb.filter((f) => f.verdict === 'wrong').length} marked wrong
            </span>
            <span className="spacer" />
            <button className="btn sm tinted" onClick={() => download(`failures-${stamp}.json`, JSON.stringify(entries, null, 2), 'application/json')}>
              JSON
            </button>
            <button className="btn sm tinted" onClick={() => download(`failures-${stamp}.csv`, failuresToCsv(entries), 'text/csv')}>
              CSV
            </button>
            <button className="btn sm tinted" onClick={() => download(`calls-${stamp}.csv`, callsToCsv(calls), 'text/csv')}>
              Calls CSV
            </button>
          </div>
          {entries.length > 0 ? (
            <div className="table" style={{ overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Call</th>
                    <th>Kind</th>
                    <th>Input</th>
                    <th>Model said</th>
                    <th>Right answer</th>
                    <th>UI did</th>
                  </tr>
                </thead>
                <tbody>
                  {[...entries].reverse().map((e) => (
                    <tr key={e.id}>
                      <td className="tnum" style={{ whiteSpace: 'nowrap' }}>
                        {new Date(e.timestamp).toLocaleTimeString()}
                      </td>
                      <td>
                        {label[e.callType] ?? e.callType}
                        <div className="faint t-footnote">{e.model}</div>
                      </td>
                      <td>{KIND[e.kind] ?? e.kind}</td>
                      <td>{e.inputSummary}</td>
                      <td style={{ maxWidth: 320, overflowWrap: 'anywhere' }}>{e.modelSaid}</td>
                      <td>{e.userSaysRight || '–'}</td>
                      <td>{e.uiAction}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="list">
              <div className="row">
                <span className="row-main">
                  <span className="row-title muted">Nothing logged yet</span>
                  <span className="row-sub">Timeouts, errors, unreadable answers, app corrections and anything marked wrong appear here.</span>
                </span>
              </div>
            </div>
          )}
        </section>

        <div className="card-row">
          <span className="spacer" />
          <button className="btn sm plain danger" onClick={() => window.confirm('Clear cost history and failure log?') && (usage.reset(), failureLog.reset(), feedback.reset())}>
            Clear History
          </button>
        </div>
      </div>
    </div>
  )
}

const day = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '')

/** Everyone's AI cost, as added up by the key proxy (server/usage.mjs). */
function AllUsers({ state }) {
  const d = state.data
  const busy = state.status === 'loading' || state.status === 'refreshing'
  const tiles = d
    ? [
        ['Today', d.periods.today],
        ['7 Days', d.periods.week],
        ['30 Days', d.periods.month],
        [d.since ? `Since ${day(d.since)}` : 'Total', d.periods.total],
      ]
    : []
  return (
    <section className="group">
      <div className="section-title">
        All Users
        {busy && <div className="spinner sm" />}
        <span className="spacer" />
        <button className="btn sm tinted" onClick={() => refreshGlobalUsage()} disabled={busy}>
          Refresh
        </button>
      </div>
      {d ? (
        <>
          <div className="usage-tiles tnum">
            {tiles.map(([name, t]) => (
              <div className="usage-tile" key={name}>
                <span className="t-footnote muted">{name}</span>
                <b>{formatUsd(t.cost)}</b>
                <span className="t-footnote faint">
                  {t.calls.toLocaleString()} calls{t.unknown ? `, ${t.unknown} unknown` : ''}
                </span>
              </div>
            ))}
          </div>
          {d.byModel.length > 0 && (
            <div className="table">
              <table>
                <thead>
                  <tr>
                    <th>Model (30 days)</th>
                    <th>Used for</th>
                    <th>Calls</th>
                    <th>Cost</th>
                  </tr>
                </thead>
                <tbody className="tnum">
                  {d.byModel.map((m) => (
                    <tr key={m.model}>
                      <td style={{ overflowWrap: 'anywhere' }}>{m.model}</td>
                      <td className="muted">{callsForModel(m.model).join(', ') || '–'}</td>
                      <td>{m.calls.toLocaleString()}</td>
                      <td>
                        {formatUsd(m.cost)}
                        {m.unknown > 0 && <span style={{ color: 'var(--mark)' }}> + {m.unknown} unknown</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="section-foot">
            Every call through our server, from every user.
            {d.key?.total != null &&
              ` The OpenRouter key has spent ${formatUsd(d.key.total)} in all${d.key.month != null ? `, ${formatUsd(d.key.month)} this month` : ''}${d.key.limit != null ? ` (limit ${formatUsd(d.key.limit)}${d.key.remaining != null ? `, ${formatUsd(d.key.remaining)} left` : ''})` : ''}.`}
            {state.error && ` Last refresh failed: ${state.error}`}
          </p>
        </>
      ) : (
        <div className="list">
          <div className="row">
            <span className="row-main">
              <span className="row-title muted">
                {
                  {
                    idle: 'Loading…',
                    loading: 'Loading…',
                    refreshing: 'Loading…',
                    'no-server': 'No server configured',
                    'not-set-up': 'The server doesn’t report totals yet',
                    error: 'Couldn’t reach the server',
                  }[state.status]
                }
              </span>
              <span className="row-sub">
                {state.status === 'not-set-up'
                  ? 'Everyone’s cost appears here once the usage route is added to the server (server/README.md).'
                  : state.status === 'no-server'
                    ? 'Totals for all users come from the key proxy (VITE_AI_PROXY_URL). This device’s own cost is below.'
                    : state.status === 'error'
                      ? state.error
                      : 'Everyone’s AI cost, added up by our server.'}
              </span>
            </span>
          </div>
        </div>
      )}
    </section>
  )
}
