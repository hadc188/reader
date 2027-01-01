import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Book, BookChapter } from '../types'
import { getBookContent, saveBookProgress } from '../api/bookshelf'
import { useAudioPlayerStore } from './audioPlayer'
import { useAppStore } from './app'
import { useReaderStore } from './reader'

vi.mock('../api/bookshelf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/bookshelf')>()
  return {
    ...actual,
    getBookContent: vi.fn(),
    saveBookProgress: vi.fn(),
  }
})

const AUDIO_URL = 'https://cdn.example/play/1.m4a?sign=x'

function audioBook(overrides: Partial<Book> = {}): Book {
  return {
    name: '有声测试书',
    author: '主播',
    origin: 'https://www.ximalaya.com',
    bookUrl: 'http://mobile.ximalaya.com/mobile/others/ca/album/track/1/true/1/200',
    tocUrl: 'http://mobile.ximalaya.com/mobile/others/ca/album/track/1/true/1/200',
    type: 8,
    ...overrides,
  }
}

function makeChapters(count: number): BookChapter[] {
  return Array.from({ length: count }, (_, index) => ({
    index,
    title: `第 ${index + 1} 集`,
    url: `http://mobile.ximalaya.com/track/${index + 1}`,
  }))
}

function stubBrowser() {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  })
  vi.stubGlobal('HTMLMediaElement', { HAVE_METADATA: 1 })
}

function fakeAudioElement() {
  return {
    paused: true,
    readyState: 4,
    error: null,
    duration: 100,
    currentTime: 0,
    playbackRate: 1,
    attributes: new Map<string, string>(),
    getAttribute(name: string) { return this.attributes.get(name) ?? null },
    setAttribute(name: string, value: string) { this.attributes.set(name, value) },
    removeAttribute(name: string) { this.attributes.delete(name) },
    load() { /* noop */ },
    play() { this.paused = false; return Promise.resolve() },
    pause() { this.paused = true },
  }
}

describe('background audio player (pagination regression)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    stubBrowser()
    vi.mocked(getBookContent).mockReset()
    vi.mocked(saveBookProgress).mockReset()
    vi.mocked(getBookContent).mockResolvedValue(AUDIO_URL)
    vi.mocked(saveBookProgress).mockResolvedValue('')
  })

  it('can play chapters added after the initial catalog snapshot (beyond 200)', async () => {
    const reader = useReaderStore()
    useAppStore()
    const player = useAudioPlayerStore()
    player.bindElement(fakeAudioElement() as unknown as HTMLAudioElement)

    // 打开书时目录只有第一页 200 集
    const book = audioBook()
    reader.book = book
    reader.chapters = makeChapters(200)
    reader.currentIndex = 0
    await player.openCurrentChapter()

    // 目录分页后台补齐到 3800 集
    reader.chapters = makeChapters(3800)
    await player.selectChapter(250)

    // 第 251 集应能正常取地址并起播，而不是被旧快照挡住
    expect(getBookContent).toHaveBeenCalledWith(expect.objectContaining({ index: 250 }))
    expect(reader.currentIndex).toBe(250)
    expect(player.audioUrl).toContain(encodeURIComponent(AUDIO_URL))
  })

  it('keeps playing its own session when the reader opens a different book', async () => {
    const reader = useReaderStore()
    useAppStore()
    const player = useAudioPlayerStore()
    player.bindElement(fakeAudioElement() as unknown as HTMLAudioElement)

    reader.book = audioBook()
    reader.chapters = makeChapters(10)
    reader.currentIndex = 2
    await player.openCurrentChapter()
    const firstUrl = player.audioUrl

    // 前台切到另一本书，后台会话不应被改写
    reader.book = audioBook({ bookUrl: 'https://other.example/book', name: '别的书' })
    reader.chapters = makeChapters(5)
    reader.currentIndex = 0

    expect(player.audioUrl).toBe(firstUrl)
    expect(player.sessionBookUrl).toBe('http://mobile.ximalaya.com/mobile/others/ca/album/track/1/true/1/200')
    expect(player.book?.bookUrl).toBe('http://mobile.ximalaya.com/mobile/others/ca/album/track/1/true/1/200')
  })

  it('restores the playing book into the reader view when returning from another book', async () => {
    const reader = useReaderStore()
    useAppStore()
    const player = useAudioPlayerStore()
    player.bindElement(fakeAudioElement() as unknown as HTMLAudioElement)

    const playingBook = audioBook()
    reader.book = playingBook
    reader.chapters = makeChapters(300)
    reader.currentIndex = 210
    await player.openCurrentChapter()

    // 去书架看了另一本书
    const otherBook = audioBook({ bookUrl: 'https://other.example/book', name: '别的书' })
    reader.book = otherBook
    reader.chapters = makeChapters(5)
    reader.currentIndex = 0
    expect(reader.book?.bookUrl).toBe(otherBook.bookUrl)

    // 点悬浮球「回到播放页」：阅读视图应切回正在播的书和第 210 集
    player.restorePlayingBook()
    expect(reader.book?.bookUrl).toBe(playingBook.bookUrl)
    expect(reader.currentIndex).toBe(210)
    expect(reader.chapters.length).toBe(300)
    expect(player.audioUrl).toContain(encodeURIComponent(AUDIO_URL))
  })
})
