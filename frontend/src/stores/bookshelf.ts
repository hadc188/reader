import { defineStore } from 'pinia'
import { ref, shallowRef, computed } from 'vue'
import { isTauriRuntime } from '../api/transport'
import {
  getBookshelfWithCacheInfo,
  getBookGroups,
  deleteBook as apiDeleteBook,
  deleteBooksWithProgress as apiDeleteBooksWithProgress,
  type DeleteBooksProgress,
  saveBook as apiSaveBook,
  saveBookGroupId as apiSaveBookGroupId,
  saveBookGroup as apiSaveBookGroup,
  saveBookGroupOrder as apiSaveBookGroupOrder,
  deleteBookGroups as apiDeleteBookGroups,
  saveBooks as apiSaveBooks,
  setBooksGroupMask as apiSetBooksGroupMask,
} from '../api/bookshelf'
import type { Book, BookGroup, SearchBook } from '../types'
import { clearGroupsFromBook } from '../utils/bookGroupBits'
import {
  DEFAULT_BOOK_SORT,
  applyManualOrder,
  isRetiredBookSort,
  normalizeBookSort,
  sortBooks,
  toAvailableBookSort,
  toMillis,
} from '../utils/bookshelfSort'
import { clearRecentReadBooks, getRecentReadBookKey, loadRecentReadBooks, removeRecentReadBook } from '../utils/recentBooks'
import { getSearchSessionCache } from '../utils/searchSessionCache'
import { shelfMatchKey } from '../utils/searchRank'
import { getSourceCandidateCache, sourceCandidateBookKey } from '../utils/sourceCandidateCache'
import { clearReadHistory } from '../utils/readHistory'

/** 书架排序方式的存储键。与 Legado 的 `bookshelfSort` 偏好同名同义。 */
const BOOK_SORT_KEY = 'bookshelf-sort'

/** 读取持久化的排序方式; 存储不可用或值非法时回落到默认。
 *
 *  「手动排序」已从菜单下架, 存量的 3 在这里直接迁移到默认档并写回 —— 否则
 *  用户会卡在一个菜单里选不出来的状态(书架按 order 排, 却无法再选中它)。 */
function readStoredSort(): number {
  try {
    const raw = localStorage.getItem(BOOK_SORT_KEY)
    const sort = toAvailableBookSort(raw)
    if (raw !== null && normalizeBookSort(raw) !== sort) {
      writeStoredSort(sort)
    }
    return sort
  } catch {
    return DEFAULT_BOOK_SORT
  }
}

/** 写入排序方式; 存储不可用时只保留内存态, 不影响本次会话。 */
function writeStoredSort(value: number) {
  try {
    localStorage.setItem(BOOK_SORT_KEY, String(value))
  } catch {
    // Ignore unavailable storage.
  }
}

