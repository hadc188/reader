// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  sanitizeEpubChapterHtml,
  sanitizeSourceChapterHtml,
} from './readerHtmlSanitize'

describe('sanitizeSourceChapterHtml', () => {
  it('removes scripts, iframes, event handlers and javascript: urls', () => {
    const out = sanitizeSourceChapterHtml(
      '<p>正文<script>alert(1)</script><iframe srcdoc="<script>x</script>"></iframe>'
      + '<img src="https://a.com/x.png" onerror="alert(2)">'
      + '<a href="javascript:alert(3)">链</a></p>',
    )

    expect(out).toContain('正文')
    expect(out).toContain('src="https://a.com/x.png"')
    expect(out).not.toContain('<script')
    expect(out).not.toContain('<iframe')
    expect(out).not.toContain('onerror')
    expect(out).not.toContain('javascript:')
  })

  it('strips source <style> and inline style so layouts cannot leak or cover content', () => {
    const out = sanitizeSourceChapterHtml(
      '<style>.x{background:url(https://tracker/a)}</style>'
      + '<p style="display:none;background:url(https://tracker/b)">正文</p>',
    )

    expect(out).toBe('<p>正文</p>')
  })

  it('keeps reader data attributes and the source image options suffix', () => {
    const out = sanitizeSourceChapterHtml(
      '<img src="https://a.com/x.png,{&quot;style&quot;:&quot;text&quot;}" '
      + 'data-source-click="showConfigPanel()" data-source-raw-src="https://a.com/x.png">',
    )

    expect(out).toContain('data-source-click="showConfigPanel()"')
    expect(out).toContain('data-source-raw-src="https://a.com/x.png"')
    expect(out).toContain('{&quot;style&quot;:&quot;text&quot;}')
  })

  it('keeps ordinary reading markup such as tables and ruby', () => {
    const out = sanitizeSourceChapterHtml(
      '<table><tr><td>甲</td></tr></table><ruby>汉<rt>han</rt></ruby>',
    )

    expect(out).toContain('<table>')
    expect(out).toContain('<ruby>')
  })
})

describe('sanitizeEpubChapterHtml', () => {
  it('keeps the book style block and svg cover image', () => {
    const out = sanitizeEpubChapterHtml(
      '<div class="epub-chapter-content">'
      + '<style>.epub-chapter-content p{text-indent:2em}</style>'
      + '<svg viewBox="0 0 1 1"><image xlink:href="/reader3/localEpubAsset?a=1" '
      + 'xmlns:xlink="http://www.w3.org/1999/xlink"/></svg>'
      + '</div>',
    )

    expect(out).toContain('<style>')
    expect(out).toContain('text-indent:2em')
    expect(out).toContain('<svg')
    expect(out).toContain('xlink:href="/reader3/localEpubAsset?a=1"')
  })

  it('still removes scripts, iframes and event handlers', () => {
    const out = sanitizeEpubChapterHtml(
      '<div class="epub-chapter-content" onclick="alert(1)">'
      + '<script>alert(2)</script><iframe src="https://evil"></iframe>'
      + '<p style="color:red">正文</p></div>',
    )

    expect(out).toContain('正文')
    expect(out).toContain('style="color:red"')
    expect(out).not.toContain('<script')
    expect(out).not.toContain('<iframe')
    expect(out).not.toContain('onclick')
  })

  it('keeps internal epub chapter and anchor routing data', () => {
    const out = sanitizeEpubChapterHtml(
      '<a href="local-epub:abc#3" data-epub-chapter-index="3" '
      + 'data-epub-anchor="section-2">跳转</a>',
    )

    expect(out).toContain('data-epub-chapter-index="3"')
    expect(out).toContain('data-epub-anchor="section-2"')
    expect(out).toContain('href="local-epub:abc#3"')
    expect(out).toContain('>跳转</a>')
  })
})
