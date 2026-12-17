import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useBookshelfStore } from './bookshelf'
import {
  getBookshelfWithCacheInfo,
  getBookGroups,
  deleteBooksWithProgress,
  saveBook,
  saveBookGroup,
  saveBookGroupOrder,
  saveBooks,
  setBooksGroupMask,
} from '../api/bookshelf'

vi.mock('../api/bookshelf', () => ({
  getBookshelfWithCacheInfo: vi.fn(),
  getBookGroups: vi.fn(),
  deleteBook: vi.fn(),
  deleteBooksWithProgress: vi.fn(),
  saveBook: vi.fn(),
  saveBookGroupId: vi.fn(),
  saveBookGroup: vi.fn(),
  saveBookGroupOrder: vi.fn(),
  deleteBookGroup: vi.fn(),
  saveBooks: vi.fn(),
  setBooksGroupMask: vi.fn(),
}))

vi.mock('../utils/recentBooks', () => ({
  clearRecentReadBooks: vi.fn(),
  getRecentReadBookKey: vi.fn((book) => `${book.origin || ''}::${book.bookUrl}`),
  loadRecentReadBooks: vi.fn(() => []),
  removeRecentReadBook: vi.fn(),
}))

describe('bookshelf search state', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([])
    vi.mocked(deleteBooksWithProgress).mockResolvedValue({
      deleted: 0,
      removedUrls: [],
      cacheCleanupFailed: 0,
      fileCleanupFailed: 0,
    })
    vi.mocked(saveBooks).mockResolvedValue([] as never)
    vi.mocked(setBooksGroupMask).mockResolvedValue({ updated: 0, changed: false, groupMask: 0 })
  })

  it('starts searches in all-sources scope by default', () => {
    const store = useBookshelfStore()

    store.startSearch('星门')

    expect(store.searchKey).toBe('星门')
    expect(store.searchScope).toBe('all')
    expect(store.searchSourceUrl).toBe('')
    expect(store.searchGroup).toBe('')
  })


  it('keeps application cache counts from the backend', async () => {
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      {
        name: '本地书',
        author: '本地导入',
        origin: 'local-txt',
        bookUrl: 'local-txt:abc',
        cachedChapterCount: 12,
      },
      {
        name: '远程书',
        author: '作者',
        origin: 'https://source.example',
        bookUrl: 'https://book.example/1',
      },
    ] as never)
    const store = useBookshelfStore()

    await store.fetchBooks()

    expect(store.books.find((book) => book.bookUrl === 'local-txt:abc')?.cachedChapterCount).toBe(12)
    expect(store.books.find((book) => book.bookUrl === 'https://book.example/1')?.cachedChapterCount).toBeUndefined()
  })

  it('can start a search with the active explore source selected', () => {
    const store = useBookshelfStore()

    store.startSearch('星门', { scope: 'source', sourceUrl: 'https://m.epsilon.example.com' })

    expect(store.searchKey).toBe('星门')
    expect(store.searchScope).toBe('source')
    expect(store.searchSourceUrl).toBe('https://m.epsilon.example.com')
  })
})

