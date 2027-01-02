import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Book } from '../types'
import {
  getBookContent,
  getBookInfo,
  getChapterList,
  getChapterListWithMeta,
  saveBookProgress,
} from '../api/bookshelf'
import { useAppStore } from './app'
import { useReaderStore } from './reader'

vi.mock('../api/bookshelf', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/bookshelf')>(),
  getChapterList: vi.fn(),
  getChapterListWithMeta: vi.fn(),
  getBookInfo: vi.fn(),
  getBookContent: vi.fn(),
  saveBookProgress: vi.fn(),
}))

function audioBook(): Book {
  return {
    name: '有声测试书',
    author: '主播',
    origin: 'https://www.ximalaya.com',
    bookUrl: 'https://www.ximalaya.com/album/1',
    tocUrl: 'https://www.ximalaya.com/album/1',
    type: 8,
  }
}

describe('audio type reported by the toc script', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    vi.mocked(getChapterList).mockReset()
    vi.mocked(getChapterListWithMeta).mockReset()
    vi.mocked(getBookInfo).mockReset()
    vi.mocked(getBookContent).mockReset()
    vi.mocked(saveBookProgress).mockReset()
    vi.mocked(saveBookProgress).mockResolvedValue('ok')
    useAppStore().setOnlineStatus(false)
  })

  it('adopts book.type written by the directory script', async () => {
    const reader = useReaderStore()
    vi.mocked(getChapterListWithMeta).mockResolvedValue({
      chapters: [{ title: '第1集', url: 'chapter-1', index: 0 }],
      bookType: 32,
    })
    vi.mocked(getBookContent).mockResolvedValue('音频正文')

    await reader.loadBook(audioBook(), false)

    expect(getChapterListWithMeta).toHaveBeenCalledOnce()
    expect(getChapterList).not.toHaveBeenCalled()
    expect(reader.book?.type).toBe(32)
  })
})
