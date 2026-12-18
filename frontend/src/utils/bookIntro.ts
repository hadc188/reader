// 书海卡片简介：本地缓存（LRU + TTL + 旧格式迁移）与拉取调度（并发/重试/占位）。
//
// 移植自增强层 Phase 2 的 `enhanced/src/intro/{cache,fetch}.js`（v2.2.0）。
// 与原版差异：
//   - 拉取函数可注入（默认走上游 `api/bookshelf.ts::getBookInfo`），便于单测；
//   - 时间源可注入（`now`），便于用假时钟验证 TTL / LRU。
import { getBookInfo } from '../api/bookshelf'
import type { Book, SearchBook } from '../types'

export const INTRO_CACHE_KEY = 'readerui.intro.v1'
export const INTRO_MAX = 800
export const INTRO_TTL_MS = 7 * 24 * 3600 * 1000
/** 失败占位文案（源明确无简介或重试耗尽后显示）。 */
export const INTRO_MISSING_TEXT = '简介暂缺'

export interface IntroBookLike {
  origin?: string
  originName?: string
  bookUrl?: string
  intro?: string | null
  /** 聚合模式附带的来源地址（`origin` 缺失时的回退）。 */
  _aggSrcUrl?: string
}

export interface IntroCacheStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface IntroCacheOptions {
  max?: number
  ttlMs?: number
  now?: () => number
  storage?: IntroCacheStorage | null
  storageKey?: string
  debounceMs?: number
}

export interface IntroCacheStats {
  size: number
  max: number
  hits: number
  misses: number
  hitRate: number
  evictions: number
  sets: number
  expired: number
  lastError: string
}

export interface IntroCache {
  keyOf: (book: IntroBookLike | null | undefined) => string
  get: (primaryKey: string, legacyKey?: string) => string
  set: (key: string, intro: string) => void
  clear: () => void
  flush: () => void
  dispose: () => void
  stats: () => IntroCacheStats
  size: () => number
  keys: () => string[]
}

interface CacheRecord {
  v: string
  t: number
  a: number
}

/** 简介缓存键的 origin 段：`origin` 优先，其次聚合来源地址。 */
export function introOriginOf(book: IntroBookLike | null | undefined): string {
  return String(book?.origin || book?._aggSrcUrl || '')
}

/** 简介缓存键：`origin|bookUrl`（同一本书在不同书源下是不同的条目）。 */
export function introKeyOf(book: IntroBookLike | null | undefined): string {
  return introOriginOf(book) + '|' + String(book?.bookUrl || '')
}

/**
 * 创建简介缓存。
 *
 * - 键：`origin|bookUrl`；命中时刷新 `a`（最近访问时间），超上限按最久未访问淘汰；
 * - TTL 默认 7 天；过期条目读出即删；
 * - 兼容旧版「bookUrl → 简介字符串」缓存（迁移为 `legacy|url` 键，不丢历史数据）；
 * - 写盘防抖 2 秒；`setItem` 抛配额错误时丢掉最旧一半重试一次，仍失败则放弃本次落盘。
 */
