/** 简介纯文本化：对齐 legado `BookIntroUtils.listIntro`，清理残留 HTML 标签。 */
export function introToPlainText(raw: string | null | undefined): string {
  const intro = (raw ?? '').trim()
  if (!intro) return ''

  let text: string
  if (/^<useweb>/i.test(intro)) {
    text = htmlToPlainText(unwrapTaggedIntro(intro, 'useweb'))
  } else if (/^<usehtml>/i.test(intro)) {
    text = htmlToPlainText(unwrapTaggedIntro(intro, 'usehtml'))
  } else if (/^<md>/i.test(intro)) {
    text = markdownToPlainText(unwrapTaggedIntro(intro, 'md'))
  } else {
    text = htmlToPlainText(intro)
  }
  return text
    .replace(/[\t\x0B\f\r ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim()
}

function unwrapTaggedIntro(intro: string, tag: string): string {
  const opening = new RegExp(`^\\s*<${tag}\\b[^>]*>`, 'i').exec(intro)
  if (!opening) return intro
  const start = opening[0].length
  const closeRe = new RegExp(`<\\/\\s*${tag}\\s*>`, 'gi')
  let end = -1
  let match: RegExpExecArray | null
  while ((match = closeRe.exec(intro)) !== null) end = match.index
  return intro.slice(start, end > start ? end : intro.length)
}

const STRIP_BLOCK_TAGS = ['script', 'style', 'noscript', 'iframe', 'canvas', 'svg', 'video', 'audio']

function htmlToPlainText(html: string): string {
  let text = html.replace(/\r\n?/g, '\n')
  for (const tag of STRIP_BLOCK_TAGS) {
    text = text.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/\\s*${tag}\\s*>`, 'gi'), '\n')
  }
  text = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?(?:div|p|br|hr|h[1-6]|article|dd|dl|li|tr|section|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
  return decodeHtmlEntities(text).replace(/[\u200B-\u200D\uFEFF]/g, '')
}

function markdownToPlainText(markdown: string): string {
  const text = markdown
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[*_`>#~-]+/g, ' ')
  return htmlToPlainText(text)
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: '',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  hellip: '…',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
}

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z]+);/g, (entity, body: string) => {
    const named = NAMED_ENTITIES[body.toLowerCase()]
    if (named !== undefined) return named
    let codePoint: number | undefined
    if (/^#[xX]/.test(body)) {
      codePoint = Number.parseInt(body.slice(2), 16)
    } else if (body.startsWith('#')) {
      codePoint = Number.parseInt(body.slice(1), 10)
    }
    if (codePoint !== undefined && Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
      return String.fromCodePoint(codePoint)
    }
    return entity
  })
}