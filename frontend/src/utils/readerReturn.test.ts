import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearReaderOrigin,
  readerReturnLabelForPath,
  rememberReaderOrigin,
  resolveReaderReturnLabel,
  resolveReaderReturnPath,
} from './readerReturn'

describe('reader return path', () => {
  beforeEach(() => {
    clearReaderOrigin()
  })

  it('falls back to the bookshelf when no origin was recorded', () => {
    expect(resolveReaderReturnPath()).toBe('/')
    expect(resolveReaderReturnLabel()).toBe('首页')
  })

  it('returns to the explore page the reader was opened from', () => {
    rememberReaderOrigin('/explore')
    expect(resolveReaderReturnPath()).toBe('/explore')
    expect(resolveReaderReturnLabel()).toBe('书海')
  })

  it('keeps the query string of the origin page', () => {
    rememberReaderOrigin('/recent?filter=finished')
    expect(resolveReaderReturnPath()).toBe('/recent?filter=finished')
    expect(resolveReaderReturnLabel()).toBe('最近')
  })

  // 入口可能来自任意页面，文案要能说清"返回哪里"，而不是一律「首页」。
  it('labels the known entry pages', () => {
    expect(readerReturnLabelForPath('/')).toBe('首页')
    expect(readerReturnLabelForPath('/explore/')).toBe('书海')
    expect(readerReturnLabelForPath('/stats?range=7d')).toBe('统计')
    expect(readerReturnLabelForPath('/rss/article?id=1')).toBe('RSS')
    expect(readerReturnLabelForPath('/rss/manage')).toBe('RSS')
    expect(readerReturnLabelForPath('/unknown')).toBe('返回')
  })

  it('ignores invalid origins instead of navigating to them', () => {
    rememberReaderOrigin('/explore')
    rememberReaderOrigin('https://evil.example')
    rememberReaderOrigin('//evil.example')
    rememberReaderOrigin('')
    expect(resolveReaderReturnPath()).toBe('/explore')
  })

  // 记录阅读页自身会让「返回」变成再次进入阅读页。
  it('refuses to record the reader route itself', () => {
    rememberReaderOrigin('/explore')
    rememberReaderOrigin('/reader')
    rememberReaderOrigin('/reader?bookUrl=x')
    expect(resolveReaderReturnPath()).toBe('/explore')
  })

  it('uses the latest valid origin', () => {
    rememberReaderOrigin('/explore')
    rememberReaderOrigin('/recent')
    expect(resolveReaderReturnPath()).toBe('/recent')
    expect(resolveReaderReturnLabel()).toBe('最近')
  })
})
