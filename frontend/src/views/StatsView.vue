<template>
  <div class="stats-view">
    <header class="stats-header">
      <div class="stats-title-block">
        <h1 class="stats-title">阅读数据统计</h1>
        <p class="stats-subtitle">累计记录 {{ summary.readBooks }} 本书 · {{ summary.activeDays }} 个活跃日</p>
      </div>
      <div class="stats-range" role="group" aria-label="统计时间范围">
        <button
          v-for="r in ranges"
          :key="r.days"
          class="range-chip"
          :class="{ active: activeRange === r.days }"
          :aria-pressed="activeRange === r.days"
          @click="setRange(r.days)"
        >
          {{ r.label }}
        </button>
      </div>
    </header>

    <div class="stats-content">
      <section class="overview-grid">
        <div class="overview-card overview-card--accent">
          <span class="overview-label">累计阅读时长</span>
          <strong class="overview-value">{{ formatDuration(summary.totalSeconds) }}</strong>
        </div>
        <div class="overview-card">
          <span class="overview-label">今日阅读</span>
          <strong class="overview-value">{{ formatDuration(summary.todaySeconds) }}</strong>
        </div>
        <div class="overview-card">
          <span class="overview-label">本月阅读</span>
          <strong class="overview-value">{{ formatDuration(summary.monthSeconds) }}</strong>
        </div>
        <div class="overview-card">
          <span class="overview-label">{{ activeRangeLabel }}阅读</span>
          <strong class="overview-value">{{ formatDuration(rangeSummary.totalSeconds) }}</strong>
        </div>
      </section>

      <section class="panel chart-panel">
        <header class="panel-head">
          <div>
            <h2>每日阅读时长</h2>
            <p>{{ activeRangeLabel }} · 单位：分钟</p>
          </div>
        </header>
        <div ref="chartRef" class="chart"></div>
      </section>

      <div class="detail-grid">
        <section class="panel daily-panel">
          <header class="panel-head">
            <div>
              <h2>每日明细</h2>
              <p>最近 14 个有记录的日子</p>
            </div>
          </header>
          <div v-if="dailyRows.length" class="daily-list">
            <div v-for="row in dailyRows" :key="row.date" class="daily-row">
              <div class="daily-date">
                <strong>{{ formatMonthDay(row.date) }}</strong>
                <span>{{ formatWeekday(row.date) }}</span>
              </div>
              <div class="daily-bar"><span :style="{ width: `${row.width}%` }"></span></div>
              <strong class="daily-value">{{ formatDuration(row.seconds) }}</strong>
            </div>
          </div>
          <div v-else class="empty-state">开始阅读后，这里会出现每日记录。</div>
        </section>

        <section class="panel rank-panel">
          <header class="panel-head">
            <div>
              <h2>阅读时长排行</h2>
              <p>{{ activeRangeLabel }}</p>
            </div>
            <span class="book-total">{{ bookStats.length }} 本</span>
          </header>
          <div v-if="bookStats.length" class="book-stats-list">
            <div
              v-for="(book, index) in bookStats"
              :key="book.bookUrl"
              class="book-stat-row"
              @contextmenu.prevent="handleBookStatsContextMenu($event, book)"
            >
              <span class="book-rank">{{ index + 1 }}</span>
              <div class="book-stat-main">
                <div class="book-stat-meta">
                  <strong :title="book.bookName">{{ book.bookName }}</strong>
                  <small>{{ bookShare(book.seconds) }}%</small>
                </div>
                <div class="book-progress" aria-hidden="true">
                  <span :style="{ width: `${bookProgressWidth(book.seconds)}%` }"></span>
                </div>
              </div>
              <div class="book-stat-value">
                <strong>{{ formatDuration(book.seconds) }}</strong>
                <small>{{ formatMonthDay(book.lastReadDate) }}</small>
              </div>
            </div>
          </div>
          <div v-else class="empty-state">当前范围内还没有阅读排行。</div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import {
  deleteReadingStatsByBook,
  getReadingStatsByBook,
  getReadingStatsDaily,
  getReadingStatsSummary,
  type BookReadingStats,
  type DailyReadingStats,
  type ReadingStatsSummary,
} from '../api/readingStats'
import { useAppStore } from '../stores/app'
import { showContextMenu } from '../composables/useContextMenu'

const ranges = [
  { days: 7, label: '近7天' },
  { days: 30, label: '近30天' },
  { days: 90, label: '近90天' },
] as const

