import { describe, expect, it, vi } from 'vitest'
import { PDF_MAX_CANVAS_PIXELS, PDF_PAGE_ATTR, computePdfCanvasMetrics, localPdfFileUrl, releasePdfBook } from './pdfPages'

describe('computePdfCanvasMetrics', () => {
  it('keeps normal pages sharp at DPR up to 2 when within pixel budget', () => {
    const m = computePdfCanvasMetrics(600, 900, 600, 2)
    expect(m.cssWidth).toBe(600)
    expect(m.canvasWidth).toBe(1200)
    expect(m.canvasHeight).toBe(1800)
    expect(m.cssHeight).toBe(900)
  })

  it('caps giant canvases to the pixel budget while keeping CSS layout size', () => {
    const m = computePdfCanvasMetrics(612, 10000, 1400, 2)
    expect(m.canvasWidth * m.canvasHeight).toBeLessThanOrEqual(PDF_MAX_CANVAS_PIXELS)
    expect(m.cssWidth).toBe(1400)
    // 宽高比保持一致，避免画面拉伸
    expect(m.canvasWidth / m.canvasHeight).toBeCloseTo(612 / 10000, 2)
  })

  it('clamps tiny available widths to the minimum page width', () => {
    expect(computePdfCanvasMetrics(600, 800, 100, 1).cssWidth).toBe(320)
  })
})

describe('localPdfFileUrl', () => {
  it('points the reader protocol at the pdf route with an encoded bookUrl', () => {
    const url = localPdfFileUrl({ bookUrl: 'local-pdf:abc123' })
    expect(url).toBe('http://reader.localhost/pdf?bookUrl=local-pdf%3Aabc123')
  })

  it('keeps hashes and other query-unsafe characters encoded', () => {
    const url = localPdfFileUrl({ bookUrl: 'local-pdf:abc#1' })
    expect(url).not.toContain('#')
    expect(url).toContain('local-pdf%3Aabc%231')
  })
})

describe('PDF_PAGE_ATTR', () => {
  it('is the attribute the backend writes on each page placeholder', () => {
    expect(PDF_PAGE_ATTR).toBe('data-pdf-page')
  })
})

describe('releasePdfBook', () => {
  it('is a no-op for books that were never rendered', async () => {
    await expect(releasePdfBook('local-pdf:never-opened')).resolves.toBeUndefined()
  })

  it('does not throw when the same book is released twice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await releasePdfBook('local-pdf:abc')
    await expect(releasePdfBook('local-pdf:abc')).resolves.toBeUndefined()
  })
})
