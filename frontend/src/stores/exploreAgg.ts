// 跨源聚合书海引擎（多源并发、代际取消、缓存、失败统计）。
//
// 移植自增强层 Phase 2 的 `enhanced/src/agg/transport.js` + `bridge/patches.js`
// 中的聚合分支（v2.2.0）。不再是运行时猴补 store，而是由 `explore` store
// 直接持有本引擎：`explore.ts` 负责把 setSource / setCategory / fetchMore /
// resetAndFetch 分流到这里的 `enter()` / `selectCategoryUrl()` / `loadMore()`
// / `reloadCurrent()`，视图状态仍落在 explore store 原有字段上（books、kinds、
// activeCategoryUrl、loading、hasMore、page、error），因此上游既有逻辑（赏书、
// 详情弹窗、加入书架、返回续看）无需改动。
import { reactive } from 'vue'
import { exploreBook, type ExploreBookResult } from '../api/explore'
import type { ExploreKind } from '../api/explore'
import type { BookSource, SearchBook } from '../types'
import {
  AGG_CACHE_MAX,
  AGG_CACHE_TTL,
  AGG_GLOBAL_MAX,
  AGG_PAGES,
  AGG_PER_CAT_MAX,
  AGG_SOURCES_CHANNEL,
  absorbList,
  aggChannelKinds,
  aggKindList,
  aggSourceKinds,
  buildAggIndex,
  hasAggregatableSources,
  seedDedupeMaps,
  sortBooks,
  type AggBook,
  type AggEntry,
} from '../utils/exploreAggregate'

export interface AggSrcState {
  name: string
  ok: number
  fail: number
  lastErr: string
}

export interface ExploreAggState {
  /** 是否处于聚合书海模式（等价于 activeSourceUrl === AGG_URL）。 */
  active: boolean
  /** 当前频道：CH_MALE / CH_FEMALE / 🟡其他 / 🟡榜单 / __sources__ / null（频道列表页）。 */
  channel: string | null
  /** 当前聚合的分类名（不含 `AGG:` 前缀）。 */
  cat: string | null
  busy: boolean
  totalSrc: number
  srcState: Record<string, AggSrcState>
  errCount: number
  lastError: string
  /** 当前代际号（旧代际结果丢弃）。 */
  seq: number
}

export interface ExploreAggHost {
  getBooks(): SearchBook[]
  setBooks(books: SearchBook[]): void
  getLoading(): boolean
  setLoading(value: boolean): void
  getHasMore(): boolean
  setHasMore(value: boolean): void
  getPage(): number
  setPage(value: number): void
  getActiveCategoryUrl(): string
  setActiveCategoryUrl(value: string): void
  setKinds(kinds: ExploreKind[]): void
  setError(error: string | null): void
  getSources(): readonly BookSource[]
}

export interface AggSummary {
  total: number
  ok: number
  failed: string[]
}

/** 失败摘要：完全成功 = 有成功页且无失败页；失败源名带「（部分页失败）」后缀。 */
export function aggSummaryOf(srcState: Record<string, AggSrcState>, fallbackTotal = 0): AggSummary {
  let ok = 0
  const failed: string[] = []
  const values = Object.values(srcState)
  for (const st of values) {
    if (st.ok > 0 && st.fail === 0) ok++
    if (st.fail > 0) failed.push(st.name + (st.ok > 0 ? '（部分页失败）' : ''))
  }
  return { total: values.length || fallbackTotal, ok, failed }
}

interface CacheEntry {
  t: number
  list: AggBook[]
}

interface PullResult {
  ok: boolean
  list: AggBook[]
  msg: string
}

export interface ExploreAgg {
  state: ExploreAggState
  hasSources(): boolean
  enter(): void
  leave(): void
  restore(): void
  selectChannel(channel: string): void
  selectCategoryUrl(url: string, force?: boolean): Promise<void>
  reloadCurrent(): Promise<void>
  loadMore(): Promise<void>
  retryFailed(): Promise<boolean>
  refreshKinds(): void
  summary(): AggSummary
}

