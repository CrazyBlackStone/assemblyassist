import { describe, it, expect, vi } from 'vitest'

vi.mock('peerjs', () => ({ default: class {} }))
const { refreshIce } = await import('../src/lib/pairing/pairing.js')

describe('TURN credentials', () => {
  it('keeps STUN only when the server is unreachable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const servers = await refreshIce({ url: 'https://example.test/turn', fetchFn: async () => ({ ok: false, status: 502 }) })
    expect(servers).toEqual([{ urls: 'stun:stun.l.google.com:19302' }])
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
  it('puts the relay first and keeps the public STUN server', async () => {
    const relay = [{ urls: 'stun:host:3478' }, { urls: ['turn:host:3478?transport=udp'], username: '123:aa', credential: 'x' }]
    const servers = await refreshIce({ url: 'https://example.test/turn', fetchFn: async () => ({ ok: true, json: async () => ({ iceServers: relay }) }) })
    expect(servers.slice(0, 2)).toEqual(relay)
    expect(servers.at(-1)).toEqual({ urls: 'stun:stun.l.google.com:19302' })
    // Fresh credentials are reused for an hour rather than fetched for every connection.
    const again = await refreshIce({ url: 'https://example.test/turn', fetchFn: async () => { throw new Error('should not fetch') } })
    expect(again).toBe(servers)
  })
})
