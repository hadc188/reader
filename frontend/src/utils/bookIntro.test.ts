import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  INTRO_CACHE_KEY,
  INTRO_MISSING_TEXT,
  createBookIntroCache,
  createIntroFetcher,
  introHostOf,
  introKeyOf,
  introOriginOf,
} from './bookIntro'

function memStorage(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial }
  return {
    data,
    getItem: (key: string) => (key in data ? data[key]! : null),
    setItem: (key: string, value: string) => {
      data[key] = value
    },
  }
}

const BOOK_A = { origin: 'https://a.test', originName: '甲源', bookUrl: 'https://a.test/book/1', name: '书甲', author: '作者' }
const KEY_A = 'https://a.test|https://a.test/book/1'

afterEach(() => {
  vi.useRealTimers()
})

describe('book intro keys', () => {
  it('prefers origin and falls back to the aggregate source url', () => {
    expect(introOriginOf({ origin: 'o', _aggSrcUrl: 's' })).toBe('o')
    expect(introOriginOf({ _aggSrcUrl: 's' })).toBe('s')
    expect(introKeyOf(BOOK_A)).toBe(KEY_A)
    expect(introKeyOf({ bookUrl: 'u' })).toBe('|u')
    expect(introHostOf('https://a.test/x')).toBe('a.test')
    expect(introHostOf('not a url')).toBe('local')
    expect(introHostOf('')).toBe('local')
    expect(INTRO_MISSING_TEXT).toBe('简介暂缺')
  })
})

describe('book intro cache', () => {
  it('stores by key, counts hits/misses and persists with debounce', () => {
    vi.useFakeTimers()
    const storage = memStorage()
    const cache = createBookIntroCache({ storage, debounceMs: 1000, now: () => 1000 })

    expect(cache.get(KEY_A)).toBe('')
    cache.set(KEY_A, '简介 A')
    expect(cache.get(KEY_A, 'legacy|https://a.test/book/1')).toBe('简介 A')
    expect(storage.data[INTRO_CACHE_KEY]).toBeUndefined()

    vi.advanceTimersByTime(1000)
    expect(JSON.parse(storage.data[INTRO_CACHE_KEY]!)).toMatchObject({ [KEY_A]: { v: '简介 A' } })

    const stats = cache.stats()
    expect(stats.hits).toBe(1)
    expect(stats.misses).toBe(1)
    expect(stats.hitRate).toBe(0.5)
    expect(stats.sets).toBe(1)
    expect(cache.size()).toBe(1)
    expect(cache.keys()).toEqual([KEY_A])
  })

  it('expires entries after the TTL and deletes them lazily', () => {
    let now = 1000
    const cache = createBookIntroCache({ now: () => now, ttlMs: 100 })
    cache.set(KEY_A, '简介 A')

    now = 1099
    expect(cache.get(KEY_A)).toBe('简介 A')
    now = 1100
    expect(cache.get(KEY_A)).toBe('简介 A')
    now = 1101
    expect(cache.get(KEY_A)).toBe('')
    expect(cache.stats().expired).toBe(1)
    expect(cache.size()).toBe(0)
  })

  it('evicts the least recently accessed entry when over the limit', () => {
    let now = 100
    const cache = createBookIntroCache({ now: () => now, max: 2 })
    cache.set('k1', '一')
    now = 200
    cache.set('k2', '二')
    now = 300
    // 访问 k1，把它刷新为最近使用；k2 变成最旧
    expect(cache.get('k1')).toBe('一')
    now = 400
    cache.set('k3', '三')

    expect(cache.keys().sort()).toEqual(['k1', 'k3'])
    expect(cache.stats().evictions).toBe(1)
    expect(cache.get('k2')).toBe('')
  })

  it('migrates legacy bookUrl -> string caches into legacy keys', () => {
    const storage = memStorage({
      [INTRO_CACHE_KEY]: JSON.stringify({ 'https://a.test/book/1': '旧版简介' }),
    })
    const cache = createBookIntroCache({ storage, now: () => 1000 })
    expect(cache.get(KEY_A, 'legacy|https://a.test/book/1')).toBe('旧版简介')
    expect(cache.keys()).toEqual(['legacy|https://a.test/book/1'])
    expect(cache.stats().size).toBe(1)
  })

  it('falls back to dropping the oldest half when storage quota fails', () => {
    let failNext = 1
    const writes: string[] = []
    const storage = {
      data: {} as Record<string, string>,
      getItem(key: string) {
        return this.data[key] ?? null
      },
      setItem(key: string, value: string) {
        if (failNext > 0) {
          failNext--
          throw new Error('quota exceeded')
        }
        writes.push(value)
        this.data[key] = value
      },
    }
    const cache = createBookIntroCache({ storage, now: () => 1000 })
    for (let i = 1; i <= 4; i++) cache.set(`k${i}`, `简介${i}`)
    cache.flush()

    expect(cache.stats().lastError).toContain('save: quota exceeded')
    expect(cache.size()).toBe(2)
    expect(writes).toHaveLength(1)
    expect(Object.keys(JSON.parse(writes[0]!)).sort()).toEqual(['k3', 'k4'])
  })

  it('recovers from an unreadable storage payload and can clear itself', () => {
    const storage = memStorage({ [INTRO_CACHE_KEY]: '{not-json' })
    const cache = createBookIntroCache({ storage, now: () => 1000 })
    expect(cache.size()).toBe(0)
    expect(cache.stats().lastError).toContain('load:')

    cache.set(KEY_A, '简介 A')
    cache.clear()
    expect(cache.size()).toBe(0)
    expect(JSON.parse(storage.data[INTRO_CACHE_KEY]!)).toEqual({})
  })
})

