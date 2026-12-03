// Accounts: each user's boards kept on the server, so they can open them from any computer or
// phone. A password is optional. Without one, the name alone opens the account (the app says so).
//
//   POST   /accounts/register        { name, password? }      → 201 { token, name, hasPassword }
//   POST   /accounts/signin          { name, password? }      → 200 { token, name, hasPassword }
//   POST   /accounts/signout                                   → 204 (this device's token ends)
//   GET    /accounts/me                                        → { name, hasPassword, boards, bytes, limits }
//   POST   /accounts/password        { password|null, current? } → { hasPassword }
//   GET    /accounts/boards                                    → { boards: [summary] }
//   GET    /accounts/boards/:id                                → the board (JSON, gzip on the wire)
//   PUT    /accounts/boards/:id      { summary, project }      → { summary }   (gzip body allowed)
//   DELETE /accounts/boards/:id                                → 204
//
// Everything except register and signin needs "Authorization: Bearer <token>". A token is the
// account's folder name, a dot and 32 random bytes; the server keeps only its SHA-256 hash, and it
// expires after 180 days unused. Passwords are kept as scrypt
// hashes. Files live under one folder per account:
//   <dir>/<name>/account.json   name, password hash, token hashes
//   <dir>/<name>/index.json     board summaries
//   <dir>/<name>/boards/<id>.json.gz
//
// Node 18 or later, no packages.

import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { gzip as gzipCb, gunzip as gunzipCb } from 'node:zlib'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCb)
const gzip = promisify(gzipCb)
const gunzip = promisify(gunzipCb)

export const NAME_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/
export const BOARD_ID_RE = /^p_[A-Za-z0-9_-]{1,64}$/
export const MIN_PASSWORD = 8
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const DAY = 86400000

