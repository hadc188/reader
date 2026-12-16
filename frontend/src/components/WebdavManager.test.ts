// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import WebdavManager from './WebdavManager.vue'
import { getWebdavUsage } from '../api/webdav'
import { backupSummary, summarizeUsage } from '../utils/webdavUsage'

const config = { url: 'https://dav.invalid', account: 'alice', password: 'private', directory: 'books' }
const local = { url: config.url, account: config.account, directory: config.directory }
let storedConfig = config
const save = vi.fn()
const ipc = vi.hoisted(() => vi.fn())
vi.mock('../stores/app', () => ({
  useAppStore: () => ({ legadoWebdavConfig: storedConfig, setLegadoWebdavConfig: save }),
}))
vi.mock('../api/invoke', () => ({
  invokeEnvelope: ipc,
  get: async () => ({ data: [] }),
}))
const row = (category: string, patch: Record<string, number> = {}) => ({
  category, requests: 1, failures: 0, retries: 0, uncertain: 0, submittedBytes: 10, receivedBytes: 20, ...patch,
})
const usage = {
  month: '2026-12',
  categories: [row('progress'), row('backup'), row('other')],
}
const entry = { name: 'backup.zip', size: 128, lastModified: 0 }
const query = 'get_legado_webdav_usage'
const list = 'list_legado_webdav_backups'
let unmount: () => void

async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0))
}

// 等待 <Transition> 离场动画结束、节点真正从 DOM 移除
async function waitTransition() {
  for (let i = 0; i < 100; i++) {
    await nextTick()
    if (!document.querySelector('.usage-dialog')) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('用量弹窗未关闭')
}

async function click(label: string) {
  const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === label)
  expect(button).toBeDefined()
  button!.click()
  await settle()
}

async function open(desktop = true, password = config.password) {
  storedConfig = { ...config, password }
  if (desktop) vi.stubGlobal('__TAURI_INTERNALS__', {})
  const visible = ref(false)
  const app = createApp(() => h(WebdavManager, { modelValue: visible.value }))
  app.mount(document.createElement('div'))
  unmount = () => app.unmount()
  visible.value = true
  await nextTick()
  expect(ipc.mock.calls).toEqual(password ? [[list, { config: storedConfig }]] : [])
  await click('WebDAV 网盘备份')
}

async function edit(index: number, value: string) {
  const input = document.querySelectorAll<HTMLInputElement>('.remote-config-grid input')[index]!
  input.value = value
  input.dispatchEvent(new Event('input'))
  await settle()
}

function dialog() {
  return document.querySelector('.usage-dialog')?.textContent
}

