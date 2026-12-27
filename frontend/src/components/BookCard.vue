<template>
  <div
    class="book-card"
    :class="{
      'edit-mode': editMode,
      'selected': selected,
      'dragging': dragging,
      'no-cover': !showCover,
      'has-delete': !showCover && showDeleteAction && !editMode,
    }"
    @click="handleCardClick"
  >
    <!-- 紧凑文字卡片：封面位整个不渲染，删除/选择控件改挂在卡片本体上 -->
    <template v-if="!showCover">
      <button
        v-if="showDeleteAction && !editMode"
        class="card-delete-btn"
        title="删除最近阅读"
        @click.stop="$emit('delete', book)"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
      <div v-if="editMode" class="selection-overlay">
        <div class="checkbox" :class="{ checked: selected }">
          <svg v-if="selected" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </div>
      </div>
    </template>

    <!-- Cover -->
    <div v-if="showCover" class="card-cover" @click.stop="handleCoverClick">
      <button
        v-if="showDeleteAction && !editMode"
        class="card-delete-btn"
        title="删除最近阅读"
        @click.stop="$emit('delete', book)"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
      <BookCover
        :name="book.name"
        :author="book.author"
        :cover-url="rawCoverUrl"
        :origin="asBook.origin"
        :show-author="!isLocalBook(asBook)"
        variant="card"
      />

      <!-- Selection overlay -->
      <div v-if="editMode" class="selection-overlay">
        <div class="checkbox" :class="{ checked: selected }">
          <svg v-if="selected" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </div>
      </div>
    </div>

    <!-- Info -->
    <div class="card-info">
      <div class="card-topline">
        <div class="title-block">
          <h3 class="book-name" :title="book.name">{{ book.name }}</h3>
          <div class="book-meta">
            <span class="book-author">{{ book.author || '未知作者' }}</span>
            <span v-if="asBook.totalChapterNum" class="meta-dot">·</span>
            <span v-if="asBook.totalChapterNum" class="book-chapters">共{{ asBook.totalChapterNum }}章</span>
          </div>
        </div>
        <button
          v-if="!editMode"
          type="button"
          class="card-more-btn"
          title="更多操作"
          aria-label="更多操作"
          @click.stop="handleMoreClick"
          @contextmenu.stop
        >
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="1.7" />
            <circle cx="12" cy="12" r="1.7" />
            <circle cx="19" cy="12" r="1.7" />
          </svg>
        </button>
      </div>

      <div v-if="isSearch && (sourceName || sourceGroup || sourceCount > 1)" class="book-source-row">
        <span v-if="sourceCount > 1" class="source-chip source-count">{{ sourceCount }} 个源</span>
        <span v-if="sourceName" class="source-chip source-name">{{ sourceName }}</span>
        <span v-if="sourceGroup" class="source-chip source-group">{{ sourceGroup }}</span>
      </div>

      <div class="chapter-lines">
        <p v-if="asBook.durChapterTitle && !isSearch" class="book-progress" :title="asBook.durChapterTitle">
          已读：{{ asBook.durChapterTitle }}
        </p>
        <p v-if="showLatestLine" class="book-latest" :title="latestChapterText">
          最新：{{ latestChapterText }}
        </p>
        <p v-else-if="!(asBook.durChapterTitle && !isSearch)" class="book-latest">
          {{ isSearch ? '网络书籍' : '尚未开始阅读' }}
        </p>
      </div>

      <div class="card-footer">
        <span v-if="unreadCount > 0 && !editMode" class="unread-chip">
          未读 <strong class="unread-chip-count">{{ unreadCount }}</strong>
        </span>
        <div v-if="!isSearch && serverCachedCount > 0" class="book-cache-row">
          <span class="cache-chip">本地 {{ serverCachedCount }} 章</span>
        </div>
        <!-- Search mode: add to shelf -->
        <button
          v-if="isSearch"
          class="add-shelf-btn"
          :class="{ added: inShelf }"
          :disabled="inShelf"
          @click.stop="$emit('addToShelf', book)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
            <path d="M12 5v14M5 12h14" />
          </svg>
          {{ inShelf ? '已加入' : '加入书架' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import BookCover from './BookCover.vue'
import { useAppStore } from '../stores/app'
import { isLocalBook } from '../utils/localBook'
import type { Book, SearchBook } from '../types'

const appStore = useAppStore()

const props = defineProps<{
  book: Book | SearchBook
  editMode?: boolean
  selected?: boolean
  isSearch?: boolean
  inShelf?: boolean
  dragging?: boolean
  showDeleteAction?: boolean
}>()

const emit = defineEmits<{
  click: [book: Book | SearchBook]
  info: [book: Book | SearchBook]
  delete: [book: Book | SearchBook]
  addToShelf: [book: Book | SearchBook]
  select: [book: Book | SearchBook]
  menu: [event: MouseEvent]
}>()

function handleMoreClick(event: MouseEvent) {
  emit('menu', event)
}

function handleCardClick() {
  if (props.editMode) {
    emit('select', props.book)
  } else {
    emit('click', props.book)
  }
}

function handleCoverClick() {
  if (props.editMode) {
    emit('select', props.book)
  } else {
    emit('info', props.book)
  }
}

const asBook = computed(() => props.book as Book)
const asSearchBook = computed(() => props.book as SearchBook)

/** 关闭「显示书籍封面」时不渲染封面位，卡片退化为单列紧凑文字布局。 */
const showCover = computed(() => appStore.showBookCovers)

/** 传给 BookCover 的原始封面地址；自定义封面优先于书源自带封面。
 *  reader 协议转换与加载失败兜底都由 BookCover 统一处理。 */
const rawCoverUrl = computed(() => {
  const book = props.book as Book
  return book.customCoverUrl || book.coverUrl || ''
})

const unreadCount = computed(() => {
  const b = props.book as Book
  if (!b.totalChapterNum || b.durChapterIndex === undefined) return 0
  return Math.max(0, b.totalChapterNum - 1 - b.durChapterIndex)
})

const serverCachedCount = computed(() => isLocalBook(asBook.value) ? 0 : Math.max(0, asBook.value.cachedChapterCount || 0))
const latestChapterText = computed(() => {
  if (props.isSearch) {
    return asSearchBook.value.lastChapter || asBook.value.latestChapterTitle || ''
  }
  return asBook.value.latestChapterTitle || ''
})
/** 已读与最新章节同名时只显示一次 */
const showLatestLine = computed(() => {
  const latest = latestChapterText.value.trim()
  if (!latest) return false
  const read = !props.isSearch ? (asBook.value.durChapterTitle || '').trim() : ''
  return !read || latest !== read
})
const sourceName = computed(() => {
  if (!props.isSearch) return ''
  return asSearchBook.value.originName || props.book.origin || ''
})
const sourceGroup = computed(() => {
  if (!props.isSearch) return ''
  return asSearchBook.value.originGroup || ''
})
const sourceCount = computed(() => {
  if (!props.isSearch) return 0
  const candidates = asSearchBook.value.sourceCandidates
  if (candidates?.length) {
    return new Set(candidates.map((candidate) => candidate.origin).filter(Boolean)).size
  }
  return asSearchBook.value.bookSourceUrls?.length ?? 0
})
</script>

<style scoped>
.book-card {
  display: grid;
  grid-template-columns: 82px minmax(0, 1fr);
  align-items: start;
  gap: 14px;
  height: 100%;
  min-height: 140px;
  padding: 13px 15px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border-light);
  background: var(--color-bg-elevated);
  cursor: pointer;
  transition:
    background var(--duration-normal) var(--ease-out),
    border-color var(--duration-normal) var(--ease-out),
    box-shadow var(--duration-normal) var(--ease-out),
    transform var(--duration-normal) var(--ease-out);
  position: relative;
  overflow: hidden;
}

.book-card::before {
  content: "";
  position: absolute;
  inset: 0;
  background:
    radial-gradient(circle at 0 0, rgba(var(--color-primary-rgb), 0.07), transparent 34%),
    linear-gradient(90deg, rgba(var(--color-primary-rgb), 0.03), transparent 42%);
  opacity: 0;
  transition: opacity var(--duration-normal) var(--ease-out);
  pointer-events: none;
}

.book-card:hover {
  border-color: var(--color-primary-border);
  box-shadow: var(--shadow-md);
  transform: translateY(-1px);
}

.book-card:hover::before {
  opacity: 1;
}

.book-card:active {
  transform: translateY(0);
}

.card-cover {
  width: 82px;
  height: 112px;
  flex-shrink: 0;
  border-radius: 7px;
  overflow: hidden;
  position: relative;
  background: var(--color-bg-sunken);
  box-shadow:
    0 6px 14px rgba(0, 0, 0, 0.16),
    0 0 0 1px rgba(0, 0, 0, 0.05);
}

.card-cover::after {
  content: "";
  position: absolute;
  inset: 0 auto 0 0;
  width: 13px;
  background: linear-gradient(90deg, rgba(0, 0, 0, 0.16), transparent);
  pointer-events: none;
}

/* ── 紧凑文字卡片（关闭「显示书籍封面」）── */
.book-card.no-cover {
  grid-template-columns: minmax(0, 1fr);
  min-height: 0;
  padding: 11px 14px;
}

.book-card.no-cover .card-info {
  gap: 5px;
  padding: 0;
}

.book-card.no-cover .book-meta {
  min-height: 16px;
  margin-top: 3px;
}

.book-card.no-cover .chapter-lines {
  gap: 2px;
}

.book-card.no-cover .card-footer {
  margin-top: 2px;
}

.book-card.no-cover .unread-chip,
.book-card.no-cover .cache-chip {
  min-height: 20px;
}

/* 封面不再遮挡右上角：删除按钮与选择框改在卡片本体上，标题给它们让位 */
.book-card.no-cover .card-delete-btn {
  top: 10px;
  right: 10px;
  left: auto;
}

.book-card.no-cover.has-delete .title-block {
  padding-right: 30px;
}

.book-card.no-cover .selection-overlay {
  z-index: 2;
}

.book-card.no-cover.edit-mode .title-block {
  padding-right: 28px;
}

.unread-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--color-bg-hover);
  color: var(--color-text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.unread-chip-count {
  color: var(--color-text);
  font-weight: 600;
}

.card-delete-btn {
  position: absolute;
  top: var(--space-1);
  left: var(--space-1);
  z-index: 2;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(12, 14, 18, 0.58);
  color: white;
  backdrop-filter: blur(8px);
  transition: transform var(--duration-fast), background var(--duration-fast);
}

.card-delete-btn:hover {
  background: rgba(185, 44, 44, 0.9);
  transform: scale(1.06);
}

.card-delete-btn svg {
  width: 14px;
  height: 14px;
}

.selection-overlay {
  position: absolute;
  inset: 0;
  background: rgba(var(--color-primary-rgb), 0.1);
  display: flex;
  align-items: flex-start;
  justify-content: flex-end;
  padding: var(--space-1);
  opacity: 1;
}

.checkbox {
  width: 24px;
  height: 24px;
  border-radius: var(--radius-full);
  border: 2px solid white;
  background: rgba(0, 0, 0, 0.2);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--duration-fast);
}

