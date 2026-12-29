import { describe, expect, it } from 'vitest'
import {
  attachAudioSource,
  audioProgress,
  formatAudioTime,
  normalizeAudioPlaybackRate,
  resolveAudioPlaybackUrl,
} from './audioPlayback'

describe('resolveAudioPlaybackUrl', () => {
  it('accepts a direct signed playback URL', () => {
    expect(resolveAudioPlaybackUrl(' https://cdn.example/play/1.m4a?sign=a&amp;ts=1 '))
      .toBe('https://cdn.example/play/1.m4a?sign=a&ts=1')
  })

  it('extracts a URL from audio markup', () => {
    expect(resolveAudioPlaybackUrl('<audio controls src="https://cdn.example/1.mp3"></audio>'))
      .toBe('https://cdn.example/1.mp3')
    expect(resolveAudioPlaybackUrl('<source src=\"https://cdn.example/2.ogg\">'))
      .toBe('https://cdn.example/2.ogg')
  })

  it('rejects text that is not an audio URL', () => {
    expect(resolveAudioPlaybackUrl('正在加载')).toBe('')
    expect(resolveAudioPlaybackUrl('javascript:alert(1)')).toBe('')
    expect(resolveAudioPlaybackUrl('')).toBe('')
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
