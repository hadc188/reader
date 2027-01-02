import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import { getBookSources } from '../api/source'
import type { BookSource } from '../types'

export const useSourceStore = defineStore('source', () => {
  const sources = shallowRef<BookSource[]>([])
  const loading = ref(false)
  const availabilityVersion = ref(0)
  let loadingTask: Promise<void> | null = null
  let requestId = 0
  let sourceStateSignature = ''

  /** 上次见到的书源清单签名（跨会话持久化）。
   *
   *  `availabilityVersion` 的口径是「这次 fetch 相比上次**本进程**看到的清单变了
   *  没有」，所以 `sourceStateSignature` 一直是内存变量。但候选缓存
   *  （`sourceCandidateCache`）是写进 localStorage 的，**跨会话存活** ——
   *  于是应用重启后基线为空，首次 fetch 只记录基线不判定变化，用户在上次会话
   *  「启用了书源但没能成功刷新详情页」这件事就永远补不上。
   *
   *  这里把基线也存一份到 localStorage：重启后第一次 fetch 就能发现真实变化，
   *  详情页的 availabilityVersion 监听与签名比对都能正常工作。
   *  用独立键，避免和候选缓存的 schema 混在一起。 */
  const SOURCE_STATE_SIGNATURE_KEY = 'source-state-signature'

  function loadPersistedSignature(): string {
    try {
      return localStorage.getItem(SOURCE_STATE_SIGNATURE_KEY) || ''
    } catch {
      return ''
    }
  }

  function persistSignature(signature: string) {
    try {
      localStorage.setItem(SOURCE_STATE_SIGNATURE_KEY, signature)
    } catch {
      // 存储不可用（隐私模式/配额满）时退化成纯内存基线，功能不受影响。
    }
  }

  sourceStateSignature = loadPersistedSignature()

  function sourceIdentity(url: string) {
    const normalized = url.trim()
    if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
      return normalized.replace(/\/+$/, '')
    }
    return normalized
  }

  function getSourceStateSignature(list: BookSource[]) {
    return list
      .map((source) => `${sourceIdentity(source.bookSourceUrl)}:${source.enabled === false ? '0' : '1'}`)
      .sort()
      .join('\n')
  }

  /** 提交已拉取的书源列表到共享 store（签名与版本规则同 fetchSources，不重复发 IPC）。 */
  function commitSources(list: BookSource[]) {
    const nextSignature = getSourceStateSignature(list)
    if (sourceStateSignature && nextSignature !== sourceStateSignature) {
      availabilityVersion.value += 1
    }
    sourceStateSignature = nextSignature
    persistSignature(nextSignature)
    sources.value = list
  }

  async function fetchSources(force = false) {
    if (loadingTask && !force) return loadingTask
    loading.value = true
    const currentRequestId = ++requestId
    const task = getBookSources()
      .then((list) => {
        if (currentRequestId !== requestId) return
        commitSources(list)
      })
      .finally(() => {
        if (currentRequestId !== requestId) return
        loading.value = false
        loadingTask = null
      })
    loadingTask = task
    return task
  }

  /** 释放书源列表内存（仅在不需要书源的书架空闲态调用）；保留签名基线不影响变更检测。 */
  function clearSources() {
    sources.value = []
  }

  return {
    sources,
    loading,
    availabilityVersion,
    fetchSources,
    commitSources,
    clearSources,
  }
})
