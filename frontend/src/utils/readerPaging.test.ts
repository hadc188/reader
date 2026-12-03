import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  READER_PAGE_ANIMATION_MAX_MS,
  animatePageScrollBy,
  animatePageScrollTo,
  buildReaderPageStarts,
  cancelPageScrollAnimation,
  clearContinuousPageHistory,
  dedupeReaderLineBoxes,
  findReaderPageBottomClip,
  findReaderPageTarget,
  pickContinuousPageTarget,
  getPageScrollAnimationTarget,
  getReaderPageStep,
  normalizePageAnimationDuration,
  rememberContinuousPageStart,
  shiftContinuousPageHistory,
  takeContinuousPageStart,
} from './readerPaging'

function createContainer(options: { scrollHeight: number; clientHeight: number; scrollTop?: number }) {
  return {
    scrollTop: options.scrollTop ?? 0,
    scrollHeight: options.scrollHeight,
    clientHeight: options.clientHeight,
  } as unknown as HTMLElement
}

/** 受控的 requestAnimationFrame：帧由测试显式推进，补间过程可逐步断言。 */
function installFrameDriver() {
  let nextHandle = 1
  const pending = new Map<number, FrameRequestCallback>()
  let now = 0

  vi.stubGlobal('performance', { now: () => now })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const handle = nextHandle
    nextHandle += 1
    pending.set(handle, callback)
    return handle
  })
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
    pending.delete(handle)
  })

  return {
    /** 推进到指定时刻并执行当前待处理的帧回调。 */
    advance(ms: number) {
      now += ms
      const callbacks = Array.from(pending.entries())
      pending.clear()
      callbacks.forEach(([, callback]) => callback(now))
    },
    pendingCount: () => pending.size,
  }
}