describe('fetchBooks 保留内存里更新的阅读进度', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getBookshelfWithCacheInfo).mockReset()
  })

  it('后端快照还没落库时，不用旧 durChapterTime 把书闪回原位', async () => {
    const bookUrl = 'https://source.example/book/recent'
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      { name: '在读', author: '作者', bookUrl, origin: 'https://source.example', durChapterIndex: 0, durChapterTime: 100 } as never,
      { name: '其它', author: '作者', bookUrl: 'https://source.example/book/other', origin: 'https://source.example', durChapterIndex: 1, durChapterTime: 200 } as never,
    ])
    const store = useBookshelfStore()
    await store.fetchBooks()

    // 阅读页写进内存的新进度
    store.books[0]!.durChapterIndex = 3
    store.books[0]!.durChapterPos = 123
    store.books[0]!.durChapterTitle = '第四章'
    store.books[0]!.durChapterTime = 1_700_000_000_123

    // 后端仍是旧快照
    await store.fetchBooks()

    expect(store.books[0]?.durChapterIndex).toBe(3)
    expect(store.books[0]?.durChapterPos).toBe(123)
    expect(store.books[0]?.durChapterTitle).toBe('第四章')
    expect(store.books[0]?.durChapterTime).toBe(1_700_000_000_123)
    expect(store.sortedBooks[0]?.bookUrl).toBe(bookUrl)
  })

  it('后端进度确实更新时以服务端为准', async () => {
    const bookUrl = 'https://source.example/book/sync'
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      { name: '同步', author: '作者', bookUrl, origin: 'https://source.example', durChapterIndex: 1, durChapterTime: 1_700_000_100 } as never,
    ])
    const store = useBookshelfStore()
    await store.fetchBooks()

    store.books[0]!.durChapterTime = 1_700_000_000_000
    store.books[0]!.durChapterIndex = 1
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      { name: '同步', author: '作者', bookUrl, origin: 'https://source.example', durChapterIndex: 5, durChapterTime: 1_800_000_000 } as never,
    ])
    await store.fetchBooks()

    expect(store.books[0]?.durChapterIndex).toBe(5)
    expect(store.books[0]?.durChapterTime).toBe(1_800_000_000)
  })
})

describe('applySavedBook (加入书架后立刻标记已加入)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([])
    vi.mocked(saveBook).mockReset()
  })

  it('addBook 直接用保存返回的记录更新书架，不再整表刷新', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()
    vi.mocked(getBookshelfWithCacheInfo).mockClear()
    vi.mocked(saveBook).mockResolvedValue({
      name: '新书',
      author: '作者',
      bookUrl: 'https://source.example/book/1',
      origin: 'https://source.example',
    })

    await store.addBook({
      name: '新书',
      author: '作者',
      bookUrl: 'https://source.example/book/1',
      origin: 'https://source.example',
    })

    expect(store.books.some((book) => book.bookUrl === 'https://source.example/book/1')).toBe(true)
    expect(getBookshelfWithCacheInfo).not.toHaveBeenCalled()
  })

  it('覆盖同书时保留已有的缓存章数', async () => {
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      {
        name: '旧名',
        author: '作者',
        bookUrl: 'https://source.example/book/1',
        origin: 'https://source.example',
        cachedChapterCount: 7,
      },
    ] as never)
    const store = useBookshelfStore()
    await store.fetchBooks()

    store.applySavedBook({
      name: '新名',
      author: '作者',
      bookUrl: 'https://source.example/book/1',
      origin: 'https://source.example',
    })

    expect(store.books).toHaveLength(1)
    expect(store.books[0]?.name).toBe('新名')
    expect(store.books[0]?.cachedChapterCount).toBe(7)
  })
})

describe('setBooksGroupMask (勾选式分组编辑器落盘)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      {
        name: '书A',
        author: '作者',
        origin: 'local-txt',
        bookUrl: 'book:a',
        group: 1,
      },
      {
        name: '书B',
        author: '作者',
        origin: 'local-txt',
        bookUrl: 'book:b',
        group: 2,
      },
    ] as never)
    vi.mocked(setBooksGroupMask).mockResolvedValue({ updated: 1, changed: true, groupMask: 5 })
  })

  it('把目标书的位域整体替换为掩码(勾选=加入, 取消勾选=移出)', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()

    // 书A 从分组 1 移到分组 1|4(同时属于两个分组), 书B 不动。
    await store.setBooksGroupMask(['book:a'], 1 | 4)

    expect(setBooksGroupMask).toHaveBeenCalledWith(['book:a'], 5)
    // 内存同步更新, 不等全量刷新
    expect(store.books.find((b) => b.bookUrl === 'book:a')?.group).toBe(5)
  })

  it('掩码为 0 时即「移出所有分组」', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()

    await store.setBooksGroupMask(['book:a'], 0)

    expect(setBooksGroupMask).toHaveBeenCalledWith(['book:a'], 0)
    expect(store.books.find((b) => b.bookUrl === 'book:a')?.group).toBe(0)
  })

  it('落盘失败时回滚内存, 不留脏快照', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()
    vi.mocked(setBooksGroupMask).mockRejectedValueOnce(new Error('boom'))

    await expect(store.setBooksGroupMask(['book:a'], 8)).rejects.toThrow('boom')
    // 回滚: 内存里书 A 仍在分组 1
    expect(store.books.find((b) => b.bookUrl === 'book:a')?.group).toBe(1)
  })
})

