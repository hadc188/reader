import { describe, expect, it } from 'vitest'
import { compileReplaceRule } from './replaceRuleRegex'
import { buildRenderedLiteralSource } from './replaceRuleMatch'

/** 走与 stores/reader.ts::applyReplaceRules 相同的字面量执行路径。 */
function replaceLiteral(text: string, pattern: string, replacement = ''): string {
  const compiled = compileReplaceRule(pattern, false, replacement)
  if (compiled.kind !== 'literal') throw new Error(`expected literal, got ${compiled.kind}`)
  return text.replace(compiled.regex, compiled.replacement)
}

describe('buildRenderedLiteralSource / 字面量渲染文本匹配', () => {
  it('跨段选区（\\n\\n）能删除 HTML 段落之间的文字', () => {
    const raw = '<p>第一段结尾</p><p style="margin-bottom: 0.8em;">第二段开头</p>'
    // 中间的 </p><p style=...> 随选区一起被替换，剩下外层一对 <p></p>。
    expect(replaceLiteral(raw, '第一段结尾\n\n第二段开头')).toBe('<p></p>')
  })

  it('跨段选区能替换为指定文本，并保留两端未选中的内容', () => {
    const raw = '<p>前面尾</p>\n<p>头后面</p>'
    expect(replaceLiteral(raw, '尾\n\n头', '中间'))
      .toBe('<p>前面中间后面</p>')
  })

  it('纯文本正文：选区 \\n\\n 对应原始串的单个 \\n 与段首全角缩进', () => {
    const raw = '第一段内容\n\u3000\u3000第二段内容'
    expect(replaceLiteral(raw, '第一段内容\n\n第二段内容')).toBe('')
    expect(replaceLiteral(raw, '第一段内容\n\n第二段内容', '合并')).toBe('合并')
  })

  it('<br> 分段：选区是单个 \\n，原始串是 <br> / <br/>', () => {
    expect(replaceLiteral('甲<br>乙', '甲\n乙')).toBe('')
    expect(replaceLiteral('甲<br/>乙', '甲\n乙')).toBe('')
    expect(replaceLiteral('甲<br class="x">乙', '甲\n乙')).toBe('')
  })

  it('块级 div / 带属性的 </p > 也能作为段落边界', () => {
    expect(replaceLiteral('<div>甲</div><div>乙</div>', '甲\n\n乙')).toBe('<div></div>')
    expect(replaceLiteral('<p>甲</p >\n  <p>乙</p>', '甲\n\n乙')).toBe('<p></p>')
  })

  it('同一段内夹着行内 <span> 标签', () => {
    const raw = '<p>前文。<span class="ad">测试广告第一段</span>测试广告第二段</p>'
    const replaced = replaceLiteral(raw, '测试广告第一段测试广告第二段')
    expect(replaced.replace(/<[^>]+>/g, '')).toBe('前文。')
    expect(replaced).not.toContain('测试广告')
  })

  it('同一段内原始 HTML 源码有换行（渲染时折叠，选区里没有）', () => {
    const raw = '<p>前文。测试广告第一段\n测试广告第二段后文。</p>'
    expect(replaceLiteral(raw, '测试广告第一段测试广告第二段')).toBe('<p>前文。后文。</p>')
  })

  it('行内标签不打断匹配，但块级边界不会让无空白短词跨段', () => {
    expect(replaceLiteral('<p>网<span>站</span>测试</p>', '网站测试')).toBe('<p></p>')
    expect(replaceLiteral('<p>第一段</p><p>第二段</p>', '第一段第二段'))
      .toBe('<p>第一段</p><p>第二段</p>')
  })

  it('空格能匹配 &nbsp; 等空白实体', () => {
    expect(replaceLiteral('<p>甲&nbsp;&nbsp;乙</p>', '甲 乙')).toBe('<p></p>')
    expect(replaceLiteral('<p>甲&#160;乙</p>', '甲 乙')).toBe('<p></p>')
    expect(replaceLiteral('<p>甲&nbsp;乙</p>', '甲\u00a0乙')).toBe('<p></p>')
  })

  it('常见 HTML 实体能匹配对应字符', () => {
    expect(replaceLiteral('<p>&ldquo;你好&rdquo;&hellip;&amp;&lt;</p>', '“你好”…&<')).toBe('<p></p>')
  })

  it('纯空白字面量保持精确匹配', () => {
    expect(replaceLiteral('<p>甲</p><p>乙</p>', '\n\n')).toBe('<p>甲</p><p>乙</p>')
    expect(replaceLiteral('甲\n\n\n乙', '\n\n')).toBe('甲\n乙')
    expect(buildRenderedLiteralSource(' ')).toBe(' ')
  })

  it('替换串里的 $ 按字面量插入', () => {
    expect(replaceLiteral('<p>价格</p>', '价格', '$100 $& $1')).toBe('<p>$100 $& $1</p>')
    expect(replaceLiteral('<p>第一段</p><p>第二段</p>', '第一段\n\n第二段', '$1')).toBe('<p>$1</p>')
  })
})