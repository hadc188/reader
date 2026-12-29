<template>
  <div
    class="titlebar"
    :class="{
      'reader-titlebar': isReader,
      'has-custom-background': hasCustomBackground,
      'reader-glass-open': isReader && hasCustomBackground && readerControlsVisible && !needsSolidChrome,
      'solid-chrome': needsSolidChrome,
      'surface-open': surface !== null,
      'settings-surface-open': surface === 'settings',
      'reader-surface-open': surface === 'reader-panel',
      'manga-titlebar': isMangaReader,
      'audio-titlebar': isAudioReader,
    }"
    :style="titlebarStyle"
  >
    <div
      v-if="isReader && !needsSolidChrome"
      class="titlebar-backdrop"
      aria-hidden="true"
    ></div>
    <div class="titlebar-drag" data-tauri-drag-region @dblclick="toggleMaximize">
      <span class="titlebar-title" data-tauri-drag-region>阅读</span>
    </div>
    <div class="titlebar-controls">
      <button
        class="tb-btn mini"
        :class="{ active: appStore.miniMode }"
        :title="appStore.miniMode ? '退出迷你模式' : '迷你模式（小窗置顶）'"
        @click="toggleMiniMode"
      >
        <svg v-if="appStore.miniMode" viewBox="0 0 12 12" width="12" height="12">
          <rect x="3.5" y="3.5" width="5" height="5" fill="none" stroke="currentColor" stroke-width="1.2" />
          <path d="M2 2.5h3M2 2.5V4M10 9.5H7M10 9.5V8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
        </svg>
        <svg v-else viewBox="0 0 12 12" width="12" height="12">
          <rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.2" />
          <rect x="5" y="5" width="4.5" height="4.5" fill="currentColor" opacity="0.5" />
        </svg>
      </button>
      <button class="tb-btn" title="最小化" @click="minimize">
        <svg viewBox="0 0 12 12" width="12" height="12"><path d="M2 6h8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
      </button>
      <button class="tb-btn" :title="isMaximized ? '还原' : '最大化'" @click="toggleMaximize">
        <svg v-if="isMaximized" viewBox="0 0 12 12" width="12" height="12"><rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.2" /><path d="M4.5 2.5V4M9.5 4.5H8M4.5 7.5H8" stroke="currentColor" stroke-width="1.2" /></svg>
        <svg v-else viewBox="0 0 12 12" width="12" height="12"><rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.2" /></svg>
      </button>
      <button class="tb-btn close" title="关闭" @click="close">
        <svg viewBox="0 0 12 12" width="12" height="12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { useRoute } from 'vue-router'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useReaderStore } from '../stores/reader'
import { useSourceStore } from '../stores/source'
import { useAppStore } from '../stores/app'
import { isTauriRuntime } from '../api/transport'
import { isAudioBook, isImageBook } from '../utils/bookType'

const { surface = null } = defineProps<{
  surface?: 'settings' | 'reader-panel' | null
}>()

const readerStore = useReaderStore()
const sourceStore = useSourceStore()
const appStore = useAppStore()
const route = useRoute()
const isTauri = isTauriRuntime()
const appWindow = isTauri ? getCurrentWindow() : null
const isMaximized = ref(false)
const isReader = computed(() => route.name === 'reader')
const currentSource = computed(() => sourceStore.sources.find((source) => (
  source.bookSourceUrl.replace(/\/+$/, '')
    === (readerStore.book?.origin || '').replace(/\/+$/, '')
)))
const isMangaReader = computed(() => isReader.value && isImageBook(
  readerStore.book,
  currentSource.value?.bookSourceType,
))
const isAudioReader = computed(() => isReader.value && isAudioBook(
  readerStore.book,
  currentSource.value?.bookSourceType,
))
/** 上/下工具栏是否呼出。有背景图时标题栏要和工具栏一起变成同一层毛玻璃，
 *  否则顶部会重新出现"标题栏透图、工具栏带色"的材质分层。 */
const readerControlsVisible = computed(() => readerStore.readerControlsVisible)
/** 阅读页是否有背景图(专属图或桌面图)。有图时标题栏才能「透出背景」。 */
const hasCustomBackground = computed(() => {
  if (isReader.value) {
    return Boolean(
      readerStore.config.readerBackgroundImage
      || (readerStore.config.backgroundImage && readerStore.config.applyBackgroundToReader),
    )
  }
  return Boolean(readerStore.config.backgroundImage)
})
/** 标题栏是否需要实色。
 *
 *  只有「弹层真正覆盖到顶部」时才需要实色；阅读页呼出上下工具栏时，无背景图
 *  铺 readerTheme.body（与工具栏同色），有背景图则切到同一层半透明玻璃 ——
 *  仍然透出背景，但不是早先那种盖住图片的实色带。收起工具栏后透明。
 */
