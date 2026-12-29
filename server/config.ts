/**
 * What the server decides from its environment before it opens the data: whether it may start at all.
 * Pure functions, so every combination can be tested (server/config.test.ts).
 */
export type Env = Record<string, string | undefined>

export const MIN_SECRET_LENGTH = 32

/** Comma-separated list, empty entries dropped. */
export const list = (v?: string): string[] => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean)

const isLoopback = (host: string) => host === 'localhost' || host === '::1' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)
const isWebUrl = (v: string) => URL.canParse(v) && /^https?:$/.test(new URL(v).protocol)

export interface StartCheck {
  /** Set: the server must not start; the text says what is missing and what to do. */
  refuse: string | null
  warnings: string[]
}

/**
 * Zendo has no login of its own. On this machine only (loopback, no public address) that is fine. As soon as
 * others may reach it, it starts only with everything that tells the owner apart from them: the public
 * address, the allowed users and the secret that proves a request came through the login proxy – and with
 * tokens nobody can guess. ZENDO_ALLOW_INSECURE=1 starts it anyway (a closed test network).
 */
export function checkStart(env: Env): StartCheck {
  const value = (name: string) => env[name]?.trim() ?? ''
  const publicUrl = value('ZENDO_PUBLIC_URL')
  const host = value('ZENDO_HOST')
  const exposed = !!host && !isLoopback(host)
  const hosted = exposed || !!publicUrl

  // Not even ZENDO_ALLOW_INSECURE can start with an address that is none.
  if (publicUrl && !isWebUrl(publicUrl)) return { refuse: `Zendo does not start: ZENDO_PUBLIC_URL is not a web address (${publicUrl}). Expected something like https://zendo.example.com`, warnings: [] }

  const missing: string[] = []
  if (hosted) {
    if (!publicUrl) missing.push('ZENDO_PUBLIC_URL is not set: the public address, e.g. https://zendo.example.com')
    if (!list(env.ZENDO_OAUTH_USERS).length) missing.push('ZENDO_OAUTH_USERS is not set: the e-mail address(es) that may use Zendo, as signed in at the login proxy')
    if (!value('ZENDO_PROXY_SECRET')) missing.push('ZENDO_PROXY_SECRET is not set: the secret Caddy adds to every request (new one: openssl rand -hex 32)')
  }
  const short = ['ZENDO_PROXY_SECRET', 'ZENDO_MCP_TOKEN', 'ZENDO_CAPTURE_TOKEN']
    .filter((name) => value(name) && value(name).length < MIN_SECRET_LENGTH)
    .map((name) => `${name} is shorter than ${MIN_SECRET_LENGTH} characters (new one: openssl rand -hex 32)`)

  if (!hosted) return { refuse: null, warnings: short }
  const problems = [...missing, ...short]
  if (!problems.length) return { refuse: null, warnings: [] }
  const listed = problems.map((p) => `  - ${p}`).join('\n')
  if (value('ZENDO_ALLOW_INSECURE') === '1') {
    return { refuse: null, warnings: [`!!! ZENDO_ALLOW_INSECURE=1: Zendo starts although it can be reached from outside this machine and\n${listed}\n!!! Whoever reaches it can read and change everything. Never use this on a network you do not control.`] }
  }
  const why = exposed ? `it listens on ${host}, not only on this machine` : 'ZENDO_PUBLIC_URL is set'
  return {
    refuse:
      `Zendo does not start: ${why}, so it needs a complete setup.\n${listed}\n` +
      'Order that does not lock you out: first put the secret into Caddy and reload it, then set the values for Zendo and start it (docs/mcp.md, "Safe rollout").\n' +
      'Only for a closed test network: ZENDO_ALLOW_INSECURE=1 starts Zendo without this protection.',
    warnings: [],
  }
}
