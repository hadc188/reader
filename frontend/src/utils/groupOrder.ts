export interface GroupReorderTarget {
  targetId: number
  placement: 'before' | 'after'
}

export function resolveGroupReorderTarget(
  originalIds: readonly number[],
  orderedIds: readonly number[],
  draggedId: number,
): GroupReorderTarget | null {
  const from = originalIds.indexOf(draggedId)
  const to = orderedIds.indexOf(draggedId)
  if (from < 0 || to < 0 || from === to) return null
  if (to > from) {
    const targetId = orderedIds[to - 1]
    return targetId === undefined ? null : { targetId, placement: 'after' }
  }
  const targetId = orderedIds[to + 1]
  return targetId === undefined ? null : { targetId, placement: 'before' }
}
