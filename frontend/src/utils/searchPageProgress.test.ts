import { describe, expect, it } from 'vitest'
import {
  SearchPageProgress,
  shouldContinueSearchPages,
} from './searchPageProgress'

describe('SearchPageProgress', () => {
  it('treats books repeated from an earlier page as the same page', () => {
    const progress = new SearchPageProgress()
    progress.reset()
    progress.beginPage()

    expect(progress.observe({ name: '重生87', author: '作者' })).toBe(true)
    expect(progress.hasNewResults).toBe(true)

    progress.beginPage()
    expect(progress.observe({ name: ' 重生87 ', author: '作者' })).toBe(false)
    expect(progress.hasNewResults).toBe(false)
  })

  it('keeps new results found in later batches of the same page', () => {
    const progress = new SearchPageProgress()
    progress.reset()
    progress.beginPage()
    progress.observe({ name: '书一', author: '作者' })
    progress.beginPage(true)

    expect(progress.hasNewResults).toBe(true)
    expect(progress.observe({ name: '书一', author: '作者' })).toBe(false)
    expect(progress.observe({ name: '书二', author: '作者' })).toBe(true)
    expect(progress.hasNewResults).toBe(true)
  })

  it('seeds seen books from a cached result page', () => {
    const progress = new SearchPageProgress()
    progress.reset([{ name: '书一', author: '作者' }])
    progress.beginPage()

    expect(progress.observe({ name: '书一', author: '作者' })).toBe(false)
    expect(progress.hasNewResults).toBe(false)
  })
})

describe('shouldContinueSearchPages', () => {
  it('requires both backend results and unseen books before loading another page', () => {
    expect(shouldContinueSearchPages(true, true)).toBe(true)
    expect(shouldContinueSearchPages(false, true)).toBe(false)
    expect(shouldContinueSearchPages(true, false)).toBe(false)
    expect(shouldContinueSearchPages(undefined, true)).toBe(false)
  })
})