export function createExploreAgg(host: ExploreAggHost): ExploreAgg {
  const state = reactive<ExploreAggState>({
    active: false,
    channel: null,
    cat: null,
    busy: false,
    totalSrc: 0,
    srcState: {},
    errCount: 0,
    lastError: '',
    seq: 0,
  })

  let aggSeq = 0
  const cache = new Map<string, CacheEntry>()
  let globalActive = 0
  const globalWaiters: Array<() => void> = []

  function recordError(where: string, err: unknown): void {
    state.errCount++
    state.lastError = String(where || 'agg') + ': ' + (err instanceof Error ? err.message : String(err))
  }

  function acquireGlobal(): Promise<void> {
    if (globalActive < AGG_GLOBAL_MAX) {
      globalActive++
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      globalWaiters.push(resolve)
    })
  }

  function releaseGlobal(): void {
    const next = globalWaiters.shift()
    if (next) next()
    else globalActive--
  }

  function cacheGet(cat: string, page: number, src: string): AggBook[] | null {
    const key = `${cat}|${page}|${src}`
    const hit = cache.get(key)
    if (!hit) return null
    if (Date.now() - hit.t > AGG_CACHE_TTL) {
      cache.delete(key)
      return null
    }
    cache.delete(key)
    cache.set(key, hit)
    return hit.list
  }

  function cacheSet(cat: string, page: number, src: string, list: AggBook[]): void {
    const key = `${cat}|${page}|${src}`
    cache.delete(key)
    cache.set(key, { t: Date.now(), list })
    if (cache.size > AGG_CACHE_MAX) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }

  function clearCatCache(cat: string): void {
    for (const key of Array.from(cache.keys())) {
      if (key.startsWith(cat + '|')) cache.delete(key)
    }
  }

  function buildCurrentIndex() {
    return buildAggIndex(host.getSources())
  }

  async function pullOne(entry: AggEntry, page: number): Promise<PullResult> {
    try {
      const res = await exploreBook({ bookSourceUrl: entry.src, ruleFindUrl: entry.url, page })
      let arr: SearchBook[] | null = null
      if (Array.isArray(res)) {
        arr = res
      } else if (res && Array.isArray((res as ExploreBookResult).books)) {
        const result = res as ExploreBookResult
        if (result.error) return { ok: false, list: [], msg: String(result.error) }
        arr = result.books ?? []
      } else {
        return { ok: false, list: [], msg: '返回结构无法识别' }
      }
      const list: AggBook[] = arr.map((book) => ({
        ...book,
        _aggSrc: entry.name,
        _aggSrcUrl: entry.src,
        _aggPrio: entry.prio,
      }))
      return { ok: true, list, msg: '' }
    } catch (err) {
      return { ok: false, list: [], msg: err instanceof Error ? err.message : String(err) }
    }
  }

  async function runPool(
    entries: AggEntry[],
    limit: number,
    worker: (entry: AggEntry) => Promise<void>,
    isStale: () => boolean,
  ): Promise<void> {
    let next = 0
    const count = Math.max(1, Math.min(limit, entries.length || 1))
    const runners: Array<Promise<void>> = []
    for (let i = 0; i < count; i++) {
      runners.push(
        (async () => {
          for (;;) {
            if (isStale()) return
            const index = next++
            if (index >= entries.length) return
            try {
              await worker(entries[index]!)
            } catch (err) {
              recordError('worker', err)
            }
          }
        })(),
      )
    }
    await Promise.all(runners)
  }

  async function runAggregate(cat: string, page: number, opts: { append?: boolean } = {}): Promise<number> {
    const append = Boolean(opts.append)
    const gen = ++aggSeq
    state.seq = gen
    try {
      const entries = (buildCurrentIndex().idx.get(cat) ?? []).filter((entry) => !entry.disabled).slice()
      host.setError(null)
      state.cat = cat
      state.busy = true
      if (!append) {
        host.setLoading(true)
        host.setBooks([])
        state.srcState = {}
      }
      for (const entry of entries) {
        if (!state.srcState[entry.src]) {
          state.srcState[entry.src] = { name: entry.name, ok: 0, fail: 0, lastErr: '' }
        }
      }
      state.totalSrc = Object.keys(state.srcState).length

      const { byKey, byUrl } = append
        ? seedDedupeMaps(host.getBooks() as AggBook[])
        : { byKey: new Map<string, AggBook>(), byUrl: new Map<string, AggBook>() }

      const flush = (): void => {
        if (gen !== aggSeq) return
        // 先按 _aggSources 回填覆盖数，再排序 —— sortBooks 以 _srcCount 为首要键，
        // 若放在排序之后回填，多源合并的书会因 _srcCount 恒为 1 而排不到前面。
        const list = Array.from(byKey.values())
        for (const book of list) book._srcCount = book._aggSources?.length || 1
        const arr = sortBooks(list)
        host.setBooks(arr)
        host.setLoading(false)
        host.setHasMore(arr.length > 0)
      }

      const stages = append ? [page] : Array.from({ length: AGG_PAGES }, (_, i) => i + 1)
      for (const p of stages) {
        if (gen !== aggSeq) return 0
        await runPool(
          entries,
          Math.min(AGG_PER_CAT_MAX, entries.length || 1),
          async (entry) => {
            if (gen !== aggSeq) return
            const st = state.srcState[entry.src]
            const cached = cacheGet(cat, p, entry.src)
            if (cached) {
              if (gen === aggSeq) {
                if (st) st.ok++
                absorbList(byKey, cached, byUrl)
                flush()
              }
              return
            }
            await acquireGlobal()
            let res: PullResult | null = null
            try {
              if (gen !== aggSeq) return
              res = await pullOne(entry, p)
            } finally {
              releaseGlobal()
            }
            if (gen !== aggSeq) return
            if (res.ok) {
              cacheSet(cat, p, entry.src, res.list)
              if (st) st.ok++
              absorbList(byKey, res.list, byUrl)
            } else if (st) {
              st.fail++
              st.lastErr = res.msg || '失败'
              state.lastError = st.lastErr
            }
            flush()
          },
          () => gen !== aggSeq,
        )
      }

      if (gen !== aggSeq) return 0
      host.setPage(append ? page : AGG_PAGES)
      host.setLoading(false)
      state.busy = false
      flush()
      return byKey.size
    } catch (err) {
      recordError('aggregate', err)
      if (gen === aggSeq) {
        host.setLoading(false)
        state.busy = false
      }
      return 0
    }
  }

  function hasSources(): boolean {
    return hasAggregatableSources(host.getSources())
  }

  function refreshKinds(): void {
    const sources = host.getSources()
    const index = buildCurrentIndex()
    if (!state.channel) {
      host.setKinds(aggChannelKinds(index))
      return
    }
    if (state.channel === AGG_SOURCES_CHANNEL) {
      host.setKinds(aggSourceKinds(sources))
      return
    }
    host.setKinds(aggKindList(index, state.channel))
  }

  function enter(): void {
    aggSeq++
    state.active = true
    state.channel = null
    state.cat = null
    state.busy = false
    state.totalSrc = 0
    state.srcState = {}
    host.setActiveCategoryUrl('')
    host.setBooks([])
    host.setLoading(false)
    host.setHasMore(false)
    host.setPage(1)
    host.setError(null)
    host.setKinds(aggChannelKinds(buildCurrentIndex()))
  }

  function leave(): void {
    aggSeq++
    state.active = false
    state.channel = null
    state.cat = null
    state.busy = false
    state.totalSrc = 0
    state.srcState = {}
  }

  function restore(): void {
    if (!state.active) return
    refreshKinds()
  }

  function selectChannel(channel: string): void {
    if (!state.active) return
    aggSeq++
    state.busy = false
    const sources = host.getSources()
    const index = buildCurrentIndex()
    if (channel === AGG_SOURCES_CHANNEL) {
      state.channel = AGG_SOURCES_CHANNEL
      state.cat = null
      host.setKinds(aggSourceKinds(sources))
      host.setBooks([])
      host.setActiveCategoryUrl('')
      host.setLoading(false)
      host.setHasMore(false)
      return
    }
    state.channel = channel
    const kinds = aggKindList(index, channel)
    host.setKinds(kinds)
    const first = kinds.find((kind) => (kind.url ?? '').startsWith('AGG:'))
    if (first?.url) {
      host.setActiveCategoryUrl(first.url)
      state.cat = first.url.slice(4)
      void runAggregate(state.cat, 1)
    } else {
      state.cat = null
      host.setBooks([])
      host.setActiveCategoryUrl('')
      host.setLoading(false)
      host.setHasMore(false)
    }
  }

  async function selectCategoryUrl(rawUrl: string, force = false): Promise<void> {
    const url = String(rawUrl ?? '').trim()
    if (!url) return
    if (url.startsWith('AGG#')) {
      const ch = url.slice(4)
      if (ch === '__disabled__') return
      if (ch === '__back__') {
        aggSeq++
        state.channel = null
        state.cat = null
        state.busy = false
        host.setKinds(aggChannelKinds(buildCurrentIndex()))
        host.setBooks([])
        host.setActiveCategoryUrl('')
        host.setLoading(false)
        host.setHasMore(false)
        return
      }
      selectChannel(ch)
      return
    }
    if (url.startsWith('AGG:')) {
      const cat = url.slice(4)
      if (host.getActiveCategoryUrl() === url) {
        if (force && !state.busy && host.getBooks().length === 0 && cat) {
          await runAggregate(cat, 1)
        }
        return
      }
      state.cat = cat
      host.setActiveCategoryUrl(url)
      await runAggregate(cat, 1)
      return
    }
    // 聚合模式下收到普通分类 URL 一律忽略（避免被当作聚合分类名拉取）
  }

  async function reloadCurrent(): Promise<void> {
    if (!state.cat) {
      host.setBooks([])
      host.setHasMore(false)
      host.setLoading(false)
      return
    }
    await runAggregate(state.cat, 1)
  }

  async function loadMore(): Promise<void> {
    if (!state.active || state.busy || host.getLoading()) return
    const cat = state.cat
    if (!cat || state.channel === AGG_SOURCES_CHANNEL) return
    if (!host.getHasMore()) return
    const before = host.getBooks().length
    const next = (host.getPage() || AGG_PAGES) + 1
    await runAggregate(cat, next, { append: true })
    if (state.active && state.cat === cat && !state.busy && host.getBooks().length <= before) {
      host.setHasMore(false)
    }
  }

  async function retryFailed(): Promise<boolean> {
    const cat = state.cat
    if (!state.active || !cat) return false
    clearCatCache(cat)
    await runAggregate(cat, 1)
    return true
  }

  function summary(): AggSummary {
    return aggSummaryOf(state.srcState, state.totalSrc)
  }

  return {
    state,
    hasSources,
    enter,
    leave,
    restore,
    selectChannel,
    selectCategoryUrl,
    reloadCurrent,
    loadMore,
    retryFailed,
    refreshKinds,
    summary,
  }
}
