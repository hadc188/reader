import { computed, nextTick, ref } from 'vue'
import { defineStore } from 'pinia'
import { getBookContent, saveBookProgress } from '../api/bookshelf'
import { assetUrl } from '../api/scheme'
import type { Book, BookChapter } from '../types'
import { useBookshelfStore } from './bookshelf'
import {
  attachAudioSource,
  audioProgress,
  normalizeAudioPlaybackRate,
  resolveAudioPlaybackUrl,
} from '../utils/audioPlayback'

interface SeekTarget {
  progress?: number
  seconds?: number
}

function durationFromTag(tag?: string): number {
  const match = (tag || '').match(/(?:(\d+):)?(\d+):(\d{2})/)
  if (!match) return 0
  return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

function loadPlaybackRate(): number {
  const saved = localStorage.getItem('audio-playback-rate')
  return saved == null ? 1 : normalizeAudioPlaybackRate(saved)
}

export const useAudioPlayerStore = defineStore('audioPlayer', () => {
  const book = ref<Book | null>(null)
  const chapters = ref<BookChapter[]>([])
  const currentIndex = ref(0)
  const audioUrl = ref('')
  const loadingSource = ref(false)
  const buffering = ref(false)
  const isPlaying = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const playbackError = ref('')
  const playbackRate = ref(loadPlaybackRate())

  const currentChapter = computed(() => chapters.value[currentIndex.value] || null)
  const hasPrevious = computed(() => currentIndex.value > 0)
  const hasNext = computed(() => currentIndex.value + 1 < chapters.value.length)

  let element: HTMLAudioElement | null = null
  let generation = 0
  let pendingSeek: SeekTarget | null = null
  let autoplayWhenReady = false
  let errorRetries = 0
  let progressTimer: ReturnType<typeof setTimeout> | null = null
  const resolvedUrls = new Map<string, string>()

  function bindElement(next: HTMLAudioElement | null) {
    element = next
    applyRate()
  }

  function detachAudioSource() {
    if (!element) return
    element.pause()
    element.removeAttribute('src')
    element.load()
  }

  function applyRate() {
    if (element) element.playbackRate = playbackRate.value
  }

  function proxiedAudioUrl(targetUrl: string, sourceUrl: string): string {
    const query = new URLSearchParams({ url: targetUrl, source: sourceUrl }).toString()
    return assetUrl(`/audio?${query}`)
  }

  function resetState() {
    buffering.value = false
    isPlaying.value = false
    currentTime.value = 0
    duration.value = durationFromTag(currentChapter.value?.tag)
    playbackError.value = ''
    audioUrl.value = ''
  }

  function persistProgress() {
    const currentBook = book.value
    if (!currentBook) return
    const position = duration.value > 0
      ? Math.max(0, Math.min(10000, Math.round(audioProgress(currentTime.value, duration.value) * 10000)))
      : 0
    void saveBookProgress({
      bookUrl: currentBook.bookUrl,
      index: currentIndex.value,
      position,
    }).catch(() => undefined)
    const shelfBook = useBookshelfStore().books.find(
      (item) => item.bookUrl === currentBook.bookUrl,
    )
    if (shelfBook) {
      shelfBook.durChapterIndex = currentIndex.value
      shelfBook.durChapterPos = position
      shelfBook.durChapterTitle = currentChapter.value?.title
      shelfBook.durChapterTime = Date.now()
    }
  }

  async function resolveChapter(
    index: number,
    forceRefresh: boolean,
    target: SeekTarget,
    autoplay: boolean,
    seedContent = '',
  ) {
    const currentBook = book.value
    const chapter = chapters.value[index]
    if (!currentBook || !chapter) return
    const load = ++generation
    loadingSource.value = true
    buffering.value = false
    playbackError.value = ''
    autoplayWhenReady = autoplay
    pendingSeek = target
    currentTime.value = target.seconds != null
      ? target.seconds
      : Math.max(0, Math.min(durationFromTag(chapter.tag), durationFromTag(chapter.tag) * (target.progress || 0)))

    try {
      let playUrl = forceRefresh ? '' : resolvedUrls.get(chapter.url) || ''
      if (!playUrl) {
        detachAudioSource()
        audioUrl.value = ''
        const raw = seedContent || await getBookContent({
          bookUrl: currentBook.bookUrl,
          chapterUrl: chapter.url,
          bookSourceUrl: currentBook.origin,
          chapterTitle: chapter.title,
          isVolume: chapter.isVolume,
          index,
          refresh: forceRefresh ? 1 : 0,
        })
        playUrl = resolveAudioPlaybackUrl(raw)
      }
      if (load !== generation) return
      if (!playUrl) throw new Error('本集没有返回有效音频地址')
      resolvedUrls.set(chapter.url, playUrl)
      const sourceUrl = proxiedAudioUrl(playUrl, currentBook.origin)
      audioUrl.value = sourceUrl
      await nextTick()
      if (load !== generation || !element) return
      applyRate()
      attachAudioSource(element, sourceUrl)
      loadingSource.value = false
    } catch (error) {
      if (load !== generation) return
      loadingSource.value = false
      autoplayWhenReady = false
      playbackError.value = (error as Error)?.message || '获取播放地址失败'
      detachAudioSource()
      audioUrl.value = ''
    }
  }

  // 打开有声书；不同书籍会直接替换当前会话。
  async function openBook(
    nextBook: Book,
    nextChapters: BookChapter[],
    index = 0,
    progress = 0,
    content = '',
  ) {
    const safeIndex = Math.max(0, Math.min(index, Math.max(0, nextChapters.length - 1)))
    if (book.value?.bookUrl === nextBook.bookUrl) {
      book.value = nextBook
      chapters.value = nextChapters
      if (!audioUrl.value && !loadingSource.value) {
        currentIndex.value = safeIndex
        await resolveChapter(safeIndex, false, { progress }, false, content)
      }
      return
    }

    persistProgress()
    generation += 1
    detachAudioSource()
    resolvedUrls.clear()
    book.value = nextBook
    chapters.value = nextChapters
    currentIndex.value = safeIndex
    resetState()
    await resolveChapter(safeIndex, false, { progress }, false, content)
  }

  async function playAudio() {
    if (!element || !audioUrl.value) return
    playbackError.value = ''
    try {
      await element.play()
    } catch (error) {
      const name = (error as DOMException)?.name
      playbackError.value = name === 'NotAllowedError'
        ? '浏览器阻止了自动播放，请点击播放按钮'
        : '音频播放失败，请重新获取播放地址'
    }
  }

  async function togglePlayback() {
    if (!currentChapter.value) return
    if (!element || !audioUrl.value || !element.getAttribute('src')) {
      await resolveChapter(currentIndex.value, true, { seconds: currentTime.value }, true)
      return
    }
    if (!element.paused) {
      element.pause()
      persistProgress()
      return
    }
    if (playbackError.value || element.error) {
      errorRetries = 0
      await resolveChapter(currentIndex.value, true, { seconds: currentTime.value }, true)
      return
    }
    if (element.readyState < HTMLMediaElement.HAVE_METADATA) {
      autoplayWhenReady = true
      element.load()
      return
    }
    await playAudio()
  }

  async function switchChapter(index: number, autoplay: boolean) {
    if (index < 0 || index >= chapters.value.length || loadingSource.value) return
    persistProgress()
    generation += 1
    detachAudioSource()
    currentIndex.value = index
    errorRetries = 0
    resetState()
    await resolveChapter(index, false, { progress: 0 }, autoplay)
  }

  function previousChapter() {
    if (hasPrevious.value) void switchChapter(currentIndex.value - 1, isPlaying.value)
  }

  function nextChapter() {
    if (hasNext.value) void switchChapter(currentIndex.value + 1, isPlaying.value)
  }

  function selectChapter(index: number) {
    if (index === currentIndex.value) return
    void switchChapter(index, isPlaying.value)
  }

  function onLoadedMetadata() {
    if (!element) return
    applyRate()
    duration.value = Number.isFinite(element.duration) && element.duration > 0
      ? element.duration
      : durationFromTag(currentChapter.value?.tag)
    if (pendingSeek) {
      const target = pendingSeek
      const seconds = target.seconds != null
        ? target.seconds
        : duration.value * Math.max(0, Math.min(1, target.progress || 0))
      element.currentTime = Math.max(0, Math.min(seconds, Math.max(0, duration.value - 0.05)))
      pendingSeek = null
    }
    currentTime.value = element.currentTime
    errorRetries = 0
    loadingSource.value = false
    if (autoplayWhenReady) {
      autoplayWhenReady = false
      void playAudio()
    }
  }

  function onDurationChange() {
    const value = element?.duration
    if (value && Number.isFinite(value)) duration.value = value
  }

  function onTimeUpdate() {
    if (!element) return
    currentTime.value = element.currentTime
    if (!progressTimer) {
      progressTimer = setTimeout(() => {
        progressTimer = null
        persistProgress()
      }, 4000)
    }
  }

  function onPlaying() {
    isPlaying.value = true
    buffering.value = false
    playbackError.value = ''
  }

  function onPause() {
    isPlaying.value = false
    persistProgress()
  }

  function onWaiting() {
    if (!loadingSource.value) buffering.value = true
  }

  function onCanPlay() {
    buffering.value = false
  }

  function onEnded() {
    isPlaying.value = false
    if (duration.value > 0) currentTime.value = duration.value
    persistProgress()
    if (hasNext.value) void switchChapter(currentIndex.value + 1, true)
  }

  function onAudioError() {
    if (loadingSource.value || !audioUrl.value) return
    isPlaying.value = false
    buffering.value = false
    if (errorRetries < 1) {
      errorRetries += 1
      playbackError.value = '播放地址可能已失效，正在重新获取…'
      void resolveChapter(currentIndex.value, true, { seconds: currentTime.value }, true)
      return
    }
    playbackError.value = '音频加载失败，请检查网络或重新获取播放地址'
  }

  function seekTo(seconds: number) {
    if (!element || !Number.isFinite(seconds)) return
    element.currentTime = Math.max(0, Math.min(seconds, Math.max(0, duration.value)))
    currentTime.value = element.currentTime
  }

  async function reloadPlayback() {
    errorRetries = 0
    playbackError.value = ''
    await resolveChapter(currentIndex.value, true, { seconds: currentTime.value }, true)
  }

  function setPlaybackRate(value: unknown) {
    playbackRate.value = normalizeAudioPlaybackRate(value)
    localStorage.setItem('audio-playback-rate', String(playbackRate.value))
    applyRate()
  }

  function stop() {
    persistProgress()
    generation += 1
    autoplayWhenReady = false
    pendingSeek = null
    detachAudioSource()
    resolvedUrls.clear()
    book.value = null
    chapters.value = []
    currentIndex.value = 0
    resetState()
  }

  // 后台暂停时释放音频源，保留播放位置。
  function releaseIdleAudioSource() {
    if (!book.value || isPlaying.value || !audioUrl.value) return
    generation += 1
    autoplayWhenReady = false
    loadingSource.value = false
    buffering.value = false
    detachAudioSource()
    resolvedUrls.clear()
    audioUrl.value = ''
  }

  return {
    book,
    chapters,
    currentIndex,
    currentChapter,
    hasPrevious,
    hasNext,
    audioUrl,
    loadingSource,
    buffering,
    isPlaying,
    currentTime,
    duration,
    playbackError,
    playbackRate,
    bindElement,
    openBook,
    togglePlayback,
    previousChapter,
    nextChapter,
    selectChapter,
    onLoadedMetadata,
    onDurationChange,
    onTimeUpdate,
    onPlaying,
    onPause,
    onWaiting,
    onCanPlay,
    onEnded,
    onAudioError,
    seekTo,
    persistProgress,
    reloadPlayback,
    setPlaybackRate,
    stop,
    releaseIdleAudioSource,
  }
})
