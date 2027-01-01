import { invoke, Channel } from '@tauri-apps/api/core'
import { get, post, invokeEnvelope, invokeUpload } from './invoke'
import { isTauriRuntime } from './transport'
import { readerOrigin } from './scheme'
import { FILE_NAME_HEADER, encodeFileName } from './uploadHeader'
import type { ApiResponse, Book, BookChapter, BookGroup } from '../types'

export function getBookshelf() {
  return get<Book[]>('/getBookshelf').then((r) => r.data)
}

/**
 * 书架 + 缓存章数。
 *
 * `prefetch` 控制「目录缓存缺失时后端顺带联网抓一遍目录」：
 * - 书架/缓存管理页需要（true，缺省）—— 顺便把各书目录缓存建起来；
 * - 阅读页只要一个数字（离线横幅的"已缓存 N 章"），传 false，避免几十本书
 *   各自发起详情/目录请求、和在读章节的正文抢连接池与书源限速额度。
 *
 * 两侧传参方式不同：桌面端这个命令的参数是**顶层** `prefetch`（没有 `req`
 * 包装），要走 `invokeEnvelope`；Web 端是 GET query（与其它读接口一致），
 * 走 `get()`。用通用 `get()` 塞给桌面端会变成 `{ req: {...} }`，命令会报
 * 缺少参数；反过来在 Web 端用 `invokeEnvelope` 会以 POST 发出，而这条路由
 * 只注册了 GET，直接 405（只有真实浏览器会踩到）。
 */
export function getBookshelfWithCacheInfo(options: { prefetch?: boolean } = {}) {
  const prefetch = options.prefetch !== false
  if (isTauriRuntime()) {
    return invokeEnvelope<Book[]>('get_shelf_book_with_cache_info', { prefetch })
  }
  return get<Book[]>('/getShelfBookWithCacheInfo', { params: { prefetch } }).then((r) => r.data)
}

export function saveBook(book: Partial<Book>) {
  return post<Book>('/saveBook', book).then((r) => r.data)
}

export function saveBooks(books: Partial<Book>[]) {
  return post<Book[]>('/saveBooks', books).then((r) => r.data)
}

/**
 * 本地书籍上传。
 *
 * 文件名走 header（IPC header 值只能是 ASCII，中文名先 percent-encode，
 * Rust 侧 `decode_header_file_name` 还原）；字节作为顶层 payload 走 Tauri 的
 * octet-stream 快速通道，避免被 JSON 序列化成十进制数字数组。
 */
export async function uploadTxtBook(file: File) {
  return invokeUpload<Book>('upload_txt_book', { [FILE_NAME_HEADER]: encodeFileName(file.name) }, file)
}

export async function uploadEpubBook(file: File) {
  return invokeUpload<Book>('upload_epub_book', { [FILE_NAME_HEADER]: encodeFileName(file.name) }, file)
}

export async function uploadPdfBook(file: File) {
  return invokeUpload<Book>('upload_pdf_book', { [FILE_NAME_HEADER]: encodeFileName(file.name) }, file)
}

export interface LocalBookFolderImportFile {
  path: string
  book: Book | null
  error: string | null
}

/** 桌面端一次导入文件夹。Rust 内部完成枚举、读取与解析，避免大文件经 WebView。 */
export function importLocalBookFolder(path: string) {
  return invokeEnvelope<LocalBookFolderImportFile[]>('import_local_book_folder', { path })
}

export function deleteBook(book: Partial<Book>) {
  return post<string>('/deleteBook', book).then((r) => r.data)
}

export function deleteBooks(books: Partial<Book>[]) {
  return post<{ deleted: number }>('/deleteBooks', books).then((r) => r.data)
}

export interface DeleteBooksProgress {
  stage: 'deleting' | 'removed' | 'cleanup' | 'files' | 'done'
  current: number
  total: number
  failed: number
  removedUrls: string[]
}

export interface DeleteBooksResult {
  deleted: number
  removedUrls: string[]
  cacheCleanupFailed: number
  fileCleanupFailed: number
}

/**
 * 桌面端批量删除。书架记录落盘后逐本清理缓存，随后清理本地文件。
 *
 * 返回的 `removedUrls` 是后端真实匹配并删除的书，不能用选中集代替：
 * 旧书架数据可能按书名/作者匹配，也可能在请求前已被其他操作移走。
 */
export function deleteBooksWithProgress(
  books: Partial<Book>[],
  onProgress?: (progress: DeleteBooksProgress) => void,
): Promise<DeleteBooksResult> {
  if (!isTauriRuntime()) {
    return deleteBooks(books).then((result) => ({
      ...result,
      removedUrls: books.flatMap((book) => book.bookUrl ? [book.bookUrl] : []),
      cacheCleanupFailed: 0,
      fileCleanupFailed: 0,
    }))
  }
  const channel = new Channel<DeleteBooksProgress>()
  channel.onmessage = (progress) => onProgress?.(progress)
  return invoke<ApiResponse<DeleteBooksResult>>('delete_books_with_progress', {
    req: books,
    onProgress: channel,
  }).then((res) => {
    if (!res.isSuccess) throw new Error(res.errorMsg || '批量删除失败')
    return res.data
  })
}

