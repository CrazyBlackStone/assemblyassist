import Peer from 'peerjs'
import { createStore } from '../store.js'
import { PAIRING } from '../../config/ai.js'

// Phone <-> laptop link over WebRTC (PeerJS).
//  - Signaling: PeerJS public cloud by default, or our own PeerServer (VITE_PEER_HOST, on EC2).
//  - Media: the phone calls the laptop with its camera stream.
//  - Data: transcripts (phone mic -> laptop), full-resolution stills on request.
// If campus Wi-Fi blocks direct connections, the TURN relay on EC2 carries the stream; its
// short-lived credentials come from VITE_ICE_URL (the server's /turn) and are refreshed hourly.

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const PREFIX = 'assemblyassist-'
const CODE_KEY = 'aa:pairCode'

export const pairing = createStore({
  key: null,
  storage: null,
  initial: { role: null, status: 'off', code: null, error: null, stream: null, phoneInfo: null, phoneTorch: null, phoneFocus: null, phoneSpeaking: 0 },
})

const setP = (patch) => pairing.set((s) => ({ ...s, ...patch }))

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('')
}

// One config object shared with PeerJS: it reads it each time it opens a connection, so
// replacing iceServers here applies to the next connection without recreating the peer.
const iceConfig = { iceServers: PAIRING.iceServers }
let iceFetchedAt = 0

/** Fetch TURN credentials (if a URL is configured); keeps the static list on any failure. */
export async function refreshIce({ url = PAIRING.iceUrl, maxAgeMs = 60 * 60 * 1000, timeoutMs = 4000, fetchFn = globalThis.fetch } = {}) {
  if (!url || Date.now() - iceFetchedAt < maxAgeMs) return iceConfig.iceServers
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    const res = await fetchFn(url, { signal: ctrl.signal })
    clearTimeout(timer)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const servers = (await res.json())?.iceServers
    if (!Array.isArray(servers) || !servers.length) throw new Error('no iceServers')
    iceConfig.iceServers = [...servers, ...PAIRING.iceServers.filter((s) => !servers.some((x) => String(x.urls) === String(s.urls)))]
    iceFetchedAt = Date.now()
  } catch (e) {
    console.warn(`TURN credentials unavailable (${e.message}); using STUN only.`)
  }
  return iceConfig.iceServers
}

function peerOptions() {
  refreshIce()
  const opts = { config: iceConfig, debug: 1 }
  if (PAIRING.peerHost) Object.assign(opts, { host: PAIRING.peerHost, port: PAIRING.peerPort, path: PAIRING.peerPath, secure: PAIRING.peerPort !== 80 })
  return opts
}

export function pairUrl(code) {
  const base = window.location.href.split('#')[0]
  return `${base}#/phone?code=${code}`
}

function watchIce(pc, onFail) {
  if (!pc) return
  pc.addEventListener('iceconnectionstatechange', () => {
    if (pc.iceConnectionState === 'failed') onFail()
  })
}

const ICE_FAIL =
  'Phone and laptop can’t connect directly on this Wi-Fi. Use the phone’s hotspot.'

// ============================ laptop (host) ============================

let host = null // { peer, conn, pending: Map }
let hostMessageHandler = null // survives code changes / reconnects
let hostRetry = null

// Release the id when the tab closes or reloads, so a refreshed laptop can reclaim its code at once.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => host?.peer.destroy())
}

export function startHost() {
  if (host) return
  let code = null
  try {
    code = sessionStorage.getItem(CODE_KEY)
  } catch {
    /* ignore */
  }
  code ??= newCode()
  openHost(code)
}

