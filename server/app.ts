import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { BadRequest, type Repo, rejectInvalid, validateChanges, validateSnapshot } from './repo.ts'
import type { Backups } from './backup.ts'
import { type Access, guard } from './guard.ts'
import { limitBodies } from './limits.ts'
import { STORE_VERSION } from '../src/domain/migrations.ts'

export interface AppOptions {
  repo: Repo
  /** Copies of the database (server/backup.ts); without them (tests, memory) nothing is copied. */
  backups?: Pick<Backups, 'before' | 'status'>
  calendar?: Hono
  ai?: Hono
  /** MCP endpoint for AI agents (server/mcp.ts), mounted at /mcp; it checks its own bearer token. */
  mcp?: Hono
  /** OAuth for the MCP endpoint (server/oauth.ts): discovery and /oauth/* at the root, connection admin under /api/mcp. */
  oauth?: { routes: Hono; admin: Hono }
  /** TRMNL display plugin (server/trmnl.ts), mounted at /trmnl; it checks TRMNL's bearer token or the login itself. */
  trmnl?: Hono
  /** Settings → TRMNL displays, under /api/trmnl. */
  trmnlAdmin?: Hono
  /** Directory with the built client (dist). When set, the server serves the UI too. */
  staticDir?: string
  /** Public address when hosted behind a reverse proxy (ZENDO_PUBLIC_URL); its host and origin pass the guard. */
  publicUrl?: URL
  /** Hosted: who the API answers (the login proxy's e-mail header) and the inbox capture token (server/guard.ts). */
  access?: Access
}

/**
 * For the app's own pages: the built UI loads scripts, styles, fonts and data from its own origin only, and
 * nothing may frame it. Pages that set their own policy (the approval pages, server/oauth.ts) keep theirs.
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

export function createApp({ repo, backups, calendar, ai, mcp, oauth, trmnl, trmnlAdmin, staticDir, publicUrl, access }: AppOptions): Hono {
  const app = new Hono()

  app.use('*', async (c, next) => {
    await next()
    const h = c.res.headers
    h.set('X-Content-Type-Options', 'nosniff')
    if (!(h.get('content-type') ?? '').startsWith('text/html')) return
    if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', APP_CSP)
    if (!h.has('X-Frame-Options')) h.set('X-Frame-Options', 'DENY')
    if (!h.has('Referrer-Policy')) h.set('Referrer-Policy', 'same-origin')
  })

  app.get('/api/health', (c) => c.json({ ok: true, version: STORE_VERSION, initialized: repo.isInitialized() }))
  app.use('/api/*', guard(publicUrl, access))
  app.use('*', limitBodies())
  app.onError((err, c) => {
    if (err instanceof BadRequest) return c.json({ error: err.message }, 400)
    // The details stay in the server log; the browser learns only that it failed.
    console.error('API error:', err)
    return c.json({ error: 'internal_error' }, 500)
  })

  // A tab still running another version of the app must not mix its record shapes with these: it is asked to reload.
  // Without the header it is a script, or a browser from before the header existed (version 4).
  const sameVersion: MiddlewareHandler = async (c, next) => {
    const sent = c.req.header('x-zendo-schema') ?? (c.req.method === 'GET' ? STORE_VERSION : 4)
    if (Number(sent) !== STORE_VERSION) return c.json({ error: 'outdated_client' }, 409)
    await next()
  }
  app.use('/api/state', sameVersion)
  app.use('/api/changes', sameVersion)

  app.get('/api/state', (c) => c.json({ ...repo.loadState(), initialized: repo.isInitialized(), changedAt: repo.changedAt(), dbId: repo.dbId() }))
  /** The id a browser gives a write, the same when it sends it again (Repo.once). Scripts may leave it out. */
  const requestId = (c: Context): string | undefined => c.req.header('x-zendo-request')?.slice(0, 100) || undefined
  app.get('/api/requests/:id', (c) => c.json({ answer: repo.answerTo(c.req.param('id')) ?? null }))

  app.put('/api/state', async (c) => {
    const snapshot = validateSnapshot(await c.req.json())
    const id = requestId(c)
    const before = id && repo.answerTo(id)
    if (before) return c.json({ ...before, repeated: true })
    if (repo.isInitialized()) {
      try {
        backups?.before('replace')
      } catch (err) {
        console.error('No copy before replacing the data, nothing was replaced:', err)
        return c.json({ error: 'backup_failed' }, 500)
      }
    }
    return c.json(repo.once(id, () => ({ ok: true, ...repo.replaceAll(snapshot), changedAt: repo.changedAt(), dbId: repo.dbId() })))
  })
  app.post('/api/changes', async (c) => {
    const { changes, rejected, completed } = rejectInvalid(validateChanges(await c.req.json()))
    return c.json(
      repo.once(requestId(c), () => {
        const result = repo.applyChanges(changes)
        return { ok: true, ...result, adjusted: result.adjusted + completed, rejected, changedAt: repo.changedAt() }
      }),
    )
  })
  app.post('/api/inbox', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown }
    if (typeof body.text !== 'string' || !body.text.trim()) throw new BadRequest('text required')
    return c.json({ ok: true, item: repo.addInboxItem(body.text) }, 201)
  })

  app.get('/api/backup', (c) => (backups ? c.json(backups.status()) : c.json({ error: 'not_found' }, 404)))

  if (calendar) app.route('/api/calendar', calendar)
  if (ai) app.route('/api/ai', ai)
  if (oauth) app.route('/api/mcp', oauth.admin)
  if (trmnlAdmin) app.route('/api/trmnl', trmnlAdmin)
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404))
  if (mcp) app.route('/mcp', mcp)
  if (oauth) app.route('/', oauth.routes)
  if (trmnl) app.route('/trmnl', trmnl)

  if (staticDir) {
    app.use('/*', serveStatic({ root: staticDir }))
    // A file of an earlier build (an open tab after a deploy) must fail as such, not load the page as script.
    app.get('/assets/*', (c) => c.text('not found', 404))
    const index = path.join(staticDir, 'index.html')
    app.get('*', async (c) => c.html(await readFile(index, 'utf8')))
  }
  return app
}
