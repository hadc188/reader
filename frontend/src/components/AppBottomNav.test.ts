// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { useBookshelfStore } from '../stores/bookshelf'
import { useSourceStore } from '../stores/source'
import AppBottomNav from './AppBottomNav.vue'

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    theme: 'light',
    isNavVisible: () => true,
  }),
}))

let app: App | null = null
let router: Router | null = null
let host: HTMLElement | null = null

async function mountNav(initialPath = '/') {
  const pinia = createPinia()
  setActivePinia(pinia)
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { render: () => h('div') } },
      { path: '/explore', name: 'explore', component: { render: () => h('div') } },
      { path: '/stats', name: 'stats', component: { render: () => h('div') } },
      { path: '/rss', name: 'rss', component: { render: () => h('div') } },
    ],
  })
  await router.push(initialPath)
  await router.isReady()
  app = createApp({ render: () => h(AppBottomNav) })
  app.use(pinia)
  app.use(router)
  host = document.createElement('div')
  app.mount(host)
  await nextTick()
  return { shelf: useBookshelfStore(), source: useSourceStore() }
}

function navButton(label: string) {
  const button = host!.querySelector<HTMLButtonElement>(`.nav-item[title="${label}"]`)
  expect(button).not.toBeNull()
  return button!
}

afterEach(() => {
  app?.unmount()
  app = null
  router = null
  host?.remove()
  host = null
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('AppBottomNav 的书架入口', () => {
  it('搜索页上再点「书架」会退出搜索回到书架', async () => {
    vi.stubGlobal('requestIdleCallback', vi.fn(() => 1))
    vi.stubGlobal('cancelIdleCallback', vi.fn())
    const { shelf, source } = await mountNav('/')
    shelf.startSearch('测试')
    await nextTick()
    const clearSources = vi.spyOn(source, 'clearSources')

    navButton('书架').click()
    await nextTick()

    expect(shelf.isSearchMode).toBe(false)
    expect(clearSources).toHaveBeenCalledTimes(1)
    expect(router!.currentRoute.value.path).toBe('/')
  })

  it('不在搜索态时点击当前「书架」不会改变路由', async () => {
    vi.stubGlobal('requestIdleCallback', vi.fn(() => 1))
    vi.stubGlobal('cancelIdleCallback', vi.fn())
    await mountNav('/')

    navButton('书架').click()
    await nextTick()

    expect(router!.currentRoute.value.path).toBe('/')
  })

  it('从其它标签页点「书架」仍会导航回首页', async () => {
    vi.stubGlobal('requestIdleCallback', vi.fn(() => 1))
    vi.stubGlobal('cancelIdleCallback', vi.fn())
    await mountNav('/explore')

    navButton('书架').click()
    await flushPromises()

    expect(router!.currentRoute.value.path).toBe('/')
  })
})

async function flushPromises() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}
