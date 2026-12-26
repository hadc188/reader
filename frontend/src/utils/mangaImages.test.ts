// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { extractMangaImages, mangaImageCssWidth } from './mangaImages'

describe('extractMangaImages', () => {
  it('按正文顺序提取图片，并把相对地址和逐图请求头送进代理', () => {
    const pages = extractMangaImages(
      '<div><img src="/pages/1.jpg"><img data-src="https://img.example/2.jpg,{&quot;headers&quot;:{&quot;Referer&quot;:&quot;https://m.example/&quot;}}"></div>',
      'https://source.example',
      'https://source.example/chapter/10',
    )

    expect(pages).toHaveLength(2)
    const first = new URL(pages[0]!.src, 'https://reader.localhost')
    expect(first.pathname).toBe('/chapterImage')
    expect(first.searchParams.get('path')).toBe('https://source.example/pages/1.jpg')

    const second = new URL(pages[1]!.src, 'https://reader.localhost')
    expect(second.searchParams.get('path')).toBe('https://img.example/2.jpg')
    expect(JSON.parse(second.searchParams.get('headers') || '{}')).toEqual({
      Referer: 'https://m.example/',
    })
  })

  it('过滤 data 占位图、文字气泡和重复图片', () => {
    const pages = extractMangaImages(
      '<img src="data:image/png;base64,AAAA"><img src="https://img.example/a.jpg,{&quot;style&quot;:&quot;text&quot;}"><img src="https://img.example/1.jpg"><img src="https://img.example/1.jpg">',
      'https://source.example',
      'https://source.example/chapter/1',
    )
    expect(pages).toHaveLength(1)
    expect(pages[0]!.originalUrl).toBe('https://img.example/1.jpg')
  })

  it('懒加载图片优先使用 data-src，不把占位图送进阅读器', () => {
    const pages = extractMangaImages(
      '<img src="/images/placeholder.gif" data-src="https://img.example/real.jpg" class="lazy">',
      'https://source.example',
      'https://source.example/chapter/1',
    )

    expect(pages).toHaveLength(1)
    expect(pages[0]!.originalUrl).toBe('https://img.example/real.jpg')
  })

  it('按设备像素比限制显示宽度，不让 720px 长图被拉伸到整列', () => {
    expect(mangaImageCssWidth(720, 1.25)).toBe(576)
    expect(mangaImageCssWidth(720, 1)).toBe(720)
    expect(mangaImageCssWidth(0, 1.25)).toBe(0)
  })

  it('兼容书源脚本直接拼进 src 的未转义请求头 JSON', () => {
    const pages = extractMangaImages(
      '<img src="https://img.example/1.jpg,{"headers":{"Referer":"{{getUrl2()}}/"}}">',
      'https://source.example/',
      'https://source.example/chapter/1',
    )

    expect(pages).toHaveLength(1)
    expect(pages[0]!.originalUrl).toBe('https://img.example/1.jpg')
    const proxied = new URL(pages[0]!.src, 'https://reader.localhost')
    expect(JSON.parse(proxied.searchParams.get('headers') || '{}')).toEqual({
      Referer: '{{getUrl2()}}/',
    })
  })
})
