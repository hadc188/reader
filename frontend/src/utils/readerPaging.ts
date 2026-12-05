/** 阅读页翻页的滚动动画与步长计算。
 *
 *  背景：容器的 CSS scroll-behavior 已改为 auto —— 直接赋 scrollTop 是瞬时的，
 *  平滑效果必须由这里显式补间，翻页动画时长才能被「动画时长」设置真正控制。
 *  反过来，若容器保留 scroll-behavior: smooth，赋值 scrollTop 会被浏览器转成
 *  时长不可控的原生平滑动画，设置项就永远不起作用。 */

/** 「动画时长」设置的上限，避免异常配置让一次翻页久久不结束。 */
export const READER_PAGE_ANIMATION_MAX_MS = 1000

/** 无有效行高时的翻页步长回退比例（略小于整屏，避免漏读最后一行）。 */
const PAGE_STEP_FALLBACK_RATIO = 0.9

/** 行盒坐标比较容差。浏览器会按 DPR 量化 getClientRects 的返回值。 */
const LINE_BOX_EPSILON = 0.75

const animationFrames = new WeakMap<HTMLElement, number>()
/** 正在执行的翻页补间承诺的最终位置；用于快速连按时接着上一页继续翻。 */
const animationTargets = new WeakMap<HTMLElement, number>()

export interface ReaderLineBox {
  top: number
  bottom: number
}

export type ReaderPageDirection = 'forward' | 'backward'

interface ReaderLineBoxCache {
  signature: string
  boxes: ReaderLineBox[]
}

interface ReaderPageStartsCache {
  signature: string
  pageStarts: number[]
}

const lineBoxCaches = new WeakMap<HTMLElement, ReaderLineBoxCache>()
const pageStartCaches = new WeakMap<HTMLElement, ReaderPageStartsCache>()

/** 把设置里的动画时长归一化为可用的毫秒数；<= 0 表示关闭动画。 */
export function normalizePageAnimationDuration(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0
  return Math.min(READER_PAGE_ANIMATION_MAX_MS, Math.round(duration))
}

/** 翻页步长：按正文行高取整，保证翻页后视口顶部落在一行的开头。
 *
 *  原实现是 clientHeight × 0.88，每翻一页都会把上一页末尾的几行重新显示一遍
 *  （连续阅读下尤其明显）。取整到整行后，重叠最多不到一行，同时不会像整屏
 *  滚动那样把末尾半行切掉造成漏读。 */
export function getReaderPageStep(viewportHeight: number, lineHeightPx: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return 0

  if (!Number.isFinite(lineHeightPx) || lineHeightPx <= 0) {
    return Math.max(1, Math.floor(viewportHeight * PAGE_STEP_FALLBACK_RATIO))
  }

  const lines = Math.floor(viewportHeight / lineHeightPx)
  // 行高不小于视口时退化为整屏，否则会一步只走一行。
  const step = lines >= 1 ? lines * lineHeightPx : viewportHeight
  return Math.max(1, Math.floor(step))
}

/** 合并同一行的多个 Range 片段，并按文档顺序返回真实行盒。 */
export function dedupeReaderLineBoxes(boxes: readonly ReaderLineBox[]): ReaderLineBox[] {
  const sorted = boxes
    .filter((box) => Number.isFinite(box.top) && Number.isFinite(box.bottom) && box.bottom > box.top)
    .map((box) => ({ top: box.top, bottom: box.bottom }))
    .sort((a, b) => a.top - b.top || a.bottom - b.bottom)

  const merged: ReaderLineBox[] = []
  for (const box of sorted) {
    const last = merged[merged.length - 1]
    // 同一行的内联元素会各自返回一个片段；它们的 top 几乎相同，取并集即可。
    if (last && Math.abs(last.top - box.top) <= LINE_BOX_EPSILON) {
      last.top = Math.min(last.top, box.top)
      last.bottom = Math.max(last.bottom, box.bottom)
      continue
    }
    merged.push(box)
  }
  return merged
}

/** 把真实行盒切成互不跳页的页起点序列。
 *
 *  `keepPreviousPageLastLine` 为 true 时，下一页起点从「被页底切断的行」往前
 *  退到上一页最后一条完整可见行，向下翻页会重复这一行，向上翻页再由页起点
 *  序列原路返回，不会像负 overlap 那样来回丢行。
 */
