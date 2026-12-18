import { beforeEach, describe, expect, it, vi } from 'vitest'
import { exploreBook } from '../api/explore'
import type { ExploreBookResponse, ExploreKind } from '../api/explore'
import type { BookSource, SearchBook } from '../types'
import {
  AGG_SOURCES_CHANNEL,
  CH_FEMALE,
  CH_MALE,
} from '../utils/exploreAggregate'
import { aggSummaryOf, createExploreAgg, type ExploreAggHost, type ExploreAggState } from './exploreAgg'

vi.mock('../api/explore', () => ({
  exploreBook: vi.fn(),
}))

const exploreBookMock = vi.mocked(exploreBook)

const SOURCE_A: BookSource = {
  bookSourceName: '甲源',
  bookSourceUrl: 'https://a.test',
  enabled: true,
  enabledExplore: true,
  exploreUrl: '🔵男频·玄幻::/a/x{{page}}\n🔵男频·都市::/a/city{{page}}',
}
const SOURCE_B: BookSource = {
  bookSourceName: '乙源',
  bookSourceUrl: 'https://b.test',
  enabled: true,
  enabledExplore: true,
  exploreUrl: '🔵男频·玄幻::/b/x{{page}}\n🔴女频·言情::/b/love{{page}}',
}
const SOURCE_C_DISABLED: BookSource = {
  bookSourceName: '丙源',
  bookSourceUrl: 'https://c.test',
  enabled: false,
  enabledExplore: true,
  exploreUrl: '🔵男频·科幻::/c/sf{{page}}',
}

function searchBook(name: string, author: string, origin: string, bookUrl: string, intro?: string): SearchBook {
  return { name, author, origin, bookUrl, intro }
}

interface HarnessState {
  books: SearchBook[]
  loading: boolean
  hasMore: boolean
  page: number
  activeCategoryUrl: string
  kinds: ExploreKind[]
  error: string | null
}

function makeHarness(sources: BookSource[]) {
  const state: HarnessState = {
    books: [],
    loading: false,
    hasMore: false,
    page: 1,
    activeCategoryUrl: '',
    kinds: [],
    error: null,
  }
  const host: ExploreAggHost = {
    getBooks: () => state.books,
    setBooks: (books) => {
      state.books = books
    },
    getLoading: () => state.loading,
    setLoading: (value) => {
      state.loading = value
    },
    getHasMore: () => state.hasMore,
    setHasMore: (value) => {
      state.hasMore = value
    },
    getPage: () => state.page,
    setPage: (value) => {
      state.page = value
    },
    getActiveCategoryUrl: () => state.activeCategoryUrl,
    setActiveCategoryUrl: (value) => {
      state.activeCategoryUrl = value
    },
    setKinds: (kinds) => {
      state.kinds = kinds
    },
    setError: (error) => {
      state.error = error
    },
    getSources: () => sources,
  }
  const agg = createExploreAgg(host)
  return { state, agg }
}

/** 默认数据源：甲/乙两源在「玄幻」下各两页 + 甲源「都市」+ 乙源「言情」。 */
function defaultExploreImpl(overrides: {
  failB?: boolean
} = {}) {
  return async (params: { bookSourceUrl: string; ruleFindUrl: string; page?: number }): Promise<ExploreBookResponse> => {
    const page = params.page ?? 1
    if (params.bookSourceUrl === 'https://a.test') {
      if (params.ruleFindUrl === '/a/x{{page}}') {
        if (page === 1) return [searchBook('斗破苍穹', '天蚕土豆', 'https://a.test', 'https://a.test/x/1', '甲源简介')]
        if (page === 2) return [searchBook('武动乾坤', '天蚕土豆', 'https://a.test', 'https://a.test/x/2')]
        if (page === 3) {
          return [
            searchBook('斗破苍穹', '天蚕土豆', 'https://a.test', 'https://a.test/x/1'),
            searchBook('大主宰', '天蚕土豆', 'https://a.test', 'https://a.test/x/3'),
          ]
        }
        return []
      }
      if (params.ruleFindUrl === '/a/city{{page}}') {
        return page === 1 ? [searchBook('都市一哥', '某作者', 'https://a.test', 'https://a.test/city/1')] : []
      }
    }
    if (params.bookSourceUrl === 'https://b.test') {
      if (overrides.failB) throw new Error('internal error')
      if (params.ruleFindUrl === '/b/x{{page}}') {
        if (page === 1) {
          return [
            searchBook('斗破苍穹', '天蚕土豆', 'https://b.test', 'https://b.test/x/1'),
            searchBook('独立书', '某作者', 'https://b.test', 'https://b.test/x/2'),
          ]
        }
        return []
      }
      if (params.ruleFindUrl === '/b/love{{page}}') {
        return page === 1 ? [searchBook('言情书', '言情作者', 'https://b.test', 'https://b.test/love/1')] : []
      }
    }
    return []
  }
}

