import { Hono } from 'hono'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { exec } from 'node:child_process'
import path from 'node:path'
import { InteractionRequiredAuthError, PublicClientApplication, type AccountInfo, type AuthenticationResult } from '@azure/msal-node'
import { mapGraphEvents, type GraphEvent } from './graph-map.ts'
import type { Repo } from './repo.ts'
import { addDaysISO, addMonthsISO, startOfWeekISO, todayISO } from '../src/domain/dates.ts'

export interface CalendarConfig {
  clientId?: string
  tenantId?: string
  timezone: string
  dataDir: string
  /**
   * 'browser': loopback sign-in in a browser window on this machine (local use).
   * 'device': the server shows a code to enter at microsoft.com/devicelogin (hosted, no browser on the server;
   * needs "Allow public client flows" in the app registration).
   */
  login: 'browser' | 'device'
}

export interface DeviceLogin {
  userCode: string
  verificationUri: string
  expiresAt: string
}

/** The part of MSAL the service uses; injectable for tests. */
export type SignInClient = Pick<PublicClientApplication, 'getTokenCache' | 'acquireTokenSilent' | 'acquireTokenInteractive' | 'acquireTokenByDeviceCode'>

/**
 * What went wrong, as a code the app can put into words: not_connected (no account), sign_in_expired (only a
 * new sign-in helps), graph_unreachable (network), graph_<status>, calendar_failed. The details go to the log.
 */
class CalendarError extends Error {
  readonly detail: unknown
  constructor(code: string, detail?: unknown) {
    super(code)
    this.detail = detail
  }
}

const LAST_SYNC = 'calendar_last_sync'
const LAST_ERROR = 'calendar_last_error'

const errorCode = (err: unknown) => (err as { errorCode?: string })?.errorCode
/** Microsoft answers invalid_grant for revoked or expired grants it does not mark as "interaction required". */
const isExpired = (err: unknown) => err instanceof InteractionRequiredAuthError || errorCode(err) === 'invalid_grant'

const SCOPES = ['Calendars.Read']
const ISO = /^\d{4}-\d{2}-\d{2}$/

function openBrowser(url: string): Promise<void> {
  const isWsl = existsSync('/proc/version') && /microsoft/i.test(readFileSync('/proc/version', 'utf8'))
  console.log('Microsoft 365 sign-in: a browser window should open. If not, open:\n' + url)
  const cmd =
    process.platform === 'win32'
      ? `start "" "${url}"`
      : process.platform === 'darwin'
        ? `open "${url}"`
        : isWsl
          ? `powershell.exe -NoProfile -Command Start-Process '${url.replace(/'/g, "''")}'`
          : `xdg-open "${url}"`
  exec(cmd, () => {})
  return Promise.resolve()
}

export interface CalendarService {
  routes: Hono
  /** Fetches the visible range and writes it into the database. A failure is logged, kept for /status and thrown. */
  syncNow: () => Promise<{ total: number; kept: number; removed: number; account: string | null; lastSync: string }>
  configured: boolean
}

/** Sync range: last week … five weeks ahead (covers the two-week plan and the review). */
export function syncRange(): { from: string; to: string } {
  const from = addDaysISO(startOfWeekISO(todayISO()), -7)
  return { from, to: addDaysISO(from, 7 + 35) }
}

/**
 * Microsoft 365 calendar (public client, loopback + PKCE). Routes are mounted at /api/calendar.
 * Without MS_CLIENT_ID / MS_TENANT_ID every route answers 503 not_configured, and the rest of Zendo keeps working.
 */