export function buildReaderPageStarts(
  boxes: readonly ReaderLineBox[],
  viewportHeight: number,
  maxScrollTop: number,
  keepPreviousPageLastLine = false,
): number[] {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0 || !Number.isFinite(maxScrollTop) || maxScrollTop <= 0) {
    return [0]
  }

  const starts = [0]
  let currentTop = 0
  let cursor = 0
  while (currentTop < maxScrollTop - 1) {
    const viewportBottom = currentTop + viewportHeight
    // 注意：cursor 必须重新从 0 开始找，因为下一页顶部会回退到被切断行的行首，
    // 该行的 bottom 仍大于上一页的 viewportBottom。
    cursor = 0
    while (cursor < boxes.length && boxes[cursor].bottom <= viewportBottom + LINE_BOX_EPSILON) {
      cursor += 1
    }
    while (cursor < boxes.length && boxes[cursor].top <= currentTop + LINE_BOX_EPSILON) {
      cursor += 1
    }
    if (cursor >= boxes.length) break

    let nextTop = boxes[cursor].top
    if (keepPreviousPageLastLine && cursor > 0) {
      // cursor 是第一条没完整显示的行；它前面那条就是本页最后一条完整行。
      // 若那行从页顶之上开始（超高行/页顶落在行中），重复它的行首会把页顶
      // 拉回当前页之前，所以只接受确实在当前页顶以下的行首。
      const previous = boxes[cursor - 1]
      if (previous.top > currentTop + LINE_BOX_EPSILON) {
        nextTop = previous.top
      }
    }

    // 超高的行盒无法一页容纳，至少前进一屏，避免目标位置原地踏步。
    nextTop = Math.max(
      currentTop + 1,
      Math.min(maxScrollTop, nextTop > currentTop + 1 ? nextTop : currentTop + viewportHeight),
    )
    if (nextTop <= currentTop + 1) break
    starts.push(nextTop)
    currentTop = nextTop
  }

  const last = starts[starts.length - 1]
  if (last < maxScrollTop - 1) starts.push(maxScrollTop)
  return starts
}

function readerLineBoxSignature(container: HTMLElement): string {
  const chapters = container.querySelectorAll<HTMLElement>('.chapter-text')
  const firstChapter = chapters[0]
  const lastChapter = chapters[chapters.length - 1]
  const titleLength = container.querySelector('.chapter-title')?.textContent?.length ?? 0
  const style = typeof window === 'undefined'
    ? null
    : window.getComputedStyle(firstChapter ?? container)
  return [
    container.scrollWidth,
    container.scrollHeight,
    container.clientWidth,
    container.clientHeight,
    chapters.length,
    firstChapter?.dataset.chapterIndex ?? '',
    lastChapter?.dataset.chapterIndex ?? '',
    titleLength,
    typeof window === 'undefined' ? '' : window.devicePixelRatio,
    typeof document === 'undefined' ? '' : (document.fonts?.status ?? ''),
    // 字体族/字号/行高/字距变了会改变换行位置，但 scrollHeight 可能恰好不变。
    style?.fontFamily ?? '',
    style?.fontSize ?? '',
    style?.lineHeight ?? '',
    style?.letterSpacing ?? '',
  ].join('|')
}

interface ReaderLineBoxWindow {
  top: number
  bottom: number
}

/** 连续阅读会同时挂很多章；全量遍历所有文本节点的 getClientRects 在几十章后
 *  会到十几毫秒，翻页补间每帧都算一次就会明显卡顿。按垂直窗口只取当前视口
 *  前后几章，扫描量从"整本书已加载部分"降到 2~4 章。分页模式没有
 *  `.continuous-chapter`，仍按整章容器读。 */
