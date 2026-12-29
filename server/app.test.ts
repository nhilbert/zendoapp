import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDb } from './db.ts'
import { Repo } from './repo.ts'
import { createApp } from './app.ts'

const H = { 'x-zendo': '1', host: '127.0.0.1:5174', 'content-type': 'application/json' }

const json = async <T,>(res: Response) => (await res.json()) as T

describe('API', () => {
  const app = createApp({ repo: new Repo(openDb(':memory:')) })
  it('answers under every spelling of this machine', async () => {
    for (const host of ['127.0.0.1:5174', 'localhost:5174', '[::1]:5174', '[::1]']) expect((await app.request('/api/state', { headers: { ...H, host, origin: `http://${host}` } })).status, host).toBe(200)
    for (const host of ['[::2]:5174', '[::1].evil.example', '::1']) expect((await app.request('/api/state', { headers: { ...H, host } })).status, host).toBe(403)
    expect((await app.request('/api/state', { headers: { ...H, origin: 'http://[::1].evil.example' } })).status).toBe(403)
  })

  it('rejects requests without the Zendo header or from foreign origins', async () => {
    expect((await app.request('/api/state', { headers: { host: '127.0.0.1:5174' } })).status).toBe(403)
    expect((await app.request('/api/state', { headers: { ...H, origin: 'https://evil.example' } })).status).toBe(403)
    expect((await app.request('/api/state', { headers: { ...H, host: 'zendo.example.com' } })).status).toBe(403)
    expect((await app.request('/api/health')).status).toBe(200)
  })
  it('accepts the configured public URL when hosted behind a proxy', async () => {
    const hosted = createApp({ repo: new Repo(openDb(':memory:')), publicUrl: new URL('https://zendo.example.com') })
    const pub = { ...H, host: 'zendo.example.com', origin: 'https://zendo.example.com' }
    expect((await hosted.request('/api/state', { headers: pub })).status).toBe(200)
    expect((await hosted.request('/api/state', { headers: { ...pub, origin: 'https://evil.example' } })).status).toBe(403)
    expect((await hosted.request('/api/state', { headers: { ...pub, origin: 'http://zendo.example.com' } })).status).toBe(403)
    expect((await hosted.request('/api/state', { headers: { ...pub, host: 'other.example.com' } })).status).toBe(403)
    expect((await hosted.request('/api/state', { headers: { ...pub, 'x-zendo': '' } })).status).toBe(403)
  })
  it('hosted with users, answers only the signed-in e-mail – and inbox captures with the token', async () => {
    const hosted = createApp({
      repo: new Repo(openDb(':memory:')),
      publicUrl: new URL('https://zendo.example.com'),
      access: { users: ['me@example.com'], userHeader: 'x-auth-request-email', captureToken: 'secret-token' },
    })
    const pub = { ...H, host: 'zendo.example.com' }
    expect((await hosted.request('/api/state', { headers: pub })).status).toBe(401)
    expect((await hosted.request('/api/state', { headers: { ...pub, 'x-auth-request-email': 'other@example.com' } })).status).toBe(401)
    expect((await hosted.request('/api/state', { headers: { ...pub, 'x-auth-request-email': 'Me@Example.com' } })).status).toBe(200)
    const capture = (auth: string, path = '/api/inbox', method = 'POST') => hosted.request(path, { method, headers: { ...pub, authorization: auth }, body: method === 'POST' ? JSON.stringify({ text: 'from the CRM' }) : undefined })
    expect((await capture('Bearer secret-token')).status).toBe(201)
    expect((await capture('Bearer wrong')).status).toBe(401)
    expect((await capture('Bearer secret-token', '/api/changes')).status).toBe(401)
    expect((await capture('Bearer secret-token', '/api/state', 'GET')).status).toBe(401)
    expect((await hosted.request('/api/health')).status).toBe(200)
  })
  it('round-trips state and changes', async () => {
    const empty = await json<{ initialized: boolean }>(await app.request('/api/state', { headers: H }))
    expect(empty.initialized).toBe(false)
    const put = await app.request('/api/state', { method: 'PUT', headers: H, body: JSON.stringify({ version: 4, inbox: [], projects: [], tasks: [{ id: 't', title: 'x' }], events: [], blocks: [], reviews: [] }) })
    expect(put.status).toBe(200)
    const post = await app.request('/api/changes', { method: 'POST', headers: H, body: JSON.stringify({ upserts: { tasks: [{ id: 'u', title: 'y' }] }, deletes: { tasks: ['t'] } }) })
    expect((await json<{ upserted: number }>(post)).upserted).toBe(1)
    const state = await json<{ initialized: boolean; tasks: unknown[] }>(await app.request('/api/state', { headers: H }))
    expect(state.initialized).toBe(true)
    expect(state.tasks).toEqual([expect.objectContaining({ id: 'u', title: 'y', status: 'todo', notes: [] })]) // completed (src/domain/schema.ts)
    const bad = await app.request('/api/changes', { method: 'POST', headers: H, body: JSON.stringify({ upserts: { tasks: [{ nope: 1 }] } }) })
    expect(bad.status).toBe(400)
    const capture = await app.request('/api/inbox', { method: 'POST', headers: H, body: JSON.stringify({ text: 'from curl' }) })
    expect(capture.status).toBe(201)
    expect((await json<{ inbox: { text: string }[] }>(await app.request('/api/state', { headers: H }))).inbox[0].text).toBe('from curl')
  })
  it('stores the good records of a request and names the ones it refused', async () => {
    const res = await app.request('/api/changes', { method: 'POST', headers: H, body: JSON.stringify({ upserts: { tasks: [{ id: 'g', title: 'good' }, { id: 'b', title: 'bad', status: 'later' }] } }) })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ upserted: 1, adjusted: 1, rejected: [{ collection: 'tasks', id: 'b', fields: ['status'] }] })
  })
  it('asks a browser with another version of the app to reload, scripts without a version pass', async () => {
    const send = (schema?: string, init: RequestInit = {}) => app.request(init.method === 'POST' ? '/api/changes' : '/api/state', { ...init, headers: { ...H, ...(schema ? { 'x-zendo-schema': schema } : {}) } })
    const post = { method: 'POST', body: '{}' }
    expect((await send('4', post)).status).toBe(200)
    expect((await send(undefined, post)).status).toBe(200)
    for (const other of ['3', '5']) {
      const res = await send(other, post)
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'outdated_client' })
      expect((await send(other)).status).toBe(409)
    }
    expect((await send()).status).toBe(200)
  })
  it('answers a server error without its internal message', async () => {
    const repo = new Repo(openDb(':memory:'))
    repo.loadState = () => {
      throw new Error('SQLITE_CORRUPT: database disk image is malformed at /data/zendo.db')
    }
    const res = await createApp({ repo }).request('/api/state', { headers: H })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'internal_error' })
  })
  it('answers 503 not_configured for the calendar when no app registration exists', async () => {
    const { calendarService } = await import('./calendar.ts')
    const repo = new Repo(openDb(':memory:'))
    const withCal = createApp({ repo, calendar: calendarService({ timezone: 'UTC', dataDir: '/tmp', login: 'browser' }, repo).routes })
    const res = await withCal.request('/api/calendar/status', { headers: H })
    expect(res.status).toBe(503)
    expect((await json<{ error: string }>(res)).error).toBe('not_configured')
  })
})

describe('UI files', () => {
  const dist = mkdtempSync(path.join(tmpdir(), 'zendo-dist-'))
  mkdirSync(path.join(dist, 'assets'))
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Zendo</title>')
  writeFileSync(path.join(dist, 'assets', 'ai-NEW.js'), 'export {}')
  const app = createApp({ repo: new Repo(openDb(':memory:')), staticDir: dist })

  it('serves the page for app routes and existing assets as they are', async () => {
    expect(await (await app.request('/clarify')).text()).toContain('<title>Zendo')
    expect((await app.request('/assets/ai-NEW.js')).status).toBe(200)
  })

  it('sends the page with a content security policy that keeps it to its own origin', async () => {
    const res = await app.request('/today')
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await app.request('/assets/ai-NEW.js')).headers.get('content-security-policy')).toBeNull()
  })

  it('answers 404 for an asset of an earlier build instead of the page', async () => {
    const res = await app.request('/assets/ai-OLD.js')
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).not.toContain('text/html')
  })
})
