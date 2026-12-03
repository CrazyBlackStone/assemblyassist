import { useEffect, useState } from 'react'
import { useStore } from '../lib/store.js'
import { workspace, newProject, saveProject, deleteProject, projectThumb } from '../state/projects.js'
import { createDemoProject } from '../lib/projects/load.js'
import { session, cloud, synced, accountOnly, deviceOnly, boardState, saveToAccount, downloadBoard, deleteFromAccount, refreshCloud } from '../lib/account/account.js'
import { AccountButton, AccountSheet, syncLine } from '../components/Account.jsx'
import { appearance, setAppearance } from '../lib/theme.js'
import { CostChip } from '../components/BuildChrome.jsx'
import { Icon, Seg } from '../components/ui.jsx'

function Thumb({ id, hasRender }) {
  const [t, setT] = useState(null)
  useEffect(() => {
    if (hasRender) projectThumb(id).then(setT)
  }, [id, hasRender])
  if (!t) return <Icon name="board" className="ico" />
  return <img alt="" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(t.svg)}`} />
}

function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000)
  if (m < 1) return 'Just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hr ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'Yesterday' : `${d} days ago`
}

function status(p) {
  if (!p.total) return 'Not set up'
  if (p.placed >= p.total) return 'Complete'
  if (!p.placed) return `${p.total} parts`
  return `${p.placed} of ${p.total} placed`
}

const BADGE = {
  account: ['cloud', 'In your account'],
  saving: ['cloud', 'Saving…'],
  waiting: ['cloud', 'Not saved to account yet'],
  device: ['board', 'This device only'],
}

/** A board that is in the account but not on this device yet: opening it downloads it. */
function AccountCard({ b, navigate }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const open = async () => {
    if (busy) return
    setBusy(true)
    setErr(null)
    try {
      await downloadBoard(b.id)
      navigate(`/p/${b.id}/${b.total ? 'build' : 'setup'}`)
    } catch (e) {
      setErr(e.message)
      setBusy(false)
    }
  }
  return (
    <div className="card in-account" role="button" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open()}>
      <div className="thumb">
        {busy ? <span className="spinner" /> : <Icon name="cloud" className="ico" />}
      </div>
      <div className="meta">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="name">{b.name}</div>
          <div className="t-subhead muted">
            {status(b)} · {ago(b.updatedAt)}
          </div>
          <div className={`sync-badge${err ? ' bad' : ''}`}>
            <Icon name="cloud" /> {err ?? (busy ? 'Downloading…' : 'In your account · open to download')}
          </div>
        </div>
        <div className="menu">
          <button
            className="btn icon sm plain danger"
            aria-label={`Delete ${b.name}`}
            title="Delete from your account"
            onClick={(e) => {
              e.stopPropagation()
              if (window.confirm(`Delete “${b.name}” from your account?`)) deleteFromAccount(b.id)
            }}
          >
            <Icon name="trash" />
          </button>
        </div>
      </div>
    </div>
  )
}

export function Workspace({ navigate }) {
  const ws = useStore(workspace)
  const mode = useStore(appearance, (s) => s.mode)
  const me = useStore(session)
  const c = useStore(cloud)
  useStore(synced) // badges follow syncing
  const [accountOpen, setAccountOpen] = useState(false)
  const signedIn = Boolean(me.token)
  useEffect(() => {
    if (signedIn) refreshCloud()
  }, [signedIn])
  const remoteOnly = signedIn ? accountOnly(c.boards, ws.projects) : []
  const localOnly = signedIn ? deviceOnly(ws.projects) : []
  const create = async () => {
    const p = newProject(`Board ${ws.projects.length + 1}`)
    await saveProject(p)
    navigate(`/p/${p.id}/setup`)
  }
  return (
    <main className="workspace">
      <header className="ws-head">
        <div>
          <div className="t-footnote muted" style={{ fontWeight: 600, letterSpacing: '0.02em' }} title="PCB Assembly Review with Voice and Image Support">
            <span style={{ color: 'var(--label)' }}>PARVIS</span> · PCB Assembly Review with Voice and Image Support
          </div>
          <h1 className="t-large">Projects</h1>
        </div>
        <div className="tools">
          <Seg
            value={mode}
            options={[
              ['light', 'Light'],
              ['dark', 'Dark'],
              ['auto', 'Auto'],
            ]}
            onChange={setAppearance}
          />
          <CostChip />
          <AccountButton onClick={() => setAccountOpen(true)} />
          <button className="btn primary sm" onClick={create}>
            <Icon name="plus" /> New Project
          </button>
        </div>
      </header>

      {signedIn && (
        <div className="account-strip">
          <span className="t-subhead">
            <b>{me.name}</b> · {syncLine(c)}
          </span>
          {localOnly.length > 0 && (
            <span className="t-subhead">
              {localOnly.length === 1 ? `“${localOnly[0].name}” is` : `${localOnly.length} boards are`} only on this device.{' '}
              <button className="btn sm" onClick={() => saveToAccount(localOnly.map((p) => p.id))}>
                <Icon name="upload" /> Save {localOnly.length === 1 ? 'It' : 'Them'} to Your Account
              </button>
            </span>
          )}
        </div>
      )}

      {ws.loaded && ws.projects.length === 0 && remoteOnly.length === 0 && (
        <div className="empty-state">
          <Icon name="board" className="ico" />
          <div className="t-title2" style={{ color: 'var(--label)' }}>
            No Projects
          </div>
          <div>Add your Gerbers and pick-and-place file to start a build.</div>
          <button className="btn primary" onClick={create}>
            New Project
          </button>
        </div>
      )}

      <div className="ws-grid">
        {ws.projects.map((p) => {
          const pct = p.total ? Math.round((p.placed / p.total) * 100) : 0
          return (
            <div key={p.id} className="card" role="button" tabIndex={0} onClick={() => navigate(`/p/${p.id}/${p.total ? 'build' : 'setup'}`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`/p/${p.id}/${p.total ? 'build' : 'setup'}`)}>
              <div className="thumb">
                <Thumb id={p.id} hasRender={p.hasRender} />
              </div>
              <div className="meta">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="name">{p.name}</div>
                  <div className="t-subhead muted">
                    {status(p)} · {ago(p.updatedAt)}
                  </div>
                  {p.total > 0 && (
                    <div className="bar" aria-label={`${pct}% placed`}>
                      <i style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  {signedIn && !p.demo && BADGE[boardState(p.id, p.updatedAt)] && (
                    <div className="sync-badge">
                      <Icon name={BADGE[boardState(p.id, p.updatedAt)][0]} /> {BADGE[boardState(p.id, p.updatedAt)][1]}
                    </div>
                  )}
                </div>
              </div>
              <div className="card-actions">
                <button
                  className="btn sm setup-btn"
                  aria-label={`Set up ${p.name}`}
                  title="Files, build order, camera and voice"
                  onClick={(e) => {
                    e.stopPropagation()
                    navigate(`/p/${p.id}/setup`)
                  }}
                >
                  <Icon name="sliders" />
                  <span className="setup-label">Board Setup</span>
                </button>
                <span className="spacer" />
                <button
                  className="btn icon sm plain danger"
                  aria-label={`Delete ${p.name}`}
                  title="Delete"
                  onClick={(e) => {
                    e.stopPropagation()
                    const inAccount = signedIn && ['account', 'saving', 'waiting'].includes(boardState(p.id, p.updatedAt))
                    if (window.confirm(inAccount ? `Delete “${p.name}” from this device and your account?` : `Delete “${p.name}”?`)) deleteProject(p.id)
                  }}
                >
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          )
        })}
        {remoteOnly.map((b) => (
          <AccountCard key={b.id} b={b} navigate={navigate} />
        ))}
      </div>
      {!ws.projects.some((p) => p.demo) && ws.loaded && (
        <p style={{ marginTop: 28 }}>
          <button className="btn sm plain" onClick={() => createDemoProject()}>
            Add the Demo Board
          </button>
        </p>
      )}
      <AccountSheet open={accountOpen} onClose={() => setAccountOpen(false)} />
    </main>
  )
}
