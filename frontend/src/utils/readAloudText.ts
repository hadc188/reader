// 朗读文本清洗，对齐 Legado `ReadAloudTextCleaner`：去掉转义残留的图片标签、
// `@onclick:` 动作串和内部占位符，这些内容会被 TTS 原样念出来。

const IMAGE_TAG = /<img\b[^>]*(?:>|$)/gi
const BREAK_TAG = /<\/?(?:p|div|br|hr|h[1-6]|li|tr|table|section|article|dd|dl)[^>]*>/gi
const ANY_HTML_TAG = /<\/?[a-zA-Z][^>]*>/g
const ONCLICK_ACTION = /@onclick:[^\r\n]*/gi
/** Legado 的内部占位字符：对象替换符、私有区标记。 */
const INTERNAL_PLACEHOLDER = /[\uFFFC\uA9C1\u88AE\u7962]/g

/** 解码朗读文本里的实体；DOM 的 `innerText` 已解码，字符串路径需要这一手。 */
export function decodeReadAloudEntities(text: string): string {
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
 * 去掉不该朗读的标签/动作串并归一空白。
 */
function stripReadAloudMarkup(text: string): string {
  if (!text) return ''
  const result = text
    .replace(IMAGE_TAG, '')
    .replace(BREAK_TAG, '\n')
    .replace(ANY_HTML_TAG, '')
    .replace(ONCLICK_ACTION, '')
    .replace(INTERNAL_PLACEHOLDER, '')
    .replace(/[\t\r\n]+/g, ' ')
  return result.replace(/ {2,}/g, ' ').trim()
}

/** 单段朗读文本：剥标签 + 压空白。 */
export function cleanReadAloudText(text: string): string {
  return stripReadAloudMarkup(text)
}
