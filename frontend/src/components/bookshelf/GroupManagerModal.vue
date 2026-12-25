<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="modelValue" class="modal-overlay" @click="$emit('update:modelValue', false)"></div>
    </Transition>
    <Transition name="scale">
      <div v-if="modelValue" class="modal-container" @click.self="$emit('update:modelValue', false)">
        <div class="modal-card">
          <div class="modal-header">
            <h3>分组管理</h3>
            <button class="close-btn" @click="$emit('update:modelValue', false)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>
          </div>

          <div class="modal-body">
            <div class="create-row">
              <input v-model.trim="newGroupName" class="group-input" placeholder="新建分组名称" @keyup.enter="createGroup" />
              <button class="primary-btn" :disabled="!newGroupName || reordering" @click="createGroup">新建</button>
            </div>

            <div class="group-list">
              <div
                :ref="setGroupDragContainer"
                class="group-list-drag-surface"
                :class="{ 'is-group-dragging': groupDrag.dragActive.value }"
                @pointermove="groupDrag.handlePointerMove"
                @pointerup="groupDrag.handlePointerUp"
                @pointercancel="groupDrag.handlePointerCancel"
              >
                <TransitionGroup name="group-reorder" tag="div" class="group-items">
                  <div
                    v-for="group in displayedGroups"
                    :key="group.groupId"
                    :data-group-id="group.groupId"
                    class="group-item"
                    :class="{
                      'is-selected': selectedIds.has(group.groupId),
                      'is-group-dragging': groupDrag.draggingGroupId.value === group.groupId && groupDrag.dragActive.value,
                    }"
                    @pointerdown="handleGroupPointerDown($event, group)"
                  >
                    <span class="group-drag-handle" aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="currentColor">
                        <circle cx="9" cy="6" r="1.35" />
                        <circle cx="15" cy="6" r="1.35" />
                        <circle cx="9" cy="12" r="1.35" />
                        <circle cx="15" cy="12" r="1.35" />
                        <circle cx="9" cy="18" r="1.35" />
                        <circle cx="15" cy="18" r="1.35" />
                      </svg>
                    </span>
                    <label class="group-check">
                      <input
                        type="checkbox"
                        :checked="selectedIds.has(group.groupId)"
                        :aria-label="`选择分组 ${group.groupName}`"
                        @change="toggleSelect(group.groupId)"
                      />
                    </label>
                    <input
                      v-model.trim="editingNames[group.groupId]"
                      class="group-name-input"
                      :aria-label="`分组名称 ${group.groupName}`"
                      @keyup.enter="renameGroup(group.groupId)"
                    />
                    <div class="group-actions">
                      <button
                        class="icon-btn"
                        type="button"
                        title="保存分组名称"
                        aria-label="保存分组名称"
                        :disabled="reordering"
                        @click="renameGroup(group.groupId)"
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                      </button>
                      <button
                        class="icon-btn danger"
                        type="button"
                        title="删除分组"
                        aria-label="删除分组"
                        :disabled="reordering"
                        @click="deleteGroup(group.groupId, group.groupName)"
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                          <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                      </button>
                    </div>
                  </div>
                </TransitionGroup>
              </div>
              <p v-if="!shelfStore.visibleGroups.length" class="empty-hint">还没有分组</p>
            </div>
          </div>

          <div v-if="shelfStore.visibleGroups.length" class="modal-footer">
            <label class="select-all">
              <input
                type="checkbox"
                :checked="allSelected"
                :indeterminate.prop="someSelected && !allSelected"
                @change="toggleSelectAll"
              />
              <span>全选</span>
            </label>
            <span class="selection-count">已选 {{ selectedIds.size }} / {{ shelfStore.visibleGroups.length }}</span>
            <button
              class="danger-btn"
              :disabled="!selectedIds.size || deleting || reordering"
              @click="deleteSelected"
            >{{ deleting ? '删除中…' : '删除所选' }}</button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useBookshelfStore } from '../../stores/bookshelf'
import { useAppStore } from '../../stores/app'
import { useGroupDragSort } from '../../composables/useGroupDragSort'
import { resolveGroupReorderTarget } from '../../utils/groupOrder'
import type { BookGroup } from '../../types'