.checkbox.checked {
  background: var(--color-primary);
  border-color: var(--color-primary);
}

.checkbox svg {
  width: 14px;
  height: 14px;
  color: white;
}

.book-card.selected {
  border-color: var(--color-primary);
  background: rgba(var(--color-primary-rgb), 0.05);
}

.book-card.dragging {
  opacity: 0.55;
  transform: scale(0.98);
  box-shadow: none;
}

.edit-btn {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-full);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--duration-fast);
}

.edit-btn svg {
  width: 18px;
  height: 18px;
}

.edit-btn.delete {
  background: var(--color-danger);
  color: white;
}

.edit-btn.delete:hover {
  background: #ff4d4f;
  transform: scale(1.1);
}

.card-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 6px;
  align-self: stretch;
  padding: 2px 0;
  position: relative;
  z-index: 1;
}

.card-topline {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}

.title-block {
  min-width: 0;
  flex: 1;
}

.card-more-btn {
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  margin: -2px -6px 0 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  opacity: 0;
  transition: opacity var(--duration-fast), background var(--duration-fast), color var(--duration-fast);
}

.card-more-btn svg {
  width: 16px;
  height: 16px;
}

.card-more-btn:hover {
  background: var(--color-bg-hover);
  color: var(--color-text);
}

.book-card:hover .card-more-btn,
.card-more-btn:focus-visible {
  opacity: 1;
}