const needsSolidChrome = computed(() => surface !== null)
const titlebarStyle = computed(() => {
  const surfaceBackground = surface === 'reader-panel'
    ? readerStore.readerTheme.popup
    : 'var(--color-bg-elevated)'

  if (isReader.value) {
    if (isAudioReader.value) {
      return {
        '--titlebar-surface-background': 'var(--color-bg)',
        background: 'var(--color-bg)',
        color: 'var(--color-text)',
      }
    }
    if (isMangaReader.value) {
      return {
        '--titlebar-surface-background': '#17191d',
        background: 'var(--manga-reader-bg, #0d0e10)',
        color: '#eef0f2',
      }
    }
    const readerBackground = readerStore.readerTheme
    const readerFontColor = readerBackground.fontColor
    // 有背景图且工具栏呼出时，标题栏也铺同一层主题色玻璃：工具栏已经用
    // 56% popup + blur，标题栏若还是纯透明，顶部会重新出现一条材质接缝。
    const glassBackground = `color-mix(in srgb, ${readerBackground.popup} 56%, transparent)`
    return {
      '--titlebar-surface-background': surfaceBackground,
      // 阅读中(工具栏收起): 透明 —— 有背景图时透出图, 无图时透出主题底色。
      // 呼出工具栏后: 无图时标题栏也铺 readerTheme.body，与工具栏完全同一块
      // 实色；有图时和工具栏同铺一层玻璃，顶部拼成连续的一条。
      // 一律用 readerTheme 而非 currentTheme: 后者是主题预设, 不含用户在
      // 「阅读配色」里设的自定义色 —— 用了它, 设了自定义阅读背景色之后标题栏
      // 与工具栏/toolbar 仍停在预设色上, 和正文底色对不上。
      // 阅读页统一走"主题底色 + 背景图"的合成层：与正文底板同一套参数，
      // 图片透明度 / 背景不透明度在标题栏也生效，不会出现"标题栏实色、正文透明"。
      background: needsSolidChrome.value
        ? readerBackground.popup
        : hasCustomBackground.value && readerControlsVisible.value
        ? glassBackground
        : readerControlsVisible.value
        ? readerBackground.body
        : 'transparent',
      color: readerFontColor,
    }
  }
  return {
    '--titlebar-surface-background': surfaceBackground,
    background: surface !== null
      ? surfaceBackground
      : hasCustomBackground.value
      ? 'transparent'
      : 'var(--color-bg-elevated)',
    color: 'var(--color-text-secondary)',
  }
})

async function minimize() {
  await appWindow?.minimize()
}
async function toggleMaximize() {
  if (!appWindow) return
  const m = await appWindow.isMaximized()
  if (m) {
    await appWindow.unmaximize()
    isMaximized.value = false
  } else {
    await appWindow.maximize()
    isMaximized.value = true
  }
}
async function close() {
  await appWindow?.close()
}

async function toggleMiniMode() {
  try {
    await appStore.toggleMiniMode()
  } catch (error) {
    appStore.showToast((error as Error).message || '切换迷你模式失败', 'error')
  }
}

onMounted(async () => {
  if (!appWindow) return
  isMaximized.value = await appWindow.isMaximized()
  const unlisten = await appWindow.onResized(() => {
    void appWindow.isMaximized().then((m) => { isMaximized.value = m })
  })
  cleanup = () => void unlisten()
})
let cleanup: () => void = () => undefined
onBeforeUnmount(() => cleanup())
</script>

<style scoped>
.titlebar {
  /* In normal flow: #app is a flex column, so this pushes .app-body below it
     instead of floating over the page (position:fixed overlapped the reader). */
  position: relative;
  flex-shrink: 0;
  height: var(--titlebar-height, 32px);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  z-index: calc(var(--z-modal) + 20);
  color: var(--color-text-secondary);
  background: var(--color-bg-elevated);
  border-bottom: 1px solid var(--color-divider);
  user-select: none;
  transition: background var(--duration-normal), color var(--duration-normal), border-color var(--duration-normal);
}

.titlebar.reader-titlebar {
  border-bottom-color: transparent;
  /* 与外壳阅读背景同帧切换，避免残留上一页底色。 */
  transition: none;
}

