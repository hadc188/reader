export interface LocalBookLimitValues {
  txtMb: number
  epubMb: number
  pdfMb: number
}

export interface LocalBookLimitField {
  key: keyof LocalBookLimitValues
  label: string
  extension: string
}

export const LOCAL_BOOK_LIMIT_FIELDS: ReadonlyArray<LocalBookLimitField> = [
  { key: 'txtMb', label: 'TXT', extension: '.txt' },
  { key: 'epubMb', label: 'EPUB', extension: '.epub' },
  { key: 'pdfMb', label: 'PDF', extension: '.pdf' },
]

export function isValidLocalBookLimit(value: number, minMb: number, maxMb: number): boolean {
  return Number.isInteger(value) && value >= minMb && value <= maxMb
}

/**
 * 校验三个单文件上限。返回第一条错误提示；全部合法时返回 null。
 *
 * 空输入经 `v-model.number` 会变成空串/NaN，`Number.isInteger` 会把它拦下，
 * 不会提交到后端。
 */
export function localBookLimitError(
  values: LocalBookLimitValues,
  minMb: number,
  maxMb: number,
): string | null {
  for (const field of LOCAL_BOOK_LIMIT_FIELDS) {
    if (!isValidLocalBookLimit(values[field.key], minMb, maxMb)) {
      return `${field.label} 上限需为 ${minMb}–${maxMb} MB 之间的整数`
    }
  }
  return null
}

export function localBookLimitValuesEqual(
  left: LocalBookLimitValues,
  right: LocalBookLimitValues,
): boolean {
  return LOCAL_BOOK_LIMIT_FIELDS.every((field) => left[field.key] === right[field.key])
}