/** 取 saveBooks 最近一次收到的载荷(vi 的 mock 状态跨测试保留, 必须取最后)。 */
function lastSavedBooks() {
  const calls = vi.mocked(saveBooks).mock.calls
  return calls[calls.length - 1][0]
}

describe('displayGroups (书架分组标签)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([])
    vi.mocked(saveBooks).mockResolvedValue([] as never)
  })

  it('不重复展示内置「全部」, 也不展示 Legado 的虚拟分组', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      // Legado 备份原样带进来的保留分组: 负数 id, 不是位域分组。
      { groupId: -1, groupName: '全部' },
      { groupId: -2, groupName: '本地' },
      { groupId: -3, groupName: '音频' },
      { groupId: -5, groupName: '本地未分组' },
      { groupId: -11, groupName: '更新失败' },
      { groupId: 1, groupName: '玄幻' },
      { groupId: 2, groupName: '未分组' },
    ])

    const store = useBookshelfStore()
    await store.fetchGroups()

    expect(store.displayGroups.map((g) => g.groupName)).toEqual(['全部', '玄幻', '未分组'])
    expect(store.displayGroups.map((g) => g.groupId)).toEqual([-1, 1, 0])
  })

  it('虚拟分组仍留在 store 里, 只是不展示(备份恢复要原样写回)', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: -1, groupName: '全部' },
      { groupId: 4, groupName: '仙侠' },
    ])

    const store = useBookshelfStore()
    await store.fetchGroups()

    expect(store.groups.map((g) => g.groupId)).toEqual([-1, 4])
  })

  it('刷新后停在不可见分组上时回到「全部」', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: -2, groupName: '本地' },
      { groupId: 4, groupName: '仙侠' },
    ])

    const store = useBookshelfStore()
    store.activeGroupId = -2
    await store.fetchGroups()

    expect(store.activeGroupId).toBe(-1)
  })

  it('按 orderNo 排列标签, 内置标签仍固定在两端', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: 4, groupName: '仙侠', orderNo: 2 },
      { groupId: -1, groupName: '全部', orderNo: 9 },
      { groupId: 2, groupName: '玄幻', orderNo: 0 },
      { groupId: 8, groupName: '都市', orderNo: 1 },
    ])

    const store = useBookshelfStore()
    await store.fetchGroups()

    expect(store.displayGroups.map((g) => g.groupName)).toEqual(['全部', '玄幻', '都市', '仙侠', '未分组'])
  })
})

describe('saveGroup (创建分组后的刷新失败)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getBookGroups).mockResolvedValue([])
    vi.mocked(saveBookGroup).mockResolvedValue('success')
  })

  it('创建成功后刷新失败不显示成功', async () => {
    const store = useBookshelfStore()
    vi.mocked(getBookGroups).mockRejectedValueOnce(new Error('refresh failed'))

    await expect(store.saveGroup('新分组')).rejects.toThrow('refresh failed')
  })
})

