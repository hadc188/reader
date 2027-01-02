import { readerOrigin } from '../api/scheme'
import type { Book } from '../types'
import { isLocalPdfBook } from './localBook'

/**
 * 本地 PDF 的页面渲染。
 *
 * 后端只负责落盘原文件与页区间目录；前端 pdf.js 走 HTTP Range 按需拉取区间，
 * 按视口懒加载渲染并按活跃画布上限回收位图。
 */

/** 占位元素上的页号属性（0-based 页序号） */
export const PDF_PAGE_ATTR = 'data-pdf-page'

/** 渲染宽度上限 (CSS px): 超过这个宽度只会让整页滚动更费劲 */
const MAX_RENDER_WIDTH = 1400

/** pdf.js 每次 Range 请求的字节块大小（64 KiB） */
const PDF_RANGE_CHUNK_SIZE = 64 * 1024
/** 提示 pdf.js 对超大内嵌图像做 OffscreenCanvas 降采样，单张图像解码缓冲上限约 16 MiB */
const PDF_IMAGE_MAX_AREA_BYTES = 16 * 1024 * 1024
/** 单页 canvas 位图像素预算上限（3.5MP ≈ 14 MiB RGBA），防止 2x DPR 大页爆显存 */
export const PDF_MAX_CANVAS_PIXELS = 3_500_000
/** 同时在 DOM 中保留的已绘制 canvas 数量上限，超出的按 LRU 释放位图但保留占位高度 */
export const PDF_MAX_LIVE_CANVASES = 6
/** 同时进行的 pdf.js 页面渲染任务上限，避免一次性申请多张巨型位图造成瞬时峰值 */
const PDF_RENDER_CONCURRENCY = 2

type PdfModule = typeof import('pdfjs-dist')
type RenderTask = ReturnType<import('pdfjs-dist').PDFPageProxy['render']>

let pdfModulePromise: Promise<PdfModule> | null = null

/**
 * 载入 pdf.js。worker 与 cmap/字体资源都随包分发 (vite 的 `?url`)，但 worker
 * 需要显式指定：默认的相对地址在 `tauri.localhost` 下会解析到应用根目录。
 */
async function loadPdfjs(): Promise<PdfModule> {
  if (!pdfModulePromise) {
    pdfModulePromise = (async () => {
      const [pdfjs, workerUrl] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url').then((m) => m.default as string),
      ])
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
      return pdfjs
    })().catch((error) => {
      pdfModulePromise = null
      throw error
    })
  }
  return pdfModulePromise
}

/** 本地 PDF 原文地址：走 `reader` 自定义协议，后端校验 hash 后按区间读盘 */
export function localPdfFileUrl(book: Pick<Book, 'bookUrl'>) {
  return `${readerOrigin}/pdf?bookUrl=${encodeURIComponent(book.bookUrl.trim())}`
}

export function isPdfBook(book?: Pick<Book, 'origin' | 'bookUrl'> | null) {
  return isLocalPdfBook(book)
}

export interface PdfCanvasMetrics {
  scale: number
  cssWidth: number
  cssHeight: number
  canvasWidth: number
  canvasHeight: number
}

/** 计算画布尺寸：DPR 上限 2，超像素预算时只降内部分辨率，保持 CSS 布局尺寸不变。 */
export function computePdfCanvasMetrics(
  baseWidth: number,
  baseHeight: number,
  availableCssWidth: number,
  devicePixelRatio: number,
): PdfCanvasMetrics {
  const cssWidth = Math.min(Math.max(Math.round(availableCssWidth || MAX_RENDER_WIDTH), 320), MAX_RENDER_WIDTH)
  const safeBaseWidth = Math.max(baseWidth, 1)
  const safeBaseHeight = Math.max(baseHeight, 1)
  const ratio = Math.min(Math.max(devicePixelRatio || 1, 1), 2)
  let scale = (cssWidth / safeBaseWidth) * ratio
  let canvasWidth = Math.max(1, Math.floor(safeBaseWidth * scale))
  let canvasHeight = Math.max(1, Math.floor(safeBaseHeight * scale))
  if (canvasWidth * canvasHeight > PDF_MAX_CANVAS_PIXELS) {
    const shrink = Math.sqrt(PDF_MAX_CANVAS_PIXELS / (canvasWidth * canvasHeight))
    scale *= shrink
    canvasWidth = Math.max(1, Math.floor(safeBaseWidth * scale))
    canvasHeight = Math.max(1, Math.floor(safeBaseHeight * scale))
  }
  const cssHeight = Math.max(1, Math.round((cssWidth * safeBaseHeight) / safeBaseWidth))
  return { scale, cssWidth, cssHeight, canvasWidth, canvasHeight }
}