function selectReaderLineBoxRoots(
  container: HTMLElement,
  window: ReaderLineBoxWindow | undefined,
  sectionsAfter: number,
): Element[] {
  const sections = Array.from(container.querySelectorAll<HTMLElement>('.continuous-chapter'))
  if (!sections.length) return [container]
  if (!window) return sections

  // .reader-scroll-container 是 position: relative，section.offsetTop 与
  // scrollTop 属于同一套内容坐标，可以直接比较。
  let start = sections.length - 1
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index]
    if (section.offsetTop + section.offsetHeight >= window.top) {
      start = Math.max(0, index - 1)
      break
    }
  }
  let end = sections.length
  for (let index = start; index < sections.length; index += 1) {
    // 多带几章：页底正好落在章节间距里时，下一页页顶属于后面那一章；
    // 若后面紧跟的是空白的卷标题章，再往后带一章才找得到正文行。
    // 只算页底裁剪时可以传 0：当前页之外的行不影响裁剪值。
    if (sections[index].offsetTop > window.bottom) {
      end = Math.min(sections.length, index + sectionsAfter)
      break
    }
  }
  return sections.slice(start, end)
}

function readReaderLineBoxes(
  container: HTMLElement,
  window?: ReaderLineBoxWindow,
  sectionsAfter = 2,
): ReaderLineBox[] {
  if (typeof document === 'undefined') return []

  const containerRect = container.getBoundingClientRect()
  const originTop = containerRect.top + container.clientTop
  const scrollTop = container.scrollTop
  const boxes: ReaderLineBox[] = []
  const range = document.createRange()

  const appendRect = (rect: DOMRect) => {
    if (!Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) return
    if (rect.width <= 0 || rect.height <= 0) return
    // 统一转换为**内容坐标**：rect 是视口坐标，减容器顶部后还需要加回
    // 已经滚掉的距离，才能得到与 scrollTop 无关的绝对位置。
    const top = rect.top - originTop + scrollTop
    const bottom = rect.bottom - originTop + scrollTop
    if (bottom > top) boxes.push({ top, bottom })
  }

  for (const root of selectReaderLineBoxRoots(container, window, sectionsAfter)) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node) {
      const text = node.nodeValue
      const parent = node.parentElement
      if (!text?.trim() || !parent || parent.closest('script, style, noscript, [hidden], [aria-hidden="true"]')) {
        node = walker.nextNode()
        continue
      }

      range.selectNodeContents(node)
      for (const rect of Array.from(range.getClientRects())) {
        appendRect(rect)
      }
      node = walker.nextNode()
    }
  }

  return dedupeReaderLineBoxes(boxes)
}

/** 读取整章真实行盒，并按「布局签名」缓存。
 *
 *  行盒是**内容坐标**，与 scrollTop 无关；只有章节/字号/图片等改变排版时才
 *  需要重扫。页底裁剪和分页起点共用这份缓存，避免滚动/翻页补间每帧
 *  TreeWalker + getClientRects。 */
function getCachedReaderLineBoxes(container: HTMLElement): ReaderLineBox[] {
  const signature = readerLineBoxSignature(container)
  const cached = lineBoxCaches.get(container)
  if (cached?.signature === signature) return cached.boxes

  const boxes = readReaderLineBoxes(container)
  lineBoxCaches.set(container, { signature, boxes })
  return boxes
}

function getReaderPageGeometry(
  container: HTMLElement,
  keepPreviousPageLastLine = false,
): { boxes: ReaderLineBox[]; pageStarts: number[] } {
  const boxes = getCachedReaderLineBoxes(container)
  // 页起点是否重叠属于分页结果的一部分：同一份 DOM，开关切换后不能复用旧
  // pageStarts，因此把开关也拼进 pageStarts 的缓存签名。
  const signature = `${readerLineBoxSignature(container)}|keep-last-line:${keepPreviousPageLastLine ? 1 : 0}`
  const cached = pageStartCaches.get(container)
  if (cached?.signature === signature) return { boxes, pageStarts: cached.pageStarts }

  const pageStarts = buildReaderPageStarts(
    boxes,
    container.clientHeight,
    maxScrollTop(container),
    keepPreviousPageLastLine,
  )
  pageStartCaches.set(container, { signature, pageStarts })
  return { boxes, pageStarts }
}

function getReaderPageStarts(container: HTMLElement, keepPreviousPageLastLine = false): number[] {
  return getReaderPageGeometry(container, keepPreviousPageLastLine).pageStarts
}

