// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useVerticalDragSort } from './useVerticalDragSort'

function pointerEvent(type: string, clientY: number) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: 20,
    clientY,
  })
  Object.defineProperties(event, {
    pointerId: { value: 7 },
    pointerType: { value: 'mouse' },
  })
  return event
}

describe('useVerticalDragSort', () => {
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

  it('previews row movement live and commits only after pointer up', async () => {
    const ids = ['a', 'b', 'c', 'd']
    const previews: string[][] = []
    const committed: string[][] = []
    const host = document.createElement('div')
    document.body.appendChild(host)

    const app = createApp(defineComponent({
      setup() {
        const drag = useVerticalDragSort({
          items: () => ids.map((id) => ({ id })),
          disabled: () => false,
          onPreviewReorder: (ordered) => previews.push([...ordered]),
          onReorder: (ordered) => {
            committed.push([...ordered])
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
          ids.map((id) => h(
            'div',
            { 'data-sort-id': id },
            [h('button', {
              onPointerdown: (event: PointerEvent) => drag.handlePointerDown(event, { id }),
            }, id)],
          )),
        )
      },
    }))
    app.mount(host)
    await nextTick()

    const container = host.firstElementChild as HTMLElement
    const rows = [...container.querySelectorAll<HTMLElement>('[data-sort-id]')]
    rows.forEach((row, index) => {
      row.getBoundingClientRect = () => new DOMRect(0, index * 60, 320, 60)
    })
    container.getBoundingClientRect = () => new DOMRect(0, 0, 320, 240)

    const firstHandle = rows[0]!.querySelector('button')!
    firstHandle.dispatchEvent(pointerEvent('pointerdown', 30))
    container.dispatchEvent(pointerEvent('pointermove', 95))

    expect(previews.at(-1)).toEqual(['b', 'a', 'c', 'd'])
    expect(committed).toEqual([])
    expect(document.querySelector('.source-drag-ghost')?.textContent).toBe('a')

    container.dispatchEvent(pointerEvent('pointerup', 155))

    expect(previews.at(-1)).toEqual(['b', 'c', 'a', 'd'])
    expect(committed).toEqual([['b', 'c', 'a', 'd']])
    expect(document.querySelector('.source-drag-ghost')).toBeNull()

    previews.length = 0
    committed.length = 0
    firstHandle.dispatchEvent(pointerEvent('pointerdown', 30))
    container.dispatchEvent(pointerEvent('pointermove', 95))
    expect(previews.at(-1)).toEqual(['b', 'a', 'c', 'd'])
    container.dispatchEvent(pointerEvent('pointercancel', 95))
    expect(previews.at(-1)).toEqual(['a', 'b', 'c', 'd'])
    expect(committed).toEqual([])
    app.unmount()
  })
})
