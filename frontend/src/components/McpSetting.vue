<script setup lang="ts">
// 书源调试（MCP）设置卡片。改动即生效，没有保存按钮；端口只在失焦/回车时提交
// （边输边重启监听会依次撞上 1、11、112…）。比 Web 访问多一个要能一键拿走的端点
// 地址。没有鉴权，所以不再展示密钥。

import { computed, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'

interface McpStatus {
  enabled: boolean
  running: boolean
  port: number
  endpoint: string | null
  tools: string[]
  error: string | null
}

const status = ref<McpStatus | null>(null)
const loading = ref(true)
const applying = ref(false)
const errorMessage = ref('')
const copied = ref('')

const enabledDraft = ref(false)
const portDraft = ref(1123)

const busy = computed(() => loading.value || applying.value)

const statusText = computed(() => {
  if (!status.value) return '正在读取状态'
  if (status.value.error) return status.value.error
  if (!status.value.enabled) return '未启用'
  if (!status.value.running) return '已启用，但未在监听'
  return '仅本机可访问'
})

const statusTone = computed<'accent' | 'muted' | 'danger'>(() => {
  if (!status.value) return 'muted'
  if (status.value.error) return 'danger'
  return status.value.running ? 'accent' : 'muted'
})

function portOk(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

function applyStatus(next: McpStatus) {
  status.value = next
  enabledDraft.value = next.enabled
  portDraft.value = next.port
}

async function refresh() {
  loading.value = true
  errorMessage.value = ''
  try {
    applyStatus(await invoke<McpStatus>('get_mcp_status'))
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

// 应用期间用户还可能再点开关：记住"又改过"，当前这轮结束后补一次。
let queued = false

async function commit(): Promise<void> {
  if (applying.value) {
    queued = true
    return
  }
  applying.value = true
  errorMessage.value = ''
  try {
    do {
      queued = false
      const next = await invoke<McpStatus>('apply_mcp_settings', {
        settings: {
          enabled: enabledDraft.value,
          port: portDraft.value,
        },
      })
      applyStatus(next)
      if (next.error) errorMessage.value = next.error
    } while (queued)
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
    try {
      applyStatus(await invoke<McpStatus>('get_mcp_status'))
    } catch {
      // 连状态都读不到时保留草稿，让用户能看到自己填的内容。
    }
  } finally {
    applying.value = false
  }
}

async function toggleEnabled() {
  if (busy.value) return
  enabledDraft.value = !enabledDraft.value
  await commit()
}

async function commitPort() {
  if (!portOk(portDraft.value)) {
    portDraft.value = status.value?.port ?? 1123
    errorMessage.value = '端口需为 1–65535 之间的整数'
    return
  }
  if (status.value && portDraft.value === status.value.port) return
  errorMessage.value = ''
  await commit()
}

async function copy(kind: 'endpoint', value: string | null | undefined) {
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
    copied.value = kind
    window.setTimeout(() => {
      if (copied.value === kind) copied.value = ''
    }, 1500)
  } catch {
    // 剪贴板被拒时静默：内容本来就显示在界面上，可以手抄。
  }
}

onMounted(refresh)
</script>

<template>
  <div class="mcp-access">
    <div v-if="applying" class="mcp-access-head">
      <span class="applying">应用中…</span>
    </div>

    <div class="setting-switch-row">
      <div class="setting-switch-copy">
        <span>启用 MCP 服务</span>
        <small>让 Agent 直接读取、调试书源；写回改动需二次确认</small>
      </div>
      <button
        class="switch-control"
        :class="{ on: enabledDraft }"
        type="button"
        role="switch"
        :aria-checked="enabledDraft"
        aria-label="启用 MCP 服务"
        :disabled="busy"
        @click="toggleEnabled"
      >
        <span></span>
      </button>
    </div>

    <template v-if="enabledDraft">
      <label class="field">
        <span class="field-label">端口</span>
        <input
          v-model.number="portDraft"
          type="number"
          min="1"
          max="65535"
          :disabled="busy"
          @blur="commitPort"
          @keydown.enter.prevent="commitPort"
        />
      </label>

      <div class="status-card" :class="statusTone">
        <span>{{ statusText }}</span>
        <template v-if="status?.running">
          <small class="value-row">
            <span class="value-label">端点</span>
            <code>{{ status.endpoint }}</code>
            <button class="copy-btn" type="button" @click="copy('endpoint', status?.endpoint)">
              {{ copied === 'endpoint' ? '已复制' : '复制' }}
            </button>
          </small>
          <small class="tools-row">已注册：{{ status.tools.join(' · ') }}</small>
        </template>
        <small v-else-if="status?.endpoint">等待监听</small>
      </div>

      <p v-if="errorMessage" class="hint error">{{ errorMessage }}</p>
    </template>

    <div v-else class="status-card" :class="statusTone">
      <span>{{ applying ? '正在应用…' : statusText }}</span>
      <small>改动会立即生效，无需保存</small>
    </div>
  </div>
</template>

<style scoped>
/* 只写本卡片独有的部分，共享控件（开关/状态卡/按钮）见 styles/global.css。 */

.mcp-access {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  background: var(--color-bg);
}

.mcp-access-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.applying {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
  animation: applying-pulse 1.2s ease-in-out infinite;
}

@keyframes applying-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .applying { animation: none; opacity: 0.75; }
}

.field {
  display: grid;
  gap: 6px;
  min-width: 0;
  max-width: 140px;
}

.field-label {
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
}

.field input {
  width: 100%;
  min-height: 38px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-elevated);
  color: var(--color-text);
  font-size: var(--text-sm);
}

.field input:focus {
  outline: none;
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-primary) 15%, transparent);
}

.field input:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.hint {
  margin: 0;
  font-size: var(--text-xs);
  line-height: 1.6;
  color: var(--color-text-secondary);
}

.hint code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--text-xs);
  background: var(--color-bg-sunken);
  padding: 1px 4px;
  border-radius: var(--radius-sm);
}

.hint.error {
  color: var(--color-danger);
}

/* 端点要能一整条读出来，但不能把卡片撑破。 */
.value-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.value-label {
  color: var(--color-text-tertiary);
}

.value-row code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
  background: var(--color-bg-sunken);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  word-break: break-all;
}

.tools-row {
  color: var(--color-text-tertiary);
  line-height: 1.6;
}

.copy-btn {
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-primary);
  font-size: var(--text-xs);
  cursor: pointer;
}

.copy-btn:hover {
  text-decoration: underline;
}

.status-card.danger span {
  color: var(--color-danger);
}
</style>