/** 章节/字号/图片等改变真实排版后主动丢弃缓存。 */
export function invalidateReaderPageLayoutCache(container: HTMLElement | null | undefined) {
  if (!container) return
  lineBoxCaches.delete(container)
  pageStartCaches.delete(container)
}

/** 在页起点序列上找下一页或上一页；没有下一个页起点时返回 null。 */
export function findReaderPageTarget(
  pageStarts: readonly number[],
  scrollTop: number,
  direction: ReaderPageDirection,
): number | null {
  if (!Number.isFinite(scrollTop)) return null

  if (direction === 'backward') {
    let previous: number | null = null
    for (const start of pageStarts) {
      if (start >= scrollTop - LINE_BOX_EPSILON) break
      previous = start
    }
    return previous
  }

  for (const start of pageStarts) {
    if (start > scrollTop + LINE_BOX_EPSILON) return start
  }
  return null
}

/** 当前视口底部被切断的那一行需要隐藏的高度。0 表示没有半行。 */
export function findReaderPageBottomClip(
  boxes: readonly ReaderLineBox[],
  scrollTop: number,
  viewportHeight: number,
): number {
  if (!Number.isFinite(scrollTop) || !Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return 0
  }
  const viewportBottom = scrollTop + viewportHeight
  for (const box of boxes) {
    if (box.bottom <= viewportBottom + LINE_BOX_EPSILON) continue
    // 这一行从页底之下才开始：完全不可见，往后都不会再有可见行。
    if (box.top >= viewportBottom) break
    // 行首紧贴底边（只露出顶边几个像素）或落在行中间：都按"露出高度"遮掉，
    // 否则页底会闪出下一行的第一道笔画。
    if (box.top >= scrollTop) {
      return Math.max(0, Math.min(viewportHeight, viewportBottom - box.top))
    }
    // 行首已滚出视口顶部：说明这是一个比视口还高的块（图片等），没有
    // "页底半行"的概念，不能整屏遮掉，否则会把正文全部盖住。
    if (box.top < scrollTop - LINE_BOX_EPSILON) return 0
    return Math.max(0, Math.min(viewportHeight, viewportBottom - box.top))
  }
  return 0
}

/** 以指定位置为基准取下一页或上一页的起点；该方向没有更多真实页时返回 null。 */
export function findReaderPageTargetFrom(
  container: HTMLElement,
  fromScrollTop: number,
  direction: ReaderPageDirection,
  keepPreviousPageLastLine = false,
): number | null {
  const target = findReaderPageTarget(
    getReaderPageStarts(container, keepPreviousPageLastLine),
    fromScrollTop,
    direction,
  )
  if (target === null) return null
  return Math.max(0, Math.min(maxScrollTop(container), target))
}

/** 连续阅读的翻页目标：让视口**底部**精确落在某一行行底。
 *
 *  连续阅读是多章拼成的长流，没有固定页高。下一页页顶取「页底第一条没有
 *  完整显示的行」，把这行整行留给下一页；页底余量由裁剪兜住。
 *  `keepPreviousPageLastLine` 为 true 时页顶改为退到上一页最后一条完整行，
 *  与新页首重复一行。只读取当前视口前后一到两屏的行盒，避免全量扫描卡顿。
 */
export function findContinuousPageTarget(
  container: HTMLElement,
  direction: ReaderPageDirection,
  fromScrollTop: number = container.scrollTop,
  keepPreviousPageLastLine = false,
): number | null {
  if (!Number.isFinite(fromScrollTop)) return null
  const maxScrollTopValue = maxScrollTop(container)
  // 向上翻优先回到上一次向下翻真正出发的页顶。章节间隙/段落间距会让行盒
  // 之间出现大段空白，光靠反推可能差一行；历史记录是精确的。
  if (direction === 'backward') {
    const remembered = takeContinuousPageStart(container, fromScrollTop)
    if (remembered !== null) {
      return Math.max(0, Math.min(maxScrollTopValue, remembered))
    }
  }
  // 连续阅读会不断追加/裁剪章节，缓存的 pageStarts 与当前视口位置无关；
  // 这里直接读当前真实行盒，但只取页面前后一屏的范围。
  // fromScrollTop 由调用方传入"上一次命令落到的页起点"：补间还在途中时
  // container.scrollTop 是动画中间值，直接用它会把连按的翻页键吞掉。
  const boxes = readReaderLineBoxes(container, {
    top: fromScrollTop - container.clientHeight * 2,
    bottom: fromScrollTop + container.clientHeight * 2,
  })
  const target = pickContinuousPageTarget(
    boxes,
    fromScrollTop,
    container.clientHeight,
    maxScrollTopValue,
    direction,
    keepPreviousPageLastLine,
  )
  if (direction === 'forward' && target !== null && target > fromScrollTop + LINE_BOX_EPSILON) {
    rememberContinuousPageStart(container, fromScrollTop)
  }
  return target
}

