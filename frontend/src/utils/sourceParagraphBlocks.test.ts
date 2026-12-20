// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { normalizeSourceParagraphBlocks } from './sourceParagraphBlocks'

const options = { spacingEm: 0.5, firstLineIndent: true }

function normalize(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  normalizeSourceParagraphBlocks(root, options)
  return root
}

describe('normalizeSourceParagraphBlocks', () => {
  it('splits a br-separated txtcontent chapter around an empty ad placeholder', () => {
    // 大段正文被 <br><br> 分段，中间夹空广告占位 div。
    const root = normalize(`
      <div id="txtcontent">
        \u3000\u3000第一段正文<br>
        <br>
        \u3000\u3000第二段正文<br>
        <br>
        <div class="txtad"></div>
        <br>
        \u3000\u3000第三段正文<br>
        <br>
        \u3000\u3000第四段正文
      </div>
    `)

    const paragraphs = Array.from(root.querySelectorAll<HTMLParagraphElement>('#txtcontent > p'))
    expect(paragraphs.map((paragraph) => paragraph.textContent?.trim())).toEqual([
      '第一段正文',
      '第二段正文',
      '第三段正文',
      '第四段正文',
    ])
    expect(paragraphs.every((paragraph) => paragraph.style.marginBottom === '0.5em')).toBe(true)
    expect(paragraphs.every((paragraph) => paragraph.classList.contains('reader-indent'))).toBe(true)
    // 空占位块保持在原位置。
    const ad = root.querySelector('.txtad')!
    expect(ad.textContent).toBe('')
    expect(ad.previousElementSibling?.tagName).toBe('P')
    expect(ad.nextElementSibling?.tagName).toBe('P')
  })

  it('turns a leaf div paragraph into p so the pager can split long text', () => {
    const root = normalize('<div class="wrapper"><div class="para">一段很长的正文</div></div>')

    const paragraph = root.querySelector<HTMLParagraphElement>('.para > p')
    expect(paragraph?.textContent).toBe('一段很长的正文')
    expect(paragraph?.style.marginBottom).toBe('0.5em')
  })

  it('reflows nested div paragraphs in document order', () => {
    const root = normalize('<div class="wrapper"><div>甲</div><div>乙</div><div>丙</div></div>')

    expect(Array.from(root.querySelectorAll('p')).map((paragraph) => paragraph.textContent))
      .toEqual(['甲', '乙', '丙'])
  })

  it('keeps structured tables untouched while still splitting sibling text', () => {
    const root = normalize(
      '<div class="wrapper">前文<br><br><table><tr><td>单元格</td></tr></table><br><br>后文</div>',
    )

    expect(root.querySelector('table td')?.textContent).toBe('单元格')
    expect(root.querySelector('table p')).toBeNull()
    expect(Array.from(root.querySelectorAll('.wrapper > p')).map((paragraph) => paragraph.textContent))
      .toEqual(['前文', '后文'])
  })

  it('wraps an inline element that spans br in one p without breaking its tags', () => {
    const root = normalize('<div class="wrapper"><span>甲<br>乙</span></div>')

    const paragraphs = root.querySelectorAll('.wrapper > p')
    expect(paragraphs).toHaveLength(1)
    expect(paragraphs[0].querySelector('span br')).not.toBeNull()
    expect(paragraphs[0].textContent).toBe('甲乙')
  })

  it('drops break-only runs and leaves an empty placeholder container empty', () => {
    const root = normalize('<div class="wrapper"><br><br><div class="txtad"></div><br></div>')

    expect(root.querySelector('.wrapper > p')).toBeNull()
    expect(root.querySelector('.wrapper > br')).toBeNull()
    expect(root.querySelector('.txtad')).not.toBeNull()
  })
})
