<template>
  <div class="audio-reader">
    <header class="audio-toolbar">
      <button type="button" class="toolbar-button" aria-label="返回" title="返回" @click="leaveReader">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      </button>
      <div class="toolbar-title">
        <strong>听书</strong>
        <span>{{ book?.name || '有声书' }}</span>
      </div>
      <button
        type="button"
        class="toolbar-button"
        :class="{ active: showCatalog }"
        aria-label="播放目录"
        title="播放目录"
        :aria-expanded="showCatalog"
        @click="toggleCatalog"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
    </header>

    <main class="audio-stage">
      <section v-if="book" class="player-card">
        <div class="artwork-wrap">
          <div class="artwork-glow" aria-hidden="true" />
          <div class="artwork">
            <BookCover
              :name="book.name"
              :author="book.author"
              :cover-url="book.customCoverUrl || book.coverUrl"
              :origin="book.origin"
              variant="large"
            />
          </div>
        </div>

        <div class="player-content">
          <div class="book-heading">
            <span class="eyebrow">有声书</span>
            <h1 :title="book.name">{{ book.name }}</h1>
            <p :title="book.author">{{ book.author || '佚名' }}</p>
          </div>

          <div class="now-playing">
            <div class="now-playing-copy">
              <span>正在播放</span>
              <strong :title="chapter?.title">{{ chapter?.title || '正在加载目录…' }}</strong>
            </div>
            <span v-if="chapter?.tag" class="chapter-duration">{{ chapter.tag }}</span>
          </div>

          <div class="timeline">
            <input
              class="seek-slider"
              type="range"
              min="0"
              :max="Math.max(duration, 0)"
              step="1"
              :value="currentTime"
              :disabled="!duration || loadingSource"
              aria-label="播放进度"
              :style="{ '--seek-progress': `${progressPercent}%` }"
              @input="seekFromInput"
            >
            <div class="timeline-times">
              <span>{{ formatAudioTime(currentTime) }}</span>
              <span>{{ formatAudioTime(duration) }}</span>
            </div>
          </div>

          <div class="transport">
            <button
              type="button"
              class="skip-button"
              :disabled="!player.hasPrevious || loadingSource"
              aria-label="上一集"
              title="上一集"
              @click="previousChapter"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 6 10 6-10 6Z" />
                <path d="M18 6v12" />
              </svg>
            </button>
            <button
              type="button"
              class="play-button"
              :class="{ buffering: loadingSource || buffering }"
              :disabled="!chapter"
              :aria-label="isPlaying ? '暂停' : '播放'"
              :title="isPlaying ? '暂停' : '播放'"
              @click="togglePlayback"
            >
              <span v-if="loadingSource || buffering" class="spinner" aria-hidden="true" />
              <svg v-else-if="isPlaying" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 5v14M17 5v14" />
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <path d="m8 5 11 7-11 7Z" />
              </svg>
            </button>
            <button
              type="button"
              class="skip-button"
              :disabled="!player.hasNext || loadingSource"
              aria-label="下一集"
              title="下一集"
              @click="nextChapter"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m18 6-10 6 10 6Z" />
                <path d="M6 6v12" />
              </svg>
            </button>
          </div>

          <div class="player-meta">
            <span>{{ sourceName }}</span>
            <span v-if="store.chapters.length">第 {{ pageIndex + 1 }} / {{ store.chapters.length }} 集</span>
          </div>

          <div class="player-actions">
            <button
              v-if="canAddToShelf"
              type="button"
              class="text-button shelf-button"
              :disabled="addingToShelf"
              @click="addCurrentBookToShelf"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              {{ addingToShelf ? '正在加入…' : '加入书架' }}
            </button>
            <div class="rate-control" :class="{ expanded: showRatePicker }">
              <button
                type="button"
                class="rate-trigger"
                :aria-expanded="showRatePicker"
                aria-controls="audio-rate-picker"
                @click="showRatePicker = !showRatePicker"
              >
                {{ rateLabel }}×
              </button>
              <div v-if="showRatePicker" id="audio-rate-picker" class="rate-slider-wrap">
                <input
                  class="rate-slider"
                  type="range"
                  :min="AUDIO_MIN_PLAYBACK_RATE"
                  :max="AUDIO_MAX_PLAYBACK_RATE"
                  :step="AUDIO_PLAYBACK_RATE_STEP"
                  :value="playbackRate"
                  aria-label="自定义播放速度"
                  @input="setPlaybackRateFromInput"
                >
              </div>
            </div>
            <button type="button" class="text-button" :disabled="loadingSource" @click="player.reloadPlayback()">
              重新获取播放地址
            </button>
          </div>

          <p v-if="errorMessage" class="player-message" role="alert">{{ errorMessage }}</p>
        </div>
      </section>

      <section v-else class="empty-player">
        <span class="spinner large" aria-hidden="true" />
        <p>{{ store.bookLoadError || '正在打开有声书…' }}</p>
        <button type="button" class="text-button" @click="leaveReader">返回书架</button>
      </section>
    </main>

    <aside v-if="showCatalog" class="catalog-drawer" aria-label="播放目录">
      <div class="catalog-header">
        <div>
          <strong>播放目录</strong>
          <span v-if="store.chapters.length">
            {{ catalogQuery.trim()
              ? `${filteredCatalogChapters.length} / ${store.chapters.length} 集`
              : `共 ${store.chapters.length} 集` }}
          </span>
        </div>
        <button type="button" aria-label="关闭播放目录" title="关闭" @click="showCatalog = false">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div class="catalog-search">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-4-4" />
        </svg>
        <input
          ref="catalogSearchInput"
          v-model="catalogQuery"
          type="search"
          placeholder="搜索集数或标题"
          aria-label="搜索播放目录"
          @input="onCatalogQueryInput"
          @keydown.esc.prevent.stop="onCatalogSearchEscape"
        >
        <button
          v-if="catalogQuery"
          type="button"
          aria-label="清空搜索"
          title="清空"
          @click="clearCatalogQuery"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div ref="catalogScroller" class="catalog-list" @scroll.passive="onCatalogScroll">
        <div
          v-if="filteredCatalogChapters.length"
          class="catalog-spacer"
          :style="{ height: `${filteredCatalogChapters.length * CATALOG_ROW_HEIGHT}px` }"
        >
          <div
            class="catalog-window"
            :style="{ transform: `translateY(${catalogStart * CATALOG_ROW_HEIGHT}px)` }"
          >
            <button
              v-for="item in visibleCatalogChapters"
              :key="item.index"
              type="button"
              class="catalog-item"
              :class="{ current: item.index === pageIndex, read: store.isChapterRead(item.index) }"
              @click="selectChapter(item.index)"
            >
              <span class="catalog-index">{{ String(item.index + 1).padStart(2, '0') }}</span>
              <span class="catalog-copy">
                <strong>{{ item.title }}</strong>
                <small v-if="item.tag">{{ item.tag }}</small>
              </span>
              <span v-if="item.index === pageIndex && isPlaying" class="playing-bars" aria-label="正在播放">
                <i /><i /><i />
              </span>
            </button>
          </div>
        </div>
        <div
          v-else-if="!store.chaptersLoading && catalogQuery.trim()"
          class="catalog-empty"
        >
          没有匹配的剧集
        </div>
        <div v-if="store.chaptersLoading" class="catalog-loading">
          <span class="spinner" aria-hidden="true" />
          <span>正在加载目录…</span>
        </div>
      </div>
    </aside>
    <div v-if="showCatalog" class="drawer-backdrop" @click="showCatalog = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'