async function flushMicrotasks(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

describe('book intro fetcher', () => {
  it('caches a resolved intro and reports host stats', async () => {
    const cache = createBookIntroCache({ now: () => 1000 })
    const resolve = vi.fn(async () => '这是一段简介')
    const onUpdate = vi.fn()
    const fetcher = createIntroFetcher({ cache, resolve, onUpdate, now: () => 1000 })

    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()

    expect(resolve).toHaveBeenCalledTimes(1)
    expect(cache.get(KEY_A)).toBe('这是一段简介')
    expect(fetcher.stats().success).toBe(1)
    expect(fetcher.stats().failed).toBe(0)
    expect(fetcher.stats().byHost['a.test']).toMatchObject({ ok: 1, fail: 0 })
    expect(onUpdate).toHaveBeenCalled()
    fetcher.dispose()
  })

  it('marks an explicit empty intro as missing without retrying', async () => {
    vi.useFakeTimers()
    const cache = createBookIntroCache({ now: () => 1000 })
    const resolve = vi.fn(async () => '')
    const onUpdate = vi.fn()
    const fetcher = createIntroFetcher({ cache, resolve, onUpdate, now: () => 1000 })

    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()

    expect(resolve).toHaveBeenCalledTimes(1)
    expect(fetcher.isFailed(KEY_A)).toBe(true)
    expect(fetcher.stats().failed).toBe(1)
    expect(fetcher.stats().retrying).toBe(0)
    expect(cache.get(KEY_A)).toBe('')
    expect(onUpdate).toHaveBeenCalledTimes(1)

    // 重试窗口过去后也不会再拉（已标记失败，不重试）
    await vi.advanceTimersByTimeAsync(10000)
    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()
    expect(resolve).toHaveBeenCalledTimes(1)
  })

  it('retries a transient failure once after the retry delay and then succeeds', async () => {
    vi.useFakeTimers()
    let now = 1000
    const cache = createBookIntroCache({ now: () => now })
    const resolve = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce('重试成功')
    let fetcher: ReturnType<typeof createIntroFetcher>
    const onUpdate = vi.fn(() => {
      // 模拟视图在 onUpdate 时重扫：已命中缓存或已失败的书不再入队
      if (cache.get(KEY_A)) return
      if (!fetcher.isFailed(KEY_A)) fetcher.enqueue(BOOK_A)
    })
    fetcher = createIntroFetcher({ cache, resolve, onUpdate, now: () => now, retryDelayMs: 3000 })
    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()

    expect(resolve).toHaveBeenCalledTimes(1)
    expect(fetcher.stats().retrying).toBe(1)
    expect(fetcher.isFailed(KEY_A)).toBe(false)
    expect(fetcher.stats().lastError).toContain('network down')

    // 重试窗口未到：重新入队被挡回
    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()
    expect(resolve).toHaveBeenCalledTimes(1)

    now = 4000
    await vi.advanceTimersByTimeAsync(3150)
    await flushMicrotasks()

    expect(resolve).toHaveBeenCalledTimes(2)
    expect(fetcher.isFailed(KEY_A)).toBe(false)
    expect(cache.get(KEY_A)).toBe('重试成功')
    expect(fetcher.stats().success).toBe(1)
    fetcher.dispose()
  })

  it('gives up after the retry budget and flags the book as failed', async () => {
    vi.useFakeTimers()
    let now = 1000
    const cache = createBookIntroCache({ now: () => now })
    const resolve = vi.fn(async () => {
      throw new Error('502 bad gateway')
    })
    let fetcher: ReturnType<typeof createIntroFetcher>
    const onUpdate = vi.fn(() => {
      if (!fetcher.isFailed(KEY_A)) fetcher.enqueue(BOOK_A)
    })
    fetcher = createIntroFetcher({ cache, resolve, onUpdate, now: () => now, retryDelayMs: 3000 })
    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()
    expect(resolve).toHaveBeenCalledTimes(1)

    now = 4000
    await vi.advanceTimersByTimeAsync(3150)
    await flushMicrotasks()

    expect(resolve).toHaveBeenCalledTimes(2)
    expect(fetcher.isFailed(KEY_A)).toBe(true)
    expect(fetcher.stats().failed).toBe(1)
    expect(fetcher.stats().retrying).toBe(0)
    expect(fetcher.stats().byHost['a.test']).toMatchObject({ ok: 0, fail: 1 })

    // 失败后不再重试，即使再次入队
    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  it('caps global and per-host concurrency', async () => {
    const cache = createBookIntroCache({ now: () => 1000 })
    const pending: Array<() => void> = []
    let inFlight = 0
    let maxGlobal = 0
    const hostInFlight = new Map<string, number>()
    let maxPerHost = 0
    const resolve = vi.fn(async (book: { bookUrl?: string }) => {
      const host = introHostOf(book.bookUrl)
      inFlight++
      maxGlobal = Math.max(maxGlobal, inFlight)
      const hostNow = (hostInFlight.get(host) || 0) + 1
      hostInFlight.set(host, hostNow)
      maxPerHost = Math.max(maxPerHost, hostNow)
      await new Promise<void>((done) => pending.push(done))
      inFlight--
      hostInFlight.set(host, (hostInFlight.get(host) || 1) - 1)
      return `简介 ${book.bookUrl}`
    })
    const fetcher = createIntroFetcher({ cache, resolve, now: () => 1000 })
    const books = [
      { origin: 'https://a.test', bookUrl: 'https://a.test/1' },
      { origin: 'https://a.test', bookUrl: 'https://a.test/2' },
      { origin: 'https://a.test', bookUrl: 'https://a.test/3' },
      { origin: 'https://b.test', bookUrl: 'https://b.test/1' },
      { origin: 'https://b.test', bookUrl: 'https://b.test/2' },
      { origin: 'https://b.test', bookUrl: 'https://b.test/3' },
    ]
    for (const book of books) fetcher.enqueue(book)
    await flushMicrotasks()

    expect(resolve.mock.calls.length).toBeLessThanOrEqual(3)
    expect(inFlight).toBe(3)

    // 逐批放行，直到 6 个请求都完成
    for (let guard = 0; guard < 20 && resolve.mock.calls.length < 6; guard++) {
      const release = pending.splice(0, pending.length)
      for (const done of release) done()
      await flushMicrotasks(20)
    }
    const release = pending.splice(0, pending.length)
    for (const done of release) done()
    await flushMicrotasks(20)

    expect(resolve).toHaveBeenCalledTimes(6)
    expect(maxGlobal).toBeLessThanOrEqual(3)
    expect(maxPerHost).toBeLessThanOrEqual(2)
    expect(fetcher.stats().success).toBe(6)
  })

  it('drops in-flight results from a cancelled generation', async () => {
    const cache = createBookIntroCache({ now: () => 1000 })
    let releaseFirst: ((value: string) => void) | null = null
    const resolve = vi
      .fn<() => Promise<string>>()
      .mockImplementationOnce(() => new Promise<string>((done) => {
        releaseFirst = done
      }))
      .mockResolvedValueOnce('新一代简介')
    const fetcher = createIntroFetcher({ cache, resolve, now: () => 1000 })

    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()
    expect(fetcher.stats().active).toBe(1)

    fetcher.cancelPending()
    releaseFirst!('旧代际结果')
    await flushMicrotasks()
    expect(cache.get(KEY_A)).toBe('')
    expect(fetcher.stats().success).toBe(0)

    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()
    expect(resolve).toHaveBeenCalledTimes(2)
    expect(cache.get(KEY_A)).toBe('新一代简介')
    fetcher.dispose()
  })

  it('treats a hung request as a transient timeout failure', async () => {
    vi.useFakeTimers()
    const now = 1000
    const cache = createBookIntroCache({ now: () => now })
    const resolve = vi.fn(() => new Promise<string>(() => undefined))
    const fetcher = createIntroFetcher({ cache, resolve, timeoutMs: 50, now: () => now, retryDelayMs: 3000 })

    fetcher.enqueue(BOOK_A)
    await flushMicrotasks()
    expect(fetcher.stats().active).toBe(1)

    await vi.advanceTimersByTimeAsync(50)
    await flushMicrotasks()

    expect(fetcher.stats().active).toBe(0)
    expect(fetcher.stats().retrying).toBe(1)
    expect(fetcher.stats().lastError).toContain('超时')
    expect(fetcher.isFailed(KEY_A)).toBe(false)
    fetcher.dispose()
  })
})