defineProps<{
  modelValue: boolean
}>()

defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const shelfStore = useBookshelfStore()
const appStore = useAppStore()
const newGroupName = ref('')
const editingNames = reactive<Record<number, string>>({})
const selectedIds = reactive(new Set<number>())
const deleting = ref(false)
const reordering = ref(false)
const groupPreviewOrder = ref<number[] | null>(null)
const displayedGroups = computed(() => {
  const source = shelfStore.visibleGroups
  if (!groupPreviewOrder.value) return source
  const byId = new Map(source.map((group) => [group.groupId, group]))
  const reordered = groupPreviewOrder.value.flatMap((id) => {
    const group = byId.get(id)
    return group ? [group] : []
  })
  return reordered.length === source.length ? reordered : source
})
const groupDrag = useGroupDragSort({
  items: () => shelfStore.visibleGroups,
  direction: 'vertical',
  disabled: () => reordering.value,
  longPressOnTouch: true,
  onPreviewReorder: (orderedIds) => {
    groupPreviewOrder.value = orderedIds
  },
  onReorder: (orderedIds, draggedId) => persistGroupOrder(orderedIds, draggedId),
})
watch(() => groupDrag.dragActive.value, (active) => {
  if (!active) groupPreviewOrder.value = null
})

const allSelected = computed(() => (
  shelfStore.visibleGroups.length > 0 && selectedIds.size === shelfStore.visibleGroups.length
))
const someSelected = computed(() => selectedIds.size > 0)

watch(() => shelfStore.visibleGroups, (groups) => {
  groups.forEach((group) => {
    editingNames[group.groupId] = group.groupName
  })
  // 分组可能已被删掉(含批量删除), 清掉已不存在的选中项, 否则计数会虚高。
  const alive = new Set(groups.map((group) => group.groupId))
  for (const id of [...selectedIds]) {
    if (!alive.has(id)) selectedIds.delete(id)
  }
}, { immediate: true, deep: true })

function toggleSelect(groupId: number) {
  if (selectedIds.has(groupId)) selectedIds.delete(groupId)
  else selectedIds.add(groupId)
}

function toggleSelectAll() {
  if (allSelected.value) {
    selectedIds.clear()
  } else {
    shelfStore.visibleGroups.forEach((group) => selectedIds.add(group.groupId))
  }
}

async function persistGroupOrder(
  orderedIds: number[],
  draggedId: number,
) {
  if (reordering.value) return
  const originalIds = shelfStore.visibleGroups.map((group) => group.groupId)
  const target = resolveGroupReorderTarget(originalIds, orderedIds, draggedId)
  if (!target) return
  reordering.value = true
  try {
    await shelfStore.reorderGroups(draggedId, target.targetId, target.placement)
  } catch {
  } finally {
    reordering.value = false
  }
}

function handleGroupPointerDown(event: PointerEvent, group: BookGroup) {
  groupDrag.handlePointerDown(event, group.groupId)
}

function setGroupDragContainer(el: Element | { $el?: Element } | null) {
  groupDrag.containerRef.value = el instanceof HTMLElement
    ? el
    : el && '$el' in el && el.$el instanceof HTMLElement
      ? el.$el
      : null
}

async function deleteGroup(groupId: number, groupName: string) {
  if (reordering.value) return
  const ok = await appStore.confirmDialog(`确定删除分组“${groupName}”？`, { title: '删除分组', danger: true })
  if (!ok) return
  try {
    await shelfStore.removeGroup(groupId)
    appStore.showToast('分组已删除', 'success')
  } catch (e: unknown) {
    appStore.showToast((e as Error).message || '删除分组失败', 'error')
  }
}

/** 批量删除选中的分组。只弹一次确认 —— 逐个确认会让"批量"失去意义。 */
async function deleteSelected() {
  const ids = [...selectedIds]
  if (!ids.length || deleting.value || reordering.value) return
  const ok = await appStore.confirmDialog(
    `确定删除选中的 ${ids.length} 个分组？分组内的书会移到未分组，不会被删除。`,
    { title: '批量删除分组', danger: true },
  )
  if (!ok) return
  deleting.value = true
  try {
    await shelfStore.removeGroups(ids)
    selectedIds.clear()
    appStore.showToast(`已删除 ${ids.length} 个分组`, 'success')
  } catch (e: unknown) {
    appStore.showToast((e as Error).message || '批量删除分组失败', 'error')
  } finally {
    deleting.value = false
  }
}

