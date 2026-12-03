import { ACCOUNTS_URL } from '../../config/ai.js'
import { createStore, uid } from '../store.js'
import { workspace, project, saveProject, readProject, deleteProject, projectSummary, onProjectSaved, onProjectDeleted } from '../../state/projects.js'
import { toast } from '../../state/ui.js'

// Accounts: a user's boards are kept on the server (server/accounts.mjs), so they can open them
// on any computer or phone. A password is optional.
//
// Boards still live on the device too (IndexedDB), and the app works the same offline. While
// signed in, every board made here and every board saved to the account is uploaded a moment
// after each change; boards in the account but not on this device are listed and downloaded
// when opened. A board changed on two devices at once is never lost: the other device's copy
// is kept as "… (this device)".

export const ACCOUNTS_ON = Boolean(ACCOUNTS_URL)

/** Who is signed in on this device. `since`: boards made after this join the account by themselves. */
export const session = createStore({ key: 'account', initial: { name: null, token: null, hasPassword: false, since: 0 } })

/** Boards on this device that belong to an account: { [id]: { account, at } }, `at` = the version in the account. */
export const synced = createStore({ key: 'account-sync', initial: {} })

/** The account's board list and how syncing is going. status: off, signed-out, loading, ok, offline, unavailable, error. */
export const cloud = createStore({ key: null, storage: null, initial: { status: ACCOUNTS_ON ? 'signed-out' : 'off', boards: [], error: null, saving: [], at: 0 } })

export class AccountError extends Error {
  constructor(code, message, status = 0, extra = null) {
    super(message)
    this.code = code
    this.status = status
    this.extra = extra
  }
}

const keyOf = (name) => String(name ?? '').trim().toLowerCase()
export const signedIn = () => Boolean(session.get().token)
const me = () => keyOf(session.get().name)

let fetchImpl = (...a) => globalThis.fetch(...a)
/** Tests swap the network. */
export function setAccountFetch(fn) {
  fetchImpl = fn ?? ((...a) => globalThis.fetch(...a))
}

// ---------------- the server ----------------

async function gzipped(text) {
  if (typeof CompressionStream === 'undefined') return null
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
    return await new Response(stream).blob()
  } catch {
    return null
  }
}

