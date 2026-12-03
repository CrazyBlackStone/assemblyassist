import { useEffect, useState } from 'react'
import { useStore } from '../lib/store.js'
import { ACCOUNTS_ON, session, cloud, signIn, createAccount, signOut, setPassword, refreshCloud } from '../lib/account/account.js'
import { Icon } from './ui.jsx'

// Sign in, create an account, add or change the password, sign out.

const MIN_PASSWORD = 8

/** The header button: "Sign In", or the signed-in name. */
export function AccountButton({ onClick }) {
  const s = useStore(session)
  const c = useStore(cloud)
  if (!ACCOUNTS_ON) return null
  const busy = c.saving.length > 0
  return (
    <button className="btn sm account-btn" onClick={onClick} aria-label={s.token ? `Account: ${s.name}` : 'Sign in'}>
      <Icon name={busy ? 'cloud' : 'person'} />
      {s.token ? s.name : 'Sign In'}
    </button>
  )
}

/** One line on how the account is doing, for the workspace. */
export function syncLine(c) {
  if (c.saving.length) return `Saving ${c.saving.length} board${c.saving.length > 1 ? 's' : ''} to your account…`
  if (c.status === 'loading') return 'Loading your boards…'
  if (c.status === 'offline') return 'Can’t reach the server. Changes are kept here and saved to your account when it’s back.'
  if (c.status === 'unavailable') return 'Accounts aren’t available on the server yet. Boards are kept on this device.'
  if (c.status === 'error') return c.error ?? 'Saving to your account failed. It will try again.'
  return 'Boards are saved to your account.'
}

function Field({ label, ...props }) {
  return (
    <label className="field">
      <span className="t-footnote muted">{label}</span>
      <input {...props} />
    </label>
  )
}

function SignInForm({ onDone }) {
  const remembered = useStore(session, (s) => s.name)
  const [name, setName] = useState(remembered ?? '')
  const [password, setPw] = useState('')
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState(null)
  const go = async (kind) => {
    setErr(null)
    if (kind === 'create' && password && password.length < MIN_PASSWORD) return setErr(`Use at least ${MIN_PASSWORD} characters, or leave the password empty.`)
    setBusy(kind)
    try {
      await (kind === 'create' ? createAccount(name, password) : signIn(name, password))
      onDone()
    } catch (e) {
      setErr(e.code === 'no-account' ? `There’s no account called “${name.trim()}”. Create it?` : e.message)
    } finally {
      setBusy(null)
    }
  }
  const c = useStore(cloud)
  return (
    <form
      className="account-form"
      onSubmit={(e) => {
        e.preventDefault()
        go('signin')
      }}
    >
      <p className="t-body">Keep your boards in an account and open them on any computer or phone.</p>
      {c.error && c.status === 'signed-out' && <p className="err-text">{c.error}</p>}
      <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" autoCapitalize="off" spellCheck={false} placeholder="e.g. alex-lab" required />
      <Field label="Password (optional)" type="password" value={password} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" placeholder="No password" />
      {err && (
        <p className="err-text" role="alert">
          {err}
        </p>
      )}
      <div className="account-actions">
        <button className="btn primary" type="submit" disabled={!name.trim() || Boolean(busy)}>
          {busy === 'signin' ? 'Signing In…' : 'Sign In'}
        </button>
        <button className="btn" type="button" disabled={!name.trim() || Boolean(busy)} onClick={() => go('create')}>
          {busy === 'create' ? 'Creating…' : 'Create Account'}
        </button>
      </div>
      <ul className="account-notes t-footnote muted">
        <li>Names use letters, numbers, - and _ (3 to 32).</li>
        <li>
          <b>Without a password, anyone who knows your name can open, change or delete your boards.</b> You can add one later.
        </li>
        <li>Boards in an account are kept on the PARVIS server. Keep confidential designs on this device only, signed out.</li>
      </ul>
    </form>
  )
}

