import { describe, expect, it } from 'vitest'
import type { BookSource } from '../types'
import {
  AGG_SOURCES_CHANNEL,
  CH_FEMALE,
  CH_MALE,
  CH_OTHER,
  SOURCE_ROW_KEY,
  absorbList,
  aggChannelKinds,
  aggChannelMeta,
  aggKindList,
  aggSourceKinds,
  bookKey,
  buildAggIndex,
  cleanSourceName,
  hasAggregatableSources,
  isExcludedAggSource,
  isSourceRowShown,
  normText,
  parseAggExploreUrl,
  persistSourceRowShown,
  seedDedupeMaps,
  sortBooks,
  type AggBook,
} from './exploreAggregate'

function source(overrides: Partial<BookSource> & { bookSourceName: string; bookSourceUrl: string }): BookSource {
  return { enabled: true, enabledExplore: true, ...overrides }
}

describe('parseAggExploreUrl', () => {
  it('parses 频道·分类::url lines and classifies channels', () => {
    const items = parseAggExploreUrl([
      '🔵男频·玄幻奇幻::/ls/12-{{page}}.html',
      '🔴女频·古代言情::/w/1/{{page}}.html',
      '🟡榜单·热销榜::/rank/{{page}}',
      '🔵男频·科幻::/ls/13/{{page}}.html',
    ].join('\n'))
    expect(items).toEqual([
      { ch: CH_MALE, cat: '玄幻奇幻', url: '/ls/12-{{page}}.html', title: '🔵男频·玄幻奇幻' },
      { ch: CH_FEMALE, cat: '古代言情', url: '/w/1/{{page}}.html', title: '🔴女频·古代言情' },
      { ch: CH_OTHER + '榜单', cat: '热销榜', url: '/rank/{{page}}', title: '🟡榜单·热销榜' },
      { ch: CH_MALE, cat: '科幻', url: '/ls/13/{{page}}.html', title: '🔵男频·科幻' },
    ])
  })

  it('falls back to 男频/女频 keyword matching and 🟡其他 default', () => {
    const items = parseAggExploreUrl('男频热榜::/m\n女频精选::/f\n📚 书库::/all\n无链接::\n坏行没有分隔符')
    expect(items.map((item) => [item.ch, item.cat, item.url])).toEqual([
      [CH_MALE, '男频热榜', '/m'],
      [CH_FEMALE, '女频精选', '/f'],
      [CH_OTHER + '其他', '📚 书库', '/all'],
    ])
  })

  it('accepts JSON array exploreUrl and ignores invalid input', () => {
    const json = JSON.stringify([
      { title: '🔵男频·都市', url: '/city/{{page}}' },
      { title: '不合法', url: '' },
    ])
    expect(parseAggExploreUrl(json)).toEqual([
      { ch: CH_MALE, cat: '都市', url: '/city/{{page}}', title: '🔵男频·都市' },
    ])
    expect(parseAggExploreUrl('')).toEqual([])
    expect(parseAggExploreUrl(undefined)).toEqual([])
    expect(parseAggExploreUrl('@js:...')).toEqual([])
  })
})

