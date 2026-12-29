import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** The guards of the public repository: scripts/check-secrets.sh and what `npm install` sets up (package.json, prepare). */
const dir = mkdtempSync(path.join(tmpdir(), 'zendo-tooling-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

// Neither the developer's git configuration nor a hook this runs in may play a part.
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && k !== 'CI')), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } as NodeJS.ProcessEnv
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' })
const script = path.resolve('scripts/check-secrets.sh')
const check = (...args: string[]) => spawnSync('sh', [script, ...args], { cwd: dir, env, encoding: 'utf8' }).status
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  writeFileSync(path.join(dir, file), text)
  git('add', '-A', '-f')
}

beforeEach(() => {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir)
  git('init', '-q')
})

describe('check-secrets.sh', () => {
  // Put together here, so that this file is no hit itself.
  const hex = 'a1b2c3d4'.repeat(8)
  const refused: [string, string, string][] = [
    ['an Anthropic key', 'notes.md', `sk-ant-${'api03'.repeat(4)}`],
    ['a secret of this app', 'deploy.yml', `ZENDO_PROXY_SECRET: ${hex}`],
    ['a token of this app', 'run.sh', `export ZENDO_MCP_TOKEN='${hex}'`],
    ['a base64 secret in JSON', 'config.json', `{"SESSION_SECRET": "${'Ab3+/x9Z'.repeat(5)}="}`],
    ['a bearer header', 'docs/try.md', `curl -H 'Authorization: Bearer ${hex}'`],
    ['a login proxy cookie secret', 'oauth2-proxy.cfg', `cookie_secret = "${'Ab3x9Zq1'.repeat(4)}"`],
    ['an Azure client secret', 'azure.txt', `abc8Q~${'x1Y_z.2-'.repeat(5)}`],
  ]
  const passes: [string, string, string][] = [
    ['a value read from the environment', 'a.ts', 'const PROXY_SECRET = process.env.ZENDO_PROXY_SECRET?.trim() || undefined'],
    ['a placeholder', '.env.example', '# ZENDO_PROXY_SECRET=\nZENDO_MCP_TOKEN=\n'],
    ['a generated one', 'ci.yml', 'ZENDO_PROXY_SECRET=$(openssl rand -hex 32)'],
    ['a commit id', 'log.md', hex],
    ['a sentence', 'b.md', 'Bearer tokens are checked; the token is stored as a hash.'],
  ]
  for (const mode of ['staged', '--tracked']) {
    const run = () => (mode === 'staged' ? check() : check(mode))
    it.each(refused)(`${mode}: refuses %s`, (_, file, text) => {
      put(file, `first\n${text}\n`)
      expect(run()).toBe(1)
    })
    it.each(passes)(`${mode}: lets %s pass`, (_, file, text) => {
      put(file, `${text}\n`)
      expect(run()).toBe(0)
    })
    it.each(['data/zendo.db', '.env', '.env.local', 'cal.ics', 'cal.ics.txt', 'zendo.db.bak', 'zendo.db.restoring', 'exports/week.txt', 'backups/today', 'before-restore-2026/zendo'])(`${mode}: refuses the file %s`, (file) => {
      put(file, 'x\n')
      expect(run()).toBe(1)
    })
    it.each(['src/data.ts', 'server/backup.ts', 'docs/exports.md'])(`${mode}: lets the file %s pass`, (file) => {
      put(file, 'x\n')
      expect(run()).toBe(0)
    })
  }

  it('sees staged lines whatever git is configured to show', () => {
    put('a.txt', `ZENDO_MCP_TOKEN=${hex}\n`)
    git('config', 'color.ui', 'always')
    expect(check()).toBe(1)
    git('config', 'diff.external', 'true')
    expect(check()).toBe(1)
  })
})

describe('npm install', () => {
  const prepare = (over: NodeJS.ProcessEnv = {}) => spawnSync('npm', ['run', '--silent', 'prepare'], { cwd: dir, env: { ...env, ...over }, encoding: 'utf8' })
  const hooks = () => spawnSync('git', ['config', '--local', 'core.hooksPath'], { cwd: dir, env, encoding: 'utf8' }).stdout.trim()
  beforeEach(() => cpSync('package.json', path.join(dir, 'package.json')))
  const withScripts = () => cpSync('scripts', path.join(dir, 'scripts'), { recursive: true })

  it('turns the pre-commit guard on in a checkout, and leaves another choice alone', () => {
    withScripts()
    expect(prepare().status).toBe(0)
    expect(hooks()).toBe('.githooks')
    git('config', 'core.hooksPath', 'mine')
    expect(prepare().status).toBe(0)
    expect(hooks()).toBe('mine')
  })

  it('does nothing in CI, without git, and where only package.json is there (Dockerfile)', () => {
    const quiet = (r: ReturnType<typeof prepare>) => expect([r.status, r.stdout, r.stderr]).toEqual([0, '', ''])
    quiet(prepare())
    withScripts()
    quiet(prepare({ CI: 'true' }))
    expect(hooks()).toBe('')
    rmSync(path.join(dir, '.git'), { recursive: true })
    quiet(prepare())
  })
})
