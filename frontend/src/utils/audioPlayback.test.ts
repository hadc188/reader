import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  attachAudioSource,
  audioProgress,
  clearAudioResume,
  formatAudioTime,
  isPureAudioContent,
  looksLikeAudioUrl,
  normalizeAudioPlaybackRate,
  readAudioResume,
  resolveAudioPlaybackUrl,
  saveAudioResume,
} from './audioPlayback'

describe('resolveAudioPlaybackUrl', () => {
  it('accepts a direct signed playback URL', () => {
    expect(resolveAudioPlaybackUrl(' https://cdn.example/play/1.m4a?sign=a&amp;ts=1 '))
      .toBe('https://cdn.example/play/1.m4a?sign=a&ts=1')
  })

  it('decodes escaped separators inside ximalaya-style signed URLs', () => {
    const raw = 'http://audiopay.cos.tx.xmcdn.com/download/1.0.0/storages/8bc7/GKwRIW4ObgFeABsdVgTRHVQY.m4a?buy_key=abc\\u0026sign=eb36\\/x&timestamp=1'
    expect(resolveAudioPlaybackUrl(raw))
      .toBe('http://audiopay.cos.tx.xmcdn.com/download/1.0.0/storages/8bc7/GKwRIW4ObgFeABsdVgTRHVQY.m4a?buy_key=abc&sign=eb36/x&timestamp=1')
  })

  it('extracts a URL from audio markup', () => {
    expect(resolveAudioPlaybackUrl('<audio controls src="https://cdn.example/1.mp3"></audio>'))
      .toBe('https://cdn.example/1.mp3')
    expect(resolveAudioPlaybackUrl('<source src=\"https://cdn.example/2.ogg\">'))
      .toBe('https://cdn.example/2.ogg')
    expect(resolveAudioPlaybackUrl('<a href="//cdn.example/3.m4a">收听</a>'))
      .toBe('https://cdn.example/3.m4a')
    expect(resolveAudioPlaybackUrl('<p>https://cdn.example/4.mp3</p>'))
      .toBe('https://cdn.example/4.mp3')
  })

  it('accepts JSON-encoded URLs, arrays and wrapped objects', () => {
    expect(resolveAudioPlaybackUrl('"https://cdn.example/1.m4a"'))
      .toBe('https://cdn.example/1.m4a')
    expect(resolveAudioPlaybackUrl('["https://cdn.example/1.m4a","https://cdn.example/2.m4a"]'))
      .toBe('https://cdn.example/1.m4a')
    expect(resolveAudioPlaybackUrl('{"data":{"url":"https://cdn.example/1.m4a"}}'))
      .toBe('https://cdn.example/1.m4a')
  })

  it('rejects text that is not an audio URL', () => {
    expect(resolveAudioPlaybackUrl('正在加载')).toBe('')
    expect(resolveAudioPlaybackUrl('javascript:alert(1)')).toBe('')
    expect(resolveAudioPlaybackUrl('')).toBe('')
    // 普通文章里的链接不是音频
    expect(resolveAudioPlaybackUrl('<p>访问 <a href="https://example.com/book">官网</a> 获取更多</p>'))
      .toBe('')
  })
})

describe('isPureAudioContent', () => {
  it('recognizes a chapter whose whole content is an audio link', () => {
    expect(isPureAudioContent('http://audiopay.cos.tx.xmcdn.com/download/1.0.0/storages/8bc7/x.m4a?buy_key=a&sign=b'))
      .toBe(true)
    expect(isPureAudioContent(' https://cdn.example/1.mp3\n')).toBe(true)
    expect(isPureAudioContent('<audio src="https://cdn.example/1.mp3"></audio>')).toBe(true)
    expect(isPureAudioContent('{"url":"https://cdn.example/1.m4a"}')).toBe(true)
  })

  it('does not treat ordinary prose or non-audio links as audio content', () => {
    expect(isPureAudioContent('第一章 离家\n\n夜色很深，他推开院门。')).toBe(false)
    expect(isPureAudioContent('本章内容请访问 https://example.com/page/123 查看')).toBe(false)
    expect(isPureAudioContent('https://example.com/page/123')).toBe(false)
    expect(isPureAudioContent('')).toBe(false)
  })

  it('matches audio extensions in signed URLs', () => {
    expect(looksLikeAudioUrl('https://cdn.example/1.m4a?sign=x')).toBe(true)
    expect(looksLikeAudioUrl('https://cdn.example/cover.jpg')).toBe(false)
  })
})

describe('audio time helpers', () => {
  it('formats short and long durations', () => {
    expect(formatAudioTime(0)).toBe('00:00')
    expect(formatAudioTime(1235)).toBe('20:35')
    expect(formatAudioTime(3723)).toBe('1:02:03')
    expect(formatAudioTime(Number.NaN)).toBe('00:00')
  })

  it('clamps playback progress to a ratio', () => {
    expect(audioProgress(25, 100)).toBe(0.25)
    expect(audioProgress(120, 100)).toBe(1)
    expect(audioProgress(10, 0)).toBe(0)
  })
})

describe('normalizeAudioPlaybackRate', () => {
  it('accepts arbitrary rates inside the supported range', () => {
    expect(normalizeAudioPlaybackRate(1.37)).toBe(1.37)
    expect(normalizeAudioPlaybackRate(0.5)).toBe(0.5)
    expect(normalizeAudioPlaybackRate(5)).toBe(5)
  })

  it('clamps invalid values into the supported range', () => {
    expect(normalizeAudioPlaybackRate(0.1)).toBe(0.5)
    expect(normalizeAudioPlaybackRate(8)).toBe(5)
    expect(normalizeAudioPlaybackRate('not-a-number')).toBe(1)
  })
})

describe('attachAudioSource', () => {
  it('restores a source that was imperatively removed even when the URL is unchanged', () => {
    const attributes = new Map<string, string>()
    let loads = 0
    const element = {
      getAttribute: (name: string) => attributes.get(name) ?? null,
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      load: () => { loads += 1 },
    }
    const source = 'http://reader.localhost/audio?url=play'
    attachAudioSource(element, source)
    attributes.delete('src')
    attachAudioSource(element, source)
    expect(attributes.get('src')).toBe(source)
    expect(loads).toBe(2)
  })
})

describe('audio resume position', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
      clear: () => { store.clear() },
    })
  })

  it('saves and restores exact chapter index and seconds', () => {
    saveAudioResume('https://www.ximalaya.com/album/1', 199, 812.5)
    expect(readAudioResume('https://www.ximalaya.com/album/1')).toMatchObject({
      index: 199,
      seconds: 812.5,
    })
  })

  it('keeps per-book positions isolated and clears on demand', () => {
    saveAudioResume('book-a', 3, 42)
    saveAudioResume('book-b', 7, 99)
    expect(readAudioResume('book-a')?.index).toBe(3)
    expect(readAudioResume('book-b')?.seconds).toBe(99)
    clearAudioResume('book-a')
    expect(readAudioResume('book-a')).toBeNull()
    expect(readAudioResume('book-b')?.index).toBe(7)
  })

  it('ignores invalid or corrupted records', () => {
    localStorage.setItem('reader-audio-resume:broken', '{not-json')
    expect(readAudioResume('broken')).toBeNull()
    saveAudioResume('bad', -1, 10)
    expect(readAudioResume('bad')).toBeNull()
  })
})