@media (hover: none) {
  .card-more-btn {
    opacity: 0.65;
  }
}

/* 无封面删除按钮在右上角，此处让位避免重叠 */
.book-card.no-cover.has-delete .card-more-btn {
  margin-right: 30px;
}

.card-footer {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
  min-height: 24px;
}

.book-name {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text);
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 20px;
}

.book-meta {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-height: 18px;
  font-size: 12.5px;
  color: var(--color-text-tertiary);
  white-space: nowrap;
  overflow: hidden;
  margin-top: 4px;
}

.book-author {
  font-size: var(--text-xs);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.meta-dot {
  font-size: 10px;
}

.book-progress,
.book-latest {
  margin: 0;
  font-size: 12.5px;
  color: var(--color-text-secondary);
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 18px;
}

.book-latest {
  color: var(--color-text-tertiary);
}

.chapter-lines {
  display: grid;
  align-content: start;
  gap: 2px;
}

.book-source-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 24px;
}

.source-chip {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.source-name {
  background: rgba(var(--color-primary-rgb), 0.12);
  color: var(--color-primary);
}

.source-count {
  background: rgba(var(--color-primary-rgb), 0.18);
  color: var(--color-primary);
  font-weight: 700;
}

.source-group {
  background: var(--color-bg-hover);
  color: var(--color-text-secondary);
}

.book-cache-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  flex: 0 0 auto;
}