/** The folder key for a display name, or null when the name isn't allowed. */
export function nameKey(name) {
  const k = String(name ?? '').trim().toLowerCase()
  return NAME_RE.test(k) ? k : null
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex')

async function hashPassword(password) {
  const salt = randomBytes(16)
  const hash = await scrypt(password, salt, 32, SCRYPT)
  return { salt: salt.toString('base64'), hash: hash.toString('base64'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }
}

async function passwordMatches(password, stored) {
  if (!stored) return false
  const want = Buffer.from(stored.hash, 'base64')
  const got = await scrypt(String(password ?? ''), Buffer.from(stored.salt, 'base64'), want.length, { N: stored.N, r: stored.r, p: stored.p, maxmem: SCRYPT.maxmem })
  return got.length === want.length && timingSafeEqual(got, want)
}

class HttpError extends Error {
  constructor(status, code, message, extra = null) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** What the server keeps about a board for the list: small, and checked. */
export function cleanSummary(s, id, bytes) {
  return {
    id,
    name: str(s?.name, 200) || 'Untitled board',
    createdAt: num(s?.createdAt),
    updatedAt: num(s?.updatedAt),
    placed: Math.max(0, Math.floor(num(s?.placed))),
    total: Math.max(0, Math.floor(num(s?.total))),
    bytes,
  }
}

export function createAccounts({
  dir = process.env.AA_ACCOUNTS_DIR || '/var/lib/aa-server/accounts',
  now = () => Date.now(),
  maxBoardBytes = 40 * 1024 * 1024, // one board, as JSON
  maxUploadBytes = 25 * 1024 * 1024, // one request body, as sent
  maxBoards = 200,
  maxAccountBytes = 500 * 1024 * 1024, // all boards, compressed
  tokenDays = 180,
  maxTokens = 20,
  attempts = { perName: 10, perIp: 40, windowMs: 15 * 60000 },
} = {}) {
  // ---------------- storage ----------------

  const home = (key) => join(dir, key)
  const readJson = async (file, fallback) => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'))
    } catch (e) {
      if (e.code === 'ENOENT') return fallback
      throw e
    }
  }
  const writeJson = async (file, value) => {
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
    await fs.writeFile(tmp, JSON.stringify(value))
    await fs.rename(tmp, file)
  }

  // One change at a time per account, so two requests can't both read-modify-write.
  const queues = new Map()
  const serial = (key, fn) => {
    const prev = queues.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => {})
    queues.set(key, tail)
    tail.then(() => queues.get(key) === tail && queues.delete(key))
    return run
  }

  const account = (key) => readJson(join(home(key), 'account.json'), null)
  const saveAccount = (key, a) => writeJson(join(home(key), 'account.json'), a)
  const index = async (key) => (await readJson(join(home(key), 'index.json'), null)) ?? { boards: {} }
  const saveIndex = (key, ix) => writeJson(join(home(key), 'index.json'), ix)
  const boardFile = (key, id) => join(home(key), 'boards', `${id}.json.gz`)

  // ---------------- sign-in limits ----------------

  const tries = new Map() // "name:x" / "ip:x" → [timestamps of failures or attempts]
  const recent = (k) => {
    const t = now()
    const list = (tries.get(k) ?? []).filter((x) => t - x < attempts.windowMs)
    if (list.length) tries.set(k, list)
    else tries.delete(k)
    return list
  }
  const note = (k) => tries.set(k, [...recent(k), now()])
  const limited = (key, ip) => recent(`name:${key}`).length >= attempts.perName || recent(`ip:${ip}`).length >= attempts.perIp

  // ---------------- tokens ----------------

  async function issueToken(key, a) {
    const token = `${key}.${randomBytes(32).toString('base64url')}`
    const t = now()
    const live = (a.tokens ?? []).filter((x) => t - x.lastUsed < tokenDays * DAY)
    a.tokens = [...live, { hash: sha256(token), created: t, lastUsed: t }].slice(-maxTokens)
    await saveAccount(key, a)
    return token
  }

  /** The account a request's token belongs to: { key, a, tokenHash }. */
  async function authed(req) {
    const m = /^Bearer\s+(([a-z0-9][a-z0-9_-]{2,31})\.[A-Za-z0-9_-]{40,60})$/.exec(req.headers.authorization ?? '')
    if (!m) throw new HttpError(401, 'signed-out', 'Sign in first.')
    const k = m[2]
    const a = await account(k)
    const h = sha256(m[1])
    const tok = a?.tokens?.find((x) => x.hash === h)
    if (!tok || now() - tok.lastUsed > tokenDays * DAY) throw new HttpError(401, 'signed-out', 'Signed out. Sign in again.')
    if (now() - tok.lastUsed > DAY)
      await serial(k, async () => {
        const fresh = await account(k)
        const t = fresh?.tokens?.find((x) => x.hash === h)
        if (!t) return
        t.lastUsed = now()
        await saveAccount(k, fresh)
      }).catch(() => {})
    return { key: k, a, tokenHash: h }
  }

  // ---------------- request helpers ----------------

  async function body(req, limit) {
    const chunks = []
    let size = 0
    for await (const c of req) {
      size += c.length
      if (size > limit) throw new HttpError(413, 'too-big', 'This board is too big to save.')
      chunks.push(c)
    }
    let buf = Buffer.concat(chunks)
    if (/gzip/i.test(req.headers['content-encoding'] ?? '')) {
      try {
        buf = await gunzip(buf, { maxOutputLength: maxBoardBytes })
      } catch (e) {
        if (e.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|too large/i.test(e.message)) throw new HttpError(413, 'too-big', 'This board is too big to save.')
        throw new HttpError(400, 'bad-body', 'The board could not be read.')
      }
    }
    if (buf.length > maxBoardBytes) throw new HttpError(413, 'too-big', 'This board is too big to save.')
    try {
      return { json: JSON.parse(buf.toString('utf8') || 'null') }
    } catch {
      throw new HttpError(400, 'bad-body', 'The request could not be read.')
    }
  }

  const ipOf = (req) => String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || '?'

  // ---------------- routes ----------------

  async function register(req) {
    const { json } = await body(req, 64 * 1024)
    const key = nameKey(json?.name)
    if (!key) throw new HttpError(400, 'bad-name', 'Use 3 to 32 letters, numbers, - or _, starting with a letter or number.')
    const password = json?.password ? String(json.password) : ''
    if (password && password.length < MIN_PASSWORD) throw new HttpError(400, 'short-password', `Use at least ${MIN_PASSWORD} characters, or no password.`)
    if (password.length > 200) throw new HttpError(400, 'long-password', 'That password is too long.')
    const ip = ipOf(req)
    if (recent(`ip:${ip}`).length >= attempts.perIp) throw new HttpError(429, 'slow-down', 'Too many tries. Wait a few minutes.')
    note(`ip:${ip}`)
    return serial(key, async () => {
      if (await account(key)) throw new HttpError(409, 'taken', 'That name is taken. Sign in, or pick another name.')
      await fs.mkdir(join(home(key), 'boards'), { recursive: true })
      const a = { name: String(json.name).trim(), created: now(), password: password ? await hashPassword(password) : null, tokens: [] }
      const token = await issueToken(key, a)
      await saveIndex(key, { boards: {} })
      return [201, { token, name: a.name, hasPassword: Boolean(a.password) }]
    })
  }

  async function signin(req) {
    const { json } = await body(req, 64 * 1024)
    const key = nameKey(json?.name)
    if (!key) throw new HttpError(400, 'bad-name', 'Use 3 to 32 letters, numbers, - or _.')
    const ip = ipOf(req)
    if (limited(key, ip)) throw new HttpError(429, 'slow-down', 'Too many tries. Wait a few minutes.')
    return serial(key, async () => {
      const a = await account(key)
      if (!a) {
        note(`ip:${ip}`)
        throw new HttpError(404, 'no-account', 'No account with that name. Create it?')
      }
      if (a.password && !(await passwordMatches(json?.password, a.password))) {
        note(`name:${key}`)
        note(`ip:${ip}`)
        throw new HttpError(401, json?.password ? 'wrong-password' : 'needs-password', json?.password ? 'Wrong password.' : 'This account has a password.')
      }
      const token = await issueToken(key, a)
      return [200, { token, name: a.name, hasPassword: Boolean(a.password) }]
    })
  }

  async function signout(req) {
    const { key, tokenHash } = await authed(req)
    await serial(key, async () => {
      const a = await account(key)
      a.tokens = (a.tokens ?? []).filter((x) => x.hash !== tokenHash)
      await saveAccount(key, a)
    })
    return [204, null]
  }

  async function me(req) {
    const { key, a } = await authed(req)
    const ix = await index(key)
    const boards = Object.values(ix.boards)
    return [200, { name: a.name, hasPassword: Boolean(a.password), boards: boards.length, bytes: boards.reduce((n, b) => n + (b.bytes ?? 0), 0), limits: { boards: maxBoards, bytes: maxAccountBytes } }]
  }

  async function password(req) {
    const { key, tokenHash } = await authed(req)
    const { json } = await body(req, 64 * 1024)
    const next = json?.password ? String(json.password) : ''
    if (next && next.length < MIN_PASSWORD) throw new HttpError(400, 'short-password', `Use at least ${MIN_PASSWORD} characters.`)
    if (next.length > 200) throw new HttpError(400, 'long-password', 'That password is too long.')
    return serial(key, async () => {
      const a = await account(key)
      if (a.password && !(await passwordMatches(json?.current, a.password))) {
        note(`name:${key}`)
        throw new HttpError(401, 'wrong-password', 'The current password is wrong.')
      }
      a.password = next ? await hashPassword(next) : null
      // A new password signs out every other device.
      a.tokens = (a.tokens ?? []).filter((x) => x.hash === tokenHash)
      await saveAccount(key, a)
      return [200, { hasPassword: Boolean(a.password) }]
    })
  }

  async function listBoards(req) {
    const { key } = await authed(req)
    const ix = await index(key)
    return [200, { boards: Object.values(ix.boards).sort((x, y) => y.updatedAt - x.updatedAt) }]
  }

  async function getBoard(req, id) {
    const { key } = await authed(req)
    const ix = await index(key)
    if (!ix.boards[id]) throw new HttpError(404, 'no-board', 'That board is not in this account.')
    const gz = await fs.readFile(boardFile(key, id)).catch((e) => {
      throw e.code === 'ENOENT' ? new HttpError(404, 'no-board', 'That board is not in this account.') : e
    })
    const head = { 'Content-Type': 'application/json' }
    if (/gzip/.test(req.headers['accept-encoding'] ?? '')) return [200, gz, { ...head, 'Content-Encoding': 'gzip' }]
    return [200, await gunzip(gz), head]
  }

  async function putBoard(req, id) {
    const { key } = await authed(req)
    const { json } = await body(req, maxUploadBytes)
    const p = json?.project
    if (!p || typeof p !== 'object' || p.id !== id) throw new HttpError(400, 'bad-board', 'The board could not be read.')
    const gz = await gzip(Buffer.from(JSON.stringify(p)))
    return serial(key, async () => {
      const ix = await index(key)
      const old = ix.boards[id]
      const summary = cleanSummary({ ...json.summary, updatedAt: num(p.updatedAt) }, id, gz.length)
      // Never let an older copy (a device that was offline) overwrite a newer one.
      if (old && old.updatedAt > summary.updatedAt) throw new HttpError(409, 'newer', 'Your account has a newer copy of this board.', { updatedAt: old.updatedAt })
      if (!old && Object.keys(ix.boards).length >= maxBoards) throw new HttpError(507, 'full', `An account can keep ${maxBoards} boards. Delete some first.`)
      const used = Object.values(ix.boards).reduce((n, b) => n + (b.id === id ? 0 : (b.bytes ?? 0)), 0)
      if (used + gz.length > maxAccountBytes) throw new HttpError(507, 'full', 'Your account is full. Delete some boards first.')
      await fs.mkdir(join(home(key), 'boards'), { recursive: true })
      const file = boardFile(key, id)
      const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
      await fs.writeFile(tmp, gz)
      await fs.rename(tmp, file)
      ix.boards[id] = summary
      await saveIndex(key, ix)
      return [200, { summary }]
    })
  }

  async function deleteBoard(req, id) {
    const { key } = await authed(req)
    return serial(key, async () => {
      const ix = await index(key)
      delete ix.boards[id]
      await saveIndex(key, ix)
      await fs.rm(boardFile(key, id), { force: true })
      return [204, null]
    })
  }

  // ---------------- dispatch ----------------

  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Content-Encoding',
    'Access-Control-Max-Age': '600',
    'Cache-Control': 'no-store',
  }

  async function route(req) {
    const url = new URL(req.url, 'http://x')
    const path = url.pathname.replace(/^\/accounts/, '').replace(/\/$/, '') || '/'
    const m = req.method
    if (m === 'POST' && path === '/register') return register(req)
    if (m === 'POST' && path === '/signin') return signin(req)
    if (m === 'POST' && path === '/signout') return signout(req)
    if (m === 'GET' && path === '/me') return me(req)
    if (m === 'POST' && path === '/password') return password(req)
    if (m === 'GET' && path === '/boards') return listBoards(req)
    const b = /^\/boards\/([^/]+)$/.exec(path)
    if (b) {
      const id = decodeURIComponent(b[1])
      if (!BOARD_ID_RE.test(id)) throw new HttpError(400, 'bad-id', 'Not a board id.')
      if (m === 'GET') return getBoard(req, id)
      if (m === 'PUT') return putBoard(req, id)
      if (m === 'DELETE') return deleteBoard(req, id)
    }
    throw new HttpError(404, 'not-found', 'Not found.')
  }

  async function handle(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      return res.end()
    }
    try {
      const [status, out, head = { 'Content-Type': 'application/json' }] = await route(req)
      if (status === 204) {
        res.writeHead(204, cors)
        return res.end()
      }
      res.writeHead(status, { ...cors, ...head })
      res.end(Buffer.isBuffer(out) ? out : JSON.stringify(out))
    } catch (e) {
      const known = e instanceof HttpError
      if (!known) console.error('[accounts]', e)
      // A body that wasn't read to the end (too big) would spill into the next request: close.
      const unread = req.complete === false
      res.writeHead(known ? e.status : 500, { ...cors, 'Content-Type': 'application/json', ...(unread ? { Connection: 'close' } : {}) })
      res.end(JSON.stringify({ error: known ? e.code : 'server', message: known ? e.message : 'Something went wrong on the server.', ...(known ? e.extra : null) }))
    }
  }

  return { handle }
}
