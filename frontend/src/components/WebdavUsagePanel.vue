<template>
  <section class="usage" aria-label="WebDAV 本机用量">
    <header>
      <h3>本机本月用量 <small v-if="usage">{{ usage.month }}</small></h3>
      <button type="button" :disabled="!config || pending" @click="refresh">刷新本机统计</button>
    </header>
    <div role="status">
      <p v-if="!config">请填写 WebDAV 配置以查看本机统计。</p>
      <p v-else-if="pending">正在读取本机统计…</p>
      <p v-else-if="failed" class="error">本机统计读取失败，请重试。</p>
      <template v-else-if="usage">
        <div class="metrics">
          <span>上传提交量 <strong>{{ formatSize(total.submittedBytes) }}</strong></span>
          <span>响应读取量 <strong>{{ formatSize(total.receivedBytes) }}</strong></span>
        </div>
        <div class="counts">
          <span>请求 {{ total.requests }}</span>
          <span>失败 {{ total.failures }}</span>
          <span>重试 {{ total.retries }}</span>
          <span>不确定 {{ total.uncertain }}</span>
        </div>
      </template>
    </div>
    <details v-if="usage">
      <summary>分类明细</summary>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>分类</th><th>提交</th><th>读取</th><th>请求</th><th>失败</th><th>重试</th><th>不确定</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.category">
              <th scope="row">{{ categoryLabels[row.category] }}</th>
              <td data-label="提交">{{ formatSize(row.submittedBytes) }}</td>
              <td data-label="读取">{{ formatSize(row.receivedBytes) }}</td>
              <td data-label="请求">{{ row.requests }}</td><td data-label="失败">{{ row.failures }}</td>
              <td data-label="重试">{{ row.retries }}</td><td data-label="不确定">{{ row.uncertain }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
    <p v-if="usage">本机应用层估算，仅计提交的请求体和实际读取的响应体。不确定指任一方向大小无法准确计量的请求数。不含协议开销，压缩和底层重试等会使结果与服务商计量不同。</p>
    <footer>
      <b>已列出备份</b>
      <span v-if="loading">正在读取…</span>
      <span v-else-if="listFailed">列表读取失败</span>
      <span v-else-if="!listedAt">尚未加载，请手动刷新网盘备份</span>
      <template v-else>
        <span v-if="!entries.length">列表为空</span>
        <template v-else>
          <span v-if="summary.unknown < entries.length">已知合计 {{ formatSize(summary.bytes) }}</span>
          <span>大小未知 {{ summary.unknown }} 份</span>
        </template>
        <small>列表更新于 {{ listedAt.toLocaleString() }}</small>
      </template>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { getWebdavUsage, type LegadoWebdavBackupEntry, type WebdavUsageConfig, type WebdavUsage } from '../api/webdav'
import { backupSummary, categoryLabels, formatSize, summarizeUsage } from '../utils/webdavUsage'

const props = defineProps<{
  config: WebdavUsageConfig | null
  entries: LegadoWebdavBackupEntry[]
  listedAt: Date | null
  loading: boolean
  listFailed: boolean
}>()

const summary = computed(() => backupSummary(props.entries))
const usage = ref<WebdavUsage | null>(null)
const stats = computed(() => summarizeUsage(usage.value?.categories ?? []))
const total = computed(() => stats.value.total)
const rows = computed(() => stats.value.rows)
const pending = ref(false)
const failed = ref(false)
let revision = 0

async function refresh() {
  const current = ++revision
  usage.value = null
  failed.value = false
  pending.value = Boolean(props.config)
  if (!props.config) return
  try {
    const result = await getWebdavUsage({ ...props.config })
    if (revision === current) usage.value = result
  } catch {
    if (revision === current) failed.value = true
  } finally {
    if (revision === current) pending.value = false
  }
}

watch(() => props.config, refresh, { immediate: true })
onBeforeUnmount(() => { revision++ })
</script>

<style scoped>
.usage {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-2);
  margin-top: var(--space-4);
  padding: var(--space-3);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-md);
  background: var(--color-bg-elevated);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

header, .counts, footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-4);
}

header { justify-content: space-between; }
h3 { font-size: var(--text-md); }
small, p {
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
  line-height: 1.6;
  font-weight: 400;
}

button, summary {
  color: var(--color-primary-soft-text);
  cursor: pointer;
  font-size: var(--text-xs);
}

button {
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
  background: var(--color-primary-soft-bg);
}

button:hover:enabled { background: var(--color-primary-soft-bg-hover); }
button:disabled { opacity: .55; cursor: default; }
.error { color: var(--color-danger); }
.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.metrics span {
  padding: var(--space-3);
  background: var(--color-bg-sunken);
  border-radius: var(--radius-md);
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
}

strong {
  display: block;
  margin-top: var(--space-1);
  color: var(--color-text);
  font-size: var(--text-xl);
}

.scroll { overflow-x: auto; }
table { width: 100%; white-space: nowrap; font-size: var(--text-xs); }
th, td { text-align: right; padding: var(--space-1); }
th:first-child { text-align: left; }
footer { border-top: 1px solid var(--color-divider); padding-top: var(--space-2); }

@media (max-width: 480px) {
  table, tbody { display: block; white-space: normal; }
  thead { position: absolute; clip-path: inset(50%); width: 1px; overflow: hidden; }
  tr {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    border-top: 1px solid var(--color-divider);
    margin-top: var(--space-2);
  }
  th[scope="row"] { grid-column: 1 / -1; }
  td { overflow-wrap: anywhere; }
  td::before {
    content: attr(data-label);
    float: left;
    margin-right: var(--space-1);
    color: var(--color-text-secondary);
  }
}
</style>
