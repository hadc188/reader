export type MangaWidthMode = 'natural' | 'fit' | 'custom'

export interface MangaReaderSettings {
  widthMode: MangaWidthMode
  widthPercent: number
  pageGap: number
  backgroundColor: string
  grayscale: boolean
  brightness: number
}

export const MANGA_READER_SETTINGS_KEY = 'reader-manga-settings'

export const MANGA_BACKGROUNDS = [
  { value: '#000000', label: '纯黑' },
  { value: '#0d0e10', label: '墨黑' },
  { value: '#1b1d21', label: '深灰' },
  { value: '#08090a', label: '夜晚' },
] as const

export function createDefaultMangaReaderSettings(): MangaReaderSettings {
  return {
    widthMode: 'natural',
    widthPercent: 100,
    pageGap: 0,
    backgroundColor: '#0d0e10',
    grayscale: false,
    brightness: 100,
  }
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

export function normalizeMangaReaderSettings(raw: unknown): MangaReaderSettings {
  const defaults = createDefaultMangaReaderSettings()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const input = raw as Partial<MangaReaderSettings>
  const widthMode: MangaWidthMode = ['natural', 'fit', 'custom'].includes(input.widthMode || '')
    ? input.widthMode as MangaWidthMode
    : defaults.widthMode
  const backgroundColor = MANGA_BACKGROUNDS.some((item) => item.value === input.backgroundColor)
    ? input.backgroundColor as string
    : defaults.backgroundColor
  return {
    widthMode,
    widthPercent: clamp(input.widthPercent, defaults.widthPercent, 50, 180),
    pageGap: clamp(input.pageGap, defaults.pageGap, 0, 32),
    backgroundColor,
    grayscale: typeof input.grayscale === 'boolean' ? input.grayscale : defaults.grayscale,
    brightness: clamp(input.brightness, defaults.brightness, 70, 130),
  }
}

export function loadMangaReaderSettings(): MangaReaderSettings {
  try {
    const saved = localStorage.getItem(MANGA_READER_SETTINGS_KEY)
    return saved ? normalizeMangaReaderSettings(JSON.parse(saved)) : createDefaultMangaReaderSettings()
  } catch {
    return createDefaultMangaReaderSettings()
  }
}

export function saveMangaReaderSettings(settings: MangaReaderSettings) {
  try {
    localStorage.setItem(MANGA_READER_SETTINGS_KEY, JSON.stringify(normalizeMangaReaderSettings(settings)))
  } catch {}
}
