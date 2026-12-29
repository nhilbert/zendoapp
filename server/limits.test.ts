import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDb } from './db.ts'
import { Repo } from './repo.ts'
import { createApp } from './app.ts'
import { mcpRoutes } from './mcp.ts'
import { OAuthServer } from './oauth.ts'
import { TrmnlService } from './trmnl.ts'

const KB = 1024
const MB = 1024 * KB

describe('request size', () => {
  const db = openDb(':memory:')
  const repo = new Repo(db)
  const oauth = new OAuthServer(db, { baseUrl: new URL('http://127.0.0.1:5174') })
  const app = createApp({ repo, mcp: mcpRoutes(repo, { oauth }), oauth: { routes: oauth.routes(), admin: oauth.adminRoutes() }, trmnl: new TrmnlService(db, repo, { allowedUsers: [], accounts: [] }).routes() })
  let server: ReturnType<typeof serve>
  let base = ''
  beforeAll(async () => {
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    await new Promise((r) => server.once('listening', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => void server.close())

  const headers = { 'x-zendo': '1', 'content-type': 'application/json' }
  // A connection of its own: the server closes one whose body it did not take.
  const send = (path: string, bytes: number, method = 'POST') => fetch(base + path, { method, headers: { ...headers, connection: 'close' }, body: 'x'.repeat(bytes) })
  /** Without a content-length, in pieces, for as long as the server listens. */
  const stream = (path: string, method = 'POST') =>
    new Promise<{ status?: number; sent: number }>((resolve, reject) => {
      const piece = Buffer.alloc(256 * KB)
      let sent = 0
      let answered = false
      const req = request(base + path, { method, headers }, (res) => {
        answered = true
        resolve({ status: res.statusCode, sent })
        req.destroy()
      })
      req.on('error', (err) => (answered ? undefined : reject(err)))
      const push = () => {
        if (answered) return
        if (sent > 60 * MB) return void req.end()
        sent += piece.length
        req.write(piece, () => setImmediate(push))
      }
      push()
    })

  it.each([
    ['/oauth/register', 16 * KB, 'POST'],
    ['/oauth/token', 16 * KB, 'POST'],
    ['/oauth/revoke', 16 * KB, 'POST'],
    ['/trmnl/installed', 16 * KB, 'POST'],
    ['/trmnl/install', 16 * KB, 'POST'],
    ['/api/inbox', 64 * KB, 'POST'],
    ['/mcp', 1 * MB, 'POST'],
    ['/api/ai/clarify', 1 * MB, 'POST'],
    ['/api/changes', 25 * MB, 'POST'],
    ['/api/state', 25 * MB, 'PUT'],
  ])('%s takes at most %i bytes', async (path, max, method) => {
    const over = await send(path, max + 1, method)
    expect(over.status).toBe(413)
    expect(await over.json()).toEqual({ error: 'too_large' })
    expect((await send(path, max, method)).status).not.toBe(413)
    const chunked = await stream(path, method)
    expect(chunked.status).toBe(413)
    expect(chunked.sent).toBeLessThan(60 * MB)
  })

  it('still takes a normal body without a content-length', async () => {
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"text":"in pieces"}'))
        c.close()
      },
    })
    const res = await fetch(`${base}/api/inbox`, { method: 'POST', headers, body, duplex: 'half' } as RequestInit)
    expect(res.status).toBe(201)
    expect(repo.loadState().inbox.map((i) => i.text)).toEqual(['in pieces'])
  })
})