export function createBookIntroCache(opts: IntroCacheOptions = {}): IntroCache {
  const max = Number.isFinite(opts.max) ? (opts.max as number) : INTRO_MAX
  const ttlMs = Number.isFinite(opts.ttlMs) ? (opts.ttlMs as number) : INTRO_TTL_MS
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const storage = opts.storage ?? null
  const storageKey = opts.storageKey || INTRO_CACHE_KEY
  const debounceMs = Number.isFinite(opts.debounceMs) ? (opts.debounceMs as number) : 2000

  const map = new Map<string, CacheRecord>()
  let dirty = false
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let hits = 0
  let misses = 0
  let evictions = 0
  let sets = 0
  let expired = 0
  let lastError = ''

  function load(): void {
    if (!storage) return
    try {
      const rawText = storage.getItem(storageKey)
      const raw = typeof rawText === 'string' ? (JSON.parse(rawText || '{}') as Record<string, unknown>) || {} : {}
      const now = nowFn()
      for (const [key, val] of Object.entries(raw)) {
        if (typeof val === 'string') {
          map.set('legacy|' + key, { v: val, t: now, a: now })
        } else if (val && typeof (val as CacheRecord).v === 'string') {
          const rec = val as CacheRecord
          const t = Number(rec.t) || 0
          map.set(key, { v: rec.v, t, a: Number(rec.a) || t })
        }
      }
    } catch (err) {
      map.clear()
      lastError = 'load: ' + (err instanceof Error ? err.message : String(err))
    }
  }

  function prune(): void {
    while (map.size > max) {
      let oldestKey: string | null = null
      let oldestA = Infinity
      for (const [key, rec] of map) {
        const a = rec.a || rec.t || 0
        if (a < oldestA) {
          oldestA = a
          oldestKey = key
        }
      }
      if (oldestKey == null) break
      map.delete(oldestKey)
      evictions++
    }
  }

  function persist(): void {
    if (!dirty) return
    dirty = false
    if (!storage) return
    try {
      storage.setItem(storageKey, JSON.stringify(Object.fromEntries(map)))
    } catch (err) {
      lastError = 'save: ' + (err instanceof Error ? err.message : String(err))
      try {
        const keys = Array.from(map.keys()).sort(
          (x, y) => (map.get(x)!.a || map.get(x)!.t || 0) - (map.get(y)!.a || map.get(y)!.t || 0),
        )
        const drop = Math.max(1, Math.floor(keys.length / 2))
        for (let i = 0; i < drop; i++) {
          const key = keys[i]
          if (key != null) {
            map.delete(key)
            evictions++
          }
        }
        storage.setItem(storageKey, JSON.stringify(Object.fromEntries(map)))
      } catch {
        // 配额仍失败：放弃本次落盘，内存缓存仍可用
      }
    }
  }

  function touch(): void {
    dirty = true
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      persist()
    }, debounceMs)
  }

  function get(primaryKey: string, legacyKey?: string): string {
    let usedKey = primaryKey
    let rec = map.get(primaryKey)
    if (!rec && legacyKey) {
      rec = map.get(legacyKey)
      if (rec) usedKey = legacyKey
    }
    if (!rec) {
      misses++
      return ''
    }
    if (nowFn() - rec.t > ttlMs) {
      map.delete(usedKey)
      expired++
      misses++
      return ''
    }
    rec.a = nowFn()
    hits++
    return rec.v
  }

  function set(key: string, intro: string): void {
    const now = nowFn()
    map.set(key, { v: String(intro || ''), t: now, a: now })
    sets++
    prune()
    touch()
  }

  function clear(): void {
    map.clear()
    dirty = true
    persist()
  }

  function flush(): void {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    persist()
  }

  function dispose(): void {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (dirty) persist()
  }

  function stats(): IntroCacheStats {
    const totalLookups = hits + misses
    return {
      size: map.size,
      max,
      hits,
      misses,
      hitRate: totalLookups ? hits / totalLookups : 0,
      evictions,
      sets,
      expired,
      lastError,
    }
  }

  load()
  return {
    keyOf: introKeyOf,
    get,
    set,
    clear,
    flush,
    dispose,
    stats,
    size: () => map.size,
    keys: () => Array.from(map.keys()),
  }
}

// ── 拉取调度 ──────────────────────────────────────────────────────────────

export type IntroResolve = (book: IntroBookLike) => Promise<string>

/** 默认拉取：走上游 `/getBookInfo`，返回简介文本（源无简介时为空串）。 */
export async function resolveBookIntro(book: IntroBookLike): Promise<string> {
  const origin = introOriginOf(book)
  const url = String(book.bookUrl || '')
  const detail: Book | null = await getBookInfo(url, origin)
  return typeof detail?.intro === 'string' ? detail.intro.trim() : ''
}