async function createGroup() {
  if (!newGroupName.value || reordering.value) return
  try {
    await shelfStore.saveGroup(newGroupName.value)
    newGroupName.value = ''
    appStore.showToast('分组已创建', 'success')
  } catch (e: unknown) {
    appStore.showToast((e as Error).message || '创建分组失败', 'error')
  }
}

async function renameGroup(groupId: number) {
  if (reordering.value) return
  const name = editingNames[groupId]?.trim()
  if (!name) return
  try {
    await shelfStore.saveGroup(name, groupId)
    appStore.showToast('分组已更新', 'success')
  } catch (e: unknown) {
    appStore.showToast((e as Error).message || '更新分组失败', 'error')
  }
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  backdrop-filter: blur(4px);
  z-index: var(--z-overlay);
}

.modal-container {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding:
    calc(24px + var(--safe-area-top))
    calc(24px + var(--safe-area-right))
    calc(24px + var(--safe-area-bottom))
    calc(24px + var(--safe-area-left));
  z-index: var(--z-modal);
}

.modal-card {
  width: min(560px, 100%);
  background: var(--color-bg-elevated);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  overflow: hidden;
  max-height: calc(var(--app-height, 100dvh) - var(--safe-area-top) - var(--safe-area-bottom) - 32px);
  display: flex;
  flex-direction: column;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-4) var(--space-5);
  border-bottom: 1px solid var(--color-border-light);
}

.modal-header h3 {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
  letter-spacing: -0.01em;
}

.close-btn {
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: var(--radius-md);
  color: var(--color-text-tertiary);
  transition:
    background-color 0.18s var(--ease-out),
    color 0.18s var(--ease-out);
}

.close-btn:hover {
  background: var(--color-bg-active);
  color: var(--color-text);
}

.close-btn svg {
  width: 17px;
  height: 17px;
}

.modal-body {
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}

/* ─── 新建分组 ─── */
.create-row {
  display: flex;
  gap: var(--space-2);
}

.group-input {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 9px var(--space-3);
  background: var(--color-bg-sunken);
  color: var(--color-text);
  transition:
    border-color 0.18s var(--ease-out),
    background-color 0.18s var(--ease-out);
}

.group-input::placeholder {
  color: var(--color-text-tertiary);
}

.group-input:focus {
  outline: none;
  border-color: var(--color-primary);
  background: var(--color-bg-elevated);
  box-shadow: var(--focus-ring);
}

.primary-btn {
  flex-shrink: 0;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-primary-soft-border);
  padding: 9px var(--space-5);
  background: var(--color-primary-soft-bg);
  color: var(--color-primary-soft-text);
  font-weight: 600;
  transition:
    background-color 0.18s var(--ease-out),
    border-color 0.18s var(--ease-out),
    transform 0.12s var(--ease-out);
}

.primary-btn:hover:not(:disabled) {
  background: var(--color-primary-soft-bg-hover);
  border-color: var(--color-primary);
}

.primary-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.primary-btn:disabled {
  opacity: 0.45;
}

/* ─── 分组列表 ─── */
.group-list {
  display: flex;
  flex-direction: column;
}

.group-list-drag-surface {
  position: relative;
}

.group-list-drag-surface.is-group-dragging {
  cursor: grabbing;
  user-select: none;
}

.group-items {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.group-reorder-move {
  transition: transform 220ms cubic-bezier(0.2, 0, 0, 1);
}

.group-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 4px var(--space-2);
  position: relative;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  cursor: grab;
  touch-action: none;
  user-select: none;
  transition:
    background-color 0.18s var(--ease-out),
    border-color 0.18s var(--ease-out);
}

.group-item:active {
  cursor: grabbing;
}

.group-item.is-group-dragging {
  opacity: 0;
  pointer-events: none;
}

.group-drag-handle {
  width: 18px;
  height: 28px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-tertiary);
  pointer-events: none;
}

.group-drag-handle svg {
  width: 17px;
  height: 17px;
}