/** 纯函数版：从真实行盒里挑出连续阅读的翻页目标（便于单测）。 */
export function pickContinuousPageTarget(
  boxes: readonly ReaderLineBox[],
  scrollTop: number,
  viewportHeight: number,
  maxScrollTopValue: number,
  direction: ReaderPageDirection,
  keepPreviousPageLastLine = false,
): number | null {
  if (!boxes.length || !Number.isFinite(scrollTop) || !Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return null
  }
  const clamp = (value: number) => Math.max(0, Math.min(maxScrollTopValue, value))

  if (direction === 'forward') {
    // 页顶必须落在行首；页底那行只显示一部分时，把它的整行留给下一页。
    // 取「第一个 bottom 超过页底的行」，而不是「一屏内最后一个行首」：后者
    // 在页底正好落在行间空隙时，会把最后一条**完整可见**的行也搬到下一页，
    // 读者翻过去先看到重复的一行；前者只搬真正没显示完的行。
    const pageBottom = scrollTop + viewportHeight
    let lastVisibleTop: number | null = null
    for (const box of boxes) {
      if (box.top <= scrollTop + LINE_BOX_EPSILON) {
        // 页顶那一行也是上一页的最后一行候选；但只有它从页顶或页顶以下
        // 开始、且完整落在页底以内时才记录，避免把半行/页外行当锚点。
        if (box.bottom <= pageBottom + LINE_BOX_EPSILON && box.top >= scrollTop - LINE_BOX_EPSILON) {
          lastVisibleTop = box.top
        }
        continue
      }
      if (box.bottom <= pageBottom + LINE_BOX_EPSILON) {
        lastVisibleTop = box.top
        continue
      }

      // 这里就是页底切断的第一行。保留末行时，页首退到它前面那条完整行；
      // 如果前面没有可用的行首，或退回去会原地踏步，则维持原来的切行起点。
      if (keepPreviousPageLastLine
        && lastVisibleTop !== null
        && lastVisibleTop > scrollTop + LINE_BOX_EPSILON) {
        return clamp(lastVisibleTop)
      }
      return clamp(box.top)
    }
    return null
  }

  // 向上：这是没有页起点历史时的兜底反推。
  // forward 的下一页页顶 T 是「上一页起点 L 之后第一个 bottom 超过页底的行」，
  // 所以反向的 L 必须满足 L + 一屏 ≥ T 之前那一行的 bottom。取第一个
  // ≥ (上一行 bottom - 一屏) 的行首；不能取「最后一个 ≤ 理想位置」的行首，
  // 后者会多退一行，页底那行又被裁掉，表现为往返一次丢一行。
  if (scrollTop <= 0) return 0
  let previous: ReaderLineBox | null = null
  for (const box of boxes) {
    if (box.top >= scrollTop - LINE_BOX_EPSILON) break
    previous = box
  }
  if (!previous) return 0
  const ideal = previous.bottom - viewportHeight - LINE_BOX_EPSILON
  // 上一页会落在正文最顶部（例如第一页从 0 开始）：直接回 0，
  // 不要退到第一行行首，否则第一页顶部的留白会被吃掉。
  if (ideal <= 0) return 0
  let fallback: number | null = null
  for (const box of boxes) {
    if (box.top >= scrollTop - LINE_BOX_EPSILON) break
    fallback = box.top
    if (box.top >= ideal) return clamp(box.top)
  }
  // 一屏范围内没有行首（超高图片等）：回落到最近的一个行首，避免原地不动。
  if (fallback !== null) return clamp(fallback)
  return 0
}

