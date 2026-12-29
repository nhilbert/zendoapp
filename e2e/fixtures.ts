import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test as base } from '@playwright/test'

const HEADERS = { 'content-type': 'application/json', 'x-zendo': '1' }

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })

/** A Zendo server of its own per test: temporary data, can be stopped and started again on the same address. */
export class Zendo {
  private proc: ChildProcess | null = null
  readonly url: string
  readonly dataDir = mkdtempSync(path.join(tmpdir(), 'zendo-e2e-'))
  private port: number
  constructor(port: number) {
    this.port = port
    this.url = `http://127.0.0.1:${port}`
  }

  /** env: more settings for the server, e.g. { ZENDO_TRMNL: '1' }. */
  async start(env: Record<string, string> = {}): Promise<void> {
    const all: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: this.dataDir, TZ: 'Europe/Berlin', ZENDO_PORT: String(this.port), ZENDO_DATA_DIR: this.dataDir, ZENDO_ENV_FILE: '', ...env }
    this.proc = spawn(process.execPath, ['--no-warnings', 'server/index.ts'], { env: all, stdio: ['ignore', 'ignore', 'inherit'] })
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${this.url}/api/health`).then((r) => r.ok, () => false)) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('the test server did not start')
  }

  async stop(): Promise<void> {
    const p = this.proc
    this.proc = null
    if (!p || p.exitCode !== null || p.signalCode !== null) return
    const gone = new Promise((r) => p.once('exit', r))
    p.kill('SIGTERM')
    await gone
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests look into arbitrary records
  async state(): Promise<any> {
    return (await fetch(`${this.url}/api/state`, { headers: HEADERS })).json()
  }

  /** Writes records as another device would. */
  async change(upserts: Record<string, unknown[]>, rest: Record<string, unknown> = {}): Promise<Response> {
    return fetch(`${this.url}/api/changes`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ upserts, deletes: {}, ...rest }) })
  }

  /** As if the data folder had not been mounted: the next start finds no database. */
  loseData(): void {
    for (const f of readdirSync(this.dataDir)) rmSync(path.join(this.dataDir, f), { recursive: true, force: true })
  }

  async dispose(): Promise<void> {
    await this.stop()
    rmSync(this.dataDir, { recursive: true, force: true })
  }
}

export const test = base.extend<{ zendo: Zendo }>({
  zendo: async ({}, use) => {
    const zendo = new Zendo(await freePort())
    await zendo.start()
    await use(zendo)
    await zendo.dispose()
  },
})
export { expect } from '@playwright/test'

const stamp = '2026-01-01T08:00:00.000Z'
export const project = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, notes: '', goals: [], status: 'active', color: 'sage', createdAt: stamp, updatedAt: stamp, ...over })
export const task = (id: string, over: Record<string, unknown> = {}) => ({ id, title: id, projectId: null, status: 'next', priority: 'normal', notes: [], order: 1000, createdAt: stamp, updatedAt: stamp, ...over })
export const event = (id: string, date: string, start: string, end: string, over: Record<string, unknown> = {}) => ({ id, title: id, date, start, end, kind: 'online', projectId: null, source: 'manual', ...over })
/** Today in the browser's time zone (playwright.config.ts). */
export const today = () => new Intl.DateTimeFormat('sv', { timeZone: 'Europe/Berlin' }).format(new Date())