.group-drag-ghost {
  position: fixed !important;
  z-index: calc(var(--z-modal) + 2);
  top: 0 !important;
  left: 0 !important;
  margin: 0 !important;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--color-primary-soft-border) !important;
  border-radius: var(--radius-md) !important;
  background: var(--color-bg-elevated) !important;
  box-shadow:
    0 18px 42px rgba(27, 34, 40, 0.2),
    0 4px 12px rgba(27, 34, 40, 0.1);
  opacity: 1 !important;
  pointer-events: none !important;
  transform-origin: center;
  will-change: transform;
}

.group-drag-ghost * {
  pointer-events: none !important;
}

.group-item:hover {
  background: var(--color-bg-hover);
}

/* 选中态: 淡色底 + 主色描边。不给行内输入框加底色,
   否则选中行会变成「橙底 + 深色输入框」的块中块。 */
.group-item.is-selected {
  background: var(--color-selected-bg);
  border-color: var(--color-selected-border);
}

/* 行内名称输入框: 平时就是普通文字, 悬停才显出边界, 聚焦才变成输入框。
   这样一行里只有一个视觉层级, 不会出现嵌套的深色方块。 */
.group-name-input {
  flex: 1;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  padding: 7px var(--space-2);
  background: transparent;
  color: var(--color-text);
  transition:
    border-color 0.18s var(--ease-out),
    background-color 0.18s var(--ease-out);
}

.group-name-input:hover {
  border-color: var(--color-border);
}

.group-name-input:focus {
  outline: none;
  border-color: var(--color-primary);
  background: var(--color-bg-elevated);
  box-shadow: var(--focus-ring);
}

.group-actions {
  display: flex;
  gap: var(--space-1);
  flex-shrink: 0;
}

.icon-btn {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text-tertiary);
  transition:
    background-color 0.18s var(--ease-out),
    color 0.18s var(--ease-out),
    transform 0.12s var(--ease-out);
}

.icon-btn:hover:not(:disabled) {
  background: var(--color-bg-active);
  color: var(--color-text);
}

.icon-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.icon-btn:disabled {
  opacity: 0.28;
  cursor: default;
}

.icon-btn.danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-danger) 12%, transparent);
  color: var(--color-danger);
}

.icon-btn svg {
  width: 15px;
  height: 15px;
}

.group-check {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.group-check input,
.select-all input {
  width: 16px;
  height: 16px;
  margin: 0;
  flex-shrink: 0;
  accent-color: var(--color-primary);
  cursor: pointer;
}

.empty-hint {
  margin: 0;
  padding: var(--space-8) 0;
  text-align: center;
  color: var(--color-text-tertiary);
  font-size: var(--text-sm);
}

/* ─── 底部批量操作条 ─── */
.modal-footer {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-5);
  border-top: 1px solid var(--color-border-light);
}

.select-all {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-text-secondary);
  cursor: pointer;
  user-select: none;
  transition: color 0.18s var(--ease-out);
}

.select-all:hover {
  color: var(--color-text);
}

.selection-count {
  flex: 1;
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
  /* 数字用等宽字形, 勾选时计数不会左右跳动。 */
  font-variant-numeric: tabular-nums;
}

.danger-btn {
  flex-shrink: 0;
  border-radius: var(--radius-md);
  border: 1px solid color-mix(in srgb, var(--color-danger) 32%, transparent);
  padding: 7px var(--space-4);
  background: color-mix(in srgb, var(--color-danger) 9%, transparent);
  color: var(--color-danger);
  font-size: var(--text-sm);
  font-weight: 500;
  transition:
    background-color 0.18s var(--ease-out),
    border-color 0.18s var(--ease-out),
    color 0.18s var(--ease-out),
    transform 0.12s var(--ease-out);
}

.danger-btn:hover:not(:disabled) {
  background: var(--color-danger);
  border-color: var(--color-danger);
  color: var(--color-text-inverse);
}

.danger-btn:active:not(:disabled) {
  transform: translateY(1px);
}

/* 没有选中任何分组时, 按钮退成中性灰 —— 禁用状态不该用醒目的红色描边。 */
.danger-btn:disabled {
  border-color: var(--color-border);
  background: transparent;
  color: var(--color-text-tertiary);
  opacity: 0.7;
}
</style>
