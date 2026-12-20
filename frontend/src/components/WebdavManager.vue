<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="modelValue" class="modal-overlay" @click="close"></div>
    </Transition>
    <Transition name="scale">
      <div v-if="modelValue" class="modal-container" @click.self="close">
        <section class="webdav-modal">
          <header class="modal-header">
            <div>
              <h2>备份与恢复</h2>
              <p class="subtitle">手动管理本地备份，并与 Legado 兼容的 WebDAV 备份</p>
            </div>
            <button class="icon-btn" @click="close" aria-label="关闭">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </header>

          <nav class="backup-tabs" aria-label="备份类型">
            <button
              type="button"
              :class="{ active: activeBackupTab === 'local' }"
              @click="activeBackupTab = 'local'"
            >本地备份</button>
            <button
              type="button"
              :class="{ active: activeBackupTab === 'webdav' }"
              @click="activeBackupTab = 'webdav'"
            >WebDAV 网盘备份</button>
          </nav>

          <div v-if="!webdavAvailable" class="notice warning">
            <strong>{{ unavailableTitle }}</strong>
            <span>{{ unavailableMessage }}</span>
          </div>

          <template v-else>
            <div v-show="activeBackupTab === 'webdav'" class="backup-tab-content remote-tab-content">
            <section class="remote-backup-panel">
              <div class="panel-heading">
                <div>
                  <h3>WebDAV 网盘备份</h3>
                  <p>备份文件保存到配置目录根下，手机端可直接恢复。不会自动上传或恢复。</p>
                </div>
                <div class="panel-heading-actions">
                  <button class="action-btn" :disabled="remoteWorking" @click="testRemote">
                    {{ remoteWorking && remoteAction === 'test' ? '测试中...' : '测试连接' }}
                  </button>
                  <template v-if="isTauriRuntime()">
                    <button class="action-btn" type="button" @click="usageOpen = true">本月用量</button>
                    <WebdavUsageDialog
                      v-model:open="usageOpen"
                      :config="usageConfig"
                      :entries="remoteBackups"
                      :loading="remoteLoading"
                      :listed-at="listedAt"
                      :list-failed="listFailed"
                    />
                  </template>
                </div>
              </div>
              <div class="remote-config-grid">
                <input v-model.trim="remoteDraft.url" type="url" autocomplete="url" placeholder="WebDAV 服务地址">
                <input v-model.trim="remoteDraft.account" type="text" autocomplete="username" placeholder="账号">
                <input v-model="remoteDraft.password" type="password" autocomplete="current-password" placeholder="应用密码">
                <input v-model.trim="remoteDraft.directory" type="text" placeholder="子目录（默认 legado）">
              </div>
              <div class="remote-actions">
                <button class="action-btn primary" :disabled="remoteWorking" @click="saveRemoteConfig">
                  保存配置
                </button>
                <button class="action-btn" :disabled="remoteWorking || !remoteConfigured" @click="uploadRemoteBackup">
                  {{ remoteWorking && remoteAction === 'upload' ? '上传中...' : '备份到网盘' }}
                </button>
                <button class="action-btn" :disabled="remoteWorking || !remoteConfigured" @click="loadRemoteBackups">
                  刷新网盘备份
                </button>
              </div>
              <div class="sync-progress-toggle">
                <div class="setting-switch-copy">
                  <span>同步阅读进度</span>
                  <small>{{ appStore.legadoSyncEnabled ? '进入和退出阅读页时与手机端同步' : '已关闭手机端阅读进度同步' }}</small>
                </div>
                <button
                  class="switch-control"
                  :class="{ on: appStore.legadoSyncEnabled }"
                  type="button"
                  role="switch"
                  :aria-checked="appStore.legadoSyncEnabled"
                  aria-label="同步阅读进度"
                  @click="appStore.setLegadoSyncEnabled(!appStore.legadoSyncEnabled)"
                ><span></span></button>
              </div>
              <div class="sync-progress-toggle prompt-toggle">
                <div class="setting-switch-copy">
                  <span>同步前询问</span>
                  <small>{{ appStore.legadoSyncPrompt ? '云端进度超过当前进度时先询问是否同步' : '直接采用云端进度，不询问' }}</small>
                </div>
                <button
                  class="switch-control"
                  :class="{ on: appStore.legadoSyncPrompt }"
                  type="button"
                  role="switch"
                  :aria-checked="appStore.legadoSyncPrompt"
                  aria-label="同步前询问"
                  :disabled="!appStore.legadoSyncEnabled"
                  @click="appStore.setLegadoSyncPrompt(!appStore.legadoSyncPrompt)"
                ><span></span></button>
              </div>
              <div v-if="remoteError" class="notice error remote-error">{{ remoteError }}</div>
              <div v-if="remoteLoading" class="empty-state compact-empty">正在读取网盘备份...</div>
              <div v-else-if="listedAt && remoteBackups.length === 0" class="empty-state compact-empty">网盘中暂无备份文件</div>
              <div v-else-if="remoteBackups.length" class="remote-backup-list">
                <div v-for="entry in remoteBackups" :key="entry.name" class="remote-backup-row">
                  <div class="remote-backup-info">
                    <strong>{{ entry.name }}</strong>
                    <small>{{ knownSize(entry) ? formatSize(entry.size) : '大小未知' }} · {{ formatDate(entry.lastModified) }}</small>
                  </div>
                  <div class="file-actions">
                    <button class="mini-btn" :disabled="remoteWorking" @click="restoreRemoteBackup(entry)">恢复</button>
                    <button class="mini-btn" :disabled="remoteWorking" @click="downloadRemoteBackup(entry)">下载</button>
                    <button class="mini-btn danger" :disabled="remoteWorking" @click="deleteRemoteBackup(entry)">删除</button>
                  </div>
                </div>
              </div>
            </section>
            </div>

            <div v-show="activeBackupTab === 'local'" class="backup-tab-content local-tab-content">
            <div class="backup-location">
              <span class="backup-location-label">备份目录</span>
              <code class="backup-location-path">{{ backupPath || '加载中...' }}</code>
              <button class="action-btn" :disabled="!backupPath" @click="openFolder">
                在文件夹中打开
              </button>
            </div>

            <div class="toolbar">
              <div class="toolbar-left">
                <button class="action-btn primary" :disabled="working" @click="createBackup">
                  备份当前数据
                </button>
                <button class="action-btn" :disabled="working || loading" @click="loadFiles(currentPath)">
                  刷新列表
                </button>
                <button class="action-btn" :disabled="working" @click="triggerUpload">
                  上传文件
                </button>
                <input
                  ref="fileInputRef"
                  type="file"
                  multiple
                  accept=".json,.zip,application/json,application/zip"
                  class="hidden-input"
                  @change="handleUpload"
                />
              </div>
              <button
                class="action-btn danger"
                :disabled="working || selectedPaths.length === 0"
                @click="removeSelected"
              >
                删除选中项
              </button>
            </div>

            <div class="path-bar">
              <span class="path-label">当前目录</span>
              <code>{{ currentPath }}</code>
            </div>

            <div v-if="errorMessage" class="notice error">
              <strong>加载失败</strong>
              <span>{{ errorMessage }}</span>
            </div>

            <div class="file-list">
              <div v-if="loading" class="empty-state">正在加载文件列表...</div>
              <div v-else-if="entries.length === 0" class="empty-state">当前目录为空</div>
              <div v-else v-for="entry in entries" :key="entry.path" class="file-row">
                <label class="file-check" v-if="!entry.toParent">
                  <input
                    type="checkbox"
                    :checked="selectedPaths.includes(entry.path)"
                    @change="toggleSelection(entry.path)"
                  />
                </label>
                <span v-else class="file-check placeholder"></span>

                <button
                  class="file-main"
                  :class="{ directory: entry.isDirectory }"
                  @click="openEntry(entry)"
                >
                  <span class="file-icon">{{ entry.isDirectory ? '📁' : '📄' }}</span>
                  <span class="file-name">{{ entry.name }}</span>
                </button>

                <span class="file-meta">{{ entry.isDirectory ? '目录' : formatSize(entry.size) }}</span>
                <span class="file-meta">{{ formatDate(entry.lastModified) }}</span>

                <div class="file-actions">
                  <button
                    v-if="!entry.isDirectory && isBackupFile(entry.name)"
                    class="mini-btn"
                    :disabled="working"
                    @click="restoreBackup(entry)"
                  >
                    恢复
                  </button>
                  <button
                    v-if="!entry.isDirectory"
                    class="mini-btn"
                    :disabled="working"
                    @click="downloadEntry(entry)"
                  >
                    下载
                  </button>
                  <button
                    v-if="!entry.toParent"
                    class="mini-btn danger"
                    :disabled="working"
                    @click="removeEntry(entry)"
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
            </div>
          </template>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { isTauriRuntime } from '../api/transport'