import { getBookInfo } from '../api/bookshelf'
import BookCover from '../components/BookCover.vue'
import { useAppStore } from '../stores/app'
import { useAudioPlayerStore } from '../stores/audioPlayer'
import { useBookshelfStore } from '../stores/bookshelf'
import { useReaderStore } from '../stores/reader'
import { useSourceStore } from '../stores/source'
import type { Book } from '../types'
import {
  AUDIO_MAX_PLAYBACK_RATE,
  AUDIO_MIN_PLAYBACK_RATE,
  AUDIO_PLAYBACK_RATE_STEP,
  audioProgress,
  formatAudioTime,
} from '../utils/audioPlayback'
import { isLocalBook } from '../utils/localBook'
import { canAddCurrentBookToShelf, resolveShelfMembership } from '../utils/readerShelf'
import { resolveReaderReturnPath } from '../utils/readerReturn'

const store = useReaderStore()
const player = useAudioPlayerStore()
const sourceStore = useSourceStore()
const shelfStore = useBookshelfStore()
const appStore = useAppStore()
const router = useRouter()

const {
  isPlaying,
  loadingSource,
  buffering,
  currentTime,
  duration,
  playbackRate,
  playbackError,
} = storeToRefs(player)
const showCatalog = ref(false)
const showRatePicker = ref(false)
const catalogQuery = ref('')
const addingToShelf = ref(false)
const catalogScroller = ref<HTMLElement | null>(null)
const catalogSearchInput = ref<HTMLInputElement | null>(null)
const catalogScrollTop = ref(0)
const catalogViewportHeight = ref(640)