/** One call to the accounts server. Throws AccountError (code offline, unavailable, signed-out, or the server's). */
export async function api(path, { method = 'GET', json, auth = true, timeoutMs = 30000 } = {}) {
  if (!ACCOUNTS_ON) throw new AccountError('off', 'Accounts are not set up for this app.')
  const headers = {}
  let body
  if (auth) headers.Authorization = `Bearer ${session.get().token}`
  if (json !== undefined) {
    const text = JSON.stringify(json)
    const gz = text.length > 4096 ? await gzipped(text) : null
    headers['Content-Type'] = 'application/json'
    if (gz) headers['Content-Encoding'] = 'gzip'
    body = gz ?? text
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res
  try {
    res = await fetchImpl(`${ACCOUNTS_URL}${path}`, { method, headers, body, signal: ctrl.signal, cache: 'no-store' })
  } catch {
    // A server without the accounts route answers without CORS headers, which the browser
    // reports exactly like a network failure, so both are named.
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    throw new AccountError('offline', ctrl.signal.aborted ? 'The server took too long to answer.' : offline ? 'You’re offline.' : 'Can’t reach the accounts server. It may not be set up yet, or the connection dropped.')
  } finally {
    clearTimeout(timer)
  }
  if (res.status === 204) return null
  let out = null
  try {
    out = await res.json()
  } catch {
    out = null
  }
  if (res.ok) return out
  // A 404 without the server's own answer: the accounts route isn't on the server yet.
  if (res.status === 404 && !out?.error) throw new AccountError('unavailable', 'Accounts aren’t available on the server yet.', 404)
  const { error, message, ...extra } = out ?? {}
  if (res.status === 401 && error === 'signed-out' && auth) lostSession()
  throw new AccountError(error ?? 'error', message ?? `The server answered ${res.status}.`, res.status, extra)
}

/** The token stopped working (signed out elsewhere, password changed): keep the name, ask to sign in again. */
function lostSession() {
  session.set((s) => ({ ...s, token: null }))
  cloud.set((c) => ({ ...c, status: 'signed-out', boards: [], error: 'You were signed out. Sign in again to keep saving to your account.' }))
}

// ---------------- signing in and out ----------------

async function begin(path, name, password) {
  const res = await api(path, { method: 'POST', json: { name: String(name ?? '').trim(), password: password || undefined }, auth: false })
  session.set({ name: res.name, token: res.token, hasPassword: res.hasPassword, since: Date.now() })
  cloud.set((c) => ({ ...c, status: 'loading', error: null }))
  await refreshCloud()
  return res
}

export const signIn = (name, password) => begin('/signin', name, password)
export const createAccount = (name, password) => begin('/register', name, password)

/** The boards on this device that belong to the signed-in account. */
const mine = () =>
  Object.entries(synced.get())
    .filter(([, v]) => v.account === me() && !v.deleted)
    .map(([id]) => id)

/**
 * Sign out. Boards already in the account are removed from this device unless `keepHere`;
 * any whose latest changes couldn't be uploaded stay here. Returns { kept } (their names).
 */
export async function signOut({ keepHere = false } = {}) {
  await syncNow().catch(() => {})
  const kept = []
  const list = workspace.get().projects
  for (const id of mine()) {
    const s = list.find((x) => x.id === id)
    if (!s) continue
    if (s.updatedAt > (synced.get()[id]?.at ?? 0)) kept.push(s.name)
    else if (!keepHere) await deleteProject(id, { localOnly: true })
  }
  if (!keepHere)
    synced.set((m) => Object.fromEntries(Object.entries(m).filter(([id, v]) => v.account !== me() || workspace.get().projects.some((x) => x.id === id))))
  await api('/signout', { method: 'POST' }).catch(() => {})
  session.set({ name: session.get().name, token: null, hasPassword: false, since: 0 })
  cloud.set({ status: 'signed-out', boards: [], error: null, saving: [], at: 0 })
  return { kept }
}

/** Add, change (with the current one) or remove (next = '') the password. */
export async function setPassword(next, current) {
  const res = await api('/password', { method: 'POST', json: { password: next || null, current: current || undefined } })
  session.set((s) => ({ ...s, hasPassword: res.hasPassword }))
  return res
}

// ---------------- the account's boards ----------------

/** Fetch the account's board list, then upload anything changed here since. */
export async function refreshCloud() {
  if (!ACCOUNTS_ON || !signedIn()) return
  cloud.set((c) => ({ ...c, status: c.boards.length ? c.status : 'loading' }))
  try {
    const { boards } = await api('/boards')
    cloud.set((c) => ({ ...c, status: 'ok', boards: Array.isArray(boards) ? boards : [], error: null, at: Date.now() }))
  } catch (e) {
    if (e.code !== 'signed-out') cloud.set((c) => ({ ...c, status: ['offline', 'unavailable'].includes(e.code) ? e.code : 'error', error: e.message }))
    return
  }
  await syncNow().catch(() => {})
}

const remote = (id) => cloud.get().boards.find((b) => b.id === id) ?? null

/** Boards in the account that aren't on this device. */
export function accountOnly(boards = cloud.get().boards, local = workspace.get().projects) {
  const here = new Set(local.map((p) => p.id))
  return boards.filter((b) => !here.has(b.id) && !synced.get()[b.id]?.deleted)
}

/** Local boards (not the demo) that aren't in any account: offered for saving after signing in. */
export function deviceOnly(local = workspace.get().projects) {
  const map = synced.get()
  return local.filter((p) => !p.demo && !map[p.id])
}

/** Where a board on this device stands: account (saved), saving, waiting (changed, not uploaded yet), device, other (another account's). */
export function boardState(id, updatedAt) {
  const s = synced.get()[id]
  if (!s) return 'device'
  if (s.account !== me()) return 'other'
  if (cloud.get().saving.includes(id)) return 'saving'
  return updatedAt > (s.at ?? 0) ? 'waiting' : 'account'
}

const mark = (id, v) => synced.set((m) => ({ ...m, [id]: { ...m[id], ...v } }))
const unmark = (id) =>
  synced.set((m) => {
    const { [id]: _gone, ...rest } = m
    return rest
  })

/** Download a board from the account to this device. */
export async function downloadBoard(id) {
  const p = await api(`/boards/${encodeURIComponent(id)}`)
  if (!p || p.id !== id) throw new AccountError('bad-board', 'The board from your account could not be read.')
  mark(id, { account: me(), at: p.updatedAt, deleted: undefined })
  await saveProject(p)
  // Open right now: show the account's version (the store would otherwise save the old one back).
  if (project.get()?.id === id) project.set(p)
  return p
}

/**
 * Before a board opens: if the account has a newer copy, download it. Changes made here that
 * never reached the account are kept as a separate board first. Never throws: offline, the
 * copy on this device opens.
 */
export async function freshest(id) {
  if (!signedIn()) return null
  if (!cloud.get().at) await refreshCloud().catch(() => {})
  const r = remote(id)
  const local = workspace.get().projects.find((x) => x.id === id)
  if (!r || (local && r.updatedAt <= local.updatedAt)) return null
  try {
    if (local && local.updatedAt > (synced.get()[id]?.at ?? 0)) await keepCopy(id)
    return await downloadBoard(id)
  } catch {
    return null
  }
}

/** Save this device's version of a board as a new board, "… (this device)". */
async function keepCopy(id) {
  const p = await readProject(id)
  if (!p) return null
  const t = Date.now()
  const copy = { ...p, id: `p_${uid()}`, name: `${p.name} (this device)`, createdAt: t, updatedAt: t, demo: undefined }
  mark(copy.id, { account: me(), at: 0 })
  await saveProject(copy)
  return copy
}

/** Put local boards into the account (the ones made before signing in). */
export async function saveToAccount(ids) {
  for (const id of ids) mark(id, { account: me(), at: 0 })
  await syncNow()
}

// ---------------- uploading ----------------

const timers = new Map()
let running = null

function schedule(id, delay = 2000) {
  clearTimeout(timers.get(id))
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id)
      syncNow().catch(() => {})
    }, delay),
  )
}

