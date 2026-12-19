import { describe, expect, it } from 'vitest'
import {
  adjustFitCountForReadableStart,
  isPunctuationOnlyText,
} from './readerPunctuationBoundary'

// issue #75：不能把闭合标点或引号单独切到下一页。
describe('adjustFitCountForReadableStart', () => {
  const tokens = Array.from(
    '秦宣露出正色：“或许会有宵小之辈盯上金鳌岛，我们大部进入东海，家中空虚，还要你来看守。”',
  )

  it('moves the preceding character with the closing punctuation instead of leaving an orphan quote', () => {
    expect(tokens).toHaveLength(44)
    const fitCount = adjustFitCountForReadableStart(tokens, 43)
    const remainder = tokens.slice(fitCount).join('')
    expect(fitCount).toBe(41)
    expect(remainder).toBe('守。”')
    expect(isPunctuationOnlyText(remainder)).toBe(false)
  })

  it('does not leave a punctuation-only tail when the fit stops before the closing quote', () => {
    const fitCount = adjustFitCountForReadableStart(tokens, 42)
    const remainder = tokens.slice(fitCount).join('')
    expect(fitCount).toBe(41)
    expect(remainder).toBe('守。”')
  })

  it('keeps a split with a readable remainder unchanged', () => {
    expect(adjustFitCountForReadableStart(tokens, 41)).toBe(41)
    expect(adjustFitCountForReadableStart(tokens, 36)).toBe(36)
    expect(adjustFitCountForReadableStart(tokens, tokens.length)).toBe(tokens.length)
  })

  it('backs up just until the remainder starts with body text when no punctuation break is nearby', () => {
    const text = Array.from('一二三四五六七八九十。”')
    const fitCount = adjustFitCountForReadableStart(text, 11)
    expect(fitCount).toBe(9)
    expect(text.slice(fitCount).join('')).toBe('十。”')
  })
})