import type { Book } from '../types'

/** 图片媒体类型位。 */
export const BOOK_TYPE_IMAGE = 1 << 6
/** 音频媒体类型位（Legado `BookType.audio`）。 */
export const BOOK_TYPE_AUDIO = 1 << 5
/** 旧数据用 2 表示图片书源。 */
const LEGACY_BOOK_SOURCE_TYPE_IMAGE = 2
const LEGACY_BOOK_SOURCE_TYPE_AUDIO = 1

const BOOK_TYPE_VIDEO = 1 << 2
const BOOK_TYPE_TEXT = 1 << 3
const BOOK_TYPE_WEB_FILE = 1 << 7
const KNOWN_MEDIA_TYPES =
  BOOK_TYPE_VIDEO | BOOK_TYPE_TEXT | BOOK_TYPE_AUDIO | BOOK_TYPE_IMAGE | BOOK_TYPE_WEB_FILE

/** 判断是否使用漫画阅读模式；书籍类型优先于书源类型。 */
export function isImageBook(
  book: Pick<Book, 'type'> | null | undefined,
  bookSourceType?: number | null,
): boolean {
  const type = Number(book?.type || 0)
  if (type === LEGACY_BOOK_SOURCE_TYPE_IMAGE) return true
  if ((type & BOOK_TYPE_IMAGE) !== 0) return true
  if ((type & KNOWN_MEDIA_TYPES) !== 0) return false
  return bookSourceType === 2
}

/** 判断是否使用听书播放模式；书籍类型优先于书源类型。 */
export function isAudioBook(
  book: Pick<Book, 'type'> | null | undefined,
  bookSourceType?: number | null,
): boolean {
  const type = Number(book?.type || 0)
  if (type === LEGACY_BOOK_SOURCE_TYPE_AUDIO) return true
  if ((type & KNOWN_MEDIA_TYPES) !== 0) return (type & BOOK_TYPE_AUDIO) !== 0
  return bookSourceType === 1
}

function mediaBitsOf(value: number): number {
  if (value === LEGACY_BOOK_SOURCE_TYPE_AUDIO) return BOOK_TYPE_AUDIO
  if (value === LEGACY_BOOK_SOURCE_TYPE_IMAGE) return BOOK_TYPE_IMAGE
  return value & KNOWN_MEDIA_TYPES
}

/** 合并脚本检测出的媒体类型；没有变化或检测值无效时返回 null。 */
export function mergeDetectedBookType(
  current: number | null | undefined,
  detected: number | null | undefined,
): number | null {
  if (detected == null) return null
  const raw = Number(detected)
  if (!Number.isFinite(raw) || raw <= 0) return null
  const detectedMedia = mediaBitsOf(raw)
  if (!detectedMedia) return null
  const value = Number(current || 0)
  if (mediaBitsOf(value) === detectedMedia) return null
  const flags = value & ~KNOWN_MEDIA_TYPES
  return flags | detectedMedia
}