afterEach(() => {
  unmount?.()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('本机 WebDAV 用量', () => {
  it('aggregates counters into backup, progress and other, merging legacy directory rows', () => {
    const counts = { requests: 8, failures: 1, retries: 2, uncertain: 3, submittedBytes: 10, receivedBytes: 20 }
    const { rows, total } = summarizeUsage([
      { category: 'backup', ...counts },
      { category: 'directory', ...counts },
      { category: 'other', ...counts },
    ])
    expect(rows.map(row => row.category)).toEqual(['backup', 'progress', 'other'])
    expect(rows[0]).toMatchObject({ category: 'backup', requests: 8, submittedBytes: 10 })
    expect(rows[1]).toMatchObject({ category: 'progress', requests: 0, submittedBytes: 0 })
    expect(rows[2]).toMatchObject({ category: 'other', requests: 16, submittedBytes: 20 })
    expect(total).toEqual({ requests: 24, failures: 3, retries: 6, uncertain: 9, submittedBytes: 30, receivedBytes: 60 })
  })

  it('counts valid legacy and zero sizes, excludes unknown and invalid sizes', () => {
    expect(backupSummary([entry, { ...entry, size: 0, sizeKnown: true }, { ...entry, sizeKnown: false },
      { ...entry, size: -1 }, { ...entry, size: NaN }])).toEqual({ bytes: 128, unknown: 3 })
  })

  it('projects only usage fields even when given full credentials', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {})
    await getWebdavUsage(config)
    expect(ipc.mock.calls).toEqual([[query, { config: local }]])
  })

  it('stays hidden until opened, then queries local usage and refreshes without saving', async () => {
    ipc.mockImplementation(async command => command === list ? [entry] : usage)
    await open()
    expect(dialog()).toBeUndefined()
    await click('本月用量')
    expect(dialog()).toContain('2026-12')
    expect(dialog()).toContain('30 B')
    expect(dialog()).toContain('60 B')
    expect(dialog()).toContain('请求 3')
    expect(document.querySelectorAll('.usage-table tbody tr')).toHaveLength(3)
    expect(dialog()).toContain('1 份，合计 128 B')
    await click('刷新')
    expect(ipc.mock.calls).toEqual([
      [list, { config }],
      [query, { config: local }],
      [query, { config: local }],
    ])
    expect(save).not.toHaveBeenCalled()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await waitTransition()
    expect(dialog()).toBeUndefined()
  })

  it('always shows the three categories, including progress sync when it has no activity', async () => {
    ipc.mockImplementation(async command => command === list ? [] : { month: '2026-12', categories: [] })
    await open()
    await click('本月用量')
    expect(dialog()).toContain('0 B')
    const labels = Array.from(document.querySelectorAll('.usage-table tbody th')).map(cell => cell.textContent)
    expect(labels).toEqual(['备份恢复', '进度同步', '其他'])
    expect(document.querySelectorAll('.usage-table tbody tr')).toHaveLength(3)
    expect(dialog()).toContain('暂无备份')
  })

  it('asks for configuration instead of querying when address or account is empty', async () => {
    ipc.mockResolvedValue([])
    await open()
    await edit(1, '')
    await click('本月用量')
    expect(dialog()).toContain('填写 WebDAV 地址和账号后')
    expect(ipc.mock.calls).toEqual([[list, { config }]])
  })

  it('queries locally without a password and picks up edited credentials on the next open', async () => {
    ipc.mockResolvedValue(usage)
    await open(true, '')
    expect(ipc.mock.calls).toEqual([])
    await click('本月用量')
    expect(dialog()).toContain('2026-12')
    document.querySelector<HTMLButtonElement>('.usage-close')!.click()
    await waitTransition()
    expect(dialog()).toBeUndefined()
    await edit(0, 'https://new.invalid')
    await click('本月用量')
    expect(ipc.mock.calls).toEqual([
      [query, { config: local }],
      [query, { config: { ...local, url: 'https://new.invalid' } }],
    ])
    expect(save).not.toHaveBeenCalled()
  })

  it('never shows the usage entry or invokes usage in web mode', async () => {
    await open(false, '')
    expect(Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '本月用量')).toBeUndefined()
    expect(dialog()).toBeUndefined()
    await expect(getWebdavUsage(config)).rejects.toThrow('桌面端')
    expect(ipc).not.toHaveBeenCalled()
  })

  it('separates local and list errors and never renders raw IPC errors', async () => {
    ipc.mockRejectedValue(new Error(config.password))
    await open()
    await click('本月用量')
    expect(dialog()).toContain('本机统计读取失败')
    expect(dialog()).toContain('列表读取失败')
    expect(document.body.textContent).not.toContain(config.password)
    ipc.mockResolvedValueOnce([])
    await click('刷新网盘备份')
    expect(dialog()).toContain('暂无备份')
    ipc.mockResolvedValueOnce([entry, { ...entry, name: 'backup2.zip', sizeKnown: false }])
    await click('刷新网盘备份')
    expect(dialog()).toContain('2 份，合计 128 B')
    expect(dialog()).toContain('1 份大小未知')
    await edit(1, '')
    expect(dialog()).toContain('尚未加载')
    expect(document.body.textContent).not.toContain(entry.name)
  })

  it('discards stale usage responses after closing and reopening the dialog', async () => {
    let resolveFirst!: (value: unknown) => void
    let resolveSecond!: (value: unknown) => void
    ipc.mockResolvedValueOnce([])
      .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { resolveSecond = resolve }))
    await open()
    await click('本月用量')
    document.querySelector<HTMLButtonElement>('.usage-close')!.click()
    await waitTransition()
    await click('本月用量')
    resolveFirst({ ...usage, month: '1999-01' })
    await settle()
    expect(dialog()).toContain('正在读取本机统计')
    expect(dialog()).not.toContain('1999-01')
    resolveSecond(usage)
    await settle()
    await nextTick()
    expect(dialog()).toContain('2026-12')
    expect(dialog()).not.toContain('1999-01')
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([list, query, query])
    expect(save).not.toHaveBeenCalled()
  })
})