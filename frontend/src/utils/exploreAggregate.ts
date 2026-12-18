// 书海聚合的纯函数层：频道/分类解析、来源索引、去重键、确定性排序。
//
// 移植自增强层 Phase 2 的 `enhanced/src/agg/{index,dedupe}.js`（v2.2.0），
// 在原逻辑上做了三点适配：
//   - 输入改为上游 `BookSource[]`（不再依赖注入层伪造的 Pinia 伪源）；
//   - 解析复用上游 `parseExploreCategories`（对 `&&&` / `<br>` / 单引号容错一致）；
//   - 停用书源（`enabled === false`）不再参与聚合拉取，但「按源浏览」仍列出并置灰。
import type { ExploreKind } from '../api/explore'
import type { BookSource, SearchBook } from '../types'
import { parseExploreCategories } from './exploreCategories'

/** 聚合书海伪源地址（只用于下拉选择，不写库、不是真实书源）。 */
export const AGG_URL = '__agg__'
/** 首次聚合每个分类拉取的页数。 */
export const AGG_PAGES = 2
/** 聚合全局并发上限。 */
export const AGG_GLOBAL_MAX = 6
/** 单个分类并发上限。 */
export const AGG_PER_CAT_MAX = 4
/** 聚合结果缓存 TTL（毫秒）。 */
export const AGG_CACHE_TTL = 5 * 60 * 1000
/** 聚合结果缓存条数上限（key = cat|page|src）。 */
export const AGG_CACHE_MAX = 240

export const CH_MALE = '🔵男频'
export const CH_FEMALE = '🔴女频'
export const CH_OTHER = '🟡'
/** 频道按钮的「按源浏览」伪频道。 */
export const AGG_SOURCES_CHANNEL = '__sources__'
/** 来源行显示偏好（localStorage）：'0' = 显示，其余 = 隐藏（默认隐藏）。 */
export const SOURCE_ROW_KEY = 'readerui.hideSourceRow'

/** 显式排除的书源（去不可见字符后按名比较）。 */
export const AGG_EXCLUDE_SOURCES: ReadonlyArray<{ name: string; match: 'exact' | 'includes' }> = [
  { name: '🎃QQ阅读🎃#2', match: 'exact' },
  { name: '玄幻阁子', match: 'exact' },
]

export const AGG_CHANNEL_BUTTONS: ReadonlyArray<{ ch: string; label: string }> = [
  { ch: CH_MALE, label: '👨 男频' },
  { ch: CH_FEMALE, label: '👩 女频' },
  { ch: CH_OTHER + '其他', label: '🟡 其他' },
  { ch: CH_OTHER + '榜单', label: '🏆 榜单' },
  { ch: AGG_SOURCES_CHANNEL, label: '📚 按源浏览' },
]

/** 分类在某个书源里的定位（`exploreUrl` 解析结果 + 所属频道）。 */
export interface AggExploreItem {
  ch: string
  cat: string
  url: string
  title: string
}

/** 聚合索引里的一条「来源→分类」条目。 */
export interface AggEntry {
  src: string
  url: string
  name: string
  ch: string
  prio: number
  disabled: boolean
}

export interface AggIndex {
  idx: Map<string, AggEntry[]>
}

/** 聚合/去重后挂在 `SearchBook` 上的内部字段（只活在内存里，不写库）。 */
export interface AggBook extends SearchBook {
  _aggSrc?: string
  _aggSrcUrl?: string
  _aggPrio?: number
  _aggSources?: string[]
  _srcCount?: number
}

export function cleanSourceName(name: string | undefined | null): string {
  return String(name ?? '').replace(/[\uFE0E\uFE0F\u200B-\u200D]/g, '').trim()
}

export function isExcludedAggSource(name: string | undefined | null): boolean {
  const cleaned = cleanSourceName(name)
  return AGG_EXCLUDE_SOURCES.some((rule) =>
    rule.match === 'includes' ? cleaned.includes(cleanSourceName(rule.name)) : cleaned === cleanSourceName(rule.name),
  )
}

/**
 * 把 `exploreUrl` 解析成带频道的分类列表。
 *
 * 规则形如 `🔵男频·玄幻奇幻::/ls/12-{{page}}.html`（也支持 JSON 数组）。
 * 频道判定：前缀 `🔵男频` / `🔴女频` / `🟡xxx·` 显式标注优先；否则标题含
 * 「男频」「女频」归类；其余落 `🟡其他`。
 */
