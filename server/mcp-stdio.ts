/**
 * Zendo MCP server over stdio, for agents that start a local process (Claude Desktop, Claude Code):
 *
 *   npm run mcp        uses data/zendo.db (or ZENDO_DATA_DIR) on this machine
 *
 * The agent decides which folder this runs in, so .env and data/ are looked up next to the program. It opens the
 * same SQLite database as the Zendo server (WAL allows both at once); the app shows the changes on its next refresh. Logs go to stderr, stdout belongs to the protocol.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { openDb } from './db.ts'
import { BadRequest, Repo } from './repo.ts'
import { dataVersion } from './upgrade.ts'
import { STORE_VERSION } from '../src/domain/migrations.ts'
import { createMcpServer } from './mcp.ts'
import { dataDir, loadEnv } from './config.ts'

loadEnv()

const DB_FILE = path.resolve(dataDir(process.env), 'zendo.db')
// A new, empty database here would swallow what the agent captures: only the Zendo server creates one.
if (!existsSync(DB_FILE)) {
  console.error(`Zendo MCP: no Zendo database at ${DB_FILE}. Start Zendo once (npm start), or set ZENDO_DATA_DIR to the folder that holds zendo.db.`)
  process.exit(1)
}
const hidePrivate = process.env.ZENDO_MCP_HIDE_PRIVATE === '1'
const db = openDb(DB_FILE)
/** This process can outlive an update of Zendo: records in the old shape must not get into a database that was brought up to date. */
const beforeWrite = () => {
  if (dataVersion(db) !== STORE_VERSION) throw new BadRequest('Zendo was updated while this process was running, so nothing was written. Please restart the Zendo MCP server (restart the agent, or reconnect it).')
}
const server = createMcpServer(new Repo(db), { hidePrivate, beforeWrite })
await server.connect(new StdioServerTransport())
console.error(`Zendo MCP (stdio) on ${DB_FILE} · private items ${hidePrivate ? 'hidden from the agent' : 'VISIBLE to the agent (ZENDO_MCP_HIDE_PRIVATE=1 hides them)'}`)