const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const activeRange = ref(30)
const appStore = useAppStore()
const chartRef = ref<HTMLElement | null>(null)
const summary = ref<ReadingStatsSummary>({
  totalSeconds: 0,
  todaySeconds: 0,
  monthSeconds: 0,
  activeDays: 0,
  readBooks: 0,
})
const dailyStats = ref<DailyReadingStats[]>([])
const bookStats = ref<BookReadingStats[]>([])
let chart: echarts.ECharts | null = null
let loadToken = 0

const activeRangeLabel = computed(() => ranges.find((range) => range.days === activeRange.value)?.label || '')
const rangeSummary = computed(() => ({
  totalSeconds: dailyStats.value.reduce((total, day) => total + day.seconds, 0),
  activeDays: dailyStats.value.filter((day) => day.seconds > 0).length,
}))
const maxBookSeconds = computed(() => Math.max(0, ...bookStats.value.map((book) => book.seconds)))
const trackedBookSeconds = computed(() => bookStats.value.reduce((total, book) => total + book.seconds, 0))
const maxDailySeconds = computed(() => Math.max(1, ...dailyStats.value.map((day) => day.seconds)))
const dailyRows = computed(() => dailyStats.value
  .filter((day) => day.seconds > 0)
  .slice(-14)
  .reverse()
  .map((day) => ({
    ...day,
    width: Math.max(4, Math.round(day.seconds / maxDailySeconds.value * 100)),
  })))
function formatDuration(seconds: number) {
  if (seconds <= 0) return '0分钟'
  if (seconds < 60) return '少于1分钟'
  const mins = Math.floor(seconds / 60)
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours > 0) return `${hours}小时${remMins}分`
  return `${Math.max(1, mins)}分钟`
}

function bookProgressWidth(seconds: number) {
  if (!maxBookSeconds.value) return 0
  return Math.max(4, Math.round((seconds / maxBookSeconds.value) * 100))
}

function bookShare(seconds: number) {
  if (!trackedBookSeconds.value) return 0
  return Math.round((seconds / trackedBookSeconds.value) * 100)
}

function handleBookStatsContextMenu(event: MouseEvent, book: BookReadingStats) {
  const menuItems = [
    {
      label: '删除该书阅读记录',
      danger: true,
      action: () => handleDeleteBookStats(book),
    },
  ]
  showContextMenu(event, menuItems, book)
}

async function handleDeleteBookStats(book: BookReadingStats) {
  const ok = await appStore.confirmDialog(
    `确定删除「${book.bookName}」的阅读时长记录？此操作不可恢复。`,
    { title: '删除阅读记录', danger: true },
  )
  if (!ok) return
  try {
    await deleteReadingStatsByBook(book.bookUrl)
    appStore.showToast(`已删除「${book.bookName}」的阅读记录`, 'success')
    await loadStats()
  } catch (e: unknown) {
    appStore.showToast((e as Error).message || '删除失败', 'error')
  }
}

function formatMonthDay(value: string) {
  const parts = value.split('-')
  return parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : value
}

function formatWeekday(value: string) {
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime()) ? '' : `周${weekdays[(date.getDay() + 6) % 7]}`
}

function dateStr(offsetDays: number) {
  const d = new Date()
  d.setDate(d.getDate() - offsetDays)
  return localDateKey(d)
}

