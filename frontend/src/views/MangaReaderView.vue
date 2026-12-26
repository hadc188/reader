<template>
  <div
    class="manga-reader"
    :class="{
      'chrome-visible': showChrome,
      'width-fit': settings.widthMode === 'fit',
      'width-custom': settings.widthMode === 'custom',
    }"
    :style="readerStyle"
    @click="onReaderClick"
  >
    <header v-if="showChrome" class="manga-toolbar" @click.stop>
      <button class="toolbar-button" type="button" aria-label="返回" title="返回" @click="leaveReader">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      </button>
      <div class="chapter-heading">
        <strong>{{ book?.name || '漫画' }}</strong>
        <span>{{ store.displayChapterTitle }}</span>
      </div>
      <div class="toolbar-actions">
        <button
          class="toolbar-button"
          :class="{ spinning: store.loading }"
          type="button"
          :aria-label="store.loading ? '正在刷新本章' : '刷新本章'"
          :title="store.loading ? '正在刷新本章' : '刷新本章'"
          :disabled="store.loading"
          @click="reloadCurrentChapter"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.34-5.66L20 9" />
            <path d="M20 4v5h-5" />
          </svg>
        </button>
        <button
          class="toolbar-button"
          :class="{ active: showSettings }"
          type="button"
          aria-label="漫画设置"
          title="漫画设置"
          :aria-expanded="showSettings"
          @click="toggleSettings"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
            <circle cx="16" cy="7" r="2" />
            <circle cx="8" cy="17" r="2" />
          </svg>
        </button>
        <button
          class="toolbar-button"
          :class="{ active: showCatalog }"
          type="button"
          aria-label="目录"
          title="目录"
          :aria-expanded="showCatalog"
          @click="toggleCatalog"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </div>
    </header>

    <main ref="scroller" class="manga-scroll" @scroll.passive="onScroll">
      <div v-if="images.length" class="manga-pages">
        <div
          v-for="(image, index) in images"
          :key="`${chapterKey}-${index}-${retryTokens[index] || 0}`"
          :ref="(element) => setImageRef(element, index)"
          class="manga-page-frame"
          :class="{ active: index === activePage, failed: failedPages.has(index) }"
        >
          <img
            class="manga-page"
            :src="image.src + (retryTokens[index] ? `&retry=${retryTokens[index]}` : '')"
            :alt="`${store.displayChapterTitle} 第 ${index + 1} 页`"
            :loading="index < 3 ? 'eager' : 'lazy'"
            decoding="async"
            draggable="false"
            @click.stop="onImageClick(index)"
            @load="onImageLoad(index, $event)"
            @error="onImageError(index)"
          />
          <button
            v-if="failedPages.has(index)"
            class="page-error"
            type="button"
            @click.stop="retryImage(index)"
          >
            <span>图片加载失败</span>
            <small>点击重试</small>
          </button>
        </div>
      </div>

      <section v-else-if="!store.loading" class="empty-chapter">
        <p>本章没有可显示的图片</p>
        <div class="empty-actions">
          <button type="button" :disabled="!store.hasPrev" @click="store.prevChapter()">上一章</button>
          <button type="button" @click="reloadCurrentChapter">重新解析</button>
          <button type="button" :disabled="!store.hasNext" @click="store.nextChapter()">下一章</button>
        </div>
      </section>

      <div v-if="images.length" class="chapter-footer" @click.stop>
        <button type="button" :disabled="!store.hasPrev || store.loading" @click="store.prevChapter()">
          上一章
        </button>
        <span>本章完</span>
        <button type="button" :disabled="!store.hasNext || store.loading" @click="store.nextChapter()">
          下一章
        </button>
      </div>
    </main>

    <div v-if="store.loading" class="loading-mask">
      <span class="spinner" />
      <p>{{ loadingText }}</p>
    </div>

    <footer v-if="showChrome && images.length" class="manga-controls" @click.stop>
      <div class="controls-inner">
        <div class="progress-panel">
          <div class="progress-meta">
            <strong>{{ activePage + 1 }}</strong>
            <span>/ {{ images.length }} 页</span>
            <span class="chapter-position">{{ chapterProgressLabel }}</span>
          </div>
          <div class="progress-track"><i :style="{ width: `${pageProgress}%` }" /></div>
        </div>
        <div class="control-actions">
          <button type="button" :disabled="!store.hasPrev || store.loading" @click="store.prevChapter()">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
            上一章
          </button>
          <button type="button" :disabled="!store.hasNext || store.loading" @click="store.nextChapter()">
            下一章
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
          </button>
        </div>
      </div>
    </footer>

    <aside v-if="showCatalog" class="catalog-drawer" @click.stop>
      <div class="catalog-header">
        <strong>目录 · {{ store.chapters.length }} 章</strong>
        <button type="button" aria-label="关闭目录" @click="showCatalog = false">×</button>
      </div>
      <div class="catalog-list">
        <button
          v-for="chapter in store.chapters"
          :key="chapter.index"
          type="button"
          :class="{ current: chapter.index === store.currentIndex }"
          @click="openChapter(chapter.index)"
        >
          <span>{{ chapter.title }}</span>
          <small v-if="chapter.url && readChapterIndices.has(chapter.index)">已读</small>
        </button>
      </div>
    </aside>
    <MangaSettingsPanel
      v-if="showSettings"
      :settings="settings"
      @close="showSettings = false"
      @reset="resetSettings"
      @update="updateSettings"
    />
    <div v-if="showCatalog || showSettings" class="drawer-backdrop" @click.stop="closePanels" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useReaderStore } from '../stores/reader'
