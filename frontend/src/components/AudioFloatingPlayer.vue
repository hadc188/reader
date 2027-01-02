<template>
  <div
    v-if="player.book"
    ref="root"
    class="audio-capsule"
    :class="{
      dragging,
      collapsed,
      'dock-left': dockSide === 'left',
      'dock-right': dockSide === 'right',
      'is-playing': player.isPlaying,
    }"
    :style="capsuleStyle"
    role="region"
    aria-label="后台有声书播放"
    :aria-expanded="!collapsed"
    @pointerdown="startDrag"
    @mouseenter="onMouseEnter"
    @mouseleave="onMouseLeave"
  >
    <button
      type="button"
      class="capsule-cover"
      :title="collapsed ? '展开播放控制' : `打开《${player.book.name}》播放页`"
      :aria-label="collapsed ? '展开后台播放控制' : `打开《${player.book.name}》播放页`"
      @click="onCoverClick"
    >
      <BookCover
        :name="player.book.name"
        :author="player.book.author"
        :cover-url="player.book.customCoverUrl || player.book.coverUrl"
        :origin="player.book.origin"
        variant="mini"
      />
    </button>

    <div class="capsule-body" :aria-hidden="collapsed">
      <button
        type="button"
        class="capsule-play"
        :aria-label="player.isPlaying ? '暂停' : '播放'"
        :title="player.isPlaying ? '暂停' : '播放'"
        @click="togglePlayback"
      >
        <svg v-if="player.isPlaying" viewBox="0 0 24 24" aria-hidden="true">
          <path class="pause-icon" d="M8 5v14M16 5v14" />
        </svg>
        <svg v-else viewBox="0 0 24 24" aria-hidden="true">
          <path class="play-icon" d="m8 5 11 7-11 7Z" />
        </svg>
      </button>

      <span class="capsule-ring" :style="{ '--progress-angle': `${progressPercent * 3.6}deg` }">
        <button
          type="button"
          class="capsule-stop"
          aria-label="停止并关闭"
          title="停止并关闭"
          @click="stopPlayback"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m7 7 10 10M17 7 7 17" />
          </svg>
        </button>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import BookCover from './BookCover.vue'
import { useAudioPlayerStore } from '../stores/audioPlayer'
import { useReaderStore } from '../stores/reader'
import { audioProgress } from '../utils/audioPlayback'

const STORAGE_KEY = 'audio-floating-player-position'
const CAPSULE_WIDTH = 160
const COLLAPSED_SIZE = 56
const EDGE_GAP = 8
const SNAP_DISTANCE = 72
const AUTO_COLLAPSE_DELAY = 3000

const player = useAudioPlayerStore()
const reader = useReaderStore()
const router = useRouter()

type DockSide = 'left' | 'right' | null

const root = ref<HTMLElement | null>(null)
const windowWidth = ref(typeof window === 'undefined' ? 1280 : window.innerWidth)
const x = ref(0)
const y = ref(0)
const positioned = ref(false)
const dockSide = ref<DockSide>(null)
const collapsed = ref(false)
const dragging = ref(false)

let pointerId: number | null = null
let startX = 0
let startY = 0
let originX = 0
let originY = 0
let moved = false
let hovered = false
let dragStartedCollapsed = false
let suppressActionClick = false
let collapseTimer: ReturnType<typeof setTimeout> | null = null

const progressPercent = computed(() =>
  audioProgress(player.currentTime, player.duration) * 100,
)
const expandedWidth = computed(() =>
  Math.min(CAPSULE_WIDTH, Math.max(COLLAPSED_SIZE, windowWidth.value - 16)),
)

const capsuleStyle = computed(() => {
  let left = x.value
  if (dragging.value) {
    left = x.value
  } else if (collapsed.value && dockSide.value === 'left') {
    left = -COLLAPSED_SIZE / 2
  } else if (collapsed.value && dockSide.value === 'right') {
    left = windowWidth.value - COLLAPSED_SIZE / 2
  } else if (!dragging.value && dockSide.value === 'left') {
    left = EDGE_GAP
  } else if (!dragging.value && dockSide.value === 'right') {
    left = windowWidth.value - expandedWidth.value - EDGE_GAP
  }
  return {
    left: `${left}px`,
    top: `${y.value}px`,
    width: `${collapsed.value ? COLLAPSED_SIZE : expandedWidth.value}px`,
    visibility: positioned.value ? 'visible' as const : 'hidden' as const,
  }
})

function clearCollapseTimer() {
  if (!collapseTimer) return
  clearTimeout(collapseTimer)
  collapseTimer = null
}

