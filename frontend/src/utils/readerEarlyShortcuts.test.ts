import { describe, expect, it } from 'vitest'
import SOURCE from '../views/ReaderView.vue?raw'

/**
 * 回归护栏: 阅读页加载/网盘进度同步期间，「返回」快捷键不能跟着等。
 *
 * 旧实现把监听器注册在 `await waitForChapterListReady()` 之后，慢网盘时
 * Esc / 返回键会一直失灵。这里用源码断言锁住注册顺序。
 */
describe('阅读页加载期间的返回快捷键', () => {
  it('registers keydown before waiting for the chapter list and progress sync', () => {
    const onMountedStart = SOURCE.indexOf('onMounted(async () => {')
    expect(onMountedStart).toBeGreaterThanOrEqual(0)

    const keydownIndex = SOURCE.indexOf(
      "window.addEventListener('keydown', handleKeydown)",
      onMountedStart,
    )
    const restoreIndex = SOURCE.indexOf('await store.restorePersistedSession()', onMountedStart)
    const waitIndex = SOURCE.indexOf('await waitForChapterListReady()', onMountedStart)

    expect(keydownIndex).toBeGreaterThan(onMountedStart)
    expect(restoreIndex).toBeGreaterThan(onMountedStart)
    expect(waitIndex).toBeGreaterThan(onMountedStart)
    // 会话恢复同样会读网盘进度。
    expect(keydownIndex).toBeLessThan(restoreIndex)
    expect(keydownIndex).toBeLessThan(waitIndex)

    // 侧键/中键也能绑「返回」。
    for (const listener of [
      "window.addEventListener('mousedown', handleReaderMouseDown, true)",
      "window.addEventListener('auxclick', handleReaderAuxClick, true)",
      "window.addEventListener('mouseup', handleReaderMouseUpForHotkey, true)",
    ]) {
      const index = SOURCE.indexOf(listener, onMountedStart)
      expect(index).toBeGreaterThan(onMountedStart)
      expect(index).toBeLessThan(waitIndex)
    }
  })

  it('still removes the keydown listener when the reader unmounts', () => {
    expect(SOURCE).toContain("window.removeEventListener('keydown', handleKeydown)")
  })
})
