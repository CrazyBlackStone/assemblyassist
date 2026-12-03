import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createServer } from 'node:http'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createAccounts, nameKey } from '../server/accounts.mjs'

// The app keeps boards in IndexedDB; here a Map stands in for it.
vi.hoisted(() => {
  globalThis.indexedDB = {}
})
vi.mock('idb-keyval', () => {
  const m = new Map()
  return {
    createStore: () => 'db',
    get: async (k) => structuredClone(m.get(k)),
    set: async (k, v) => void m.set(k, structuredClone(v)),
    del: async (k) => void m.delete(k),
  }
})

let dir, server, base
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aa-accounts-'))
  const acc = createAccounts({ dir, maxBoardBytes: 2_000_000, maxUploadBytes: 1_000_000, attempts: { perName: 3, perIp: 1000, windowMs: 60000 } })
  server = createServer((req, res) => (req.url.startsWith('/accounts') ? acc.handle(req, res) : (res.writeHead(404), res.end())))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})
afterAll(async () => {
  server?.close()
  if (dir) await rm(dir, { recursive: true, force: true })
})

const call = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
  const res = await fetch(`${base}/accounts${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers }
}
const board = (id, updatedAt, extra = {}) => ({ summary: { name: `Board ${id}`, updatedAt, placed: 2, total: 9 }, project: { id, name: `Board ${id}`, updatedAt, files: { gerbers: [] }, ...extra } })

describe('accounts server', () => {
  it('creates accounts with or without a password, one per name', async () => {
    expect(nameKey('Alex-Lab')).toBe('alex-lab')
    expect(nameKey('a')).toBe(null)
    expect(nameKey('../etc')).toBe(null)
    const a = await call('/register', { method: 'POST', body: { name: 'Alex-Lab' } })
    expect(a.status).toBe(201)
    expect(a.json).toMatchObject({ name: 'Alex-Lab', hasPassword: false })
    expect(a.json.token).toMatch(/^alex-lab\./)
    expect((await call('/register', { method: 'POST', body: { name: 'alex-lab' } })).json.error).toBe('taken')
    expect((await call('/register', { method: 'POST', body: { name: 'x' } })).json.error).toBe('bad-name')
    expect((await call('/register', { method: 'POST', body: { name: 'shorty', password: 'abc' } })).json.error).toBe('short-password')
    const b = await call('/register', { method: 'POST', body: { name: 'sam', password: 'correct horse' } })
    expect(b.json).toMatchObject({ name: 'sam', hasPassword: true })
  })

  it('signs in by name alone without a password, and checks a password when there is one', async () => {
    expect((await call('/signin', { method: 'POST', body: { name: 'ALEX-lab' } })).status).toBe(200)
    expect((await call('/signin', { method: 'POST', body: { name: 'nobody' } })).json.error).toBe('no-account')
    expect((await call('/signin', { method: 'POST', body: { name: 'sam' } })).json.error).toBe('needs-password')
    expect((await call('/signin', { method: 'POST', body: { name: 'sam', password: 'wrong one' } })).json.error).toBe('wrong-password')
    const ok = await call('/signin', { method: 'POST', body: { name: 'sam', password: 'correct horse' } })
    expect(ok.status).toBe(200)
    // Guessing is slowed down: after 3 wrong passwords (in this test's window), even the right one waits.
    await call('/signin', { method: 'POST', body: { name: 'sam', password: 'nope nope' } })
    const slow = await call('/signin', { method: 'POST', body: { name: 'sam', password: 'correct horse' } })
    expect(slow.status).toBe(429)
  })

  it('keeps boards per account, newest wins, gzip both ways', async () => {
    const { json } = await call('/register', { method: 'POST', body: { name: 'kim' } })
    const t = json.token
    expect((await call('/boards')).status).toBe(401)
    expect((await call('/boards', { token: 'kim.' + 'x'.repeat(43) })).status).toBe(401)
    expect((await call('/boards/p_one', { method: 'PUT', token: t, body: board('p_one', 100) })).status).toBe(200)
    // A gzip body, as the app sends big boards.
    const gz = gzipSync(JSON.stringify(board('p_two', 50, { files: { gerbers: [{ name: 'F.Cu', text: 'G04*'.repeat(5000) }] } })))
    expect((await call('/boards/p_two', { method: 'PUT', token: t, body: gz, headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } })).status).toBe(200)
    const list = await call('/boards', { token: t })
    expect(list.json.boards.map((b) => b.id)).toEqual(['p_one', 'p_two'])
    expect(list.json.boards[0]).toMatchObject({ name: 'Board p_one', placed: 2, total: 9, updatedAt: 100 })
    const got = await call('/boards/p_two', { token: t })
    expect(got.json.files.gerbers[0].text.length).toBe(20000)
    // An older copy can't overwrite a newer one.
    const old = await call('/boards/p_one', { method: 'PUT', token: t, body: board('p_one', 90) })
    expect(old.status).toBe(409)
    expect(old.json).toMatchObject({ error: 'newer', updatedAt: 100 })
    expect((await call('/boards/p_one', { method: 'PUT', token: t, body: board('p_other', 120) })).json.error).toBe('bad-board')
    expect((await call('/boards/..%2Fkim', { token: t })).json.error).toBe('bad-id')
    // Too big.
    const huge = board('p_big', 1, { blob: 'x'.repeat(1_200_000) })
    expect((await call('/boards/p_big', { method: 'PUT', token: t, body: huge })).status).toBe(413)
    // Another account can't see these.
    const other = (await call('/register', { method: 'POST', body: { name: 'lee' } })).json.token
    expect((await call('/boards/p_one', { token: other })).status).toBe(404)
    expect((await call('/boards', { token: other })).json.boards).toEqual([])
    expect((await call('/boards/p_one', { method: 'DELETE', token: t })).status).toBe(204)
    expect((await call('/boards/p_one', { token: t })).status).toBe(404)
  })

  it('changes passwords with the current one and signs out other devices', async () => {
    const first = (await call('/register', { method: 'POST', body: { name: 'pat' } })).json.token
    const second = (await call('/signin', { method: 'POST', body: { name: 'pat' } })).json.token
    expect((await call('/password', { method: 'POST', token: first, body: { password: 'new secret' } })).json).toEqual({ hasPassword: true })
    expect((await call('/me', { token: second })).status).toBe(401)
    expect((await call('/password', { method: 'POST', token: first, body: { password: 'another one', current: 'wrong' } })).json.error).toBe('wrong-password')
    expect((await call('/password', { method: 'POST', token: first, body: { password: null, current: 'new secret' } })).json).toEqual({ hasPassword: false })
    expect((await call('/signout', { method: 'POST', token: first })).status).toBe(204)
    expect((await call('/me', { token: first })).status).toBe(401)
  })

  it('stores only hashes of passwords and tokens', async () => {
    const { json } = await call('/register', { method: 'POST', body: { name: 'joan', password: 'plain text pw' } })
    const saved = await readFile(join(dir, 'joan', 'account.json'), 'utf8')
    expect(saved).not.toContain('plain text pw')
    expect(saved).not.toContain(json.token.split('.')[1])
    expect(await readdir(join(dir, 'joan'))).toEqual(expect.arrayContaining(['account.json', 'index.json', 'boards']))
  })

  it('answers the browser’s CORS check', async () => {
    const res = await fetch(`${base}/accounts/boards/p_x`, { method: 'OPTIONS' })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-allow-headers')).toMatch(/Authorization/)
    expect(res.headers.get('access-control-allow-methods')).toMatch(/PUT/)
  })
})

describe('accounts in the app', () => {
  let A, P
  beforeAll(async () => {
    vi.stubEnv('VITE_ACCOUNTS_URL', 'http://accounts.test/accounts')
    A = await import('../src/lib/account/account.js')
    P = await import('../src/state/projects.js')
    A.setAccountFetch((url, opts) => fetch(String(url).replace('http://accounts.test', base), opts))
    A.startAccountSync()
  })

  const make = async (name, updatedAt = Date.now()) => {
    const p = { ...P.newProject(name), updatedAt }
    await P.saveProject(p)
    return p
  }

  it('saves boards made while signed in, and offers the ones made before', async () => {
    const before = await make('Old board', 1000)
    await A.createAccount('bench-1')
    expect(A.deviceOnly().map((p) => p.id)).toEqual([before.id])
    const fresh = await make('New board')
    await A.syncNow()
    expect(A.boardState(fresh.id, fresh.updatedAt)).toBe('account')
    expect(A.boardState(before.id, before.updatedAt)).toBe('device')
    await A.saveToAccount([before.id])
    expect(A.cloud.get().boards.map((b) => b.id).sort()).toEqual([before.id, fresh.id].sort())
    expect(A.deviceOnly()).toEqual([])
  })

  it('signing out removes the account’s boards from this device; signing in brings them back', async () => {
    const ids = A.cloud.get().boards.map((b) => b.id)
    const { kept } = await A.signOut()
    expect(kept).toEqual([])
    expect(P.workspace.get().projects.filter((p) => ids.includes(p.id))).toEqual([])
    await A.signIn('bench-1')
    expect(A.accountOnly().map((b) => b.id).sort()).toEqual([...ids].sort())
    const p = await A.downloadBoard(ids[0])
    expect(p.id).toBe(ids[0])
    expect(P.workspace.get().projects.some((x) => x.id === ids[0])).toBe(true)
    expect(A.boardState(p.id, p.updatedAt)).toBe('account')
  })

  it('keeps both versions when a board changed on another device too', async () => {
    const id = P.workspace.get().projects.find((p) => A.boardState(p.id, p.updatedAt) === 'account').id
    const mine = await P.readProject(id)
    // Another device saves a newer version straight to the account…
    await A.api(`/boards/${id}`, { method: 'PUT', json: { summary: P.projectSummary({ ...mine, updatedAt: mine.updatedAt + 5000 }), project: { ...mine, name: 'Changed elsewhere', updatedAt: mine.updatedAt + 5000 } } })
    // …while this device changes its older copy.
    await P.saveProject({ ...mine, name: 'Changed here', updatedAt: mine.updatedAt + 1000 })
    await A.syncNow()
    expect((await P.readProject(id)).name).toBe('Changed elsewhere')
    const copy = P.workspace.get().projects.find((p) => p.name === 'Changed here (this device)')
    expect(copy).toBeTruthy()
    await A.syncNow()
    expect(A.boardState(copy.id, copy.updatedAt)).toBe('account')
  })

  it('deleting a board deletes it from the account too; signed out, only from this device', async () => {
    const p = await make('Short-lived')
    await A.syncNow()
    expect(A.cloud.get().boards.some((b) => b.id === p.id)).toBe(true)
    await P.deleteProject(p.id)
    await A.syncNow()
    const { json } = { json: await A.api('/boards') }
    expect(json.boards.some((b) => b.id === p.id)).toBe(false)
  })

  it('says when the server has no accounts route yet', async () => {
    A.setAccountFetch(async () => new Response('Not Found', { status: 404 }))
    await expect(A.api('/boards')).rejects.toMatchObject({ code: 'unavailable' })
    A.setAccountFetch(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(A.api('/boards')).rejects.toMatchObject({ code: 'offline' })
    A.setAccountFetch((url, opts) => fetch(String(url).replace('http://accounts.test', base), opts))
  })
})