export function calendarService(cfg: CalendarConfig, repo: Repo, deps: { client?: SignInClient; fetch?: typeof fetch } = {}): CalendarService {
  const app = new Hono()
  if (!cfg.clientId || !cfg.tenantId) {
    app.all('*', (c) => c.json({ error: 'not_configured' }, 503))
    return { routes: app, configured: false, syncNow: async () => { throw new Error('not_configured') } }
  }
  const cacheFile = path.join(cfg.dataDir, 'msal-cache.json')
  const pca: SignInClient = deps.client ?? new PublicClientApplication({
    auth: { clientId: cfg.clientId, authority: `https://login.microsoftonline.com/${cfg.tenantId}` },
    cache: {
      cachePlugin: {
        beforeCacheAccess: async (ctx) => {
          if (existsSync(cacheFile)) ctx.tokenCache.deserialize(readFileSync(cacheFile, 'utf8'))
        },
        afterCacheAccess: async (ctx) => {
          if (!ctx.cacheHasChanged) return
          mkdirSync(cfg.dataDir, { recursive: true })
          writeFileSync(cacheFile, ctx.tokenCache.serialize(), { mode: 0o600 })
        },
      },
    },
  })

  const getAccount = async (): Promise<AccountInfo | undefined> => (await pca.getTokenCache().getAllAccounts())[0]

  const lastError = (): { error: string; at: string } | null => {
    const raw = repo.getMeta(LAST_ERROR)
    return raw ? (JSON.parse(raw) as { error: string; at: string }) : null
  }
  const needsSignIn = () => lastError()?.error === 'sign_in_expired'
  const clearError = () => repo.setMeta(LAST_ERROR, '')

  /** After a sign-in: that account is the one to use, also when it is not the one from before. */
  const signedIn = async (result: AuthenticationResult): Promise<void> => {
    clearError()
    const cache = pca.getTokenCache()
    for (const other of await cache.getAllAccounts()) if (result.account && other.homeAccountId !== result.account.homeAccountId) await cache.removeAccount(other)
  }

  const getToken = async (interactive: boolean): Promise<AuthenticationResult> => {
    const account = await getAccount()
    // Known to have expired: a token still in the cache would only be refused again.
    if (account && !(interactive && needsSignIn())) {
      try {
        const silent = await pca.acquireTokenSilent({ account, scopes: SCOPES })
        if (silent) return silent
      } catch (err) {
        if (!interactive) throw new CalendarError(isExpired(err) ? 'sign_in_expired' : 'graph_unreachable', err)
        console.log('Silent token refresh failed, signing in again:', (err as { errorCode?: string; message?: string })?.errorCode ?? (err as Error)?.message)
      }
    }
    if (!interactive) throw new CalendarError('not_connected')
    const result = await pca.acquireTokenInteractive({
      scopes: SCOPES,
      openBrowser,
      successTemplate: '<html><body style="font-family:sans-serif;padding:2rem">Zendo is connected. You can close this window.</body></html>',
      errorTemplate: '<html><body style="font-family:sans-serif;padding:2rem">Sign-in failed. Check the Zendo terminal.</body></html>',
    })
    if (!result) throw new CalendarError('sign_in_failed')
    await signedIn(result)
    return result
  }

  const fetchCalendarView = async (accessToken: string, from: string, to: string): Promise<GraphEvent[]> => {
    // Graph reads bounds without an offset as UTC and ignores the timezone header for them: ask for a day
    // more on each side, mapGraphEvents keeps only the local days from…to.
    let url: string | undefined =
      `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${encodeURIComponent(`${addDaysISO(from, -1)}T00:00:00`)}&endDateTime=${encodeURIComponent(`${addDaysISO(to, 1)}T23:59:59`)}` +
      `&$select=id,subject,start,end,showAs,sensitivity,isAllDay,isCancelled,isOnlineMeeting,onlineMeetingUrl,onlineMeeting,bodyPreview,location,seriesMasterId&$orderby=start/dateTime&$top=200`
    const items: GraphEvent[] = []
    while (url) {
      const headers = { Authorization: `Bearer ${accessToken}`, Prefer: `outlook.timezone="${cfg.timezone}"` }
      const res: Response = await (deps.fetch ?? fetch)(url, { headers }).catch((err: unknown) => {
        throw new CalendarError('graph_unreachable', err)
      })
      if (!res.ok) throw new CalendarError(res.status === 401 ? 'sign_in_expired' : `graph_${res.status}`, (await res.text()).slice(0, 300))
      const json = (await res.json()) as { value: GraphEvent[]; '@odata.nextLink'?: string }
      items.push(...json.value)
      url = json['@odata.nextLink']
    }
    return items
  }

  let saidNotConnected = false
  const sync: CalendarService['syncNow'] = async () => {
    const token = await getToken(false)
    const { from, to } = syncRange()
    const items = await fetchCalendarView(token.accessToken, from, to)
    // Linked meetings that leave the window stay as project history for 12 months (CAL-12).
    const result = repo.replaceEvents('m365', mapGraphEvents(items, { from, to }), { windowFrom: from, keepLinkedSince: addMonthsISO(todayISO(), -12) })
    const lastSync = new Date().toISOString()
    repo.setMeta(LAST_SYNC, lastSync)
    clearError()
    console.log(`Calendar: ${result.total} events synced (${from} … ${to}), ${result.kept} known, ${result.removed} removed`)
    return { ...result, account: token.account?.username ?? null, lastSync }
  }

  const syncNow: CalendarService['syncNow'] = async () => {
    try {
      return await sync()
    } catch (err) {
      const known = err instanceof CalendarError ? err : new CalendarError('calendar_failed', err)
      // Nobody has signed in (yet): not a failure, and once in the log is enough.
      if (known.message === 'not_connected') {
        if (!saidNotConnected) console.log('Calendar: no Microsoft 365 account connected, nothing to sync')
        saidNotConnected = true
        throw known
      }
      console.error(`Calendar: sync failed (${known.message}):`, known.detail instanceof Error ? known.detail.message : known.detail)
      repo.setMeta(LAST_ERROR, JSON.stringify({ error: known.message, at: new Date().toISOString() }))
      throw known
    }
  }

  // Device-code sign-in: /connect answers as soon as Microsoft hands out the code; the browser then polls
  // /status while the sign-in finishes here in the background.
  let deviceLogin: DeviceLogin | null = null
  let loginError: string | null = null
  const activeDeviceLogin = () => (deviceLogin && Date.parse(deviceLogin.expiresAt) > Date.now() ? deviceLogin : null)
  const startDeviceLogin = () =>
    new Promise<DeviceLogin>((resolve, reject) => {
      const active = activeDeviceLogin()
      if (active) return resolve(active)
      loginError = null
      pca
        .acquireTokenByDeviceCode({
          scopes: SCOPES,
          deviceCodeCallback: (r) => {
            deviceLogin = { userCode: r.userCode, verificationUri: r.verificationUri, expiresAt: new Date(Date.now() + r.expiresIn * 1000).toISOString() }
            console.log(`Microsoft 365 sign-in: ${r.message}`)
            resolve(deviceLogin)
          },
        })
        .then(async (result) => {
          // The code disappears together with the expired state: the browser waits for exactly that.
          if (result) await signedIn(result)
          deviceLogin = null
          console.log(`Microsoft 365 connected as ${result?.account?.username}`)
          await syncNow().catch(() => {}) // logged there
        })
        .catch((err) => {
          deviceLogin = null
          loginError = (err as { errorCode?: string })?.errorCode || (err as Error)?.message || 'sign_in_failed'
          console.error('Microsoft 365 sign-in failed:', (err as Error)?.message ?? err)
          reject(err)
        })
    })

  app.onError((err, c) => {
    if (!(err instanceof CalendarError)) console.error('Calendar error:', err)
    const code = err instanceof CalendarError ? err.message : (errorCode(err) ?? 'calendar_failed')
    return c.json({ error: code }, code === 'not_connected' || code === 'sign_in_expired' ? 401 : 500)
  })

  app.get('/status', async (c) => {
    const account = await getAccount()
    return c.json({
      connected: !!account,
      account: account?.username ?? null,
      lastSync: repo.getMeta(LAST_SYNC) || null,
      needsSignIn: !!account && needsSignIn(),
      lastError: account ? lastError() : null,
      pending: activeDeviceLogin(),
      loginError,
    })
  })
  app.post('/sync', async (c) => c.json(await syncNow()))
  app.post('/connect', async (c) => {
    if (cfg.login === 'device') return c.json({ connected: false, account: null, pending: await startDeviceLogin() })
    const result = await getToken(true)
    console.log(`Microsoft 365 connected as ${result.account?.username}`)
    const synced = await syncNow().catch(() => null) // logged there
    return c.json({ connected: true, account: result.account?.username ?? null, lastSync: synced?.lastSync ?? null })
  })
  app.post('/disconnect', async (c) => {
    const account = await getAccount()
    if (account) await pca.getTokenCache().removeAccount(account)
    if (existsSync(cacheFile)) unlinkSync(cacheFile)
    repo.setMeta(LAST_SYNC, '')
    clearError()
    return c.json({ connected: false, account: null })
  })
  app.get('/events', async (c) => {
    const from = c.req.query('from') ?? ''
    const to = c.req.query('to') ?? ''
    if (!ISO.test(from) || !ISO.test(to) || from > to) return c.json({ error: 'bad_range' }, 400)
    const token = await getToken(false)
    const items = await fetchCalendarView(token.accessToken, from, to)
    const events = mapGraphEvents(items, { from, to })
    console.log(`Calendar: ${events.length} events (${from} … ${to})`)
    return c.json({ events, from, to, account: token.account?.username ?? null })
  })
  return { routes: app, configured: true, syncNow }
}

/** Sync at start (when signed in) and then every `minutes`; failures are logged by syncNow and retried next time. */
export function startCalendarSyncJob(service: CalendarService, minutes: number): void {
  if (!service.configured || minutes <= 0) return
  const run = () => void service.syncNow().catch(() => {})
  setTimeout(run, 3000).unref()
  setInterval(run, minutes * 60 * 1000).unref()
}
