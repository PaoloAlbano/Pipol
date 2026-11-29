/**
 * markdown.test.js
 * What a peer writes is rendered as HTML: it must not be able to add elements or attributes beyond the allowed ones.
 */

import { renderMarkdown } from '../src/markdown.js'

const parse = (html) => {
  const box = document.createElement('div')
  box.innerHTML = html
  return box
}

describe('renderMarkdown', () => {
  it('highlights @mentions in the text', () => {
    const box = parse(renderMarkdown('hi @alice and @bob-2'))
    expect([...box.querySelectorAll('mark.mention')].map((m) => m.textContent)).toEqual(['@alice', '@bob-2'])
  })

  it('does not turn a mention inside an attribute into HTML', () => {
    const box = parse(renderMarkdown('<span class="x>@a <img src=x onerror=alert(1)>">t</span>'))
    expect(box.querySelector('img')).toBeNull()
    expect(box.querySelector('[onerror]')).toBeNull()
  })

  it('keeps only the classes the app itself uses', () => {
    const box = parse(renderMarkdown('<span class="modal-overlay link-host">x</span> [a](https://example.com)'))
    expect(box.querySelector('.modal-overlay')).toBeNull()
    expect(box.querySelector('.link-host')).not.toBeNull()
  })
})
