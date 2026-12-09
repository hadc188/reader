import { describe, expect, it } from 'vitest'
import {
  getExploreCategoryKey,
  getInitialExploreCategoryUrl,
  isExploreCategorySection,
  isJsExploreUrl,
  parseExploreCategories,
} from './exploreCategories'

describe('exploreCategories', () => {
  it('keeps Legado section headers while selecting the first real category', () => {
    const categories = parseExploreCategories(JSON.stringify([
      { title: '排行🏷榜单', url: '' },
      { title: '总排行榜', url: '/rank/' },
      { title: '月排行榜', url: '/rank/monthvisit/' },
      { title: '标签🏷分类', url: '' },
      { title: '全部分类', url: '/fenlei/{{page}}.html' },
    ]))

    expect(categories.map((item) => item.title)).toEqual([
      '排行🏷榜单',
      '总排行榜',
      '月排行榜',
      '标签🏷分类',
      '全部分类',
    ])
    expect(isExploreCategorySection(categories[0])).toBe(true)
    expect(isExploreCategorySection(categories[1])).toBe(false)
    expect(getInitialExploreCategoryUrl(categories)).toBe('/rank/')
  })

  it('splits single-line exploreUrl on runs of ampersands (&&&)', () => {
    // 整条 exploreUrl 单行、用 `&&&` 分隔；只按换行切会只剩第一个标签。
    const categories = parseExploreCategories(
      '玄幻奇幻::https://example.test/book/list.html?c=1&page={{page}}&&&武侠仙侠::https://example.test/book/list.html?c=2&page={{page}}&&&都市言情::https://example.test/book/list.html?c=3&page={{page}}'
    )

    expect(categories).toEqual([
      { title: '玄幻奇幻', url: 'https://example.test/book/list.html?c=1&page={{page}}' },
      { title: '武侠仙侠', url: 'https://example.test/book/list.html?c=2&page={{page}}' },
      { title: '都市言情', url: 'https://example.test/book/list.html?c=3&page={{page}}' },
    ])
    expect(getInitialExploreCategoryUrl(categories)).toContain('c=1')
  })

  it('still splits legacy newline and <br> separated categories', () => {
    expect(parseExploreCategories('玄幻::/a\n都市::/b<br/>科幻::/c').map((item) => item.title)).toEqual([
      '玄幻',
      '都市',
      '科幻',
    ])
  })

  it('reads name as title in explore json arrays', () => {
    const categories = parseExploreCategories(
      JSON.stringify([
        { name: '分类一', url: '/a' },
        { name: '分类二', url: '/b' },
      ])
    )

    expect(categories).toEqual([
      { title: '分类一', url: '/a' },
      { title: '分类二', url: '/b' },
    ])
  })

  it('creates stable unique keys for repeated empty-url section headers', () => {
    const categories = parseExploreCategories(JSON.stringify([
      { title: '排行🏷榜单', url: '' },
      { title: '标签🏷分类', url: '' },
    ]))

    expect(getExploreCategoryKey(categories[0], 0)).not.toBe(getExploreCategoryKey(categories[1], 1))
  })

  it('parses relaxed json categories with angle bracket style objects', () => {
    const categories = parseExploreCategories(
      '[{"title":"排行🏷榜单","url":"","style":<"layout_flexBasisPercent":1,"layout_flexGrow":1>},{"title":"总排行榜","url":"/rank/","style":<"layout_flexBasisPercent":0.4,"layout_flexGrow":1>}]'
    )

    expect(categories).toEqual([
      { title: '排行🏷榜单', url: '' },
      { title: '总排行榜', url: '/rank/' },
    ])
    expect(getInitialExploreCategoryUrl(categories)).toBe('/rank/')
  })

  it('parses relaxed json categories with angle bracket item objects', () => {
    const categories = parseExploreCategories(
      '[<"style":<"layout_flexBasisPercent":1.0,"layout_flexGrow":1>,"title":"书 库","url":"/book/category/catalog.html">,<"style":<"layout_flexBasisPercent":0.25,"layout_flexGrow":1>,"title":"排 行","url":"/book/ranking.html">,<"style":<"layout_flexBasisPercent":0.25,"layout_flexGrow":1>,"title":">","url":"/ranking/hits/2.html">]'
    )

    expect(categories).toEqual([
      { title: '书 库', url: '/book/category/catalog.html' },
      { title: '排 行', url: '/book/ranking.html' },
      { title: '>', url: '/ranking/hits/2.html' },
    ])
    expect(getInitialExploreCategoryUrl(categories)).toBe('/book/category/catalog.html')
  })
})

describe('isJsExploreUrl', () => {
  it('detects the js rule forms used by the failing aggregate sources', () => {
    expect(isJsExploreUrl('@js:QMA_DISC.explore.call(this)')).toBe(true)
    expect(isJsExploreUrl('@JS:  upper case')).toBe(true)
    expect(isJsExploreUrl('<js>\nlet config = getConfig.call(this);\n</js>')).toBe(true)
    expect(isJsExploreUrl('  <js>padded</js>')).toBe(true)
  })

  it('leaves plain text and json rules to the local parser', () => {
    expect(isJsExploreUrl('玄幻::https://m.gamma.example.com/xuanhuan/{{page}}/')).toBe(false)
    expect(isJsExploreUrl('[{"title":"书 库","url":"/x"}]')).toBe(false)
    expect(isJsExploreUrl('')).toBe(false)
    expect(isJsExploreUrl(null)).toBe(false)
    expect(isJsExploreUrl(undefined)).toBe(false)
  })
})