describe('source exclusion and index', () => {
  it('strips invisible variation selectors before matching excluded names', () => {
    expect(cleanSourceName('🎃QQ阅读🎃\uFE0F#2')).toBe('🎃QQ阅读🎃#2')
    expect(isExcludedAggSource('🎃QQ阅读🎃\uFE0F#2')).toBe(true)
    expect(isExcludedAggSource('玄幻阁子')).toBe(true)
    expect(isExcludedAggSource('玄幻阁子二')).toBe(false)
    expect(isExcludedAggSource('其他书源')).toBe(false)
  })

  const sources: BookSource[] = [
    source({
      bookSourceName: '甲源',
      bookSourceUrl: 'https://a.test',
      exploreUrl: '🔵男频·玄幻::/a/x{{page}}\n🔵男频·都市::/a/city{{page}}',
    }),
    source({
      bookSourceName: '乙源',
      bookSourceUrl: 'https://b.test',
      exploreUrl: '🔵男频·玄幻::/b/x{{page}}\n🔴女频·言情::/b/love{{page}}',
    }),
    source({
      bookSourceName: '停用源',
      bookSourceUrl: 'https://c.test',
      enabled: false,
      exploreUrl: '🔵男频·科幻::/c/sf{{page}}',
    }),
    source({ bookSourceName: '玄幻阁子', bookSourceUrl: 'https://d.test', exploreUrl: '🔵男频·玄幻::/d/{{page}}' }),
    source({ bookSourceName: '无发现', bookSourceUrl: 'https://e.test', enabledExplore: false, exploreUrl: '🔵男频·玄幻::/e/{{page}}' }),
    source({ bookSourceName: '无规则', bookSourceUrl: 'https://f.test', exploreUrl: '' }),
  ]

  it('builds the index from eligible sources only and flags disabled entries', () => {
    const { idx } = buildAggIndex(sources)
    expect(Array.from(idx.keys()).sort()).toEqual(['玄幻', '科幻', '言情', '都市'].sort())
    const fantasy = idx.get('玄幻')!
    expect(fantasy.map((entry) => entry.src)).toEqual(['https://a.test', 'https://b.test'])
    expect(fantasy.map((entry) => entry.prio)).toEqual([0, 1])
    const scifi = idx.get('科幻')!
    expect(scifi).toHaveLength(1)
    expect(scifi[0]!.disabled).toBe(true)
  })

  it('computes channel meta and kind lists with enabled-only counts', () => {
    const index = buildAggIndex(sources)
    const meta = aggChannelMeta(index)
    expect(meta.order).toEqual([CH_MALE, CH_FEMALE])
    const kinds = aggChannelKinds(index)
    expect(kinds).toEqual([
      { title: '🔵男频 (2 类)', url: 'AGG#🔵男频', type: 'url' },
      { title: '🔴女频 (1 类)', url: 'AGG#🔴女频', type: 'url' },
      { title: '🟡按源浏览', url: `AGG#${AGG_SOURCES_CHANNEL}`, type: 'url' },
    ])
    const male = aggKindList(index, CH_MALE)
    // 仅剩停用源的分类（科幻）不计入；同覆盖数按分类名稳定排序
    expect(male.map((kind) => kind.url)).toEqual(['AGG:玄幻', 'AGG:都市'])
    expect(male[0]!.title).toBe('玄幻 (2源)')
    expect(male[1]!.title).toBe('都市')
  })

  it('lists all candidate sources in 按源浏览, greying out disabled ones', () => {
    const kinds = aggSourceKinds(sources)
    expect(kinds).toEqual([
      { title: '甲源', url: 'AGG@https://a.test', type: 'url' },
      { title: '乙源', url: 'AGG@https://b.test', type: 'url' },
      { title: '🚫 停用源 (停用)', url: 'AGG#__disabled__', type: 'url' },
    ])
    expect(hasAggregatableSources(sources)).toBe(true)
    expect(hasAggregatableSources([sources[2]!])).toBe(false)
  })
})