import { useBookshelfStore } from '../stores/bookshelf'
import MangaSettingsPanel from '../components/reader/MangaSettingsPanel.vue'
import { extractMangaImages, mangaImageCssWidth, type MangaImagePage } from '../utils/mangaImages'
import {
  createDefaultMangaReaderSettings,
  loadMangaReaderSettings,
  normalizeMangaReaderSettings,
  saveMangaReaderSettings,
  type MangaReaderSettings,
} from '../utils/mangaReaderSettings'
import { resolveReaderReturnPath } from '../utils/readerReturn'

const store = useReaderStore()
const shelfStore = useBookshelfStore()
const router = useRouter()

const book = computed(() => store.book)
const images = ref<MangaImagePage[]>([])
const scroller = ref<HTMLElement | null>(null)
const imageElements: Array<HTMLElement | null> = []
const activePage = ref(0)
const showChrome = ref(true)
const showCatalog = ref(false)
const showSettings = ref(false)
const settings = ref<MangaReaderSettings>(loadMangaReaderSettings())
const failedPages = ref(new Set<number>())
const retryTokens = ref<number[]>([])
let scrollFrame = 0
let restoreToken = 0
let progressTimer: ReturnType<typeof setTimeout> | null = null

const loadingText = computed(() => {
  if (store.loadStage === 'fetching') return '正在获取章节…'
  if (store.loadStage === 'parsing') return '正在解析图片…'
  if (store.loadStage === 'caching') return '正在保存章节…'
  return '正在加载章节…'
})

const pageProgress = computed(() => (
  images.value.length <= 1 ? 100 : (activePage.value / (images.value.length - 1)) * 100
))

const chapterProgressLabel = computed(() => (
  store.chapters.length
    ? `${store.currentIndex + 1} / ${store.chapters.length} 章`
    : ''
))

const chapterKey = computed(() => `${store.currentIndex}-${store.content.length}`)
const readChapterIndices = computed(() => new Set(store.chapters
  .filter((chapter) => chapter.index < store.currentIndex)
  .map((chapter) => chapter.index)))

const readerStyle = computed(() => ({
  '--manga-bg': settings.value.backgroundColor,
  '--manga-page-gap': `${settings.value.pageGap}px`,
  '--manga-image-brightness': `${settings.value.brightness}%`,
  '--manga-image-grayscale': settings.value.grayscale ? '1' : '0',
}))

function setImageRef(element: unknown, index: number) {
  imageElements[index] = element instanceof HTMLElement ? element : null
}

function parseCurrentChapter() {
  const currentBook = store.book
  const chapter = store.currentChapter
  if (!currentBook || !chapter) {
    images.value = []
    return
  }
  images.value = extractMangaImages(store.content, currentBook.origin, chapter.url)
  failedPages.value = new Set()
  retryTokens.value = []
  imageElements.length = images.value.length
  const next = images.value.length <= 1
    ? 0
    : Math.round(store.chapterScrollProgress * (images.value.length - 1))
  activePage.value = Math.max(0, Math.min(images.value.length - 1, next))
  void restoreScrollPosition()
}

async function restoreScrollPosition() {
  const token = ++restoreToken
  await nextTick()
  if (token !== restoreToken) return
  const container = scroller.value
  const target = imageElements[activePage.value]
  if (!container || !target || !images.value.length) return
  const top = target.offsetTop - Math.max(0, (container.clientHeight - target.clientHeight) / 2)
  container.scrollTop = Math.max(0, top)
}

