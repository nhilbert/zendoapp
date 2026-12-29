import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { type AddressInfo, connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { checkStart } from './config.ts'

const SECRET = 'a'.repeat(32)
const HOSTED = { ZENDO_HOST: '0.0.0.0', ZENDO_PUBLIC_URL: 'https://zendo.example.com', ZENDO_OAUTH_USERS: 'me@example.com', ZENDO_PROXY_SECRET: SECRET }

describe('checkStart', () => {
  it('starts on this machine only without any setup', () => {
    for (const ZENDO_HOST of [undefined, '', '127.0.0.1', '127.0.1.1', 'localhost', '::1']) expect(checkStart({ ZENDO_HOST })).toEqual({ refuse: null, warnings: [] })
  })

  it('starts hosted when address, users and proxy secret are set', () => {
    expect(checkStart(HOSTED)).toEqual({ refuse: null, warnings: [] })
    expect(checkStart({ ...HOSTED, ZENDO_HOST: undefined })).toEqual({ refuse: null, warnings: [] })
  })

  it('refuses beyond loopback and names exactly what is missing, the order and the way out', () => {
    const { refuse } = checkStart({ ZENDO_HOST: '0.0.0.0' })
    for (const name of ['ZENDO_PUBLIC_URL is not set', 'ZENDO_OAUTH_USERS is not set', 'ZENDO_PROXY_SECRET is not set', 'first put the secret into Caddy', 'ZENDO_ALLOW_INSECURE=1']) expect(refuse).toContain(name)
    for (const name of ['ZENDO_PUBLIC_URL', 'ZENDO_OAUTH_USERS', 'ZENDO_PROXY_SECRET'] as const) {
      for (const empty of [undefined, ' ']) {
        const one = checkStart({ ...HOSTED, [name]: empty }).refuse!
        expect(one.match(/ZENDO_\w+ is not set/g)).toEqual([`${name} is not set`])
      }
    }
    expect(checkStart({ ...HOSTED, ZENDO_OAUTH_USERS: ' , ' }).refuse).toContain('ZENDO_OAUTH_USERS is not set')
  })

  it('refuses with a public address on loopback too: a proxy may forward to it', () => {
    expect(checkStart({ ZENDO_PUBLIC_URL: 'https://zendo.example.com' }).refuse).toContain('ZENDO_OAUTH_USERS is not set')
  })

  it('refuses short secrets when hosted and never prints them', () => {
    for (const name of ['ZENDO_PROXY_SECRET', 'ZENDO_MCP_TOKEN', 'ZENDO_CAPTURE_TOKEN']) {
      const { refuse } = checkStart({ ...HOSTED, [name]: 'b'.repeat(31) })
      expect(refuse).toContain(`${name} is shorter than 32 characters`)
      expect(refuse).toContain('openssl rand -hex 32')
      expect(refuse).not.toContain('bbbb')
      expect(checkStart({ ...HOSTED, [name]: 'b'.repeat(32) }).refuse).toBeNull()
    }
  })

  it('only warns about a short token on this machine', () => {
    const r = checkStart({ ZENDO_MCP_TOKEN: 'short' })
    expect(r.refuse).toBeNull()
    expect(r.warnings.join()).toContain('ZENDO_MCP_TOKEN is shorter')
  })

  it('starts with a loud warning when that is asked for', () => {
    const r = checkStart({ ZENDO_HOST: '0.0.0.0', ZENDO_ALLOW_INSECURE: '1' })
    expect(r.refuse).toBeNull()
    expect(r.warnings.join()).toContain('Whoever reaches it can read and change everything')
    expect(r.warnings.join()).toContain('ZENDO_OAUTH_USERS is not set')
    expect(checkStart({ ZENDO_HOST: '0.0.0.0', ZENDO_ALLOW_INSECURE: 'yes' }).refuse).not.toBeNull()
  })

  it('refuses a public address that is none', () => {
    for (const ZENDO_PUBLIC_URL of ['zendo.example.com', 'ftp://zendo.example.com']) expect(checkStart({ ...HOSTED, ZENDO_PUBLIC_URL, ZENDO_ALLOW_INSECURE: '1' }).refuse).toContain('not a web address')
  })
})

describe('the server', () => {
  it('stops with the message before it touches the data', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'zendo-start-'))
    const root = fileURLToPath(new URL('..', import.meta.url))
    const p = spawn(process.execPath, ['--no-warnings', 'server/index.ts'], { cwd: root, env: { PATH: process.env.PATH, ZENDO_ENV_FILE: '', ZENDO_HOST: '0.0.0.0', ZENDO_PORT: '0', ZENDO_DATA_DIR: path.join(dir, 'data') } })
    let err = ''
    p.stderr.on('data', (d) => (err += String(d)))
    const code = await new Promise((resolve) => p.once('exit', resolve))
    expect(code).toBe(1)
    expect(err).toContain('Zendo does not start')
    expect(existsSync(path.join(dir, 'data'))).toBe(false)
    rmSync(dir, { recursive: true })
  }, 20_000)
})

it('stops within Docker’s ten seconds and closes the database although a connection stays open', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zendo-stop-'))
  const root = fileURLToPath(new URL('..', import.meta.url))
  const port = await new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      s.close(() => resolve(port))
    })
  })
  const p = spawn(process.execPath, ['--no-warnings', 'server/index.ts'], { cwd: root, env: { PATH: process.env.PATH, ZENDO_ENV_FILE: '', ZENDO_PORT: String(port), ZENDO_DATA_DIR: dir } })
  try {
    const exit = new Promise((resolve) => p.once('exit', (code, signal) => resolve(code ?? signal)))
    await new Promise<void>((resolve) => p.stdout.on('data', (d) => String(d).includes('Zendo server on') && resolve()))
    const silent = connect(port, '127.0.0.1')
    silent.on('error', () => {})
    await new Promise<void>((resolve) => silent.once('connect', () => resolve()))
    p.kill('SIGTERM')
    const giveUp = setTimeout(() => p.kill('SIGKILL'), 9000)
    expect(await exit).toBe(0)
    clearTimeout(giveUp)
    silent.destroy()
    expect(readdirSync(dir).filter((f) => f.startsWith('zendo.db'))).toEqual(['zendo.db'])
  } finally {
    p.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)
