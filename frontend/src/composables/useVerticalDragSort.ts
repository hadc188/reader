import { onBeforeUnmount, ref } from 'vue'
import { moveItemToInsertionSlot } from '../utils/sourceSelection'

export interface VerticalDragSortItem {
  id: string
}

interface DragOrigin {
  pointerId: number
  pointerX: number
  pointerY: number
  startX: number
  startY: number
  scrollTop: number
  grabOffsetX: number
  grabOffsetY: number
  sourceElement: HTMLElement
}

interface ItemRect {
  id: string
  left: number
  top: number
  right: number
  bottom: number
}

interface UseVerticalDragSortOptions {
  items: () => VerticalDragSortItem[]
  disabled: () => boolean
  onPreviewReorder: (orderedIds: string[]) => void
  onReorder: (orderedIds: string[]) => Promise<void> | void
}

const TOUCH_LONG_PRESS_MS = 240
const MOUSE_START_DISTANCE = 6
const EDGE_SCROLL_PX = 48
const MIN_EDGE_SCROLL_SPEED = 55
const MAX_EDGE_SCROLL_SPEED = 360
const MAX_FRAME_MS = 32

/** 手机端式纵向拖拽：实时预览让位，松手后提交。 */
export function useVerticalDragSort(options: UseVerticalDragSortOptions) {
  const containerRef = ref<HTMLElement | null>(null)
  const draggingId = ref('')
  const dragActive = ref(false)

  let origin: DragOrigin | null = null
  let ghostElement: HTMLElement | null = null
  let startRects: ItemRect[] = []
  let currentRects: ItemRect[] = []
  let originalIds: string[] = []
  let lastPreviewIds: string[] = []
  let longPressTimer: number | null = null
  let autoScrollFrame: number | null = null
  let autoScrollDirection = 0
  let autoScrollIntensity = 0
  let autoScrollRemainder = 0
  let lastEdgeScrollTime: number | null = null
  let dropIndex = -1

  function sameIds(left: string[], right: string[]) {
    return left.length === right.length
      && left.every((id, index) => id === right[index])
  }

  function freezeRects() {
    const container = containerRef.value
    if (!container) {
      startRects = []
      currentRects = []
      return
    }
    const rows = [...container.querySelectorAll<HTMLElement>('[data-sort-id]')]
      .map((element) => {
        const rect = element.getBoundingClientRect()
        return {
          id: element.dataset.sortId || '',
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
        }
      })
      .filter((rect) => rect.id)
      .sort((a, b) => a.top - b.top)
    startRects = rows
    currentRects = rows
    originalIds = rows.map((rect) => rect.id)
  }

  function findDropIndex(clientY: number) {
    for (let index = 0; index < currentRects.length; index += 1) {
      const rect = currentRects[index]!
      if (clientY < rect.top + (rect.bottom - rect.top) / 2) return index
    }
    return currentRects.length
  }

  function previewIdsForSlot(slot: number) {
    return moveItemToInsertionSlot(
      originalIds,
      (id) => id,
      draggingId.value,
      slot,
    )
  }

  function createGhost(sourceElement: HTMLElement, size: { width: number; height: number }) {
    const clone = sourceElement.cloneNode(true) as HTMLElement
    clone.classList.add('source-drag-ghost')
    clone.setAttribute('aria-hidden', 'true')
    clone.setAttribute('inert', '')
    clone.removeAttribute('tabindex')
    clone.removeAttribute('data-sort-id')
    clone.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'))
    clone.style.width = `${size.width}px`
    clone.style.height = `${size.height}px`
    clone.style.top = '0'
    clone.style.left = '0'
    document.body.appendChild(clone)
    ghostElement = clone
  }

  function placeGhost() {
    if (!origin || !ghostElement) return
    const width = ghostElement.offsetWidth
    const height = ghostElement.offsetHeight
    const x = Math.max(6, Math.min(
      origin.pointerX - origin.grabOffsetX,
      window.innerWidth - width - 6,
    ))
    const y = Math.max(4, Math.min(
      origin.pointerY - origin.grabOffsetY,
      window.innerHeight - height - 4,
    ))
    ghostElement.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.015)`
  }

  function beginDrag() {
    const container = containerRef.value
    if (!origin || !container) return
    freezeRects()
    const index = currentRects.findIndex((rect) => rect.id === draggingId.value)
    const draggedRect = currentRects[index]
    if (!draggedRect) return
    const sourceElement = [
      ...container.querySelectorAll<HTMLElement>('[data-sort-id]'),
    ].find((element) => element.dataset.sortId === draggingId.value)
    if (!sourceElement) return
    origin.scrollTop = container.scrollTop
    origin.grabOffsetX = origin.startX - draggedRect.left
    origin.grabOffsetY = origin.startY - draggedRect.top
    lastPreviewIds = originalIds
    dropIndex = index
    createGhost(sourceElement, {
      width: draggedRect.right - draggedRect.left,
      height: draggedRect.bottom - draggedRect.top,
    })
    dragActive.value = true
    updateDrop(origin.pointerY)
    placeGhost()
  }

  function clearTimers() {
    if (longPressTimer !== null) {
      window.clearTimeout(longPressTimer)
      longPressTimer = null
    }
    if (autoScrollFrame !== null) {
      window.cancelAnimationFrame(autoScrollFrame)
      autoScrollFrame = null
    }
    autoScrollDirection = 0
    autoScrollIntensity = 0
    autoScrollRemainder = 0
    lastEdgeScrollTime = null
  }

  function resetDrag() {
    clearTimers()
    ghostElement?.remove()
    ghostElement = null
    origin = null
    draggingId.value = ''
    dragActive.value = false
    startRects = []
    currentRects = []
    originalIds = []
    lastPreviewIds = []
    dropIndex = -1
  }

  function edgeScroll(timestamp: number) {
    const container = containerRef.value
    if (!container || !dragActive.value || !autoScrollDirection) {
      autoScrollFrame = null
      autoScrollIntensity = 0
      lastEdgeScrollTime = null
      return
    }
    const elapsed = lastEdgeScrollTime === null
      ? 16.67
      : Math.min(Math.max(timestamp - lastEdgeScrollTime, 0), MAX_FRAME_MS)
    lastEdgeScrollTime = timestamp
    const speed = MIN_EDGE_SCROLL_SPEED
      + (MAX_EDGE_SCROLL_SPEED - MIN_EDGE_SCROLL_SPEED) * autoScrollIntensity ** 2
    autoScrollRemainder += autoScrollDirection * speed * elapsed / 1000
    const step = Math.trunc(autoScrollRemainder)
    if (step === 0) {
      autoScrollFrame = window.requestAnimationFrame(edgeScroll)
      return
    }
    autoScrollRemainder -= step
    const previous = container.scrollTop
    container.scrollTop += step
    const atBoundary = container.scrollTop === previous
    if (atBoundary) {
      autoScrollDirection = 0
      autoScrollIntensity = 0
      autoScrollRemainder = 0
      lastEdgeScrollTime = null
      autoScrollFrame = null
      return
    }
    if (origin) {
      updateRectsForScroll()
      dropIndex = findDropIndex(origin.pointerY)
      updatePreview(dropIndex)
      placeGhost()
    }
    autoScrollFrame = window.requestAnimationFrame(edgeScroll)
  }

  function updateEdgeScroll(clientY: number) {
    const container = containerRef.value
    if (!container) {
      autoScrollDirection = 0
      autoScrollIntensity = 0
      return
    }
    const rect = container.getBoundingClientRect()
    let nextDirection = 0
    let distance = 0
    if (clientY < rect.top + EDGE_SCROLL_PX) {
      nextDirection = -1
      distance = clientY - rect.top
    } else if (clientY > rect.bottom - EDGE_SCROLL_PX) {
      nextDirection = 1
      distance = rect.bottom - clientY
    }
    if (nextDirection !== autoScrollDirection) {
      autoScrollRemainder = 0
      lastEdgeScrollTime = null
    }
    autoScrollDirection = nextDirection
    autoScrollIntensity = nextDirection
      ? Math.max(0, Math.min(1, 1 - distance / EDGE_SCROLL_PX))
      : 0
    if (autoScrollDirection && autoScrollFrame === null) {
      autoScrollFrame = window.requestAnimationFrame(edgeScroll)
    }
  }

  function updateRectsForScroll() {
    const container = containerRef.value
    if (!container || !origin) return
    const scrollDelta = container.scrollTop - origin.scrollTop
    currentRects = startRects.map((rect) => ({
      ...rect,
      top: rect.top - scrollDelta,
      bottom: rect.bottom - scrollDelta,
    }))
  }

  function updatePreview(slot: number) {
    const previewIds = previewIdsForSlot(slot)
    if (sameIds(previewIds, lastPreviewIds)) return
    lastPreviewIds = previewIds
    options.onPreviewReorder(previewIds)
  }

  function updateDrop(clientY: number) {
    if (!dragActive.value || !origin) return
    updateRectsForScroll()
    dropIndex = findDropIndex(clientY)
    updatePreview(dropIndex)
    updateEdgeScroll(clientY)
  }

  function handlePointerDown(event: PointerEvent, item: VerticalDragSortItem) {
    if (options.disabled() || origin) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const container = containerRef.value
    if (!container) return
    container.setPointerCapture(event.pointerId)
    origin = {
      pointerId: event.pointerId,
      pointerX: event.clientX,
      pointerY: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      scrollTop: containerRef.value?.scrollTop ?? 0,
      grabOffsetX: 0,
      grabOffsetY: 0,
      sourceElement: container,
    }
    draggingId.value = item.id
    clearTimers()
    if (event.pointerType === 'touch') {
      event.preventDefault()
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null
        beginDrag()
      }, TOUCH_LONG_PRESS_MS)
    }
  }

  function handlePointerMove(event: PointerEvent) {
    if (!origin || origin.pointerId !== event.pointerId) return
    if (dragActive.value && event.cancelable) event.preventDefault()
    origin.pointerX = event.clientX
    origin.pointerY = event.clientY
    if (!dragActive.value) {
      const distance = Math.hypot(
        event.clientX - origin.startX,
        event.clientY - origin.startY,
      )
      if (event.pointerType === 'mouse' && distance >= MOUSE_START_DISTANCE) {
        beginDrag()
      }
    }
    if (!dragActive.value) return
    updateDrop(event.clientY)
    placeGhost()
  }

  function finishDrag(event: PointerEvent, cancelled = false) {
    if (!origin || origin.pointerId !== event.pointerId) return
    origin.pointerX = event.clientX
    origin.pointerY = event.clientY
    if (dragActive.value && !cancelled) updateDrop(event.clientY)
    const shouldReorder = dragActive.value && !cancelled
    const finalIds = shouldReorder && dropIndex >= 0
      ? previewIdsForSlot(dropIndex)
      : originalIds
    const changed = shouldReorder && !sameIds(finalIds, originalIds)
    const source = origin.sourceElement
    if (source.hasPointerCapture(event.pointerId)) {
      source.releasePointerCapture(event.pointerId)
    }
    if (dragActive.value && !shouldReorder) {
      options.onPreviewReorder(originalIds)
    }
    resetDrag()
    if (changed) void options.onReorder(finalIds)
  }

  onBeforeUnmount(resetDrag)

  return {
    containerRef,
    draggingId,
    dragActive,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp: (event: PointerEvent) => finishDrag(event),
    handlePointerCancel: (event: PointerEvent) => finishDrag(event, true),
    resetDrag,
  }
}
