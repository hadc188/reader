<template>
  <div class="reader-entry" :class="{ 'audio-entry': audioEntryBackground }">
    <MangaReaderView v-if="readerMode === 'image'" />
    <AudioReaderView v-else-if="readerMode === 'audio'" />
    <ReaderView v-else-if="readerMode === 'text'" />
    <div
      v-else
      class="reader-entry-loading"
      :style="{ color: readerStore.readerTheme.fontColor }"
    >正在识别书籍类型…</div>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { useReaderStore } from '../stores/reader'
import { useSourceStore } from '../stores/source'
import { isAudioBook, isImageBook } from '../utils/bookType'
import { isLocalBook } from '../utils/localBook'
import AudioReaderView from './AudioReaderView.vue'

const ReaderView = defineAsyncComponent(() => import('./ReaderView.vue'))
const MangaReaderView = defineAsyncComponent(() => import('./MangaReaderView.vue'))
const readerStore = useReaderStore()
const sourceStore = useSourceStore()
const localBook = computed(() => isLocalBook(readerStore.book))

const currentSource = computed(() => sourceStore.sources.find((source) => (
  source.bookSourceUrl.replace(/\/+$/, '') === (readerStore.book?.origin || '').replace(/\/+$/, '')
)))

const imageBook = computed(() => isImageBook(
  readerStore.book,
  currentSource.value?.bookSourceType,
))
const audioBook = computed(() => isAudioBook(
  readerStore.book,
  currentSource.value?.bookSourceType,
))
// 等目录返回并校正书籍类型后再选择阅读模式。
const bookTypeReady = computed(() => (
  !readerStore.book
  || localBook.value
  || !readerStore.loading
  || readerStore.chapters.length > 0
  || Boolean(readerStore.bookLoadError)
))
const ready = ref(
  localBook.value
  || imageBook.value
  || audioBook.value
  || Boolean(sourceStore.sources.length),
)
type ReaderMode = 'image' | 'audio' | 'text'
const readerMode = ref<ReaderMode | null>(null)
let selectedBookUrl = ''
// 类型确认前先铺可能的听书背景，但暂不挂载播放器。
const audioEntryBackground = computed(() => (
  readerMode.value === 'audio'
  || (readerMode.value === null && audioBook.value)
))

// 本次打开期间保持已选阅读模式，避免后台刷新类型时中途切换页面。
watch(
  () => [
    readerStore.book?.bookUrl || '',
    ready.value,
    bookTypeReady.value,
  ] as const,
  ([bookUrl, entryReady, typeReady]) => {
    if (!bookUrl) {
      selectedBookUrl = ''
      readerMode.value = null
      return
    }
    if (selectedBookUrl !== bookUrl) {
      selectedBookUrl = ''
      readerMode.value = null
    }
    if (!entryReady || !typeReady || readerMode.value) return
    readerMode.value = imageBook.value ? 'image' : audioBook.value ? 'audio' : 'text'
    selectedBookUrl = bookUrl
  },
  { immediate: true },
)

onMounted(async () => {
  if (localBook.value || isImageBook(readerStore.book) || isAudioBook(readerStore.book)) {
    ready.value = true
    return
  }
  if (!sourceStore.sources.length) {
    await sourceStore.fetchSources().catch(() => undefined)
  }
  ready.value = true
})
</script>

<style scoped>
.reader-entry {
  width: 100%;
  height: 100%;
  background: transparent;
}
.reader-entry.audio-entry {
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
    var(--color-bg);
  color: var(--color-text);
  transition: background-color var(--duration-normal);
}
.reader-entry-loading {
  display: grid;
  place-items: center;
  height: 100%;
  /* 透出外壳的阅读背景，避免加载期间与标题栏分层。 */
  background: transparent;
  opacity: 0.72;
}
</style>