export function parseAggExploreUrl(exploreUrl: string | null | undefined): AggExploreItem[] {
  const raw = String(exploreUrl ?? '').trim()
  if (!raw) return []
  const out: AggExploreItem[] = []
  for (const item of parseExploreCategories(raw)) {
    const title = item.title.trim()
    const url = item.url.trim()
    if (!title || !url) continue
    let ch = CH_OTHER + '其他'
    let cat = title
    const m = title.match(/^(🔵男频|🔴女频|🟡[^·]*)·(.+)$/)
    if (m && m[1] && m[2]) {
      ch = m[1]
      cat = m[2].trim()
    } else if (title.includes('男频')) {
      ch = CH_MALE
    } else if (title.includes('女频')) {
      ch = CH_FEMALE
    }
    if (!cat) continue
    out.push({ ch, cat, url, title })
  }
  return out
}

/** 可进入聚合索引/「按源浏览」的书源：有发现规则且未关闭「发现」。 */
export function isAggCandidateSource(source: BookSource): boolean {
  return Boolean(source.enabledExplore) && Boolean((source.exploreUrl ?? '').trim()) && !isExcludedAggSource(source.bookSourceName)
}

/** 是否存在可用于聚合的书源（已停用的不算：与上游「停用源不出现在发现页」一致）。 */
export function hasAggregatableSources(sources: readonly BookSource[]): boolean {
  return sources.some((source) => isAggCandidateSource(source) && source.enabled !== false)
}

/**
 * 构建「分类 → 来源条目」索引。
 *
 * `prio` 是书源在完整列表中的原始次序（决定同覆盖数时的稳定排序）；
 * 停用书源照常写入 `prio` 但条目 `disabled=true`，不参与聚合拉取。
 */
export function buildAggIndex(sources: readonly BookSource[]): AggIndex {
  const idx = new Map<string, AggEntry[]>()
  for (let si = 0; si < sources.length; si++) {
    const source = sources[si]
    if (!source || !isAggCandidateSource(source)) continue
    const name = source.bookSourceName ?? ''
    for (const item of parseAggExploreUrl(source.exploreUrl)) {
      let list = idx.get(item.cat)
      if (!list) {
        list = []
        idx.set(item.cat, list)
      }
      list.push({
        src: source.bookSourceUrl,
        url: item.url,
        name,
        ch: item.ch,
        prio: si,
        disabled: source.enabled === false,
      })
    }
  }
  return { idx }
}

export interface AggChannelMeta {
  byCh: Map<string, Array<{ cat: string; n: number }>>
  order: string[]
}

/** 频道及其下的分类（n = 可聚合来源数，只统计启用中的书源）。 */
export function aggChannelMeta(index: AggIndex): AggChannelMeta {
  const byCh = new Map<string, Array<{ cat: string; n: number }>>()
  for (const [cat, list] of index.idx.entries()) {
    const active = list.filter((entry) => !entry.disabled)
    if (!active.length) continue
    const ch = active[0]!.ch
    let bucket = byCh.get(ch)
    if (!bucket) {
      bucket = []
      byCh.set(ch, bucket)
    }
    bucket.push({ cat, n: active.length })
  }
  const order = [CH_MALE, CH_FEMALE].concat(
    Array.from(byCh.keys())
      .filter((ch) => ch !== CH_MALE && ch !== CH_FEMALE)
      .sort(),
  )
  return { byCh, order }
}

/** 第一层：频道列表（含「按源浏览」入口）。 */
export function aggChannelKinds(index: AggIndex): ExploreKind[] {
  const meta = aggChannelMeta(index)
  const kinds: ExploreKind[] = []
  for (const ch of meta.order) {
    const list = meta.byCh.get(ch)
    if (!list || list.length === 0) continue
    kinds.push({ title: `${ch} (${list.length} 类)`, url: `AGG#${ch}`, type: 'url' })
  }
  kinds.push({ title: '🟡按源浏览', url: `AGG#${AGG_SOURCES_CHANNEL}`, type: 'url' })
  return kinds
}

/** 第二层：某频道下的分类（来源覆盖数降序，同数按分类名稳定排序）。 */
export function aggKindList(index: AggIndex, channel: string): ExploreKind[] {
  const meta = aggChannelMeta(index)
  const list = (meta.byCh.get(channel) ?? []).slice()
  list.sort((a, b) => (b.n - a.n) || (a.cat < b.cat ? -1 : a.cat > b.cat ? 1 : 0))
  return list.map((item) => ({
    title: item.cat + (item.n > 1 ? ` (${item.n}源)` : ''),
    url: `AGG:${item.cat}`,
    type: 'url',
  }))
}

/**
 * 「按源浏览」：真实书源列表。
 *
 * 停用书源仍列出但标题加 `🚫 … (停用)` 且 url 为 `AGG#__disabled__`（不可点）。
 */
export function aggSourceKinds(sources: readonly BookSource[]): ExploreKind[] {
  const kinds: ExploreKind[] = []
  for (const source of sources) {
    if (!source || !isAggCandidateSource(source)) continue
    const disabled = source.enabled === false
    kinds.push({
      title: (disabled ? '🚫 ' : '') + source.bookSourceName + (disabled ? ' (停用)' : ''),
      url: disabled ? 'AGG#__disabled__' : `AGG@${source.bookSourceUrl}`,
      type: 'url',
    })
  }
  return kinds
}