function updateActivePage() {
  const container = scroller.value
  if (!container || !images.value.length) return
  const center = container.scrollTop + container.clientHeight / 2
  let closest = 0
  let closestDistance = Number.POSITIVE_INFINITY
  imageElements.forEach((element, index) => {
    if (!element) return
    const elementCenter = element.offsetTop + element.clientHeight / 2
    const distance = Math.abs(elementCenter - center)
    if (distance < closestDistance) {
      closest = index
      closestDistance = distance
    }
  })
  if (closest === activePage.value) return
  activePage.value = closest
  const progress = images.value.length <= 1 ? 1 : closest / (images.value.length - 1)
  store.setChapterScrollProgress(progress)
  if (progressTimer) clearTimeout(progressTimer)
  progressTimer = setTimeout(() => {
    progressTimer = null
    void store.flushProgressToServer()
  }, 400)
}

function onScroll() {
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    updateActivePage()
  })
}

function onImageLoad(index: number, event: Event) {
  if (failedPages.value.has(index)) {
    const next = new Set(failedPages.value)
    next.delete(index)
    failedPages.value = next
  }
  const image = event.currentTarget as HTMLImageElement
  if (image?.naturalWidth) {
    fitImageToNaturalPixels(image)
    image.classList.add('loaded')
    image.classList.remove('failed')
  }
}

function onImageError(index: number) {
  const image = imageElements[index]?.querySelector('img')
  image?.classList.remove('loaded')
  failedPages.value.add(index)
  failedPages.value = new Set(failedPages.value)
}

function fitImageToNaturalPixels(image: HTMLImageElement) {
  const pixelRatio = Math.max(1, window.devicePixelRatio || 1)
  const naturalWidth = mangaImageCssWidth(image.naturalWidth, pixelRatio)
  if (!naturalWidth) return
  const scale = settings.value.widthMode === 'custom'
    ? settings.value.widthPercent / 100
    : 1
  image.style.setProperty('--manga-natural-width', `${Math.round(naturalWidth * scale)}px`)
}

function updateImageRenderWidths() {
  imageElements.forEach((element) => {
    const image = element?.querySelector('img')
    if (image?.naturalWidth) fitImageToNaturalPixels(image)
  })
}

function retryImage(index: number) {
  retryTokens.value[index] = (retryTokens.value[index] || 0) + 1
  const next = new Set(failedPages.value)
  next.delete(index)
  failedPages.value = next
}

function onImageClick(index: number) {
  if (failedPages.value.has(index)) {
    retryImage(index)
    return
  }
  showChrome.value = !showChrome.value
}

function onReaderClick() {
  showChrome.value = !showChrome.value
}

function updateSettings(patch: Partial<MangaReaderSettings>) {
  settings.value = normalizeMangaReaderSettings({ ...settings.value, ...patch })
}

function resetSettings() {
  settings.value = createDefaultMangaReaderSettings()
}

function toggleSettings() {
  showCatalog.value = false
  showSettings.value = !showSettings.value
}

function toggleCatalog() {
  showSettings.value = false
  showCatalog.value = !showCatalog.value
}

function closePanels() {
  showSettings.value = false
  showCatalog.value = false
}

async function openChapter(index: number) {
  closePanels()
  showChrome.value = false
  await store.loadChapter(index)
}

async function reloadCurrentChapter() {
  await store.refreshContent()
}

async function leaveReader() {
  await store.flushProgressToServer().catch(() => undefined)
  router.replace(resolveReaderReturnPath())
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (showSettings.value || showCatalog.value) closePanels()
    else void leaveReader()
  } else if (event.key === 'm' || event.key === 'M') {
    toggleCatalog()
  } else if (event.key === 's' || event.key === 'S') {
    toggleSettings()
  } else if (showSettings.value || showCatalog.value) {
    return
  } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
    void store.nextChapter()
  } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
    void store.prevChapter()
  }
}

watch(
  () => [store.currentIndex, store.content, store.loading, store.contentRefreshToken] as const,
  () => {
    if (store.loading) return
    parseCurrentChapter()
  },
  { immediate: true },
)

watch(() => store.currentIndex, () => {
  if (scroller.value) scroller.value.scrollTop = 0
})

