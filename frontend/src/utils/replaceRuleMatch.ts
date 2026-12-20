/**
 * 字面量净化规则的「渲染文本 → 原始正文」匹配源。
 *
 * 划词保存的 pattern 是选区渲染后的文本，规则却跑在原始章节串上：
 * 跨段选区是 `\n\n`，原始串里是 `\n` / `</p><p>` / `<br>`；
 * 源码换行、段首缩进、行内标签、HTML 实体在选区里也不可见。
 * 这里把字面量逐字符翻译成正则，允许这些差异。正则规则不走这里。
 */

/** 块级标签（含 `<br>`）。只列常见标签，控制长选区时的正则体积。 */
const BLOCK_TAG_ALT = [
  'p', 'div', 'section', 'article', 'blockquote', 'li', 'ul', 'ol',
  'h[1-6]', 'tr', 'td', 'th', 'table', 'pre', 'hr', 'center', 'header',
  'footer', 'main', 'aside', 'nav', 'dl', 'dt', 'dd', 'br',
].join('|')

/** 非块级的行内标签：在选区里不产生字符，可夹在字与字之间。 */
const INLINE_TAG = `<(?!\\/?(?:${BLOCK_TAG_ALT})\\b)[^>]*>`

/** 段落边界：源码换行、`<br>` 或块级标签。 */
const BREAK_TOKEN = `(?:\\r?\\n|<(?:\\/)?(?:${BLOCK_TAG_ALT})\\b[^>]*>)`

/** 空白/不可见字符（`\s` 已包含全角空格与不换行空格）。 */
const BLANK_TOKEN = `[\\s\\u200b]|&nbsp;|&#160;|&#[xX]0*[aA]0;|&#12288;|&#[xX]3000;`

const FILLER = `(?:[^\\S\\r\\n]|\\u200b|&nbsp;|&#160;|&#[xX]0*[aA]0;|&#12288;|&#[xX]3000;|${INLINE_TAG})`

/** 非空白字符之间允许夹带不可见内容，但不跨块级边界。 */
const ZERO_GAP = `(?:${BLANK_TOKEN}|${INLINE_TAG})*`

/** 空格/制表符：对应一段渲染为空白的内容。 */
const SPACE_GAP = `(?:${BLANK_TOKEN}|${INLINE_TAG})+`

/** 换行：必须跨过一个段落边界。 */
const PARAGRAPH_GAP = `(?:${FILLER})*${BREAK_TOKEN}(?:${FILLER}|${BREAK_TOKEN})*`

/** 字符在原始 HTML 里的常见实体写法。 */
const CHAR_ENTITY_ALTERNATIVES: Record<string, string[]> = {
  '&': ['&amp;', '&#38;', '&#x26;'],
  '<': ['&lt;', '&#60;', '&#x3c;'],
  '>': ['&gt;', '&#62;', '&#x3e;'],
  '"': ['&quot;', '&#34;', '&#x22;'],
  "'": ['&#39;', '&#x27;', '&apos;'],
  '…': ['&hellip;', '&#8230;', '&#x2026;'],
  '—': ['&mdash;', '&#8212;', '&#x2014;'],
  '“': ['&ldquo;', '&#8220;', '&#x201c;'],
  '”': ['&rdquo;', '&#8221;', '&#x201d;'],
  '‘': ['&lsquo;', '&#8216;', '&#x2018;'],
  '’': ['&rsquo;', '&#8217;', '&#x2019;'],
  '·': ['&middot;', '&#183;', '&#xb7;'],
  '×': ['&times;', '&#215;', '&#xd7;'],
}

/** 字面量转正则转义。 */
export function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function literalCharSource(char: string): string {
  const escaped = escapeRegexLiteral(char)
  const alternatives = CHAR_ENTITY_ALTERNATIVES[char]
  if (!alternatives) return escaped
  return `(?:${escaped}|${alternatives.map(escapeRegexLiteral).join('|')})`
}

/** 把字面量 pattern 转成可匹配渲染文本的正则源（不含捕获组）。 */
export function buildRenderedLiteralSource(pattern: string): string {
  if (!pattern) return ''
  // 纯空白 pattern 精确匹配，放宽会误删结构标签。
  if (!pattern.trim()) return escapeRegexLiteral(pattern)

  const chars = Array.from(pattern)
  let source = ''
  let precededByGap = true
  let index = 0

  while (index < chars.length) {
    const char = chars[index]
    if (/\s/.test(char)) {
      let hasNewline = false
      while (index < chars.length && /\s/.test(chars[index])) {
        if (chars[index] === '\n' || chars[index] === '\r') hasNewline = true
        index += 1
      }
      source += hasNewline ? PARAGRAPH_GAP : SPACE_GAP
      precededByGap = true
      continue
    }
    if (!precededByGap) source += ZERO_GAP
    source += literalCharSource(char)
    precededByGap = false
    index += 1
  }
  return source
}