import { processSourceImageOptions, rewriteSourceImageUrls } from './sourceImageOptions'

export interface MangaImagePage {
  /** 经图片代理的地址。 */
  src: string
  originalUrl: string
}

/** 图片按物理像素 1:1 显示时的 CSS 宽度。 */
export function mangaImageCssWidth(naturalWidth: number, pixelRatio = 1): number {
  if (!Number.isFinite(naturalWidth) || naturalWidth <= 0) return 0
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1
  return Math.max(1, Math.floor(naturalWidth / ratio))
}

function findJsonObjectEnd(input: string, start: number): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < input.length; index += 1) {
    const char = input[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** 修复 `src` 中未转义的图片选项 JSON。 */
function normalizeRawImageSourceOptions(content: string): string {
  const marker = /\bsrc\s*=\s*"/gi
  let output = ''
  let last = 0
  let searchFrom = 0

  while (true) {
    marker.lastIndex = searchFrom
    const match = marker.exec(content)
    if (!match) break
    const valueStart = match.index + match[0].length
    const nextTag = content.indexOf('<', valueStart)
    const tagEnd = nextTag >= 0 ? nextTag : content.length
    const segment = content.slice(valueStart, tagEnd)
    const optionMatch = /,(\s*)\{/.exec(segment)
    if (!optionMatch) {
      searchFrom = valueStart
      continue
    }

    const objectStart = valueStart + optionMatch.index + 1 + optionMatch[1].length
    const objectEnd = findJsonObjectEnd(content, objectStart)
    if (objectEnd < 0 || objectEnd >= tagEnd) {
      searchFrom = valueStart
      continue
    }
    const rawOptions = content.slice(objectStart, objectEnd + 1)
    if (rawOptions.includes('"')) {
      output += content.slice(last, objectStart) + escapeHtmlAttribute(rawOptions)
      last = objectEnd + 1
    }
    searchFrom = objectEnd + 1
  }

  return last ? output + content.slice(last) : content
}

/** 从章节正文提取有序图片页。 */
export function extractMangaImages(
  content: string,
  sourceUrl: string,
  chapterUrl: string,
): MangaImagePage[] {
  if (!content.trim()) return []
  const document = new DOMParser().parseFromString(
    normalizeRawImageSourceOptions(content),
    'text/html',
  )
  const root = document.body
  const images = Array.from(root.querySelectorAll('img'))
  for (const image of images) {
    const lazySrc = image.getAttribute('data-src')
      || image.getAttribute('data-original')
      || image.getAttribute('data-url')
    if (!lazySrc) continue
    const currentSrc = image.getAttribute('src') || ''
    const isLazy = image.classList.contains('lazy')
      || image.classList.contains('lazyload')
      || /(?:placeholder|loading|blank)\.(?:gif|png|jpe?g|webp)$/i.test(currentSrc)
    if (!currentSrc || isLazy) image.setAttribute('src', lazySrc)
  }

  processSourceImageOptions(root)
  for (const image of images) {
    const src = image.getAttribute('src') || ''
    if (!src || /^data:/i.test(src) || image.classList.contains('source-inline-bubble')) {
      image.removeAttribute('src')
      continue
    }
    try {
      const absoluteUrl = new URL(src, chapterUrl).href
      image.dataset.mangaOriginalUrl = absoluteUrl
      image.setAttribute('src', absoluteUrl)
    } catch {
      image.removeAttribute('src')
    }
  }
  rewriteSourceImageUrls(root, sourceUrl, chapterUrl)

  const seen = new Set<string>()
  const pages: MangaImagePage[] = []
  for (const image of images) {
    const src = image.getAttribute('src') || ''
    if (!src || /^data:/i.test(src)) continue
    const originalUrl = image.dataset.mangaOriginalUrl || src
    if (seen.has(originalUrl)) continue
    seen.add(originalUrl)
    pages.push({ src, originalUrl })
  }
  return pages
}