export function getBookInfo(url: string, origin?: string) {
  return post<Book>('/getBookInfo', { url, bookSourceUrl: origin }).then((r) => r.data)
}

export interface ChapterListParams {
  bookUrl?: string
  tocUrl?: string
  bookSourceUrl?: string
  refresh?: number
}

export interface ChapterListResult {
  chapters: BookChapter[]
  /** 后端检测或书架记录里的书籍媒体类型（Legado `Book.type` 位域，如 32 = 有声书）。 */
  bookType?: number
}

/**
 * `/getChapterList` 返回形态归一。
 *
 * 书源类型为 0、靠目录脚本 `book.type = 32` 标出有声书的源需要把检测结果
 * 带回前端，因此远端书籍返回 `{ chapters, bookType }`；本地书等旧路径仍是
 * 裸数组，这里两种都接受。
 */
function normalizeChapterListPayload(payload: unknown): ChapterListResult {
  if (Array.isArray(payload)) {
    return { chapters: payload as BookChapter[] }
  }
  if (payload && typeof payload === 'object') {
    const record = payload as { chapters?: unknown; bookType?: unknown }
    return {
      chapters: Array.isArray(record.chapters) ? record.chapters as BookChapter[] : [],
      ...(typeof record.bookType === 'number' && Number.isFinite(record.bookType)
        ? { bookType: record.bookType }
        : {}),
    }
  }
  return { chapters: [] }
}

export function getChapterListWithMeta(params: ChapterListParams): Promise<ChapterListResult> {
  return post<BookChapter[] | ChapterListResult>('/getChapterList', params)
    .then((r) => normalizeChapterListPayload(r.data))
}

export function getChapterList(params: ChapterListParams) {
  return getChapterListWithMeta(params).then((result) => result.chapters)
}

/** 章节加载阶段（与后端 `ContentLoadStage` 一致）。 */
export type ContentLoadStage = 'fetching' | 'parsing' | 'caching'

export function getBookContent(params: {
  bookUrl?: string
  chapterUrl?: string
  bookSourceUrl?: string
  /** 本章标题：后端据此剥掉正文开头自带的重复标题（见 strip_leading_content_title） */
  chapterTitle?: string
  /** 卷标题章标记：后端遇到 `isVolume && url.startsWith(title)` 的合成地址直接回空串 */
  isVolume?: boolean
  index?: number
  refresh?: number
  /** 加载阶段回调：让「书源脚本 / 段评解析」这类长耗时可见 */
  onStage?: (stage: ContentLoadStage) => void
}) {
  const { onStage, ...req } = params

  // Web 端没有 Channel, 走通用 HTTP 传输; 桌面端保留 Channel 以显示加载阶段。
  // 这是唯一需要"双实现"的接口 —— 其余接口的签名在两侧完全一致。
  if (!isTauriRuntime()) {
    return post<string>('/getBookContent', req).then((r) => r.data)
  }

  // 后端命令的 Channel 参数是必需的（Tauri 不支持 Option<Channel>），
  // 所以不关心进度时也要传一个通道，忽略其消息即可。
  const channel = new Channel<{ stage?: ContentLoadStage }>()
  if (onStage) {
    channel.onmessage = (payload) => {
      if (payload?.stage) onStage(payload.stage)
    }
  }
  return invoke<ApiResponse<string>>('get_book_content', { req, onStage: channel }).then((res) => {
    if (!res.isSuccess) throw new Error(res.errorMsg || '加载章节失败')
    return res.data as string
  })
}

export function saveBookProgress(params: {
  bookUrl: string
  index: number
  position?: number
}) {
  return post<string>('/saveBookProgress', params).then((r) => r.data)
}

export function deleteBookCache(bookUrl: string) {
  return post('/deleteBookCache', { bookUrl }).then((r) => r.data)
}

export function getCachedChapterUrls(bookUrl: string, chapterUrls: string[]) {
  return post<string[]>('/getCachedChapterUrls', { bookUrl, chapterUrls }).then((r) => r.data)
}

/** 已缓存章节的可见字数：返回 `[章节地址, 字数]` 二元组。 */
export function getChapterWordCounts(bookUrl: string, chapterUrls: string[]) {
  return post<[string, number][]>('/getChapterWordCounts', { bookUrl, chapterUrls }).then((r) => r.data)
}

// ─── Groups ───
export function getBookGroups() {
  return get<BookGroup[]>('/getBookGroups').then((r) => r.data)
}