.cache-chip {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--color-bg-hover);
  color: var(--color-text-secondary);
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.cache-chip.primary {
  background: rgba(var(--color-primary-rgb), 0.13);
  color: var(--color-primary);
}

.add-shelf-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  flex: 0 0 auto;
  margin-left: auto;
  min-height: 28px;
  padding: 0 12px;
  background: var(--color-primary-soft-bg);
  color: var(--color-primary-soft-text);
  border: 1px solid var(--color-primary-soft-border);
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  transition: all var(--duration-fast);
  align-self: flex-start;
}

.add-shelf-btn:hover {
  background: var(--color-primary-soft-bg-hover);
  border-color: var(--color-primary);
  transform: scale(1.02);
}

.add-shelf-btn.added {
  background: var(--color-bg-hover);
  color: var(--color-text-tertiary);
  cursor: default;
}

.add-shelf-btn.added:hover {
  background: var(--color-bg-hover);
  transform: none;
}

.add-shelf-btn:active {
  transform: scale(0.98);
}

@media (max-width: 520px) {
  .book-card {
    grid-template-columns: 80px minmax(0, 1fr);
    gap: 13px;
    padding: 12px;
  }

  .card-cover {
    width: 80px;
    height: 108px;
  }

  .book-name {
    font-size: 15px;
  }

  .card-footer {
    gap: 8px;
  }
}
</style>