import WebdavUsageDialog from './WebdavUsageDialog.vue'
import { formatSize, knownSize } from '../utils/webdavUsage'
import { useAppStore } from '../stores/app'
import { toError } from '../api/invoke'
import {
  createWebdavBackupArchive,
  deleteWebdavFile,
  deleteWebdavFileList,
  getWebdavBackupArchive,
  getWebdavFileList,
  getWebdavFileText,
  getWebdavHome,
  openWebdavFolder,
  testLegadoWebdav,
  listLegadoWebdavBackups,
  uploadLegadoWebdavBackup,
  saveLegadoWebdavBackupAs,
  getLegadoWebdavBackupArchive,
  deleteLegadoWebdavBackup,
  saveWebdavFileAs,
  type LegadoWebdavBackupEntry,
  type LegadoWebdavConfig,
  type WebdavFileEntry,
  uploadFilesToWebdav,
} from '../api/webdav'
import {
  createCompatibleBackupArchiveFiles,
  parseCompatibleBackupArchive,
  createWebdavBackupPayload,
  parseWebdavBackup,
  restoreWebdavBackup,
  type RestorePhase,
  type RestoreReport,
  type SkippedEntryReport,
} from '../utils/webdavBackup'

type EntryRow = WebdavFileEntry & { toParent?: boolean }

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const appStore = useAppStore()
const fileInputRef = ref<HTMLInputElement | null>(null)
const activeBackupTab = ref<'local' | 'webdav'>('local')
const currentPath = ref('/')
const entries = ref<EntryRow[]>([])
const selectedPaths = ref<string[]>([])
const loading = ref(false)
const working = ref(false)
const errorMessage = ref('')
const backupPath = ref('')
const remoteDraft = ref<LegadoWebdavConfig>({ ...appStore.legadoWebdavConfig })
const remoteBackups = ref<LegadoWebdavBackupEntry[]>([])
const remoteLoading = ref(false)
const listedAt = ref<Date | null>(null)
const listFailed = ref(false)
let listRevision = 0
const remoteWorking = ref(false)
const remoteAction = ref<'test' | 'upload' | 'restore' | 'download' | 'delete' | ''>('')
const remoteError = ref('')
const usageOpen = ref(false)
const remoteConfigured = computed(() => Boolean(
  remoteDraft.value.url.trim() && remoteDraft.value.account.trim() && remoteDraft.value.password,
))

