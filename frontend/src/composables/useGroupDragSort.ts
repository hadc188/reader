import { onBeforeUnmount, ref } from 'vue'
import { moveItemToInsertionSlot } from '../utils/sourceSelection'

type Direction = 'horizontal' | 'vertical'

export interface GroupDragSortItem {
  groupId: number
  draggable?: boolean
}

interface DragOrigin {
  pointerId: number
  pointerX: number
  pointerY: number
  startX: number
  startY: number
  scrollLeft: number
  scrollTop: number
  grabOffsetX: number
  grabOffsetY: number
  sourceElement: HTMLElement
}

interface ItemRect {
  groupId: number
  left: number
  top: number
  right: number
  bottom: number
}

interface UseGroupDragSortOptions {
  items: () => GroupDragSortItem[]
  direction: Direction
  disabled: () => boolean
  longPressOnTouch: boolean
  onTap?: (groupId: number) => void
  onPreviewReorder: (orderedIds: number[]) => void
  onReorder: (orderedIds: number[], draggedId: number) => Promise<void> | void
}

const TOUCH_LONG_PRESS_MS = 240
const MOUSE_START_DISTANCE = 6
const EDGE_SCROLL_PX = 42
const MIN_EDGE_SCROLL_SPEED = 55
const MAX_EDGE_SCROLL_SPEED = 360
const MAX_FRAME_MS = 32
const INTERACTIVE_SELECTOR = 'input,button,textarea,select,label,a,[contenteditable="true"]'