describe('dedupe keys and deterministic sorting', () => {
  it('normalizes text with NFKC, removes spaces/punctuation and lowercases', () => {
    expect(normText('《 斗破·苍穹 》 天蚕土豆')).toBe('斗破苍穹天蚕土豆')
    expect(normText('ＡＢＣ　Test-1')).toBe('abctest1')
  })

  it('uses name|author for authored books and a source-scoped weak key otherwise', () => {
    expect(bookKey({ name: '斗破·苍穹', author: '天蚕土豆', _aggSrc: '甲' }))
      .toBe(bookKey({ name: '斗破 苍穹', author: '天蚕土豆', _aggSrc: '乙' }))
    const weakA = bookKey({ name: '无题', author: '', _aggSrc: '甲' })
    const weakB = bookKey({ name: '无题', author: '', _aggSrc: '乙' })
    expect(weakA).not.toBe(weakB)
    expect(weakA.startsWith('w:')).toBe(true)
  })

  it('merges across sources by key and keeps the best priority and source list', () => {
    const byKey = new Map<string, AggBook>()
    const byUrl = new Map<string, AggBook>()
    absorbList(byKey, [
      { name: '斗破苍穹', author: '天蚕土豆', bookUrl: 'https://a.test/b1', origin: 'https://a.test', _aggSrc: '甲源', _aggSrcUrl: 'https://a.test', _aggPrio: 1 },
      { name: '斗破苍穹', author: '天蚕土豆', bookUrl: 'https://b.test/b9', origin: 'https://b.test', _aggSrc: '乙源', _aggSrcUrl: 'https://b.test', _aggPrio: 3 },
    ], byUrl)
    expect(byKey.size).toBe(1)
    const merged = Array.from(byKey.values())[0]!
    expect(merged._aggSources).toEqual(['甲源', '乙源'])
    expect(merged._aggPrio).toBe(1)
    expect(merged.bookUrl).toBe('https://a.test/b1')
  })

  it('does not merge same-name books by different authors or empty-author books across sources', () => {
    const byKey = new Map<string, AggBook>()
    const byUrl = new Map<string, AggBook>()
    absorbList(byKey, [
      { origin: 'https://t.test', name: '同名的书', author: '作者甲', bookUrl: 'https://a.test/1', _aggSrc: '甲源', _aggSrcUrl: 'https://a.test', _aggPrio: 0 },
      { origin: 'https://t.test', name: '同名的书', author: '作者乙', bookUrl: 'https://b.test/1', _aggSrc: '乙源', _aggSrcUrl: 'https://b.test', _aggPrio: 1 },
      { origin: 'https://t.test', name: '无作者书', author: '', bookUrl: 'https://a.test/2', _aggSrc: '甲源', _aggSrcUrl: 'https://a.test', _aggPrio: 0 },
      { origin: 'https://t.test', name: '无作者书', author: '', bookUrl: 'https://b.test/2', _aggSrc: '乙源', _aggSrcUrl: 'https://b.test', _aggPrio: 1 },
    ], byUrl)
    expect(byKey.size).toBe(4)
  })

  it('falls back to same-source same-URL merging when author strings differ', () => {
    const byKey = new Map<string, AggBook>()
    const byUrl = new Map<string, AggBook>()
    absorbList(byKey, [
      { origin: 'https://t.test', name: '同名', author: '作者：张三', bookUrl: 'https://a.test/1', _aggSrc: '甲源', _aggSrcUrl: 'https://a.test', _aggPrio: 0 },
      { origin: 'https://t.test', name: '同名', author: '张三', bookUrl: 'https://a.test/1', _aggSrc: '甲源', _aggSrcUrl: 'https://a.test', _aggPrio: 0 },
    ], byUrl)
    expect(byKey.size).toBe(1)
  })

  it('sorts deterministically: source count desc → priority asc → name → author → url', () => {
    const books: AggBook[] = [
      { origin: 'https://t.test', name: 'B书', author: '甲', bookUrl: 'u3', _aggPrio: 2, _srcCount: 1 },
      { origin: 'https://t.test', name: 'A书', author: '乙', bookUrl: 'u2', _aggPrio: 2, _srcCount: 1 },
      { origin: 'https://t.test', name: 'A书', author: '甲', bookUrl: 'u1', _aggPrio: 1, _srcCount: 1 },
      { origin: 'https://t.test', name: 'Z书', author: '丙', bookUrl: 'u4', _aggPrio: 9, _srcCount: 3 },
      { origin: 'https://t.test', name: 'A书', author: '甲', bookUrl: 'u0', _aggPrio: 1, _srcCount: 1 },
    ]
    const expected = ['u4', 'u0', 'u1', 'u2', 'u3']
    expect(sortBooks(books.slice()).map((book) => book.bookUrl)).toEqual(expected)
    expect(sortBooks(books.slice().reverse()).map((book) => book.bookUrl)).toEqual(expected)
    expect(sortBooks([...books].sort(() => 0.5 - 0.2)).map((book) => book.bookUrl)).toEqual(expected)
  })

  it('seeds dedupe maps from an existing list for append paging', () => {
    const existing: AggBook[] = [
      { origin: 'https://t.test', name: '书一', author: '作者', bookUrl: 'https://a.test/1', _aggSrc: '甲源', _aggSrcUrl: 'https://a.test', _aggSources: ['甲源'], _srcCount: 1 },
    ]
    const { byKey, byUrl } = seedDedupeMaps(existing)
    expect(byKey.size).toBe(1)
    expect(byUrl.get('https://a.test|https://a.test/1')).toBe(existing[0])
  })
})

describe('source row preference', () => {
  function fakeStorage(initial: Record<string, string>) {
    const data = { ...initial }
    return {
      data,
      getItem: (key: string) => (key in data ? data[key]! : null),
      setItem: (key: string, value: string) => {
        data[key] = value
      },
    }
  }

  it('hides the source row by default and shows it only when stored value is 0', () => {
    expect(isSourceRowShown(fakeStorage({}))).toBe(false)
    expect(isSourceRowShown(fakeStorage({ [SOURCE_ROW_KEY]: '1' }))).toBe(false)
    expect(isSourceRowShown(fakeStorage({ [SOURCE_ROW_KEY]: '0' }))).toBe(true)
    expect(isSourceRowShown(null)).toBe(false)
  })

  it('persists the toggled preference and tolerates storage failures', () => {
    const storage = fakeStorage({})
    persistSourceRowShown(true, storage)
    expect(storage.data[SOURCE_ROW_KEY]).toBe('0')
    expect(isSourceRowShown(storage)).toBe(true)
    persistSourceRowShown(false, storage)
    expect(storage.data[SOURCE_ROW_KEY]).toBe('1')
    const broken = { setItem: () => { throw new Error('quota') } }
    expect(() => persistSourceRowShown(true, broken)).not.toThrow()
  })
})