const usageConfig = computed(() => {
  const { url, account, directory } = remoteDraft.value
  return url.trim() && account.trim() ? { url, account, directory } : null
})

// Single-user desktop: WebDAV backup is always available.
const webdavAvailable = computed(() => true)

const unavailableTitle = computed(() => '')

const unavailableMessage = computed(() => '')

// 每次编辑都使旧请求失效，包括切换后又切回原账号的情况。
watch([remoteDraft, () => props.modelValue], () => {
  listRevision++
  remoteBackups.value = []
  listedAt.value = null
  listFailed.value = false
  remoteLoading.value = false
  remoteError.value = ''
}, { deep: true, flush: 'sync' })

watch(
  () => props.modelValue,
  (visible) => {
    if (visible && webdavAvailable.value) {
      remoteDraft.value = { ...appStore.legadoWebdavConfig }
      void loadFiles(currentPath.value)
      getWebdavHome()
        .then((home) => { backupPath.value = home.path })
        .catch(() => { backupPath.value = '' })
      if (remoteConfigured.value) void loadRemoteBackups()
    }
    if (!visible) {
      usageOpen.value = false
      errorMessage.value = ''
      selectedPaths.value = []
    }
  },
  { immediate: true },
)

function close() {
  emit('update:modelValue', false)
}

async function openFolder() {
  try {
    await openWebdavFolder()
  } catch (error) {
    appStore.showToast(errorMessageOf(error, '打开文件夹失败'), 'error')
  }
}

function isBackupFile(name: string) {
  const lowerName = name.toLowerCase()
  return lowerName.endsWith('.json') || lowerName.endsWith('.zip')
}

function saveRemoteConfig() {
  appStore.setLegadoWebdavConfig({ ...remoteDraft.value, directory: remoteDraft.value.directory?.trim() || 'legado' })
  appStore.showToast('WebDAV 配置已保存', 'success')
  remoteError.value = ''
}