async function upload(id) {
  const p = await readProject(id)
  if (!p) return
  const at = synced.get()[id]?.at ?? 0
  if (p.updatedAt <= at) return
  cloud.set((c) => ({ ...c, saving: [...new Set([...c.saving, id])] }))
  try {
    const { summary } = await api(`/boards/${encodeURIComponent(id)}`, { method: 'PUT', json: { summary: projectSummary(p), project: p }, timeoutMs: 120000 })
    mark(id, { at: p.updatedAt })
    cloud.set((c) => ({ ...c, status: 'ok', error: null, boards: [summary, ...c.boards.filter((b) => b.id !== id)] }))
  } catch (e) {
    if (e.code === 'newer') {
      // Changed on another device too: keep this device's version as its own board, take the account's.
      const copy = await keepCopy(id)
      await downloadBoard(id)
      toast(`“${p.name}” was changed on another device. Your changes here are in “${copy?.name ?? p.name}”.`, 8000)
      return
    }
    throw e
  } finally {
    cloud.set((c) => ({ ...c, saving: c.saving.filter((x) => x !== id) }))
  }
}

async function removeRemote(id) {
  await api(`/boards/${encodeURIComponent(id)}`, { method: 'DELETE' })
  unmark(id)
  cloud.set((c) => ({ ...c, boards: c.boards.filter((b) => b.id !== id) }))
}

/** Upload every change and delete every board waiting to go. One run at a time. */
export function syncNow() {
  if (!signedIn() || !ACCOUNTS_ON) return Promise.resolve()
  if (running) return running.catch(() => {}).then(() => syncNow())
  const run = (async () => {
    try {
      const list = workspace.get().projects
      for (const [id, v] of Object.entries(synced.get())) {
        if (v.account !== me()) continue
        if (v.deleted) await removeRemote(id)
        else if ((list.find((x) => x.id === id)?.updatedAt ?? 0) > (v.at ?? 0)) await upload(id)
      }
    } catch (e) {
      if (e.code !== 'signed-out') cloud.set((c) => ({ ...c, status: ['offline', 'unavailable'].includes(e.code) ? e.code : 'error', error: e.message }))
      throw e
    }
  })()
  // Cleared by identity: a run with nothing to do finishes before it could be stored.
  running = run
  const clear = () => {
    if (running === run) running = null
  }
  run.then(clear, clear)
  return run
}

/** Delete a board that is only in the account (not on this device). */
export async function deleteFromAccount(id) {
  mark(id, { account: me(), deleted: true })
  cloud.set((c) => ({ ...c, boards: c.boards.filter((b) => b.id !== id) }))
  await syncNow().catch(() => {})
}

// ---------------- following the device's saves ----------------

let started = false
/** Start following saves and deletes (once). */
export function startAccountSync() {
  if (started || !ACCOUNTS_ON) return
  started = true
  onProjectSaved((p) => {
    if (!signedIn()) return
    const s = synced.get()[p.id]
    // Boards made while signed in belong to the account.
    if (!s && !p.demo && p.createdAt >= session.get().since) mark(p.id, { account: me(), at: 0 })
    const now = synced.get()[p.id]
    if (now?.account === me() && p.updatedAt > (now.at ?? 0)) schedule(p.id)
  })
  onProjectDeleted((id, { localOnly }) => {
    const s = synced.get()[id]
    if (!s || localOnly) return
    // Deleted while signed out, or another account's copy: only this device's copy goes.
    if (!signedIn() || s.account !== me()) return unmark(id)
    mark(id, { deleted: true })
    cloud.set((c) => ({ ...c, boards: c.boards.filter((b) => b.id !== id) }))
    syncNow().catch(() => {})
  })
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => refreshCloud())
    window.addEventListener('focus', () => {
      if (Date.now() - cloud.get().at > 60000) refreshCloud()
    })
  }
  if (signedIn()) refreshCloud()
}
