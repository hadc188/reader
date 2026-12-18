// 发现书海卡片简介的视图编排：观察可见卡片 → 懒加载简介 → 渲染到卡片。
//
// 移植自增强层 Phase 2 的 `enhanced/src/intro/render.js`（v2.2.0），改为
// Vue 侧实现（不再往 DOM 里注入 <p>）：
//   - 简介状态保存在 `introMap`（键 = `origin|bookUrl`），BookCard 通过
//     BookGrid 的 `introMap` prop 只读渲染；
//   - 可见性用 IntersectionObserver 观察 `.book-grid-item`（root = 滚动容器，
//     上下各 600px 预取），只对进入视口附近的卡片拉取；
//   - 切分类/切源时调用 `cancelPending()` 取消未开始队列，旧代际结果不回写。
import { nextTick, onBeforeUnmount, onMounted, reactive, watch, type Ref } from 'vue'
import type { SearchBook } from '../types'
import {
  INTRO_MISSING_TEXT,
  createBookIntroCache,
  createIntroFetcher,
  introKeyOf,
  type IntroCache,
  type IntroFetcher,
} from '../utils/bookIntro'

export interface IntroViewEntry {
  /** 展示文本；缺省占位为「简介暂缺」。 */
  text: string
  /** true = 源无简介/失败占位（斜体）。 */
  missing: boolean
}

/**
 * 简介展示文本归一：真实换行/制表符与字面量 `\n`（部分书源把 JSON 转义原样吐出）
 * 一律压成单空格，避免卡片里出现「\n」字样或异常断行。
 */
export function normalizeIntroText(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/\\[nrt]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface UseExploreIntroOptions {
  /** 当前列表（ExploreView 的 store.books）。 */
  books: () => SearchBook[]
  /** 可滚动容器（ExploreView 的 `.content-panel` ref）。 */
  container: Ref<HTMLElement | undefined>
  /** 列表身份（源 + 分类）；变化即视为切换分类，取消未开始的简介队列。 */
  listKey: () => string
  /** 注入缓存（单测/隔离用）；缺省是模块级共享缓存（localStorage 持久化）。 */
  cache?: IntroCache
  fetcher?: IntroFetcher
}

let sharedCache: IntroCache | null = null

function getSharedCache(): IntroCache {
  if (!sharedCache) {
    const storage =
      typeof localStorage !== 'undefined'
        ? {
            getItem: (key: string) => localStorage.getItem(key),
            setItem: (key: string, value: string) => localStorage.setItem(key, value),
          }
        : null
    sharedCache = createBookIntroCache({ storage })
  }
  return sharedCache
}

/** 测试用：重置模块级缓存单例。 */
export function resetSharedIntroCacheForTest(): void {
  try {
    sharedCache?.dispose()
  } catch {
    // ignore
  }
  sharedCache = null
}

export function useExploreIntro(options: UseExploreIntroOptions): Record<string, IntroViewEntry> {
  const cache = options.cache ?? getSharedCache()
  const introMap = reactive<Record<string, IntroViewEntry>>({})

  let raf = 0
  const visibleEls = new Set<Element>()
  const observedEls = new Set<Element>()
  let synced: Array<{ el: Element; book: SearchBook }> = []
  let io: IntersectionObserver | null = null
  let disposed = false

  const fetcher: IntroFetcher =
    options.fetcher ??
    createIntroFetcher({
      cache,
      onUpdate: () => scheduleRefresh(),
    })

  function scheduleRefresh(): void {
    if (disposed) return
    if (raf) return
    if (typeof requestAnimationFrame !== 'function') {
      refresh()
      return
    }
    raf = requestAnimationFrame(() => {
      raf = 0
      refresh()
    })
  }

  function onIntersect(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      if (entry.isIntersecting) visibleEls.add(entry.target)
      else visibleEls.delete(entry.target)
    }
    scheduleRefresh()
  }

  /** 把 DOM 里的 `.book-grid-item` 与 books 按顺序配对，并观察新出现的元素。 */
  function syncObserver(): void {
    const container = options.container.value
    const books = options.books()
    if (!container) {
      synced = []
      return
    }
    if (!io && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(onIntersect, {
        root: container,
        rootMargin: '600px 0px 600px 0px',
        threshold: 0.01,
      })
    }
    const items = Array.from(container.querySelectorAll('.books-grid-wrapper .book-grid-item'))
    const next: Array<{ el: Element; book: SearchBook }> = []
    for (let i = 0; i < items.length && i < books.length; i++) {
      const el = items[i]!
      const book = books[i]!
      next.push({ el, book })
      if (io && !observedEls.has(el)) {
        observedEls.add(el)
        io.observe(el)
      }
    }
    for (const el of Array.from(observedEls)) {
      if (!el.isConnected) {
        observedEls.delete(el)
        visibleEls.delete(el)
        try {
          io?.unobserve(el)
        } catch {
          // ignore
        }
      }
    }
    synced = next
  }

  /** 依据当前 synced 列表刷新简介状态，并对视口内的待拉取卡片入队。 */
  function refresh(): void {
    if (disposed) return
    const seen = new Set<string>()
    for (const { el, book } of synced) {
      const key = introKeyOf(book)
      seen.add(key)
      const current = introMap[key]
      if (current && (current.missing || current.text)) continue
      const cached = cache.get(key, 'legacy|' + String(book.bookUrl || ''))
      if (cached) {
        introMap[key] = { text: normalizeIntroText(cached), missing: false }
        continue
      }
      const storeIntro = typeof book.intro === 'string' ? normalizeIntroText(book.intro) : ''
      if (storeIntro) {
        introMap[key] = { text: storeIntro, missing: false }
        continue
      }
      if (fetcher.isFailed(key)) {
        introMap[key] = { text: INTRO_MISSING_TEXT, missing: true }
        continue
      }
      if (visibleEls.has(el)) fetcher.enqueue(book)
    }
    for (const key of Object.keys(introMap)) {
      if (!seen.has(key)) delete introMap[key]
    }
  }

  // 列表变化（首次加载 / 追加下一页 / 聚合 flush 替换数组 / 排序变化）后重新配对 DOM
  watch(
    () => [options.books(), options.books().length] as const,
    async () => {
      await nextTick()
      syncObserver()
      scheduleRefresh()
    },
  )

  // 切分类 / 切源：取消未开始的队列（在途结果因代际号失效被丢弃）
  watch(options.listKey, () => {
    fetcher.cancelPending()
    scheduleRefresh()
  })

  onMounted(() => {
    void nextTick().then(() => {
      syncObserver()
      scheduleRefresh()
    })
  })

  onBeforeUnmount(() => {
    disposed = true
    if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
    raf = 0
    try {
      io?.disconnect()
    } catch {
      // ignore
    }
    io = null
    if (!options.fetcher) fetcher.dispose()
  })

  return introMap
}
