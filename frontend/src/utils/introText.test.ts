import { describe, expect, it } from 'vitest'
import { introToPlainText } from './introText'

describe('introToPlainText', () => {
  it('converts legacy <br> intros into readable lines', () => {
    expect(introToPlainText('<br>第一行内容<br>第二行')).toBe('第一行内容\n第二行')
  })

  it('unwraps <usehtml> and removes inline tags', () => {
    expect(introToPlainText('<usehtml><b>加粗</b><br>下一行</usehtml>'))
      .toBe('加粗\n下一行')
    expect(introToPlainText('<usehtml><p>第一段</p><p>第二段</p></usehtml>'))
      .toBe('第一段\n\n第二段')
  })

  it('handles <useweb> and <md> rich intros', () => {
    expect(introToPlainText('<useweb><div>网页简介</div><script>alert(1)</script></useweb>'))
      .toBe('网页简介')
    expect(introToPlainText('<md>**标题**\n\n[链接](https://example.com)\n![图](a.png)</md>'))
      .toBe('标题\n\n链接')
  })

  it('decodes entities and keeps plain text intact', () => {
    expect(introToPlainText('<span>A&amp;B</span>&nbsp;C&hellip;')).toBe('A&B C…')
    expect(introToPlainText('纯文本简介，没有任何标签。')).toBe('纯文本简介，没有任何标签。')
    expect(introToPlainText('  ')).toBe('')
    expect(introToPlainText(null)).toBe('')
  })
})