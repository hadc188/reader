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
const usage = { month: '2026-12', categories: [] }
const entry = { name: 'backup.zip', size: 128, lastModified: 0 }
const query = 'get_legado_webdav_usage'
const list = 'list_legado_webdav_backups'
let unmount: () => void

async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0))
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

function panel() {
  return document.querySelector('.usage')?.textContent
}

afterEach(() => {
  unmount?.()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('本机 WebDAV 用量', () => {
  it('aggregates all counters and fills missing categories', () => {
    const counts = { requests: 8, failures: 1, retries: 2, uncertain: 3, submittedBytes: 10, receivedBytes: 20 }
    const { rows, total } = summarizeUsage([{ category: 'backup', ...counts }, { category: 'other', ...counts }])
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({ category: 'progress', requests: 0, submittedBytes: 0 })
    expect(total).toEqual({ requests: 16, failures: 2, retries: 4, uncertain: 6, submittedBytes: 20, receivedBytes: 40 })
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

  it('lists once on opening and keeps details and statistics refresh local', async () => {
    ipc.mockImplementation(async command => command === list ? [entry] : usage)
    await open()
    expect(panel()).toContain('已知合计 128 B')
    expect(panel()).toContain('2026-12')
    expect(document.querySelectorAll('.usage tbody tr')).toHaveLength(4)
    document.querySelector('summary')!.click()
    await click('刷新本机统计')
    expect(ipc.mock.calls).toEqual([[list, { config }], [query, { config: local }], [query, { config: local }]])
    expect(save).not.toHaveBeenCalled()
  })

  it('queries locally without a password and does not list when credentials are edited', async () => {
    ipc.mockResolvedValue(usage)
    await open(true, '')
    expect(panel()).toContain('2026-12')
    await edit(2, 'changed')
    await click('刷新本机统计')
    expect(ipc.mock.calls).toEqual([[query, { config: local }], [query, { config: local }]])
    expect(save).not.toHaveBeenCalled()
  })

  it('never invokes usage in web mode', async () => {
    await open(false, '')
    expect(panel()).toBeUndefined()
    await expect(getWebdavUsage(config)).rejects.toThrow('桌面端')
    expect(ipc).not.toHaveBeenCalled()
  })

  it('separates local and list errors and never renders raw IPC errors', async () => {
    ipc.mockRejectedValue(new Error(config.password))
    await open()
    expect(panel()).toContain('本机统计读取失败')
    await click('刷新网盘备份')
    expect(panel()).toContain('列表读取失败')
    expect(document.body.textContent).not.toContain(config.password)
    ipc.mockResolvedValueOnce([])
    await click('刷新网盘备份')
    expect(panel()).toContain('列表为空')
    ipc.mockResolvedValueOnce([entry, { ...entry, name: 'backup2.zip', sizeKnown: false }])
    await click('刷新网盘备份')
    expect(panel()).toContain('已知合计 128 B')
    expect(panel()).toContain('大小未知 1 份')
    expect(panel()).toContain('列表更新于')
    await edit(1, '')
    expect(panel()).toContain('尚未加载')
    expect(document.body.textContent).not.toContain(entry.name)
  })

  it.each([[0, 'https://new.invalid'], [1, 'bob'], [3, 'new']] as const)(
    'discards stale usage and list responses after editing input %i', async (index, value) => {
      let resolveUsage!: (value: unknown) => void
      let resolveList!: (value: unknown) => void
      ipc.mockReturnValueOnce(new Promise(resolve => { resolveList = resolve }))
        .mockReturnValueOnce(new Promise(resolve => { resolveUsage = resolve }))
        .mockResolvedValue(usage)
      await open()
      await edit(index, value)
      resolveUsage({ ...usage, month: '1999-01' })
      resolveList([entry])
      await settle()
      expect(panel()).toContain('2026-12')
      expect(panel()).not.toContain('1999-01')
      expect(panel()).toContain('尚未加载')
      expect(document.body.textContent).not.toContain(entry.name)
      expect(ipc.mock.calls.map(([command]) => command)).toEqual([list, query, query])
      expect(save).not.toHaveBeenCalled()
    },
  )
})
