/** 朗读取段的段落规则。
 *
 *  朗读原先只把 `<p>` 当作段落来源。两类章节因此出错（issue #57）：
 *  1. 整章没有 `<p>`（每段一个裸 `<div>`、表格、列表、引用块），取段结果为空，
 *     点开始朗读会直接跳到下一章；
 *  2. 章里只有一个 `<p>`、正文主体仍是 `<div>`，`<p>` 之外的正文被整段跳过。
 *
 *  现在统一成一套「先按块级边界切、再取最内层承载文字的块」的规则，
 *  当前章（DOM）和跨章预取（字符串）共用同一个段落定义，段落序号才能对齐，
 *  高亮才不会跑到别的格子或别的段上。
 */

import { cleanReadAloudText } from './readAloudText'

/** 段落边界：这些元素的结束标签代表一个段落结束。
 *
 *  名单必须与 `chapterSpeechText.ts` 的切分正则保持一致 —— 一边多一边少，
 *  跨章预取和当前章的段落序号就会错位。
 *
 *  `tr` 代表整行，`td` / `th` 不单独成段：表格一行合起来朗读，
 *  `姓名 身份` 才不会拆成两次请求、高亮来回跳。
 *
 *  标题（`h1`-`h6`）不算正文段落：章节大标题不在正文流里，统一由
 *  `withChapterTitleText` / `getFilteredParagraphs` 显式插到第 0 段（对齐 legado
 *  把章名排版成独立段落的做法）。正文里的小标题朗读价值低，也避免本地 EPUB 与
 *  后端删标题后的段落序号错位。
 */
export const SPEECH_BLOCK_TAGS = [
  'p',
  'div',
  'section',
  'article',
  'blockquote',
  'li',
  'dl',
  'dt',
  'dd',
  'tr',
  'caption',
  'figcaption',
  'pre',
] as const

/** `querySelectorAll` 用的选择器：一次按文档顺序取回全部候选段落。
 *
 *  含 `p`：有 `<p>` 的章节段落顺序与旧实现一致；也含其余块级元素，
 *  裸 `<div>` 正文、表格行、列表项、引用块才不会被漏掉。
 */
export const SPEECH_BLOCK_SELECTOR = SPEECH_BLOCK_TAGS.join(', ')

/**
 * 章节标题的朗读文本。
 *
 * 标题来自目录（`chapter.title`），可能带首尾空白、全角空格或换行；统一压成
 * 单行，朗读与高亮才对得上同一段文字。
 */
export function normalizeSpeechTitle(title: string): string {
  // 目录标题常带全角空格（`第一章　起点`），朗读时统一成单个半角空格。
  return title.replace(/[\s\u3000]+/g, ' ').trim()
}

/** 标题与正文首段比较时忽略的字符：空白和常见标点。 */
const TITLE_COMPARE_IGNORED = /[\s\u3000·•・.,，。、:：;；!！?？"'“”‘’()（）\[\]【】《》〈〉<>—–\-_~～]/g

/**
 * 正文首段是不是重复的章节标题。
 *
 * 不少书源会把章名再写进正文第一段；目录已经提供标题时再读一遍就是「第一章
 * 第一章」。忽略空白与标点后比较，`第一章 起点` 与 `第一章起点。` 视为重复。
 */
export function isDuplicateTitleText(title: string, paragraphText: string): boolean {
  const titleKey = normalizeSpeechTitle(title).replace(TITLE_COMPARE_IGNORED, '')
  if (!titleKey) return false
  return titleKey === normalizeSpeechTitle(paragraphText).replace(TITLE_COMPARE_IGNORED, '')
}

/**
 * 把章节标题并到正文段落前面。
 *
 * 与 legado 的排版结果一致：章名是独立的第一段，正文首段若只是重复标题则去掉，
 * 保证一章里标题只读一次。DOM 路径（`getFilteredParagraphs`）用同一套判断。
 */
export function withChapterTitleText(title: string, paragraphs: readonly string[]): string[] {
  // 没有正文就不插入：空章要维持「没有可朗读的段落」的提示，卷标题章也不读卷名。
  if (!paragraphs.length) return []
  const titleText = normalizeSpeechTitle(title)
  if (!titleText) return [...paragraphs]
  const rest = paragraphs.length > 0 && isDuplicateTitleText(titleText, paragraphs[0])
    ? paragraphs.slice(1)
    : paragraphs
  return [titleText, ...rest]
}
/**
 * 块内文本归一化。
 *
 * `tr.innerText` 用制表符分隔单元格（`姓名\t身份`），朗读时会被读成怪停顿；
 * 统一压成单个空格，和字符串预取路径拼出来的文本一致，文本匹配也才可靠。
 *
 * 同时按 Legado 的口径剥掉转义图片标签、`@onclick:` 动作串与内部占位符。
 */
export function normalizeSpeechBlockText(text: string): string {
  return cleanReadAloudText(text)
}

/** 判定所需的 DOM 最小接口：测试里用普通对象即可，不依赖 jsdom。 */
export interface SpeechBlockLike {
  innerText: string
  getAttribute?: (name: string) => string | null
  /** 只查后代，不含自身。 */
  querySelector?: (selector: string) => unknown
  /** 该块自身的文本（不含后代块的文字），用于判断容器是否只是包裹。 */
  textContent?: string | null
}

/** PDF 页占位块。正文由 pdf.js 画在 canvas 上，`innerText` 只有空白或页号。 */
const PDF_PAGE_ATTRIBUTE = 'data-pdf-page'

/**
 * 挑出真正该朗读的段落。
 *
 *  - 空白块跳过（纯图片段、占位）；
 *  - PDF 页占位跳过；
 *  - 内部还有段落块的容器跳过，只保留最内层，否则同一段文字会被读两遍；
 *  - 连续重复文本跳过（沿用原取段规则）。
 */
export function pickSpeechBlocks<T extends SpeechBlockLike>(blocks: readonly T[]): T[] {
  const picked: T[] = []
  let lastText = ''
  for (const block of blocks) {
    const text = normalizeSpeechBlockText(block.innerText)
    if (!text) continue
    if (block.getAttribute?.(PDF_PAGE_ATTRIBUTE) != null) continue
    if (block.querySelector?.(SPEECH_BLOCK_SELECTOR)) continue
    if (text === lastText) continue
    picked.push(block)
    lastText = text
  }
  return picked
}