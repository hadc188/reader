// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGroupDragSort, type GroupDragSortItem } from './useGroupDragSort'

function pointerEvent(type: string, clientX: number, clientY: number) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
    clientY,
  })
  Object.defineProperties(event, {
    pointerId: { value: 7 },
    pointerType: { value: 'mouse' },
  })
  return event
}

async function mountDrag(
  direction: 'horizontal' | 'vertical',
  items: GroupDragSortItem[],
) {
  const previews: number[][] = []
  const committed: Array<{ ids: number[]; draggedId: number }> = []
  const taps: number[] = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    setup() {
      const drag = useGroupDragSort({
        items: () => items,
        direction,
        disabled: () => false,
        longPressOnTouch: true,
        onTap: (groupId) => taps.push(groupId),
        onPreviewReorder: (ids) => previews.push([...ids]),
        onReorder: (ids, draggedId) => {
          committed.push({ ids: [...ids], draggedId })
        },
      })
      return () => h(
        'div',
        {
          ref: (element: unknown) => {
            drag.containerRef.value = element instanceof HTMLElement ? element : null
          },
          onPointermove: drag.handlePointerMove,
          onPointerup: drag.handlePointerUp,
          onPointercancel: drag.handlePointerCancel,
        },
        items.map((item) => h(
          'button',
          {
            type: 'button',
            'data-group-id': item.groupId,
            onPointerdown: (event: PointerEvent) => {
              drag.handlePointerDown(event, item.groupId)
            },
            onClick: () => drag.handleClick(item.groupId),
          },
          String(item.groupId),
        )),
      )
    },
  })
  app.mount(host)
  await nextTick()
  const container = host.firstElementChild as HTMLElement
  const rows = [...container.querySelectorAll<HTMLElement>('[data-group-id]')]
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () => (
      direction === 'horizontal'
        ? new DOMRect(index * 100, 0, 80, 40)
        : new DOMRect(0, index * 60, 320, 52)
    )
  })
  container.getBoundingClientRect = () => (
    direction === 'horizontal'
      ? new DOMRect(0, 0, 900, 44)
      : new DOMRect(0, 0, 320, 600)
  )
  return { app, container, rows, previews, committed, taps }
}

describe('useGroupDragSort', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    Object.defineProperties(HTMLElement.prototype, {
      setPointerCapture: { configurable: true, value: vi.fn() },
      hasPointerCapture: { configurable: true, value: () => true },
      releasePointerCapture: { configurable: true, value: vi.fn() },
    })
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('previews between movable tabs and keeps built-ins fixed', async () => {
    const { app, container, rows, previews, committed, taps } = await mountDrag(
      'horizontal',
      [
        { groupId: -1, draggable: false },
        { groupId: 1 },
        { groupId: 2 },
        { groupId: 3 },
        { groupId: 0, draggable: false },
      ],
    )
    const first = rows[1]!
    first.dispatchEvent(pointerEvent('pointerdown', 110, 20))
    container.dispatchEvent(pointerEvent('pointermove', 345, 20))

    expect(previews.at(-1)).toEqual([-1, 2, 3, 1, 0])
    expect(committed).toEqual([])
    const ghost = document.querySelector<HTMLElement>('.group-drag-ghost')
    expect(ghost?.textContent).toBe('1')
    expect(ghost?.hasAttribute('data-group-id')).toBe(false)

    container.dispatchEvent(pointerEvent('pointerup', 345, 20))
    expect(committed).toEqual([{ ids: [-1, 2, 3, 1, 0], draggedId: 1 }])
    expect(document.querySelector('.group-drag-ghost')).toBeNull()

    first.dispatchEvent(pointerEvent('pointerdown', 110, 20))
    container.dispatchEvent(pointerEvent('pointermove', 245, 20))
    expect(previews.at(-1)).toEqual([-1, 2, 1, 3, 0])
    container.dispatchEvent(pointerEvent('pointercancel', 245, 20))
    expect(previews.at(-1)).toEqual([-1, 1, 2, 3, 0])
    expect(committed).toHaveLength(1)

    first.dispatchEvent(pointerEvent('pointerdown', 110, 20))
    container.dispatchEvent(pointerEvent('pointerup', 110, 20))
    first.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(taps).toEqual([1])
    rows[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(taps).toEqual([1, -1])
    app.unmount()
  })

  it('previews and commits vertical group rows', async () => {
    const { app, container, rows, previews, committed } = await mountDrag(
      'vertical',
      [{ groupId: 1 }, { groupId: 2 }, { groupId: 3 }],
    )
    rows[0]!.dispatchEvent(pointerEvent('pointerdown', 30, 10))
    container.dispatchEvent(pointerEvent('pointermove', 30, 175))
    expect(previews.at(-1)).toEqual([2, 3, 1])
    expect(committed).toEqual([])
    container.dispatchEvent(pointerEvent('pointerup', 30, 175))
    expect(committed).toEqual([{ ids: [2, 3, 1], draggedId: 1 }])
    app.unmount()
  })
})
