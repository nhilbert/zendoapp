import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { InteractionRequiredAuthError, ServerError } from '@azure/msal-node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { calendarService, type CalendarConfig, type SignInClient } from './calendar.ts'
import { openDb } from './db.ts'
import { Repo } from './repo.ts'
import { addDaysISO, todayISO } from '../src/domain/dates.ts'

interface Account {
  username: string
  homeAccountId: string
}
const ME: Account = { username: 'me@example.com', homeAccountId: '1' }
const expired = () => new InteractionRequiredAuthError('refresh_token_expired', 'c')

/** Microsoft's side: which accounts are cached, how a silent renewal and Graph answer. */
function setup(cfg: Partial<CalendarConfig> = {}, accounts: Account[] = [ME]) {
  const ms = {
    accounts,
    silent: async (): Promise<unknown> => ({ accessToken: 'token', account: ms.accounts[0] }),
    graph: async (): Promise<Response> => Response.json({ value: [{ id: 'g1', subject: 'Jour fixe', start: { dateTime: `${addDaysISO(todayISO(), 1)}T09:00:00` }, end: { dateTime: `${addDaysISO(todayISO(), 1)}T10:00:00` }, showAs: 'busy' }] }),
    interactive: 0,
    /** resolves the running device-code sign-in */
    finish: (() => {}) as (a: Account) => void,
    fail: (() => {}) as (err: unknown) => void,
  }
  const signedIn = (account: Account) => {
    ms.accounts = [...ms.accounts.filter((a) => a.homeAccountId !== account.homeAccountId), account]
    ms.silent = async () => ({ accessToken: 'token', account })
    return { accessToken: 'token', account }
  }
  const client = {
    getTokenCache: () => ({
      getAllAccounts: async () => ms.accounts,
      removeAccount: async (a: Account) => void (ms.accounts = ms.accounts.filter((x) => x.homeAccountId !== a.homeAccountId)),
    }),
    acquireTokenSilent: () => ms.silent(),
    acquireTokenInteractive: async () => {
      ms.interactive++
      return signedIn(ME)
    },
    acquireTokenByDeviceCode: (req: { deviceCodeCallback: (r: unknown) => void }) => {
      req.deviceCodeCallback({ userCode: 'ABC', verificationUri: 'https://microsoft.com/devicelogin', expiresIn: 900, message: '' })
      return new Promise((resolve, reject) => {
        ms.finish = (a) => resolve(signedIn(a))
        ms.fail = reject
      })
    },
  } as unknown as SignInClient
  const repo = new Repo(openDb(':memory:'))
  const service = calendarService({ clientId: 'c', tenantId: 't', timezone: 'UTC', dataDir: mkdtempSync(path.join(tmpdir(), 'zendo-cal-')), login: 'browser', ...cfg }, repo, { client, fetch: (() => ms.graph()) as typeof fetch })
  const get = async (p: string, method = 'GET'): Promise<Record<string, unknown>> => {
    const res = await service.routes.request(p, { method })
    return { http: res.status, ...((await res.json()) as Record<string, unknown>) }
  }
  return { ms, repo, service, get, status: () => get('/status') }
}

