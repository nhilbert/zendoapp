import { STORE_VERSION } from '@/domain/migrations'

/** Fetch wrapper for the local Zendo server (reached through the Vite proxy in dev, same origin in production). */
export class ServiceUnavailable extends Error {
  constructor() {
    super('service_unavailable')
  }
}
export class NotConfigured extends Error {
  constructor() {
    super('not_configured')
  }
}
/** The request ran into its timeout: for sync the server is just unavailable, AI calls can say what happened. */
export class RequestTimeout extends ServiceUnavailable {
  constructor() {
    super()
    this.message = 'timeout'
  }
}
/** Hosted behind a login: the proxy answers API calls with 401 login_required once the session has expired. */
export class SignInRequired extends Error {
  constructor() {
    super('login_required')
  }
}

/** The server runs another version of Zendo than this tab: reloading fetches the current one. */
export class OutdatedApp extends Error {
  constructor() {
    super('outdated_client')
  }
}

/** The request is bigger than the server (or a proxy before it) accepts. */
export class TooLarge extends Error {
  constructor() {
    super('too_large')
  }
}

/** The server answered and did not do it: nothing has changed there. Any other failure of a write leaves that open. */
export class Refused extends Error {}
export const isRefusal = (err: unknown): boolean => err instanceof Refused || err instanceof SignInRequired || err instanceof OutdatedApp || err instanceof TooLarge

export async function api<T>(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), init?.timeoutMs ?? 8000)
  let res: Response
  let text: string
  try {
    res = await fetch(path, { ...init, signal: controller.signal, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}), 'x-zendo': '1', 'x-zendo-schema': String(STORE_VERSION) } })
    text = await res.text() // within the time limit: an answer can also get stuck halfway
  } catch {
    throw controller.signal.aborted ? new RequestTimeout() : new ServiceUnavailable()
  } finally {
    window.clearTimeout(timer)
  }
  // 502/504 come from the Vite proxy when the server is not running.
  if (res.status === 502 || res.status === 504) throw new ServiceUnavailable()
  if (!res.ok) {
    let body: { error?: string } = {}
    try {
      body = (JSON.parse(text) ?? {}) as typeof body
    } catch {
      /* not from Zendo but from a proxy before it */
    }
    if (res.status === 401 && body.error === 'login_required') throw new SignInRequired()
    if (res.status === 409 && body.error === 'outdated_client') throw new OutdatedApp()
    if (res.status === 413) throw new TooLarge()
    if (res.status === 503 && body.error === 'not_configured') throw new NotConfigured()
    if (res.status === 503) throw new ServiceUnavailable()
    if (body.error) throw new Refused(body.error)
    throw new Error(`${res.status} ${res.statusText}`)
  }
  return JSON.parse(text) as T
}