function scheduleCollapse() {
  clearCollapseTimer()
  if (collapsed.value || dragging.value || hovered) return
  collapseTimer = setTimeout(() => {
    collapseTimer = null
    if (!dragging.value && !hovered) collapsed.value = true
  }, AUTO_COLLAPSE_DELAY)
}

function clampY(nextY: number) {
  const height = root.value?.offsetHeight || 60
  return Math.max(EDGE_GAP, Math.min(nextY, window.innerHeight - height - EDGE_GAP))
}

function clampFloatingX(nextX: number) {
  const width = collapsed.value ? COLLAPSED_SIZE : expandedWidth.value
  const minimum = collapsed.value ? -COLLAPSED_SIZE / 2 : EDGE_GAP
  const maximum = collapsed.value
    ? windowWidth.value - COLLAPSED_SIZE / 2
    : windowWidth.value - width - EDGE_GAP
  return Math.max(minimum, Math.min(nextX, maximum))
}

function savePosition() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      x: x.value,
      y: y.value,
      side: dockSide.value,
      collapsed: collapsed.value,
    }))
  } catch {}
}

function expandControls() {
  clearCollapseTimer()
  if (!collapsed.value) return
  collapsed.value = false
  if (dockSide.value === 'left') x.value = EDGE_GAP
  else if (dockSide.value === 'right') {
    x.value = windowWidth.value - expandedWidth.value - EDGE_GAP
  }
}

function restorePosition() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as {
      x?: unknown
      y?: unknown
      side?: unknown
      collapsed?: unknown
    } | null
    if (typeof saved?.x === 'number' && typeof saved?.y === 'number') {
      dockSide.value = saved.side === 'left' || saved.side === 'right'
        ? saved.side
        : null
      collapsed.value = typeof saved.collapsed === 'boolean'
        ? saved.collapsed
        : Boolean(dockSide.value)
      x.value = dockSide.value === 'left'
        ? EDGE_GAP
        : dockSide.value === 'right'
          ? windowWidth.value - expandedWidth.value - EDGE_GAP
          : clampFloatingX(saved.x)
      y.value = clampY(saved.y)
      positioned.value = true
      return
    }
  } catch {}
  x.value = Math.max(EDGE_GAP, (windowWidth.value - expandedWidth.value) / 2)
  y.value = clampY(window.innerHeight - 88)
  positioned.value = true
}

function startDrag(event: PointerEvent) {
  if (event.button !== 0 && event.pointerType === 'mouse') return
  pointerId = event.pointerId
  startX = event.clientX
  startY = event.clientY
  moved = false
  dragging.value = true
  dragStartedCollapsed = collapsed.value
  clearCollapseTimer()

  if (collapsed.value && dockSide.value) {
    x.value = snapX(dockSide.value)
  }
  originX = x.value
  originY = y.value
  window.addEventListener('pointermove', onDrag)
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointercancel', endDrag)
}

function onDrag(event: PointerEvent) {
  if (pointerId !== event.pointerId) return
  const deltaX = event.clientX - startX
  const deltaY = event.clientY - startY
  if (Math.hypot(deltaX, deltaY) > 4) moved = true
  if (!moved) return
  x.value = clampFloatingX(originX + deltaX)
  y.value = clampY(originY + deltaY)
}

function endDrag(event: PointerEvent) {
  if (pointerId !== event.pointerId) return
  pointerId = null
  dragging.value = false
  window.removeEventListener('pointermove', onDrag)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', endDrag)
  if (!moved) {
    scheduleCollapse()
    return
  }

  const visualWidth = collapsed.value ? COLLAPSED_SIZE : root.value?.offsetWidth || expandedWidth.value
  const centerX = x.value + visualWidth / 2
  const nearLeft = x.value <= SNAP_DISTANCE
  const nearRight = windowWidth.value - (x.value + visualWidth) <= SNAP_DISTANCE

  if (nearLeft || nearRight) {
    dockSide.value = nearLeft ? 'left' : 'right'
    collapsed.value = true
    x.value = snapX(dockSide.value)
  } else {
    dockSide.value = null
    collapsed.value = dragStartedCollapsed
    const width = collapsed.value ? COLLAPSED_SIZE : expandedWidth.value
    const minimum = collapsed.value ? EDGE_GAP : EDGE_GAP
    const maximum = windowWidth.value - width - EDGE_GAP
    x.value = Math.max(minimum, Math.min(centerX - width / 2, maximum))
  }
  suppressActionClick = true
  setTimeout(() => {
    suppressActionClick = false
  }, 80)
  savePosition()
  scheduleCollapse()
}

function snapX(side: Exclude<DockSide, null>) {
  return side === 'left'
    ? -COLLAPSED_SIZE / 2
    : windowWidth.value - COLLAPSED_SIZE / 2
}

