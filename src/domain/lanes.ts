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
