import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, openDb, setMeta } from './db.ts'
import { Repo } from './repo.ts'

/** A copy of the program with its own .env and data, started from somewhere else – as Claude Desktop does. */
const root = fileURLToPath(new URL('..', import.meta.url))
const tmp = mkdtempSync(path.join(tmpdir(), 'zendo-stdio-'))
const program = path.join(tmp, 'zendo')
const elsewhere = path.join(tmp, 'elsewhere')
const stamp = '2026-01-01T08:00:00.000Z'
const project = (id: string, name: string, over = {}) => ({ id, name, notes: '', goals: [], status: 'active', color: 'sage', createdAt: stamp, updatedAt: stamp, ...over })

function seed(dir: string, names: [string, object?][]) {
  mkdirSync(dir, { recursive: true })
  const db = openDb(path.join(dir, 'zendo.db'))
  new Repo(db).applyChanges({ upserts: { projects: names.map(([n, over], i) => project(`p${i}`, n, over)) }, deletes: {} } as never)
  closeDb(db)
}

async function run(env: Record<string, string> = {}, cwd = elsewhere) {
  const transport = new StdioClientTransport({ command: process.execPath, args: ['--no-warnings', path.join(program, 'server', 'mcp-stdio.ts')], cwd, env: { PATH: process.env.PATH!, ...env }, stderr: 'pipe' })
  let stderr = ''
  transport.stderr!.on('data', (d) => (stderr += String(d)))
  const client = new Client({ name: 'test', version: '1' })
  const connected = await client.connect(transport).then(() => true, () => false)
  let projects = ''
  if (connected) projects = JSON.stringify(await client.callTool({ name: 'project_list', arguments: {} }))
  await client.close()
  return { connected, projects, stderr }
}

beforeAll(() => {
  cpSync(path.join(root, 'server'), path.join(program, 'server'), { recursive: true })
  cpSync(path.join(root, 'src'), path.join(program, 'src'), { recursive: true })
  cpSync(path.join(root, 'package.json'), path.join(program, 'package.json'))
  symlinkSync(path.join(root, 'node_modules'), path.join(program, 'node_modules'))
})
beforeEach(() => {
  for (const d of ['data', '.env']) rmSync(path.join(program, d), { recursive: true, force: true })
  rmSync(elsewhere, { recursive: true, force: true })
  mkdirSync(elsewhere)
})
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('MCP over stdio, started from another folder', () => {
  it('uses the .env and the data next to the program', async () => {
    writeFileSync(path.join(program, '.env'), 'ZENDO_MCP_HIDE_PRIVATE=1\n')
    seed(path.join(program, 'data'), [['Metro'], ['Umzug', { private: true }]])
    const r = await run()
    expect(r.projects).toContain('Metro')
    expect(r.projects).not.toContain('Umzug')
    expect(r.stderr).toContain('private items hidden')
    expect(r.stderr).toContain(path.join(program, 'data', 'zendo.db'))
    expect(readdirSync(elsewhere)).toEqual([])
  }, 20_000)

  it('says so when private items are visible', async () => {
    seed(path.join(program, 'data'), [['Umzug', { private: true }]])
    const r = await run()
    expect(r.projects).toContain('Umzug')
    expect(r.stderr).toContain('private items VISIBLE')
  }, 20_000)

  it('takes a relative ZENDO_DATA_DIR from the folder it was started in', async () => {
    seed(path.join(elsewhere, 'mine'), [['Hier']])
    seed(path.join(program, 'data'), [['Dort']])
    expect((await run({ ZENDO_DATA_DIR: 'mine' })).projects).toContain('Hier')
  }, 20_000)

  it('writes nothing more once a newer version has updated the database', async () => {
    seed(path.join(program, 'data'), [['Metro']])
    const transport = new StdioClientTransport({ command: process.execPath, args: ['--no-warnings', path.join(program, 'server', 'mcp-stdio.ts')], cwd: elsewhere, env: { PATH: process.env.PATH! }, stderr: 'ignore' })
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(transport)
    const add = () => client.callTool({ name: 'inbox_add', arguments: { items: ['note'] } })
    expect((await add()).isError).toBeFalsy()
    const db = openDb(path.join(program, 'data', 'zendo.db'))
    setMeta(db, 'data_version', '99')
    const refused = await add()
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toContain('restart')
    expect((await client.callTool({ name: 'inbox_list', arguments: {} })).isError).toBeFalsy()
    expect(db.prepare('SELECT count(*) AS n FROM inbox_items').get()).toEqual({ n: 1 })
    await client.close()
    closeDb(db)
  }, 20_000)

  it('creates no database: it stops and says where it looked', async () => {
    const r = await run()
    expect(r.connected).toBe(false)
    expect(r.stderr).toContain(`no Zendo database at ${path.join(program, 'data', 'zendo.db')}`)
    expect(existsSync(path.join(program, 'data'))).toBe(false)
    expect(readdirSync(elsewhere)).toEqual([])
  }, 20_000)

  it('reads another .env, or none, when told to', async () => {
    writeFileSync(path.join(program, '.env'), 'ZENDO_MCP_HIDE_PRIVATE=1\n')
    writeFileSync(path.join(elsewhere, 'other.env'), 'ZENDO_DATA_DIR=mine\n')
    seed(path.join(program, 'data'), [['Dort']])
    seed(path.join(elsewhere, 'mine'), [['Hier']])
    expect((await run({ ZENDO_ENV_FILE: '' })).stderr).toContain('private items VISIBLE')
    expect((await run({ ZENDO_ENV_FILE: 'other.env' })).projects).toContain('Hier')
  }, 20_000)
})
