import { describe, expect, it } from 'vitest'
import { isDuplicateTitleText, normalizeSpeechBlockText, normalizeSpeechTitle, pickSpeechBlocks, SPEECH_BLOCK_SELECTOR, SPEECH_BLOCK_TAGS, withChapterTitleText, type SpeechBlockLike } from './speechParagraphs'
import { splitChapterContentIntoParagraphs } from './chapterSpeechText'

/** 测试桩：只实现 pickSpeechBlocks 用到的三件事，不依赖 DOM 环境。 */
function block(
  innerText: string,
  options: { attrs?: Record<string, string>; children?: SpeechBlockLike[] } = {},
): SpeechBlockLike {
  const children = options.children ?? []
  return {
    innerText,
    getAttribute: (name: string) => options.attrs?.[name] ?? null,
    querySelector: () => (children.length ? children[0] : null),
  }
}

describe('normalizeSpeechBlockText 朗读文本清洗', () => {
  it('剥掉转义后残留的图片标签与 @onclick 动作串', () => {
    const text = '正文<img src="bubble.png">后续@onclick:openBubble(1)'

    expect(normalizeSpeechBlockText(text)).toBe('正文后续')
  })

  it('把 <br>/<p> 等标签归一成空格，不念标签名', () => {
    expect(normalizeSpeechBlockText('第一行<br>第二行</p>第三行'))
      .toBe('第一行 第二行 第三行')
  })

  it('保留正文里正常的比较符号', () => {
    expect(normalizeSpeechBlockText('当 3<5 时')).toBe('当 3<5 时')
  })
})

describe('pickSpeechBlocks 块级取段', () => {
  it('跳过还有段落子块的容器，只保留最内层段落', () => {
    const title = block('第一章 起风')
    const body = block('正文第一段')
    const outer = block('第一章 起风正文第一段', { children: [title, body] })

    expect(pickSpeechBlocks([outer, title, body])).toEqual([title, body])
  })

  it('过滤空白块与连续重复文本', () => {
    const empty = block('   ')
    const first = block('重复段落')
    const second = block(' 重复段落 ')
    const third = block('后续段落')

    expect(pickSpeechBlocks([empty, first, second, third])).toEqual([first, third])
  })

  it('跳过 PDF 页占位块', () => {
    const placeholder = block('1', { attrs: { 'data-pdf-page': '0' } })
    const text = block('PDF 之外的正文')

    expect(pickSpeechBlocks([placeholder, text])).toEqual([text])
  })

  it('没有可读块时返回空数组', () => {
    expect(pickSpeechBlocks([block(''), block('\n  \t')])).toEqual([])
  })

  it('表格按整行成段，单元格不再单独成段', () => {
    // 选择器里不能有 td/th：一行被拆成多块会让高亮在格子上来回跳。
    expect(SPEECH_BLOCK_TAGS).toContain('tr')
    expect(SPEECH_BLOCK_TAGS).not.toContain('td')
    expect(SPEECH_BLOCK_TAGS).not.toContain('th')

    const headerRow = block('姓名 身份')
    const bodyRow = block('张三 主角')
    const table = block('姓名 身份 张三 主角', { children: [headerRow, bodyRow] })

    expect(pickSpeechBlocks([table, headerRow, bodyRow])).toEqual([headerRow, bodyRow])
  })

  it('标题不参与朗读，避免与后端删标题后的段落序号错位', () => {
    for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) {
      expect(SPEECH_BLOCK_TAGS).not.toContain(tag)
    }
  })

  it('选择器与字符串切段使用同一套块级标签', () => {
    // 两边名单一旦分叉，跨章预取的 paragraphIndex 就会和 DOM 段落错位。
    for (const tag of SPEECH_BLOCK_TAGS) {
      expect(SPEECH_BLOCK_SELECTOR).toContain(tag)
    }
  })
})

describe('字符串切段与 DOM 块级规则一致', () => {
  it('定义列表的 dt 与 dd 各自成段', () => {
    const html = '<dl><dt>境界</dt><dd>炼气 筑基 金丹</dd></dl>'
    expect(splitChapterContentIntoParagraphs(html)).toEqual(['境界', '炼气 筑基 金丹'])
  })

  it('表格按行切段，一行内的单元格合在一起', () => {
    const html = '<table><caption>人物对照表</caption>'
      + '<tr><th>姓名</th><th>身份</th></tr>'
      + '<tr><td>张三</td><td>主角</td></tr></table>'
    expect(splitChapterContentIntoParagraphs(html)).toEqual([
      '人物对照表',
      '姓名 身份',
      '张三 主角',
    ])
  })

  it('引用块与 pre 各自成段', () => {
    const html = '<blockquote>引用文字</blockquote><pre>预排版</pre>'
    expect(splitChapterContentIntoParagraphs(html)).toEqual(['引用文字', '预排版'])
  })

  it('只有 p 与 div 混合时按 DOM 顺序逐段切', () => {
    const html = '<p>唯一的 p</p><div>div 第一段</div><div>div 第二段</div>'
    expect(splitChapterContentIntoParagraphs(html)).toEqual(['唯一的 p', 'div 第一段', 'div 第二段'])
  })

  it('br 是段落边界，与 DOM 拆分后的 <p> 数量一致', () => {
    // DOM 会拆已有 `<p>` 内的 `<br>`，字符串路径必须同样切。
    const html = '<p>甲<br>乙</p><p>丙</p>'
    expect(splitChapterContentIntoParagraphs(html)).toEqual(['甲', '乙', '丙'])
  })

  it('pre 内部换行不额外切段', () => {
    const html = '<pre>第一行\n第二行</pre><p>后一段</p>'
    expect(splitChapterContentIntoParagraphs(html)).toEqual(['第一行 第二行', '后一段'])
  })

  it('连续重复段落按 DOM 规则去重', () => {
    const html = '<p>轰！</p><p>轰！</p><p>后续段落</p>'
    expect(splitChapterContentIntoParagraphs(html)).toEqual(['轰！', '后续段落'])
  })

  it('容器里的直接文字与 DOM 一样不单独成段', () => {
    // 外层 div 有 p 子块，DOM pickSpeechBlocks 会跳过外层容器；
    // 只有 p 会进入朗读队列。
    const html = '<div>开头<p>段落</p>结尾</div>'
    expect(splitChapterContentIntoParagraphs(html)).toEqual(['段落'])
  })
})
describe('章节标题作为第 0 段', () => {
  it('标题压成单行并去掉首尾空白', () => {
    expect(normalizeSpeechTitle('  第一章　起点 \n')).toBe('第一章 起点')
  })

  it('正文首段重复标题时只读一次', () => {
    expect(isDuplicateTitleText('第一章 起点', '第一章 起点。')).toBe(true)
    expect(isDuplicateTitleText('第一章 起点', '起点之后的第一段。')).toBe(false)
  })

  it('标题插在正文段落前面', () => {
    expect(withChapterTitleText('第一章 起点', ['正文一', '正文二'])).toEqual([
      '第一章 起点',
      '正文一',
      '正文二',
    ])
  })

  it('正文首段就是标题时不重复插入', () => {
    expect(withChapterTitleText('第一章 起点', ['第一章 起点', '正文'])).toEqual([
      '第一章 起点',
      '正文',
    ])
  })

  it('空标题或空正文不凭空造段', () => {
    expect(withChapterTitleText('   ', ['正文'])).toEqual(['正文'])
    expect(withChapterTitleText('第一章', [])).toEqual([])
  })
})