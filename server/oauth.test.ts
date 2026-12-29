import { describe, expect, it } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { openDb } from './db.ts'
import { Repo } from './repo.ts'
import { createApp } from './app.ts'
import { mcpRoutes } from './mcp.ts'
import { OAuthServer, type OAuthConfig } from './oauth.ts'

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

function setup(cfg: Partial<OAuthConfig> = {}) {
  const db = openDb(':memory:')
  const repo = new Repo(db)
  const oauth = new OAuthServer(db, { baseUrl: new URL('http://127.0.0.1:5174'), remoteAddress: () => '127.0.0.1', ...cfg })
  const app = createApp({ repo, publicUrl: cfg.baseUrl, mcp: mcpRoutes(repo, { oauth }), oauth: { routes: oauth.routes(), admin: oauth.adminRoutes() } })
  return { app, oauth, repo }
}

const LOCAL = { host: '127.0.0.1:5174' }
const form = (o: Record<string, string>) => ({ method: 'POST', headers: { ...LOCAL, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() })
const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

async function register(app: ReturnType<typeof setup>['app'], redirect_uris = [CALLBACK]) {
  const res = await app.request('/oauth/register', { method: 'POST', headers: { ...LOCAL, 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris }) })
  return { status: res.status, body: (await res.json()) as { client_id: string } }
}

/** Runs authorize → consent → code; returns the redirect URL. */
async function authorize(app: ReturnType<typeof setup>['app'], clientId: string, challenge: string, headers: Record<string, string> = LOCAL, redirect = CALLBACK) {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: 'http://127.0.0.1:5174/mcp' })
  const page = await app.request(`/oauth/authorize?${q}`, { headers })
  if (page.status !== 200) return { status: page.status, url: page.headers.get('location') }
  const html = await page.text()
  const request = /name="request" value="([^"]+)"/.exec(html)![1]
  const res = await app.request('/oauth/authorize', { ...form({ request, decision: 'allow' }), headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' } })
  return { status: res.status, url: res.headers.get('location'), html }
}

async function connect(ctx: ReturnType<typeof setup>) {
  const { body } = await register(ctx.app)
  const { verifier, challenge } = pkce()
  const { url } = await authorize(ctx.app, body.client_id, challenge)
  const code = new URL(url!).searchParams.get('code')!
  const res = await ctx.app.request('/oauth/token', form({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: body.client_id, code_verifier: verifier }))
  return { clientId: body.client_id, tokens: (await res.json()) as { access_token: string; refresh_token: string; expires_in: number } }
}

const callMcp = (app: ReturnType<typeof setup>['app'], token?: string) =>
  app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'inbox_list', arguments: {} } }),
  })

