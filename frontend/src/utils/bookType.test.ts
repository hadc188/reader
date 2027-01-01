import { describe, expect, it } from 'vitest'
import { BOOK_TYPE_AUDIO, BOOK_TYPE_IMAGE, isAudioBook, isImageBook, mergeDetectedBookType } from './bookType'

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

  it('treats the legacy numeric type 1 as an audio book', () => {
    expect(isAudioBook({ type: 1 })).toBe(true)
    // 旧式音频标记下不会被书源类型否掉
    expect(isAudioBook({ type: 1 }, 0)).toBe(true)
  })
})

describe('mergeDetectedBookType', () => {
  it('adopts audio detected by a toc script for a book previously stored as text', () => {
    expect(mergeDetectedBookType(8, 32)).toBe(BOOK_TYPE_AUDIO)
    expect(mergeDetectedBookType(0, 32)).toBe(BOOK_TYPE_AUDIO)
    expect(mergeDetectedBookType(8, 1)).toBe(BOOK_TYPE_AUDIO)
  })

  it('keeps unrelated flag bits while replacing the media bits', () => {
    expect(mergeDetectedBookType(8 | 256, 32)).toBe(BOOK_TYPE_AUDIO | 256)
  })

  it('returns null when nothing changes or the detected value carries no media type', () => {
    expect(mergeDetectedBookType(32, 32)).toBeNull()
    expect(mergeDetectedBookType(32, 1)).toBeNull()
    expect(mergeDetectedBookType(8, 0)).toBeNull()
    expect(mergeDetectedBookType(8, null)).toBeNull()
    expect(mergeDetectedBookType(8, undefined)).toBeNull()
    expect(mergeDetectedBookType(8, 8)).toBeNull()
  })

  it('recognizes image detection as well', () => {
    expect(mergeDetectedBookType(8, 64)).toBe(BOOK_TYPE_IMAGE)
    expect(mergeDetectedBookType(8, 2)).toBe(BOOK_TYPE_IMAGE)
  })
})