interface LoadedPdf {
  document: import('pdfjs-dist').PDFDocumentProxy
  loadingTask: import('pdfjs-dist').PDFDocumentLoadingTask
}

/**
 * 已解析的 PDF，以 bookUrl 为键。跨章复用同一个 worker 与 xref 表，
 * 换书、离开阅读器或删除本地书时调用 releasePdfBook 销毁文档与 worker。
 */
const loadedPdfs = new Map<string, Promise<LoadedPdf>>()

/** 正在销毁中的任务：释放后旧渲染不得再拿它画页 */
const destroyed = new WeakSet<import('pdfjs-dist').PDFDocumentLoadingTask>()

/** 优先通过 HTTP Range 按需加载；若运行环境不支持 Range 再回退整本 fetch。 */
async function loadDocument(book: Book): Promise<LoadedPdf> {
  const key = book.bookUrl
  const cached = loadedPdfs.get(key)
  if (cached) {
    const loaded = await cached
    if (destroyed.has(loaded.loadingTask)) {
      await cached.catch(() => undefined)
      loadedPdfs.delete(key)
      return loadDocument(book)
    }
    return loaded
  }

  const task = (async (): Promise<LoadedPdf> => {
    const pdfjs = await loadPdfjs()
    const commonOptions = { canvasMaxAreaInBytes: PDF_IMAGE_MAX_AREA_BYTES }
    let rangeTask: import('pdfjs-dist').PDFDocumentLoadingTask | null = null
    try {
      const loadingTask = pdfjs.getDocument({
        url: localPdfFileUrl(book),
        rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
        // 关闭流式全量下载和自动后台预取，确保只拉取渲染所需区间
        disableStream: true,
        disableAutoFetch: true,
        ...commonOptions,
      })
      rangeTask = loadingTask
      const document = await loadingTask.promise
      return { document, loadingTask }
    } catch {
      // 回退前先销毁失败的 Range 任务（含其 worker），避免残留半截实例。
      if (rangeTask) await rangeTask.destroy().catch(() => undefined)
      const fallbackTask = pdfjs.getDocument({
        data: new Uint8Array(await (await fetch(localPdfFileUrl(book))).arrayBuffer()),
        ...commonOptions,
      })
      const document = await fallbackTask.promise
      return { document, loadingTask: fallbackTask }
    }
  })()

  loadedPdfs.set(key, task)
  task.catch(() => {
    if (loadedPdfs.get(key) === task) loadedPdfs.delete(key)
  })
  return task
}

function isCancelledRenderError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'RenderingCancelledException'
}

/**
 * 按视口懒加载绘制 PDF 占位页（并发与活跃画布数受限，回收画布时位图归零释放）。
 * 返回释放函数：换章或卸载时取消在飞渲染并清空位图。
 */