watch(settings, (value) => {
  saveMangaReaderSettings(value)
  document.documentElement.style.setProperty('--manga-reader-bg', value.backgroundColor)
  updateImageRenderWidths()
}, { deep: true, immediate: true })

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', updateImageRenderWidths)
  void shelfStore.fetchBooks({ prefetch: false }).catch(() => undefined)
  parseCurrentChapter()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', updateImageRenderWidths)
  if (scrollFrame) cancelAnimationFrame(scrollFrame)
  if (progressTimer) clearTimeout(progressTimer)
  document.documentElement.style.removeProperty('--manga-reader-bg')
  void store.flushProgressToServerKeepalive()
  restoreToken += 1
})
</script>

<style scoped>
.manga-reader {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--manga-bg, #0d0e10);
  color: #f2f3f5;
  user-select: none;
  isolation: isolate;
}
.manga-scroll {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #545962 transparent;
  overscroll-behavior: contain;
}
.manga-pages {
  width: fit-content;
  max-width: 100%;
  min-height: 100%;
  margin: 0 auto;
  padding: 8px 0 64px;
  box-sizing: border-box;
}
.manga-reader.width-fit .manga-pages {
  width: min(100%, 880px);
}
.manga-reader.width-fit .manga-page-frame {
  width: 100%;
}
.manga-reader.width-fit .manga-page {
  width: 100%;
}
.manga-page-frame {
  position: relative;
  width: fit-content;
  max-width: 100%;
  margin: 0 auto;
}
.manga-page-frame + .manga-page-frame {
  margin-top: var(--manga-page-gap, 0);
}
.manga-page {
  display: block;
  width: var(--manga-natural-width, auto);
  max-width: 100%;
  height: auto;
  margin: 0;
  opacity: .22;
  filter: grayscale(var(--manga-image-grayscale, 0)) brightness(var(--manga-image-brightness, 100%));
  transition: opacity .16s ease;
}
.manga-page.loaded { opacity: 1; }
.manga-page-frame.failed {
  width: min(100%, 340px);
  min-height: 230px;
  margin: 12px auto;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, .09);
  border-radius: 14px;
  background: #17191d;
}
.manga-page-frame.failed .manga-page {
  width: 100%;
  min-height: 230px;
  opacity: 0;
}
.page-error {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: #e9eaed;
  cursor: pointer;
}
.page-error span { font-size: 14px; font-weight: 600; }
.page-error small { color: #9298a1; font-size: 12px; }

.manga-toolbar {
  position: absolute;
  z-index: 20;
  top: 0;
  right: 0;
  left: 0;
  min-height: 64px;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: calc(6px + var(--safe-area-top)) calc(12px + var(--safe-area-right)) 16px calc(12px + var(--safe-area-left));
  background: linear-gradient(
    to bottom,
    #0d0e10 0%,
    rgba(13, 14, 16, .97) 36%,
    rgba(13, 14, 16, .76) 68%,
    transparent 100%
  );
}
.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
.toolbar-button,
.catalog-header button {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: #f1f2f4;
  cursor: pointer;
  transition: background .16s ease, opacity .16s ease;
}
.toolbar-button:hover,
.catalog-header button:hover { background: rgba(255, 255, 255, .09); }
.toolbar-button.active { background: rgba(255, 255, 255, .12); }
.toolbar-button:disabled { cursor: default; opacity: .58; }
.toolbar-button svg,
.control-actions svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.9;
}
.toolbar-button.spinning svg { animation: spin .8s linear infinite; }
.chapter-heading {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  text-align: center;
}
.chapter-heading strong,
.chapter-heading span {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chapter-heading strong {
  color: #f7f8fa;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.3;
  text-shadow: 0 1px 6px rgba(0, 0, 0, .45);
}
.chapter-heading span {
  color: #a4a9b1;
  font-size: 11px;
  line-height: 1.3;
  text-shadow: 0 1px 5px rgba(0, 0, 0, .4);
}

.manga-controls {
  position: absolute;
  z-index: 20;
  right: 0;
  bottom: 0;
  left: 0;
  padding: 34px calc(16px + var(--safe-area-right)) calc(12px + var(--safe-area-bottom)) calc(16px + var(--safe-area-left));
  background: linear-gradient(
    to top,
    #090a0c 0%,
    rgba(9, 10, 12, .97) 44%,
    rgba(9, 10, 12, .76) 72%,
    transparent 100%
  );
  pointer-events: none;
}
.controls-inner {
  width: min(720px, 100%);
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 22px;
  pointer-events: auto;
}
.progress-panel {
  min-width: 0;
  display: grid;
  gap: 8px;
}
.progress-meta {
  display: flex;
  align-items: baseline;
  gap: 5px;
  color: #8f959e;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.progress-meta strong {
  color: #f5f6f8;
  font-size: 15px;
  font-weight: 650;
}
.chapter-position { margin-left: auto; }
.progress-track {
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(255, 255, 255, .14);
}
.progress-track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: #f2f3f5;
  transition: width .16s ease;
}
.control-actions {
  display: grid;
  grid-template-columns: 112px 112px;
  gap: 10px;
}
.control-actions button {
  min-height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px solid rgba(255, 255, 255, .11);
  border-radius: 11px;
  background: rgba(255, 255, 255, .055);
  color: #e8eaed;
  font-size: 13px;
  cursor: pointer;
  transition: background .16s ease, border-color .16s ease, opacity .16s ease;
}
.control-actions button:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, .2);
  background: rgba(255, 255, 255, .1);
}
.control-actions button:disabled { opacity: .32; cursor: default; }
.control-actions svg { width: 17px; height: 17px; }