const CATALOG_ROW_HEIGHT = 64
const CATALOG_OVERSCAN = 5

const book = computed(() => store.book)
const chapter = computed(() =>
  player.book?.bookUrl === book.value?.bookUrl
    ? player.currentChapter
    : store.currentChapter,
)
const pageIndex = computed(() =>
  player.book?.bookUrl === book.value?.bookUrl
    ? player.currentIndex
    : store.currentIndex,
)
const sourceName = computed(() => {
  const currentBook = book.value
  if (!currentBook) return ''
  return currentBook.originName
    || sourceStore.sources.find((source) => source.bookSourceUrl.replace(/\/+$/, '') === currentBook.origin.replace(/\/+$/, ''))?.bookSourceName
    || currentBook.origin
})
const progressPercent = computed(() => audioProgress(currentTime.value, duration.value) * 100)
const errorMessage = computed(() => playbackError.value || store.bookLoadError || '')
const rateLabel = computed(() => playbackRate.value.toFixed(2).replace(/\.?0+$/, ''))
const filteredCatalogChapters = computed(() => {
  const query = catalogQuery.value.trim().toLowerCase()
  if (!query) return store.chapters
  return store.chapters.filter((item) =>
    item.title.toLowerCase().includes(query)
    || String(item.index + 1).includes(query),
  )
})
const catalogStart = computed(() => Math.max(
  0,
  Math.floor(catalogScrollTop.value / CATALOG_ROW_HEIGHT) - CATALOG_OVERSCAN,
))
const visibleCatalogChapters = computed(() => {
  const visibleRows = Math.ceil(catalogViewportHeight.value / CATALOG_ROW_HEIGHT)
    + CATALOG_OVERSCAN * 2
  return filteredCatalogChapters.value.slice(catalogStart.value, catalogStart.value + visibleRows)
})
const shelfMembership = computed(() => resolveShelfMembership(book.value, {
  books: shelfStore.books,
  loaded: shelfStore.loaded,
  loading: shelfStore.loading,
}))
const canAddToShelf = computed(() => canAddCurrentBookToShelf(shelfMembership.value, {
  readonly: appStore.isWebMode || isLocalBook(book.value),
}))

async function togglePlayback() {
  await player.togglePlayback()
}

function previousChapter() {
  showCatalog.value = false
  player.previousChapter()
}

function nextChapter() {
  showCatalog.value = false
  player.nextChapter()
}

function selectChapter(index: number) {
  showCatalog.value = false
  player.selectChapter(index)
}

function seekFromInput(event: Event) {
  player.seekTo(Number((event.target as HTMLInputElement).value))
}

function setPlaybackRateFromInput(event: Event) {
  player.setPlaybackRate((event.target as HTMLInputElement).value)
}

async function addCurrentBookToShelf() {
  const currentBook = book.value
  if (!currentBook || addingToShelf.value || !canAddToShelf.value) return
  addingToShelf.value = true
  try {
    const latest = await getBookInfo(currentBook.bookUrl, currentBook.origin).catch(() => null)
    const merged: Book = latest ? { ...currentBook, ...latest } : { ...currentBook }
    await shelfStore.addBook({
      ...merged,
      durChapterIndex: pageIndex.value,
      durChapterTitle: store.currentChapter?.title || merged.durChapterTitle,
      durChapterTime: Date.now(),
    })
    appStore.showToast(`已将《${currentBook.name}》加入书架`, 'success')
  } catch (error) {
    appStore.showToast((error as Error).message || '加入书架失败', 'error')
  } finally {
    addingToShelf.value = false
  }
}