let log: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('calendar sync', () => {
  it('stores the events and the time, without an error', async () => {
    const { service, repo, status } = setup()
    await service.syncNow()
    expect(repo.loadState().events.map((e) => e.title)).toEqual(['Jour fixe'])
    expect(await status()).toMatchObject({ connected: true, account: 'me@example.com', needsSignIn: false, lastError: null, lastSync: expect.any(String) })
  })

  it.each([
    ['an expired refresh token', expired],
    ['a grant Microsoft no longer accepts', () => new ServerError('invalid_grant', 'c', 'AADSTS50173')],
  ])('%s: a new sign-in is needed, logged and kept', async (_, error) => {
    const { ms, service, status } = setup()
    await service.syncNow()
    const before = (await status()).lastSync
    ms.silent = () => Promise.reject(error())
    await expect(service.syncNow()).rejects.toThrow('sign_in_expired')
    expect(await status()).toMatchObject({ connected: true, needsSignIn: true, lastError: { error: 'sign_in_expired', at: expect.any(String) }, lastSync: before })
    expect(log).toHaveBeenCalledTimes(1)
  })

  it.each<[string, string, (ms: ReturnType<typeof setup>['ms']) => void]>([
    ['no network while renewing the token', 'graph_unreachable', (ms) => (ms.silent = () => Promise.reject(new Error('getaddrinfo ENOTFOUND')))],
    ['no network to Graph', 'graph_unreachable', (ms) => (ms.graph = () => Promise.reject(new TypeError('fetch failed')))],
    ['Graph is down', 'graph_503', (ms) => (ms.graph = async () => new Response('secret details', { status: 503 }))],
  ])('%s is not a lost sign-in', async (_, code, breakIt) => {
    const { ms, service, get, status } = setup()
    await service.syncNow()
    const good = ms.silent
    const goodGraph = ms.graph
    breakIt(ms)
    const answer = await get('/sync', 'POST')
    expect(answer).toEqual({ http: 500, error: code })
    expect(await status()).toMatchObject({ connected: true, needsSignIn: false, lastError: { error: code } })
    expect(log).toHaveBeenCalled()
    ms.silent = good
    ms.graph = goodGraph
    await service.syncNow()
    expect(await status()).toMatchObject({ lastError: null })
  })

  it('a token Graph refuses needs a new sign-in', async () => {
    const { ms, get, status } = setup()
    ms.graph = async () => new Response('', { status: 401 })
    expect(await get('/sync', 'POST')).toEqual({ http: 401, error: 'sign_in_expired' })
    expect(await status()).toMatchObject({ needsSignIn: true })
    // the cached token would only be refused again: this has to go through the browser
    ms.graph = async () => Response.json({ value: [] })
    expect(await get('/connect', 'POST')).toMatchObject({ connected: true, account: 'me@example.com' })
    expect(ms.interactive).toBe(1)
    expect(await status()).toMatchObject({ needsSignIn: false, lastError: null })
  })

  it('without an account there is nothing to report', async () => {
    const { service, status } = setup({}, [])
    await expect(service.syncNow()).rejects.toThrow('not_connected')
    expect(await status()).toMatchObject({ connected: false, needsSignIn: false, lastError: null, lastSync: null })
  })
})

describe('signing in again with a device code', () => {
  const lost = async () => {
    const ctx = setup({ login: 'device' })
    ctx.ms.silent = () => Promise.reject(expired())
    await ctx.service.syncNow().catch(() => {})
    return ctx
  }

  it('works without disconnecting first and shows the code meanwhile', async () => {
    const { ms, get, status, repo } = await lost()
    expect(await get('/connect', 'POST')).toMatchObject({ pending: { userCode: 'ABC' } })
    expect(await status()).toMatchObject({ connected: true, needsSignIn: true, pending: { userCode: 'ABC' } })
    ms.finish(ME)
    await vi.waitFor(async () => expect(await status()).toMatchObject({ pending: null, needsSignIn: false }))
    await vi.waitFor(() => expect(repo.loadState().events).toHaveLength(1))
  })

  it('a different account takes the place of the old one', async () => {
    const { ms, get, status } = await lost()
    await get('/connect', 'POST')
    ms.finish({ username: 'new@example.com', homeAccountId: '2' })
    await vi.waitFor(async () => expect(await status()).toMatchObject({ account: 'new@example.com', pending: null }))
    expect(ms.accounts).toHaveLength(1)
  })

  it('a failed attempt is reported and the old state stays', async () => {
    const { ms, get, status } = await lost()
    await get('/connect', 'POST')
    ms.fail(Object.assign(new Error('x'), { errorCode: 'authorization_declined' }))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ pending: null, needsSignIn: true, loginError: 'authorization_declined' }))
  })
})

it('disconnecting on purpose leaves no sync time and no error behind', async () => {
  const { ms, service, get, status } = setup()
  await service.syncNow()
  ms.silent = () => Promise.reject(expired())
  await service.syncNow().catch(() => {})
  await get('/disconnect', 'POST')
  expect(await status()).toMatchObject({ connected: false, needsSignIn: false, lastError: null, lastSync: null })
})
