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

function decodeHtmlUrl(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&#38;/g, '&')
    .trim()
}

export function resolveAudioPlaybackUrl(raw: string): string {
  const text = (raw || '').trim()
  if (!text) return ''
  const direct = decodeHtmlUrl(text.replace(/^["']|["']$/g, ''))
  if (/^https?:\/\/\S+$/i.test(direct)) return direct
  const media = text.match(/<(?:audio|source)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i)
  if (!media) return ''
  const nested = decodeHtmlUrl(media[1])
  return /^https?:\/\/\S+$/i.test(nested) ? nested : ''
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