async function testRemote() {
  remoteWorking.value = true
  remoteAction.value = 'test'
  remoteError.value = ''
  try {
    await testLegadoWebdav(remoteDraft.value)
    saveRemoteConfig()
    appStore.showToast('WebDAV 连接成功', 'success')
    await loadRemoteBackups()
  } catch (error) {
    remoteError.value = errorMessageOf(error, '连接失败')
  } finally {
    remoteWorking.value = false
    remoteAction.value = ''
  }
}

async function loadRemoteBackups() {
  if (!remoteConfigured.value) return
  const revision = ++listRevision
  remoteLoading.value = true
  remoteError.value = ''
  listFailed.value = false
  try {
    const entries = await listLegadoWebdavBackups({ ...remoteDraft.value })
    if (revision !== listRevision) return
    remoteBackups.value = entries
    listedAt.value = new Date()
  } catch {
    if (revision !== listRevision) return
    remoteBackups.value = []
    listedAt.value = null
    listFailed.value = true
    remoteError.value = '读取网盘备份失败，请检查配置和网络后重试'
  } finally {
    if (revision === listRevision) remoteLoading.value = false
  }
}

async function uploadRemoteBackup() {
  remoteWorking.value = true
  remoteAction.value = 'upload'
  try {
    saveRemoteConfig()
    const payload = await createWebdavBackupPayload()
    await uploadLegadoWebdavBackup(remoteDraft.value, buildBackupFilename(), createCompatibleBackupArchiveFiles(payload))
    const skipped = payload.skippedLocalBooks?.length || 0
    appStore.showToast(
      skipped
        ? `备份已上传到 WebDAV（${skipped} 本本地书不含正文，换机后需重新导入）`
        : '备份已上传到 WebDAV',
      skipped ? 'warning' : 'success',
    )
    await loadRemoteBackups()
  } catch (error) {
    remoteError.value = errorMessageOf(error, '上传备份失败')
  } finally {
    remoteWorking.value = false
    remoteAction.value = ''
  }
}

async function downloadRemoteBackup(entry: LegadoWebdavBackupEntry) {
  remoteWorking.value = true
  remoteAction.value = 'download'
  try {
    const result = await saveLegadoWebdavBackupAs(remoteDraft.value, entry.name)
    if (result.saved) {
      appStore.showToast(`备份已保存到 ${result.path || '所选位置'}`, 'success')
    }
  } catch (error) {
    remoteError.value = errorMessageOf(error, '下载备份失败')
  } finally {
    remoteWorking.value = false
    remoteAction.value = ''
  }
}

async function restoreRemoteBackup(entry: LegadoWebdavBackupEntry) {
  const ok = await appStore.confirmDialog(`确定从 ${entry.name} 恢复数据吗？这会覆盖当前数据。`, { title: '恢复数据', danger: true })
  if (!ok) return
  remoteWorking.value = true
  remoteAction.value = 'restore'
  // 解析阶段失败时尚未触碰任何现有数据; 进入 clear 阶段就开始删旧数据了。
  // 用阶段标记而不是单个布尔量 —— 清理阶段还一个字都没写入, 不该报"已开始写入"。
  let phase: RestorePhase | null = null
  try {
    const contents = await getLegadoWebdavBackupArchive(remoteDraft.value, entry.name)
    const result = parseCompatibleBackupArchive(contents)
    const warning = clearAllWarning(result.skipped)
    if (warning && !(await appStore.confirmDialog(warning, { title: '数据将被清空', danger: true }))) {
      return
    }
    const restored = await restoreWebdavBackup(result.payload, { onPhase: (p) => { phase = p } })
    const skipMessage = formatSkipReport(result.skipped, result.skippedLocalBooks)
      + formatRestoreReport(restored)
    appStore.showToast(
      `恢复完成${skipMessage}，正在刷新页面`,
      result.skipped.length ? 'warning' : 'success',
    )
    window.setTimeout(() => window.location.reload(), 800)
  } catch (error) {
    remoteError.value = restoreErrorMessage(error, phase)
  } finally {
    remoteWorking.value = false
    remoteAction.value = ''
  }
}