function onCatalogScroll(event: Event) {
  catalogScrollTop.value = (event.target as HTMLElement).scrollTop
}

function resetCatalogScroll() {
  const scroller = catalogScroller.value
  if (scroller) scroller.scrollTop = 0
  catalogScrollTop.value = 0
}

function onCatalogQueryInput() {
  resetCatalogScroll()
}

function clearCatalogQuery() {
  catalogQuery.value = ''
  resetCatalogScroll()
  void nextTick(() => catalogSearchInput.value?.focus())
}

function onCatalogSearchEscape() {
  if (catalogQuery.value) clearCatalogQuery()
  else showCatalog.value = false
}

function openCatalog() {
  catalogQuery.value = ''
  const target = Math.max(
    0,
    pageIndex.value * CATALOG_ROW_HEIGHT + 10 - catalogViewportHeight.value / 2,
  )
  catalogScrollTop.value = target
  showRatePicker.value = false
  showCatalog.value = true
  void nextTick(() => {
    const scroller = catalogScroller.value
    if (!scroller) return
    catalogViewportHeight.value = scroller.clientHeight || catalogViewportHeight.value
    scroller.scrollTop = target
    catalogScrollTop.value = scroller.scrollTop
  })
}

function toggleCatalog() {
  if (showCatalog.value) showCatalog.value = false
  else openCatalog()
}

async function leaveReader() {
  player.persistProgress()
  router.replace(resolveReaderReturnPath())
}

function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName)) return
  if (event.code === 'Space') {
    event.preventDefault()
    void togglePlayback()
  } else if (event.key === 'Escape') {
    if (showRatePicker.value) showRatePicker.value = false
    else if (showCatalog.value) showCatalog.value = false
    else void leaveReader()
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    nextChapter()
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    previousChapter()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    player.seekTo(currentTime.value + 15)
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    player.seekTo(currentTime.value - 15)
  }
}

function onDocumentClick(event: MouseEvent) {
  if (!showRatePicker.value) return
  const target = event.target
  if (target instanceof Element && target.closest('.rate-control')) return
  showRatePicker.value = false
}

watch(
  () => [store.book?.bookUrl || '', store.chapters.length, store.loading] as const,
  ([bookUrl, chapterCount, loading]) => {
    const currentBook = store.book
    if (!currentBook || !bookUrl || !chapterCount || loading) return
    void player.openBook(
      currentBook,
      store.chapters,
      store.currentIndex,
      store.chapterScrollProgress,
      store.content,
    )
  },
  { immediate: true },
)

watch(
  () => player.currentIndex,
  (index) => {
    if (player.book?.bookUrl !== store.book?.bookUrl || index === store.currentIndex) return
    const progress = player.duration > 0
      ? audioProgress(player.currentTime, player.duration)
      : 0
    store.setActiveChapterState(index, store.content, progress)
  },
)

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('click', onDocumentClick)
  appStore.startReadingSession(store.book?.bookUrl, store.book?.name, store.book?.author)
  void shelfStore.fetchBooks({ prefetch: false }).catch(() => undefined)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  document.removeEventListener('click', onDocumentClick)
  player.persistProgress()
  appStore.stopReadingSession()
})
</script>

