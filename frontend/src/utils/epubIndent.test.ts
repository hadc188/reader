import { describe, expect, it } from 'vitest'
import SOURCE from '../views/ReaderView.vue?raw'

/**
 * 回归护栏: 本地 EPUB 的首行缩进。
 *
 * 曾经的缺陷: 阅读器兜底 `.chapter-text p { text-indent: 0 }` 特异性(0,2,1)压过
 * 原书 `.epub-chapter-content p { text-indent: 2em }`(0,1,1), 原书缩进被静默清零。
 *
 * 现在的方案:
 *   1. 兜底仍用 `:where()` 把特异性归零, 没被阅读器强制缩进的段落(脚注、题记等)
 *      继续尊重原书排版。
 *   2. 用户打开「首行缩进」时, 阅读器不再只依赖原书 CSS —— 很多 EPUB 只有 margin
 *      没有 text-indent, 只靠原书会让开关看起来失效。改为给 p 和 div/section 等
 *      叶级正文段落加 `reader-indent` 并写内联 2em, 与手机端
 *      EpubDirectDocumentBuilder 的强制缩进一致; 内联值同时保证左右分页的测量端
 *      与实际页使用同一份几何。
 *   3. 关闭时容器打 `reader-no-indent`, 用 `!important` 把 p 和块级段落的缩进
 *      一起清零。
 */
describe('本地 EPUB 首行缩进', () => {
  it('keeps a zero-specificity fallback for paragraphs the reader does not force', () => {
    // :where() 把整条选择器(含 scoped 属性)的特异性压到 0
    expect(SOURCE).toMatch(/:deep\(:where\(\.chapter-text p\)\)\s*\{\s*text-indent:\s*0/)
  })

  it('keeps the book-source default indent in a zero-specificity wrapper', () => {
    // 不能退回未分层的 `.chapter-text p { text-indent: 0 }`
    // —— 那正是压制原书的元凶。
    const styleBlock = SOURCE.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? ''
    const stripped = styleBlock.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(stripped).not.toMatch(/\.chapter-text p\s*\{[^}]*text-indent:\s*0[^!]/)
  })

  it('forces reader indent on EPUB prose in every layout mode', () => {
    // 很多 EPUB 的正文只有 margin、没有 text-indent; 只依赖原书 CSS 会让开关失效。
    expect(SOURCE).toMatch(/READER_INDENT_CLASS = 'reader-indent'/)
    expect(SOURCE).toMatch(
      /container\.querySelectorAll<HTMLElement>\('p, div, section, article, blockquote, center'\)/,
    )
    expect(SOURCE).toMatch(/element\.classList\.toggle\(READER_INDENT_CLASS, enabled\)/)
    expect(SOURCE).toMatch(/element\.style\.setProperty\('text-indent', '2em', 'important'\)/)
    expect(SOURCE).toMatch(/element\.style\.setProperty\('text-indent', '0', 'important'\)/)
    // 不再限定 isHorizontalPageMode: 上下滑动/连续阅读也要生效。
    expect(SOURCE).not.toMatch(/config\.value\.firstLineIndent && isHorizontalPageMode\.value/)
  })

  it('forces everything flat when the user turns the switch off', () => {
    // p 和 div/section 等块级段落都要清零, 否则出版社把缩进写在 div 上的 EPUB
    // 关掉开关后仍然会缩进。
    expect(SOURCE).toMatch(/\.epub-chapter-content\.reader-no-indent p\),/)
    expect(SOURCE).toMatch(
      /\.reader-no-indent :is\(div, section, article, blockquote, center\)\)\s*\{\s*text-indent:\s*0\s*!important/,
    )
    expect(SOURCE).toMatch(/classList\.toggle\(EPUB_NO_INDENT_CLASS, !enabled\)/)
  })

  it('does not touch the paging engine', () => {
    // 缩进逻辑放在 ReaderView 里; 一旦有人把它搬进 useHorizontalPaging 的测量
    // 路径, 就会再次面临正文被裁的风险。
    expect(SOURCE).not.toMatch(/preloadChapterImageSizes/)
    expect(SOURCE).not.toMatch(/wrapPageContent/)
  })
})
