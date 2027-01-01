import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Book } from '../types'
import {
  getBookContent,
  getBookInfo,
  getChapterList,
  getChapterListWithMeta,
  saveBook,
  saveBookProgress,
} from '../api/bookshelf'
import { useAppStore } from './app'
import { useBookshelfStore } from './bookshelf'
import { useReaderStore } from './reader'

vi.mock('../api/bookshelf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/bookshelf')>()
  return {
    ...actual,
    getChapterList: vi.fn(),
    getChapterListWithMeta: vi.fn(),
    getBookInfo: vi.fn(),
    getBookContent: vi.fn(),
    saveBook: vi.fn(),
    saveBookProgress: vi.fn(),
  }
})

const AUDIO_URL = 'http://audiopay.cos.tx.xmcdn.com/download/1.0.0/storages/8bc7/x.m4a?buy_key=a&sign=b&timestamp=1'

function audioBook(overrides: Partial<Book> = {}): Book {
  return {
    name: '有声测试书',
    author: '主播',
    origin: 'https://www.ximalaya.com',
    bookUrl: 'http://mobile.ximalaya.com/mobile/others/ca/album/track/124994802/true/1/200',
    tocUrl: 'http://mobile.ximalaya.com/mobile/others/ca/album/track/124994802/true/1/200',
    type: 8,
    ...overrides,
  }
}

function stubLocalStorage() {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
}

describe('audio book detection when opening a book', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    stubLocalStorage()
    vi.mocked(getChapterList).mockReset()
    vi.mocked(getChapterListWithMeta).mockReset()
    vi.mocked(getBookInfo).mockReset()
    vi.mocked(getBookContent).mockReset()
    vi.mocked(saveBook).mockReset()
    vi.mocked(saveBookProgress).mockReset()
    vi.mocked(saveBookProgress).mockResolvedValue('ok')
    vi.mocked(saveBook).mockImplementation(async (book) => book as Book)
    useAppStore().setOnlineStatus(false)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('adopts the audio type reported by the toc script (bookSourceType=0 audio sources)', async () => {
    const reader = useReaderStore()
    const book = audioBook()
    vi.mocked(getChapterListWithMeta).mockResolvedValue({
      chapters: [{ title: '第1集 离家', url: 'data:chapterUrl;base64,MTAwMTg1ODIxNA==,{"type":"XMYL"}', index: 0 }],
      bookType: 32,
    })
    vi.mocked(getBookContent).mockResolvedValue('第一章正文')

    await reader.loadBook(book, false)

    expect(getChapterListWithMeta).toHaveBeenCalledOnce()
    expect(getChapterList).not.toHaveBeenCalled()
    expect(reader.book?.type).toBe(32)
    // 后端已把类型写回书架，前端不再重复保存
    expect(saveBook).not.toHaveBeenCalled()
  })

  it('switches to audio when the chapter content turns out to be a bare audio URL', async () => {
    const reader = useReaderStore()
    const shelf = useBookshelfStore()
    const book = audioBook()
    shelf.books = [{ ...book }]
    vi.mocked(getChapterListWithMeta).mockResolvedValue({
      chapters: [{ title: '第1集 离家', url: 'data:chapterUrl;base64,MTAwMTg1ODIxNA==,{"type":"XMYL"}', index: 0 }],
      // 旧版本打开过的书：书架记录仍是文本类型，目录缓存命中时也不会跑脚本
      bookType: 8,
    })
    vi.mocked(getBookContent).mockResolvedValue(AUDIO_URL)

    await reader.loadBook(book, false)

    expect(reader.book?.type).toBe(32)
    // 书架记录同步更新并落库，下次打开直接进入听书模式
    expect(shelf.books[0]?.type).toBe(32)
    await vi.waitFor(() => {
      expect(saveBook).toHaveBeenCalledWith(expect.objectContaining({
        bookUrl: book.bookUrl,
        type: 32,
      }))
    })
  })

  it('keeps ordinary text chapters as text books', async () => {
    const reader = useReaderStore()
    const book = audioBook({ bookUrl: 'https://novel.example/book/1', tocUrl: 'https://novel.example/book/1' })
    vi.mocked(getChapterListWithMeta).mockResolvedValue({
      chapters: [{ title: '第一章', url: 'https://novel.example/book/1/1', index: 0 }],
      bookType: 8,
    })
    vi.mocked(getBookContent).mockResolvedValue('正文内容，里面有链接 https://example.com/page 但不是音频。')

    await reader.loadBook(book, false)

    expect(reader.book?.type).toBe(8)
    expect(saveBook).not.toHaveBeenCalled()
  })
})