// ── 去重与排序 ────────────────────────────────────────────────────────────

export function normText(text: string | undefined | null): string {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[·•・.\-_—()（）:：,，、;；!！?？'"“”‘’《》【】[\]/\\]/g, '')
    .toLowerCase()
}

/**
 * 去重键：`名|作者`（NFKC 归一后）。
 *
 * 作者为空时退化为带源名的 weak key（`w:名|源名`），只在本源内合并，
 * 不跨源合并 —— 避免「同名不同书」被错并。
 */
export function bookKey(book: Partial<AggBook> | null | undefined): string {
  const author = normText(book?.author)
  if (!author) return `w:${normText(book?.name)}|${normText(book?._aggSrc)}`
  return `s:${normText(book?.name)}|${author}`
}

/** 确定性排序：源覆盖数降序 → 源优先级升序 → 书名 → 作者 → URL。 */
export function sortBooks<T extends AggBook>(books: T[]): T[] {
  return books.sort((a, b) => {
    const c = (b._srcCount || 1) - (a._srcCount || 1)
    if (c !== 0) return c
    const pa = a._aggPrio == null ? 9999 : a._aggPrio
    const pb = b._aggPrio == null ? 9999 : b._aggPrio
    if (pa !== pb) return pa - pb
    const na = String(a.name ?? '')
    const nb = String(b.name ?? '')
    if (na !== nb) return na < nb ? -1 : 1
    const aa = String(a.author ?? '')
    const ab = String(b.author ?? '')
    if (aa !== ab) return aa < ab ? -1 : 1
    const ua = String(a.bookUrl ?? '')
    const ub = String(b.bookUrl ?? '')
    return ua < ub ? -1 : ua > ub ? 1 : 0
  })
}

/**
 * 把一条记录并入去重表。
 *
 * 先按 `bookKey` 找同名同作者；未命中时再按「同源 + 同 URL」兜底合并 ——
 * 同一书源对同一 URL 解析出的重复条目（例如 author 混入不同顺序的属性）
 * 必须合并，否则两处 key 不同会导致卡片重复。
 */
export function mergeBookRecord(
  byKey: Map<string, AggBook>,
  book: AggBook,
  byUrl: Map<string, AggBook>,
): AggBook {
  const key = bookKey(book)
  let hit = byKey.get(key)
  const urlKey = byUrl && book.bookUrl ? `${String(book._aggSrcUrl ?? '')}|${String(book.bookUrl)}` : ''
  if (!hit && urlKey) hit = byUrl.get(urlKey)
  if (hit) {
    if (!Array.isArray(hit._aggSources)) hit._aggSources = hit._aggSrc ? [hit._aggSrc] : []
    if (book._aggSrc && !hit._aggSources.includes(book._aggSrc)) hit._aggSources.push(book._aggSrc)
    if (book._aggPrio != null && (hit._aggPrio == null || book._aggPrio < hit._aggPrio)) hit._aggPrio = book._aggPrio
    return hit
  }
  const record: AggBook = { ...book, _aggSources: book._aggSrc ? [book._aggSrc] : [], _srcCount: 1 }
  byKey.set(key, record)
  if (urlKey) byUrl.set(urlKey, record)
  return record
}

export function absorbList(
  byKey: Map<string, AggBook>,
  list: readonly AggBook[] | null | undefined,
  byUrl: Map<string, AggBook>,
): void {
  for (const book of list ?? []) mergeBookRecord(byKey, book, byUrl)
}

/** 把已有列表（追加翻页时的底稿）装回去重表。 */
export function seedDedupeMaps(books: readonly AggBook[]): { byKey: Map<string, AggBook>; byUrl: Map<string, AggBook> } {
  const byKey = new Map<string, AggBook>()
  const byUrl = new Map<string, AggBook>()
  for (const book of books) {
    byKey.set(bookKey(book), book)
    if (book && book.bookUrl) byUrl.set(`${String(book._aggSrcUrl ?? '')}|${String(book.bookUrl)}`, book)
  }
  return { byKey, byUrl }
}

/** 来源行是否显示：只有显式存过 `'0'` 才算显示（默认隐藏）。 */
export function isSourceRowShown(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(SOURCE_ROW_KEY) === '0'
  } catch {
    return false
  }
}

export function persistSourceRowShown(shown: boolean, storage: Pick<Storage, 'setItem'> | null | undefined): void {
  try {
    storage?.setItem(SOURCE_ROW_KEY, shown ? '0' : '1')
  } catch {
    // 忽略隐私模式/配额问题：偏好落盘失败不影响本次切换
  }
}
