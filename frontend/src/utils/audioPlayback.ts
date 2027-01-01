export const AUDIO_MIN_PLAYBACK_RATE = 0.5
export const AUDIO_MAX_PLAYBACK_RATE = 5
export const AUDIO_PLAYBACK_RATE_STEP = 0.1

export function normalizeAudioPlaybackRate(value: unknown): number {
  const rate = Number(value)
  if (!Number.isFinite(rate)) return 1
  return Math.max(
    AUDIO_MIN_PLAYBACK_RATE,
    Math.min(AUDIO_MAX_PLAYBACK_RATE, Math.round(rate * 100) / 100),
  )
}

export interface AudioSourceElement {
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  load(): void
}

export function attachAudioSource(element: AudioSourceElement, sourceUrl: string): void {
  if (element.getAttribute('src') !== sourceUrl) {
    element.setAttribute('src', sourceUrl)
  }
  element.load()
}

const AUDIO_URL_RE = /^https?:\/\/[^\s"'<>]+$/i
const AUDIO_EXT_RE = /\.(m4a|mp3|aac|ogg|oga|opus|flac|wav|wma|m4b|amr|ape|m3u8|mp4|m4s)(?:$|[?#])/i

/** 还原被转义的链接文本：JSON 的 `\u0026` / `\/` 与 HTML 实体。 */
function decodeAudioUrlText(value: string): string {
  return value
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*34;/g, '"')
    .trim()
}

/** 归一成可直接播放的绝对 http(s) 地址；无法识别时返回空串。 */
function normalizeAudioUrl(value: string): string {
  let text = decodeAudioUrlText(value).replace(/^["'<]+|["'>]+$/g, '').trim()
  if (text.startsWith('//')) text = `https:${text}`
  return AUDIO_URL_RE.test(text) ? text : ''
}

/** 链接是否像音频资源（按扩展名判断，用于缺少音频标签上下文的裸链接）。 */
export function looksLikeAudioUrl(value: string): boolean {
  const url = normalizeAudioUrl(value)
  return Boolean(url) && AUDIO_EXT_RE.test(url)
}

function firstAudioUrlInJson(value: unknown): string {
  if (typeof value === 'string') return normalizeAudioUrl(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstAudioUrlInJson(item)
      if (found) return found
    }
    return ''
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['url', 'src', 'content', 'audio', 'audioUrl', 'playUrl', 'data']) {
      if (key in record) {
        const found = firstAudioUrlInJson(record[key])
        if (found) return found
      }
    }
  }
  return ''
}

/**
 * 从正文内容里解析出音频播放地址。
 *
 * 内容可能的形态：直链（喜马拉雅类书源的 `ruleContent` 直接返回带签名的
 * m4a 链接）、`<audio src>` / `<source src>`、`<a href="…mp3">`、
 * JSON 字符串/数组/对象，或 HTML 片段里的裸音频链接。
 */
export function resolveAudioPlaybackUrl(raw: string): string {
  const text = (raw || '').trim()
  if (!text) return ''
  const direct = normalizeAudioUrl(text)
  if (direct) return direct
  if (text.startsWith('"') || text.startsWith('{') || text.startsWith('[')) {
    try {
      const found = firstAudioUrlInJson(JSON.parse(text))
      if (found) return found
    } catch {
      // 不是合法 JSON，继续按 HTML/文本解析。
    }
  }
  const media = text.match(/<(?:audio|source|video)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i)
  if (media) {
    const found = normalizeAudioUrl(media[1])
    if (found) return found
  }
  const href = text.match(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i)
  if (href) {
    const url = normalizeAudioUrl(href[1])
    if (looksLikeAudioUrl(url)) return url
  }
  const bare = text.match(/https?:\/\/[^\s"'<>]+/i)
  if (bare) {
    const url = normalizeAudioUrl(bare[0])
    if (looksLikeAudioUrl(url)) return url
  }
  return ''
}

/**
 * 正文是否「整章就是一个音频地址」。
 *
 * 文本阅读页的正文如果只是这样一个链接（音频书源被当成文本打开时的表现），
 * 前端据此把书识别为有声书并切到听书播放器。只认整段内容都是音频链接的
 * 形态，普通小说正文里夹带的链接不会误判。
 */
export function isPureAudioContent(raw: string): boolean {
  const text = (raw || '').trim()
  if (!text || text.length > 4096) return false
  const direct = normalizeAudioUrl(text)
  if (direct) return looksLikeAudioUrl(direct)
  if (/^<(?:audio|source)\b/i.test(text)) {
    const rest = text.replace(/<[^>]+>/g, '').trim()
    return !rest && looksLikeAudioUrl(resolveAudioPlaybackUrl(text))
  }
  if (text.startsWith('{') || text.startsWith('[') || text.startsWith('"')) {
    try {
      const url = firstAudioUrlInJson(JSON.parse(text))
      return looksLikeAudioUrl(url)
    } catch {
      return false
    }
  }
  return false
}

export function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const whole = Math.floor(seconds)
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const secs = whole % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function audioProgress(current: number, duration: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(duration) || duration <= 0) return 0
  return Math.max(0, Math.min(1, current / duration))
}

export interface AudioResumePosition {
  index: number
  seconds: number
  updatedAt: number
}

const AUDIO_RESUME_PREFIX = 'reader-audio-resume:'

/**
 * 记住某本有声书上次听到的「集数 + 秒数」。
 *
 * 书架的 `durChapterPos` 存的是 0..1 的播放比例、按 10000 放大，既会随目录
 * 变化而偏移，也无法在签名地址过期重载时精确续播；这里额外按秒保存一份本机
 * 进度，打开书时用它精确恢复，切集/退出时更新。
 */
export function readAudioResume(bookUrl: string): AudioResumePosition | null {
  if (!bookUrl) return null
  try {
    const raw = localStorage.getItem(AUDIO_RESUME_PREFIX + bookUrl)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<AudioResumePosition>
    if (typeof parsed.index !== 'number' || !Number.isFinite(parsed.index) || parsed.index < 0) {
      return null
    }
    if (typeof parsed.seconds !== 'number' || !Number.isFinite(parsed.seconds) || parsed.seconds < 0) {
      return null
    }
    return { index: parsed.index, seconds: parsed.seconds, updatedAt: parsed.updatedAt ?? 0 }
  } catch {
    return null
  }
}

export function saveAudioResume(bookUrl: string, index: number, seconds: number): void {
  if (!bookUrl || !Number.isFinite(index) || index < 0 || !Number.isFinite(seconds) || seconds < 0) {
    return
  }
  try {
    const data: AudioResumePosition = { index, seconds, updatedAt: Date.now() }
    localStorage.setItem(AUDIO_RESUME_PREFIX + bookUrl, JSON.stringify(data))
  } catch {
    // localStorage 不可用时静默忽略，不影响播放
  }
}

export function clearAudioResume(bookUrl: string): void {
  if (!bookUrl) return
  try {
    localStorage.removeItem(AUDIO_RESUME_PREFIX + bookUrl)
  } catch {
    // ignore
  }
}
