const VISIBLE_ZERO_WIDTH = /[\u200B\uFEFF]/g
const NON_TEXT_CONTENT = 'img, image, svg, hr, video, audio, canvas, table'

/** 锚点前没有实际正文时，跳转应展示章节标题而不是滚到正文起点。 */
export function anchorStartsReaderContent(root: HTMLElement, anchor: HTMLElement): boolean {
  const document = root.ownerDocument
  const range = document.createRange()
  range.setStart(root, 0)
  range.setEndBefore(anchor)

  const before = document.createElement('div')
  before.append(range.cloneContents())
  const text = (before.textContent || '').replace(VISIBLE_ZERO_WIDTH, '').trim()
  return !text && !before.querySelector(NON_TEXT_CONTENT)
}
