// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, nextTick, onMounted } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import AppRouterView from './AppRouterView.vue'

describe('AppRouterView', () => {
  it('reuses the bookshelf DOM when returning from the reader', async () => {
    let homeMounts = 0
    const Home = defineComponent({
      name: 'HomeView',
      setup() {
        onMounted(() => { homeMounts += 1 })
        return () => h('img', { 'data-cover': '', src: 'reader://cover' })
      },
    })
    const Reader = defineComponent({
      name: 'ReaderEntryView',
      setup: () => () => h('div', { 'data-reader': '' }),
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: () => Promise.resolve(Home) },
        { path: '/reader', name: 'reader', component: () => Promise.resolve(Reader) },
      ],
    })
    const host = document.createElement('div')
    const app = createApp(AppRouterView)
    app.use(router)
    app.mount(host)

    await router.push('/')
    await router.isReady()
    await nextTick()
    const originalCover = host.querySelector('[data-cover]')

    await router.push('/reader')
    await nextTick()
    expect(host.querySelector('[data-cover]')).toBeNull()

    await router.push('/')
    await nextTick()
    expect(host.querySelector('[data-cover]')).toBe(originalCover)
    expect(homeMounts).toBe(1)

    app.unmount()
  })
})
