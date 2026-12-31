// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { anchorStartsReaderContent } from './readerAnchors'

describe('anchorStartsReaderContent', () => {
  it('recognizes an empty anchor at the beginning of a chapter', () => {
    document.body.innerHTML = '<div id="root"><div><span id="start"></span><p>正文</p></div></div>'
    const root = document.getElementById('root')!
    const anchor = document.getElementById('start')!

    expect(anchorStartsReaderContent(root, anchor)).toBe(true)
  })

  it('does not treat an anchor after body text as the chapter start', () => {
    document.body.innerHTML = '<div id="root"><p>前文</p><h2 id="later">后文小标题</h2></div>'
    const root = document.getElementById('root')!
    const anchor = document.getElementById('later')!

    expect(anchorStartsReaderContent(root, anchor)).toBe(false)
  })
})
