import { defineStore } from 'pinia'
import { ref, watch, computed } from 'vue'
import {
  applyDesktopVersionUpdate,
  cancelDesktopVersionUpdate,
  dismissVersionUpdate,
  getVersionUpdate,
} from '../api/update'
import { addReadingStats } from '../api/readingStats'
import { isTauriRuntime, isWebUiMode } from '../api/transport'
import type { DesktopUpdateProgress, VersionUpdateInfo } from '../types'
import { applySystemTheme } from '../utils/systemUi'
import type { LegadoWebdavConfig } from '../api/webdav'
import { invokeRaw } from '../api/invoke'
import {
  DEFAULT_BORDERLESS_SHORTCUT,
  normalizeBossKeyShortcut,
  normalizeBorderlessShortcut,
  normalizeTitlebarShortcut,
  DEFAULT_TITLEBAR_SHORTCUT,
} from '../utils/bossKey'
import { normalizeSearchConcurrency } from '../utils/searchConcurrency'

export const useAppStore = defineStore('app', () => {
  const STATS_KEY = 'reader-stats'
  const CLOSE_TO_TRAY_KEY = 'reader-close-to-tray'
  const LEGADO_WEBDAV_KEY = 'reader-legado-webdav'
  const LEGADO_SYNC_ENABLED_KEY = 'reader-legado-sync-enabled'
  const LEGADO_SYNC_PROMPT_KEY = 'reader-legado-sync-prompt'
  const BOSS_KEY_KEY = 'reader-boss-key'
  const BORDERLESS_MODE_KEY = 'reader-borderless-mode'
  const LEGACY_WINDOW_SHADOW_KEY = 'reader-window-shadow'
  const BORDERLESS_SHORTCUT_KEY = 'reader-borderless-shortcut'
  const HIDE_TITLEBAR_KEY = 'reader-hide-titlebar'
  const TITLEBAR_SHORTCUT_KEY = 'reader-titlebar-shortcut'
  const NETWORK_PROXY_MODE_KEY = 'reader-network-proxy-mode'
  const NETWORK_PROXY_URL_KEY = 'reader-network-proxy-url'
  const SEARCH_CONCURRENCY_KEY = 'reader-search-concurrency'
  const AUTO_SOURCE_VERIFICATION_KEY = 'reader-auto-source-verification'
  const SHOW_BOOK_COVERS_KEY = 'reader-show-book-covers'
  // ─── Theme ───
  const savedTheme = localStorage.getItem('theme') as 'light' | 'dark' | null
  const legacyReaderNight = localStorage.getItem('reader-isNight') === 'true'
  const theme = ref<'light' | 'dark'>(
    savedTheme || (legacyReaderNight ? 'dark' : 'light')
  )

  function setTheme(value: 'light' | 'dark') {
    theme.value = value
    localStorage.setItem('theme', value)
    applySystemTheme(value)
  }

  function toggleTheme() {
    setTheme(theme.value === 'light' ? 'dark' : 'light')
  }

  watch(theme, (val) => {
    localStorage.setItem('theme', val)
    applySystemTheme(val)
  }, { immediate: true })

  // ─── Window close behavior ───
  const closeToTray = ref(localStorage.getItem(CLOSE_TO_TRAY_KEY) === 'true')

  function setCloseToTray(value: boolean) {
    closeToTray.value = value
    localStorage.setItem(CLOSE_TO_TRAY_KEY, String(value))
  }

  function toggleCloseToTray() {
    setCloseToTray(!closeToTray.value)
  }

  const legadoWebdavConfig = ref<LegadoWebdavConfig>(loadLegadoWebdavConfig())

  function loadLegadoWebdavConfig(): LegadoWebdavConfig {
    try {
      const value = JSON.parse(localStorage.getItem(LEGADO_WEBDAV_KEY) || '{}')
      return {
        url: typeof value.url === 'string' ? value.url : '',
        account: typeof value.account === 'string' ? value.account : '',
        password: typeof value.password === 'string' ? value.password : '',
        directory: typeof value.directory === 'string' && value.directory.trim() ? value.directory : 'legado',
      }
    } catch {
      return { url: '', account: '', password: '', directory: 'legado' }
    }
  }

  function setLegadoWebdavConfig(value: LegadoWebdavConfig) {
    const next = {
      url: value.url.trim(),
      account: value.account.trim(),
      password: value.password,
      directory: value.directory?.trim() || 'legado',
    }
    legadoWebdavConfig.value = next
    localStorage.setItem(LEGADO_WEBDAV_KEY, JSON.stringify(next))
  }

  const legadoSyncEnabled = ref(localStorage.getItem(LEGADO_SYNC_ENABLED_KEY) !== 'disabled')

  function setLegadoSyncEnabled(value: boolean) {
    legadoSyncEnabled.value = value
    localStorage.setItem(LEGADO_SYNC_ENABLED_KEY, value ? 'enabled' : 'disabled')
  }

  /**
   * 云端进度比本地靠后时是否先询问再同步（对齐手机端「同步增强」）。
   * 默认关闭：保持旧行为，直接采用云端进度；开启后同步前弹确认框。
   */
  const legadoSyncPrompt = ref(localStorage.getItem(LEGADO_SYNC_PROMPT_KEY) === 'enabled')

  function setLegadoSyncPrompt(value: boolean) {
    legadoSyncPrompt.value = value
    localStorage.setItem(LEGADO_SYNC_PROMPT_KEY, value ? 'enabled' : 'disabled')
  }

  const bossKeyEnabled = ref(localStorage.getItem(BOSS_KEY_KEY) === 'enabled')
  const savedBossKeyShortcut = localStorage.getItem(`${BOSS_KEY_KEY}-shortcut`)
  const bossKeyShortcut = ref(normalizeBossKeyShortcut(savedBossKeyShortcut))
  if (savedBossKeyShortcut !== bossKeyShortcut.value) {
    localStorage.setItem(`${BOSS_KEY_KEY}-shortcut`, bossKeyShortcut.value)
  }

  async function applyBossKey() {
    if (!isTauriRuntime()) return
    await invokeRaw('configure_boss_key', {
      shortcut: bossKeyEnabled.value ? bossKeyShortcut.value : null,
    })
  }

  async function setBossKeyEnabled(value: boolean) {
    const previous = bossKeyEnabled.value
    bossKeyEnabled.value = value
    try {
      await applyBossKey()
      localStorage.setItem(BOSS_KEY_KEY, value ? 'enabled' : 'disabled')
    } catch (error) {
      bossKeyEnabled.value = previous
      throw error
    }
  }

  async function setBossKeyShortcut(value: string) {
    const normalizedValue = normalizeBossKeyShortcut(value)
    const previous = bossKeyShortcut.value
    bossKeyShortcut.value = normalizedValue
    try {
      await applyBossKey()
      localStorage.setItem(`${BOSS_KEY_KEY}-shortcut`, normalizedValue)
    } catch (error) {
      bossKeyShortcut.value = previous
      await applyBossKey().catch(() => undefined)
      throw error
    }
  }

  const savedTitlebarShortcut = localStorage.getItem(TITLEBAR_SHORTCUT_KEY)
  const hideTitlebar = ref(localStorage.getItem(HIDE_TITLEBAR_KEY) === 'enabled')
  const titlebarShortcut = ref(normalizeTitlebarShortcut(savedTitlebarShortcut))
  if (savedTitlebarShortcut !== titlebarShortcut.value) {
    localStorage.setItem(TITLEBAR_SHORTCUT_KEY, titlebarShortcut.value)
  }

  function setHideTitlebar(value: boolean) {
    hideTitlebar.value = value
    localStorage.setItem(HIDE_TITLEBAR_KEY, value ? 'enabled' : 'disabled')
  }

  function setTitlebarShortcut(value: string) {
    titlebarShortcut.value = normalizeTitlebarShortcut(value)
    localStorage.setItem(TITLEBAR_SHORTCUT_KEY, titlebarShortcut.value)
  }

  function resetTitlebarShortcut() {
    setTitlebarShortcut(DEFAULT_TITLEBAR_SHORTCUT)
  }

  function toggleTitlebar() {
    setHideTitlebar(!hideTitlebar.value)
  }

  // 无边框模式开启 = 关闭原生阴影。旧键曾保存“阴影是否开启”，只迁移一次。
  const legacyWindowShadow = localStorage.getItem(LEGACY_WINDOW_SHADOW_KEY)
  const savedBorderlessMode = localStorage.getItem(BORDERLESS_MODE_KEY)
  const borderlessMode = ref(
    savedBorderlessMode !== null
      ? savedBorderlessMode === 'enabled'
      : legacyWindowShadow === 'disabled',
  )
  if (savedBorderlessMode === null && legacyWindowShadow !== null) {
    localStorage.setItem(BORDERLESS_MODE_KEY, borderlessMode.value ? 'enabled' : 'disabled')
  }
  const savedBorderlessShortcut = localStorage.getItem(BORDERLESS_SHORTCUT_KEY)
  const borderlessShortcut = ref(normalizeBorderlessShortcut(savedBorderlessShortcut))
  if (savedBorderlessShortcut !== borderlessShortcut.value) {
    localStorage.setItem(BORDERLESS_SHORTCUT_KEY, borderlessShortcut.value)
  }

  /** 无边框实现：目前只有 Windows 可切换原生阴影。 */
  const borderlessKind = ref<'shadow' | 'none'>(
    typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
      ? 'shadow'
      : 'none',
  )

  async function detectBorderlessKind() {
    if (!isTauriRuntime()) {
      borderlessKind.value = 'none'
      return
    }
    try {
      borderlessKind.value = await invokeRaw<'shadow' | 'none'>('window_borderless_kind')
    } catch {
      borderlessKind.value = 'none'
    }
  }

  async function applyBorderlessMode() {
    if (!isTauriRuntime()) return
    if (borderlessKind.value === 'none') return
    await invokeRaw('set_borderless_mode', { enabled: borderlessMode.value })
  }

  async function setBorderlessMode(value: boolean) {
    const previous = borderlessMode.value
    borderlessMode.value = value
    try {
      await applyBorderlessMode()
      localStorage.setItem(BORDERLESS_MODE_KEY, value ? 'enabled' : 'disabled')
    } catch (error) {
      borderlessMode.value = previous
      await applyBorderlessMode().catch(() => undefined)
      throw error
    }
  }

  async function toggleBorderlessMode() {
    await setBorderlessMode(!borderlessMode.value)
  }

  function setBorderlessShortcut(value: string) {
    borderlessShortcut.value = normalizeBorderlessShortcut(value)
    localStorage.setItem(BORDERLESS_SHORTCUT_KEY, borderlessShortcut.value)
  }

  function resetBorderlessShortcut() {
    setBorderlessShortcut(DEFAULT_BORDERLESS_SHORTCUT)
  }

  // ─── Network proxy ───
  type NetworkProxyMode = 'system' | 'manual'
  type NetworkProxyStatus = {
    mode: NetworkProxyMode
    active: boolean
    address?: string | null
  }
  const savedProxyMode = localStorage.getItem(NETWORK_PROXY_MODE_KEY)
  const networkProxyMode = ref<NetworkProxyMode>(savedProxyMode === 'manual' ? 'manual' : 'system')
  const networkProxyUrl = ref(localStorage.getItem(NETWORK_PROXY_URL_KEY) || '')
  const networkProxyStatus = ref<NetworkProxyStatus | null>(null)

  async function applyNetworkProxy(
    mode: NetworkProxyMode = networkProxyMode.value,
    proxyUrl: string = networkProxyUrl.value,
  ) {
    if (!isTauriRuntime()) return null
    const status = await invokeRaw<NetworkProxyStatus>('configure_network_proxy', {
      mode,
      proxyUrl: mode === 'manual' ? proxyUrl.trim() : null,
    })
    networkProxyStatus.value = status
    return status
  }

  async function setNetworkProxy(mode: NetworkProxyMode, proxyUrl: string) {
    const normalizedUrl = proxyUrl.trim()
    const status = await applyNetworkProxy(mode, normalizedUrl)
    networkProxyMode.value = mode
    networkProxyUrl.value = normalizedUrl
    localStorage.setItem(NETWORK_PROXY_MODE_KEY, mode)
    localStorage.setItem(NETWORK_PROXY_URL_KEY, normalizedUrl)
    return status
  }

  // ─── Search concurrency ───
  const searchConcurrency = ref(
    normalizeSearchConcurrency(localStorage.getItem(SEARCH_CONCURRENCY_KEY)),
  )

  function setSearchConcurrency(value: number) {
    searchConcurrency.value = normalizeSearchConcurrency(value)
    localStorage.setItem(SEARCH_CONCURRENCY_KEY, String(searchConcurrency.value))
  }

  // ─── 主动弹出站点验证 ───
  const autoSourceVerification = ref(
    localStorage.getItem(AUTO_SOURCE_VERIFICATION_KEY) !== '0',
  )

  async function syncAutoSourceVerification() {
    if (!isTauriRuntime()) return autoSourceVerification.value
    try {
      const enabled = await invokeRaw<boolean>('get_auto_source_verification')
      autoSourceVerification.value = Boolean(enabled)
      localStorage.setItem(AUTO_SOURCE_VERIFICATION_KEY, enabled ? '1' : '0')
    } catch {
      // 后端不可用时保留本地偏好；实际请求以后端持久化设置为准。
    }
    return autoSourceVerification.value
  }

  async function setAutoSourceVerification(value: boolean) {
    const enabled = Boolean(value)
    let persisted = enabled
    if (isTauriRuntime()) {
      persisted = Boolean(
        await invokeRaw<boolean>('set_auto_source_verification', { enabled }),
      )
    }
    autoSourceVerification.value = persisted
    localStorage.setItem(AUTO_SOURCE_VERIFICATION_KEY, persisted ? '1' : '0')
    return persisted
  }

  // ─── 书籍卡片封面 ───
  // 关闭后 BookCard 不渲染封面位，改为紧凑文字卡片：既不请求 /cover，
  // 也不留下原来的 86px 封面列。纯显示偏好，不改书籍数据里的封面地址。
  const showBookCovers = ref(localStorage.getItem(SHOW_BOOK_COVERS_KEY) !== '0')

  function setShowBookCovers(value: boolean) {
    showBookCovers.value = value
    localStorage.setItem(SHOW_BOOK_COVERS_KEY, value ? '1' : '0')
  }

  // ─── 隐藏功能（在设置里可隐藏统计、RSS 等导航入口）───
  const HIDDEN_FEATURES_KEY = 'reader-hidden-features'
  const hiddenFeatures = ref<Set<string>>(new Set(readHiddenFeatures()))

  function readHiddenFeatures(): string[] {
    try {
      const raw = localStorage.getItem(HIDDEN_FEATURES_KEY)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []
    } catch {
      return []
    }
  }

  function persistHiddenFeatures() {
    localStorage.setItem(HIDDEN_FEATURES_KEY, JSON.stringify(Array.from(hiddenFeatures.value)))
  }

  function isFeatureHidden(key: string): boolean {
    return hiddenFeatures.value.has(key)
  }

  function toggleHiddenFeature(key: string) {
    if (hiddenFeatures.value.has(key)) {
      hiddenFeatures.value.delete(key)
    } else {
      hiddenFeatures.value.add(key)
    }
    persistHiddenFeatures()
  }

  // ─── User (single-user desktop: no auth) ───
  const AUTO_CHECK_UPDATE_KEY = 'reader-auto-check-update'
  const initialAutoCheckUpdate = (() => {
    try {
      return localStorage.getItem(AUTO_CHECK_UPDATE_KEY) !== '0'
    } catch {
      return true
    }
  })()
  /** 启动时自动检查版本更新并在有更新时弹窗提示。 */
  const autoCheckUpdate = ref(initialAutoCheckUpdate)

  function setAutoCheckUpdate(value: boolean) {
    autoCheckUpdate.value = value
    try {
      localStorage.setItem(AUTO_CHECK_UPDATE_KEY, value ? '1' : '0')
    } catch {
      // Ignore unavailable storage; keep runtime state anyway.
    }
  }

  const versionUpdate = ref<VersionUpdateInfo | null>(null)
  const versionUpdateLoading = ref(false)
  const desktopUpdateLoading = ref(false)
  const desktopUpdateProgress = ref<DesktopUpdateProgress | null>(null)
  const versionUpdateChecked = ref(false)
  let versionUpdateToastVersion = ''
  const canCheckVersionUpdate = computed(() => true)
  const hasVersionUpdateReminder = computed(() => !!versionUpdate.value?.shouldRemind)

  async function checkVersionUpdate(
    force = false,
    opts: { notify?: 'toast' | 'dialog'; silent?: boolean } = {},
  ) {
    if (versionUpdateLoading.value) return versionUpdate.value
    versionUpdateLoading.value = true
    try {
      const info = await getVersionUpdate(force)
      versionUpdate.value = info
      versionUpdateChecked.value = true
      if (info.shouldRemind && info.latestVersion && versionUpdateToastVersion !== info.latestVersion) {
        versionUpdateToastVersion = info.latestVersion
        if (opts.notify === 'dialog') {
          void promptVersionUpdate(info)
        } else {
          showToast(`发现新版本 ${info.latestVersion}`, 'warning')
        }
      }
      return info
    } catch (error) {
      if (force && !opts.silent) {
        showToast((error as Error).message || '检查更新失败', 'error')
      }
      return null
    } finally {
      versionUpdateLoading.value = false
    }
  }

  async function promptVersionUpdate(info: VersionUpdateInfo) {
    const go = await confirmDialog(
      `最新版本 ${info.latestVersion} 已发布，是否立即更新？\n（下载已自动接入系统/应用代理，直连失败时会尝试镜像加速）`,
      { title: '发现新版本' },
    )
    if (!go) return
    // 直接在更新进度弹窗中展示下载进度并开始应用内更新。
    updateDialogVisible.value = true
    const result = await applyDesktopUpdate()
    if (!result && desktopUpdateProgress.value?.stage !== 'failed') {
      // 未真正开始下载(如已是最新版本), 不停留在进度弹窗。
      updateDialogVisible.value = false
    }
  }

  /** 应用启动时的自动检查, 受「自动检查更新」开关控制。 */
  async function runStartupVersionCheck() {
    if (!autoCheckUpdate.value) return
    // 强制拉新: 启动检查若读缓存, 上次检查后新发布的版本要等缓存过期才可见,
    // 用户感知就是「打开了应用却没有更新弹窗」。每次启动一次请求远低于限额。
    // 失败静默: 离线/网络波动时不弹错误打扰。
    await checkVersionUpdate(true, { notify: 'dialog', silent: true })
  }

  async function dismissVersionUpdateReminder(version = versionUpdate.value?.latestVersion || '') {
    if (!version) {
      showToast('当前没有可忽略的版本', 'warning')
      return null
    }
    versionUpdateLoading.value = true
    try {
      const info = await dismissVersionUpdate(version)
      versionUpdate.value = info
      versionUpdateToastVersion = version
      showToast('已忽略当前版本更新提醒', 'success')
      return info
    } catch (error) {
      showToast((error as Error).message || '忽略版本失败', 'error')
      return null
    } finally {
      versionUpdateLoading.value = false
    }
  }

  // ─── UI State ───
  const showLoginModal = ref(false)
  const showSettingsDrawer = ref(false)
  /** 更新进度弹窗(确认更新后直接展示下载进度, 不跳转设置抽屉)。 */
  const updateDialogVisible = ref(false)

  function closeUpdateProgressDialog() {
    updateDialogVisible.value = false
  }
  const showSourceManager = ref(false)
  const showUserManager = ref(false)
  const showWebdavManager = ref(false)
  const showBookmarkManager = ref(false)
  const showTxtTocRuleManager = ref(false)
  const showReplaceRuleManager = ref(false)
  const isOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true)

  const initialReadingStats = (() => {
    const fallback = {
      totalSeconds: 0,
      openedBooks: [],
      readChapters: [],
      completedBooks: [],
    }
    try {
      const saved = JSON.parse(localStorage.getItem(STATS_KEY) || '{}')
      return {
        ...fallback,
        ...saved,
        totalSeconds: Number.isFinite(saved?.totalSeconds) ? Math.max(0, saved.totalSeconds) : 0,
        openedBooks: Array.isArray(saved?.openedBooks) ? saved.openedBooks.filter((item: unknown) => typeof item === 'string') : [],
        readChapters: Array.isArray(saved?.readChapters) ? saved.readChapters.filter((item: unknown) => typeof item === 'string') : [],
        completedBooks: Array.isArray(saved?.completedBooks) ? saved.completedBooks.filter((item: unknown) => typeof item === 'string') : [],
      }
    } catch {
      return fallback
    }
  })()

  const readingStats = ref<{
    totalSeconds: number
    openedBooks: string[]
    readChapters: string[]
    completedBooks: string[]
  }>(initialReadingStats)
  let readingSessionStartedAt = 0
  let readingSessionPendingSeconds = 0
  let readingSessionBook: { bookUrl: string; bookName: string; bookAuthor: string } | null = null
  const readingSessionActive = ref(false)
  let readingSessionVisibilityBound = false
  let readingSessionHasWindowFocus = true
  let readingStatsFlushQueue = Promise.resolve()

  /** 单次上报上限: 服务端同样限制 24h, 长会话分段避免整段被截断。 */
  const READING_STATS_FLUSH_CHUNK_SECONDS = 60 * 60

  function persistStats() {
    localStorage.setItem(STATS_KEY, JSON.stringify(readingStats.value))
  }

  function readingSessionShouldRun() {
    if (!readingSessionBook?.bookUrl) return false
    if (typeof document === 'undefined') return true
    return document.visibilityState !== 'hidden' && readingSessionHasWindowFocus
  }

  function resumeReadingSessionClock() {
    if (!readingSessionShouldRun()) {
      pauseReadingSessionClock()
      return
    }
    if (!readingSessionStartedAt) {
      readingSessionStartedAt = Date.now()
    }
    readingSessionActive.value = true
  }

  function pauseReadingSessionClock() {
    flushReadingSession()
    readingSessionActive.value = false
  }

  function handleReadingSessionVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      pauseReadingSessionClock()
    } else {
      resumeReadingSessionClock()
    }
  }

  function handleReadingSessionWindowBlur() {
    readingSessionHasWindowFocus = false
    pauseReadingSessionClock()
  }

  function handleReadingSessionWindowFocus() {
    readingSessionHasWindowFocus = true
    resumeReadingSessionClock()
  }

  function bindReadingSessionVisibility() {
    if (readingSessionVisibilityBound || typeof document === 'undefined') return
    document.addEventListener('visibilitychange', handleReadingSessionVisibilityChange)
    window.addEventListener('blur', handleReadingSessionWindowBlur)
    window.addEventListener('focus', handleReadingSessionWindowFocus)
    readingSessionVisibilityBound = true
  }

  function flushReadingSession() {
    if (!readingSessionStartedAt) return
    const delta = Math.max(0, Math.round((Date.now() - readingSessionStartedAt) / 1000))
    readingSessionStartedAt = 0
    readingSessionActive.value = false
    readingSessionPendingSeconds += delta
    void flushReadingSessionStats()
  }

  function flushReadingSessionStats() {
    const book = readingSessionBook
    let remaining = readingSessionPendingSeconds
    readingSessionPendingSeconds = 0
    if (remaining <= 0) return

    const total = remaining
    readingStats.value.totalSeconds += total
    persistStats()

    const chunks: number[] = []
    while (remaining > 0) {
      const chunk = Math.min(remaining, READING_STATS_FLUSH_CHUNK_SECONDS)
      chunks.push(chunk)
      remaining -= chunk
    }

    readingStatsFlushQueue = readingStatsFlushQueue.then(async () => {
      for (const chunk of chunks) {
        await addReadingStats({
          seconds: chunk,
          bookUrl: book?.bookUrl,
          bookName: book?.bookName,
          bookAuthor: book?.bookAuthor,
        }).catch(() => undefined)
      }
    })
  }

  async function applyDesktopUpdate() {
    if (desktopUpdateLoading.value) return null
    if (!versionUpdate.value?.updateAvailable) {
      showToast('当前没有可安装的新版本', 'warning')
      return null
    }
    desktopUpdateLoading.value = true
    desktopUpdateProgress.value = {
      stage: 'checking',
      percent: 0,
      downloaded: 0,
      total: 0,
      message: '正在确认最新版本',
    }
    try {
      const result = await applyDesktopVersionUpdate((progress) => {
        desktopUpdateProgress.value = progress
      })
      showToast(result.message, 'success')
      return result
    } catch (error) {
      if (desktopUpdateProgress.value?.stage !== 'failed') {
        desktopUpdateProgress.value = {
          stage: 'failed',
          percent: null,
          downloaded: desktopUpdateProgress.value?.downloaded || 0,
          total: desktopUpdateProgress.value?.total || 0,
          message: '更新失败',
        }
      }
      showToast((error as Error).message || '更新失败', 'error')
      return null
    } finally {
      desktopUpdateLoading.value = false
    }
  }

  async function cancelDesktopUpdate() {
    if (!desktopUpdateLoading.value) return false
    try {
      const result = await cancelDesktopVersionUpdate()
      return Boolean(result?.cancelled)
    } catch {
      return false
    }
  }

  function setReadingSessionBook(bookUrl?: string, bookName?: string, bookAuthor?: string) {
    const normalizedUrl = bookUrl?.trim() || ''
    const nextBook = normalizedUrl
      ? { bookUrl: normalizedUrl, bookName: bookName?.trim() || '未命名书籍', bookAuthor: bookAuthor?.trim() || '' }
      : null

    if (readingSessionBook?.bookUrl === nextBook?.bookUrl) {
      readingSessionBook = nextBook
      return
    }

    const wasRunning = readingSessionStartedAt > 0
    if (wasRunning) flushReadingSession()
    readingSessionBook = nextBook
    if (wasRunning) resumeReadingSessionClock()
  }

  function startReadingSession(bookUrl?: string, bookName?: string, bookAuthor?: string) {
    setReadingSessionBook(bookUrl, bookName, bookAuthor)
    bindReadingSessionVisibility()
    resumeReadingSessionClock()
  }

  function stopReadingSession() {
    pauseReadingSessionClock()
    readingSessionBook = null
    readingSessionActive.value = false
  }

  function markBookOpened(bookUrl: string) {
    if (!readingStats.value.openedBooks.includes(bookUrl)) {
      readingStats.value.openedBooks.push(bookUrl)
      persistStats()
    }
  }

  function markChapterRead(bookUrl: string, index: number, totalChapters: number) {
    const key = `${bookUrl}#${index}`
    const isFirstRead = !readingStats.value.readChapters.includes(key)
    if (isFirstRead) readingStats.value.readChapters.push(key)
    if (totalChapters > 0 && index >= totalChapters - 1 && !readingStats.value.completedBooks.includes(bookUrl)) {
      readingStats.value.completedBooks.push(bookUrl)
    }
    persistStats()
    return isFirstRead
  }

  const readingStatsSummary = computed(() => {
    const totalMinutes = Math.floor(readingStats.value.totalSeconds / 60)
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    return {
      totalSeconds: readingStats.value.totalSeconds,
      totalTimeText: hours ? `${hours}小时${minutes}分钟` : `${Math.max(1, totalMinutes)}分钟`,
      openedBooks: readingStats.value.openedBooks.length,
      readChapters: readingStats.value.readChapters.length,
      completedBooks: readingStats.value.completedBooks.length,
    }
  })

  // ─── Toast ───
  const toasts = ref<Array<{ id: number; message: string; type: string }>>([])
  let toastId = 0
  /** 记录自动消失的定时器, 点击关闭时一并清掉, 避免留下悬空回调。 */
  const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()

  /** 手动关闭一条提示(点击提示本身)。 */
  function dismissToast(id: number) {
    const timer = toastTimers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      toastTimers.delete(id)
    }
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }

  function showToast(message: string, type: 'success' | 'error' | 'warning' = 'success') {
    const id = ++toastId
    toasts.value.push({ id, message, type })
    toastTimers.set(id, setTimeout(() => dismissToast(id), 3000))
  }

  function setOnlineStatus(value: boolean) {
    isOnline.value = value
  }

  // ─── 全局确认弹窗（替代原生 confirm，避免 Tauri 里显示 tauri.localhost）───
  const confirmState = ref<{
    message: string
    title?: string
    danger?: boolean
    resolve: (ok: boolean) => void
  } | null>(null)

  function confirmDialog(message: string, opts: { title?: string; danger?: boolean } = {}): Promise<boolean> {
    return new Promise((resolve) => {
      confirmState.value = { message, title: opts.title, danger: opts.danger, resolve }
    })
  }

  function resolveConfirm(ok: boolean) {
    confirmState.value?.resolve(ok)
    confirmState.value = null
  }

  // ─── 迷你模式(小窗置顶) ───
  // 状态以 Rust 侧 window-state.json 为准(桌面壳启动时要据此决定建窗尺寸),
  // 前端只镜像一份驱动紧凑布局, 因此不写 localStorage。
  const miniMode = ref(false)

  async function syncWindowMode() {
    if (!isTauriRuntime()) return
    try {
      const mode = await invokeRaw<{ miniMode: boolean; alwaysOnTop: boolean }>('get_window_mode')
      miniMode.value = Boolean(mode?.miniMode)
    } catch {
      // 查询失败时保持默认(非迷你), 不影响正常使用。
    }
  }

  async function toggleMiniMode() {
    if (!isTauriRuntime()) {
      throw new Error('迷你模式仅在桌面应用可用')
    }
    const mode = await invokeRaw<{ miniMode: boolean; alwaysOnTop: boolean }>('toggle_mini_mode')
    miniMode.value = Boolean(mode?.miniMode)
    showToast(miniMode.value ? '已进入迷你模式' : '已退出迷你模式', 'success')
    return mode
  }

  // ─── Web 精简模式 ───
  /**
   * 是否运行在浏览器里(由 `src/server` 托管, 不是 Tauri WebView)。
   *
   * Web 端的目标只是"用手机躺着看书", 因此**砍掉一切与阅读无关的入口**:
   * 书海(需多源搜索, 走 ipc::Channel 未实现)、统计、RSS、书源管理、WebDAV、
   * 版本更新、迷你模式、老板键……留着它们只会让人以为功能坏了。
   *
   * 判据统一走 `api/transport` 的 `isWebUiMode()` —— 项目里曾经散着五份
   * `'__TAURI_INTERNALS__' in window` 字面量, 改一处漏一处就会出现"界面按
   * 桌面端渲染、接口却按浏览器发"这种自相矛盾的状态。
   */
  const isWebMode = computed(() => isWebUiMode())

  /** 集成的导航项在 Web 端是否该显示。 */
  function isNavVisible(key: 'home' | 'explore' | 'recent' | 'rss'): boolean {
    if (isWebMode.value) {
      // Web 端只保留书架与最近阅读 —— 其余都没有可用的后端能力。
      return key === 'home' || key === 'recent'
    }
    if (key === 'recent') return !isFeatureHidden('stats')
    if (key === 'rss') return !isFeatureHidden('rss')
    return true
  }

  return {
    theme, setTheme, toggleTheme,
    miniMode, syncWindowMode, toggleMiniMode,
    closeToTray, setCloseToTray, toggleCloseToTray,
    legadoWebdavConfig, setLegadoWebdavConfig, legadoSyncEnabled, setLegadoSyncEnabled,
    legadoSyncPrompt, setLegadoSyncPrompt,
    bossKeyEnabled, bossKeyShortcut, applyBossKey, setBossKeyEnabled, setBossKeyShortcut,
    borderlessMode, borderlessShortcut, borderlessKind,
    detectBorderlessKind,
    applyBorderlessMode, setBorderlessMode, toggleBorderlessMode,
    setBorderlessShortcut, resetBorderlessShortcut,
    hideTitlebar, titlebarShortcut,
    setHideTitlebar, setTitlebarShortcut, resetTitlebarShortcut, toggleTitlebar,
    networkProxyMode, networkProxyUrl, networkProxyStatus, applyNetworkProxy, setNetworkProxy,
    searchConcurrency, setSearchConcurrency,
    autoSourceVerification, syncAutoSourceVerification, setAutoSourceVerification,
    showBookCovers, setShowBookCovers,
    versionUpdate, versionUpdateLoading, desktopUpdateLoading, desktopUpdateProgress, versionUpdateChecked, canCheckVersionUpdate, hasVersionUpdateReminder,
    autoCheckUpdate, setAutoCheckUpdate, runStartupVersionCheck,
    checkVersionUpdate, dismissVersionUpdateReminder, applyDesktopUpdate, cancelDesktopUpdate,
    showLoginModal, showSettingsDrawer, showSourceManager, showUserManager, showWebdavManager,
    showBookmarkManager, showTxtTocRuleManager, showReplaceRuleManager,
    updateDialogVisible, closeUpdateProgressDialog,
    isOnline, setOnlineStatus,
    readingStats, readingStatsSummary, startReadingSession, stopReadingSession, setReadingSessionBook,
    markBookOpened, markChapterRead,
    toasts, showToast, dismissToast,
    confirmState, confirmDialog, resolveConfirm,
    hiddenFeatures, isFeatureHidden, toggleHiddenFeature,
    isWebMode, isNavVisible,
  }
})
