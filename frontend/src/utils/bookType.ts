import type { Book } from '../types'

/** 图片媒体类型位。 */
export const BOOK_TYPE_IMAGE = 1 << 6
/** 旧数据用 2 表示图片书源。 */
const LEGACY_BOOK_SOURCE_TYPE_IMAGE = 2

const BOOK_TYPE_VIDEO = 1 << 2
const BOOK_TYPE_TEXT = 1 << 3
const BOOK_TYPE_AUDIO = 1 << 5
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
  if ((type & KNOWN_MEDIA_TYPES) !== 0) return (type & BOOK_TYPE_AUDIO) !== 0
  return bookSourceType === 1
}
