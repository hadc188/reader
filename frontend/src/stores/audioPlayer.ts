import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { getBookContent, saveBookProgress } from '../api/bookshelf'
import { assetUrl } from '../api/scheme'
import { useAppStore } from './app'
import { useReaderStore } from './reader'
import { isAudioBook } from '../utils/bookType'
import {
  attachAudioSource,
  audioProgress,
  clearAudioResume,
  normalizeAudioPlaybackRate,
  readAudioResume,
  resolveAudioPlaybackUrl,
  saveAudioResume,
} from '../utils/audioPlayback'
import type { Book, BookChapter } from '../types'

interface SeekTarget {
  progress?: number
  seconds?: number
}

function loadPlaybackRate(): number {
  const saved = localStorage.getItem('audio-playback-rate')
  return saved == null ? 1 : normalizeAudioPlaybackRate(saved)
}

function durationFromTag(tag?: string): number {
  const match = (tag || '').match(/(?:(\d+):)?(\d+):(\d{2})/)
  if (!match) return 0
  return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

/**
 * 有声书播放引擎（全局单例，常驻于 App.vue）。
 *
 * `<audio>` 元素与所有播放状态/事件监听都放在这里，而不是 AudioReaderView 内，
 * 这样点击左上角退出播放页、在书架/其它页面浏览时，音频会在后台持续播放，
 * 进度保存、播完自动连播下一集、签名地址失效自动刷新也都继续生效。
 */
export const useAudioPlayerStore = defineStore('audioPlayer', () => {
  const reader = useReaderStore()
  const appStore = useAppStore()

  const audioUrl = ref('')
  const loadingSource = ref(false)
  const buffering = ref(false)
  const isPlaying = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const playbackError = ref('')
  const playbackRate = ref(loadPlaybackRate())

  // 仅当后台播放的书与阅读页当前书不同（听 A、看 B）时才用会话快照；
  // 同一本书时始终读 reader 的实时目录/章节，否则分页目录后续补齐的集数会被旧快照挡住。
  const book = computed(() =>
    sessionDetached() ? session.value!.book : reader.book,
  )
  const chapter = computed(() =>
    sessionDetached()
      ? session.value!.chapters[sessionIndex.value]
      : reader.currentChapter,
  )

  // DOM 元素由 App.vue 注入，不放进 Pinia state（DOM 实例不应被响应式代理）。
  let element: HTMLAudioElement | null = null
  // 后台播放会话快照：退出播放页后用户可能又点开别的书，readerStore 会被改写；
  // 播放引擎以会话快照为准（目录、当前集、书目、进度落库），互不影响。
  interface Session {
    book: Book
    chapters: BookChapter[]
    readSet: Set<number>
  }
  const session = shallowRef<Omit<Session, 'index'> | null>(null)
  const sessionIndex = ref(0)
  const resolvedUrls = new Map<string, string>()
  let initializedBookUrl = ''
  let loadGeneration = 0
  let pendingSeek: SeekTarget | null = null
  let autoplayWhenReady = false
  let errorRetries = 0
  let lastStoredProgressAt = 0
  let progressFlushTimer: ReturnType<typeof setTimeout> | null = null
  let stopWatcher: (() => void) | null = null
  let listenersBound = false

  function sameAsReader(): boolean {
    return Boolean(session.value && reader.book?.bookUrl === session.value.book.bookUrl)
  }

  function sessionDetached(): boolean {
    return Boolean(session.value && reader.book?.bookUrl !== session.value.book.bookUrl)
  }

  function currentBook(): Book | null {
    return sessionDetached() ? session.value!.book : reader.book
  }

  function currentChapters(): Session['chapters'] {
    return sessionDetached() ? session.value!.chapters : reader.chapters
  }

  function currentIndex(): number {
    return sessionDetached() ? sessionIndex.value : reader.currentIndex
  }

  function setCurrentIndex(index: number) {
    sessionIndex.value = index
    if (!sessionDetached()) reader.setActiveChapterState(index, '', 0)
  }

  function isRead(index: number): boolean {
    return sessionDetached() ? session.value!.readSet.has(index) : reader.isChapterRead(index)
  }

  function markRead(index: number) {
    if (sessionDetached()) {
      session.value!.readSet.add(index)
      return
    }
    reader.markChapterAsRead(index)
    appStore.markChapterRead(reader.book?.bookUrl || '', index, reader.chapters.length)
  }

  function persistToServer(index: number, progress: number, keepalive = false) {
    const targetBook = currentBook()
    if (!targetBook) return
    const position = Math.max(0, Math.min(10000, Math.round(Math.max(0, Math.min(1, progress)) * 10000)))
    // 直接按会话书目落库，不受 readerStore 当前打开哪本书影响。
    void saveBookProgress({ bookUrl: targetBook.bookUrl, index, position }).catch(() => undefined)
    if (sameAsReader()) {
      if (keepalive) void reader.flushProgressToServerKeepalive(true)
      else void reader.flushProgressToServer(true)
    }
  }

  function bindElement(el: HTMLAudioElement | null) {
    element = el
    if (el) applyRate()
  }

  function applyRate() {
    if (element) element.playbackRate = playbackRate.value
  }

  function detachAudioSource() {
    if (!element) return
    element.pause()
    element.removeAttribute('src')
    element.load()
  }

  function resetPlaybackState(resetTime = true) {
    buffering.value = false
    isPlaying.value = false
    if (resetTime) {
      currentTime.value = 0
      duration.value = durationFromTag(currentChapters()[currentIndex()]?.tag)
    }
  }

  function proxiedAudioUrl(targetUrl: string, sourceUrl: string): string {
    const query = new URLSearchParams({ url: targetUrl, source: sourceUrl }).toString()
    return assetUrl(`/audio?${query}`)
  }

  function calculateTargetProgress(target: SeekTarget): number {
    if (target.progress != null) return Math.max(0, Math.min(1, target.progress))
    if (target.seconds != null && duration.value > 0) {
      return Math.max(0, Math.min(1, target.seconds / duration.value))
    }
    return 0
  }

  function recordResumeSeconds(seconds: number) {
    const targetBook = currentBook()
    if (!targetBook) return
    saveAudioResume(targetBook.bookUrl, currentIndex(), seconds)
  }

  async function resolveChapter(
    index: number,
    forceRefresh: boolean,
    target: SeekTarget,
    autoplay: boolean,
  ) {
    const targetBook = currentBook()
    const targetChapter = currentChapters()[index]
    if (!targetBook || !targetChapter) return
    const generation = ++loadGeneration
    const cachedUrl = forceRefresh ? '' : resolvedUrls.get(targetChapter.url) || ''
    loadingSource.value = true
    buffering.value = false
    playbackError.value = ''
    autoplayWhenReady = autoplay
    pendingSeek = target
    const knownDuration = durationFromTag(targetChapter.tag)
    duration.value = knownDuration
    currentTime.value = target.seconds != null
      ? target.seconds
      : Math.max(0, Math.min(knownDuration, target.progress != null ? knownDuration * target.progress : 0))

    let playUrl = cachedUrl
    try {
      if (!playUrl) {
        detachAudioSource()
        audioUrl.value = ''
        const raw = await getBookContent({
          bookUrl: targetBook.bookUrl,
          chapterUrl: targetChapter.url,
          bookSourceUrl: targetBook.origin,
          chapterTitle: targetChapter.title,
          isVolume: targetChapter.isVolume,
          index,
          refresh: forceRefresh ? 1 : 0,
        })
        playUrl = resolveAudioPlaybackUrl(raw)
      }
      if (generation !== loadGeneration) return
      if (!playUrl) throw new Error('本集没有返回有效音频地址')
      resolvedUrls.set(targetChapter.url, playUrl)
      const progress = calculateTargetProgress(target)
      setCurrentIndex(index)
      persistToServer(index, progress)
      const sourceUrl = proxiedAudioUrl(playUrl, targetBook.origin)
      audioUrl.value = sourceUrl
      if (!element) return
      applyRate()
      attachAudioSource(element, sourceUrl)
      loadingSource.value = false
    } catch (error) {
      if (generation !== loadGeneration) return
      loadingSource.value = false
      autoplayWhenReady = false
      playbackError.value = (error as Error)?.message || '获取播放地址失败'
      detachAudioSource()
      audioUrl.value = ''
    }
  }

  /**
   * 计算打开书时的续播目标：优先用本机按「集数+秒数」记下的精确进度，
   * 并与 store 从书架恢复的集数对齐；集数不一致（例如手机端同步了新进度）
   * 时以 store 为准，避免把旧的本机记录套到新集上。
   */
  function resolveResumeTarget(): SeekTarget {
    const targetBook = currentBook()
    const resume = targetBook ? readAudioResume(targetBook.bookUrl) : null
    if (resume && resume.index === currentIndex()) {
      return { seconds: resume.seconds }
    }
    return { progress: sameAsReader() ? reader.chapterScrollProgress : 0 }
  }

  async function openCurrentChapter() {
    const targetBook = reader.book
    const currentChapter = reader.currentChapter
    if (!targetBook || !currentChapter) return
    // 建立本次后台播放会话快照
    session.value = {
      book: targetBook,
      chapters: reader.chapters.slice(),
      readSet: new Set(reader.chapters.map((_, i) => i).filter((i) => reader.isChapterRead(i))),
    }
    sessionIndex.value = reader.currentIndex
    const target = resolveResumeTarget()
    const existingUrl = resolveAudioPlaybackUrl(reader.content)
    if (existingUrl) {
      resolvedUrls.set(currentChapter.url, existingUrl)
      const sourceUrl = proxiedAudioUrl(existingUrl, targetBook.origin)
      audioUrl.value = sourceUrl
      pendingSeek = target
      duration.value = durationFromTag(currentChapter.tag)
      currentTime.value = target.seconds != null
        ? target.seconds
        : duration.value * (target.progress || 0)
      autoplayWhenReady = true
      loadingSource.value = false
      if (element) {
        applyRate()
        attachAudioSource(element, sourceUrl)
      }
      return
    }
    await resolveChapter(reader.currentIndex, false, target, true)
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
    const targetChapter = currentChapters()[currentIndex()]
    if (!targetChapter) return
    if (!element || !audioUrl.value || !element.getAttribute('src')) {
      await resolveChapter(currentIndex(), true, { progress: 0 }, true)
      return
    }
    if (!element.paused) {
      element.pause()
      persistProgress()
      return
    }
    if (playbackError.value || element.error) {
      errorRetries = 0
      await resolveChapter(currentIndex(), true, { seconds: currentTime.value }, true)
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
    if (index < 0 || index >= currentChapters().length || loadingSource.value) return
    persistProgress()
    loadGeneration += 1
    detachAudioSource()
    audioUrl.value = ''
    errorRetries = 0
    resetPlaybackState()
    setCurrentIndex(index)
    await resolveChapter(index, false, { progress: 0 }, autoplay)
  }

  function previousChapter() {
    void switchChapter(currentIndex() - 1, true)
  }

  function nextChapter() {
    void switchChapter(currentIndex() + 1, true)
  }

  function selectChapter(index: number) {
    if (index === currentIndex()) return
    void switchChapter(index, true)
  }

  function onLoadedMetadata() {
    if (!element) return
    applyRate()
    duration.value = Number.isFinite(element.duration) && element.duration > 0
      ? element.duration
      : durationFromTag(currentChapters()[currentIndex()]?.tag)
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
    const idx = currentIndex()
    currentTime.value = element.currentTime
    const progress = audioProgress(element.currentTime, duration.value)
    const now = Date.now()
    if (now - lastStoredProgressAt >= 500) {
      lastStoredProgressAt = now
      if (sameAsReader()) reader.setChapterScrollProgress(progress)
      recordResumeSeconds(element.currentTime)
    }
    if (!isRead(idx)) markRead(idx)
    if (!progressFlushTimer) {
      progressFlushTimer = setTimeout(() => {
        progressFlushTimer = null
        persistToServer(idx, progress)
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
  }

  function onWaiting() {
    if (!loadingSource.value) buffering.value = true
  }

  function onCanPlay() {
    buffering.value = false
  }

  function onEnded() {
    isPlaying.value = false
    if (duration.value > 0) {
      currentTime.value = duration.value
      if (sameAsReader()) reader.setChapterScrollProgress(1)
    }
    persistProgress()
    if (currentIndex() + 1 < currentChapters().length) {
      // 播完自动连播下一集时，把上一集的秒数归零，避免下次点到该集直接从结尾开始
      recordResumeSeconds(0)
      void switchChapter(currentIndex() + 1, true)
    } else {
      // 整本书播完：清空秒数，下次打开从头重听
      const targetBook = currentBook()
      if (targetBook) clearAudioResume(targetBook.bookUrl)
    }
  }

  function onAudioError() {
    if (loadingSource.value || !audioUrl.value) return
    isPlaying.value = false
    buffering.value = false
    if (errorRetries < 1) {
      errorRetries += 1
      playbackError.value = '播放地址可能已失效，正在重新获取…'
      void resolveChapter(currentIndex(), true, { seconds: currentTime.value }, true)
      return
    }
    playbackError.value = '音频加载失败，请检查网络或重新获取播放地址'
  }

  function seekTo(seconds: number) {
    if (!element || !Number.isFinite(seconds)) return
    element.currentTime = Math.max(0, Math.min(seconds, Math.max(0, duration.value)))
    currentTime.value = element.currentTime
    const progress = audioProgress(element.currentTime, duration.value)
    if (sameAsReader()) reader.setChapterScrollProgress(progress)
    recordResumeSeconds(element.currentTime)
  }

  function persistProgress(keepalive = false) {
    if (element && duration.value > 0) {
      const progress = audioProgress(element.currentTime, duration.value)
      if (sameAsReader()) reader.setChapterScrollProgress(progress)
      recordResumeSeconds(element.currentTime)
      persistToServer(currentIndex(), progress, keepalive)
      return
    }
    if (sameAsReader()) {
      if (keepalive) void reader.flushProgressToServerKeepalive()
      else void reader.flushProgressToServer()
    }
  }

  async function reloadPlayback() {
    const resumeAt = currentTime.value
    errorRetries = 0
    playbackError.value = ''
    await resolveChapter(currentIndex(), true, { seconds: resumeAt }, true)
  }

  function setPlaybackRate(value: unknown) {
    playbackRate.value = normalizeAudioPlaybackRate(value)
    localStorage.setItem('audio-playback-rate', String(playbackRate.value))
    applyRate()
  }

  /**
   * 把阅读器视图切回后台正在播放的那本书。
   *
   * 后台听 A 时用户去书架翻了 B，readerStore 已被 B 覆盖；点悬浮球「回到播放页」
   * 需要先恢复 A 的书目/目录/当前集，否则 /reader 渲染的是 B 而不是 A。
   * 音频本身仍在播，不重新 openCurrentChapter（watch 里 audioUrl 非空会跳过）。
   */
  function restorePlayingBook() {
    if (!sessionDetached()) return
    const s = session.value!
    reader.book = s.book
    reader.chapters = s.chapters
    reader.currentIndex = Math.max(0, Math.min(sessionIndex.value, s.chapters.length - 1))
    reader.content = audioUrl.value
    reader.loading = false
    reader.chaptersLoading = false
    reader.bookLoadError = ''
  }

  /** 停止后台播放（迷你播放条的「关闭」）：暂停并释放音频源，但保留续播进度。 */
  function stopPlayback() {
    persistProgress(true)
    loadGeneration += 1
    autoplayWhenReady = false
    pendingSeek = null
    detachAudioSource()
    audioUrl.value = ''
    isPlaying.value = false
    buffering.value = false
    loadingSource.value = false
    playbackError.value = ''
    initializedBookUrl = ''
    session.value = null
  }

  function onPageHide() {
    if (audioUrl.value) persistProgress(true)
  }

  function onVisibilityChange() {
    if (audioUrl.value && document.visibilityState === 'hidden') persistProgress(true)
  }

  /** App.vue 挂载后调用一次：绑定全局 watch 与页面生命周期监听。 */
  function startWatching() {
    if (stopWatcher) return
    stopWatcher = watch(
      () => [reader.book?.bookUrl || '', reader.chapters.length, reader.loading] as const,
      ([bookUrl, chapterCount, loading]) => {
        // 后台会话书目与当前 reader 是同一本、但目录分页后续补齐时，同步更新快照，
        // 避免「听 A 时前台也在看 A 的目录、翻到后来补出的集数」被旧快照挡住。
        if (
          session.value
          && bookUrl === session.value.book.bookUrl
          && !loading
          && chapterCount > session.value.chapters.length
        ) {
          session.value.chapters = reader.chapters.slice()
        }
        // 只有有声书才交给听书引擎；打开文字书/漫画书时不打断后台播放，也不误抓音频地址。
        if (!bookUrl || !chapterCount || loading || !isAudioBook(reader.book)) return
        if (initializedBookUrl === bookUrl || audioUrl.value) return
        initializedBookUrl = bookUrl
        resolvedUrls.clear()
        void openCurrentChapter()
      },
      { immediate: true },
    )
    if (!listenersBound && typeof window !== 'undefined') {
      window.addEventListener('pagehide', onPageHide)
      document.addEventListener('visibilitychange', onVisibilityChange)
      listenersBound = true
    }
  }

  function stopWatching() {
    stopWatcher?.()
    stopWatcher = null
    if (listenersBound && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', onPageHide)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      listenersBound = false
    }
    if (progressFlushTimer) {
      clearTimeout(progressFlushTimer)
      progressFlushTimer = null
    }
  }

  return {
    audioUrl,
    loadingSource,
    buffering,
    isPlaying,
    currentTime,
    duration,
    playbackError,
    playbackRate,
    book,
    chapter,
    sessionBookUrl: computed(() => session.value?.book.bookUrl || ''),
    sessionChaptersCount: computed(() => currentChapters().length),
    sessionIndex: computed(() => currentIndex()),
    bindElement,
    applyRate,
    resolveChapter,
    openCurrentChapter,
    togglePlayback,
    switchChapter,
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
    restorePlayingBook,
    stopPlayback,
    startWatching,
    stopWatching,
  }
})
