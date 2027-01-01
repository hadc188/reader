<template>
  <div class="audio-float-root" @click.stop>
    <!-- 侧边悬浮封面：圆角矩形，可拖动，自动吸附停靠到左/右侧 -->
    <div
      ref="ballEl"
      class="float-ball"
      :class="{ dragging, 'is-playing': player.isPlaying }"
      :style="ballStyle"
      role="button"
      tabindex="0"
      :aria-label="`后台播放控制：${book?.name || '有声书'}`"
      title="拖动停靠，点击展开控制"
      draggable="false"
      @dragstart.prevent
      @pointerdown="onPointerDown"
      @keydown.enter.self="togglePopup"
      @keydown.space.self.prevent="togglePopup"
    >
      <BookCover
        :name="book?.name || '有声书'"
        :author="book?.author"
        :cover-url="book?.customCoverUrl || book?.coverUrl"
        :origin="book?.origin"
        variant="mini"
      />
      <span v-if="player.isPlaying" class="ball-playing-dot" aria-hidden="true" />
      <div class="ball-progress" :style="{ width: `${progressPercent}%` }" />
    </div>

    <!-- 点击悬浮球弹出的控制小窗 -->
    <Transition name="float-pop">
      <div v-if="popupOpen" class="float-popup" :style="popupStyle" role="dialog" aria-label="听书控制">
        <div class="popup-head">
          <div class="popup-copy">
            <strong :title="book?.name">{{ book?.name || '有声书' }}</strong>
            <span :title="player.chapter?.title">{{ player.chapter?.title || '正在播放' }}</span>
          </div>
          <button type="button" class="pop-close" aria-label="关闭小窗" title="关闭" @click="popupOpen = false">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>

        <div class="popup-meta">
          <span>第 {{ episodeLabel }}</span>
          <span>{{ formatAudioTime(player.currentTime) }} / {{ formatAudioTime(player.duration) }}</span>
        </div>

        <div class="popup-progress">
          <input
            class="pop-seek"
            type="range"
            min="0"
            :max="Math.max(player.duration, 0)"
            step="1"
            :value="player.currentTime"
            :disabled="!player.duration || player.loadingSource"
            aria-label="播放进度"
            :style="{ '--seek-progress': `${progressPercent}%` }"
            @input="player.seekTo(Number(($event.target as HTMLInputElement).value))"
          >
        </div>

        <div class="popup-controls">
          <button
            type="button"
            class="pop-btn"
            aria-label="上一集"
            title="上一集"
            :disabled="!reader.hasPrev || player.loadingSource"
            @click="player.previousChapter()"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m18 6-10 6 10 6Z" />
              <path d="M6 6v12" />
            </svg>
          </button>
          <button
            type="button"
            class="pop-btn play"
            :aria-label="player.isPlaying ? '暂停' : '播放'"
            :title="player.isPlaying ? '暂停' : '播放'"
            @click="player.togglePlayback()"
          >
            <span v-if="player.loadingSource || player.buffering" class="pop-spinner" aria-hidden="true" />
            <svg v-else-if="player.isPlaying" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 5v14M17 5v14" />
            </svg>
            <svg v-else viewBox="0 0 24 24" aria-hidden="true">
              <path d="m8 5 11 7-11 7Z" />
            </svg>
          </button>
          <button
            type="button"
            class="pop-btn"
            aria-label="下一集"
            title="下一集"
            :disabled="!reader.hasNext || player.loadingSource"
            @click="player.nextChapter()"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 10 6-10 6Z" />
              <path d="M18 6v12" />
            </svg>
          </button>
        </div>

        <div class="popup-footer">
          <button type="button" class="pop-text-btn" @click="returnToPlayer">回到播放页</button>
          <button type="button" class="pop-text-btn danger" @click="stop">停止播放</button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import BookCover from '../components/BookCover.vue'
import { useAudioPlayerStore } from '../stores/audioPlayer'
import { useReaderStore } from '../stores/reader'
import { audioProgress, formatAudioTime } from '../utils/audioPlayback'

const player = useAudioPlayerStore()
const reader = useReaderStore()
const router = useRouter()

const BALL_W = 56
const BALL_H = 74
const EDGE_MARGIN = 12
const DRAG_THRESHOLD = 6
const DOCK_KEY = 'audio-float-dock'