describe('reorderGroups (调整分组顺序)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(saveBookGroupOrder).mockResolvedValue('success')
  })

  it('按目标位置重排并整表落盘', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: -1, groupName: '全部', orderNo: 0 },
      { groupId: 1, groupName: '玄幻', orderNo: 1 },
      { groupId: 2, groupName: '仙侠', orderNo: 2 },
      { groupId: 4, groupName: '都市', orderNo: 3 },
    ])
    const store = useBookshelfStore()
    await store.fetchGroups()

    await store.reorderGroups(1, 4)

    expect(store.visibleGroups.map((g) => g.groupName)).toEqual(['仙侠', '玄幻', '都市'])
    expect(store.visibleGroups.map((g) => g.orderNo)).toEqual([0, 1, 2])
    expect(saveBookGroupOrder).toHaveBeenCalledWith(store.groups)
  })

  it('默认插到目标分组之前', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: 1, groupName: '玄幻', orderNo: 0 },
      { groupId: 2, groupName: '仙侠', orderNo: 1 },
      { groupId: 4, groupName: '都市', orderNo: 2 },
    ])
    const store = useBookshelfStore()
    await store.fetchGroups()

    await store.reorderGroups(2, 1, 'before')

    expect(store.visibleGroups.map((g) => g.groupName)).toEqual(['仙侠', '玄幻', '都市'])
  })

  it('先移除再插入时, after 只相对于剩余序列中的目标位置', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: 1, groupName: '玄幻', orderNo: 0 },
      { groupId: 2, groupName: '仙侠', orderNo: 1 },
      { groupId: 4, groupName: '都市', orderNo: 2 },
    ])
    const store = useBookshelfStore()
    await store.fetchGroups()

    await store.reorderGroups(1, 2, 'after')

    expect(store.visibleGroups.map((g) => g.groupName)).toEqual(['仙侠', '玄幻', '都市'])
  })

  it('落盘失败时回滚顺序', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: 1, groupName: '玄幻', orderNo: 0 },
      { groupId: 2, groupName: '仙侠', orderNo: 1 },
    ])
    vi.mocked(saveBookGroupOrder).mockRejectedValueOnce(new Error('boom'))
    const store = useBookshelfStore()
    await store.fetchGroups()

    await expect(store.reorderGroups(1, 2)).rejects.toThrow('boom')
    expect(store.visibleGroups.map((g) => g.groupName)).toEqual(['玄幻', '仙侠'])
  })

  it('原始数组顺序与 orderNo 不同时, 仍按可见相邻位置移动', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: 4, groupName: '都市', orderNo: 2, bookSort: 4 },
      { groupId: -1, groupName: '全部', orderNo: -1 },
      { groupId: 1, groupName: '玄幻', orderNo: 0 },
      { groupId: 2, groupName: '仙侠', orderNo: 1 },
    ])
    const store = useBookshelfStore()
    await store.fetchGroups()

    await store.reorderGroups(2, 1)

    expect(store.visibleGroups.map((g) => g.groupName)).toEqual(['仙侠', '玄幻', '都市'])
    expect(store.groups.find((g) => g.groupId === 4)?.bookSort).toBe(4)
    expect(store.groups.map((g) => g.groupId).sort()).toEqual([-1, 1, 2, 4].sort())
  })

  it('保留虚拟分组与不可展示分组, 只改可见分组顺序', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: -2, groupName: '本地', orderNo: 5 },
      { groupId: 2, groupName: '仙侠', orderNo: 0 },
      { groupId: 1, groupName: '玄幻', orderNo: 1 },
      { groupId: 4, groupName: '未分组', orderNo: 3 },
      { groupId: 8, groupName: '都市', orderNo: 2 },
    ])
    const store = useBookshelfStore()
    await store.fetchGroups()

    await store.reorderGroups(1, 2)

    expect(store.visibleGroups.map((g) => g.groupName)).toEqual(['玄幻', '仙侠', '都市'])
    expect(saveBookGroupOrder).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ groupId: -2, groupName: '本地' }),
      expect.objectContaining({ groupId: 4, groupName: '未分组' }),
    ]))
    expect(store.groups).toHaveLength(5)
  })
})