/** 连续阅读一次「向下翻」经过的页起点，向上翻时按后进先出精确回退。
 *  只靠行盒反推 backward 会在章节间隙、段落间距等行盒稀疏的地方差一行；
 *  历史记录的是每次命令真正出发的页顶，回退时直接取它，不再重新推算。 */
const CONTINUOUS_PAGE_HISTORY_LIMIT = 200
const continuousPageHistories = new WeakMap<HTMLElement, number[]>()

/** 记下一次向下翻页的出发页顶。 */
export function rememberContinuousPageStart(container: HTMLElement, scrollTop: number) {
  if (!Number.isFinite(scrollTop) || scrollTop < 0) return
  const history = continuousPageHistories.get(container) ?? []
  const last = history[history.length - 1]
  // 连按补间时出发页顶可能因取整差零点几像素，不重复压栈。
  if (last !== undefined && Math.abs(last - scrollTop) <= LINE_BOX_EPSILON) return
  history.push(scrollTop)
  if (history.length > CONTINUOUS_PAGE_HISTORY_LIMIT) {
    history.splice(0, history.length - CONTINUOUS_PAGE_HISTORY_LIMIT)
  }
  continuousPageHistories.set(container, history)
}

/** 取上一次向下翻页的出发页顶；没有可用历史时返回 null，交给行盒反推。 */
export function takeContinuousPageStart(
  container: HTMLElement,
  currentScrollTop: number,
): number | null {
  if (!Number.isFinite(currentScrollTop)) return null
  const history = continuousPageHistories.get(container)
  if (!history?.length) return null
  // 补间被取消、位置被手动滚走后，栈顶可能等于或高于当前位置；
  // 这些记录已经无效，先丢掉再取真正的上一页。
  while (history.length && history[history.length - 1] >= currentScrollTop - LINE_BOX_EPSILON) {
    history.pop()
  }
  return history.pop() ?? null
}

/** 删除上方章节后，页起点历史里的绝对坐标要整体上移；落在被删章节里的
 *  记录（移位后为负数）直接丢弃，保留章节的历史继续用于精确回退。 */
export function shiftContinuousPageHistory(
  container: HTMLElement | null | undefined,
  delta: number,
) {
  if (!container || !Number.isFinite(delta) || delta === 0) return
  const history = continuousPageHistories.get(container)
  if (!history?.length) return
  const shifted = history
    .map((top) => top + delta)
    .filter((top) => top >= 0)
  continuousPageHistories.set(container, shifted)
}

/** 手动滚动/跳章/排版变化后，旧页起点不再可信。 */
export function clearContinuousPageHistory(container: HTMLElement | null | undefined) {
  if (container) continuousPageHistories.delete(container)
}

/** 当前补间尚未结束时的目标位置；没有进行中的翻页返回 null。 */
export function getPageScrollAnimationTarget(container: HTMLElement): number | null {
  return animationTargets.get(container) ?? null
}

/** 该容器上是否有正在进行的翻页补间。 */
export function isPageScrollAnimating(container: HTMLElement | null | undefined): boolean {
  return Boolean(container && animationFrames.has(container))
}

/** 当前可视页底为了保住整行需要裁掉的高度。 */
export function getReaderPageBottomClip(container: HTMLElement): number {
  return getReaderPageBottomClipAt(container, container.scrollTop)
}

/** 指定滚动位置下的页底裁剪高度。
 *
 *  翻页补间在动画开始前用它按**目标位置**算一次，动画过程中不再逐帧改
 *  容器上的 clip-path：那条裁剪每改一次都会让整屏正文重绘一遍，是上下翻页
 *  掉帧的主要来源。按目标位置一次算好，补间期间裁剪框保持不变，落页时
 *  正好是最终位置该有的值。 */
