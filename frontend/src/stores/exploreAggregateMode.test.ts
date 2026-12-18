import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useExploreStore } from './explore'
import { useSourceStore } from './source'
import { getBookSources } from '../api/source'
import { exploreBook, getExploreKinds, runExploreAction } from '../api/explore'
import type { BookSource, SearchBook } from '../types'
import type { ExploreBookResponse } from '../api/explore'
import { AGG_URL, CH_MALE } from '../utils/exploreAggregate'

vi.mock('../api/source', () => ({
  getBookSources: vi.fn(),
}))

vi.mock('../api/explore', async () => {
  const actual = await vi.importActual<typeof import('../api/explore')>('../api/explore')
  return {
    exploreKindType: actual.exploreKindType,
    exploreKindChars: actual.exploreKindChars,
    exploreKindLabel: actual.exploreKindLabel,
    exploreBook: vi.fn(),
    getExploreKinds: vi.fn(),
    runExploreAction: vi.fn(),
  }
})

const getBookSourcesMock = vi.mocked(getBookSources)
const exploreBookMock = vi.mocked(exploreBook)
const getExploreKindsMock = vi.mocked(getExploreKinds)
const runExploreActionMock = vi.mocked(runExploreAction)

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
  exploreUrl: '🔵男频·玄幻::/b/x{{page}}',
}

function book(name: string, author: string, origin: string, url: string): SearchBook {
  return { name, author, origin, bookUrl: url }
}

function mockAggExplore(): void {
  exploreBookMock.mockImplementation(async (params): Promise<ExploreBookResponse> => {
    const page = params.page ?? 1
    if (params.bookSourceUrl === 'https://b.test') {
      if (params.ruleFindUrl === '/b/x{{page}}' && page === 1) {
        return [book('斗破苍穹', '天蚕土豆', 'https://b.test', 'https://b.test/x/1')]
      }
      return []
    }
    if (params.ruleFindUrl === '/a/x{{page}}') {
      return page === 1 ? [book('斗破苍穹', '天蚕土豆', 'https://a.test', 'https://a.test/x/1')] : []
    }
    if (params.ruleFindUrl === '/a/city{{page}}') {
      return page === 1 ? [book('都市一哥', '某作者', 'https://a.test', 'https://a.test/city/1')] : []
    }
    return []
  })
}