function PasswordForm({ has, onDone }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const save = async (value) => {
    setErr(null)
    if (value && value.length < MIN_PASSWORD) return setErr(`Use at least ${MIN_PASSWORD} characters.`)
    setBusy(true)
    try {
      await setPassword(value, current)
      onDone(value ? (has ? 'Password changed. Other devices were signed out.' : 'Password added. Other devices were signed out.') : 'Password removed.')
    } catch (e) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="account-form"
      onSubmit={(e) => {
        e.preventDefault()
        save(next)
      }}
    >
      {has && <Field label="Current password" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />}
      <Field label={has ? 'New password' : 'Password'} type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" placeholder={`At least ${MIN_PASSWORD} characters`} />
      {err && (
        <p className="err-text" role="alert">
          {err}
        </p>
      )}
      <div className="account-actions">
        <button className="btn primary" type="submit" disabled={busy || !next || (has && !current)}>
          {has ? 'Change Password' : 'Add Password'}
        </button>
        {has && (
          <button className="btn plain danger" type="button" disabled={busy || !current} onClick={() => save('')}>
            Remove Password
          </button>
        )}
        <button className="btn plain" type="button" onClick={() => onDone(null)}>
          Cancel
        </button>
      </div>
    </form>
  )
}

function SignedIn({ onClose }) {
  const s = useStore(session)
  const c = useStore(cloud)
  const [pw, setPw] = useState(false)
  const [note, setNote] = useState(null)
  const [keepHere, setKeepHere] = useState(false)
  const [busy, setBusy] = useState(false)
  const out = async () => {
    setBusy(true)
    const { kept } = await signOut({ keepHere })
    setBusy(false)
    if (kept.length) setNote(`Signed out. ${kept.join(', ')} couldn’t be saved to your account, so ${kept.length > 1 ? 'they stay' : 'it stays'} on this device.`)
    else onClose()
  }
  return (
    <div className="account-form">
      <div>
        <div className="t-title2">{s.name}</div>
        <div className="t-subhead muted">
          {c.boards.length} board{c.boards.length === 1 ? '' : 's'} in your account · {s.hasPassword ? 'password set' : 'no password'}
        </div>
      </div>
      <p className="t-subhead">{syncLine(c)}</p>
      {!s.hasPassword && !pw && <p className="t-footnote muted">Without a password, anyone who knows your name can open, change or delete your boards.</p>}
      {note && <p className="t-subhead">{note}</p>}
      {pw ? (
        <PasswordForm
          has={s.hasPassword}
          onDone={(msg) => {
            setPw(false)
            setNote(msg)
          }}
        />
      ) : (
        <div className="account-actions">
          <button className="btn" onClick={() => setPw(true)}>
            {s.hasPassword ? 'Change Password' : 'Add a Password'}
          </button>
          <button className="btn plain" onClick={() => refreshCloud()}>
            Refresh
          </button>
        </div>
      )}
      <div className="account-signout">
        <label className="check-line">
          <input type="checkbox" checked={keepHere} onChange={(e) => setKeepHere(e.target.checked)} />
          <span>Keep my boards on this device after signing out</span>
        </label>
        <button className="btn" disabled={busy} onClick={out}>
          {busy ? 'Signing Out…' : 'Sign Out'}
        </button>
        <p className="t-footnote muted">{keepHere ? 'Your boards stay here and in your account.' : 'Your boards stay in your account and are removed from this device, for shared computers.'}</p>
      </div>
    </div>
  )
}

export function AccountSheet({ open, onClose }) {
  const s = useStore(session)
  useEffect(() => {
    if (!open) return
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="scrim" onClick={onClose}>
      <div className="sheet account-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Your account">
        <div className="card-row" style={{ alignItems: 'flex-start' }}>
          <div className="t-footnote muted" style={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.02em' }}>
            Your Account
          </div>
          <span className="spacer" />
          <button className="btn sm plain" onClick={onClose}>
            Done
          </button>
        </div>
        {s.token ? <SignedIn onClose={onClose} /> : <SignInForm onDone={onClose} />}
      </div>
    </div>
  )
}
