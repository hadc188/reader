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

export const categoryLabels = {
  progress: '进度同步',
  backup: '备份恢复',
  directory: '目录操作',
  other: '其他',
} satisfies Record<WebdavUsageRow['category'], string>

export function summarizeUsage(categories: WebdavUsageRow[]) {
  const empty = () => ({
    requests: 0, failures: 0, retries: 0, uncertain: 0, submittedBytes: 0, receivedBytes: 0,
  })
  const total = empty()
  const rows = (Object.keys(categoryLabels) as WebdavUsageRow['category'][]).map(category => {
    const counts = empty()
    for (const row of categories) {
      if (row.category !== category) continue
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
