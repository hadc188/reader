import DOMPurify from 'dompurify'

/**
 * 章节 HTML 的统一清洗入口。
 *
 * 书源正文来自任意站点，后端 `@html` 只去掉 `<script>/<style>`，`onerror`、
 * `javascript:` 链接、`<iframe srcdoc>` 等仍会原样进入阅读页的 `v-html`。
 * 本地 EPUB 虽然后端导入时做过标签白名单，但仍在前端再做一层，避免某条
 * 解析失败的回退路径把原始 XHTML 直接送进 WebView。
 *
 * 这里不追求“保留一切排版”，而是先保证不可执行：脚本、事件属性、危险 URL、
 * 表单/内嵌页面全部去掉；图片、表格、ruby、SVG（EPUB 封面）等阅读所需结构保留。
 */

/** 两种正文都不需要的标签：脚本、内嵌文档、表单控件、外部资源声明。 */
const COMMON_FORBID_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
]

/**
 * 会改变页面结构或触发额外请求的属性。
 *
 * `on*` 由 DOMPurify 统一处理；这里补上浏览器里不报错但能发起请求/提交的
 * 属性。`style` 在书源分支单独禁止（见下），EPUB 分支要保留原书排版。
 */
const COMMON_FORBID_ATTR = [
  'srcdoc',
  'formaction',
  'action',
  'method',
  'ping',
]

const COMMON_CONFIG = {
  ALLOW_DATA_ATTR: true,
  FORBID_TAGS: COMMON_FORBID_TAGS,
  FORBID_ATTR: COMMON_FORBID_ATTR,
}

/** Same allow-list as DOMPurify's default, plus the internal local-book scheme. */
const EPUB_ALLOWED_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|local-epub):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i

/**
 * 书源正文：HTML profile 会额外丢掉 SVG/MathML（书源正文不需要内联 SVG），
 * 同时禁止 `<style>` 与行内 `style`。书源排版由阅读器自己的设置接管，
 * 留着行内样式既会被 `normalizeSourceTypography` 清掉大半，又可能带
 * `background:url(...)` 这类隐式网络请求。
 */
export function sanitizeSourceChapterHtml(html: string): string {
  if (!html) return ''
  return DOMPurify.sanitize(html, {
    ...COMMON_CONFIG,
    USE_PROFILES: { html: true },
    FORBID_TAGS: [...COMMON_FORBID_TAGS, 'style'],
    FORBID_ATTR: [...COMMON_FORBID_ATTR, 'style'],
  })
}

/**
 * 本地 EPUB 正文：保留 `<style>`（整本书的排版）与 SVG（封面/插图），
 * 但脚本、事件属性、iframe 等仍然清除。EPUB 的样式表在后端导入时已做过
 * `@import`/`@font-face`/相对资源地址清洗，这里只做标签与属性层面的兜底。
 */
export function sanitizeEpubChapterHtml(html: string): string {
  if (!html) return ''
  return DOMPurify.sanitize(html, {
    ...COMMON_CONFIG,
    ALLOWED_URI_REGEXP: EPUB_ALLOWED_URI_REGEXP,
  })
}