async function deleteRemoteBackup(entry: LegadoWebdavBackupEntry) {
  const ok = await appStore.confirmDialog(`确定删除 ${entry.name} 吗？`, { title: '删除备份', danger: true })
  if (!ok) return
  remoteWorking.value = true
  remoteAction.value = 'delete'
  try {
    await deleteLegadoWebdavBackup(remoteDraft.value, entry.name)
    appStore.showToast('远端备份已删除', 'success')
    await loadRemoteBackups()
  } catch (error) {
    remoteError.value = errorMessageOf(error, '删除备份失败')
  } finally {
    remoteWorking.value = false
    remoteAction.value = ''
  }
}

/**
 * 一类数据在备份里全部无效时, 恢复会清空它且不写回。这是不可逆的, 必须在
 * 动手前让用户确认, 而不是恢复完再告知。
 */
function clearAllWarning(skipped: SkippedEntryReport[]) {
  const files = skipped.filter((entry) => entry.allSkipped).map((entry) => entry.file)
  if (!files.length) return null
  return `备份中这些文件的条目全部无效：${files.join('、')}。继续恢复会清空当前的对应数据（不可撤销），确定继续吗？`
}

/** 汇总恢复时被跳过的条目, 生成 attach 到成功提示后的说明。 */
function formatSkipReport(skipped: SkippedEntryReport[], skippedLocalBooks: number) {
  const parts: string[] = []
  for (const report of skipped) {
    const samples = report.samples.length ? `（如：${report.samples.join('、')}）` : ''
    parts.push(`${report.count} 条无效 ${report.file}${samples}`)
  }
  if (skippedLocalBooks > 0) {
    parts.push(`${skippedLocalBooks} 本仅含安卓路径的本地书籍`)
  }
  return parts.length ? `，已跳过 ${parts.join('、')}` : ''
}

/** 恢复时本地书的处理结果：正文不在备份中而未写回的数量，以及被移除的失效条目。 */
function formatRestoreReport(report: RestoreReport) {
  const parts: string[] = []
  if (report.skippedLocalBooks > 0) {
    parts.push(`${report.skippedLocalBooks} 本本地书正文不在备份中，未写回书架`)
  }
  if (report.removedLocalBooks.length > 0) {
    parts.push(`已移除 ${report.removedLocalBooks.length} 本失效本地书`)
  }
  return parts.length ? `，${parts.join('；')}` : ''
}

/**
 * 取错误文案。统一走 `toError`：Tauri command 失败时 reject 的是**字符串**
 * （Rust `AppError` 序列化成消息串），直接读 `.message` 永远是 `undefined`，
 * 于是界面只剩兜底文案，用户看不到「备份条目 reader-rust.json 超过 64 MB」
 * 这类真正的原因。
 */
function errorMessageOf(error: unknown, fallback: string) {
  return toError(error, fallback).message
}

/**
 * 恢复失败时的提示。按**阶段**给不同文案:
 * - write: 已写了一半, 现有数据可能被部分覆盖, 必须明确告知(否则用户以为什么都没发生)。
 * - clear: 旧数据已被删但尚未写入任何东西 —— 同样是不完整状态, 但它不是"写入失败",
 *   说成"已开始写入"会让用户误判问题性质。
 * - null (解析/下载阶段): 还没碰过任何数据, 原样报错即可。
 */
function restoreErrorMessage(error: unknown, phase: RestorePhase | null) {
  const message = errorMessageOf(error, '恢复失败')
  if (phase === 'write') {
    return `${message}（写入过程中断，当前数据可能不完整，请重新恢复）`
  }
  if (phase === 'clear') {
    return `${message}（旧数据已清除但新数据尚未写入，请重新恢复）`
  }
  return message
}

function formatDate(timestamp: number) {
  if (!timestamp) return '-'
  return new Date(timestamp).toLocaleString()
}

function toParentPath(path: string) {
  if (path === '/' || !path) return '/'
  const parts = path.split('/').filter(Boolean)
  parts.pop()
  return parts.length ? `/${parts.join('/')}` : '/'
}

function toggleSelection(path: string) {
  if (selectedPaths.value.includes(path)) {
    selectedPaths.value = selectedPaths.value.filter((item) => item !== path)
  } else {
    selectedPaths.value = selectedPaths.value.concat(path)
  }
}

