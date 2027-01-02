import { describe, expect, it } from 'vitest'
import { isAudioBook, isImageBook, mergeDetectedBookType } from './bookType'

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

describe('isAudioBook', () => {
  it('uses the audio media bit', () => {
    expect(isAudioBook({ type: 32 }, 0)).toBe(true)
    expect(isAudioBook({ type: 32 | 256 }, 0)).toBe(true)
    expect(isAudioBook({ type: 8 }, 1)).toBe(false)
  })

  it('falls back to the source type only when the book type is unknown', () => {
    expect(isAudioBook({ type: 0 }, 1)).toBe(true)
    expect(isAudioBook(undefined, 1)).toBe(true)
    expect(isAudioBook({ type: 64 }, 1)).toBe(false)
    expect(isAudioBook({ type: 0 }, 0)).toBe(false)
  })

  it('recognizes the legacy audio type value 1', () => {
    expect(isAudioBook({ type: 1 }, 0)).toBe(true)
  })
})

describe('mergeDetectedBookType', () => {
  it('replaces text media bits with an audio detection', () => {
    expect(mergeDetectedBookType(8, 32)).toBe(32)
    expect(mergeDetectedBookType(1, 32)).toBeNull()
  })

  it('keeps non-media flags and ignores empty detections', () => {
    expect(mergeDetectedBookType(8 | 256, 32)).toBe(32 | 256)
    expect(mergeDetectedBookType(8, 0)).toBeNull()
    expect(mergeDetectedBookType(32, 32)).toBeNull()
  })
})
