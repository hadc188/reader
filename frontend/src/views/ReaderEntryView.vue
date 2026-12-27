<template>
  <MangaReaderView v-if="ready && imageBook" />
  <ReaderView v-else-if="ready" />
  <div
    v-else
    class="reader-entry-loading"
    :style="{ color: readerStore.readerTheme.fontColor }"
  >正在识别书籍类型…</div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { useReaderStore } from '../stores/reader'
import { useSourceStore } from '../stores/source'
import { isImageBook } from '../utils/bookType'

const ReaderView = defineAsyncComponent(() => import('./ReaderView.vue'))
const MangaReaderView = defineAsyncComponent(() => import('./MangaReaderView.vue'))
const readerStore = useReaderStore()
const sourceStore = useSourceStore()
const ready = ref(false)

const currentSource = computed(() => sourceStore.sources.find((source) => (
  source.bookSourceUrl.replace(/\/+$/, '') === (readerStore.book?.origin || '').replace(/\/+$/, '')
)))

const imageBook = computed(() => isImageBook(
  readerStore.book,
  currentSource.value?.bookSourceType,
))

onMounted(async () => {
  if (isImageBook(readerStore.book)) {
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
.reader-entry-loading {
  display: grid;
  place-items: center;
  height: 100%;
  /* 透出外壳的阅读背景，避免加载期间与标题栏分层。 */
  background: transparent;
  opacity: 0.72;
}
</style>
