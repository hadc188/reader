// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useReaderStore } from '../stores/reader'
import { useSourceStore } from '../stores/source'
import ReaderEntryView from './ReaderEntryView.vue'

vi.mock('./ReaderView.vue', () => ({
  __esModule: true,
  default: defineComponent({ name: 'ReaderView', render: () => h('div', { class: 'text-reader' }) }),
}))
vi.mock('./AudioReaderView.vue', () => ({
  __esModule: true,
  default: defineComponent({ name: 'AudioReaderView', render: () => h('div', { class: 'audio-reader-test' }) }),
}))
vi.mock('./MangaReaderView.vue', () => ({
  __esModule: true,
  default: defineComponent({ name: 'MangaReaderView', render: () => h('div', { class: 'manga-reader' }) }),
}))

let app: App | null = null
let host: HTMLElement | null = null

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('ReaderEntryView 的媒体类型门禁', () => {
  it('先判成音频、目录返回后纠正为文本时不会先挂载听书页', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const reader = useReaderStore()
    reader.book = {
      name: '测试书',
      author: '',
      origin: 'https://source.test',
      bookUrl: 'https://source.test/book/1',
      type: 32,
    }
    reader.loading = true
    reader.chapters = []
    reader.bookLoadError = ''

    app = createApp({ render: () => h(ReaderEntryView) })
    app.use(pinia)
    host = document.createElement('div')
    app.mount(host)
    await nextTick()

    expect(host.querySelector('.audio-reader-test')).toBeNull()
    expect(host.querySelector('.text-reader')).toBeNull()
    expect(host.querySelector('.reader-entry')?.classList.contains('audio-entry')).toBe(true)

    reader.book.type = 8
    reader.chapters = [{ title: '第一章', url: 'chapter-1', index: 0 }]
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(host.querySelector('.audio-reader-test')).toBeNull()
    expect(host.querySelector('.text-reader')).not.toBeNull()
    expect(host.querySelector('.reader-entry')?.classList.contains('audio-entry')).toBe(false)

    reader.book.type = 32
    await nextTick()

    expect(host.querySelector('.audio-reader-test')).toBeNull()
    expect(host.querySelector('.text-reader')).not.toBeNull()
  })

  it('opens a local book directly without waiting for book sources', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const reader = useReaderStore()
    const source = useSourceStore()
    const fetchSources = vi.spyOn(source, 'fetchSources').mockImplementation(async () => undefined)
    reader.book = {
      name: '本地书',
      author: '',
      origin: 'local-epub',
      bookUrl: 'local-epub:test',
    }
    reader.loading = true
    reader.chapters = []
    reader.bookLoadError = ''

    app = createApp({ render: () => h(ReaderEntryView) })
    app.use(pinia)
    host = document.createElement('div')
    app.mount(host)
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(host.querySelector('.text-reader')).not.toBeNull()
    expect(host.querySelector('.reader-entry-loading')).toBeNull()
    expect(fetchSources).not.toHaveBeenCalled()
  })
})
