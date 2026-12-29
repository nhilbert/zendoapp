/**
 * Turns the pre-commit guard on (.githooks) after `npm install` in a git checkout. Started by "prepare" in
 * package.json, which also runs where this file, git or a checkout is missing (Dockerfile): it must never fail there.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' })
if (!process.env.CI && existsSync('.git')) {
  let chosen = ''
  try {
    chosen = git('config', '--get', 'core.hooksPath').trim()
  } catch {
    /* none set */
  }
  if (!chosen) git('config', 'core.hooksPath', '.githooks')
}
