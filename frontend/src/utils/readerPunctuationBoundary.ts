/** 左右分页标点边界修正（#75）：避免把闭合标点单独切到下一页。 */

const NON_STARTING_PUNCTUATION = new Set([
  '，',
  '。',
  '、',
  '：',
  '；',
  '！',
  '？',
  ',',
  '.',
  ':',
  ';',
  '!',
  '?',
  '”',
  '’',
  '）',
  '】',
  '》',
  '」',
  '』',
])

const PUNCTUATION_ONLY_CHARS = new Set([...NON_STARTING_PUNCTUATION, '“', '‘', '（', '【', '《', '「', '『', '…', '—'])

export function isPunctuationOnlyText(text: string) {
  const value = text.trim()
  return value.length > 0 && value.length <= 3 && Array.from(value).every((char) => PUNCTUATION_ONLY_CHARS.has(char))
}

/** 余下片段需以正文开头且不能只剩标点。 */
function hasReadableRemainder(tokens: string[], fitCount: number) {
  if (fitCount >= tokens.length) return true
  const remainder = tokens.slice(fitCount).join('').trim()
  if (!remainder) return false
  const chars = Array.from(remainder)
  if (NON_STARTING_PUNCTUATION.has(chars[0])) return false
  return chars.some((char) => !PUNCTUATION_ONLY_CHARS.has(char))
}

export function adjustFitCountForReadableStart(text: string[], fitCount: number) {
  if (fitCount <= 0 || fitCount >= text.length) return fitCount

  // 只做最小回退，不一路退到上一个逗号，避免本页末行留白过大。
  let candidate = fitCount
  while (candidate > 1 && !hasReadableRemainder(text, candidate)) {
    candidate -= 1
  }
  return candidate
}