async function loadFiles(path = '/') {
  loading.value = true
  errorMessage.value = ''
  try {
    const list = await getWebdavFileList(path)
    currentPath.value = path
    selectedPaths.value = []
    const rows: EntryRow[] = path !== '/'
      ? [{
          name: '..',
          size: 0,
          path: toParentPath(path),
          lastModified: 0,
          isDirectory: true,
          toParent: true,
        }]
      : []
    rows.push(...list.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
      return a.name.localeCompare(b.name)
    }))
    entries.value = rows
  } catch (error) {
    errorMessage.value = errorMessageOf(error, '无法读取本地备份文件列表')
    entries.value = []
  } finally {
    loading.value = false
  }
}

function openEntry(entry: EntryRow) {
  if (entry.isDirectory) {
    void loadFiles(entry.path)
  }
}

function triggerUpload() {
  fileInputRef.value?.click()
}

async function handleUpload(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  if (!files.length) return
  working.value = true
  try {
    await uploadFilesToWebdav(
      files.map((file) => ({ file, name: file.name })),
      currentPath.value,
    )
    appStore.showToast('文件已上传到本地', 'success')
    await loadFiles(currentPath.value)
  } catch (error) {
    appStore.showToast(errorMessageOf(error, '上传失败'), 'error')
  } finally {
    working.value = false
    input.value = ''
  }
}

function buildBackupFilename() {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `backup${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-reader-desktop-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.zip`
}

async function createBackup() {
  working.value = true
  try {
    const payload = await createWebdavBackupPayload()
    await createWebdavBackupArchive(
      createCompatibleBackupArchiveFiles(payload),
      buildBackupFilename(),
      '/backups',
    )
    const skipped = payload.skippedLocalBooks?.length || 0
    appStore.showToast(
      skipped
        ? `备份已保存到 /backups（${skipped} 本本地书不含正文，换机后需重新导入）`
        : '备份已保存到 /backups',
      skipped ? 'warning' : 'success',
    )
    await loadFiles('/backups')
  } catch (error) {
    appStore.showToast(errorMessageOf(error, '备份失败'), 'error')
  } finally {
    working.value = false
  }
}

async function downloadEntry(entry: EntryRow) {
  working.value = true
  try {
    const result = await saveWebdavFileAs(entry.path)
    if (result.saved) {
      appStore.showToast(`备份已保存到 ${result.path || '所选位置'}`, 'success')
    }
  } catch (error) {
    appStore.showToast(errorMessageOf(error, '下载失败'), 'error')
  } finally {
    working.value = false
  }
}

async function removeEntry(entry: EntryRow) {
  const ok = await appStore.confirmDialog(`确定删除 ${entry.name} 吗？`, { title: '删除文件', danger: true })
  if (!ok) return
  working.value = true
  try {
    await deleteWebdavFile(entry.path)
    appStore.showToast('文件已删除', 'success')
    await loadFiles(currentPath.value)
  } catch (error) {
    appStore.showToast(errorMessageOf(error, '删除失败'), 'error')
  } finally {
    working.value = false
  }
}

async function removeSelected() {
  if (!selectedPaths.value.length) return
  const ok = await appStore.confirmDialog(`确定删除选中的 ${selectedPaths.value.length} 个项目吗？`, { title: '批量删除', danger: true })
  if (!ok) return
  working.value = true
  try {
    await deleteWebdavFileList(selectedPaths.value)
    appStore.showToast('选中文件已删除', 'success')
    await loadFiles(currentPath.value)
  } catch (error) {
    appStore.showToast(errorMessageOf(error, '批量删除失败'), 'error')
  } finally {
    working.value = false
  }
}

async function restoreBackup(entry: EntryRow) {
  const ok = await appStore.confirmDialog(`确定从 ${entry.name} 恢复数据吗？这会覆盖当前书架、书源、RSS、书签和净化规则。`, { title: '恢复数据', danger: true })
  if (!ok) {
    return
  }

  working.value = true
  // 同上: 用阶段标记区分「已删尚未写」与「写了一半」。
  let phase: RestorePhase | null = null
  try {
    const result = entry.name.toLowerCase().endsWith('.zip')
      ? parseCompatibleBackupArchive(await getWebdavBackupArchive(entry.path))
      : {
          payload: parseWebdavBackup(await getWebdavFileText(entry.path)),
          format: 'reader' as const,
          skippedLocalBooks: 0,
          skipped: [],
        }
    const warning = clearAllWarning(result.skipped)
    if (warning && !(await appStore.confirmDialog(warning, { title: '数据将被清空', danger: true }))) {
      working.value = false
      return
    }
    const restored = await restoreWebdavBackup(result.payload, { onPhase: (p) => { phase = p } })
    const skipMessage = formatSkipReport(result.skipped, result.skippedLocalBooks)
      + formatRestoreReport(restored)
    appStore.showToast(
      `恢复完成${skipMessage}，正在刷新页面`,
      result.skipped.length ? 'warning' : 'success',
    )
    window.setTimeout(() => {
      window.location.reload()
    }, 800)
  } catch (error) {
    appStore.showToast(restoreErrorMessage(error, phase), 'error')
    working.value = false
  }
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(6px);
  z-index: var(--z-overlay);
}

