import { describe, expect, it } from 'vitest'
import { normalizeBookmarkPosition } from './bookmarkNavigation'

describe('normalizeBookmarkPosition', () => {
  it('keeps fractional progress in the 0..1 form', () => {
    expect(normalizeBookmarkPosition(0.42)).toBe(0.42)
  })

  it('decodes Legado bookmark positions stored on a 0..10000 scale', () => {
    expect(normalizeBookmarkPosition(5000)).toBe(0.5)
    // 1 是 0..10000 里的 0.01%，不能被旧的小数分支当成 100%。
    expect(normalizeBookmarkPosition(1)).toBeCloseTo(0.0001, 6)
  })

  it('clamps invalid positions to the chapter start or end', () => {
    expect(normalizeBookmarkPosition(undefined)).toBe(0)
    expect(normalizeBookmarkPosition(Number.NaN)).toBe(0)
    expect(normalizeBookmarkPosition(-2)).toBe(0)
    expect(normalizeBookmarkPosition(12000)).toBe(1)
  })
})