async function waitIdle(agg: ReturnType<typeof createExploreAgg>): Promise<void> {
  await vi.waitFor(() => {
    expect(agg.state.busy).toBe(false)
  })
  // 让 flush / always-resolved 微任务跑完
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

describe('aggSummaryOf', () => {
  it('counts fully-ok sources, marks partial failures and lists failed names', () => {
    const state: ExploreAggState['srcState'] = {
      a: { name: '甲源', ok: 2, fail: 0, lastErr: '' },
      b: { name: '乙源', ok: 1, fail: 1, lastErr: 'timeout' },
      c: { name: '丙源', ok: 0, fail: 2, lastErr: 'internal error' },
    }
    expect(aggSummaryOf(state, 3)).toEqual({
      total: 3,
      ok: 1,
      failed: ['乙源（部分页失败）', '丙源'],
    })
    expect(aggSummaryOf({}, 5)).toEqual({ total: 5, ok: 0, failed: [] })
  })
})

describe('exploreAgg engine', () => {
  beforeEach(() => {
    exploreBookMock.mockReset()
    exploreBookMock.mockImplementation(defaultExploreImpl())
  })

  it('enters aggregation mode with the channel list, then leaves cleanly', () => {
    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B, SOURCE_C_DISABLED])
    expect(agg.hasSources()).toBe(true)

    agg.enter()
    expect(agg.state.active).toBe(true)
    expect(agg.state.channel).toBeNull()
    expect(agg.state.cat).toBeNull()
    expect(state.activeCategoryUrl).toBe('')
    expect(state.books).toEqual([])
    expect(state.kinds).toEqual([
      { title: '🔵男频 (2 类)', url: `AGG#${CH_MALE}`, type: 'url' },
      { title: '🔴女频 (1 类)', url: `AGG#${CH_FEMALE}`, type: 'url' },
      { title: '🟡按源浏览', url: `AGG#${AGG_SOURCES_CHANNEL}`, type: 'url' },
    ])

    agg.leave()
    expect(agg.state.active).toBe(false)
    expect(agg.state.channel).toBeNull()
    expect(agg.state.cat).toBeNull()
  })

  it('reports no aggregatable sources when only disabled sources exist', () => {
    const { agg } = makeHarness([SOURCE_C_DISABLED])
    expect(agg.hasSources()).toBe(false)
  })

  it('aggregates a channel: pulls 2 pages per source, merges by 名|作者 and sorts stably', async () => {
    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B])
    agg.enter()
    agg.selectChannel(CH_MALE)
    expect(agg.state.busy).toBe(true)
    await waitIdle(agg)

    expect(agg.state.channel).toBe(CH_MALE)
    expect(agg.state.cat).toBe('玄幻')
    expect(state.activeCategoryUrl).toBe('AGG:玄幻')
    expect(state.kinds.map((kind) => kind.url)).toEqual(['AGG:玄幻', 'AGG:都市'])
    expect(state.kinds[0]!.title).toBe('玄幻 (2源)')
    expect(state.page).toBe(2)
    expect(state.hasMore).toBe(true)
    expect(state.loading).toBe(false)

    expect(exploreBookMock).toHaveBeenCalledTimes(4)
    expect(exploreBookMock).toHaveBeenCalledWith({
      bookSourceUrl: 'https://a.test',
      ruleFindUrl: '/a/x{{page}}',
      page: 1,
    })

    expect(state.books.map((book) => book.name)).toEqual(['斗破苍穹', '武动乾坤', '独立书'])
    const merged = state.books[0] as SearchBook & { _srcCount?: number; _aggSources?: string[]; _aggPrio?: number }
    expect(merged._srcCount).toBe(2)
    expect(merged._aggSources).toEqual(['甲源', '乙源'])
    expect(merged._aggPrio).toBe(0)
    expect(merged.bookUrl).toBe('https://a.test/x/1')
    expect(merged.intro).toBe('甲源简介')
    const 武动 = state.books[1] as SearchBook & { _srcCount?: number }
    expect(武动._srcCount).toBe(1)
    const 独立书 = state.books[2] as SearchBook & { _srcCount?: number }
    expect(独立书._srcCount).toBe(1)

    expect(agg.state.totalSrc).toBe(2)
    expect(agg.state.srcState['https://a.test']).toMatchObject({ name: '甲源', ok: 2, fail: 0 })
    expect(agg.state.srcState['https://b.test']).toMatchObject({ name: '乙源', ok: 2, fail: 0 })
    expect(agg.summary()).toEqual({ total: 2, ok: 2, failed: [] })
  })

  it('sorts by cross-source coverage before source priority', async () => {
    const sourceP: BookSource = {
      bookSourceName: '甲源',
      bookSourceUrl: 'https://p.test',
      enabled: true,
      enabledExplore: true,
      exploreUrl: '🔵男频·玄幻::/p/x{{page}}',
    }
    const sourceQ: BookSource = {
      bookSourceName: '乙源',
      bookSourceUrl: 'https://q.test',
      enabled: true,
      enabledExplore: true,
      exploreUrl: '🔵男频·玄幻::/q/x{{page}}',
    }
    const sourceR: BookSource = {
      bookSourceName: '丙源',
      bookSourceUrl: 'https://r.test',
      enabled: true,
      enabledExplore: true,
      exploreUrl: '🔵男频·玄幻::/r/x{{page}}',
    }
    exploreBookMock.mockImplementation(async (params): Promise<ExploreBookResponse> => {
      if ((params.page ?? 1) !== 1) return []
      if (params.bookSourceUrl === 'https://p.test') {
        return [searchBook('单源甲书', '甲作者', 'https://p.test', 'https://p.test/1')]
      }
      if (params.bookSourceUrl === 'https://q.test') {
        return [searchBook('共享书', '共同作者', 'https://q.test', 'https://q.test/1')]
      }
      if (params.bookSourceUrl === 'https://r.test') {
        return [searchBook('共享书', '共同作者', 'https://r.test', 'https://r.test/1')]
      }
      return []
    })

    const { state, agg } = makeHarness([sourceP, sourceQ, sourceR])
    agg.enter()
    agg.selectChannel(CH_MALE)
    await waitIdle(agg)

    // 甲源 prio 最小，但其书只有 1 个来源；共享书覆盖 2 源，必须排在最前
    expect(state.books.map((book) => book.name)).toEqual(['共享书', '单源甲书'])
    const shared = state.books[0] as SearchBook & { _srcCount?: number; _aggSources?: string[] }
    expect(shared._srcCount).toBe(2)
    expect(shared._aggSources).toEqual(['乙源', '丙源'])
    expect((state.books[1] as SearchBook & { _srcCount?: number })._srcCount).toBe(1)
  })

  it('switches category explicitly and ignores unrelated AGG# entries', async () => {
    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B])
    agg.enter()
    agg.selectChannel(CH_MALE)
    await waitIdle(agg)

    const callsBefore = exploreBookMock.mock.calls.length
    await agg.selectCategoryUrl('AGG:都市')
    expect(agg.state.cat).toBe('都市')
    expect(state.activeCategoryUrl).toBe('AGG:都市')
    expect(state.books.map((book) => book.name)).toEqual(['都市一哥'])
    expect(exploreBookMock.mock.calls.length).toBe(callsBefore + 2)

    // 同一分类重复点击（未 force 或列表非空）不重新拉取
    await agg.selectCategoryUrl('AGG:都市')
    await agg.selectCategoryUrl('AGG:都市', true)
    expect(exploreBookMock.mock.calls.length).toBe(callsBefore + 2)

    // 禁用占位项被忽略
    await agg.selectCategoryUrl('AGG#__disabled__')
    expect(agg.state.cat).toBe('都市')

    // 嵌套的书源/分类 URL 不被当作聚合分类
    await agg.selectCategoryUrl('https://ordinary.example/cat/1')
    expect(state.books.map((book) => book.name)).toEqual(['都市一哥'])
  })

  it('lists real sources in 按源浏览, greying out disabled ones', async () => {
    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B, SOURCE_C_DISABLED])
    agg.enter()
    agg.selectChannel(AGG_SOURCES_CHANNEL)
    await waitIdle(agg)

    expect(agg.state.channel).toBe(AGG_SOURCES_CHANNEL)
    expect(agg.state.cat).toBeNull()
    expect(state.books).toEqual([])
    expect(state.activeCategoryUrl).toBe('')
    expect(state.kinds).toEqual([
      { title: '甲源', url: 'AGG@https://a.test', type: 'url' },
      { title: '乙源', url: 'AGG@https://b.test', type: 'url' },
      { title: '🚫 丙源 (停用)', url: 'AGG#__disabled__', type: 'url' },
    ])
    // 浏览源列表不发起任何聚合请求
    expect(exploreBookMock).not.toHaveBeenCalled()
  })

  it('aggregates 女频 and skips disabled sources from pulls', async () => {
    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B, SOURCE_C_DISABLED])
    agg.enter()
    agg.selectChannel(CH_FEMALE)
    await waitIdle(agg)

    expect(agg.state.cat).toBe('言情')
    expect(state.books.map((book) => book.name)).toEqual(['言情书'])
    expect(exploreBookMock).not.toHaveBeenCalledWith(expect.objectContaining({ bookSourceUrl: 'https://c.test' }))
  })

  it('surfaces failed sources in the summary and retries only them on retryFailed', async () => {
    let failB = true
    exploreBookMock.mockImplementation(async (params) => {
      if (failB) {
        try {
          return await defaultExploreImpl({ failB: true })(params)
        } catch (err) {
          throw err
        }
      }
      return defaultExploreImpl()(params)
    })

    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B])
    agg.enter()
    agg.selectChannel(CH_MALE)
    await waitIdle(agg)

    expect(state.books.map((book) => book.name)).toEqual(['斗破苍穹', '武动乾坤'])
    expect(agg.state.srcState['https://b.test']).toMatchObject({ name: '乙源', ok: 0, fail: 2, lastErr: 'internal error' })
    expect(agg.state.lastError).toBe('internal error')
    expect(agg.summary()).toEqual({ total: 2, ok: 1, failed: ['乙源'] })

    failB = false
    const before = exploreBookMock.mock.calls.length
    const retried = await agg.retryFailed()
    expect(retried).toBe(true)
    await waitIdle(agg)

    // 重试会清掉该分类全部缓存后整体重拉（与增强版 Phase 2 行为一致）：4 个来源页请求
    expect(exploreBookMock.mock.calls.length - before).toBe(4)
    expect(agg.summary()).toEqual({ total: 2, ok: 2, failed: [] })
    expect(state.books.map((book) => book.name)).toEqual(['斗破苍穹', '武动乾坤', '独立书'])
    expect((state.books[0] as SearchBook & { _srcCount?: number })._srcCount).toBe(2)
  })

  it('appends further pages on loadMore without duplicating merged books', async () => {
    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B])
    agg.enter()
    agg.selectChannel(CH_MALE)
    await waitIdle(agg)
    expect(state.books).toHaveLength(3)

    await agg.loadMore()
    expect(state.page).toBe(3)
    expect(state.hasMore).toBe(true)
    expect(state.books.map((book) => book.name)).toEqual(['斗破苍穹', '大主宰', '武动乾坤', '独立书'])
    const douPo = state.books[0] as SearchBook & { _srcCount?: number }
    expect(douPo._srcCount).toBe(2)

    // 第 4 页没有任何新书 → 停止翻页
    await agg.loadMore()
    expect(state.page).toBe(4)
    expect(state.hasMore).toBe(false)
    expect(state.books).toHaveLength(4)
  })

  it('drops stale generation results when the category changes mid-flight', async () => {
    const gates = new Map<string, (value: ExploreBookResponse) => void>()
    exploreBookMock.mockImplementation((params) => {
      const key = `${params.bookSourceUrl}|${params.ruleFindUrl}`
      if (params.ruleFindUrl === '/a/city{{page}}') {
        return Promise.resolve([searchBook('都市一哥', '某作者', 'https://a.test', 'https://a.test/city/1')])
      }
      return new Promise<ExploreBookResponse>((resolve) => {
        gates.set(key, resolve)
      })
    })

    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B])
    agg.enter()
    agg.selectChannel(CH_MALE)
    // 玄幻的第 1 页请求被挂起；此时切到都市
    const staleRun = agg.selectCategoryUrl('AGG:都市')
    await staleRun
    expect(state.books.map((book) => book.name)).toEqual(['都市一哥'])
    expect(agg.state.cat).toBe('都市')

    // 放行旧代际的玄幻响应
    for (const resolve of gates.values()) {
      resolve([searchBook('旧代际书', '作者', 'https://a.test', 'https://a.test/old')])
    }
    for (let i = 0; i < 8; i++) await Promise.resolve()

    expect(state.books.map((book) => book.name)).toEqual(['都市一哥'])
    expect(agg.state.cat).toBe('都市')
    expect(agg.state.busy).toBe(false)
  })

  it('reloadCurrent re-aggregates the active category and restore rebuilds kinds', async () => {
    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B])
    agg.enter()
    agg.selectChannel(CH_MALE)
    await waitIdle(agg)

    const before = exploreBookMock.mock.calls.length
    await agg.reloadCurrent()
    await waitIdle(agg)
    // 重新聚合命中 5 分钟缓存：不再发起网络请求，但结果仍写回
    expect(exploreBookMock.mock.calls.length).toBe(before)
    expect(state.books.map((book) => book.name)).toEqual(['斗破苍穹', '武动乾坤', '独立书'])

    state.kinds = []
    agg.restore()
    expect(state.kinds.map((kind) => kind.url)).toEqual(['AGG:玄幻', 'AGG:都市'])
  })

  it('handles an unknown category as an empty result without throwing', async () => {
    const { state, agg } = makeHarness([SOURCE_A, SOURCE_B])
    agg.enter()
    await agg.selectCategoryUrl('AGG:不存在的分类')
    await waitIdle(agg)

    expect(state.books).toEqual([])
    expect(state.hasMore).toBe(false)
    expect(agg.state.busy).toBe(false)
    expect(exploreBookMock).not.toHaveBeenCalled()
  })
})
