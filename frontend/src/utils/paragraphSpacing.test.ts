import { describe, expect, it } from 'vitest'
import SOURCE from '../views/ReaderView.vue?raw'
import PAGING_SOURCE from '../composables/useHorizontalPaging.ts?raw'

/**
 * 回归护栏: 段落间距(#61)。
 *
 * 曾经的缺陷:
 *   1. 本地 EPUB 走 `isEpubChapterHtml` 分支后直接返回原书 HTML, 只处理了首行
 *      缩进, 从来没写过段距 —— 调 0.2→2.0 完全无感。
 *   2. 书源正文里用 div/section 逐段排版的, `splitParagraphsAroundExisting`
 *      遇到块级标签会原样保留; 97954fc 又把 applyParagraphSpacingToBlockChildren
 *      删了, 注释里写的「退回只补 margin」没有实现。
 *
 * 现在:
 *   - EPUB 用 CSS 变量 `--p-spacing` 压过原书 p 规则(参考手机端
 *     EpubDirectDocumentBuilder 的 `:where(p){margin-top:0;margin-bottom:…}`);
 *     左右分页在 buildHorizontalBlocks 里给每个 p 写内联 margin。
 *   - 书源里的 div/section 叶级块由 applyParagraphSpacingToLeafBlocks 补 margin;
 *     块内 `<br>` 会先尝试重组成 <p>。
 *   - 测量容器不在 Vue scoped 作用域内, 分页端必须用内联 margin, 保证测量
 *     与实际渲染同一份几何。
 */
describe('段落间距', () => {
  it('applies reader spacing to local EPUB paragraphs over the book stylesheet', () => {
    expect(SOURCE).toMatch(
      /\.chapter-text \.epub-chapter-content p\)\s*\{\s*margin-top:\s*0;\s*margin-bottom:\s*var\(--p-spacing\)/s,
    )
  })

  it('writes paragraph spacing inline for paged blocks', () => {
    // 测量容器直接挂在 body 下, 不在 Vue scoped 的 data-v 祖先链里;
    // `:deep(.chapter-text p)` 在测量端不生效, 内联 margin 才能保证两边同一份几何。
    expect(PAGING_SOURCE).toMatch(/root\.querySelectorAll<HTMLParagraphElement>\('p'\)/)
    expect(PAGING_SOURCE).toContain('paragraph.style.marginBottom = paragraphSpacing')
    expect(PAGING_SOURCE).toContain('config.value.paragraphSpacing')
    // 不要再加一条测量端看不见的 `.chapter-text p { margin: var(--p-spacing) }`
    expect(SOURCE).not.toMatch(
      /\.chapter-text p\)\s*\{\s*margin-top:\s*0;\s*margin-bottom:\s*var\(--p-spacing\)/s,
    )
  })

  it('fills spacing for leaf div/section paragraphs from book sources', () => {
    expect(SOURCE).toMatch(/function applyParagraphSpacingToLeafBlocks/)
    expect(SOURCE).toMatch(/applyParagraphSpacingToLeafBlocks\(wrapper\)/)
    expect(SOURCE).toMatch(/block\.querySelector\(PARAGRAPH_BLOCK_DESCENDANT_SELECTOR\)/)
  })

  it('splits <br> lines inside a leaf block before falling back to a block margin', () => {
    expect(SOURCE).toMatch(/if \(block\.querySelector\('br'\)\) \{[\s\S]*?splitParagraphs\(block\.innerHTML, options\)/)
  })

  it('lets div-based paragraphs share the source indent class', () => {
    expect(SOURCE).toMatch(/\.chapter-text \.reader-indent/)
    expect(SOURCE).not.toMatch(/\.chapter-text p\.reader-indent/)
    // 分页器的 normalizeParagraphHtml 只认 <p>, 测量容器又在 .chapter-text 作用域外,
    // 块级段落的缩进必须同时写内联, 实际页与测量端才能用同一份几何。
    expect(SOURCE).toMatch(/if \(options\.firstLineIndent\) block\.style\.textIndent = '2em'/)
  })

  it('forces first-line indent on local EPUB prose, not just when paging', () => {
    // 很多 EPUB(如只有 margin、没有 text-indent 的排版)本身不缩进,
    // 只靠原书 CSS 会让开关看起来完全失效; 手机端也是打标记后强制缩进。
    expect(SOURCE).toMatch(/element\.classList\.toggle\(READER_INDENT_CLASS, enabled\)/)
    expect(SOURCE).toMatch(/element\.style\.setProperty\('text-indent', '2em', 'important'\)/)
    expect(SOURCE).toMatch(
      /\.reader-no-indent :is\(div, section, article, blockquote, center\)/,
    )
  })

  it('keeps reader line-height over EPUB publisher rules and paged measurement', () => {
    // 原书把 line-height 写在 .epub-chapter-content 或 p/div 类上时,
    // 会盖掉从 article 继承下来的用户行高。正文块直接引用 --reader-line-height,
    // 不依赖会被原书 div 规则改写的父链; 图片容器不动。
    expect(SOURCE).toMatch(
      /\.epub-chapter-content\)\s*\{\s*line-height:\s*var\(--reader-line-height, inherit\) !important/,
    )
    expect(SOURCE).toMatch(
      /\.epub-chapter-content \.reader-prose-line-height\)\s*\{\s*line-height:\s*var\(--reader-line-height, inherit\) !important/,
    )
    expect(SOURCE).toMatch(/EPUB_PROSE_LINE_HEIGHT_CLASS = 'reader-prose-line-height'/)
    expect(SOURCE).toMatch(
      /element\.style\.setProperty\('line-height', 'var\(--reader-line-height\)', 'important'\)/,
    )
    // 列表项/表格单元格/代码块/图注等直接承载正文的类型也要覆盖。
    expect(SOURCE).toMatch(
      /querySelectorAll<HTMLElement>\(\s*'div, section, article, blockquote, center, li, td, th, dd, dt, pre, figcaption, caption, address'/,
    )
    expect(SOURCE).toContain('function hasDirectText')
    // p > span/font 这类内联标签自己写 line-height 时也要覆盖(标题内除外)。
    expect(SOURCE).toMatch(/inlineTextCarriers/)
    expect(SOURCE).toMatch(/'span, a, b, strong, em, i, u, font, small, mark, sub, sup, code, kbd, samp, var, cite, q, abbr, time, label, ruby, rb, rt, rp'/)
    expect(SOURCE).toContain("closest('h1, h2, h3, h4, h5, h6')")
    // 行高变量写在 .chapter-text 上, 改设置时不需要重算章节 HTML。
    expect(SOURCE).toMatch(/'--reader-line-height': config\.lineHeight\.toString\(\)/)
    // 原文块自己带 inline line-height 时, 旧的“清洗内联行高”规则会连带把字号/
    // 字体重置; 遮天给 p 写了 85%/75% 的字号, 必须把正文块排除在外。
    expect(SOURCE).toMatch(
      /\[style\*="line-height"\]:not\(\.reader-prose-line-height\)/,
    )
    // 分页测量容器不在 scoped 作用域里, 必须写内联行高。
    expect(PAGING_SOURCE).toMatch(
      /block\.style\.setProperty\('line-height', readerLineHeight, 'important'\)/,
    )
    expect(PAGING_SOURCE).toContain('.reader-prose-line-height')
  })
})