describe('normalizePageAnimationDuration', () => {
  it('treats zero and negative durations as animation off', () => {
    expect(normalizePageAnimationDuration(0)).toBe(0)
    expect(normalizePageAnimationDuration(-100)).toBe(0)
  })

  it('falls back to off for non-finite input', () => {
    expect(normalizePageAnimationDuration(Number.NaN)).toBe(0)
    expect(normalizePageAnimationDuration(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('keeps normal durations and clamps oversized ones', () => {
    expect(normalizePageAnimationDuration(300)).toBe(300)
    expect(normalizePageAnimationDuration(5000)).toBe(READER_PAGE_ANIMATION_MAX_MS)
  })
})

describe('getReaderPageStep', () => {
  it('snaps the step to whole lines so the next page starts at a line boundary', () => {
    // 900 / 32.4 = 27.7 行 → 27 行整
    expect(getReaderPageStep(900, 32.4)).toBe(Math.floor(27 * 32.4))
    expect(getReaderPageStep(900, 32.4)).toBeLessThan(900)
  })

  it('never scrolls less than one line and stays positive', () => {
    expect(getReaderPageStep(900, 900)).toBe(900)
    expect(getReaderPageStep(900, 1200)).toBe(900)
    expect(getReaderPageStep(900, 32)).toBeGreaterThan(0)
  })

  it('falls back to a near-full viewport when the line height is unknown', () => {
    expect(getReaderPageStep(1000, 0)).toBe(900)
    expect(getReaderPageStep(1000, Number.NaN)).toBe(900)
  })

  it('returns zero for a degenerate viewport instead of scrolling backwards', () => {
    expect(getReaderPageStep(0, 32)).toBe(0)
    expect(getReaderPageStep(Number.NaN, 32)).toBe(0)
  })
})

describe('dedupeReaderLineBoxes', () => {
  it('merges inline fragments on the same line and keeps separate lines', () => {
    const boxes = dedupeReaderLineBoxes([
      { top: 100, bottom: 124 },
      { top: 100.2, bottom: 123.8 },
      { top: 132.4, bottom: 156.4 },
    ])

    expect(boxes).toEqual([
      { top: 100, bottom: 124 },
      { top: 132.4, bottom: 156.4 },
    ])
  })

  it('drops degenerate and non-finite boxes', () => {
    expect(dedupeReaderLineBoxes([
      { top: 10, bottom: 10 },
      { top: Number.NaN, bottom: 20 },
      { top: 30, bottom: 50 },
    ])).toEqual([{ top: 30, bottom: 50 }])
  })
})

describe('findReaderPageTarget', () => {
  const pageStarts = [0, 310, 620, 930]

  it('moves forward to the next page start', () => {
    expect(findReaderPageTarget(pageStarts, 0, 'forward')).toBe(310)
  })

  it('moves backward to the previous page start, so paging is reversible', () => {
    expect(findReaderPageTarget(pageStarts, 620, 'backward')).toBe(310)
  })

  it('returns the nearest page start when the current offset is not exact', () => {
    expect(findReaderPageTarget(pageStarts, 622, 'forward')).toBe(930)
    expect(findReaderPageTarget(pageStarts, 622, 'backward')).toBe(620)
  })

  it('returns null at the last page and null before the first page start', () => {
    expect(findReaderPageTarget(pageStarts, 930, 'forward')).toBeNull()
    expect(findReaderPageTarget(pageStarts, 0, 'backward')).toBeNull()
  })
})

describe('buildReaderPageStarts', () => {
  const boxes = [
    { top: 84, bottom: 108 },
    { top: 116.4, bottom: 140.4 },
    { top: 148.8, bottom: 172.8 },
    { top: 181.2, bottom: 205.2 },
    { top: 310, bottom: 334 },
    { top: 342.4, bottom: 366.4 },
  ]

  it('starts each page at the first line cut by the previous viewport', () => {
    expect(buildReaderPageStarts(boxes, 100, 500)).toEqual([0, 84, 181.2, 310, 500])
  })

  it('starts the next page at the previous page last line when keep-last-line is on', () => {
    // 第二页从 84 开始，页底 184：前三条完整可见，181.2 被切断，所以下一
    // 页顶从 148.8（上一页最后一条完整行）开始；后续页继续按这个规则推进。
    const starts = buildReaderPageStarts(boxes, 100, 500, true)
    expect(starts).toEqual([0, 84, 148.8, 181.2, 310, 500])
    // 向上翻也按同一序列回退，不能再按旧的非重叠分页反推。
    expect(findReaderPageTarget(starts, 181.2, 'backward')).toBeCloseTo(148.8)
  })

  it('never goes backwards and always ends at the last scroll position', () => {
    const starts = buildReaderPageStarts(boxes, 100, 500)
    expect(starts[0]).toBe(0)
    expect(starts[starts.length - 1]).toBe(500)
    for (let index = 1; index < starts.length; index += 1) {
      expect(starts[index]).toBeGreaterThan(starts[index - 1])
    }
  })
})

describe('findReaderPageBottomClip', () => {
  const boxes = [
    { top: 84, bottom: 108 },
    { top: 116.4, bottom: 140.4 },
    { top: 148.8, bottom: 172.8 },
    { top: 181.2, bottom: 205.2 },
  ]

  it('advances almost a screen and lands the viewport bottom on a line bottom', () => {
    // 视口 0-100：第一行(84-108)被页底切断，下一页从它的行首 84 开始（页顶对齐行首）。
    expect(pickContinuousPageTarget(boxes, 0, 100, 5000, 'forward')).toBeCloseTo(84)
  })

  it('moves backward almost a screen and lands on a line bottom', () => {
    // 当前 300，理想落点 200；候选需 ≥200 且 <300，无满足者，回落到最近的下一个行底。
    const value = pickContinuousPageTarget(boxes, 300, 100, 5000, 'backward')
    expect(value).not.toBeNull()
    expect(value as number).toBeLessThan(300)
  })

  it('returns to the exact page top after forward then backward, without drifting a line', () => {
    // 行首 70、100、130…；页 1 从 100 开始，视口 310，向前落在 400（页高 300 < 310）。
    // 旧实现向上取「最后一个 ≤ 理想位置」的行首，会退到 70；页底半行被裁掉后，
    // 读者回头就少一行。这里要求往返多次仍回到 100。
    const lines = Array.from({ length: 30 }, (_, i) => ({
      top: 70 + i * 30,
      bottom: 70 + i * 30 + 24,
    }))
    let pageTop = 100
    for (let i = 0; i < 6; i += 1) {
      const next = pickContinuousPageTarget(lines, pageTop, 310, 8000, 'forward')
      expect(next).not.toBeNull()
      const back = pickContinuousPageTarget(lines, next as number, 310, 8000, 'backward')
      expect(back).toBeCloseTo(pageTop)
      pageTop = back as number
    }
  })

  it('does not repeat the fully visible last line at the top of the next page', () => {
    // 视口底 426：行 400(400-424) 完整可见，下一行 430 在视口外。
    // forward 必须落在 430，不能把已经完整看过的 400 再当下一页页顶；
    // backward 回到 100，页 1 的最后一行不会变。
    const lines = Array.from({ length: 30 }, (_, i) => ({
      top: 70 + i * 30,
      bottom: 70 + i * 30 + 24,
    }))
    const next = pickContinuousPageTarget(lines, 100, 326, 8000, 'forward')
    expect(next).toBeCloseTo(430)
    expect(pickContinuousPageTarget(lines, next as number, 326, 8000, 'backward')).toBeCloseTo(100)
  })

  it('repeats the previous page last line when keep-last-line is on', () => {
    // 同一个视口：400 是上一页最后一条完整可见行，开启开关后下一页从 400
    // 开始，与上一页末尾重复一行；不开启时仍从 430 开始。
    const lines = Array.from({ length: 30 }, (_, i) => ({
      top: 70 + i * 30,
      bottom: 70 + i * 30 + 24,
    }))
    expect(pickContinuousPageTarget(lines, 100, 326, 8000, 'forward', true)).toBeCloseTo(400)
    expect(pickContinuousPageTarget(lines, 100, 326, 8000, 'forward', false)).toBeCloseTo(430)
  })

  it('falls back to the cut line when there is no previous line to repeat', () => {
    const lines = [
      { top: 10, bottom: 34 },
      { top: 40, bottom: 64 },
    ]
    // 第一页从 0 开始，第一条行首在 10，页底 20 已经进入这一行；没有
    // 上一页可重复的行，仍从被切断的这一行开始。
    expect(pickContinuousPageTarget(lines, 0, 20, 8000, 'forward', true)).toBeCloseTo(10)
  })

  it('returns to the content top instead of the first line start when paging back from page one', () => {
    // 第一页从 0 开始，顶部有正文留白；向上翻页回 0，不能跳到第一行行首 70。
    const lines = Array.from({ length: 30 }, (_, i) => ({
      top: 70 + i * 30,
      bottom: 70 + i * 30 + 24,
    }))
    const next = pickContinuousPageTarget(lines, 0, 310, 8000, 'forward')
    expect(next).toBeCloseTo(310)
    expect(pickContinuousPageTarget(lines, next as number, 310, 8000, 'backward')).toBe(0)
  })

  it('returns null when every line fits within one screen', () => {
    // 视口 1000 已覆盖全部行：没有下一页，交给调用方跨章。
    expect(pickContinuousPageTarget(boxes, 0, 1000, 5000, 'forward')).toBeNull()
  })

  it('returns the visible height of the line cut by the viewport bottom', () => {
    expect(findReaderPageBottomClip(boxes, 0, 100)).toBe(16)
  })

  it('does not clip when the viewport bottom falls in a line gap', () => {
    expect(findReaderPageBottomClip(boxes, 0, 112)).toBe(0)
  })

  it('recomputes the clip after the page lands on a line boundary', () => {
    expect(findReaderPageBottomClip(boxes, 84, 100)).toBeCloseTo(2.8)
  })

  it('clips the line whose top is flush with the viewport bottom', () => {
    // 行首正好压在页底：向上翻页时最容易漏掉这一行，表现为"闪出下一行"。
    const flush = [
      { top: 84, bottom: 108 },
      { top: 140, bottom: 164 },
    ]
    expect(findReaderPageBottomClip(flush, 0, 140)).toBeCloseTo(0)
    expect(findReaderPageBottomClip(flush, 0, 148)).toBeCloseTo(8)
  })

  it('ignores lines that start below the viewport', () => {
    const boxes = [{ top: 84, bottom: 108 }, { top: 200, bottom: 224 }]
    expect(findReaderPageBottomClip(boxes, 0, 150)).toBe(0)
  })
})

describe('continuous page history', () => {
  it('returns the exact page tops in reverse order after forward turns', () => {
    const container = createContainer({ scrollHeight: 9000, clientHeight: 900 })
    rememberContinuousPageStart(container, 100)
    rememberContinuousPageStart(container, 430)

    expect(takeContinuousPageStart(container, 760)).toBe(430)
    expect(takeContinuousPageStart(container, 430)).toBe(100)
    expect(takeContinuousPageStart(container, 100)).toBeNull()
  })

  it('drops stale entries at or after the current position', () => {
    const container = createContainer({ scrollHeight: 9000, clientHeight: 900 })
    rememberContinuousPageStart(container, 100)
    rememberContinuousPageStart(container, 430)

    // 补间被取消、位置退回 430 时，栈顶 430 已不是"上一页"，应丢掉并回到 100。
    expect(takeContinuousPageStart(container, 430)).toBe(100)
    expect(takeContinuousPageStart(container, 100)).toBeNull()
  })

  it('does not push the same page top twice within the line tolerance', () => {
    const container = createContainer({ scrollHeight: 9000, clientHeight: 900 })
    rememberContinuousPageStart(container, 100)
    rememberContinuousPageStart(container, 100.4)

    expect(takeContinuousPageStart(container, 760)).toBe(100)
  })

  it('shifts page tops up after chapters above the viewport are pruned', () => {
    const container = createContainer({ scrollHeight: 9000, clientHeight: 900 })
    rememberContinuousPageStart(container, 100)
    rememberContinuousPageStart(container, 430)

    // 上方删掉了 200px：属于已删章节的 100 被丢弃，430 变成 230。
    shiftContinuousPageHistory(container, -200)

    expect(takeContinuousPageStart(container, 760)).toBe(230)
    expect(takeContinuousPageStart(container, 230)).toBeNull()
  })

  it('can be cleared when the reader scrolls away or jumps chapters', () => {
    const container = createContainer({ scrollHeight: 9000, clientHeight: 900 })
    rememberContinuousPageStart(container, 100)
    clearContinuousPageHistory(container)

    expect(takeContinuousPageStart(container, 760)).toBeNull()
  })
})

describe('animatePageScrollTo', () => {
  let frames: ReturnType<typeof installFrameDriver>

  beforeEach(() => {
    frames = installFrameDriver()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('jumps straight to the target when the animation is off', () => {
    const container = createContainer({ scrollHeight: 3000, clientHeight: 900 })

    animatePageScrollTo(container, 874, 0)

    expect(container.scrollTop).toBe(874)
    expect(frames.pendingCount()).toBe(0)
  })

  it('eases towards the target over the configured duration', () => {
    const container = createContainer({ scrollHeight: 3000, clientHeight: 900 })

    animatePageScrollTo(container, 900, 300)
    frames.advance(150)
    const midway = container.scrollTop
    expect(midway).toBeGreaterThan(0)
    expect(midway).toBeLessThan(900)

    frames.advance(150)
    expect(container.scrollTop).toBe(900)
    expect(frames.pendingCount()).toBe(0)
  })

  it('clamps the target to the scrollable range', () => {
    const container = createContainer({ scrollHeight: 2000, clientHeight: 900 })

    animatePageScrollTo(container, 99999, 0)

    expect(container.scrollTop).toBe(1100)
  })

  it('cancels the running animation before starting the next one', () => {
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })

    animatePageScrollTo(container, 900, 300)
    frames.advance(150)
    animatePageScrollTo(container, 1800, 300)
    frames.advance(300)

    expect(container.scrollTop).toBe(1800)
    expect(frames.pendingCount()).toBe(0)
  })

  it('stops moving once cancelled', () => {
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })

    animatePageScrollTo(container, 900, 300)
    frames.advance(150)
    const stopped = container.scrollTop
    cancelPageScrollAnimation(container)
    frames.advance(1000)

    expect(container.scrollTop).toBe(stopped)
  })

  it('yields when something else moves the container', () => {
    // 连续阅读插入上一章后会用 offsetTop 差值校正 scrollTop; 位置恢复也会直接
    // 赋值。补间必须让位, 否则下一帧就把校正覆盖掉。
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })

    animatePageScrollTo(container, 900, 300)
    frames.advance(150)
    container.scrollTop = 4321
    frames.advance(16)

    expect(container.scrollTop).toBe(4321)
    expect(frames.pendingCount()).toBe(0)
  })

  it('tolerates sub-pixel rounding of its own writes', () => {
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })

    animatePageScrollTo(container, 900, 300)
    frames.advance(150)
    // 浏览器按 DPR 量化 scrollTop, 不能被误判成外部改动。
    container.scrollTop = Math.round(container.scrollTop) + 1
    frames.advance(150)

    expect(container.scrollTop).toBe(900)
  })

  it('ignores a non-finite target instead of writing NaN into scrollTop', () => {
    const container = createContainer({ scrollHeight: 3000, clientHeight: 900, scrollTop: 120 })

    animatePageScrollTo(container, Number.NaN, 300)

    expect(container.scrollTop).toBe(120)
    expect(frames.pendingCount()).toBe(0)
  })

  it('calls the completion callback once after the page lands', () => {
    const container = createContainer({ scrollHeight: 3000, clientHeight: 900 })
    const onComplete = vi.fn()

    animatePageScrollTo(container, 900, 300, onComplete)
    expect(onComplete).not.toHaveBeenCalled()

    frames.advance(300)
    expect(container.scrollTop).toBe(900)
    expect(onComplete).toHaveBeenCalledTimes(1)

    frames.advance(300)
    expect(onComplete).toHaveBeenCalledTimes(1)
  })

  it('exposes the pending target so rapid key presses queue from the promised end', () => {
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })

    animatePageScrollTo(container, 900, 300)
    expect(getPageScrollAnimationTarget(container)).toBe(900)

    frames.advance(150)
    expect(getPageScrollAnimationTarget(container)).toBe(900)

    frames.advance(150)
    expect(getPageScrollAnimationTarget(container)).toBeNull()
  })

  it('does not expose a stale target after the animation is cancelled', () => {
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })

    animatePageScrollTo(container, 900, 300)
    cancelPageScrollAnimation(container)

    expect(getPageScrollAnimationTarget(container)).toBeNull()
  })

  it('runs the frame callback while scrolling, so the clip never lags a frame behind', () => {
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })
    const onFrame = vi.fn()
    const seen: number[] = []
    onFrame.mockImplementation(() => seen.push(container.scrollTop))

    animatePageScrollTo(container, 900, 300, undefined, onFrame)
    frames.advance(150)
    frames.advance(150)

    expect(seen.length).toBe(2)
    expect(seen[seen.length - 1]).toBe(900)
  })

  it('runs the frame callback immediately when the animation is off', () => {
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })
    const onFrame = vi.fn()

    animatePageScrollTo(container, 900, 0, undefined, onFrame)

    expect(onFrame).toHaveBeenCalledTimes(1)
  })

  it('chains rapid page turns from the current position instead of restarting from scratch', () => {
    const container = createContainer({ scrollHeight: 5000, clientHeight: 900 })

    animatePageScrollTo(container, 900, 300)
    frames.advance(150)
    const midway = container.scrollTop
    expect(midway).toBeGreaterThan(0)
    expect(midway).toBeLessThan(900)

    // 第二次翻页从当前动画位置直接改道去 1800，不能先跳回起点。
    animatePageScrollTo(container, 1800, 300, undefined, undefined, true)
    expect(container.scrollTop).toBe(midway)

    frames.advance(300)
    expect(container.scrollTop).toBe(1800)
    expect(frames.pendingCount()).toBe(0)
  })
})

describe('animatePageScrollBy', () => {
  beforeEach(() => {
    installFrameDriver()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('moves by the delta relative to the current position', () => {
    const container = createContainer({ scrollHeight: 3000, clientHeight: 900, scrollTop: 200 })

    animatePageScrollBy(container, 800, 0)

    expect(container.scrollTop).toBe(1000)
  })

  it('ignores a zero or non-finite delta', () => {
    const container = createContainer({ scrollHeight: 3000, clientHeight: 900, scrollTop: 200 })

    animatePageScrollBy(container, 0, 300)
    animatePageScrollBy(container, Number.NaN, 300)

    expect(container.scrollTop).toBe(200)
  })
})