/* 标题栏背景图：与正文区使用同一张图、同一个图片透明度。
 * 单独一层，只让图片按 alpha 混合进底色，不改变整条标题栏与桌面的透光。 */
.titlebar-backdrop {
  position: absolute;
  inset: 0;
  z-index: 0;
  background-position: center;
  background-repeat: no-repeat;
  background-size: cover;
  pointer-events: none;
}

.titlebar-drag,
.titlebar-controls {
  position: relative;
  z-index: 1;
}

/* 阅读页标题栏: 与工具栏同为实色时不能有描边/毛玻璃/文字阴影, 否则接缝可见。 */
.titlebar.reader-titlebar.solid-chrome {
  border-bottom-color: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  text-shadow: none;
}

/* 透明态且底下是背景图时: 只加文字阴影保证标题与窗口按钮可读,
   不加任何底色或描边 —— 那会在顶部压出一条带子。 */
.titlebar.reader-titlebar.has-custom-background:not(.solid-chrome) {
  border-bottom-color: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
}

/* 有背景图且呼出工具栏时，标题栏与工具栏拼成同一块玻璃：磨砂半径也要
   对齐工具栏的 16px，否则同一张图在两条栏里糊得不一样，接缝仍在。 */
.titlebar.reader-titlebar.reader-glass-open:not(.solid-chrome) {
  backdrop-filter: blur(16px) saturate(130%);
  -webkit-backdrop-filter: blur(16px) saturate(130%);
}

.titlebar.reader-titlebar.manga-titlebar,
.titlebar.reader-titlebar.audio-titlebar {
  border-bottom-color: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  text-shadow: none;
}

.titlebar.manga-titlebar .titlebar-title,
.titlebar.audio-titlebar .titlebar-title {
  opacity: 0;
}

.titlebar.has-custom-background {
  border-bottom-color: color-mix(in srgb, currentColor 10%, transparent);
  /* 背景图铺在外壳最底层, 标题栏叠在其上并做毛玻璃, 图才能连续地穿过顶部。 */
  backdrop-filter: blur(10px) saturate(130%);
  -webkit-backdrop-filter: blur(10px) saturate(130%);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
}

.titlebar.surface-open {
  background: var(--titlebar-surface-background) !important;
  border-bottom-color: color-mix(in srgb, currentColor 12%, transparent);
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  text-shadow: none;
  box-shadow: none;
}

.titlebar-drag {
  flex: 1;
  height: 100%;
  display: flex;
  align-items: center;
  padding-left: 14px;
}

/* 与下方顶栏 logo 对齐 */
.titlebar:not(.reader-titlebar) .titlebar-drag {
  padding-left: var(--space-6, 24px);
}

.titlebar-title {
  font-size: 11px;
  color: inherit;
  font-weight: 500;
  opacity: 0.52;
}

.titlebar-controls {
  display: flex;
  height: 100%;
}

.tb-btn {
  width: 44px;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  color: inherit;
  cursor: pointer;
  opacity: 0.66;
  transition: background var(--duration-fast), opacity var(--duration-fast);
}

/* 标题栏窗口按钮不画焦点环。
 *
 *  全局的 `button:focus-visible` 会在按钮上套一圈橙色 outline。这些按钮是
 *  Windows 原生标题栏按钮的仿制, 原生实现从不画焦点环; 而且它们紧贴窗口边角,
 *  outline-offset 会把描边推到窗口外被裁掉一半, 看起来像一圈突兀的黄框 ——
 *  用快捷键(F11 等)触发时, 最后点过的那个按钮会一直亮着, 尤其在全屏的纯色
 *  背景上格外刺眼。
 *
 *  不担心键盘可达性: 这些按钮本来就有 hover 态, 且窗口控制(最小化/最大化/
 *  关闭)都有对应的键盘替代(系统级 Alt+Space、F11 全屏键等)。 */
.tb-btn:focus-visible {
  outline: none;
}

.tb-btn:hover {
  background: var(--color-bg-hover);
  opacity: 1;
}

.reader-titlebar .tb-btn:hover {
  background: rgba(127, 127, 127, 0.14);
}

.tb-btn.close:hover {
  background: #e81123;
  color: #fff;
}

/* 迷你模式开关: 激活时只用很淡的中性底纹区分, 不用彩色 —— 迷你模式本就是
   为了不显眼, 一个亮色图标反而突兀。图标本身会随状态切换(放大/缩小), 因此
   即使没有颜色也能分辨当前是否处于迷你模式。 */
.tb-btn.mini.active {
  opacity: 0.9;
  background: rgba(127, 127, 127, 0.12);
}

</style>