export function saveBookGroup(group: BookGroup) {
  return post<string>('/saveBookGroup', group).then((r) => r.data)
}

/** 整表覆盖分组列表。
 *
 *  与 `saveBookGroup` 的区别很重要: 后者是 upsert —— `groupId` 为 0 时后端会
 *  分配一个新 id 再 push, 逐个写入既可能凭空多出分组, 也无法表达「以这份列表
 *  为准」。恢复备份时必须用这个, 才能保证分组 id 与备份里一致
 *  (书架的 `group` 位域引用的是这些 id)。 */
export function saveBookGroupOrder(groups: BookGroup[]) {
  return post<string>('/saveBookGroupOrder', groups).then((r) => r.data)
}

export function deleteBookGroup(groupId: number) {
  return post<string>('/deleteBookGroup', { groupId }).then((r) => r.data)
}

/** 批量删除分组。一次 IPC 完成, 避免逐个删除时的 N 次全量重写。 */
export function deleteBookGroups(groupIds: number[]) {
  return post<{ removed: number }>('/deleteBookGroups', { groupIds }).then((r) => r.data)
}

export function saveBookGroupId(bookUrl: string, groupId: number) {
  return post<string>('/saveBookGroupId', { bookUrl, groupId }).then((r) => r.data)
}

/** 只更新目标书的位域，后端在写锁内读改写，不会覆盖整份书架快照。 */
export function setBooksGroupMask(bookUrls: string[], groupMask: number) {
  return post<{ updated: number; changed: boolean; groupMask: number }>(
    '/setBooksGroupMask',
    { bookUrls, groupMask },
  ).then((r) => r.data)
}

/**
 * 重拉书源详情并写回书架（手机端详情页「刷新」）。
 * `getBookInfo` 只返回详情，不落库。
 */
export function refreshBookInfo(url: string, origin?: string) {
  return post<Book>('/refreshBookInfo', { url, bookSourceUrl: origin }).then((r) => r.data)
}

export function setBookSource(params: {
  bookUrl: string
  newUrl: string
  bookSourceUrl: string
  name?: string
  author?: string
  coverUrl?: string
  intro?: string
  kind?: string
  latestChapterTitle?: string
  durChapterIndex?: number
  durChapterTitle?: string
  durChapterPos?: number
  durChapterTime?: number
}) {
  return post<Book>('/setBookSource', params).then((r) => r.data)
}

// ─── Cover helper ───
/**
 * 封面地址在本机是否可用。
 *
 * 手机端自定义封面是本地文件路径（`/storage/...`、`content://`），
 * `use_default_cover` 是 Legado 的「默认封面」魔法值 —— 桌面端都取不到，
 * 按「没有封面」处理；http(s) 与本应用自己的资源路径可用。
 */
export function isUsableCoverUrl(coverUrl?: string) {
  const value = (coverUrl ?? '').trim()
  if (!value || value === 'use_default_cover') return false
  if (value.startsWith('http://') || value.startsWith('https://')) return true
  return value.startsWith('/reader3/')
    || value.startsWith('/local-pdf/')
    || value.startsWith('/files?')
}

/**
 * 把书源封面地址转成 reader 协议的 `/cover` 地址。
 *
 * `source` 是该书所属书源的 `origin`（= `bookSourceUrl`），只在书源封面
 * 需要 `coverDecodeJs` 解密时才起作用：后端拿它反查书源并执行解密规则。
 * 缺省时后端会按封面地址在书架里反查，所以老调用点不改也能工作。
 */
export function getCoverUrl(coverUrl?: string, source?: string) {
  if (!coverUrl) return ''
  if (coverUrl.startsWith('/reader3/localEpubAsset')) {
    const [, rawQuery = ''] = coverUrl.split('?')
    const params = new URLSearchParams(rawQuery)
    const bookUrl = params.get('bookUrl') ?? ''
    const path = params.get('path') ?? ''
    return `${readerOrigin}/epub?bookUrl=${encodeURIComponent(bookUrl)}&path=${encodeURIComponent(path)}`
  }
  // 本应用自己存的文件(自定义封面)已经是可直接访问的 reader 协议地址,
  // 必须原样返回 —— 下面那条分支会把它当成远端地址再包一层 /cover,
  // 结果必然 404(封面显示不出来)。
  if (coverUrl.startsWith(`${readerOrigin}/`)) {
    return coverUrl
  }
  if (coverUrl.startsWith('http') || coverUrl.startsWith('/')) {
    const query = `path=${encodeURIComponent(coverUrl)}`
    const origin = source?.trim()
    // 本地 PDF 封面走 /local-pdf/ 前缀，与书源无关。
    if (!origin || coverUrl.startsWith('/local-pdf/')) {
      return `${readerOrigin}/cover?${query}`
    }
    return `${readerOrigin}/cover?${query}&source=${encodeURIComponent(origin)}`
  }
  return coverUrl
}