describe('setCachedChapterCounts', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      {
        name: '书A',
        author: '作者',
        origin: 'https://source.example',
        bookUrl: 'book:a',
        cachedChapterCount: 2,
      },
      {
        name: '书B',
        author: '作者',
        origin: 'https://source.example',
        bookUrl: 'book:b',
        cachedChapterCount: 5,
      },
    ] as never)
  })

  it('更新缓存概览中的章数，并保留未出现的书', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()

    store.setCachedChapterCounts(new Map([
      ['book:a', 0],
      ['book:c', 7],
    ]))

    expect(store.books.find((book) => book.bookUrl === 'book:a')?.cachedChapterCount).toBe(0)
    expect(store.books.find((book) => book.bookUrl === 'book:b')?.cachedChapterCount).toBe(5)
  })
})

describe('bulkDelete (批量删除进度)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(deleteBooksWithProgress).mockReset()
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      { name: '书A', author: '作者', origin: 'o', bookUrl: 'book:a' },
      { name: '书B', author: '作者', origin: 'o', bookUrl: 'book:b' },
      { name: '书C', author: '作者', origin: 'o', bookUrl: 'book:c' },
    ] as never)
  })

  it('记录落盘后立即从视图移除, 同时转发清理进度', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()
    store.toggleSelection('book:a')
    store.toggleSelection('book:b')
    const progress: Array<{ stage: string; current: number; total: number; removedUrls: string[] }> = []

    vi.mocked(deleteBooksWithProgress).mockImplementationOnce(async (_books, onProgress) => {
      onProgress?.({ stage: 'deleting', current: 0, total: 2, failed: 0, removedUrls: [] })
      onProgress?.({ stage: 'removed', current: 2, total: 2, failed: 0, removedUrls: ['book:a', 'book:b'] })
      expect(store.books.map((book) => book.bookUrl)).toEqual(['book:c'])
      onProgress?.({ stage: 'cleanup', current: 1, total: 2, failed: 0, removedUrls: [] })
      onProgress?.({ stage: 'cleanup', current: 2, total: 2, failed: 0, removedUrls: [] })
      onProgress?.({ stage: 'files', current: 0, total: 2, failed: 0, removedUrls: [] })
      onProgress?.({ stage: 'done', current: 2, total: 2, failed: 0, removedUrls: [] })
      return { deleted: 2, removedUrls: ['book:a', 'book:b'], cacheCleanupFailed: 0, fileCleanupFailed: 0 }
    })

    await store.bulkDelete((item) => progress.push(item))

    expect(progress.map((item) => item.stage)).toEqual(['deleting', 'removed', 'cleanup', 'cleanup', 'files', 'done'])
    expect(progress[1].removedUrls).toEqual(['book:a', 'book:b'])
    expect(store.books.map((book) => book.bookUrl)).toEqual(['book:c'])
    expect(store.selectedBookUrls.size).toBe(0)
  })

  it('清理失败时仍按真实删除集移除视图并返回部分成功', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()
    store.toggleSelection('book:a')

    vi.mocked(deleteBooksWithProgress).mockImplementationOnce(async (_books, onProgress) => {
      onProgress?.({ stage: 'removed', current: 1, total: 1, failed: 0, removedUrls: ['book:a'] })
      onProgress?.({ stage: 'cleanup', current: 1, total: 1, failed: 0, removedUrls: [] })
      expect(store.books.map((book) => book.bookUrl)).toEqual(['book:b', 'book:c'])
      return { deleted: 1, removedUrls: ['book:a'], cacheCleanupFailed: 0, fileCleanupFailed: 1 }
    })

    await expect(store.bulkDelete()).resolves.toMatchObject({
      deleted: 1,
      fileCleanupFailed: 1,
    })
    expect(store.books.map((book) => book.bookUrl)).toEqual(['book:b', 'book:c'])
    expect(store.selectedBookUrls.size).toBe(0)
  })

  it('清理事件带失败数时返回可提示的部分成功状态', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()
    store.toggleSelection('book:a')

    vi.mocked(deleteBooksWithProgress).mockImplementationOnce(async (_books, onProgress) => {
      onProgress?.({ stage: 'removed', current: 1, total: 1, failed: 0, removedUrls: ['book:a'] })
      onProgress?.({ stage: 'cleanup', current: 1, total: 1, failed: 1, removedUrls: [] })
      onProgress?.({ stage: 'done', current: 1, total: 1, failed: 1, removedUrls: [] })
      return { deleted: 1, removedUrls: ['book:a'], cacheCleanupFailed: 1, fileCleanupFailed: 0 }
    })

    await expect(store.bulkDelete()).resolves.toEqual({
      deleted: 1,
      removedUrls: ['book:a'],
      cacheCleanupFailed: 1,
      fileCleanupFailed: 0,
    })
  })

  it('只从视图中移除后端真实删除的书, 不全量清空选中集', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()
    store.toggleSelection('book:a')
    store.toggleSelection('book:b')

    vi.mocked(deleteBooksWithProgress).mockResolvedValueOnce({
      deleted: 1,
      removedUrls: ['book:a'],
      cacheCleanupFailed: 0,
      fileCleanupFailed: 0,
    })

    await expect(store.bulkDelete()).resolves.toMatchObject({ deleted: 1 })
    expect(store.books.map((book) => book.bookUrl)).toEqual(['book:b', 'book:c'])
    expect([...store.selectedBookUrls]).toEqual(['book:b'])
  })

  it('后端零删除时清空失效选择集并提示由调用方处理', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()
    store.toggleSelection('book:a')

    vi.mocked(deleteBooksWithProgress).mockResolvedValueOnce({
      deleted: 0,
      removedUrls: [],
      cacheCleanupFailed: 0,
      fileCleanupFailed: 0,
    })

    await expect(store.bulkDelete()).resolves.toMatchObject({ deleted: 0 })
    expect(store.books).toHaveLength(3)
    expect(store.selectedBookUrls.size).toBe(0)
  })

  it('已收到真实删除集后返回错误时仍完成视图清理', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()
    store.toggleSelection('book:a')

    vi.mocked(deleteBooksWithProgress).mockImplementationOnce(async (_books, onProgress) => {
      onProgress?.({ stage: 'removed', current: 1, total: 1, failed: 0, removedUrls: ['book:a'] })
      throw new Error('finalize failed')
    })

    await expect(store.bulkDelete()).rejects.toThrow('finalize failed')
    expect(store.books.map((book) => book.bookUrl)).toEqual(['book:b', 'book:c'])
    expect(store.selectedBookUrls.size).toBe(0)
  })
})

