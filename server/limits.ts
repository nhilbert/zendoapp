import type { MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'

const KB = 1024
const MB = 1024 * KB

/** The largest request body per area; the first match counts, the last one is for /oauth, /trmnl and everything else. */
const LIMITS: [RegExp, number][] = [
  // everything at once (import) and the queue of a browser that was offline for long
  [/^\/api\/(state|changes)$/, 25 * MB],
  [/^\/api\/inbox$/, 64 * KB],
  [/^\/(api|mcp)(\/|$)/, 1 * MB],
  [/./, 16 * KB],
]

/**
 * Answers 413 to a body that is too large, before a route reads it. Bodies without a content-length are counted
 * while they arrive and dropped at the limit.
 */
export function limitBodies(): MiddlewareHandler {
  const limits = LIMITS.map(([path, maxSize]) => ({ path, check: bodyLimit({ maxSize, onError: (c) => c.json({ error: 'too_large' }, 413) }) }))
  return (c, next) => limits.find((l) => l.path.test(c.req.path))!.check(c, next)
}