describe('explore store × 聚合书海', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    getBookSourcesMock.mockReset()
    exploreBookMock.mockReset()
    getExploreKindsMock.mockReset()
    runExploreActionMock.mockReset()
    exploreBookMock.mockResolvedValue([])
    getExploreKindsMock.mockResolvedValue([])
    runExploreActionMock.mockResolvedValue({
      value: '',
      exploreRefresh: false,
      loginRefresh: false,
      login: false,
      intents: [],
      values: {},
      logs: [],
    })
  })

  it('stays in single-source mode by default (never auto-aggregates)', async () => {
    const sourceStore = useSourceStore()
    sourceStore.sources = [SOURCE_A, SOURCE_B]
    const store = useExploreStore()
    mockAggExplore()

    await store.init()

    expect(store.activeSourceUrl).toBe('https://a.test')
    expect(store.agg.state.active).toBe(false)
    expect(store.books.map((item) => item.name)).toEqual(['斗破苍穹'])
  })

  it('enters aggregation only when the user picks ⭐ 聚合书海', async () => {
    const sourceStore = useSourceStore()
    sourceStore.sources = [SOURCE_A, SOURCE_B]
    const store = useExploreStore()
    mockAggExplore()

    await store.init()
    expect(store.agg.state.active).toBe(false)

    await store.setSource(AGG_URL)

    expect(store.activeSourceUrl).toBe(AGG_URL)
    expect(store.agg.state.active).toBe(true)
    expect(store.agg.hasSources()).toBe(true)
    expect(store.books).toEqual([])
    expect(store.currentSource).toBeUndefined()
    expect(store.categories.map((kind) => kind.url)).toEqual([
      `AGG#${CH_MALE}`,
      'AGG#__sources__',
    ])
  })

  it('aggregates a channel through store.setCategory and merges books across sources', async () => {
    const sourceStore = useSourceStore()
    sourceStore.sources = [SOURCE_A, SOURCE_B]
    const store = useExploreStore()
    mockAggExplore()

    await store.setSource(AGG_URL)
    await store.setCategory(`AGG#${CH_MALE}`)
    await vi.waitFor(() => {
      expect(store.agg.state.busy).toBe(false)
      expect(store.books.length).toBeGreaterThan(0)
    })

    expect(store.activeCategoryUrl).toBe('AGG:玄幻')
    expect(store.agg.state.cat).toBe('玄幻')
    expect(store.books.map((item) => item.name)).toEqual(['斗破苍穹'])
    expect((store.books[0] as SearchBook & { _srcCount?: number })._srcCount).toBe(2)
    expect(store.agg.summary()).toEqual({ total: 2, ok: 2, failed: [] })
    expect(store.page).toBe(2)
  })

  it('re-aggregates the current category when the view re-initialises in agg mode', async () => {
    const sourceStore = useSourceStore()
    sourceStore.sources = [SOURCE_A, SOURCE_B]
    const store = useExploreStore()
    mockAggExplore()

    await store.setSource(AGG_URL)
    await store.setCategory(`AGG#${CH_MALE}`)
    await vi.waitFor(() => {
      expect(store.agg.state.busy).toBe(false)
      expect(store.books.length).toBeGreaterThan(0)
    })
    const callsBefore = exploreBookMock.mock.calls.length

    // 路由离开再回来：store.init() 应当留在聚合模式并复用缓存，而不是退回单源
    await store.init()
    expect(store.activeSourceUrl).toBe(AGG_URL)
    expect(store.agg.state.active).toBe(true)
    expect(store.books).toHaveLength(1)
    expect(exploreBookMock.mock.calls.length).toBe(callsBefore)
  })

  it('keeps agg mode across init() when the list is empty by restoring kinds', async () => {
    const sourceStore = useSourceStore()
    sourceStore.sources = [SOURCE_A, SOURCE_B]
    const store = useExploreStore()
    mockAggExplore()

    await store.setSource(AGG_URL)
    store.books = []
    store.kinds = []
    await store.init()

    expect(store.activeSourceUrl).toBe(AGG_URL)
    expect(store.agg.state.active).toBe(true)
    expect(store.categories.map((kind) => kind.url)).toEqual([`AGG#${CH_MALE}`, 'AGG#__sources__'])
  })

  it('switches back to a single source when picking one from 按源浏览 (AGG@)', async () => {
    const sourceStore = useSourceStore()
    sourceStore.sources = [SOURCE_A, SOURCE_B]
    const store = useExploreStore()
    mockAggExplore()
    exploreBookMock.mockImplementation(async (params) => {
      if (params.bookSourceUrl === 'https://a.test' && params.ruleFindUrl === '/a/x{{page}}') {
        return [book('单源结果', '作者', 'https://a.test', 'https://a.test/single')]
      }
      return []
    })

    await store.setSource(AGG_URL)
    await store.setCategory('AGG@https://a.test')
    await vi.waitFor(() => {
      expect(store.books.length).toBeGreaterThan(0)
    })

    expect(store.agg.state.active).toBe(false)
    expect(store.activeSourceUrl).toBe('https://a.test')
    expect(store.currentSource?.bookSourceName).toBe('甲源')
    expect(store.books.map((item) => item.name)).toEqual(['单源结果'])
  })

  it('switching to a real source from the dropdown leaves agg mode', async () => {
    const sourceStore = useSourceStore()
    sourceStore.sources = [SOURCE_A, SOURCE_B]
    const store = useExploreStore()
    mockAggExplore()

    await store.setSource(AGG_URL)
    await store.setSource('https://b.test')

    expect(store.agg.state.active).toBe(false)
    expect(store.activeSourceUrl).toBe('https://b.test')
    expect(store.currentSource?.bookSourceName).toBe('乙源')
  })
})