export function getReaderPageBottomClipAt(container: HTMLElement, scrollTop: number): number {
  // 连续阅读会同时挂很多章，仍按视口窗口实时取，避免整份已加载内容全扫。
  // 非连续模式只有当前章：行盒是内容坐标、与 scrollTop 无关，直接用按布局
  // 签名缓存的结果。`getReaderPageBottomClip` 会在滚动和翻页补间的每一帧被
  // 调用，不能每帧重新 TreeWalker + getClientRects。
  const continuous = container.querySelector('.continuous-chapter')
  const boxes = continuous
    ? readReaderLineBoxes(container, {
        top: scrollTop - container.clientHeight,
        bottom: scrollTop + container.clientHeight * 1.5,
      }, 0)
    : getCachedReaderLineBoxes(container)
  return findReaderPageBottomClip(
    boxes,
    scrollTop,
    container.clientHeight,
  )
}

/** 取消该容器上尚未结束的翻页动画。 */
export function cancelPageScrollAnimation(container: HTMLElement | undefined | null) {
  if (!container) return
  animationTargets.delete(container)
  const frame = animationFrames.get(container)
  if (frame == null) return
  cancelAnimationFrame(frame)
  animationFrames.delete(container)
}

function easeOutCubic(progress: number) {
  const inverted = 1 - progress
  return 1 - inverted * inverted * inverted
}

function maxScrollTop(container: HTMLElement) {
  return Math.max(0, container.scrollHeight - container.clientHeight)
}

/** 把容器平滑滚动到指定位置；duration <= 0 时立即到位。 */
export function animatePageScrollTo(
  container: HTMLElement,
  targetTop: number,
  duration: number,
  onComplete?: () => void,
  onFrame?: () => void,
  chainFromCurrent = false,
) {
  if (chainFromCurrent) {
    // 连续翻页：从当前动画位置接着改道到更远的目标，位移连续，连按连翻。
    // 必须停掉上一段补间的帧句柄，否则它下一帧仍会写回旧目标。
    const frame = animationFrames.get(container)
    if (frame != null) cancelAnimationFrame(frame)
    animationFrames.delete(container)
    animationTargets.delete(container)
  } else {
    cancelPageScrollAnimation(container)
  }

  if (!Number.isFinite(targetTop)) return
  const target = Math.max(0, Math.min(maxScrollTop(container), targetTop))
  const start = container.scrollTop
  const delta = target - start
  if (delta === 0) {
    animationTargets.delete(container)
    onFrame?.()
    onComplete?.()
    return
  }

  const ms = normalizePageAnimationDuration(duration)
  if (ms <= 0) {
    container.scrollTop = target
    animationTargets.delete(container)
    onFrame?.()
    onComplete?.()
    return
  }

  animationTargets.set(container, target)
  const startTime = performance.now()
  // 记录本补间最后一次写入的值。每帧先比对实际位置：连续阅读插入/删除章节后
  // 会用 offsetTop 差值校正 scrollTop，位置恢复也会直接赋值。原生平滑滚动会被
  // 这类程序化滚动取代，而 rAF 补间不会——不主动让位就会把校正覆盖掉。
  let lastWritten = start
  const step = (now: number) => {
    // 容差 1.5px: 浏览器会把 scrollTop 取整/按 DPR 量化, 小于一帧位移的差异
    // 不能当成外部改动。
    if (Math.abs(container.scrollTop - lastWritten) > 1.5) {
      animationFrames.delete(container)
      animationTargets.delete(container)
      return
    }
    const progress = Math.min(1, (now - startTime) / ms)
    const next = start + delta * easeOutCubic(progress)
    container.scrollTop = next
    lastWritten = container.scrollTop
    // 裁切值必须与滚动位置在同一帧更新。若等补间结束后的 Vue 渲染再算，
    // 最后一帧已经露出新页页底，下一帧才裁掉，看起来就是"半行闪一下"。
    onFrame?.()
    if (progress < 1) {
      animationFrames.set(container, requestAnimationFrame(step))
    } else {
      animationFrames.delete(container)
      animationTargets.delete(container)
      onComplete?.()
    }
  }
  animationFrames.set(container, requestAnimationFrame(step))
}

/** 把容器平滑滚动一段距离；duration <= 0 时立即到位。 */
export function animatePageScrollBy(
  container: HTMLElement,
  delta: number,
  duration: number,
) {
  if (!Number.isFinite(delta) || delta === 0) {
    cancelPageScrollAnimation(container)
    return
  }
  animatePageScrollTo(container, container.scrollTop + delta, duration)
}