export function useGroupDragSort(options: UseGroupDragSortOptions) {
  const containerRef = ref<HTMLElement | null>(null)
  const draggingGroupId = ref(0)
  const dragActive = ref(false)

  let origin: DragOrigin | null = null
  let ghostElement: HTMLElement | null = null
  let scrollElement: HTMLElement | null = null
  let startRects: ItemRect[] = []
  let currentRects: ItemRect[] = []
  let originalIds: number[] = []
  let originalDraggableIds: number[] = []
  let draggableIdSet = new Set<number>()
  let lastPreviewIds: number[] = []
  let longPressTimer: number | null = null
  let autoScrollFrame: number | null = null
  let autoScrollDirection = 0
  let autoScrollIntensity = 0
  let autoScrollRemainder = 0
  let lastEdgeScrollTime: number | null = null
  let dropIndex = -1
  let suppressClick = false
  let suppressClickTimer: number | null = null

  function sameIds(left: number[], right: number[]) {
    return left.length === right.length
      && left.every((id, index) => id === right[index])
  }

  function freezeRects() {
    const container = containerRef.value
    if (!container) return
    const draggableItems = options.items().filter((item) => item.draggable !== false)
    draggableIdSet = new Set(draggableItems.map((item) => item.groupId))
    const rows = [...container.querySelectorAll<HTMLElement>('[data-group-id]')]
      .map((element) => {
        const rect = element.getBoundingClientRect()
        return {
          groupId: Number(element.dataset.groupId),
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
        }
      })
      .filter((rect) => Number.isFinite(rect.groupId))
      .sort((a, b) => (
        options.direction === 'horizontal'
          ? a.left - b.left
          : a.top - b.top
      ))
    startRects = rows
    currentRects = rows
    originalIds = rows.map((rect) => rect.groupId)
    originalDraggableIds = originalIds.filter((id) => draggableIdSet.has(id))
  }

  function findDropIndex(clientX: number, clientY: number) {
    const rects = currentRects.filter((rect) => draggableIdSet.has(rect.groupId))
    for (let index = 0; index < rects.length; index += 1) {
      const rect = rects[index]!
      const pointer = options.direction === 'horizontal' ? clientX : clientY
      const start = options.direction === 'horizontal' ? rect.left : rect.top
      const end = options.direction === 'horizontal' ? rect.right : rect.bottom
      if (pointer < start + (end - start) / 2) return index
    }
    return rects.length
  }

  function previewIdsForSlot(slot: number) {
    const reordered = moveItemToInsertionSlot(
      originalDraggableIds,
      (id) => String(id),
      String(draggingGroupId.value),
      slot,
    )
    let index = 0
    return originalIds.map((id) => (
      draggableIdSet.has(id) ? reordered[index++]! : id
    ))
  }

  function createGhost(sourceElement: HTMLElement, width: number, height: number) {
    const clone = sourceElement.cloneNode(true) as HTMLElement
    clone.classList.remove('is-group-dragging')
    clone.classList.add('group-drag-ghost')
    clone.setAttribute('aria-hidden', 'true')
    clone.setAttribute('inert', '')
    clone.removeAttribute('data-group-id')
    clone.removeAttribute('tabindex')
    clone.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'))
    clone.style.position = 'fixed'
    clone.style.top = '0px'
    clone.style.left = '0px'
    clone.style.width = `${width}px`
    clone.style.height = `${height}px`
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
    const scale = options.direction === 'horizontal' ? 1.035 : 1.012
    ghostElement.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`
  }

  function resolveScrollElement(container: HTMLElement) {
    if (options.direction === 'horizontal') return container
    let element = container.parentElement
    while (element) {
      const overflow = window.getComputedStyle(element).overflowY
      if (
        (overflow === 'auto' || overflow === 'scroll')
        && element.scrollHeight > element.clientHeight + 1
      ) {
        return element
      }
      element = element.parentElement
    }
    return null
  }

  function beginDrag() {
    const container = containerRef.value
    if (!origin || !container) return
    freezeRects()
    const draggedRect = currentRects.find((rect) => rect.groupId === draggingGroupId.value)
    const sourceElement = [...container.querySelectorAll<HTMLElement>('[data-group-id]')]
      .find((element) => Number(element.dataset.groupId) === draggingGroupId.value)
    if (!draggedRect || !sourceElement) return
    scrollElement = resolveScrollElement(container)
    origin.scrollLeft = container.scrollLeft
    origin.scrollTop = scrollElement?.scrollTop ?? 0
    origin.grabOffsetX = origin.startX - draggedRect.left
    origin.grabOffsetY = origin.startY - draggedRect.top
    lastPreviewIds = originalIds
    dropIndex = originalDraggableIds.indexOf(draggingGroupId.value)
    createGhost(
      sourceElement,
      draggedRect.right - draggedRect.left,
      draggedRect.bottom - draggedRect.top,
    )
    dragActive.value = true
    if (!container.hasPointerCapture(origin.pointerId)) {
      container.setPointerCapture(origin.pointerId)
    }
    updateDrop(origin.pointerX, origin.pointerY)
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

  function clearClickSuppression() {
    if (suppressClickTimer !== null) {
      window.clearTimeout(suppressClickTimer)
      suppressClickTimer = null
    }
    suppressClick = false
  }

  function suppressNextClick() {
    suppressClick = true
    if (suppressClickTimer !== null) window.clearTimeout(suppressClickTimer)
    suppressClickTimer = window.setTimeout(() => {
      suppressClickTimer = null
      suppressClick = false
    }, 0)
  }

  function resetDrag() {
    clearTimers()
    ghostElement?.remove()
    ghostElement = null
    scrollElement = null
    origin = null
    draggingGroupId.value = 0
    dragActive.value = false
    startRects = []
    currentRects = []
    originalIds = []
    originalDraggableIds = []
    draggableIdSet = new Set()
    lastPreviewIds = []
    dropIndex = -1
  }

  function updateRectsForScroll() {
    if (!origin) return
    const container = containerRef.value
    if (!container) return
    if (options.direction === 'horizontal') {
      const delta = container.scrollLeft - origin.scrollLeft
      currentRects = startRects.map((rect) => ({
        ...rect,
        left: rect.left - delta,
        right: rect.right - delta,
      }))
      return
    }
    const delta = (scrollElement?.scrollTop ?? 0) - origin.scrollTop
    currentRects = startRects.map((rect) => ({
      ...rect,
      top: rect.top - delta,
      bottom: rect.bottom - delta,
    }))
  }

  function updatePreview(slot: number) {
    const previewIds = previewIdsForSlot(slot)
    if (sameIds(previewIds, lastPreviewIds)) return
    lastPreviewIds = previewIds
    options.onPreviewReorder(previewIds)
  }

  function edgeScroll(timestamp: number) {
    if (!scrollElement || !dragActive.value || !autoScrollDirection) {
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
    const property = options.direction === 'horizontal' ? 'scrollLeft' : 'scrollTop'
    const previous = scrollElement[property]
    scrollElement[property] += step
    if (scrollElement[property] === previous) {
      autoScrollDirection = 0
      autoScrollIntensity = 0
      autoScrollRemainder = 0
      lastEdgeScrollTime = null
      autoScrollFrame = null
      return
    }
    if (origin) {
      updateRectsForScroll()
      dropIndex = findDropIndex(origin.pointerX, origin.pointerY)
      updatePreview(dropIndex)
      placeGhost()
    }
    autoScrollFrame = window.requestAnimationFrame(edgeScroll)
  }

  function updateEdgeScroll(clientX: number, clientY: number) {
    if (!scrollElement) {
      autoScrollDirection = 0
      autoScrollIntensity = 0
      return
    }
    const rect = scrollElement.getBoundingClientRect()
    let nextDirection = 0
    let distance = 0
    if (options.direction === 'horizontal') {
      if (clientX < rect.left + EDGE_SCROLL_PX) {
        nextDirection = -1
        distance = clientX - rect.left
      } else if (clientX > rect.right - EDGE_SCROLL_PX) {
        nextDirection = 1
        distance = rect.right - clientX
      }
    } else if (clientY < rect.top + EDGE_SCROLL_PX) {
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

  function updateDrop(clientX: number, clientY: number) {
    if (!dragActive.value) return
    updateRectsForScroll()
    dropIndex = findDropIndex(clientX, clientY)
    updatePreview(dropIndex)
    updateEdgeScroll(clientX, clientY)
  }

  function handlePointerDown(event: PointerEvent, groupId: number) {
    if (options.disabled() || origin) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const interactive = (event.target as Element | null)?.closest(INTERACTIVE_SELECTOR)
    if (interactive && interactive !== event.currentTarget) return
    const item = options.items().find((entry) => entry.groupId === groupId)
    const container = containerRef.value
    if (!item || item.draggable === false || !container) return
    container.setPointerCapture(event.pointerId)
    origin = {
      pointerId: event.pointerId,
      pointerX: event.clientX,
      pointerY: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: container.scrollLeft,
      scrollTop: 0,
      grabOffsetX: 0,
      grabOffsetY: 0,
      sourceElement: container,
    }
    draggingGroupId.value = groupId
    clearTimers()
    if (event.pointerType === 'touch' && options.longPressOnTouch) {
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null
        beginDrag()
      }, TOUCH_LONG_PRESS_MS)
    }
  }

  function handleClick(groupId: number) {
    if (suppressClick) {
      suppressClick = false
      return
    }
    if (dragActive.value) return
    options.onTap?.(groupId)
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
      if (event.pointerType !== 'touch' && distance >= MOUSE_START_DISTANCE) {
        beginDrag()
      }
    }
    if (!dragActive.value) return
    updateDrop(event.clientX, event.clientY)
    placeGhost()
  }

  function finishDrag(event: PointerEvent, cancelled = false) {
    if (!origin || origin.pointerId !== event.pointerId) return
    if (!cancelled) {
      origin.pointerX = event.clientX
      origin.pointerY = event.clientY
      if (dragActive.value) updateDrop(event.clientX, event.clientY)
    }
    const wasActive = dragActive.value
    const draggedId = draggingGroupId.value
    const originalOrder = originalIds
    const finalIds = wasActive && !cancelled && dropIndex >= 0
      ? previewIdsForSlot(dropIndex)
      : originalOrder
    const changed = wasActive && !cancelled && !sameIds(finalIds, originalOrder)
    const source = origin.sourceElement
    if (source.hasPointerCapture(event.pointerId)) {
      source.releasePointerCapture(event.pointerId)
    }
    resetDrag()
    if (wasActive) {
      suppressNextClick()
      if (changed) void options.onReorder(finalIds, draggedId)
      else options.onPreviewReorder(originalOrder)
    } else if (!cancelled) {
      suppressNextClick()
      options.onTap?.(draggedId)
    }
  }

  onBeforeUnmount(() => {
    resetDrag()
    clearClickSuppression()
  })

  return {
    containerRef,
    draggingGroupId,
    dragActive,
    handlePointerDown,
    handleClick,
    handlePointerMove,
    handlePointerUp: (event: PointerEvent) => finishDrag(event),
    handlePointerCancel: (event: PointerEvent) => finishDrag(event, true),
    resetDrag,
  }
}
