import { describe, expect, it } from 'vitest'
import { resolveGroupReorderTarget } from './groupOrder'

describe('resolveGroupReorderTarget', () => {
  it('maps a preview order back to one store move', () => {
    expect(resolveGroupReorderTarget([1, 2, 3, 4], [2, 3, 1, 4], 1))
      .toEqual({ targetId: 3, placement: 'after' })
    expect(resolveGroupReorderTarget([1, 2, 3, 4], [3, 1, 2, 4], 3))
      .toEqual({ targetId: 1, placement: 'before' })
    expect(resolveGroupReorderTarget([1, 2, 3], [1, 3, 2], 2))
      .toEqual({ targetId: 3, placement: 'after' })
    expect(resolveGroupReorderTarget([1, 2, 3], [1, 2, 3], 2)).toBeNull()
  })
})
