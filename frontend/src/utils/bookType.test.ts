import { describe, expect, it } from 'vitest'
import { isImageBook } from './bookType'

describe('isImageBook', () => {
  it('优先识别 Legado Book.type 的图片位', () => {
    expect(isImageBook({ type: 64 }, 0)).toBe(true)
    expect(isImageBook({ type: 64 | 256 }, 0)).toBe(true)
  })

  it('已有明确媒体类型时不被书源类型覆盖', () => {
    expect(isImageBook({ type: 8 }, 2)).toBe(false)
  })

  it('旧桌面书记录没有媒体位时按当前书源类型回退', () => {
    expect(isImageBook({ type: 0 }, 2)).toBe(true)
    expect(isImageBook(undefined, 2)).toBe(true)
    expect(isImageBook({ type: 1 }, 0)).toBe(false)
  })

  it('识别 Legado 数据库迁移前的图片类型 2', () => {
    expect(isImageBook({ type: 2 })).toBe(true)
  })
})
