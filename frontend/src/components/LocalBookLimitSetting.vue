<script setup lang="ts">
// 本地书籍导入大小限制。
//
// 这三项以前是后端常量 TXT 50MB / EPUB 80MB / PDF 100MB。现在由后端持久化到
// 数据目录的 local-book-limits.json，保存后下一次导入立即生效（无需重启）。
// 改动只在点击「保存」时提交：三个值是一组配置，边输边存会让用户看到半成品
// 状态，也容易把还没输完的空值写进去。

import { computed, onMounted, reactive, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import {
  localBookLimitError,
  localBookLimitValuesEqual,
  type LocalBookLimitValues,
} from '../utils/localBookLimits'

interface LocalBookLimitStatus {
  limits: LocalBookLimitValues
  defaults: LocalBookLimitValues
  minMb: number
  maxMb: number
}

const status = ref<LocalBookLimitStatus | null>(null)
const draft = reactive<LocalBookLimitValues>({ txtMb: 50, epubMb: 80, pdfMb: 100 })
const loading = ref(true)
const saving = ref(false)
const errorMessage = ref('')
const savedMessage = ref('')

const busy = computed(() => loading.value || saving.value)
const minMb = computed(() => status.value?.minMb ?? 1)
const maxMb = computed(() => status.value?.maxMb ?? 1024)
const dirty = computed(() => (
  Boolean(status.value) && !localBookLimitValuesEqual(draft, status.value!.limits)
))
const canRestoreDefaults = computed(() => (
  Boolean(status.value) && !localBookLimitValuesEqual(draft, status.value!.defaults)
))

function applyStatus(next: LocalBookLimitStatus) {
  status.value = next
  Object.assign(draft, next.limits)
}

function clearMessages() {
  savedMessage.value = ''
  errorMessage.value = ''
}

async function refresh() {
  loading.value = true
  errorMessage.value = ''
  try {
    applyStatus(await invoke<LocalBookLimitStatus>('get_local_book_limit_settings'))
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function commit(values: LocalBookLimitValues) {
  const error = localBookLimitError(values, minMb.value, maxMb.value)
  if (error) {
    errorMessage.value = error
    return
  }
  saving.value = true
  errorMessage.value = ''
  savedMessage.value = ''
  try {
    const next = await invoke<LocalBookLimitStatus>('apply_local_book_limit_settings', {
      settings: { ...values },
    })
    applyStatus(next)
    savedMessage.value = '已保存，后续导入立即生效'
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}

async function save() {
  await commit({ ...draft })
}

async function restoreDefaults() {
  if (!status.value) return
  await commit({ ...status.value.defaults })
}

onMounted(refresh)
</script>

<template>
  <div class="local-book-limits">
    <p class="desc">
      设置 TXT、EPUB、PDF 单个文件的上限。保存后对桌面端导入与 Web 访问的上传都生效；
      解压后的体积限制与图片、字体等其它文件类型不受这里影响。
    </p>

    <template v-if="status">
      <div class="limits-grid">
        <label class="limit-field">
          <span class="limit-label">TXT</span>
          <span class="limit-input-wrap">
            <input
              v-model.number="draft.txtMb"
              class="limit-input"
              type="number"
              :min="minMb"
              :max="maxMb"
              step="1"
              :disabled="busy"
              aria-label="TXT 单文件上限（MB）"
              @input="clearMessages"
              @keydown.enter.prevent="save"
            >
            <span class="limit-unit">MB</span>
          </span>
        </label>

        <label class="limit-field">
          <span class="limit-label">EPUB</span>
          <span class="limit-input-wrap">
            <input
              v-model.number="draft.epubMb"
              class="limit-input"
              type="number"
              :min="minMb"
              :max="maxMb"
              step="1"
              :disabled="busy"
              aria-label="EPUB 单文件上限（MB）"
              @input="clearMessages"
              @keydown.enter.prevent="save"
            >
            <span class="limit-unit">MB</span>
          </span>
        </label>

        <label class="limit-field">
          <span class="limit-label">PDF</span>
          <span class="limit-input-wrap">
            <input
              v-model.number="draft.pdfMb"
              class="limit-input"
              type="number"
              :min="minMb"
              :max="maxMb"
              step="1"
              :disabled="busy"
              aria-label="PDF 单文件上限（MB）"
              @input="clearMessages"
              @keydown.enter.prevent="save"
            >
            <span class="limit-unit">MB</span>
          </span>
        </label>
      </div>

      <div class="limit-actions">
        <button class="action-btn primary" type="button" :disabled="busy || !dirty" @click="save">
          {{ saving ? '保存中…' : '保存' }}
        </button>
        <button
          class="action-btn"
          type="button"
          :disabled="busy || !canRestoreDefaults"
          @click="restoreDefaults"
        >
          恢复默认
        </button>
        <span v-if="savedMessage" class="saved">{{ savedMessage }}</span>
      </div>

      <p v-if="errorMessage" class="hint error">{{ errorMessage }}</p>
      <p v-else class="hint">
        默认 50 / 80 / 100 MB，可设置范围 {{ minMb }}–{{ maxMb }} MB。
      </p>
    </template>

    <p v-else-if="loading" class="hint">正在读取设置…</p>
    <p v-else-if="errorMessage" class="hint error">{{ errorMessage }}</p>
  </div>
</template>

<style scoped>
/* 只写本卡片独有的部分，共享按钮/状态样式见 styles/global.css。 */
.local-book-limits {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  background: var(--color-bg);
}

.desc {
  margin: 0;
  font-size: var(--text-xs);
  line-height: 1.6;
  color: var(--color-text-secondary);
}

.limits-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-3);
}

.limit-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.limit-label {
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
}

.limit-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.limit-input {
  width: 100%;
  min-height: 38px;
  padding: 0 34px 0 var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-elevated);
  color: var(--color-text);
  font-size: var(--text-sm);
}

.limit-input:focus {
  outline: none;
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-primary) 15%, transparent);
}

.limit-input:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.limit-unit {
  position: absolute;
  right: var(--space-3);
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
  pointer-events: none;
}

.limit-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.saved {
  font-size: var(--text-xs);
  color: var(--color-primary);
}

.hint.error {
  color: var(--color-danger);
}
</style>