function onCoverClick() {
  if (suppressActionClick) return
  openPlayer()
}

function togglePlayback() {
  if (suppressActionClick) return
  void player.togglePlayback()
}

function stopPlayback() {
  if (suppressActionClick) return
  player.stop()
}

function onMouseEnter() {
  hovered = true
  clearCollapseTimer()
  expandControls()
}

function onMouseLeave() {
  hovered = false
  scheduleCollapse()
}

function openPlayer() {
  if (!player.book) return
  reader.book = { ...player.book }
  reader.chapters = player.chapters.map((chapter) => ({ ...chapter }))
  reader.currentIndex = player.currentIndex
  reader.content = ''
  reader.loading = false
  reader.chaptersLoading = false
  reader.bookLoadError = ''
  void router.push('/reader')
}

function onResize() {
  windowWidth.value = window.innerWidth
  y.value = clampY(y.value)
  if (!dockSide.value) {
    x.value = clampFloatingX(x.value)
  } else if (!collapsed.value) {
    x.value = dockSide.value === 'left'
      ? EDGE_GAP
      : windowWidth.value - expandedWidth.value - EDGE_GAP
  }
}

onMounted(() => {
  windowWidth.value = window.innerWidth
  restorePosition()
  scheduleCollapse()
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  clearCollapseTimer()
  window.removeEventListener('resize', onResize)
  window.removeEventListener('pointermove', onDrag)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', endDrag)
})
</script>

<style scoped>
.audio-capsule {
  --capsule-face: var(--color-bg-elevated);
  --capsule-content: var(--color-text);
  --capsule-muted: var(--color-text-secondary);
  --capsule-soft: var(--color-bg-hover);
  --capsule-line: var(--color-border-light);
  position: fixed;
  z-index: calc(var(--z-modal) + 4);
  height: 60px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  overflow: hidden;
  padding: 4px;
  border: 1px solid var(--capsule-line);
  border-radius: 30px;
  background: var(--capsule-face);
  color: var(--capsule-content);
  box-shadow: var(--shadow-2xl);
  cursor: grab;
  touch-action: none;
  user-select: none;
  transition:
    left .24s cubic-bezier(.2, .75, .2, 1),
    top .16s ease,
    width .28s cubic-bezier(.2, .75, .2, 1),
    padding .24s ease,
    border-radius .24s ease,
    box-shadow .24s ease;
}

.audio-capsule.dragging {
  cursor: grabbing;
  transition: none;
}

.audio-capsule.collapsed {
  padding: 3px;
  border-radius: 50%;
  box-shadow: var(--shadow-lg);
}

.capsule-cover {
  width: 50px;
  height: 50px;
  flex: none;
  display: grid;
  place-items: center;
  overflow: hidden;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--capsule-soft);
  cursor: pointer;
}

.capsule-cover :deep(.book-cover) {
  width: 100%;
  height: 100%;
  border-radius: 50%;
}

.audio-capsule.is-playing:not(.dragging) .capsule-cover :deep(.book-cover) {
  animation: capsule-cover-spin 20s linear infinite;
}

.capsule-body {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  padding: 0 4px 0 6px;
  opacity: 1;
  transform: translateX(0);
  transition: opacity .18s ease, transform .24s ease;
}

.audio-capsule.collapsed .capsule-body {
  flex: 0 1 0;
  width: 0;
  min-width: 0;
  overflow: hidden;
  padding: 0;
  opacity: 0;
  transform: translateX(-8px);
  pointer-events: none;
}

.capsule-play,
.capsule-stop {
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  color: var(--capsule-content);
  cursor: pointer;
}

.capsule-play {
  width: 40px;
  height: 40px;
  background: var(--capsule-soft);
}

.capsule-play:hover { background: color-mix(in srgb, var(--capsule-content) 15%, transparent); }
.capsule-play svg { width: 21px; height: 21px; }
.pause-icon { fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; }
.play-icon { fill: currentColor; stroke: none; }

.capsule-ring {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: conic-gradient(
    var(--capsule-muted) 0 var(--progress-angle),
    color-mix(in srgb, var(--capsule-muted) 25%, transparent) var(--progress-angle) 360deg
  );
}

.capsule-stop {
  width: 36px;
  height: 36px;
  background: var(--capsule-face);
}

.capsule-stop:hover { background: var(--capsule-soft); }
.capsule-stop svg { width: 19px; height: 19px; }
.capsule-stop path { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }

@keyframes capsule-cover-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .audio-capsule,
  .capsule-body { transition: none; }
  .audio-capsule.is-playing .capsule-cover :deep(.book-cover) { animation: none; }
}
</style>