function openHost(code, attempt = 0) {
  try {
    sessionStorage.setItem(CODE_KEY, code)
  } catch {
    /* ignore */
  }
  const peer = new Peer(PREFIX + code, peerOptions())
  host = { peer, conn: null, pending: new Map() }
  setP({ role: 'host', status: 'connecting', code, error: null })

  peer.on('open', () => setP({ status: 'waiting' }))
  peer.on('connection', (conn) => {
    host.conn?.close()
    host.conn = conn
    conn.on('open', () => {
      setP({ status: pairing.get().stream ? 'paired' : 'linked', error: null })
      if (phoneConfig) conn.send({ type: 'config', ...phoneConfig })
    })
    conn.on('data', (msg) => handleHostMessage(msg))
    conn.on('close', () => {
      if (host?.conn === conn) {
        host.conn = null
        setP({ status: 'waiting', stream: null, phoneInfo: null, phoneTorch: null, phoneFocus: null })
      }
    })
  })
  peer.on('call', (call) => {
    call.answer()
    call.on('stream', (stream) => setP({ stream, status: 'paired', error: null }))
    call.on('close', () => setP({ stream: null }))
    watchIce(call.peerConnection, () => setP({ error: ICE_FAIL, status: 'waiting' }))
  })
  peer.on('disconnected', () => {
    setP({ error: 'Lost the pairing server. Reconnecting…' })
    setTimeout(() => !peer.destroyed && peer.reconnect(), 1500)
  })
  peer.on('error', (err) => {
    if (err.type === 'unavailable-id') {
      // After a laptop refresh the server still holds the old id for a few seconds.
      // Retry the same code so the phone reconnects, then fall back to a new code.
      peer.destroy()
      clearTimeout(hostRetry)
      hostRetry = setTimeout(() => {
        if (host?.peer !== peer) return // reset or replaced meanwhile
        if (attempt < 4) openHost(code, attempt + 1)
        else openHost(newCode())
      }, 2500)
      return
    }
    setP({ error: `Pairing: ${friendlyPeerError(err)}` })
  })
}

function handleHostMessage(msg) {
  if (!msg || typeof msg !== 'object') return
  if (msg.type === 'hello') setP({ phoneInfo: msg.info ?? null })
  // Whether the phone can switch its flashlight, and whether it is on.
  if (msg.type === 'torch-state') setP({ phoneTorch: { supported: Boolean(msg.supported), on: Boolean(msg.on) } })
  // What the phone's camera lets us do with its focus, how it is focused, and its lenses.
  if (msg.type === 'focus-state') setP({ phoneFocus: phoneFocusOf(msg) })
  if (msg.type === 'speaking') setP({ phoneSpeaking: msg.on ? Date.now() : 0 })
  if (msg.type === 'still' || msg.type === 'still-error') {
    const waiter = host.pending.get(msg.id)
    if (waiter) {
      host.pending.delete(msg.id)
      if (msg.type === 'still') waiter.resolve(new Blob([msg.data], { type: msg.mime || 'image/jpeg' }))
      else waiter.reject(new Error(msg.error))
    }
  }
  hostMessageHandler?.(msg)
}

const MODES = ['auto', 'point', 'manual', 'own']
/** The phone's focus report, kept to the shape the camera panel expects (it comes over the network). */
export function phoneFocusOf(msg) {
  const m = msg?.can?.manual
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const manual = m && num(m.min) !== null && num(m.max) !== null && m.max > m.min ? { min: m.min, max: m.max, step: num(m.step) ?? (m.max - m.min) / 100 } : null
  const lenses = Array.isArray(msg?.lenses) ? msg.lenses.filter((l) => typeof l?.id === 'string' && typeof l?.label === 'string').slice(0, 12).map((l) => ({ id: l.id.slice(0, 200), label: l.label.slice(0, 80) })) : []
  return {
    can: { auto: Boolean(msg?.can?.auto), point: Boolean(msg?.can?.point), manual },
    mode: MODES.includes(msg?.mode) ? msg.mode : 'own',
    distance: num(msg?.distance),
    tapped: Boolean(msg?.tapped),
    lenses,
    lens: lenses.some((l) => l.id === msg?.lens) ? msg.lens : null,
  }
}

export function onPhoneMessage(fn) {
  hostMessageHandler = fn
  return () => {
    if (hostMessageHandler === fn) hostMessageHandler = null
  }
}

export function sendToPhone(msg) {
  if (host?.conn?.open) host.conn.send(msg)
}

/** Say something on the phone's speaker. False when no phone is connected (say it here instead). */
export function sayOnPhone(text, rate = 1) {
  if (!host?.conn?.open) return false
  host.conn.send({ type: 'say', text, rate })
  setP({ phoneSpeaking: Date.now() }) // from now, until the phone says it has finished
  return true
}

/** Play the wake chime on the phone's speaker. False when no phone is connected. */
export function chimeOnPhone() {
  if (!host?.conn?.open) return false
  host.conn.send({ type: 'chime' })
  return true
}

/** Is the phone talking? It says so every few seconds while it is; silence for 10 s means no. */
export function phoneIsSpeaking(now = Date.now()) {
  const t = pairing.get().phoneSpeaking
  return Boolean(t) && now - t < 10000
}