.modal-container {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
}

.webdav-modal {
  width: min(980px, 100%);
  max-height: min(88vh, 920px);
  background: var(--color-bg-elevated);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.backup-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  margin: var(--space-4) var(--space-6) 0;
  padding: 3px;
  border-radius: var(--radius-lg);
  background: var(--color-bg-sunken);
}

.backup-tabs button {
  min-height: 38px;
  border-radius: calc(var(--radius-lg) - 3px);
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
  font-weight: 600;
  transition: background var(--duration-fast), color var(--duration-fast), box-shadow var(--duration-fast), transform var(--duration-fast);
}

.backup-tabs button:hover:not(.active) {
  background: var(--color-bg-hover);
  color: var(--color-text);
}

.backup-tabs button:active {
  transform: scale(0.98);
}

.backup-tabs button.active {
  background: var(--color-bg-elevated);
  color: var(--color-text);
  box-shadow: var(--shadow-sm);
}

.backup-tab-content {
  flex: 1;
  min-height: 0;
}

.local-tab-content {
  display: flex;
  flex-direction: column;
}

.remote-tab-content {
  overflow-y: auto;
  padding-bottom: var(--space-6);
}

.remote-backup-panel {
  margin: var(--space-4) var(--space-6) 0;
  padding: var(--space-4);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  background: var(--color-bg-sunken);
}

.panel-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}

.panel-heading h3 {
  font-size: var(--text-md);
  font-weight: 700;
}

.panel-heading p {
  margin-top: 4px;
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
}

.panel-heading-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}

.remote-config-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
  margin-top: var(--space-3);
}

.remote-config-grid input {
  width: 100%;
  min-height: 36px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-md);
  background: var(--color-bg-elevated);
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
}

.remote-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-3);
}

.sync-progress-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-divider);
}

/* 从属于「同步阅读进度」的子开关：紧贴上一行，不再画分隔线。 */
.sync-progress-toggle.prompt-toggle {
  margin-top: var(--space-2);
  padding-top: 0;
  border-top: 0;
}

.sync-progress-toggle .setting-switch-copy {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.sync-progress-toggle .setting-switch-copy span {
  font-size: var(--text-sm);
  font-weight: 600;
}

.sync-progress-toggle .setting-switch-copy small {
  color: var(--color-text-tertiary);
  font-size: var(--text-xs);
  line-height: 1.4;
}

.sync-progress-toggle .switch-control {
  position: relative;
  flex: 0 0 auto;
  width: 42px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--color-border);
  cursor: pointer;
  transition: background 0.2s ease;
}

.sync-progress-toggle .switch-control span {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.24);
  transition: transform 0.2s ease;
}

/* 与 SettingsDrawer 的 .switch-control 统一: 淡主色轨道 + 主色圆点。
 * 这里原本是"橙底 + 白圆点", 底改淡后白圆点会消失, 所以圆点一并着色。 */
.sync-progress-toggle .switch-control.on {
  background: var(--color-primary-soft-bg);
  box-shadow: inset 0 0 0 1px var(--color-primary-soft-border);
}

.sync-progress-toggle .switch-control.on span {
  transform: translateX(18px);
  background: var(--color-primary-soft-text);
}

.sync-progress-toggle .switch-control:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.remote-backup-list {
  margin-top: var(--space-3);
  border-top: 1px solid var(--color-divider);
}

.remote-backup-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--color-divider);
}

.remote-backup-info {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.remote-backup-info strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
}

.remote-backup-info small {
  color: var(--color-text-tertiary);
  font-size: var(--text-xs);
}

.compact-empty {
  min-height: 80px;
}

.remote-error {
  margin: var(--space-3) 0 0;
}

.modal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-6);
  border-bottom: 1px solid var(--color-divider);
}