export async function renderPdfChapterPages(
  container: HTMLElement,
  book: Book,
  isCancelled: () => boolean = () => false,
): Promise<() => void> {
  const placeholders = Array.from(
    container.querySelectorAll<HTMLElement>(`[${PDF_PAGE_ATTR}]`),
  )
  if (!placeholders.length) return () => {}

  const { document: pdfDocument } = await loadDocument(book)
  if (isCancelled()) return () => {}

  let disposed = false
  const liveCanvases = new Map<number, { placeholder: HTMLElement; canvas: HTMLCanvasElement }>()
  const renderingPages = new Set<number>()
  const renderTasks = new Map<number, RenderTask>()
  const queuedPages: number[] = []
  let activeRenders = 0
  const visiblePages = new Set<number>()
  const pageByIndex = new Map<number, HTMLElement>()
  for (const placeholder of placeholders) {
    const pageIndex = Number(placeholder.getAttribute(PDF_PAGE_ATTR))
    if (Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < pdfDocument.numPages) {
      pageByIndex.set(pageIndex, placeholder)
    } else {
      placeholder.classList.add('pdf-page-missing')
    }
  }

  const applyBoxMetrics = (placeholder: HTMLElement, metrics: PdfCanvasMetrics) => {
    placeholder.style.width = `${metrics.cssWidth}px`
    placeholder.style.maxWidth = '100%'
    placeholder.style.aspectRatio = `${metrics.canvasWidth} / ${metrics.canvasHeight}`
    placeholder.classList.add('pdf-page-ready')
  }

  const releaseCanvas = (entry: { placeholder: HTMLElement; canvas: HTMLCanvasElement }) => {
    const { placeholder, canvas } = entry
    // 把宽高归零是让浏览器立刻回收 canvas 位图的标准做法（含 GPU 纹理引用）。
    canvas.width = 0
    canvas.height = 0
    if (canvas.parentNode === placeholder) placeholder.removeChild(canvas)
  }

  const evictPage = (pageIndex: number) => {
    const entry = liveCanvases.get(pageIndex)
    if (!entry) return
    liveCanvases.delete(pageIndex)
    releaseCanvas(entry)
  }

  const enforceCanvasBudget = () => {
    if (liveCanvases.size <= PDF_MAX_LIVE_CANVASES) return
    for (const key of Array.from(liveCanvases.keys())) {
      if (liveCanvases.size <= PDF_MAX_LIVE_CANVASES) break
      // 正在视口内展示的画布尽量保留，优先淘汰离屏画布
      if (visiblePages.has(key) && liveCanvases.size < PDF_MAX_LIVE_CANVASES + 2) continue
      evictPage(key)
    }
    for (const key of Array.from(liveCanvases.keys())) {
      if (liveCanvases.size <= PDF_MAX_LIVE_CANVASES) break
      evictPage(key)
    }
  }

  const renderOne = async (pageIndex: number) => {
    const placeholder = pageByIndex.get(pageIndex)
    if (!placeholder || disposed || isCancelled()) return
    if (liveCanvases.has(pageIndex)) {
      // 触碰 LRU 顺序，并确保画布仍挂在占位元素下
      const existing = liveCanvases.get(pageIndex)!
      liveCanvases.delete(pageIndex)
      liveCanvases.set(pageIndex, existing)
      if (existing.canvas.parentNode !== placeholder) placeholder.replaceChildren(existing.canvas)
      return
    }
    renderingPages.add(pageIndex)
    try {
      const page = await pdfDocument.getPage(pageIndex + 1)
      if (disposed || isCancelled()) {
        page.cleanup()
        return
      }
      try {
        const baseViewport = page.getViewport({ scale: 1 })
        const available = Math.max(320, placeholder.clientWidth || placeholder.parentElement?.clientWidth || MAX_RENDER_WIDTH)
        const metrics = computePdfCanvasMetrics(
          baseViewport.width,
          baseViewport.height,
          available,
          window.devicePixelRatio || 1,
        )
        applyBoxMetrics(placeholder, metrics)
        const viewport = page.getViewport({ scale: metrics.scale })
        const canvas = document.createElement('canvas')
        canvas.className = 'pdf-page-canvas'
        canvas.width = metrics.canvasWidth
        canvas.height = metrics.canvasHeight
        canvas.style.width = `${metrics.cssWidth}px`
        const context = canvas.getContext('2d')
        if (!context) throw new Error('canvas 不可用')

        const previous = liveCanvases.get(pageIndex)
        if (previous) releaseCanvas(previous)
        placeholder.replaceChildren(canvas)
        const task = page.render({ canvasContext: context, viewport, canvas })
        renderTasks.set(pageIndex, task)
        await task.promise
        if (disposed || isCancelled()) {
          releaseCanvas({ placeholder, canvas })
          return
        }
        placeholder.classList.remove('pdf-page-missing')
        liveCanvases.set(pageIndex, { placeholder, canvas })
        enforceCanvasBudget()
      } finally {
        page.cleanup()
      }
    } catch (error) {
      if (!disposed && !isCancelled() && !isCancelledRenderError(error)) {
        const pageCanvas = liveCanvases.get(pageIndex)
        if (pageCanvas) {
          releaseCanvas(pageCanvas)
          liveCanvases.delete(pageIndex)
        }
        placeholder.style.width = ''
        placeholder.style.aspectRatio = ''
        placeholder.classList.remove('pdf-page-ready')
        placeholder.classList.add('pdf-page-missing')
      }
    } finally {
      renderTasks.delete(pageIndex)
      renderingPages.delete(pageIndex)
    }
  }

  const pumpQueue = () => {
    if (disposed || isCancelled()) return
    while (activeRenders < PDF_RENDER_CONCURRENCY && queuedPages.length > 0) {
      const next = queuedPages.shift()!
      if (renderingPages.has(next) || liveCanvases.has(next)) continue
      activeRenders += 1
      void renderOne(next).finally(() => {
        activeRenders -= 1
        pumpQueue()
      })
    }
  }

  const enqueuePage = (pageIndex: number) => {
    if (liveCanvases.has(pageIndex) || renderingPages.has(pageIndex)) return
    if (!queuedPages.includes(pageIndex)) {
      queuedPages.push(pageIndex)
      pumpQueue()
    }
  }

  // 先用第一页的宽高比把所有占位框撑到位，避免边滚边画时页面高度跳动
  const firstEntry = Array.from(pageByIndex.entries()).sort((a, b) => a[0] - b[0])[0]
  if (firstEntry) {
    try {
      const firstPage = await pdfDocument.getPage(firstEntry[0] + 1)
      if (!disposed && !isCancelled()) {
        const base = firstPage.getViewport({ scale: 1 })
        const available = Math.max(320, firstEntry[1].clientWidth || firstEntry[1].parentElement?.clientWidth || MAX_RENDER_WIDTH)
        const metrics = computePdfCanvasMetrics(base.width, base.height, available, window.devicePixelRatio || 1)
        for (const placeholder of pageByIndex.values()) applyBoxMetrics(placeholder, metrics)
      }
      firstPage.cleanup()
    } catch {
      // 首页尺寸预读失败不影响逐页正常渲染
    }
  }

  let observer: IntersectionObserver | null = null
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      (entries) => {
        if (disposed || isCancelled()) return
        for (const entry of entries) {
          const target = entry.target as HTMLElement
          const pageIndex = Number(target.getAttribute(PDF_PAGE_ATTR))
          if (!Number.isInteger(pageIndex)) continue
          if (entry.isIntersecting) {
            visiblePages.add(pageIndex)
            enqueuePage(pageIndex)
          } else {
            visiblePages.delete(pageIndex)
          }
        }
        enforceCanvasBudget()
      },
      { rootMargin: '800px 0px' },
    )
    for (const placeholder of pageByIndex.values()) observer.observe(placeholder)
  } else {
    // 不支持 IntersectionObserver 的环境退回顺序渲染，仍有并发与画布上限兜底
    for (const pageIndex of pageByIndex.keys()) queuedPages.push(pageIndex)
    pumpQueue()
  }

  // 立即触发当前最接近视口的页（通常是章首），不等 IntersectionObserver 首轮异步回调
  const currentVisible = Array.from(pageByIndex.keys()).find((pageIndex) => {
    const el = pageByIndex.get(pageIndex)!
    const rect = el.getBoundingClientRect()
    return rect.bottom >= -800 && rect.top <= (window.innerHeight || 800) + 800
  })
  if (currentVisible !== undefined) {
    visiblePages.add(currentVisible)
    enqueuePage(currentVisible)
  }

  return () => {
    if (disposed) return
    disposed = true
    observer?.disconnect()
    observer = null
    queuedPages.length = 0
    for (const task of renderTasks.values()) {
      try { task.cancel() } catch { /* ignore */ }
    }
    renderTasks.clear()
    for (const entry of liveCanvases.values()) releaseCanvas(entry)
    liveCanvases.clear()
  }
}

/** 释放一本书的 PDF 文档与 worker (换书/离开阅读器时调用) */
export async function releasePdfBook(bookUrl: string) {
  const cached = loadedPdfs.get(bookUrl)
  if (!cached) return
  loadedPdfs.delete(bookUrl)
  await cached
    .then((loaded) => {
      // 先标记再销毁：正在渲染的章节下一轮取用会重新解析，而不是用死文档
      destroyed.add(loaded.loadingTask)
      return loaded.loadingTask.destroy()
    })
    .catch(() => undefined)
}