/** 统计日期必须按用户本地日历算，不能用 UTC；否则东八区凌晨会落到前一天。 */
function localDateKey(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

async function loadStats() {
  const token = ++loadToken
  const end = dateStr(0)
  const rangeStart = dateStr(activeRange.value - 1)
  const start = dateStr(Math.max(activeRange.value - 1, 111))
  const [daily, books, overview] = await Promise.all([
    getReadingStatsDaily(start, end),
    getReadingStatsByBook(rangeStart, end),
    getReadingStatsSummary(),
  ])
  if (token !== loadToken) return
  summary.value = overview
  dailyStats.value = daily
  bookStats.value = books
  renderChart(daily.filter((day) => day.date >= rangeStart), rangeStart, end)
}

function renderChart(daily: DailyReadingStats[], start: string, end: string) {
  if (!chartRef.value) return
  if (!chart) chart = echarts.init(chartRef.value)

  const byDate = new Map(daily.map((day) => [day.date, day.seconds]))
  const dates: string[] = []
  const minutes: number[] = []
  const cursor = new Date(`${start}T00:00:00`)
  const last = new Date(`${end}T00:00:00`)
  while (cursor <= last) {
    const key = localDateKey(cursor)
    const [, month, day] = key.split('-')
    dates.push(`${Number(month)}/${Number(day)}`)
    minutes.push(Math.round((byDate.get(key) || 0) / 60))
    cursor.setDate(cursor.getDate() + 1)
  }

  const styles = getComputedStyle(document.documentElement)
  const primary = styles.getPropertyValue('--color-primary').trim()
  const textColor = styles.getPropertyValue('--color-text').trim()
  const textSecondary = styles.getPropertyValue('--color-text-secondary').trim()
  const textTertiary = styles.getPropertyValue('--color-text-tertiary').trim()
  const bgElevated = styles.getPropertyValue('--color-bg-elevated').trim()
  const borderColor = styles.getPropertyValue('--color-border').trim()
  const borderLight = styles.getPropertyValue('--color-border-light').trim()
  const divider = styles.getPropertyValue('--color-divider').trim()

  chart.setOption({
    animationDuration: 350,
    grid: { left: 4, right: 12, top: 20, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis',
      backgroundColor: bgElevated,
      borderColor,
      borderWidth: 1,
      padding: [8, 12],
      textStyle: { color: textColor, fontSize: 12 },
      valueFormatter: (value: number) => `${value} 分钟`,
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(128, 128, 128, 0.06)' } },
    },
    xAxis: {
      type: 'category',
      data: dates,
      axisTick: { show: false },
      axisLabel: { fontSize: 11, color: textTertiary, hideOverlap: true, margin: 12 },
      axisLine: { lineStyle: { color: borderLight } },
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      axisLine: { show: false },
      axisLabel: { fontSize: 11, color: textSecondary },
      splitLine: { lineStyle: { color: divider } },
    },
    series: [{
      type: 'bar',
      data: minutes,
      itemStyle: { color: primary, borderRadius: [4, 4, 0, 0] },
      barMaxWidth: activeRange.value <= 7 ? 32 : activeRange.value <= 30 ? 18 : 9,
    }],
  }, true)
}

function setRange(days: number) {
  activeRange.value = days
  void loadStats()
}

onMounted(() => {
  void loadStats()
  window.addEventListener('resize', resizeChart)
})

function resizeChart() {
  chart?.resize()
}

onBeforeUnmount(() => {
  window.removeEventListener('resize', resizeChart)
  chart?.dispose()
  chart = null
})

watch(() => appStore.theme, () => {
  void loadStats()
})
</script>

<style scoped>
.stats-view {
  height: 100%;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
}

/* 标题栏固定顶部，左右与顶栏对齐 */
.stats-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-4) var(--space-6) var(--space-3);
}

.stats-title {
  margin: 0;
  font-size: var(--text-xl);
  font-weight: 700;
  color: var(--color-text);
  letter-spacing: 0;
}

.stats-subtitle {
  margin: 4px 0 0;
  color: var(--color-text-tertiary);
  font-size: 12.5px;
}

/* 分段选择器 */
.stats-range {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-light);
  background: var(--color-bg-elevated);
  flex-shrink: 0;
}

.range-chip {
  height: 28px;
  padding: 0 14px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  transition: background var(--duration-fast), color var(--duration-fast);
}

.range-chip:hover:not(.active) {
  color: var(--color-text);
  background: var(--color-bg-hover);
}

.range-chip.active {
  background: var(--color-primary-soft-bg);
  color: var(--color-primary-soft-text);
  font-weight: 600;
}

/* 通栏滚动容器，滚动条贴窗口右侧 */
.stats-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px var(--space-6) var(--space-8);
  display: flex;
  flex-direction: column;
  gap: 14px;
  scrollbar-width: thin;
}

/* 避开悬浮底栏 */
:global(.app-main.with-bottom-nav.flush-bottom .stats-content) {
  padding-bottom: calc(88px + var(--safe-area-bottom));
}

@media (min-width: 1600px) {
  :global(.app-main.with-bottom-nav.flush-bottom .stats-content) {
    padding-bottom: calc(104px + var(--safe-area-bottom));
  }
}

/* 概览卡 */
.overview-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  flex-shrink: 0;
}

.overview-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 10px;
  padding: 18px 20px;
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  background: var(--color-bg-elevated);
}

.overview-card--accent {
  background: linear-gradient(135deg, rgba(var(--color-primary-rgb), 0.09), var(--color-bg-elevated) 75%);
  border-color: rgba(var(--color-primary-rgb), 0.2);
}