type DockSide = 'left' | 'right'
const side = ref<DockSide>('right')
const ballX = ref(0)
const ballY = ref(0)
const dragging = ref(false)
const popupOpen = ref(false)
const ballEl = ref<HTMLElement | null>(null)

const book = computed(() => player.book)
const progressPercent = computed(() => audioProgress(player.currentTime, player.duration) * 100)
const episodeLabel = computed(() => {
  const total = player.sessionBookUrl
    ? player.sessionChaptersCount
    : reader.chapters.length
  const current = (player.sessionIndex >= 0 ? player.sessionIndex : reader.currentIndex) + 1
  return total > 0 ? `${current} / ${total} 集` : `${current} 集`
})

function viewport() {
  return {
    w: typeof window !== 'undefined' ? window.innerWidth : 1024,
    h: typeof window !== 'undefined' ? window.innerHeight : 768,
  }
}

function clampY(y: number): number {
  const { h } = viewport()
  const topLimit = 72 // 避开标题栏
  const bottomLimit = Math.max(topLimit, h - BALL_H - 16)
  return Math.max(topLimit, Math.min(y, bottomLimit))
}

function xForSide(target: DockSide): number {
  const { w } = viewport()
  return target === 'left' ? EDGE_MARGIN : w - BALL_W - EDGE_MARGIN
}

function applyDock(target: DockSide, y: number) {
  side.value = target
  ballX.value = xForSide(target)
  ballY.value = clampY(y)
}

function loadDock() {
  let savedY = Math.round((viewport().h - BALL_H) / 2)
  let savedSide: DockSide = 'right'
  try {
    const raw = localStorage.getItem(DOCK_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { side?: string; y?: number }
      if (parsed.side === 'left' || parsed.side === 'right') savedSide = parsed.side
      if (typeof parsed.y === 'number' && Number.isFinite(parsed.y)) savedY = parsed.y
    }
  } catch {
    // ignore
  }
  applyDock(savedSide, savedY)
}

function saveDock() {
  try {
    localStorage.setItem(DOCK_KEY, JSON.stringify({ side: side.value, y: ballY.value }))
  } catch {
    // ignore
  }
}

const ballStyle = computed(() => ({
  left: `${ballX.value}px`,
  top: `${ballY.value}px`,
  width: `${BALL_W}px`,
  height: `${BALL_H}px`,
}))

const popupStyle = computed(() => {
  const gap = 10
  const popupW = 268
  const horizontal = side.value === 'right'
    ? Math.max(EDGE_MARGIN, ballX.value - popupW - gap)
    : Math.min(viewport().w - popupW - EDGE_MARGIN, ballX.value + BALL_W + gap)
  const vertical = clampY(ballY.value - 40)
  return { left: `${horizontal}px`, top: `${vertical}px`, width: `${popupW}px` }
})

let pointerId: number | null = null
let startX = 0
let startY = 0
let originX = 0
let originY = 0
let moved = false

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0 && event.pointerType === 'mouse') return
  event.preventDefault()
  pointerId = event.pointerId
  startX = event.clientX
  startY = event.clientY
  originX = ballX.value
  originY = ballY.value
  moved = false
  try {
    ballEl.value?.setPointerCapture?.(event.pointerId)
  } catch {
    // 某些 WebView 下 setPointerCapture 可能失败，window 监听仍可兜底
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerCancel)
}

function onPointerMove(event: PointerEvent) {
  if (pointerId !== event.pointerId) return
  const dx = event.clientX - startX
  const dy = event.clientY - startY
  if (!moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
    moved = true
    dragging.value = true
    popupOpen.value = false
  }
  if (!moved) return
  const { w } = viewport()
  ballX.value = Math.max(EDGE_MARGIN, Math.min(originX + dx, w - BALL_W - EDGE_MARGIN))
  ballY.value = clampY(originY + dy)
}

function cleanupPointerListeners() {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerCancel)
  pointerId = null
}

function onPointerUp(event: PointerEvent) {
  if (pointerId !== event.pointerId) return
  cleanupPointerListeners()
  try {
    ballEl.value?.releasePointerCapture?.(event.pointerId)
  } catch {
    // ignore
  }
  if (moved) {
    const { w } = viewport()
    const nearest: DockSide = ballX.value + BALL_W / 2 < w / 2 ? 'left' : 'right'
    applyDock(nearest, ballY.value)
    saveDock()
    dragging.value = false
  } else {
    togglePopup()
  }
}

