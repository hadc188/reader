import type { LegadoWebdavBackupEntry, WebdavUsageRow } from '../api/webdav'

export function knownSize(entry: LegadoWebdavBackupEntry) {
  return entry.sizeKnown !== false && Number.isSafeInteger(entry.size) && entry.size >= 0
}

export function backupSummary(entries: LegadoWebdavBackupEntry[]) {
  let bytes = 0
  let unknown = 0
  for (const entry of entries) {
    if (knownSize(entry)) bytes += entry.size
    else unknown++
  }
  return { bytes, unknown }
}

export type UsageCategory = 'backup' | 'progress' | 'other'

export const categoryLabels = {
  backup: '备份恢复',
  progress: '进度同步',
  other: '其他',
} satisfies Record<UsageCategory, string>

// 旧版本记录的 directory 行也归入“其他”
function displayCategory(category: WebdavUsageRow['category']): UsageCategory {
  return category === 'backup' || category === 'progress' ? category : 'other'
}

export function summarizeUsage(categories: WebdavUsageRow[]) {
  const empty = () => ({
    requests: 0, failures: 0, retries: 0, uncertain: 0, submittedBytes: 0, receivedBytes: 0,
  })
  const total = empty()
  const rows = (Object.keys(categoryLabels) as UsageCategory[]).map(category => {
    const counts = empty()
    for (const row of categories) {
      if (displayCategory(row.category) !== category) continue
      for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
        counts[key] += row[key]
        total[key] += row[key]
      }
    }
    return { category, ...counts }
  })
  return { total, rows }
}

export function formatSize(size: number) {
  if (!size) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = size
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`
}