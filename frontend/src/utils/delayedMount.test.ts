import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useDelayedMount } from './delayedMount'

describe('useDelayedMount', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('mounts on open and unmounts only after the close transition delay', async () => {
    const open = ref(false)
    const scope = effectScope()
    const mounted = scope.run(() => useDelayedMount(() => open.value, 350))!

    expect(mounted.value).toBe(false)

    open.value = true
    await nextTick()
    expect(mounted.value).toBe(true)

    open.value = false
    await nextTick()
    vi.advanceTimersByTime(300)
    expect(mounted.value).toBe(true)

    vi.advanceTimersByTime(60)
    expect(mounted.value).toBe(false)

    // 关闭延迟期间重新打开时取消挂起卸载
    open.value = true
    await nextTick()
    expect(mounted.value).toBe(true)
    open.value = false
    await nextTick()
    vi.advanceTimersByTime(200)
    open.value = true
    await nextTick()
    vi.advanceTimersByTime(500)
    expect(mounted.value).toBe(true)

    scope.stop()
  })
})
