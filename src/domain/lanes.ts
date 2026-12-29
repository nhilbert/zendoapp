/**
 * Side-by-side lanes for items that overlap in time (minutes of the day): each cluster of overlaps is
 * split into as many equal lanes as it needs. Used by the timeline on Today and by the TRMNL display.
 */
export function layoutLanes<T extends { start: number; end: number }>(items: T[]): { item: T; lane: number; of: number }[] {
  const out: { item: T; lane: number; of: number }[] = []
  let cluster: typeof out = []
  let ends: number[] = []
  let clusterEnd = -Infinity
  const flush = () => {
    for (const x of cluster) x.of = ends.length
    out.push(...cluster)
    cluster = []
    ends = []
  }
  for (const item of [...items].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (item.start >= clusterEnd) flush()
    let lane = ends.findIndex((end) => end <= item.start)
    if (lane < 0) lane = ends.push(0) - 1
    ends[lane] = item.end
    clusterEnd = Math.max(clusterEnd, item.end)
    cluster.push({ item, lane, of: 0 })
  }
  flush()
  return out
}

/** Share of the width that items at the edge get. */
const EDGE = 0.2

/**
 * The same for items of two kinds: where one that only runs alongside (`atEdge`, a meeting shown as "free")
 * overlaps the others, it moves to a narrow strip at the right and leaves them the rest. Shares of the width, 0 to 1.
 */
export function layoutWithEdge<T extends { start: number; end: number }>(items: T[], atEdge: (item: T) => boolean): { item: T; left: number; width: number }[] {
  const out: { item: T; left: number; width: number }[] = []
  const place = (group: T[], from: number, share: number) => {
    for (const { item, lane, of } of layoutLanes(group)) out.push({ item, left: from + (lane / of) * share, width: share / of })
  }
  const flush = (cluster: T[]) => {
    const edge = cluster.filter(atEdge)
    if (!edge.length || edge.length === cluster.length) return place(cluster, 0, 1)
    place(cluster.filter((x) => !atEdge(x)), 0, 1 - EDGE)
    place(edge, 1 - EDGE, EDGE)
  }
  let cluster: T[] = []
  let clusterEnd = -Infinity
  for (const item of [...items].sort((a, b) => a.start - b.start)) {
    if (item.start >= clusterEnd) {
      flush(cluster)
      cluster = []
    }
    cluster.push(item)
    clusterEnd = Math.max(clusterEnd, item.end)
  }
  flush(cluster)
  return out
}

type Placed<T> = { item: T; left: number; width: number }

/** Where tasks begin when nothing asks for another share; one meeting beside tasks ends there. */
const MEETINGS = 0.38

/**
 * A day of meetings (left) and tasks (right) as shares of the width. Meetings no task overlaps get all of it;
 * where the two meet, the line between them moves with how many lie side by side on each side.
 */
export function layoutDay<M extends { start: number; end: number }, T extends { start: number; end: number }>(meetings: M[], tasks: T[], atEdge: (meeting: M) => boolean): { meetings: Placed<M>[]; tasks: Placed<T>[] } {
  const out = { meetings: [] as Placed<M>[], tasks: [] as Placed<T>[] }
  let ms: M[] = []
  let ts: T[] = []
  const flush = () => {
    const across = (items: { start: number; end: number }[]) => Math.max(0, ...layoutLanes(items).map((x) => x.of))
    const [m, n] = [across(ms.filter((x) => !atEdge(x))) || 1, across(ts)]
    const line = !ts.length ? 1 : m === 1 && n < 3 ? MEETINGS : Math.min(0.6, Math.max(0.3, m / (m + n)))
    for (const x of layoutWithEdge(ms, atEdge)) out.meetings.push({ item: x.item, left: x.left * line, width: x.width * line })
    const from = ms.length ? line : MEETINGS
    for (const { item, lane, of } of layoutLanes(ts)) out.tasks.push({ item, left: from + (lane / of) * (1 - from), width: (1 - from) / of })
    ms = []
    ts = []
  }
  const all = [...meetings.map((x) => ({ x, put: () => ms.push(x) })), ...tasks.map((x) => ({ x, put: () => ts.push(x) }))].sort((a, b) => a.x.start - b.x.start)
  let end = -Infinity
  for (const { x, put } of all) {
    if (x.start >= end) flush()
    put()
    end = Math.max(end, x.end)
  }
  flush()
  return out
}
