// 章节正文（可能含 HTML）→ 可朗读的纯文本段落。
//
// 为什么需要它：朗读的「跨章预取」拿不到 DOM，只能从 store 的正文缓存里取字符串。
// 本地 EPUB 的章节是后端拼出来的 `<div class="epub-chapter-content"><style>…</style>
// 正文</div>`（见 `local_epub_book.rs::get_content`），那份 `<style>` 里是整本
// 书作用域化后的 CSS。按「块级标签换行 + 去标签」直接剥，CSS 规则本体是文本节点，
// 会被当成正文段落：`display: block;`、`font-size: 1.2em` 这些英文一行一段地
// 送进朗读引擎。用户听到的就是「第一章中文正常，下一章开始念英文」（issue #30）。
//
// 第一章之所以正常：当前章走的是已渲染 DOM 的 `innerText`，浏览器本来就不把
// `<style>` 当可见文本。只有预取/切章这条字符串路径会漏。因此在字符串路径上
// 必须显式丢掉 `<style>` / `<script>` / `<head>` 整段，而不是只匹配标签名。

import { SPEECH_BLOCK_TAGS } from './speechParagraphs'

/** 整段丢弃：内容不是正文，但会被标签正则原样留下。`head` 里还有 `<title>`。 */
const NON_CONTENT_BLOCK = /<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
/** 未闭合的同类标签：只摘掉开标签，内容留着（宁可多念一段，也不能吞掉正文）。 */
const NON_CONTENT_OPEN_TAG = /<\/?(?:script|style|head)\b[^>]*>/gi
const HTML_COMMENT = /<!--[\s\S]*?-->/g

const SPEECH_BLOCK_TAG_SET: ReadonlySet<string> = new Set(SPEECH_BLOCK_TAGS)
const HTML_TAG = /<\/?[a-z][^>]*>/gi
const HTML_TAG_NAME = /^<\s*(\/?)\s*([a-z][\w:-]*)\b/i

/**
 * 去掉「看起来像 HTML 但读者看不到」的部分，并保留原文（不做换行/分段）。
 *
 * 供只需要一段纯文本的调用方使用（例如 `startTTS()` 的兜底取正文）。
 */
export function stripInvisibleMarkup(html: string): string {
  if (!html.includes('<')) return html
  return html
    .replace(HTML_COMMENT, ' ')
    .replace(NON_CONTENT_BLOCK, ' ')
    .replace(NON_CONTENT_OPEN_TAG, ' ')
}

/** 字符串路径上的文本归一化，必须和 `normalizeSpeechBlockText` 一致： */
function normalizeParagraphText(text: string): string {
  return text.replace(/[\t\r\n]+/g, ' ').replace(/ {2,}/g, ' ').trim()
}

function decodeSpeechEntities(text: string): string {
  const decodeCodePoint = (code: string, radix: number, original: string) => {
    const value = Number.parseInt(code, radix)
    return Number.isFinite(value) && value >= 0 && value <= 0x10ffff
      ? String.fromCodePoint(value)
      : original
  }
  return text
    .replace(/&#x([0-9a-f]+);/gi, (original, code: string) =>
      decodeCodePoint(code, 16, original))
    .replace(/&#(\d+);/g, (original, code: string) =>
      decodeCodePoint(code, 10, original))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
}

/**
 * 把 HTML 按「DOM 的块级取段规则」拆成段落。
 *
 * 不能只按结束标签一条条切：DOM 的 `pickSpeechBlocks` 会跳过还有段落子块的
 * 容器，只保留最内层块。这里用轻量栈模拟同一件事：
 *  - 文本只归到最近的块级段落下；
 *  - 块里出现后代块时，本块不再单独成段；
 *  - `<br>` / `</td>` / `</th>` 只补空格，不切段；
 *  - 连续重复段落按 `pickSpeechBlocks` 的规则去重。
 */
function splitHtmlIntoSpeechParagraphs(html: string): string[] {
  interface Frame {
    tag: string
    parts: string[]
    hasSpeechDescendant: boolean
  }

  const frames: Frame[] = []
  const paragraphs: string[] = []
  let lastIndex = 0

  const appendText = (text: string) => {
    const frame = frames[frames.length - 1]
    if (frame) frame.parts.push(text)
  }

  const openBlock = (tag: string) => {
    for (const frame of frames) frame.hasSpeechDescendant = true
    frames.push({ tag, parts: [], hasSpeechDescendant: false })
  }

  const closeBlock = (tag: string) => {
    let frameIndex = frames.length - 1
    while (frameIndex >= 0 && frames[frameIndex].tag !== tag) frameIndex--
    if (frameIndex < 0) return
    const frame = frames[frameIndex]
    frames.length = frameIndex
    if (!frame.hasSpeechDescendant) paragraphs.push(frame.parts.join(''))
  }

  const appendSeparator = () => {
    const frame = frames[frames.length - 1]
    if (frame) frame.parts.push(' ')
  }

  const handleTag = (tagHtml: string) => {
    const match = HTML_TAG_NAME.exec(tagHtml)
    if (!match) return
    const closing = Boolean(match[1])
    const tag = match[2].toLowerCase()
    const selfClosing = /\/\s*>$/.test(tagHtml)

    if (tag === 'br') {
      appendSeparator()
      return
    }
    if (closing) {
      if (tag === 'td' || tag === 'th') appendSeparator()
      if (SPEECH_BLOCK_TAG_SET.has(tag)) closeBlock(tag)
      return
    }
    if (selfClosing) return
    if (SPEECH_BLOCK_TAG_SET.has(tag)) openBlock(tag)
  }

  for (const match of html.matchAll(HTML_TAG)) {
    const index = match.index ?? 0
    appendText(html.slice(lastIndex, index))
    handleTag(match[0])
    lastIndex = index + match[0].length
  }
  appendText(html.slice(lastIndex))

  const normalized: string[] = []
  let lastText = ''
  for (const rawParagraph of paragraphs) {
    const paragraph = normalizeParagraphText(decodeSpeechEntities(rawParagraph))
    if (!paragraph || paragraph === lastText) continue
    normalized.push(paragraph)
    lastText = paragraph
  }
  return normalized
}

/**
 * 章节正文 → 段落文本。
 *
 * 纯文本（不含标签）按行切；HTML 则按和 DOM `pickSpeechBlocks` 相同的
 * 块级规则取最内层段落。`<br>`、表格单元格、`<pre>` 内部的换行都只在块内
 * 归一成空格，不额外切段；标题标签不参与朗读。
 */
export function splitChapterContentIntoParagraphs(content: string): string[] {
  if (!/<[a-z][\s\S]*>/i.test(content)) {
    return content
      .split(/\n/)
      .map((line) => line.replace(/^\u3000+|^\u00A0+|^[ \t]+/, '').trim())
      .filter(Boolean)
  }

  return splitHtmlIntoSpeechParagraphs(stripInvisibleMarkup(content))
}