function onPointerCancel(event: PointerEvent) {
  if (pointerId !== event.pointerId) return
  cleanupPointerListeners()
  dragging.value = false
  applyDock(side.value, ballY.value)
}

function togglePopup() {
  popupOpen.value = !popupOpen.value
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!popupOpen.value) return
  const target = event.target
  if (target instanceof Element && target.closest('.audio-float-root')) return
  popupOpen.value = false
}

function onResize() {
  applyDock(side.value, ballY.value)
}

function returnToPlayer() {
  popupOpen.value = false
  if (!book.value) return
  // 若中途看了别的书，先把阅读视图切回正在播放的这本，再进入播放页。
  player.restorePlayingBook()
  void router.push('/reader')
}

function stop() {
  popupOpen.value = false
  player.stopPlayback()
}

onMounted(() => {
  loadDock()
  window.addEventListener('resize', onResize)
  document.addEventListener('pointerdown', onDocumentPointerDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerCancel)
})
</script>

<style scoped>
.audio-float-root {
  position: fixed;
  inset: 0;
  z-index: calc(var(--z-modal) + 5);
  pointer-events: none;
}
.float-ball {
  position: fixed;
  pointer-events: auto;
  border: 1px solid var(--color-border-light);
  border-radius: 14px;
  overflow: hidden;
  background: var(--color-bg-elevated);
  box-shadow: var(--shadow-2xl);
  cursor: grab;
  touch-action: none;
  user-select: none;
  transition: left .25s ease, top .12s ease, transform .15s ease;
}
.float-ball.dragging {
  cursor: grabbing;
  transition: none;
  transform: scale(1.06);
}
.float-ball :deep(.book-cover) {
  border-radius: 0;
}
.float-ball :deep(img) {
  -webkit-user-drag: none;
  user-drag: none;
  pointer-events: none;
}
.ball-playing-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-primary);
  box-shadow: 0 0 0 2px var(--color-bg-elevated);
}
.ball-progress {
  position: absolute;
  bottom: 0;
  left: 0;
  height: 3px;
  background: var(--color-primary);
  transition: width .3s linear;
}
.float-popup {
  position: fixed;
  pointer-events: auto;
  padding: 12px 14px 10px;
  border: 1px solid var(--color-border-light);
  border-radius: 16px;
  background: var(--color-bg-elevated);
  box-shadow: var(--shadow-2xl);
  color: var(--color-text);
}
.popup-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.popup-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.popup-copy strong {
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.popup-copy span {
  overflow: hidden;
  color: var(--color-text-secondary);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pop-close {
  flex: none;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}
.pop-close:hover { background: var(--color-bg-hover); }
.pop-close svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
.popup-meta {
  display: flex;
  justify-content: space-between;
  margin-top: 10px;
  color: var(--color-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.popup-progress { margin-top: 6px; }
.pop-seek {
  width: 100%;
  height: 4px;
  margin: 0;
  appearance: none;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--color-primary) var(--seek-progress, 0%),
    var(--color-border-light) var(--seek-progress, 0%)
  );
  cursor: pointer;
}
.pop-seek::-webkit-slider-thumb {
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--color-primary);
  border: 2px solid var(--color-bg-elevated);
}
.popup-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 18px;
  margin-top: 12px;
}
.pop-btn {
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}
.pop-btn:hover:not(:disabled) { background: var(--color-bg-hover); }
.pop-btn:disabled { opacity: .38; cursor: default; }
.pop-btn.play {
  width: 46px;
  height: 46px;
  background: var(--color-primary);
  color: var(--color-primary-contrast, #fff);
}
.pop-btn.play:hover { filter: brightness(1.08); }
.pop-btn svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pop-btn.play svg { fill: currentColor; stroke: none; }
.pop-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: pop-spin .75s linear infinite;
}
.popup-footer {
  display: flex;
  justify-content: space-between;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border-light);
}
.pop-text-btn {
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 11px;
  cursor: pointer;
}
.pop-text-btn:hover { color: var(--color-primary); }
.pop-text-btn.danger:hover { color: var(--color-error, #e05252); }
.float-pop-enter-active,
.float-pop-leave-active {
  transition: opacity .15s ease, transform .15s ease;
}
.float-pop-enter-from,
.float-pop-leave-to {
  opacity: 0;
  transform: scale(.94);
}
@keyframes pop-spin { to { transform: rotate(360deg); } }
</style>
