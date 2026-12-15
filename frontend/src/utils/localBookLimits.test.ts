import { describe, expect, it } from 'vitest'
import {
  localBookLimitError,
  localBookLimitValuesEqual,
  isValidLocalBookLimit,
} from './localBookLimits'

const defaults = { txtMb: 50, epubMb: 80, pdfMb: 100 }

describe('localBookLimits', () => {
  it('accepts integers inside the allowed range', () => {
    expect(localBookLimitError(defaults, 1, 1024)).toBeNull()
    expect(isValidLocalBookLimit(1, 1, 1024)).toBe(true)
    expect(isValidLocalBookLimit(1024, 1, 1024)).toBe(true)
  })

  it('rejects zero, negatives, floats, NaN and values over the cap', () => {
    expect(isValidLocalBookLimit(0, 1, 1024)).toBe(false)
    expect(isValidLocalBookLimit(-1, 1, 1024)).toBe(false)
    expect(isValidLocalBookLimit(1.5, 1, 1024)).toBe(false)
    expect(isValidLocalBookLimit(Number.NaN, 1, 1024)).toBe(false)
    expect(isValidLocalBookLimit(1025, 1, 1024)).toBe(false)
  })

  it('reports the format whose limit is invalid', () => {
    expect(localBookLimitError({ ...defaults, epubMb: 0 }, 1, 1024)).toBe(
      'EPUB 上限需为 1–1024 MB 之间的整数',
    )
    expect(localBookLimitError({ ...defaults, pdfMb: 2000 }, 1, 1024)).toBe(
      'PDF 上限需为 1–1024 MB 之间的整数',
    )
  })

  it('compares all three fields', () => {
    expect(localBookLimitValuesEqual(defaults, { ...defaults })).toBe(true)
    expect(localBookLimitValuesEqual(defaults, { ...defaults, epubMb: 200 })).toBe(false)
  })
})
