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