export interface IntroFetcherOptions {
  cache: IntroCache
  /** 拉取函数；抛错视为可重试的暂时失败，返回空串视为「源明确无简介」。 */
  resolve?: IntroResolve
  onUpdate?: () => void
  timeoutMs?: number
  concurrency?: number
  perHost?: number
  maxAttempts?: number
  retryDelayMs?: number
  now?: () => number
}

export interface IntroHostStat {
  ok: number
  fail: number
  lastErr: string
}

export interface IntroFetcherStats {
  pending: number
  active: number
  gen: number
  failed: number
  retrying: number
  success: number
  lastError: string
  byHost: Record<string, IntroHostStat>
}

export interface IntroFetcher {
  enqueue: (book: SearchBook | IntroBookLike) => void
  cancelPending: () => void
  getRec: (key: string) => { attempts: number; nextAt: number; failed: boolean } | null
  isFailed: (key: string) => boolean
  resetRecs: () => void
  stats: () => IntroFetcherStats
  dispose: () => void
}

interface FetcherRecord {
  attempts: number
  nextAt: number
  failed: boolean
}

interface IntroJob {
  key: string
  host: string
  run: () => Promise<void>
}

/** 从书籍地址提取 host（用于单 host 并发限制）。 */
export function introHostOf(url: string | undefined | null): string {
  try {
    return new URL(String(url ?? ''), 'http://local').host || 'unknown'
  } catch {
    return 'unknown'
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false
    const timer = setTimeout(() => {
      if (!done) {
        done = true
        reject(new Error(`简介请求超时: ${label}`))
      }
    }, timeoutMs)
    promise.then(
      (value) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        if (done) return
        done = true
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

/**
 * 创建简介拉取调度器。
 *
 * - 全局并发 3、单 host 并发 2；
 * - 网络/超时/异常 -> 3 秒后重试 1 次；源明确成功但无简介（如 `intro:null`）不重试，直接标记失败；
 * - `cancelPending()` 递增代际并清空未开始队列，旧代际的在途结果丢弃不回写；
 * - 失败按 key 记录（`isFailed`），由界面显示「简介暂缺」占位。
 */
export function createIntroFetcher(opts: IntroFetcherOptions): IntroFetcher {
  const cache = opts.cache
  const resolve = opts.resolve ?? resolveBookIntro
  const onUpdate = opts.onUpdate || (() => undefined)
  const timeoutMs = opts.timeoutMs || 12000
  const CONCURRENCY = opts.concurrency || 3
  const PER_HOST = opts.perHost || 2
  const MAX_ATTEMPTS = opts.maxAttempts || 2
  const RETRY_DELAY_MS = opts.retryDelayMs != null ? opts.retryDelayMs : 3000
  const nowFn = opts.now ?? (() => Date.now())

  let disposed = false
  let GEN = 0
  const queue: IntroJob[] = []
  const activeByHost = new Map<string, number>()
  let active = 0
  const recs = new Map<string, FetcherRecord>()
  const retryTimers = new Set<ReturnType<typeof setTimeout>>()
  const hostStats = new Map<string, IntroHostStat>()
  let success = 0
  let failedCount = 0
  let lastError = ''

  function hostStat(host: string): IntroHostStat {
    let st = hostStats.get(host)
    if (!st) {
      st = { ok: 0, fail: 0, lastErr: '' }
      hostStats.set(host, st)
    }
    return st
  }

  function recOf(key: string): FetcherRecord {
    let rec = recs.get(key)
    if (!rec) {
      rec = { attempts: 0, nextAt: 0, failed: false }
      recs.set(key, rec)
    }
    return rec
  }

  function pump(): void {
    if (disposed) return
    for (let i = 0; i < queue.length && active < CONCURRENCY; i++) {
      const job = queue[i]!
      const hostActive = activeByHost.get(job.host) || 0
      if (hostActive >= PER_HOST) continue
      queue.splice(i, 1)
      i--
      active++
      activeByHost.set(job.host, hostActive + 1)
      void Promise.resolve()
        .then(job.run)
        .catch(() => undefined)
        .finally(() => {
          active--
          const left = (activeByHost.get(job.host) || 1) - 1
          if (left <= 0) activeByHost.delete(job.host)
          else activeByHost.set(job.host, left)
          pump()
        })
    }
  }

  function cancelPending(): void {
    GEN++
    queue.length = 0
  }

  function enqueue(rawBook: SearchBook | IntroBookLike): void {
    const book = rawBook as IntroBookLike
    if (disposed || !book || !book.bookUrl) return
    const key = introKeyOf(book)
    const rec = recOf(key)
    if (rec.failed || rec.attempts >= MAX_ATTEMPTS) return
    if (rec.attempts > 0 && nowFn() < rec.nextAt) return
    if (queue.some((job) => job.key === key)) return
    const gen = GEN
    const host = introHostOf(book.bookUrl)
    const snapshot: IntroBookLike = {
      origin: book.origin,
      bookUrl: book.bookUrl,
      _aggSrcUrl: book._aggSrcUrl,
      intro: book.intro,
    }
    queue.push({
      key,
      host,
      run: async () => {
        if (gen !== GEN || disposed) return
        const st = hostStat(host)
        rec.attempts += 1
        let intro = ''
        let transient = false
        let errMsg = ''
        try {
          const text = await withTimeout(resolve(snapshot), timeoutMs, 'getBookInfo')
          intro = typeof text === 'string' ? text.trim() : ''
        } catch (err) {
          transient = true
          errMsg = err instanceof Error ? err.message : String(err)
          intro = ''
        }
        if (gen !== GEN || disposed) return
        if (intro) {
          recs.delete(key)
          cache.set(key, intro)
          success++
          st.ok++
          onUpdate()
          return
        }
        if (errMsg) {
          lastError = errMsg
          st.lastErr = errMsg
        }
        if (!transient || rec.attempts >= MAX_ATTEMPTS) {
          // 源明确返回成功但无简介（如 intro:null）不重试，直接占位；网络/异常才重试
          if (!rec.failed) failedCount++
          rec.failed = true
          st.fail++
          recs.set(key, rec)
          onUpdate()
        } else {
          rec.nextAt = nowFn() + RETRY_DELAY_MS
          recs.set(key, rec)
          const timer = setTimeout(() => {
            retryTimers.delete(timer)
            if (gen === GEN && !disposed) onUpdate()
          }, RETRY_DELAY_MS + 150)
          retryTimers.add(timer)
          onUpdate()
        }
      },
    })
    pump()
  }

  function resetRecs(): void {
    recs.clear()
    failedCount = 0
    success = 0
    hostStats.clear()
    lastError = ''
    for (const timer of retryTimers) clearTimeout(timer)
    retryTimers.clear()
  }

  function stats(): IntroFetcherStats {
    let retrying = 0
    for (const rec of recs.values()) if (!rec.failed && rec.attempts > 0) retrying++
    const byHost: Record<string, IntroHostStat> = {}
    for (const [host, value] of hostStats) byHost[host] = { ok: value.ok, fail: value.fail, lastErr: value.lastErr }
    return {
      pending: queue.length,
      active,
      gen: GEN,
      failed: failedCount,
      retrying,
      success,
      lastError,
      byHost,
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    cancelPending()
    for (const timer of retryTimers) clearTimeout(timer)
    retryTimers.clear()
  }

  return {
    enqueue,
    cancelPending,
    getRec: (key) => recs.get(key) || null,
    isFailed: (key) => Boolean(recs.get(key)?.failed),
    resetRecs,
    stats,
    dispose,
  }
}
