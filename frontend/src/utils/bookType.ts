import type { Book } from '../types'

/** 图片媒体类型位。 */
export const BOOK_TYPE_IMAGE = 1 << 6
/** 音频媒体类型位（Legado `BookType.audio`）。 */
export const BOOK_TYPE_AUDIO = 1 << 5
/** 旧数据用 2 表示图片书源。 */
const LEGACY_BOOK_SOURCE_TYPE_IMAGE = 2
/** 旧数据 / 旧脚本用 1 表示音频书源（对应 `book.upType()` 的 1 → 32）。 */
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

/** 取出 `type` / 脚本写入值里的媒体位；无法识别时为 0。 */
function mediaBitsOf(value: number): number {
  if (value === LEGACY_BOOK_SOURCE_TYPE_AUDIO) return BOOK_TYPE_AUDIO
  if (value === LEGACY_BOOK_SOURCE_TYPE_IMAGE) return BOOK_TYPE_IMAGE
  return value & KNOWN_MEDIA_TYPES
}

/**
 * 把「检测到的类型」合并进当前书籍类型，返回新的 type 值；没有变化时返回 null。
 *
 * 检测来源有两类：
 * - 书源目录脚本写的 `book.type`（如喜马拉雅类有声源的 `book.type = 32`，或旧式 `1`）；
 * - 正文本身就是一个音频直链（纯 URL / `<audio>` 标签）时按音频处理。
 *
 * 只有检测值带有明确的媒体位才合并，`0` / 空值视为「没有检测结论」保持原样。
 */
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
  const currentMedia = mediaBitsOf(value)
  if (currentMedia === detectedMedia) return null
  // 保留非媒体标志位，只替换媒体位。
  const flags = value & ~KNOWN_MEDIA_TYPES
  return flags | detectedMedia
}