export const useBookshelfStore = defineStore('bookshelf', () => {
  // ─── Bookshelf ───
  const books = ref<Book[]>([])
  const recentBooks = ref<Book[]>([])
  const loading = ref(false)
  /** 是否成功拉过一次书架。
   *
   *  给阅读页的「加入书架」入口用：`books` 为空既可能是「书架真的空」，也可能
   *  是「还没加载」。只看 `books.length` 会把后者当成前者，对一本其实已在书架
   *  的书显示「加入书架」，点下去是一次覆盖写。 */
  const loaded = ref(false)
  const sorting = ref(false)

  async function refreshRecentBooks() {
    const shelfMap = new Map(books.value.map((book) => [getRecentReadBookKey(book), book]))
    recentBooks.value = loadRecentReadBooks().map((entry) => {
      const shelfBook = shelfMap.get(getRecentReadBookKey(entry))
      const merged = shelfBook
        ? {
            ...entry,
            ...shelfBook,
            recentReadAt: entry.recentReadAt,
            durChapterTime: entry.recentReadAt,
          }
        : entry
      return merged
    })
  }

  async function removeRecentBook(book: Pick<Book, 'bookUrl' | 'origin'>) {
    removeRecentReadBook(book)
    await refreshRecentBooks()
  }

  async function clearAllRecentBooks() {
    clearRecentReadBooks()
    await refreshRecentBooks()
  }

  /** 重新拉书架。
   *
   *  `prefetch: false` 用于**阅读页**：那里只为判断"这本书在不在书架"，
   *  而缺省行为会让后端把书架里每本没有目录缓存的书都联网抓一遍目录 ——
   *  几十个请求会和正在读的这章正文抢连接池与书源限速额度。书架/探索/详情
   *  这些"以书架为主角"的页面仍用缺省值，顺带把目录缓存建起来。 */
  async function fetchBooks(options: { prefetch?: boolean; silent?: boolean } = {}) {
    if (!options.silent) loading.value = true
    try {
      await loadBooks(options)
    } finally {
      if (!options.silent) loading.value = false
    }
  }

  /** 刷新书架时保留内存里更新的阅读进度，避免旧快照把刚读过的书闪回原位。 */
  function keepNewerLocalProgress(remote: Book, local: Book | undefined): Book {
    if (!local) return remote
    if (toMillis(local.durChapterTime) <= toMillis(remote.durChapterTime)) return remote
    return {
      ...remote,
      durChapterIndex: local.durChapterIndex ?? remote.durChapterIndex,
      durChapterPos: local.durChapterPos ?? remote.durChapterPos,
      durChapterTitle: local.durChapterTitle ?? remote.durChapterTitle,
      durChapterTime: local.durChapterTime,
    }
  }

  /// 共用的书架加载逻辑: 读取书架及应用本地缓存信息后刷新最近阅读。
  async function loadBooks(options: { prefetch?: boolean } = {}) {
    const fetched = await getBookshelfWithCacheInfo({ prefetch: options.prefetch })
    const localByUrl = new Map(books.value.map((book) => [book.bookUrl, book]))
    books.value = fetched.map((book) => keepNewerLocalProgress(book, localByUrl.get(book.bookUrl)))
    // 只有真正拿到数据才算「已加载」: 抛错时保持 false, 阅读页便不会据此判定。
    loaded.value = true
    await refreshRecentBooks()
  }

  /** 缓存管理刷新概览后，同步书架卡片上的本地章节数。 */
  function setCachedChapterCounts(counts: ReadonlyMap<string, number>) {
    books.value = books.value.map((book) => {
      const count = counts.get(book.bookUrl)
      return count === undefined || book.cachedChapterCount === count
        ? book
        : { ...book, cachedChapterCount: count }
    })
  }

  async function removeBook(book: Book) {
    await apiDeleteBook(book)
    books.value = books.value.filter((b) => b.bookUrl !== book.bookUrl)
    // 「已读」标记只存在本机 localStorage，删书后必须一起清掉：
    // 否则重新加入同一本书会直接继承上一次的已读状态（目录显示已读、
    // 「隐藏已读」还会把它跳过），看起来像数据没删干净。
    clearReadHistory(book.bookUrl)
    // 书都删了，「可读书源」候选缓存没有继续留着的理由：它只服务于详情页/
    // 换源面板，而那两处只会为仍在书架（或刚搜到）的书打开。不清的话它会一直
    // 占着 LRU 名额，直到被别的书挤掉 —— 属于「不及时清理」。
    // 键必须与详情页同源（`sourceCandidateBookKey`），否则删不到同一条。
    getSourceCandidateCache().delete(sourceCandidateBookKey({
      name: book.name,
      author: book.author,
      bookUrl: book.bookUrl,
      origin: book.origin,
    }))
    await refreshRecentBooks()
  }

  /** 把保存返回的书记录直接同步进内存书架，避免整表刷新。 */
  function applySavedBook(book: Book) {
    const identity = shelfMatchKey(book)
    const hasIdentity = book.name.trim() !== ''
    const index = books.value.findIndex((item) => (
      item.bookUrl === book.bookUrl
      || (hasIdentity && shelfMatchKey(item) === identity)
    ))
    if (index >= 0) {
      const existing = books.value[index]!
      const next = books.value.slice()
      next[index] = {
        ...book,
        cachedChapterCount: book.cachedChapterCount ?? existing.cachedChapterCount,
      }
      books.value = next
    } else {
      books.value = [...books.value, book]
    }
    void refreshRecentBooks()
  }

  /** 加入书架并立刻同步内存书架，保证 canAddToShelf 即时生效。 */
  async function addBook(book: Book) {
    const saved = await apiSaveBook(book)
    applySavedBook(saved ?? book)
    return saved
  }

  // ─── Groups ───
  const groups = ref<BookGroup[]>([])
  const activeGroupId = ref<number>(-1) // -1 = all

  /** 内置标签名: 同名分组再出现一次同样是重复项。 */
  const BUILTIN_GROUP_NAMES = new Set(['全部', '未分组'])

  /** 匹配 `orderNo` 后按数组原序稳定排列: showAll 把原始 groups 放在末尾,
   *  展示时再整体归位。这样相邻移动只换 id, 不会把任何一条从表中丢掉。 */
  const orderedGroups = computed(() => {
    const next = [...groups.value].sort((a, b) => (
    (a.orderNo ?? 0) - (b.orderNo ?? 0)
    ))
    return next
  })

  const displayGroups = computed(() => {
    const all: BookGroup = { groupId: -1, groupName: '全部' }
    const ungrouped: BookGroup = { groupId: 0, groupName: '未分组' }
    // 只展示正 id 的真实分组: Legado 的保留分组(-1 全部 / -2 本地 / -3 音频 /
    // -4 网络未分组 / -5 本地未分组 / -6 视频 / -11 更新失败)是查询投影而非位域,
    // `filteredBooks` 的 `group & groupId` 对负数恒为 0, 点进去永远是空书架;
    // id 为 -1 的那条还会与上面内置的「全部」并排重复。
    //
    // 只在展示层过滤, 不从 store 里删数据 —— 分组本身仍要原样保留:
    // 备份恢复与写回要把 Legado 的完整分组表还给对方。
    return [all, ...visibleGroups.value, ungrouped]
  })

  /** 可被用户管理的真实分组: 正 id 且不与内置标签重名。
   *
   *  分组管理弹窗用的是这一份而不是 `groups` —— 否则用户在弹窗里会看到
   *  「全部 / 本地 / 音频」这些 Legado 虚拟分组, 还能把它们删掉, 删了就直接
   *  污染备份数据; 而标签栏里又看不到它们, 前后不一致。 */
  const visibleGroups = computed(() => (
    orderedGroups.value.filter((group) => (
      group.groupId > 0 && !BUILTIN_GROUP_NAMES.has(group.groupName)
    ))
  ))

  const filteredBooks = computed(() => {
    if (activeGroupId.value === -1) return books.value
    if (activeGroupId.value === 0) {
      return books.value.filter((b) => !b.group || b.group === 0)
    }
    return books.value.filter(
      (b) => b.group && (b.group & activeGroupId.value) !== 0
    )
  })

  // ─── 书架排序 ───
  /** 全局排序方式(持久化到 localStorage, 对齐 Legado 的 `AppConfig.bookshelfSort`)。 */
  const sortMode = ref(toAvailableBookSort(readStoredSort()))
  /** 当前分组自己的排序方式; 分组没有单独设置时返回 null, 由全局设置兜底。 */
  const activeGroupSort = computed<number | null>(() => {
    const id = activeGroupId.value
    if (id <= 0) return null
    const group = groups.value.find((g) => g.groupId === id)
    // Legado 用 -1 表示「跟随全局」, 缺失/null 同理。
    if (!group || typeof group.bookSort !== 'number' || group.bookSort < 0) return null
    // 分组上若还留着已下架的「手动排序」, 同样按「跟随全局」处理 —— 否则这个
    // 分组会永远按 order 排序, 而菜单里没有能改回来的选项。
    if (isRetiredBookSort(group.bookSort)) return null
    return group.bookSort
  })
  /** 当前实际生效的排序方式: 分组级设置优先于全局。 */
  const effectiveSortMode = computed(() => activeGroupSort.value ?? sortMode.value)

  /** 按当前排序方式排好序的书架(标签栏与书目网格都用它)。
   *
   *  `effectiveSortMode` 已不含下架值; 这里再过一次 `toAvailableBookSort` 是
   *  为了 defensive: 菜单只暴露可选项, 排序计算也只用可选项 —— 「手动排序」的
   *  比较分支保留在 `sortBooks` 里, 供仍需按 order 排列的调用方(如备份往返)使用。 */
  const sortedBooks = computed(() => sortBooks(filteredBooks.value, effectiveSortMode.value))

  function setSortMode(value: number) {
    sortMode.value = toAvailableBookSort(value)
    writeStoredSort(sortMode.value)
  }

  /** 设置当前分组的排序方式。`null` 表示跟随全局(写回 -1, 与 Legado 同义)。 */
  async function setActiveGroupSort(value: number | null) {
    const id = activeGroupId.value
    if (id <= 0) return
    const group = groups.value.find((g) => g.groupId === id)
    if (!group) return
    const nextSort = value === null ? -1 : toAvailableBookSort(value)
    await apiSaveBookGroup({
      groupId: group.groupId,
      groupName: group.groupName,
      orderNo: group.orderNo ?? 0,
      bookSort: nextSort,
    })
    await fetchGroups()
  }

  async function fetchGroups(options: { preserveOnError?: boolean } = {}) {
    try {
      groups.value = await getBookGroups()
    } catch (error) {
      if (options.preserveOnError) throw error
      groups.value = []
    }
    // 当前选中的分组若已不在标签栏(被删掉, 或本身就是不展示的 Legado 虚拟分组
    // -2 本地 / -3 音频 等), 筛选会指向一个看不到的空列表 —— 回到「全部」。
    if (
      activeGroupId.value !== -1
      && activeGroupId.value !== 0
      && !displayGroups.value.some((group) => group.groupId === activeGroupId.value)
    ) {
      activeGroupId.value = -1
    }
  }

  async function saveGroup(groupName: string, groupId = 0) {
    // 记住刷新前的 id 集 —— 新建后列表里**多出来的**那个才是本次分配的 id。
    // 不能按名字找: 后端不查重名, 同名时 find 命中的是旧分组, 勾选会挂错。
    const knownIds = new Set(groups.value.map((group) => group.groupId))
    try {
      await apiSaveBookGroup({
        groupId,
        groupName,
        orderNo: groupId === 0
          ? Math.max(-1, ...groups.value.map((group) => group.orderNo ?? 0)) + 1
          : groups.value.find((group) => group.groupId === groupId)?.orderNo ?? 0,
      })
      await fetchGroups({ preserveOnError: true })
    } catch (error) {
      await fetchGroups().catch(() => undefined)
      throw error
    }
    if (groupId !== 0) return groupId
    return groups.value.find((group) => !knownIds.has(group.groupId))?.groupId ?? 0
  }

  /** 按展示顺序整表落盘。调用方传入完整分组表(含虚拟分组),
   *  这里只重写 orderNo, 不增删任何 id。 */
  async function reorderGroups(
    draggedId: number,
    targetId: number,
    placement: 'before' | 'after' = 'before',
  ) {
    if (draggedId === targetId) return
    const snapshot = groups.value.slice()
    const next = [...orderedGroups.value]
    const visible = visibleGroups.value
    const from = visible.findIndex((group) => group.groupId === draggedId)
    const to = visible.findIndex((group) => group.groupId === targetId)
    if (from < 0 || to < 0) return

    const visibleNext = [...visible]
    const [moved] = visibleNext.splice(from, 1)
    if (!moved) return
    const insertAt = placement === 'after'
      ? (from < to ? to : to + 1)
      : (from < to ? to - 1 : to)
    visibleNext.splice(insertAt, 0, moved)

    const visibleIds = new Set(visibleNext.map((group) => group.groupId))
    let visibleIndex = 0
    const reordered = next.map((group) => {
      if (!visibleIds.has(group.groupId)) return group
      const nextGroup = visibleNext[visibleIndex++]!
      return nextGroup.orderNo === visibleIndex - 1
        ? nextGroup
        : { ...nextGroup, orderNo: visibleIndex - 1 }
    })
    groups.value = reordered

    try {
      await apiSaveBookGroupOrder(groups.value)
    } catch (error) {
      groups.value = snapshot
      throw error
    }
  }

  async function removeGroup(groupId: number) {
    await removeGroups([groupId])
  }

  /** 批量删除分组。
   *
   *  除了删分组本身, 还要把书架上各书的 `group` 位域里对应的位清掉并把**这批书
   *  写回后端** —— 原来的单删版本只改了内存, 下次 fetchBooks 会把旧位读回来,
   *  书就继续挂在已删除的分组上。 */
  async function removeGroups(groupIds: number[]) {
    if (!groupIds.length) return
    await apiDeleteBookGroups(groupIds)
    const removed = new Set(groupIds)
    groups.value = groups.value.filter((group) => !removed.has(group.groupId))
    if (removed.has(activeGroupId.value)) activeGroupId.value = -1

    // 位域清理: 只要有任何一本书的归属发生变化就整体写回一次。
    const snapshot = books.value.slice()
    let changed = false
    books.value = books.value.map((book) => {
      const next = clearGroupsFromBook(book, groupIds)
      if (next !== book) changed = true
      return next
    })
    if (!changed) return

    try {
      // save_books 是**整表覆盖**(不是合并), 所以写回的是内存快照。
      await apiSaveBooks(books.value)
    } catch (error) {
      // 必须回滚内存: 否则随后任何一次 reorderBooks / moveBookToFront 也会调
      // apiSaveBooks, 把这个没落盘的清位结果推给后端, 静默改掉书的归属。
      // 分组本身已经删掉了, 所以回滚的只是位域 —— 比留下脏快照安全。
      books.value = snapshot
      throw error
    }
  }

  // ─── Search ───
  const searchResults = shallowRef<SearchBook[]>([])
  const isSearching = ref(false)
  const searchKey = ref('')
  const searchScope = ref<'all' | 'group' | 'source'>('all')
  const searchGroup = ref('')
  const searchSourceUrl = ref('')

  function startSearch(key: string, options: {
    scope?: 'all' | 'group' | 'source'
    group?: string
    sourceUrl?: string
  } = {}) {
    const nextKey = key.trim()
    if (!nextKey) {
      clearSearch()
      return
    }

    searchScope.value = options.scope || 'all'
    searchGroup.value = options.group || ''
    searchSourceUrl.value = options.sourceUrl || ''
    searchKey.value = nextKey
  }

  /** 结束这次搜索（返回书架 / 顶栏清空搜索）。
   *
   *  同时清掉搜索结果缓存：离开搜索页就代表这轮搜索结束，下次再搜同一个词
   *  应当拿最新结果，而不是先看到一份过期列表。
   *  注意「进阅读页」不走这里 —— 那是临时离开，缓存要留着。 */
  function clearSearch() {
    const hadSearch = Boolean(searchKey.value) || searchResults.value.length > 0
    searchResults.value = []
    searchKey.value = ''
    isSearching.value = false
    searchScope.value = 'all'
    searchGroup.value = ''
    searchSourceUrl.value = ''
    getSearchSessionCache().clear()
    if (hadSearch && isTauriRuntime()) {
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('trim_app_memory'))
        .catch(() => undefined)
    }
  }

  const isSearchMode = computed(() => searchKey.value.length > 0)

  // ─── Edit mode and Selection ───
  const editMode = ref(false)
  const selectedBookUrls = ref<Set<string>>(new Set())

  function toggleSelection(url: string) {
    // Vue 3 的 ref 对 Set 的 mutation(add/delete)不会触发响应式更新,
    // 必须创建新 Set 重新赋值才能让依赖 selectedBookUrls 的 UI 更新。
    const next = new Set(selectedBookUrls.value)
    if (next.has(url)) {
      next.delete(url)
    } else {
      next.add(url)
    }
    selectedBookUrls.value = next
  }

  function selectAll() {
    selectedBookUrls.value = new Set(filteredBooks.value.map(b => b.bookUrl))
  }

  function clearSelection() {
    selectedBookUrls.value = new Set()
  }

  async function bulkDelete(
    onProgress?: (progress: DeleteBooksProgress) => void,
  ): Promise<{ deleted: number; removedUrls: string[]; cacheCleanupFailed: number; fileCleanupFailed: number }> {
    const toDelete = books.value
      .filter(b => selectedBookUrls.value.has(b.bookUrl))
      .map(b => ({ bookUrl: b.bookUrl, origin: b.origin }))
    
    if (toDelete.length === 0) {
      return { deleted: 0, removedUrls: [], cacheCleanupFailed: 0, fileCleanupFailed: 0 }
    }
    // 删除前先记下被删的书：清候选缓存需要 name/author/bookUrl/origin 全套，
    // 而删除请求完成后 books 里就查不到了。
    const removedBooks = books.value.filter(b => selectedBookUrls.value.has(b.bookUrl))
    let result = {
      deleted: 0,
      removedUrls: [] as string[],
      cacheCleanupFailed: 0,
      fileCleanupFailed: 0,
    }
    let cacheCleanupFailed = 0
    const settleRemoval = () => {
      const removedUrls = new Set(result.removedUrls)
      books.value = books.value.filter(b => !removedUrls.has(b.bookUrl))
      selectedBookUrls.value = new Set([
        ...selectedBookUrls.value,
      ].filter(url => !removedUrls.has(url)))
    }
    const cleanupDerivedState = () => {
      const removedUrls = new Set(result.removedUrls)
      const candidateCache = getSourceCandidateCache()
      for (const book of removedBooks) {
        if (!removedUrls.has(book.bookUrl)) continue
        candidateCache.delete(sourceCandidateBookKey({
          name: book.name,
          author: book.author,
          bookUrl: book.bookUrl,
          origin: book.origin,
        }))
        clearReadHistory(book.bookUrl)
      }
    }
    try {
      result = await apiDeleteBooksWithProgress(toDelete as Book[], (progress) => {
        if (progress.stage === 'removed') {
          result.removedUrls = progress.removedUrls
          settleRemoval()
        }
        if (progress.stage === 'cleanup') {
          cacheCleanupFailed = progress.failed
        }
        onProgress?.(progress)
      })
    } catch (error) {
      if (result.removedUrls.length === 0) throw error
      // 书架记录已落盘删除，后续文件清理失败不应把它们重新塞回内存列表。
      settleRemoval()
      cleanupDerivedState()
      throw error
    }
    if (result.removedUrls.length === 0) clearSelection()
    settleRemoval()
    cleanupDerivedState()
    return {
      deleted: result.deleted,
      removedUrls: result.removedUrls,
      cacheCleanupFailed: Math.max(cacheCleanupFailed, result.cacheCleanupFailed),
      fileCleanupFailed: result.fileCleanupFailed,
    }
  }

  /** 单本书移入分组(替换它原有的分组归属)。
   *
   *  与 `bulkSetGroup` 的区别: 批量走的是"编辑模式多选", 而右键菜单的单本操作
   *  发生在**非编辑模式**, 此时 selectedBookUrls 一定是空的 —— 早先两者共用
   *  批量路径, 导致右键「移入分组」什么也没移动, 还提示"成功将 0 本书移至新分组"。
   *  这里用 saveBookGroupId(后端是赋值语义), 只动这一本书。 */
  async function setBookGroup(bookUrl: string, groupId: number) {
    if (!bookUrl) return
    await apiSaveBookGroupId(bookUrl, groupId)
    // 本地先改, 免得等一次全量刷新 —— fetchBooks 之后仍会覆盖为权威值。
    books.value = books.value.map((book) => (
      book.bookUrl === bookUrl ? { ...book, group: groupId } : book
    ))
    await fetchBooks()
  }

  /** 把一组书的 `group` 位域整体设置为 `mask`(勾选式分组编辑器的落盘入口)。
   *
   *  mask 直接是「这些书最终属于哪些分组」的位域: 老位全部失效, 新位以它
   *  为准 —— 勾选即加入、取消勾选即移出(issue #9: 此前完全没有移出入口)。
   *  后端在书架写锁内只改目标书，避免用前端快照整表覆盖。
   *
   *  与 setBookGroup/bulkSetGroup 的「赋值语义」不同, 本方法支持一本书同时
   *  属于多个分组(Legado 位域原生语义), 也就是编辑器里勾选多个分组。 */
  async function setBooksGroupMask(bookUrls: string[], mask: number) {
    if (!bookUrls.length) return
    const snapshot = books.value.slice()
    const next = snapshot.map((book) => (
      bookUrls.includes(book.bookUrl) ? { ...book, group: mask } : book
    ))
    books.value = next
    try {
      const result = await apiSetBooksGroupMask(bookUrls, mask)
      if (result.updated !== bookUrls.length) {
        throw new Error(`有 ${bookUrls.length - result.updated} 本书未写入分组`)
      }
    } catch (error) {
      // 落盘失败必须回滚内存, 理由同 removeGroups 的注释。
      books.value = snapshot
      throw error
    }
    await refreshRecentBooks()
  }

  async function bulkSetGroup(groupId: number) {
    const urls = Array.from(selectedBookUrls.value)
    // 并发设置分组, 避免选中 50 本书时串行等 50 个往返
    await Promise.all(urls.map((url) => apiSaveBookGroupId(url, groupId)))
    // Refresh to get updated groups
    await fetchBooks()
    clearSelection()
  }

  /** 拖拽调整顺序。
   *
   *  以前是直接调换 `books` 数组元素的位置, 顺序只存在于 JSON 数组下标里 ——
   *  从 Legado 恢复的书架没有 order, 一刷新就回到导入顺序。
   *
   *  `order` 是**全局**序号: 必须在全体书上重排再统一编号, 不能只对当前可见
   *  分组编号 —— 那样 `0..n-1` 会与其他分组的序号重复, 「手动排序」下两组书
   *  交叠排列、顺序不稳定。
   *
   *  `filteredBooks` 是 `books` 的子序列且保持相对顺序, 所以「把 A 拖到 B 的
   *  位置」这个操作在全体列表上做与在可见列表上做等价。 */
  async function reorderBooks(draggedUrl: string, targetUrl: string) {
    if (!draggedUrl || !targetUrl || draggedUrl === targetUrl) return

    const snapshot = books.value.slice()
    const manualOrder = sortBooks(books.value, 3)
    const changed = applyManualOrder(manualOrder, draggedUrl, targetUrl, (book) => book.bookUrl)
    if (!changed.length) return

    const changedByUrl = new Map(changed.map((book) => [book.bookUrl, book.order as number]))
    const next = books.value.map((book) => (
      changedByUrl.has(book.bookUrl)
        ? { ...book, order: changedByUrl.get(book.bookUrl) }
        : book
    ))

    books.value = next
    sorting.value = true
    try {
      await apiSaveBooks(next)
    } catch (error) {
      books.value = snapshot
      throw error
    } finally {
      sorting.value = false
    }
  }

  /** 打开一本书时把它排到手动顺序的最前。
   *
   *  同样走「全体重排 + 统一编号」, 序号永远是干净的 0..n-1, 不会像
   *  「最小值减一」那样持续变负。只在「手动排序」下影响可见位置, 其余排序
   *  方式会立刻用各自规则覆盖展示顺序。 */
  async function moveBookToFront(bookUrl: string) {
    if (!bookUrl || books.value.length <= 1) return

    const snapshot = books.value.slice()
    const manualOrder = sortBooks(books.value, 3)
    const fromIndex = manualOrder.findIndex((book) => book.bookUrl === bookUrl)
    if (fromIndex <= 0) return

    const reordered = manualOrder.slice()
    const [moved] = reordered.splice(fromIndex, 1)
    reordered.unshift(moved!)

    // 按 bookUrl 定位新序号, 而不是 `indexOf(book)`: 后者依赖「sortBooks 返回
    // 的是同一批对象引用」这个隐式约定, 哪天比较器改成克隆就会静默失效。
    const indexByUrl = new Map(reordered.map((book, index) => [book.bookUrl, index]))
    const next = books.value.map((book) => {
      const index = indexByUrl.get(book.bookUrl)
      return index === undefined || book.order === index ? book : { ...book, order: index }
    })

    books.value = next
    sorting.value = true
    try {
      await apiSaveBooks(next)
    } catch (error) {
      books.value = snapshot
      throw error
    } finally {
      sorting.value = false
    }
  }

  return {
    books, recentBooks, loading, loaded, sorting,
    fetchBooks, addBook, applySavedBook, removeBook, setCachedChapterCounts,
    refreshRecentBooks, removeRecentBook, clearAllRecentBooks,
    groups, activeGroupId, displayGroups, visibleGroups, filteredBooks,
    sortMode, activeGroupSort, effectiveSortMode, sortedBooks,
    setSortMode, setActiveGroupSort,
    fetchGroups, saveGroup, reorderGroups, removeGroup, removeGroups,
    searchResults, isSearching, searchKey,
    searchScope, searchGroup, searchSourceUrl, startSearch, clearSearch, isSearchMode,
    editMode,
    selectedBookUrls, toggleSelection, selectAll, clearSelection,
    bulkDelete, bulkSetGroup, setBookGroup, setBooksGroupMask, reorderBooks, moveBookToFront,
  }
})
