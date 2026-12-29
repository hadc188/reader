// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, KeepAlive, nextTick, ref, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useBookshelfStore } from '../stores/bookshelf'
import SearchResults from './SearchResults.vue'

const searchApi = vi.hoisted(() => ({
  searchBookMultiSSE: vi.fn(() => ({
    onmessage: null as ((event: { data?: unknown }) => void) | null,
    onerror: null as (() => void) | null,
    addEventListener: vi.fn(),
    close: vi.fn(),
  })),
}))

vi.mock('../api/search', () => ({
  searchBookMultiSSE: searchApi.searchBookMultiSSE,
}))
vi.mock('../api/bookshelf', () => ({
  saveBook: vi.fn(),
}))
vi.mock('../stores/source', () => ({
  useSourceStore: () => ({
    sources: [],
    fetchSources: vi.fn(async () => undefined),
    clearSources: vi.fn(),
  }),
}))
vi.mock('./BookGrid.vue', () => ({
  default: {
    name: 'BookGrid',
    emits: ['click', 'info', 'addToShelf', 'contextmenu'],
    setup(_props: unknown, { emit }: { emit: (name: string, ...args: unknown[]) => void }) {
      return () => h('button', {
        class: 'open-detail',
        onClick: () => emit('click', {
          name: '测试书',
          author: '作者',
          bookUrl: 'https://source.test/book/1',
          origin: 'https://source.test',
        }),
      }, 'open')
    },
  },
}))
vi.mock('./BookDetailModal.vue', () => ({
  default: {
    name: 'BookDetailModal',
    props: ['modelValue', 'book'],
    setup(props: { modelValue: boolean }) {
      return () => h('div', {
        class: 'detail-stub',
        'data-open': String(props.modelValue),
      })
    },
  },
}))

let app: App | null = null
let router: Router | null = null
let host: HTMLElement | null = null

async function flush() {
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

async function mountSearch(options: { keepAlive?: boolean } = {}) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const shelf = useBookshelfStore()
  shelf.startSearch('测试')

  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { render: () => h('div') } },
      { path: '/explore', name: 'explore', component: { render: () => h('div') } },
    ],
  })
  await router.push('/')
  await router.isReady()

  const back = vi.fn()
  const show = ref(true)
  const content = () => h(SearchResults, {
    onBack: () => {
      back()
      shelf.clearSearch()
    },
  })
  app = createApp({
    render: () => (
      options.keepAlive
        ? h(KeepAlive, null, { default: () => (show.value ? content() : null) })
        : content()
    ),
  })
  app.use(pinia)
  app.use(router)
  host = document.createElement('div')
  app.mount(host)
  await flush()

  return { shelf, back, host, show }
}

function pressEscape(init: KeyboardEventInit = {}, target: EventTarget = window) {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

afterEach(() => {
  app?.unmount()
  app = null
  router = null
  host?.remove()
  host = null
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('SearchResults 的返回操作', () => {
  it('按 Esc 回到书架', async () => {
    const { shelf, back } = await mountSearch()
    expect(shelf.isSearchMode).toBe(true)

    pressEscape()
    await flush()

    expect(back).toHaveBeenCalledTimes(1)
    expect(shelf.isSearchMode).toBe(false)
  })

  it('带修饰键的 Esc 不触发返回', async () => {
    const { shelf, back } = await mountSearch()

    pressEscape({ ctrlKey: true })
    pressEscape({ shiftKey: true })
    pressEscape({ altKey: true })
    pressEscape({ metaKey: true })
    await flush()

    expect(back).not.toHaveBeenCalled()
    expect(shelf.isSearchMode).toBe(true)
  })

  it('详情弹窗打开时先关弹窗，再按一次才回书架', async () => {
    const { shelf, back, host } = await mountSearch()
    expect(host.querySelector<HTMLElement>('.detail-stub')?.dataset.open).toBe('false')

    host.querySelector<HTMLButtonElement>('.open-detail')!.click()
    await flush()
    expect(host.querySelector<HTMLElement>('.detail-stub')?.dataset.open).toBe('true')

    pressEscape()
    await flush()
    expect(host.querySelector<HTMLElement>('.detail-stub')?.dataset.open).toBe('false')
    expect(back).not.toHaveBeenCalled()
    expect(shelf.isSearchMode).toBe(true)

    pressEscape()
    await flush()
    expect(back).toHaveBeenCalledTimes(1)
    expect(shelf.isSearchMode).toBe(false)
  })

  it('已被其它弹层处理的 Esc 不再触发返回', async () => {
    const { shelf, back } = await mountSearch()
    const consume = (event: KeyboardEvent) => event.preventDefault()
    window.addEventListener('keydown', consume, true)
    try {
      pressEscape({}, document.body)
      await flush()
      expect(back).not.toHaveBeenCalled()
      expect(shelf.isSearchMode).toBe(true)
    } finally {
      window.removeEventListener('keydown', consume, true)
    }
  })

  it('离开书架路由后 Esc 不再生效', async () => {
    const { shelf, back } = await mountSearch()
    await router!.push('/explore')
    await flush()

    pressEscape()
    await flush()

    expect(back).not.toHaveBeenCalled()
    expect(shelf.isSearchMode).toBe(true)
  })

  it('设置抽屉等顶栏面板打开时 Esc 不退搜索', async () => {
    const { shelf, back } = await mountSearch()
    const appStore = useAppStore()
    appStore.showSettingsDrawer = true

    pressEscape()
    await flush()

    expect(back).not.toHaveBeenCalled()
    expect(shelf.isSearchMode).toBe(true)
    appStore.showSettingsDrawer = false
  })

  it('从阅读页返回搜索页时恢复之前的滚动位置', async () => {
    const { host, show } = await mountSearch({ keepAlive: true })
    const container = host.querySelector<HTMLElement>('.search-results')!
    expect(container).not.toBeNull()

    container.scrollTop = 360
    container.dispatchEvent(new Event('scroll'))
    await flush()

    // 离开搜索页去阅读：KeepAlive 把 DOM 搬出文档，浏览器会把 scrollTop 清零。
    show.value = false
    await flush()
    container.scrollTop = 0
    container.dispatchEvent(new Event('scroll'))
    await flush()

    show.value = true
    await flush()
    const restored = host.querySelector<HTMLElement>('.search-results')!
    expect(restored).toBe(container)
    expect(restored.scrollTop).toBe(360)
  })
})
