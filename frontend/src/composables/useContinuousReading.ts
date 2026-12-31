import { nextTick, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { useReaderStore } from '../stores/reader'
import { clearContinuousPageHistory, isPageScrollAnimating, shiftContinuousPageHistory } from '../utils/readerPaging'

type ReaderStore = ReturnType<typeof useReaderStore>

/** 「正在加载下一章…」的延迟显示时长: 短到不显得迟钝, 长到足以让命中预载的
 *  微任务路径在提示渲染出来之前就结束。 */
const CONTINUOUS_LOADING_INDICATOR_DELAY_MS = 150

/**
 * 连续阅读只保留当前视口附近的一段窗口，不再把所有读过的章节一直挂到 DOM 上。
 * 前方留 2 章回看缓冲；后方只留两屏内可见章节和紧邻下一章，更远的下游在滚到
 * 附近时按需加载。这样 DOM、正文 HTML 字符串和内存占用都有上界。
 */
const CONTINUOUS_KEEP_PREVIOUS_CHAPTERS = 2
/** 章节切换后等滚动/翻页动画稍微稳定再裁，避免和用户的滚动争夺 scrollTop。 */
const CONTINUOUS_PRUNE_DELAY_MS = 200
/** 翻页补间/章节加载还没结束时，延后重试裁剪。 */
const CONTINUOUS_PRUNE_RETRY_MS = 300

export interface ContinuousChapterItem {
  index: number
  title: string
  content: string
  html: string
  /**
   * 卷标题章（`第一卷` 之类）。正文天然为空，连续阅读里只渲染居中的标题块，
   * 不画正文区也不占滚动高度 —— 否则用户会看到一个"空章节"卡在章节之间
   * （issue #33 截图里的重复标题就是这么来的：标题渲染一次，空正文区又把
   * 同一行带出来）。
   */
  isVolume: boolean
  isStructuralVolume: boolean
}

export function useContinuousReading(
  store: ReaderStore,
  renderChapterHtml: (rawText: string) => string,
  isContinuousMode: ComputedRef<boolean>,
  hideReadChaptersMode: ComputedRef<boolean>,
  scrollContainerRef: Ref<HTMLElement | undefined>,
) {
  const continuousChapters = ref<ContinuousChapterItem[]>([])
  const continuousLoadingNext = ref(false)
  const continuousLoadingPrev = ref(false)
  const suppressContinuousSync = ref(false)
  const previousAutoLoadArmed = ref(false)
  let continuousStateSyncTimer: number | null = null
  let continuousGeneration = 0
  let continuousPruneTimer: number | null = null
  let continuousPruneRetryTimer: number | null = null
  let continuousPruneInFlight = false
  // 「正在加载下一章…」的延迟显示: 命中预载时取正文只是一个微任务, 提示却会被
  // 渲染出来闪一下 —— 那正是用户眼里"预加载没生效"的观感。真正要等网络时,
  // 延迟远小于一次请求的耗时, 不会让人觉得没反应。
  let continuousNextIndicatorTimer: number | null = null
  // 用独立的布尔量守重入, 而不是 continuousLoadingNext —— 后者现在带 150ms
  // 延迟显示, 不能兼作"正在填充尾部"的同步标志(否则滚动事件会重复进入本函数)。
  let continuousNextInFlight = false

  // 换书/换源（bookUrl 变化）时整表作废：连读列表里每个章节对象的标题、正文
  // 与章节地址都属于上一本书（或上一个书源）。store.content 的 watch 只会就
  // 地改写当前章，紧随其后的预取章节仍会原样显示旧源内容（issue #61：换源后
  // 往下读还是旧源正文）。等新目录就绪后再由 initializeContinuousChapters 重建。
  watch(() => store.book?.bookUrl, () => clearContinuousChapters())

  function showContinuousNextIndicatorSoon() {
    if (continuousLoadingNext.value || continuousNextIndicatorTimer !== null) return
    continuousNextIndicatorTimer = window.setTimeout(() => {
      continuousNextIndicatorTimer = null
      continuousLoadingNext.value = true
    }, CONTINUOUS_LOADING_INDICATOR_DELAY_MS)
  }

  function hideContinuousNextIndicator() {
    if (continuousNextIndicatorTimer !== null) {
      clearTimeout(continuousNextIndicatorTimer)
      continuousNextIndicatorTimer = null
    }
    continuousLoadingNext.value = false
  }

  /** 章节切换/同步状态后安排一次窗口裁剪；连续滚动时也按固定间隔执行，
   *  避免列表在用户暂停前无限增长。 */
  function scheduleContinuousPrune() {
    if (typeof window === 'undefined' || !isContinuousMode.value) return
    if (continuousPruneTimer !== null) return
    continuousPruneTimer = window.setTimeout(() => {
      continuousPruneTimer = null
      void pruneReadChapters(store.currentIndex)
    }, CONTINUOUS_PRUNE_DELAY_MS)
  }

  function scheduleContinuousPruneRetry() {
    if (typeof window === 'undefined') return
    if (continuousPruneRetryTimer !== null) return
    continuousPruneRetryTimer = window.setTimeout(() => {
      continuousPruneRetryTimer = null
      void pruneReadChapters(store.currentIndex)
    }, CONTINUOUS_PRUNE_RETRY_MS)
  }

  async function pruneReadChapters(targetIndex = store.currentIndex) {
    if (!isContinuousMode.value) return
    if (continuousPruneInFlight) {
      scheduleContinuousPruneRetry()
      return
    }
    const container = scrollContainerRef.value
    // 翻页补间进行中改列表会同时改变 scrollHeight 和 scrollTop，补间会被打断；
    // 章节正文还在加载时裁掉边界章节也会让加载结果落空。都延后到稳定后再裁。
    if (isPageScrollAnimating(container) || continuousLoadingPrev.value || continuousNextInFlight) {
      scheduleContinuousPruneRetry()
      return
    }

    // 隐藏已读仍按原语义只保留当前章及之后的章节；普通模式只在视口前留 2 章。
    // 下方按 DOM 可见范围保留（见下），当前视口内的内容绝不会被裁掉。
    const keepFrom = hideReadChaptersMode.value
      ? targetIndex
      : Math.max(0, targetIndex - CONTINUOUS_KEEP_PREVIOUS_CHAPTERS)
    // 目标章还没进入列表（初始化/跳章尚未完成）时不能按它裁剪，否则会把列表裁空。
    if (!continuousChapters.value.some((chapter) => chapter.index === targetIndex)) return

    // 向下不凭 index 硬删：只删「两屏之外、反正还看不见」的下游章节。
    // 这样既不会把当前视口里的内容裁掉，也能在用户一路回看时不让远端
    // 已加载章节永远留在 DOM 里。没有可用 DOM 时保持全部下游（保守）。
    let keepTo = Number.POSITIVE_INFINITY
    if (container && typeof container.querySelectorAll === 'function') {
      const safeBottom = container.scrollTop + container.clientHeight * 2
      // 列表尾部可能刚追加、Vue 还没渲染；用数组索引兜住，避免误删未上屏的新章。
      let lastLoaded = continuousChapters.value[continuousChapters.value.length - 1]?.index ?? targetIndex
      let lastVisible = targetIndex
      for (const section of Array.from(
        container.querySelectorAll<HTMLElement>('.continuous-chapter'),
      )) {
        const index = Number(section.dataset.chapterIndex)
        if (!Number.isFinite(index)) continue
        lastLoaded = Math.max(lastLoaded, index)
        if (section.offsetTop <= safeBottom) lastVisible = Math.max(lastVisible, index)
      }
      // 保留两屏内可见章节 + 紧邻的下一章；更远的下游滚动到附近再按需加载。
      keepTo = Math.min(lastLoaded, Math.max(targetIndex, lastVisible + 1))
    }

    const kept = continuousChapters.value.filter(
      (chapter) => chapter.index >= keepFrom && chapter.index <= keepTo,
    )
    if (kept.length === continuousChapters.value.length) return

    const firstKept = kept[0]
    const removedAbove = (continuousChapters.value[0]?.index ?? keepFrom) < keepFrom
    const anchorSelector = firstKept
      ? `.continuous-chapter[data-chapter-index="${firstKept.index}"]`
      : ''
    const anchorBefore = anchorSelector
      ? (container?.querySelector(anchorSelector) as HTMLElement | null)
      : null
    const previousAnchorOffset = anchorBefore?.offsetTop ?? null
    // 删除上方章节后, 浏览器会先把 scrollTop 限制到新的最大滚动范围。必须
    // 使用裁剪前的值做补偿, 否则被截断后的值与负位移叠加, 会把视口拉回列表开头。
    const previousScrollTop = container?.scrollTop ?? null

    continuousPruneInFlight = true
    const generation = continuousGeneration
    try {
      continuousChapters.value = kept
      await nextTick()
      if (generation !== continuousGeneration || !isContinuousMode.value) return
      if (
        previousAnchorOffset == null
        || previousScrollTop == null
        || !container
        || !anchorSelector
      ) {
        // 没有可用的锚点就无法换算历史坐标，只能作废。
        if (removedAbove) clearContinuousPageHistory(container)
        return
      }
      // overflow-anchor: none disabled native anchoring, so pin the first kept
      // chapter when the read sections above it are pruned. Without this the
      // viewport drops toward the chapter tail and the position restore then
      // visibly scrolls it back to the top.
      const anchor = container.querySelector(anchorSelector) as HTMLElement | null
      if (!anchor) {
        if (removedAbove) clearContinuousPageHistory(container)
        return
      }
      const anchorDelta = anchor.offsetTop - previousAnchorOffset
      if (removedAbove) {
        // 上方章节被删后，保留下来的页起点整体上移；直接清空会让跨章回退
        // 退化成行盒反推，章节间隙里容易差一行，所以能换算就换算。
        shiftContinuousPageHistory(container, anchorDelta)
      }
      if (anchorDelta === 0) return
      container.scrollTo({
        top: Math.max(0, previousScrollTop + anchorDelta),
        behavior: 'instant',
      })
    } finally {
      continuousPruneInFlight = false
    }
  }

  async function buildContinuousChapter(index: number, forceRefresh = false, reportStage = false) {
    const chapter = store.chapters[index]
    if (!chapter) return null
    const chapterContent = await store.fetchChapterContent(index, forceRefresh, reportStage)
    if (chapterContent == null) return null
    return {
      index,
      title: chapter.title,
      content: chapterContent,
      html: renderChapterHtml(chapterContent),
      isVolume: Boolean(chapter.isVolume),
      isStructuralVolume: Boolean(chapter.isStructuralVolume),
    } satisfies ContinuousChapterItem
  }

  function syncContinuousChapterHtml() {
    continuousChapters.value = continuousChapters.value.map((chapter) => ({
      ...chapter,
      html: renderChapterHtml(chapter.content),
    }))
  }

  function getContinuousChapter(index: number) {
    return continuousChapters.value.find((chapter) => chapter.index === index) || null
  }

  function setContinuousActiveChapter(index: number, chapterContent: string, progress: number) {
    suppressContinuousSync.value = true
    store.setActiveChapterState(index, chapterContent, progress)
    store.markChapterAsRead(index)
    void store.persistProgress(index)
    if (continuousStateSyncTimer) {
      clearTimeout(continuousStateSyncTimer)
    }
    continuousStateSyncTimer = window.setTimeout(() => {
      suppressContinuousSync.value = false
    }, 0)
  }

  async function initializeContinuousChapters(
    targetIndex = store.currentIndex,
    smooth = false,
    includePrevious = false,
  ) {
    if (!isContinuousMode.value || !store.chapters[targetIndex]) return

    const generation = ++continuousGeneration
    previousAutoLoadArmed.value = false
    const previousIndex = targetIndex - 1
    // 只让「当前章」上报加载阶段：前后章是并行预取，会互相覆盖界面提示
    const currentPromise = buildContinuousChapter(targetIndex, false, true)
    const previousPromise = includePrevious && !hideReadChaptersMode.value && previousIndex >= 0
      ? Promise.resolve(getContinuousChapter(previousIndex) ?? buildContinuousChapter(previousIndex).catch(() => null))
      : Promise.resolve(null)
    const [current, previous] = await Promise.all([currentPromise, previousPromise])
    if (!current) return
    if (generation !== continuousGeneration || !isContinuousMode.value) return

    continuousChapters.value = previous ? [previous, current] : [current]
    // 打开书/重建当前章节时保留已记录的章节进度(loadBook/loadChapter 设置的
    // 上次阅读位置); 仅主动跳章(includePrevious)落到章节开头。若这里硬编码 0,
    // 会把 durChapterPos 一并清零, 打开书时位置恢复读到清零后的假"服务器进度"。
    setContinuousActiveChapter(
      targetIndex,
      current.content,
      includePrevious ? 0 : store.chapterScrollProgress,
    )

    await nextTick()
    if (generation !== continuousGeneration || !isContinuousMode.value) return
    // 远端进度恢复期间不能把连续阅读视口重新定位到章节开头。
    // 先按已保存的章节进度定位，随后 ReaderView 再按字符位置校正。
    const legadoProgress = store.legadoPositionRestore?.ready
      && store.legadoPositionRestore.index === targetIndex
      ? store.legadoPositionRestore.progress
      : (includePrevious ? 0 : store.chapterScrollProgress)
    scrollToContinuousChapter(targetIndex, smooth, legadoProgress)

    // 向后追加紧邻的下一章, 不按已读状态跳章: 「隐藏已读」只隐藏身后翻过的
    // 章节(pruneReadChapters), 回看后再往下读应逐章推进而不是直接跳到未读章。
    const nextIndex = targetIndex + 1

    void (async () => {
      const next = await buildContinuousChapter(nextIndex).catch(() => null)
      if (!next || generation !== continuousGeneration || !isContinuousMode.value) return
      if (continuousChapters.value.some((chapter) => chapter.index === next.index)) return
      continuousChapters.value = [...continuousChapters.value, next]
      // 列表一变长就接着预载下游 —— 打开书/跳章之后用户往往直接往下读,
      // 等到滚动才预载就已经在等网络了。
      preloadContinuousAhead()
    })()
  }

  async function syncContinuousToStoreState() {
    if (!isContinuousMode.value || suppressContinuousSync.value || store.loading || !store.chapters[store.currentIndex]) return

    scheduleContinuousPrune()
    const current = getContinuousChapter(store.currentIndex)
    if (current) {
      if (current.content !== store.content) {
        current.content = store.content
        current.html = renderChapterHtml(store.content)
      }
      return
    }

    await initializeContinuousChapters(store.currentIndex, false)
  }

  /** 预载「已渲染列表之后」的两章。
   *
   *  必须用**尾部**章节作基准而不是 store.currentIndex: 用户滚到某一章中段时,
   *  列表尾部可能已领先当前章若干章, 按 currentIndex 预载只会重复拉取已经在
   *  DOM 里的章节, 并把真正要用的下一章挤出缓存。
   *
   *  隐藏已读形态下身后章节会被立即裁掉, 因此不预载上一章(forwardOnly)。 */
  function preloadContinuousAhead() {
    if (!store.config.enablePreload) return
    const tail = continuousChapters.value[continuousChapters.value.length - 1]
    if (!tail) return
    // 滚动是高频路径, 用"下游是否已就绪或已在路上"挡重复调用 —— 比记住上次的尾部
    // 索引更准: 预载失败时下游仍未就绪, 下一次滚动就会自然重试, 不会永久卡住。
    const downstream = [tail.index + 1, tail.index + 2]
      .filter((index) => index < store.chapters.length)
    // 已是最后几章: 没有下游可预载
    if (!downstream.length) return
    if (downstream.every((index) => store.isChapterReady(index))) return
    void store.preloadAroundChapter(tail.index, { forwardOnly: hideReadChaptersMode.value })
  }

  async function loadContinuousNext() {
    if (continuousNextInFlight || !continuousChapters.value.length) return
    const generation = continuousGeneration
    continuousNextInFlight = true
    try {
      // A fast scroll can reach the bottom while a chapter is being fetched.
      // Keep filling the tail until the viewport has enough content again;
      // adding a section does not reliably emit another scroll event.
      while (continuousChapters.value.length) {
        const last = continuousChapters.value[continuousChapters.value.length - 1]
        const nextIndex = last.index + 1
        if (nextIndex >= store.chapters.length) break

        // 命中预载(或预载在途)时取正文只是一个微任务, 不亮「正在加载下一章…」;
        // 真要从书源拉取才提示。这样预加载生效时用户完全看不到等待。
        if (store.isChapterReady(nextIndex)) {
          hideContinuousNextIndicator()
        } else {
          showContinuousNextIndicatorSoon()
        }

        const next = await buildContinuousChapter(nextIndex)
        if (generation !== continuousGeneration || !next || getContinuousChapter(next.index)) break
        continuousChapters.value = [...continuousChapters.value, next]
        // 追加一章就顺势预载它后面的两章, 让预载链跟着阅读推进接力,
        // 而不是等下一次滚动事件重新发起。
        preloadContinuousAhead()
        await nextTick()

        const container = scrollContainerRef.value
        const remaining = container
          ? container.scrollHeight - (container.scrollTop + container.clientHeight)
          : Number.POSITIVE_INFINITY
        if (remaining >= 480) break
      }
    } finally {
      continuousNextInFlight = false
      hideContinuousNextIndicator()
    }
  }

  async function loadContinuousPrev() {
    if (hideReadChaptersMode.value) return
    if (continuousLoadingPrev.value || !continuousChapters.value.length) return
    previousAutoLoadArmed.value = false
    const generation = continuousGeneration
    const first = continuousChapters.value[0]
    const prevIndex = first.index - 1
    if (prevIndex < 0) return

    const container = scrollContainerRef.value
    const anchorSelector = `.continuous-chapter[data-chapter-index="${first.index}"]`
    const anchorBefore = container?.querySelector(anchorSelector) as HTMLElement | null
    const previousAnchorOffset = anchorBefore?.offsetTop ?? 0

    continuousLoadingPrev.value = true
    try {
      const prev = await buildContinuousChapter(prevIndex).catch(() => null)
      if (generation !== continuousGeneration || !prev || getContinuousChapter(prev.index)) return

      continuousChapters.value = [prev, ...continuousChapters.value]
      await nextTick()
      if (typeof window !== 'undefined') {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
      }
      if (generation !== continuousGeneration || !isContinuousMode.value) return
      if (container) {
        const anchor = container.querySelector(anchorSelector) as HTMLElement | null
        // The scroll container disables native scroll anchoring, so pin the
        // viewport back to the content the user was reading with an explicit
        // instant jump: how far the anchor moved equals the height inserted
        // above it. Measured off the CURRENT scrollTop so scrolling during the
        // fetch is not fought. instant 也避开「动画时长」补间 —— 这是一次校正,
        // 不是翻页。翻页补间若在运行, 会在下一帧检测到本次赋值并自动让位。
        const anchorDelta = anchor ? anchor.offsetTop - previousAnchorOffset : 0
        container.scrollTo({
          top: Math.max(0, container.scrollTop + anchorDelta),
          behavior: 'instant',
        })
      }
    } finally {
      continuousLoadingPrev.value = false
    }
  }

  async function ensureContinuousChapterLoaded(index: number) {
    if (getContinuousChapter(index)) return
    if (!continuousChapters.value.length) {
      await initializeContinuousChapters(index, false)
      return
    }

    // loadContinuousPrev/Next swallow fetch failures without mutating the
    // list, so stop as soon as an iteration stops making progress.
    while (continuousChapters.value[0] && index < continuousChapters.value[0].index) {
      const firstIndexBefore = continuousChapters.value[0].index
      await loadContinuousPrev()
      if ((continuousChapters.value[0]?.index ?? firstIndexBefore) === firstIndexBefore) break
    }

    while (
      continuousChapters.value[continuousChapters.value.length - 1]
      && index > continuousChapters.value[continuousChapters.value.length - 1].index
    ) {
      const lastIndexBefore = continuousChapters.value[continuousChapters.value.length - 1].index
      await loadContinuousNext()
      if (
        (continuousChapters.value[continuousChapters.value.length - 1]?.index ?? lastIndexBefore)
        === lastIndexBefore
      ) break
    }
  }

  /**
   * `handleScroll` 每个 scroll 事件都要按当前章节定位，原来每次都
   * `querySelectorAll` 扫一遍整棵滚动子树；连续阅读挂 3~5 章时那是几千个
   * 节点，一秒上百次 scroll 事件下来全是白扫。章节列表只在
   * `continuousChapters` 整体替换时变，按这个信号失效即可。
   */
  let continuousSectionsCache: HTMLElement[] | null = null
  watch(continuousChapters, () => {
    continuousSectionsCache = null
  }, { flush: 'post' })

  function getContinuousSections() {
    if (continuousSectionsCache) return continuousSectionsCache
    const container = scrollContainerRef.value
    if (!container) return [] as HTMLElement[]
    continuousSectionsCache = Array.from(
      container.querySelectorAll('.continuous-chapter'),
    ) as HTMLElement[]
    return continuousSectionsCache
  }

  function scrollToContinuousChapter(index: number, smooth = true, progress?: number) {
    const container = scrollContainerRef.value
    if (!container) return
    const section = container.querySelector(`.continuous-chapter[data-chapter-index="${index}"]`) as HTMLElement | null
    if (!section) return
    const targetTop = progress == null
      ? section.offsetTop
      : (() => {
          const nextSection = section.nextElementSibling as HTMLElement | null
          const sectionHeight = Math.max(
            1,
            (nextSection ? nextSection.offsetTop : container.scrollHeight) - section.offsetTop,
          )
          const anchorOffset = container.clientHeight * 0.12
          return Math.max(
            section.offsetTop,
            section.offsetTop + sectionHeight * Math.max(0, Math.min(1, progress)) - anchorOffset,
          )
        })()
    container.scrollTo({
      top: Math.max(0, targetTop),
      // 跳章必须瞬时: 跨过前置章节的动画既慢又没意义。这里的 smooth 分支是
      // 打开书/原地刷新时的定位, 走原生平滑而非「动画时长」补间。
      behavior: smooth ? 'smooth' : 'instant',
    })
  }

  function clearContinuousChapters() {
    continuousGeneration += 1
    previousAutoLoadArmed.value = false
    continuousChapters.value = []
    if (continuousPruneTimer !== null) {
      clearTimeout(continuousPruneTimer)
      continuousPruneTimer = null
    }
    if (continuousPruneRetryTimer !== null) {
      clearTimeout(continuousPruneRetryTimer)
      continuousPruneRetryTimer = null
    }
  }

  function armPreviousAutoLoad() {
    previousAutoLoadArmed.value = true
  }

  function disposeContinuousReading() {
    if (continuousStateSyncTimer) {
      clearTimeout(continuousStateSyncTimer)
      continuousStateSyncTimer = null
    }
    if (continuousNextIndicatorTimer) {
      clearTimeout(continuousNextIndicatorTimer)
      continuousNextIndicatorTimer = null
    }
    if (continuousPruneTimer !== null) {
      clearTimeout(continuousPruneTimer)
      continuousPruneTimer = null
    }
    if (continuousPruneRetryTimer !== null) {
      clearTimeout(continuousPruneRetryTimer)
      continuousPruneRetryTimer = null
    }
  }

  return {
    continuousChapters,
    continuousLoadingNext,
    continuousLoadingPrev,
    previousAutoLoadArmed,
    suppressContinuousSync,
    syncContinuousChapterHtml,
    getContinuousChapter,
    setContinuousActiveChapter,
    initializeContinuousChapters,
    syncContinuousToStoreState,
    loadContinuousNext,
    loadContinuousPrev,
    preloadContinuousAhead,
    armPreviousAutoLoad,
    ensureContinuousChapterLoaded,
    getContinuousSections,
    scrollToContinuousChapter,
    pruneReadChapters,
    scheduleContinuousPrune,
    clearContinuousChapters,
    disposeContinuousReading,
  }
}