let phoneConfig = null
/** Settings the phone needs (which device listens). Re-sent whenever the phone connects. */
export function configurePhone(cfg) {
  phoneConfig = cfg
  sendToPhone({ type: 'config', ...cfg })
}

/** Ask the phone for a full-resolution still. Falls back to the video frame on timeout (caller decides). */
export function requestStill(timeoutMs = 8000) {
  if (!host?.conn?.open) return Promise.reject(new Error('Phone not connected'))
  const id = Math.random().toString(36).slice(2)
  return new Promise((resolve, reject) => {
    host.pending.set(id, { resolve, reject })
    host.conn.send({ type: 'still-request', id })
    setTimeout(() => {
      if (host?.pending.has(id)) {
        host.pending.delete(id)
        reject(new Error('Phone did not send a photo in time'))
      }
    }, timeoutMs)
  })
}

export function resetHost({ newCode: fresh = false } = {}) {
  clearTimeout(hostRetry)
  host?.peer.destroy()
  host = null
  setP({ role: null, status: 'off', stream: null, error: null })
  if (fresh) {
    try {
      sessionStorage.removeItem(CODE_KEY)
    } catch {
      /* ignore */
    }
  }
}

// ============================ phone (guest) ============================

let guest = null

/**
 * Connect this phone to the laptop showing `code`. `stream` is the stream to send (or a
 * function returning it, e.g. the cropped picture). `takeStill()` returns a Promise<Blob> of
 * a full-resolution photo.
 */
export function startGuest({ code, stream, takeStill, onMessage }) {
  stopGuest()
  const peer = new Peer(undefined, peerOptions())
  guest = { peer, conn: null, call: null, retry: null }
  setP({ role: 'phone', status: 'connecting', code, error: null })

  const connect = () => {
    if (!guest || peer.destroyed) return
    const conn = peer.connect(PREFIX + code, { reliable: true })
    guest.conn = conn
    conn.on('open', () => {
      const s = typeof stream === 'function' ? stream() : stream
      conn.send({ type: 'hello', info: { ua: navigator.userAgent, width: s.getVideoTracks()[0]?.getSettings?.().width ?? null } })
      const call = peer.call(PREFIX + code, s)
      guest.call = call
      watchIce(call.peerConnection, () => setP({ error: ICE_FAIL }))
      setP({ status: 'paired', error: null })
    })
    conn.on('data', async (msg) => {
      if (msg?.type === 'still-request') {
        try {
          const blob = await takeStill()
          conn.send({ type: 'still', id: msg.id, mime: blob.type, data: await blob.arrayBuffer() })
        } catch (e) {
          conn.send({ type: 'still-error', id: msg.id, error: e.message })
        }
      } else {
        onMessage?.(msg)
      }
    })
    conn.on('close', () => {
      setP({ status: 'connecting', error: 'Laptop disconnected. Retrying…' })
      scheduleRetry()
    })
  }
  const scheduleRetry = () => {
    clearTimeout(guest?.retry)
    if (guest) guest.retry = setTimeout(connect, 3000)
  }

  peer.on('open', connect)
  peer.on('error', (err) => {
    setP({ error: friendlyPeerError(err) })
    if (err.type === 'peer-unavailable') scheduleRetry()
  })
  return {
    send: (msg) => guest?.conn?.open && guest.conn.send(msg),
  }
}

/** Send a different picture (the camera cropped, or whole again) on the running call. */
export async function replaceGuestVideo(track) {
  const pc = guest?.call?.peerConnection
  const tr = pc?.getTransceivers?.().find((t) => t.sender && (t.sender.track?.kind === 'video' || t.receiver?.track?.kind === 'video'))
  if (tr) await tr.sender.replaceTrack(track)
}

export function sendToLaptop(msg) {
  if (guest?.conn?.open) guest.conn.send(msg)
}

export function stopGuest() {
  if (!guest) return
  clearTimeout(guest.retry)
  guest.peer.destroy()
  guest = null
  setP({ role: null, status: 'off' })
}

function friendlyPeerError(err) {
  switch (err.type) {
    case 'peer-unavailable':
      return 'No laptop found with that code yet. Check the code; retrying…'
    case 'network':
    case 'server-error':
    case 'socket-error':
      return 'Cannot reach the pairing server. Check the internet connection (or the custom server in Settings).'
    case 'browser-incompatible':
      return 'This browser does not support WebRTC.'
    default:
      return err.message || String(err.type)
  }
}