.chapter-footer {
  width: min(500px, 100%);
  box-sizing: border-box;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 16px;
  margin: 0 auto;
  padding: 26px 16px calc(96px + var(--safe-area-bottom));
  color: #747a83;
  font-size: 12px;
}
.chapter-footer button,
.empty-chapter button {
  min-height: 36px;
  padding: 0 16px;
  border: 1px solid rgba(255, 255, 255, .13);
  border-radius: 999px;
  background: #191b1f;
  color: #e8eaed;
  font-size: 13px;
  cursor: pointer;
  transition: background .16s ease, opacity .16s ease;
}
.chapter-footer button:first-child { justify-self: end; }
.chapter-footer button:last-child { justify-self: start; }
.chapter-footer button:hover:not(:disabled),
.empty-chapter button:hover:not(:disabled) { background: #24272c; }
.chapter-footer button:disabled,
.empty-actions button:disabled { opacity: .32; cursor: default; }
.empty-chapter {
  min-height: 80%;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 14px;
  padding: 32px;
  color: #a6abb3;
}
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
}
.loading-mask {
  position: absolute;
  z-index: 30;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 12px;
  background: rgba(9, 10, 12, .72);
  color: #d9dce1;
  font-size: 13px;
}
.spinner {
  width: 30px;
  height: 30px;
  border: 3px solid #4d525a;
  border-top-color: #f4f5f6;
  border-radius: 50%;
  animation: spin .8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

.catalog-drawer {
  position: absolute;
  z-index: 42;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(390px, 90vw);
  display: flex;
  flex-direction: column;
  background: #17191d;
  color: #e9ebee;
  box-shadow: -12px 0 36px rgba(0, 0, 0, .38);
}
.catalog-header {
  min-height: 58px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: calc(9px + var(--safe-area-top)) 12px 9px 18px;
  border-bottom: 1px solid rgba(255, 255, 255, .08);
}
.catalog-header strong { font-size: 14px; font-weight: 650; }
.catalog-header button { font-size: 24px; font-weight: 300; }
.catalog-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  scrollbar-width: thin;
  scrollbar-color: #454a52 transparent;
}
.catalog-list button {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: #cdd1d7;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.catalog-list button:hover { background: rgba(255, 255, 255, .06); color: #fff; }
.catalog-list button.current { background: rgba(255, 255, 255, .1); color: #fff; font-weight: 600; }
.catalog-list small { color: #868c95; font-size: 11px; }
.drawer-backdrop {
  position: absolute;
  z-index: 41;
  inset: 0;
  background: rgba(0, 0, 0, .58);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
}
@media (hover: none) {
  .manga-reader:not(.chrome-visible) { cursor: none; }
}
@media (max-width: 640px) {
  .manga-toolbar { grid-template-columns: 40px minmax(0, 1fr) auto; gap: 4px; padding-right: 8px; padding-left: 8px; }
  .toolbar-button { width: 38px; height: 38px; border-radius: 10px; }
  .manga-controls { padding-right: 12px; padding-left: 12px; }
  .chapter-footer { padding-right: 12px; padding-left: 12px; gap: 10px; }
  .chapter-footer button { padding: 0 13px; }
}
@media (max-width: 560px) {
  .controls-inner { grid-template-columns: 1fr; gap: 10px; }
  .control-actions { grid-template-columns: 1fr 1fr; }
}
@media (max-width: 380px) {
  .chapter-footer { grid-template-columns: 1fr 1fr; }
  .chapter-footer > span { display: none; }
  .chapter-footer button:first-child,
  .chapter-footer button:last-child { justify-self: stretch; }
}
</style>