describe('书架排序', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 测试环境是 node, 没有 localStorage; store 里读写偏好都包了 try/catch,
    // 这里显式 stub 才能断言持久化键值。
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    })
    vi.mocked(saveBooks).mockResolvedValue([] as never)
    vi.mocked(getBookGroups).mockResolvedValue([])
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      { name: '遮天', author: '辰东', origin: 'o', bookUrl: 'b:1', durChapterTime: 100 },
      { name: '斗破苍穹', author: '天蚕土豆', origin: 'o', bookUrl: 'b:2', durChapterTime: 300 },
      { name: '红楼梦', author: '曹雪芹', origin: 'o', bookUrl: 'b:3', durChapterTime: 200 },
    ] as never)
  })

  it('默认按最近阅读排序', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()

    expect(store.sortedBooks.map((b) => b.name)).toEqual(['斗破苍穹', '红楼梦', '遮天'])
  })

  it('切换排序方式会持久化', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()

    store.setSortMode(2)

    expect(store.sortedBooks.map((b) => b.name)).toEqual(['斗破苍穹', '红楼梦', '遮天'])
    expect(localStorage.setItem).toHaveBeenCalledWith('bookshelf-sort', '2')
  })

  it('分组自带的排序优先于全局', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: 1, groupName: '玄幻', bookSort: 2 },
    ])
    const store = useBookshelfStore()
    await store.fetchBooks()
    await store.fetchGroups()

    // 还没有选中具体分组时用全局默认
    expect(store.activeGroupSort).toBeNull()
    expect(store.effectiveSortMode).toBe(0)

    store.activeGroupId = 1
    expect(store.activeGroupSort).toBe(2)
    expect(store.effectiveSortMode).toBe(2)
  })

  it('分组 bookSort 为 -1 时跟随全局', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: 1, groupName: '玄幻', bookSort: -1 },
    ])
    const store = useBookshelfStore()
    await store.fetchBooks()
    await store.fetchGroups()
    store.setSortMode(5)

    store.activeGroupId = 1
    expect(store.activeGroupSort).toBeNull()
    expect(store.effectiveSortMode).toBe(5)
  })

  it('拖拽写入 order 序号并落盘', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()

    // 把「遮天」拖到「红楼梦」处(数据原始顺序: 遮天, 斗破, 红楼梦)。
    // reorderBooks 按 order 语义重排, 与当前展示排序无关。
    await store.reorderBooks('b:1', 'b:3')

    expect(saveBooks).toHaveBeenCalled()
    const saved = lastSavedBooks()
    const byUrl = new Map(saved.map((b) => [b.bookUrl, b.order]))
    // 所有书都重编号为 0..n-1
    expect([...byUrl.values()].sort()).toEqual([0, 1, 2])
    // 遮天从第一位挪到末位
    expect(byUrl.get('b:1')).toBe(2)
    expect(byUrl.get('b:2')).toBe(0)
  })

  it('打开书时把它挪到手动顺序最前', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()

    await store.moveBookToFront('b:3')

    const saved = lastSavedBooks()
    const byUrl = new Map(saved.map((b) => [b.bookUrl, b.order]))
    expect(byUrl.get('b:3')).toBe(0)
    expect([...byUrl.values()].sort()).toEqual([0, 1, 2])
  })

  it('已下架的「手动排序」偏好迁移到最近阅读', async () => {
    vi.mocked(localStorage.getItem).mockReturnValue('3')

    const store = useBookshelfStore()
    await store.fetchBooks()

    expect(store.sortMode).toBe(0)
    // 迁移结果要写回, 否则每次启动都会重算一遍
    expect(localStorage.setItem).toHaveBeenCalledWith('bookshelf-sort', '0')
    expect(store.sortedBooks.map((b) => b.name)).toEqual(['斗破苍穹', '红楼梦', '遮天'])
  })

  it('分组上残留的「手动排序」按跟随全局处理', async () => {
    vi.mocked(getBookGroups).mockResolvedValue([
      { groupId: 1, groupName: '玄幻', bookSort: 3 },
    ])
    const store = useBookshelfStore()
    await store.fetchBooks()
    await store.fetchGroups()
    store.setSortMode(5)

    store.activeGroupId = 1
    expect(store.activeGroupSort).toBeNull()
    expect(store.effectiveSortMode).toBe(5)
  })

  it('设置排序时不会写回已下架的值', async () => {
    const store = useBookshelfStore()
    await store.fetchBooks()

    store.setSortMode(3)

    expect(store.sortMode).toBe(0)
    expect(localStorage.setItem).toHaveBeenCalledWith('bookshelf-sort', '0')
  })

  it('让后端跳过目录预抓取, 阅读页才用它', async () => {
    // 阅读页调用时必须带 prefetch: false —— 否则后端会把书架里每本缺目录缓存的
    // 书都联网抓一遍, 和在读章节的正文抢连接池。书架页则保持缺省(undefined),
    // 仍会顺带预热目录缓存。
    const store = useBookshelfStore()

    await store.fetchBooks({ prefetch: false })
    expect(getBookshelfWithCacheInfo).toHaveBeenLastCalledWith({ prefetch: false })

    await store.fetchBooks()
    expect(getBookshelfWithCacheInfo).toHaveBeenLastCalledWith({})
  })
})
