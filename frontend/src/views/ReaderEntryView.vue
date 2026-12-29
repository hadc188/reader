<template>
  <div class="reader-entry" :class="{ 'audio-entry': audioBook }">
    <MangaReaderView v-if="ready && imageBook" />
    <AudioReaderView v-else-if="ready && audioBook" />
    <ReaderView v-else-if="ready" />
    <div
      v-else
      class="reader-entry-loading"
      :style="{ color: readerStore.readerTheme.fontColor }"
    >正在识别书籍类型…</div>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { useReaderStore } from '../stores/reader'
import { useSourceStore } from '../stores/source'
import { isAudioBook, isImageBook } from '../utils/bookType'
import AudioReaderView from './AudioReaderView.vue'

const ReaderView = defineAsyncComponent(() => import('./ReaderView.vue'))
const MangaReaderView = defineAsyncComponent(() => import('./MangaReaderView.vue'))
const readerStore = useReaderStore()
const sourceStore = useSourceStore()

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
const ready = ref(
  imageBook.value
  || audioBook.value
  || Boolean(sourceStore.sources.length),
)

onMounted(async () => {
  if (isImageBook(readerStore.book) || isAudioBook(readerStore.book)) {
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
  background: var(--color-bg);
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