.modal-header h2 {
  font-size: var(--text-xl);
  font-weight: 700;
}

.subtitle {
  margin-top: var(--space-1);
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
}

.icon-btn,
.action-btn,
.mini-btn,
.file-main {
  border: none;
  background: none;
  font: inherit;
}

.icon-btn {
  width: 38px;
  height: 38px;
  border-radius: var(--radius-md);
  color: var(--color-text-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
}

.icon-btn:hover {
  background: var(--color-bg-hover);
}

.icon-btn svg {
  width: 18px;
  height: 18px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-4) var(--space-6);
  border-bottom: 1px solid var(--color-divider);
}

.toolbar-left {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.action-btn,
.mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-light);
  background: var(--color-bg-sunken);
  color: var(--color-text);
  transition: all var(--duration-fast);
}

.action-btn {
  min-height: 38px;
  padding: 0 var(--space-4);
  font-size: var(--text-sm);
  font-weight: 600;
}

.mini-btn {
  min-height: 30px;
  padding: 0 var(--space-3);
  font-size: var(--text-xs);
  font-weight: 600;
}

.action-btn.primary {
  background: var(--color-primary-soft-bg);
  border-color: var(--color-primary-soft-border);
  color: var(--color-primary-soft-text);
}

.action-btn:hover:not(:disabled),
.mini-btn:hover:not(:disabled) {
  background: var(--color-bg-hover);
  border-color: var(--color-border);
}

.action-btn.primary:hover:not(:disabled) {
  background: var(--color-primary-soft-bg-hover);
  border-color: var(--color-primary);
}

.action-btn:active:not(:disabled),
.mini-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.action-btn.danger,
.mini-btn.danger {
  color: var(--color-danger);
}

.action-btn:disabled,
.mini-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.path-bar,
.notice {
  margin: var(--space-4) var(--space-6) 0;
}

.backup-location {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin: var(--space-4) var(--space-6) 0;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  font-size: var(--text-sm);
}

.backup-location-label {
  flex-shrink: 0;
  color: var(--color-text-secondary);
}

.backup-location-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text);
}

.backup-location .action-btn {
  flex-shrink: 0;
  min-height: 30px;
  padding: 0 var(--space-3);
  font-size: var(--text-xs);
}

.path-bar {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
}

.path-bar code {
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-bg-sunken);
  color: var(--color-text);
}

.notice {
  display: grid;
  gap: 4px;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
}

.notice.warning {
  background: rgba(201, 127, 58, 0.12);
  border: 1px solid rgba(201, 127, 58, 0.18);
}

.notice.error {
  background: rgba(245, 34, 45, 0.08);
  border: 1px solid rgba(245, 34, 45, 0.14);
}

.file-list {
  flex: 1;
  overflow: auto;
  padding: var(--space-4) var(--space-6) var(--space-6);
}

.file-row {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr) 90px 180px auto;
  align-items: center;
  gap: var(--space-3);
  min-height: 56px;
  padding: 0 var(--space-3);
  border-bottom: 1px solid var(--color-divider);
}

.file-row:last-child {
  border-bottom: none;
}

.file-check {
  display: flex;
  align-items: center;
  justify-content: center;
}

.file-check.placeholder {
  width: 20px;
}

.file-main {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
  padding: 0;
  text-align: left;
  color: var(--color-text);
}

.file-main.directory .file-name {
  color: var(--color-primary);
}

.file-icon {
  font-size: 18px;
}

.file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-meta {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

.file-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

.empty-state {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 220px;
  color: var(--color-text-tertiary);
  font-size: var(--text-sm);
}

.hidden-input {
  display: none;
}

@media (max-width: 768px) {
  .modal-container {
    padding: var(--space-3);
  }

  .webdav-modal {
    max-height: 92vh;
  }

  .backup-tabs {
    margin-inline: var(--space-4);
  }

  .remote-config-grid {
    grid-template-columns: 1fr;
  }

  .remote-backup-row,
  .panel-heading {
    align-items: stretch;
    flex-direction: column;
  }

  .toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .toolbar-left {
    width: 100%;
  }

  .file-row {
    grid-template-columns: 28px minmax(0, 1fr);
    padding: var(--space-3);
  }

  .file-meta {
    display: none;
  }

  .file-actions {
    grid-column: 2;
    justify-content: flex-start;
    flex-wrap: wrap;
  }
}
</style>
