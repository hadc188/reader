/** 书签位置在 Legado 里按 0..10000 编码；旧数据也兼容 0..1 的小数。
 *
 *  整数（含 1，即 1/10000）一律按 0..10000 解码。早先本应用把 `scrollTop`
 *  像素直接写进这个字段，整数 1 曾被当成 100%（章尾）；书签统一改写比例后，
 *  1 表示章首附近 0.01%，不能再落进旧的小数分支。
 */
export function normalizeBookmarkPosition(position?: number): number {
  if (typeof position !== 'number' || !Number.isFinite(position) || position <= 0) return 0
  if (position >= 1) return Math.max(0, Math.min(1, position / 10000))
  return Math.max(0, Math.min(1, position))
}