describe('OAuth for /mcp', () => {
  it('points unauthenticated clients to the metadata', async () => {
    const { app } = setup()
    const res = await callMcp(app)
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata="http://127.0.0.1:5174/.well-known/oauth-protected-resource/mcp"')
    const prm = await (await app.request('/.well-known/oauth-protected-resource/mcp')).json()
    expect(prm).toMatchObject({ resource: 'http://127.0.0.1:5174/mcp', authorization_servers: ['http://127.0.0.1:5174'] })
    const as = (await (await app.request('/.well-known/oauth-authorization-server')).json()) as { code_challenge_methods_supported: string[]; registration_endpoint: string }
    expect(as.code_challenge_methods_supported).toEqual(['S256'])
    expect(as.registration_endpoint).toBe('http://127.0.0.1:5174/oauth/register')
  })

  it('runs the full flow: register, consent, token, call, refresh with rotation', async () => {
    const ctx = setup()
    const { clientId, tokens } = await connect(ctx)
    expect(tokens.expires_in).toBe(3600)
    expect((await callMcp(ctx.app, tokens.access_token)).status).toBe(200)
    const refresh = async (rt: string) => ctx.app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: rt, client_id: clientId }))
    const r1 = await refresh(tokens.refresh_token)
    expect(r1.status).toBe(200)
    const t2 = (await r1.json()) as { access_token: string; refresh_token: string }
    expect(t2.refresh_token).not.toBe(tokens.refresh_token)
    expect((await callMcp(ctx.app, tokens.access_token)).status).toBe(401) // the old access token went with the rotation
    expect((await callMcp(ctx.app, t2.access_token)).status).toBe(200)
    expect((await refresh(tokens.refresh_token)).status).toBe(400) // reuse is refused
    expect(ctx.oauth.connections().map((c) => c.name)).toEqual(['Claude'])
  })

  it('revokes the whole family when an old refresh token is replayed later', async () => {
    const ctx = setup()
    const { clientId, tokens } = await connect(ctx)
    const r1 = (await (await ctx.app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }))).json()) as { access_token: string }
    const realNow = Date.now
    Date.now = () => realNow() + 60_000
    try {
      expect((await ctx.app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }))).status).toBe(400)
      expect((await callMcp(ctx.app, r1.access_token)).status).toBe(401)
    } finally {
      Date.now = realNow
    }
  })

  it('rejects wrong verifiers, reused codes, foreign redirects and unknown clients', async () => {
    const ctx = setup()
    expect((await register(ctx.app, ['https://evil.example/cb'])).status).toBe(400)
    const { body } = await register(ctx.app, [CALLBACK, 'http://127.0.0.1/callback'])
    const { verifier, challenge } = pkce()
    const { url } = await authorize(ctx.app, body.client_id, challenge)
    const code = new URL(url!).searchParams.get('code')!
    const bad = await ctx.app.request('/oauth/token', form({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: body.client_id, code_verifier: pkce().verifier }))
    expect(bad.status).toBe(400)
    const again = await ctx.app.request('/oauth/token', form({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: body.client_id, code_verifier: verifier }))
    expect(again.status).toBe(400) // the code was consumed by the failed attempt
    const loop = await authorize(ctx.app, body.client_id, challenge, LOCAL, 'http://127.0.0.1:43123/callback')
    expect(loop.html).toContain('program on this computer')
    expect(new URL(loop.url!).port).toBe('43123')
    const foreign = await ctx.app.request(`/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: body.client_id, redirect_uri: 'https://claude.com/api/mcp/auth_callback', code_challenge: challenge, code_challenge_method: 'S256' })}`, { headers: LOCAL })
    expect(foreign.status).toBe(400)
    expect((await ctx.app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: 'x', client_id: 'nope' }))).status).toBe(401)
  })

  it('locally only a browser on this machine may approve', async () => {
    const ctx = setup()
    const { body } = await register(ctx.app)
    expect((await authorize(ctx.app, body.client_id, pkce().challenge, { host: 'zendo.example.com' })).status).toBe(403)
    // a forged Host header from another machine is not enough
    const lan = setup({ remoteAddress: () => '192.168.1.20' })
    const reg = await register(lan.app)
    expect((await authorize(lan.app, reg.body.client_id, pkce().challenge)).status).toBe(403)
  })

  it('keeps registration open under a flood by dropping the oldest idle clients', async () => {
    const ctx = setup()
    for (let i = 0; i < 205; i++) await register(ctx.app)
    const { status, body } = await register(ctx.app)
    expect(status).toBe(201)
    expect((await authorize(ctx.app, body.client_id, pkce().challenge)).status).toBe(302)
  })

  it('a flood during sign-in does not drop the client that is signing in', async () => {
    const ctx = setup()
    const { body } = await register(ctx.app)
    const { verifier, challenge } = pkce()
    const { url } = await authorize(ctx.app, body.client_id, challenge)
    for (let i = 0; i < 205; i++) await register(ctx.app)
    const code = new URL(url!).searchParams.get('code')!
    const res = await ctx.app.request('/oauth/token', form({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: body.client_id, code_verifier: verifier }))
    expect(res.status).toBe(200)
  })

  it('takes at most ten redirect addresses of at most 2 KB', async () => {
    const { app } = setup()
    const uris = (n: number) => Array.from({ length: n }, (_, i) => `http://127.0.0.1/cb${i}`)
    const long = (n: number) => 'http://127.0.0.1/'.padEnd(n, 'x')
    expect((await register(app, uris(10))).status).toBe(201)
    expect((await register(app, uris(11))).status).toBe(400)
    expect((await register(app, [long(2048)])).status).toBe(201)
    expect((await register(app, [long(2049)])).status).toBe(400)
  })

  it('hosted, one address registers only so many clients in ten minutes; others still can', async () => {
    let peer = '203.0.113.7'
    const ctx = setup({ baseUrl: new URL('https://zendo.example.com'), allowedUsers: ['owner@example.de'], userHeader: 'x-auth-request-email', proxySecret: 'proxy-secret-for-test', remoteAddress: () => '172.18.0.2' })
    // Caddy adds the client's address as the last entry; what the client itself claims comes before it.
    const reg = (n: number) =>
      ctx.app.request('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json', 'x-zendo-proxy-secret': 'proxy-secret-for-test', 'x-forwarded-for': `10.0.0.${n}, ${peer}` }, body: JSON.stringify({ redirect_uris: [CALLBACK] }) })
    for (let i = 0; i < 20; i++) expect((await reg(i)).status).toBe(201)
    const refused = await reg(21)
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    peer = '160.79.104.10'
    expect((await reg(1)).status).toBe(201)
    peer = '203.0.113.7'
    const now = Date.now
    Date.now = () => now() + 11 * 60_000
    try {
      expect((await reg(1)).status).toBe(201)
    } finally {
      Date.now = now
    }
  })

  it('hosted, an IPv6 network counts as one address, an IPv4 address written as IPv6 as itself', async () => {
    const ctx = setup({ baseUrl: new URL('https://zendo.example.com'), allowedUsers: ['owner@example.de'], userHeader: 'x-auth-request-email' })
    const reg = async (peer: string) => (await ctx.app.request('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': peer }, body: JSON.stringify({ redirect_uris: [CALLBACK] }) })).status
    for (let i = 0; i < 20; i++) expect(await reg(i % 2 ? `2001:db8:0:1::${i}` : `2001:0DB8:0:1:${i}:0:0:9`)).toBe(201)
    expect(await reg('2001:db8:0:1:ffff:ffff:ffff:ffff')).toBe(429)
    expect(await reg('2001:db8:0:2::1')).toBe(201)
    expect(await reg('2001:db8::1')).toBe(201)
    for (let i = 0; i < 20; i++) expect(await reg(i % 2 ? '::ffff:203.0.113.7' : '203.0.113.7')).toBe(201)
    expect(await reg('203.0.113.7')).toBe(429)
    expect(await reg('::ffff:203.0.113.8')).toBe(201)
  })

  it('hosted, a flood from one address does not drop a client that has just registered', async () => {
    const ctx = setup({ baseUrl: new URL('https://zendo.example.com'), allowedUsers: ['owner@example.de'], userHeader: 'x-auth-request-email' })
    const reg = async (ip: string) => {
      const res = await ctx.app.request('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ redirect_uris: [CALLBACK] }) })
      return (await res.json()) as { client_id: string }
    }
    const { client_id } = await reg('160.79.104.10')
    for (let i = 0; i < 300; i++) await reg('203.0.113.7')
    ctx.oauth.arm('owner@example.de')
    const q = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: CALLBACK, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256' })
    expect((await ctx.app.request(`/oauth/authorize?${q}`, { headers: { host: 'zendo.example.com', 'x-auth-request-email': 'owner@example.de' } })).status).toBe(200)
  })

  it('hosted, only allowed users from the login proxy header may approve', async () => {
    const ctx = setup({ baseUrl: new URL('https://zendo.example.com'), allowedUsers: ['Norman@Example.de'], userHeader: 'X-Auth-Request-Email' })
    const reg = await ctx.app.request('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [CALLBACK] }) })
    const { client_id } = (await reg.json()) as { client_id: string }
    const host = { host: 'zendo.example.com' }
    ctx.oauth.arm('norman@example.de')
    const q = (challenge: string) => new URLSearchParams({ response_type: 'code', client_id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://zendo.example.com/mcp' })
    expect((await ctx.app.request(`/oauth/authorize?${q('c'.repeat(43))}`, { headers: host })).status).toBe(403)
    expect((await ctx.app.request(`/oauth/authorize?${q('c'.repeat(43))}`, { headers: { ...host, 'x-auth-request-email': 'other@example.de' } })).status).toBe(403)
    expect((await ctx.app.request(`/oauth/authorize?${q('c'.repeat(43))}`, { headers: { ...host, 'x-auth-request-email': 'norman@example.de' } })).status).toBe(200)
    const wrongResource = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: CALLBACK, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', resource: 'https://other.example/mcp' })
    const res = await ctx.app.request(`/oauth/authorize?${wrongResource}`, { headers: { ...host, 'x-auth-request-email': 'norman@example.de' } })
    expect(new URL(res.headers.get('location')!).searchParams.get('error')).toBe('invalid_target')
  })


  it('requires the configured reverse-proxy secret for hosted approval', async () => {
    const secret = 'proxy-secret-for-test'
    const ctx = setup({ baseUrl: new URL('https://zendo.example.com'), allowedUsers: ['owner@example.de'], userHeader: 'x-auth-request-email', proxySecret: secret })
    const { body } = await register(ctx.app)
    const q = new URLSearchParams({ response_type: 'code', client_id: body.client_id, redirect_uri: CALLBACK, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', resource: 'https://zendo.example.com/mcp' })
    ctx.oauth.arm('owner@example.de')
    const target = `/oauth/authorize?${q}`
    const headers = { host: 'zendo.example.com', 'x-auth-request-email': 'owner@example.de' }
    expect((await ctx.app.request(target, { headers })).status).toBe(403)
    expect((await ctx.app.request(target, { headers: { ...headers, 'x-zendo-proxy-secret': 'wrong' } })).status).toBe(403)
    expect((await ctx.app.request(target, { headers: { ...headers, 'x-zendo-proxy-secret': secret } })).status).toBe(200)
    // Bearer-token MCP calls do not require an upstream identity header.
    expect((await callMcp(ctx.app)).status).toBe(401)
  })

  it('requires the reverse-proxy secret on hosted API requests as well', async () => {
    const db = openDb(':memory:')
    const repo = new Repo(db)
    const app = createApp({ repo, publicUrl: new URL('https://zendo.example.com'), access: { users: ['owner@example.de'], userHeader: 'x-auth-request-email', proxySecret: 'proxy-secret-for-test' } })
    const headers = { host: 'zendo.example.com', 'x-zendo': '1', 'x-auth-request-email': 'owner@example.de' }
    expect((await app.request('/api/state', { headers })).status).toBe(403)
    expect((await app.request('/api/state', { headers: { ...headers, 'x-zendo-proxy-secret': 'wrong' } })).status).toBe(403)
    expect((await app.request('/api/state', { headers: { ...headers, 'x-zendo-proxy-secret': 'proxy-secret-for-test' } })).status).toBe(200)
  })

  it('requires an explicitly armed single-use approval for hosted agents', async () => {
    const ctx = setup({ baseUrl: new URL('https://zendo.example.com'), allowedUsers: ['owner@example.de'], userHeader: 'x-auth-request-email' })
    const { body } = await register(ctx.app)
    const host = { host: 'zendo.example.com', 'x-auth-request-email': 'owner@example.de' }
    const q = new URLSearchParams({ response_type: 'code', client_id: body.client_id, redirect_uri: CALLBACK,
      code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: 'https://zendo.example.com/mcp' })
    const target = `/oauth/authorize?${q}`
    expect((await ctx.app.request(target, { headers: host })).status).toBe(403)
    // The owner can enable the next connection via Settings, not an unauthenticated client.
    const admin = { ...host, 'x-zendo': '1' }
    const denied = await ctx.app.request('/api/mcp/arm', { method: 'POST', headers: { host: 'zendo.example.com', 'x-zendo': '1' } })
    expect(denied.status).toBe(403)
    const armed = await ctx.app.request('/api/mcp/arm', { method: 'POST', headers: admin })
    expect(armed.status).toBe(200)
    const page1 = await ctx.app.request(target, { headers: host })
    expect(page1.status).toBe(200)
    const pending1 = /name="request" value="([^"]+)"/.exec(await page1.text())![1]
    const page2 = await ctx.app.request(target, { headers: host })
    const pending2 = /name="request" value="([^"]+)"/.exec(await page2.text())![1]
    const consent = (id: string) => ctx.app.request('/oauth/authorize', {
      method: 'POST', headers: { ...host, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request: id, decision: 'allow' }).toString(),
    })
    expect((await consent(pending1)).status).toBe(302)
    expect((await consent(pending2)).status).toBe(403)
    expect((await ctx.app.request(target, { headers: host })).status).toBe(403)
  })

  it('expires hosted connection approval after ten minutes', async () => {
    const ctx = setup({ baseUrl: new URL('https://zendo.example.com'), allowedUsers: ['owner@example.de'], userHeader: 'x-auth-request-email' })
    const { body } = await register(ctx.app)
    ctx.oauth.arm('owner@example.de')
    const q = new URLSearchParams({ response_type: 'code', client_id: body.client_id, redirect_uri: CALLBACK,
      code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: 'https://zendo.example.com/mcp' })
    const now = Date.now
    Date.now = () => now() + 11 * 60_000
    try {
      expect((await ctx.app.request(`/oauth/authorize?${q}`, { headers: { host: 'zendo.example.com', 'x-auth-request-email': 'owner@example.de' } })).status).toBe(403)
    } finally {
      Date.now = now
    }
  })

  it('lists connections for Settings and disconnects them', async () => {
    const ctx = setup()
    const { clientId, tokens } = await connect(ctx)
    const H = { 'x-zendo': '1', host: '127.0.0.1:5174' }
    const list = (await (await ctx.app.request('/api/mcp/connections', { headers: H })).json()) as { connections: unknown[] }
    expect(list.connections).toMatchObject([{ id: clientId, name: 'Claude', user: 'local' }])
    expect((await ctx.app.request(`/api/mcp/connections/${clientId}`, { method: 'DELETE', headers: H })).status).toBe(200)
    expect((await callMcp(ctx.app, tokens.access_token)).status).toBe(401)
    expect(ctx.oauth.connections()).toEqual([])
  })

  it('disconnects only for someone who may approve, like the other Settings routes', async () => {
    const ctx = setup()
    const { clientId } = await connect(ctx)
    // Through a proxy (x-forwarded-for) the request is no longer "a browser on this machine".
    const res = await ctx.app.request(`/api/mcp/connections/${clientId}`, { method: 'DELETE', headers: { 'x-zendo': '1', host: '127.0.0.1:5174', 'x-forwarded-for': '203.0.113.9' } })
    expect(res.status).toBe(403)
    expect(ctx.oauth.connections().map((c) => c.id)).toEqual([clientId])
  })
  it('keeps the stricter policy of its approval pages', async () => {
    const ctx = setup()
    const res = await ctx.app.request('/oauth/authorize?client_id=unknown', { headers: LOCAL })
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
  })
})
