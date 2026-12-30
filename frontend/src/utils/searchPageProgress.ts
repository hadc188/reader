import type { SearchBook } from '../types'
import { searchMergeKey } from './searchRank'

type SearchIdentity = Pick<SearchBook, 'name' | 'author'>

export function shouldContinueSearchPages(
  backendHasMorePages: boolean | undefined,
  hasNewResults: boolean,
): boolean {
  return backendHasMorePages === true && hasNewResults
}

export class SearchPageProgress {
  private seenKeys = new Set<string>()
  private newResultCount = 0

  reset(results: SearchIdentity[] = []) {
    this.seenKeys = new Set(results.map(searchMergeKey))
    this.newResultCount = 0
  }

  beginPage(initiallyHasNewResults = false) {
    this.newResultCount = initiallyHasNewResults ? 1 : 0
  }

  observe(book: SearchIdentity): boolean {
    const key = searchMergeKey(book)
    if (this.seenKeys.has(key)) return false
    this.seenKeys.add(key)
    this.newResultCount += 1
    return true
  }

  get hasNewResults(): boolean {
    return this.newResultCount > 0
  }
}
