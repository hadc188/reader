import { splitParagraphs } from './readerParagraph'
import type { ParagraphSpacingOptions } from './readerParagraph'

/** 可递归处理的正文容器标签。 */
const SOURCE_PARAGRAPH_CONTAINER_TAGS = new Set([
  'DIV',
  'SECTION',
  'ARTICLE',
  'BLOCKQUOTE',
  'CENTER',
])

/** 块级边界标签，与手机端段落划分规则一致。 */
const BLOCK_BOUNDARY_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BODY',
  'CENTER',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
])

function isBlockBoundary(node: Node): boolean {
  return node instanceof Element && BLOCK_BOUNDARY_TAGS.has(node.tagName)
}

function removeNode(node: Node) {
  node.parentNode?.removeChild(node)
}

function hasVisibleContent(nodes: Node[]): boolean {
  return nodes.some((node) => {
    if (node instanceof Element) {
      return node.tagName !== 'BR' || node.getAttribute('clear') !== null
    }
    return Boolean((node.textContent || '').trim())
  })
}

function appendFallbackParagraph(
  container: Element,
  nodes: Node[],
  before: Node,
  options: ParagraphSpacingOptions,
) {
  if (!hasVisibleContent(nodes)) {
    nodes.forEach(removeNode)
    return
  }
  const paragraph = document.createElement('p')
  const source = document.createElement('div')
  nodes.forEach((node) => source.appendChild(node.cloneNode(true)))
  if (options.firstLineIndent && (source.textContent || '').trim()) {
    paragraph.className = 'reader-indent'
  }
  paragraph.style.marginTop = '0'
  paragraph.style.marginBottom = `${options.spacingEm}em`
  container.insertBefore(paragraph, before)
  nodes.forEach((node) => paragraph.appendChild(node))
}

/** 按 `<br>` 拆分连续行内节点；无法拆分时整体包成一个 `<p>`。 */
function replaceInlineRun(
  container: Element,
  run: Node[],
  options: ParagraphSpacingOptions,
) {
  const first = run[0]
  if (!first?.parentNode) return

  const source = document.createElement('div')
  run.forEach((node) => source.appendChild(node.cloneNode(true)))
  const split = splitParagraphs(source.innerHTML, options)
  if (split === null) {
    appendFallbackParagraph(container, run, first, options)
    return
  }
  if (!split) {
    run.forEach(removeNode)
    return
  }

  const parsed = document.createElement('div')
  parsed.innerHTML = split
  const fragment = document.createDocumentFragment()
  Array.from(parsed.childNodes).forEach((node) => fragment.appendChild(node))
  container.insertBefore(fragment, first)
  run.forEach(removeNode)
}

function normalizeBlock(block: Element, options: ParagraphSpacingOptions) {
  Array.from(block.children).forEach((child) => {
    if (SOURCE_PARAGRAPH_CONTAINER_TAGS.has(child.tagName)) {
      normalizeBlock(child, options)
    }
  })

  let run: Node[] = []
  const flush = () => {
    if (!run.length) return
    replaceInlineRun(block, run, options)
    run = []
  }
  for (const node of Array.from(block.childNodes)) {
    if (isBlockBoundary(node)) {
      flush()
    } else {
      run.push(node)
    }
  }
  flush()
}

/** 将书源正文的 div/section 容器规范成可分页的 `<p>`。 */
export function normalizeSourceParagraphBlocks(
  root: HTMLElement,
  options: ParagraphSpacingOptions,
) {
  Array.from(root.children).forEach((child) => {
    if (SOURCE_PARAGRAPH_CONTAINER_TAGS.has(child.tagName)) {
      normalizeBlock(child, options)
    }
  })
}