<style scoped>
.audio-reader {
  --audio-bg: var(--color-bg);
  --audio-panel: var(--color-bg-elevated);
  --audio-line: var(--color-border-light);
  --audio-text: var(--color-text);
  --audio-muted: var(--color-text-secondary);
  --audio-accent: var(--color-primary);
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background:
    linear-gradient(to bottom, var(--color-bg) 0, var(--color-bg) 96px, transparent 190px),
    radial-gradient(
      circle at 22% 18%,
      color-mix(in srgb, var(--color-primary) 13%, transparent),
      transparent 39%
    ),
    radial-gradient(
      circle at 82% 78%,
      color-mix(in srgb, var(--color-accent) 10%, transparent),
      transparent 35%
    ),
    var(--audio-bg);
  color: var(--audio-text);
  transition: background-color var(--duration-normal), color var(--duration-normal);
}
.audio-toolbar {
  position: relative;
  z-index: 20;
  height: calc(64px + var(--safe-area-top));
  box-sizing: border-box;
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 44px;
  align-items: center;
  gap: 10px;
  padding: var(--safe-area-top) calc(16px + var(--safe-area-right)) 0 calc(16px + var(--safe-area-left));
}
.toolbar-button {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: var(--color-bg-hover);
  color: var(--audio-text);
  cursor: pointer;
  transition: background var(--duration-fast), color var(--duration-fast);
}
.toolbar-button:hover,
.toolbar-button.active { background: var(--color-bg-active); }
.toolbar-button svg,
.skip-button svg,
.play-button svg,
.catalog-header svg {
  width: 21px;
  height: 21px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.toolbar-title {
  min-width: 0;
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 8px;
}
.toolbar-title strong { font-size: 15px; letter-spacing: .08em; }
.toolbar-title span {
  overflow: hidden;
  color: var(--audio-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.audio-stage {
  height: calc(100% - 64px - var(--safe-area-top));
  overflow-y: auto;
  display: grid;
  place-items: center;
  padding: 24px 28px calc(34px + var(--safe-area-bottom));
  box-sizing: border-box;
}
.player-card {
  width: min(1040px, 100%);
  display: grid;
  grid-template-columns: minmax(260px, 390px) minmax(0, 1fr);
  align-items: center;
  gap: clamp(34px, 6vw, 82px);
}
.artwork-wrap { position: relative; }
.artwork-glow {
  position: absolute;
  inset: 12% 8% -8%;
  border-radius: 50%;
  background: color-mix(in srgb, var(--color-primary) 30%, transparent);
  filter: blur(44px);
  opacity: .72;
}
.artwork {
  position: relative;
  width: 100%;
  aspect-ratio: 1;
  overflow: hidden;
  border: 1px solid var(--audio-line);
  border-radius: 28px;
  box-shadow: var(--shadow-2xl);
  transform: translateZ(0);
}
.player-content { min-width: 0; }
.book-heading .eyebrow {
  display: inline-block;
  margin-bottom: 12px;
  color: var(--audio-accent);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: .18em;
}
.book-heading h1 {
  margin: 0;
  font-size: clamp(25px, 3.2vw, 42px);
  line-height: 1.2;
  letter-spacing: -.025em;
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.book-heading p {
  margin: 12px 0 0;
  color: var(--audio-muted);
  font-size: 14px;
}
.now-playing {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 28px;
  padding: 16px 18px;
  border: 1px solid var(--audio-line);
  border-radius: 18px;
  background: var(--audio-panel);
  box-shadow: var(--shadow-xs);
}
.now-playing-copy { min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.now-playing-copy span { color: var(--audio-muted); font-size: 11px; letter-spacing: .08em; }
.now-playing-copy strong {
  overflow: hidden;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chapter-duration {
  flex-shrink: 0;
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--color-bg-sunken);
  color: var(--audio-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.timeline { margin-top: 24px; }
.seek-slider {
  width: 100%;
  height: 18px;
  margin: 0;
  appearance: none;
  background: transparent;
  cursor: pointer;
}
.seek-slider::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--audio-accent) 0,
    var(--audio-accent) var(--seek-progress),
    var(--color-border) var(--seek-progress),
    var(--color-border) 100%
  );
}
.seek-slider::-webkit-slider-thumb {
  width: 14px;
  height: 14px;
  margin-top: -5px;
  appearance: none;
  border: 3px solid var(--audio-accent);
  border-radius: 50%;
  background: var(--color-bg-elevated);
  box-shadow: var(--shadow-sm);
}
.seek-slider:disabled { cursor: default; opacity: .5; }
.timeline-times {
  display: flex;
  justify-content: space-between;
  margin-top: 2px;
  color: var(--audio-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.transport {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 28px;
  margin-top: 18px;
}
.skip-button,
.play-button {
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  cursor: pointer;
}
.skip-button {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  border: 1px solid var(--audio-line);
  background: var(--audio-panel);
  color: var(--audio-text);
  box-shadow: var(--shadow-xs);
}
.skip-button:hover:not(:disabled) { background: var(--color-bg-hover); }
.skip-button:disabled { cursor: default; opacity: .32; }
.play-button {
  width: 70px;
  height: 70px;
  border-radius: 50%;
  background: var(--audio-accent);
  color: var(--color-text-inverse);
  box-shadow: 0 12px 30px color-mix(in srgb, var(--audio-accent) 34%, transparent);
}
.play-button svg { width: 27px; height: 27px; stroke-width: 2; }
.play-button:disabled { cursor: default; opacity: .45; }
.player-meta {
  display: flex;
  justify-content: center;
  gap: 10px;
  margin-top: 21px;
  color: var(--audio-muted);
  font-size: 11px;
}
.player-meta span + span::before { content: '·'; margin-right: 10px; }
.player-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 13px;
}
.text-button {
  height: 32px;
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  padding: 0 11px;
  border: 1px solid var(--audio-line);
  border-radius: 9px;
  background: var(--audio-panel);
  color: var(--audio-muted);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: background var(--duration-fast), border-color var(--duration-fast), color var(--duration-fast);
}
.text-button:hover:not(:disabled) { color: var(--audio-text); background: var(--color-bg-hover); }
.text-button:disabled { cursor: default; opacity: .45; }
.shelf-button {
  gap: 5px;
  border-color: var(--color-primary-border);
  background: var(--color-primary-bg);
  color: var(--color-primary-soft-text);
  font-weight: 600;
}
.shelf-button:hover:not(:disabled) {
  border-color: var(--color-primary);
  background: var(--color-primary-soft-bg-hover);
  color: var(--color-primary);
}
.shelf-button svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
.rate-control {
  height: 32px;
  display: flex;
  align-items: center;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--audio-line);
  border-radius: 9px;
  background: var(--color-bg-elevated);
  transition: border-color var(--duration-fast), box-shadow var(--duration-fast);
}
.rate-control.expanded {
  border-color: var(--color-primary-border);
  box-shadow: var(--shadow-xs);
}
.rate-trigger {
  height: 100%;
  display: flex;
  align-items: center;
  padding: 0 11px;
  border: 0;
  background: transparent;
  color: var(--audio-muted);
  font: inherit;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: color var(--duration-fast), background var(--duration-fast);
}
.rate-trigger:hover {
  background: var(--color-bg-hover);
  color: var(--audio-text);
}
.rate-control.expanded .rate-trigger {
  border-right: 1px solid var(--audio-line);
  background: var(--color-selected-bg);
  color: var(--color-primary);
  font-weight: 700;
}
.rate-slider-wrap {
  width: 180px;
  height: 100%;
  display: flex;
  align-items: center;
  padding: 0 12px 0 5px;
  box-sizing: border-box;
  animation: rate-slide-in .18s var(--ease-out);
}
.rate-slider {
  width: 100%;
  height: 18px;
  margin: 0;
  accent-color: var(--audio-accent);
  cursor: pointer;
}
.player-message {
  margin: 14px 0 0;
  color: var(--color-danger);
  font-size: 12px;
  line-height: 1.5;
  text-align: center;
}
.empty-player {
  display: grid;
  justify-items: center;
  gap: 14px;
  color: var(--audio-muted);
}
.spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--color-border);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: spin .75s linear infinite;
}
.spinner.large { width: 28px; height: 28px; }
.catalog-drawer {
  position: absolute;
  z-index: 40;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(420px, 92vw);
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--audio-line);
  background: var(--color-bg-elevated);
  box-shadow: var(--shadow-2xl);
}
.catalog-header {
  min-height: 72px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: calc(8px + var(--safe-area-top)) 18px 8px 22px;
  border-bottom: 1px solid var(--audio-line);
}
.catalog-header > div { display: flex; flex-direction: column; gap: 3px; }
.catalog-header strong { font-size: 16px; }
.catalog-header span { color: var(--audio-muted); font-size: 11px; }
.catalog-header button {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--audio-text);
  cursor: pointer;
}
.catalog-header button:hover { background: var(--color-bg-hover); }
.catalog-search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  margin: 12px 14px 4px;
  padding: 0 8px 0 12px;
  border: 1px solid var(--audio-line);
  border-radius: 12px;
  background: var(--audio-panel);
  color: var(--audio-muted);
  transition: border-color var(--duration-fast), box-shadow var(--duration-fast);
}
.catalog-search:focus-within {
  border-color: var(--audio-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--audio-accent) 14%, transparent);
}
.catalog-search > svg {
  width: 16px;
  height: 16px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
.catalog-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--audio-text);
  font: inherit;
  font-size: 13px;
}
.catalog-search input::placeholder { color: var(--color-text-tertiary); }
.catalog-search input::-webkit-search-cancel-button { display: none; }
.catalog-search button {
  width: 28px;
  height: 28px;
  flex: none;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--audio-muted);
  cursor: pointer;
}
.catalog-search button:hover {
  background: var(--color-bg-hover);
  color: var(--audio-text);
}
.catalog-search button svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
.catalog-list {
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--color-text-tertiary) transparent;
}
.catalog-spacer {
  position: relative;
  margin: 10px 8px calc(18px + var(--safe-area-bottom));
}
.catalog-window {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  will-change: transform;
}
.catalog-item {
  width: 100%;
  height: 64px;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) 24px;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--audio-text);
  text-align: left;
  cursor: pointer;
}
.catalog-item:hover { background: var(--color-bg-hover); }
.catalog-item.current { background: var(--color-selected-bg); }
.catalog-index {
  color: var(--color-text-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.catalog-item.current .catalog-index { color: var(--audio-accent); }
.catalog-copy { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.catalog-copy strong {
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.catalog-item.current .catalog-copy strong { color: var(--color-primary-soft-text); }
.catalog-item.read:not(.current) .catalog-copy strong { color: var(--color-text-tertiary); }
.catalog-copy small { color: var(--color-text-tertiary); font-size: 10px; }
.playing-bars {
  height: 16px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 2px;
}
.playing-bars i {
  width: 2px;
  border-radius: 2px;
  background: var(--audio-accent);
  animation: bars .9s ease-in-out infinite alternate;
}
.playing-bars i:nth-child(1) { height: 6px; }
.playing-bars i:nth-child(2) { height: 14px; animation-delay: -.3s; }
.playing-bars i:nth-child(3) { height: 9px; animation-delay: -.6s; }
.catalog-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px;
  color: var(--audio-muted);
  font-size: 12px;
}
.catalog-empty {
  display: grid;
  place-items: center;
  min-height: 180px;
  padding: 24px;
  color: var(--audio-muted);
  font-size: 13px;
}
.drawer-backdrop {
  position: absolute;
  z-index: 30;
  inset: 0;
  background: color-mix(in srgb, #000 38%, transparent);
}
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes bars { from { transform: scaleY(.45); } to { transform: scaleY(1); } }
@keyframes rate-slide-in {
  from { width: 0; opacity: 0; }
  to { width: 180px; opacity: 1; }
}
@media (max-width: 760px) {
  .audio-stage { padding: 12px 20px 28px; }
  .player-card {
    grid-template-columns: 1fr;
    gap: 25px;
    width: min(430px, 100%);
  }
  .artwork-wrap { width: min(100%, 310px); margin: 0 auto; }
  .artwork { border-radius: 22px; }
  .player-content { width: 100%; }
  .book-heading { text-align: center; }
  .book-heading h1 { font-size: 24px; }
}
@media (max-height: 690px) and (min-width: 761px) {
  .audio-stage { padding-top: 10px; padding-bottom: 20px; }
  .player-card { grid-template-columns: minmax(220px, 300px) minmax(0, 1fr); }
  .now-playing { margin-top: 18px; }
  .timeline { margin-top: 16px; }
  .transport { margin-top: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  .spinner,
  .playing-bars i { animation-duration: 1.8s; }
  .rate-slider-wrap { animation: none; }
}
</style>
