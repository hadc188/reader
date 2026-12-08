/**
 * 记录进入阅读页前所在的页面，供退出时返回原页面。
 * 只存模块级状态，刷新后按默认回书架；不写入路由历史。
 */

/** 进入阅读页前所在页面的完整路径（含 query）；null 表示不知道。 */
let readerOriginPath: string | null = null

/** 只接受站内绝对路径，并拒绝阅读页自身。 */
function normalizeInternalPath(path: unknown): string | null {
  if (typeof path !== 'string') return null
  const trimmed = path.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null
  if (trimmed === '/reader' || trimmed.startsWith('/reader?') || trimmed.startsWith('/reader/')) {
    return null
  }
  return trimmed
}

/** 由全局路由守卫在进入阅读页时调用。 */
export function rememberReaderOrigin(path: unknown): void {
  const next = normalizeInternalPath(path)
  if (next === null) return
  readerOriginPath = next
}

/** 退出阅读页时应回到的路径；没有记录时回书架。 */
export function resolveReaderReturnPath(): string {
  return readerOriginPath ?? '/'
}

/** 顶栏「返回」按钮的文案，跟随入口页面变化。 */
export function resolveReaderReturnLabel(): string {
  return readerReturnLabelForPath(resolveReaderReturnPath())
}

/** 路径 → 按钮文案。 */
export function readerReturnLabelForPath(path: string): string {
  const pathname = (path.split(/[?#]/, 1)[0] ?? '/').replace(/\/+$/, '') || '/'
  switch (pathname) {
    case '/':
      return '首页'
    case '/explore':
      return '书海'
    case '/recent':
      return '最近'
    case '/stats':
      return '统计'
    case '/rss':
    case '/rss/manage':
    case '/rss/article':
      return 'RSS'
    default:
      return '返回'
  }
}

/** 仅供测试重置。 */
export function clearReaderOrigin(): void {
  readerOriginPath = null
}
