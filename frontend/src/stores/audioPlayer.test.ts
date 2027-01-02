import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { getBookContent } from '../api/bookshelf'
import type { Book, BookChapter } from '../types'
import { useAudioPlayerStore } from './audioPlayer'

vi.mock('../api/bookshelf', () => ({
  getBookContent: vi.fn(),
  saveBookProgress: vi.fn(async () => 'ok'),
}))

function book(url: string): Book {
  return {
    name: url,
    author: '作者',
    origin: 'https://source.example',
    bookUrl: url,
  }
}

function chapter(url: string): BookChapter {
  return { title: url, url, index: 0 }
}

function fakeAudio() {
  const attributes = new Map<string, string>()
  return {
    paused: true,
    readyState: 4,
    duration: 300,
    currentTime: 0,
    error: null,
    playbackRate: 1,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    load: vi.fn(),
    pause: vi.fn(function (this: { paused: boolean }) {
      this.paused = true
    }),
    play: vi.fn(function (this: { paused: boolean }) {
      this.paused = false
      return Promise.resolve()
    }),
  }
}

describe('audio player session', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('HTMLMediaElement', { HAVE_METADATA: 1 })
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('replaces a paused book when another audiobook is opened', async () => {
    const player = useAudioPlayerStore()
    const audio = fakeAudio()
    player.bindElement(audio as unknown as HTMLAudioElement)

    await player.openBook(book('book-a'), [chapter('a-1')], 0, 0, 'https://cdn.test/a.m4a')
    await player.togglePlayback()
    await player.togglePlayback()
    expect(audio.paused).toBe(true)

    await player.openBook(book('book-b'), [chapter('b-1')], 0, 0, 'https://cdn.test/b.m4a')

    expect(player.book?.bookUrl).toBe('book-b')
    expect(player.audioUrl).toContain(encodeURIComponent('https://cdn.test/b.m4a'))
  })

  it('keeps the active session independent from reader page changes', async () => {
    const player = useAudioPlayerStore()
    player.bindElement(fakeAudio() as unknown as HTMLAudioElement)
    await player.openBook(book('book-a'), [chapter('a-1')], 0, 0, 'https://cdn.test/a.m4a')

    player.persistProgress()

    expect(player.book?.bookUrl).toBe('book-a')
    expect(player.audioUrl).not.toBe('')
  })

  it('releases a paused audio source without losing the resume position', async () => {
    const player = useAudioPlayerStore()
    const audio = fakeAudio()
    audio.currentTime = 42
    player.bindElement(audio as unknown as HTMLAudioElement)
    await player.openBook(book('book-a'), [chapter('a-1')], 0, 0, 'https://cdn.test/a.m4a')
    player.onTimeUpdate()

    player.releaseIdleAudioSource()

    expect(player.audioUrl).toBe('')
    expect(player.book?.bookUrl).toBe('book-a')
    expect(player.currentTime).toBe(42)

    vi.mocked(getBookContent).mockResolvedValueOnce('https://cdn.test/a.m4a')
    await player.togglePlayback()
    expect(player.audioUrl).toContain(encodeURIComponent('https://cdn.test/a.m4a'))
  })

})
