import { onScopeDispose, ref, watch, type Ref } from 'vue'

/** 弹窗/抽屉延迟卸载开关：打开时挂载，关闭等退场动画结束后卸载释放组件实例。 */
export function useDelayedMount(
  isOpen: () => boolean,
  delayMs = 350,
): Ref<boolean> {
  const mounted = ref(isOpen())
  let unmountTimer: ReturnType<typeof setTimeout> | null = null

  function clearTimer() {
    if (unmountTimer !== null) {
      clearTimeout(unmountTimer)
      unmountTimer = null
    }
  }

  watch(isOpen, (open) => {
    clearTimer()
    if (open) {
      mounted.value = true
      return
    }
    unmountTimer = setTimeout(() => {
      unmountTimer = null
      if (!isOpen()) mounted.value = false
    }, delayMs)
  })

  onScopeDispose(clearTimer)

  return mounted
}