.overview-label {
  color: var(--color-text-secondary);
  font-size: 12.5px;
  font-weight: 500;
}

.overview-card--accent .overview-label {
  color: var(--color-primary-soft-text);
}

.overview-value {
  color: var(--color-text);
  font-size: 26px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.overview-card--accent .overview-value {
  color: var(--color-primary);
}

/* ── 面板通用 ── */
.panel {
  padding: 18px 20px;
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  background: var(--color-bg-elevated);
  flex-shrink: 0;
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.panel-head h2 {
  margin: 0;
  color: var(--color-text);
  font-size: 15px;
  font-weight: 600;
}

.panel-head p {
  margin: 4px 0 0;
  color: var(--color-text-tertiary);
  font-size: 12px;
}

.book-total {
  padding: 3px 10px;
  border-radius: var(--radius-full);
  background: rgba(var(--color-primary-rgb), 0.1);
  color: var(--color-primary-soft-text);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.chart {
  height: 224px;
  width: 100%;
}

/* 底部两栏明细 */
.detail-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: 14px;
  align-items: start;
}

.daily-list,
.book-stats-list {
  display: flex;
  flex-direction: column;
}

.daily-row {
  display: grid;
  grid-template-columns: 104px minmax(0, 1fr) 90px;
  align-items: center;
  gap: 14px;
  min-height: 41px;
  border-bottom: 1px solid var(--color-divider);
}

.daily-row:last-child,
.book-stat-row:last-child {
  border-bottom: 0;
}

.daily-date {
  display: flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
}

.daily-date strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
  font-variant-numeric: tabular-nums;
}

.daily-date span {
  color: var(--color-text-tertiary);
  font-size: 11.5px;
}

.daily-bar {
  height: 6px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--color-text) 8%, transparent);
}

.daily-bar span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: rgba(var(--color-primary-rgb), 0.75);
}

.daily-value {
  color: var(--color-text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.book-stat-row {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 58px;
  padding: 8px 0;
  border-bottom: 1px solid var(--color-divider);
}

.book-rank {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  background: var(--color-bg-hover);
  color: var(--color-text-tertiary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.book-stat-row:first-child .book-rank {
  color: var(--color-primary-soft-text);
  background: rgba(var(--color-primary-rgb), 0.14);
}

.book-stat-main {
  min-width: 0;
}

.book-stat-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.book-stat-meta strong {
  overflow: hidden;
  color: var(--color-text);
  font-size: 13.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.book-stat-meta small {
  flex-shrink: 0;
  color: var(--color-text-tertiary);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.book-progress {
  height: 5px;
  margin-top: 7px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--color-text) 8%, transparent);
}

.book-progress span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: rgba(var(--color-primary-rgb), 0.72);
}

.book-stat-value {
  min-width: 72px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
}

.book-stat-value strong {
  color: var(--color-text);
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.book-stat-value small {
  color: var(--color-text-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.empty-state {
  padding: 36px 12px;
  color: var(--color-text-tertiary);
  font-size: 12.5px;
  text-align: center;
}

@media (min-width: 1600px) {
  .stats-header {
    padding-top: var(--space-5);
    padding-bottom: var(--space-3);
  }

  .stats-title {
    font-size: var(--text-2xl);
  }

  .range-chip {
    height: 32px;
    padding: 0 18px;
    font-size: 13.5px;
  }

  .overview-card {
    padding: 22px 24px;
    gap: 12px;
  }

  .overview-value {
    font-size: 30px;
  }

  .panel {
    padding: 20px 24px;
  }

  .chart {
    height: 246px;
  }
}

@media (max-width: 1100px) {
  .overview-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .detail-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .stats-header {
    padding: var(--space-3) var(--space-4) var(--space-2);
    gap: 10px;
  }

  .stats-title {
    font-size: var(--text-lg);
  }

  .stats-subtitle {
    font-size: 11.5px;
  }

  .range-chip {
    height: 26px;
    padding: 0 10px;
    font-size: 12px;
  }

  .overview-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .overview-card {
    padding: 14px 16px;
    gap: 6px;
  }

  .overview-value {
    font-size: 20px;
  }

  .stats-content {
    padding-inline: var(--space-4);
    gap: 12px;
  }

  .panel {
    padding: 14px;
  }

  .daily-row {
    grid-template-columns: 90px minmax(0, 1fr) 78px;
    gap: 8px;
  }
}
</style>
