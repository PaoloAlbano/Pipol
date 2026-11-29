import { marked } from 'marked'
import DOMPurify from 'dompurify'

// GFM (~~strike~~, `code`) + single newline → <br>
marked.use({ breaks: true, gfm: true })

const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// Only http(s) links become anchors; anything else (javascript:, mailto:, …) stays plain text.
// When the label doesn't mention the real host, the host is shown next to it so
// [google.com](https://evil.example) can't pass one site off as another.
marked.use({
  renderer: {
    link(token) {
      const label = this.parser.parseInline(token.tokens)
      let url
      try {
        url = new URL(token.href)
      } catch {
        return label
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return label
      const anchor = `<a href="${escapeAttr(url.href)}">${label}</a>`
      if (token.text.toLowerCase().includes(url.hostname.toLowerCase())) return anchor
      return `${anchor}<span class="link-host"> (${escapeAttr(url.hostname)})</span>`
    },
  },
})

// Classes a message may carry: the ones this file adds, and the language of a code block. Any other class of the app
// (an overlay, a button…) would let a peer dress their message up as part of the interface.
const ALLOWED_CLASS = /^(mention|link-host|language-[\w-]+)$/

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  // Open every link in a new tab without leaking the opener or referrer
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer nofollow')
  }
  if (node.hasAttribute('class')) {
    const kept = node
      .getAttribute('class')
      .split(/\s+/)
      .filter((c) => ALLOWED_CLASS.test(c))
    if (kept.length > 0) node.setAttribute('class', kept.join(' '))
    else node.removeAttribute('class')
  }
})

// Allow mark tag for @mention highlighting
const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'p',
    'br',
    'strong',
    'b',
    'em',
    'i',
    'del',
    's',
    'code',
    'pre',
    'ul',
    'ol',
    'li',
    'blockquote',
    'mark',
    'a',
    'span',
  ],
  ALLOWED_ATTR: ['class', 'href'],
  ALLOWED_URI_REGEXP: /^https?:/i,
}

const MENTION = /\B@[\w-]+/g

/** Wraps every @mention of the text nodes under `root` in <mark class="mention">, without touching any markup. */
function highlightMentions(root) {
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const texts = []
  while (walker.nextNode()) texts.push(walker.currentNode)
  for (const node of texts) {
    const text = node.nodeValue
    const matches = [...text.matchAll(MENTION)]
    if (matches.length === 0) continue
    const parts = doc.createDocumentFragment()
    let last = 0
    for (const { 0: mention, index } of matches) {
      parts.append(text.slice(last, index))
      const mark = doc.createElement('mark')
      mark.className = 'mention'
      mark.textContent = mention
      parts.append(mark)
      last = index + mention.length
    }
    parts.append(text.slice(last))
    node.replaceWith(parts)
  }
}

/** Markdown → sanitized HTML for chat messages (safe for dangerouslySetInnerHTML). */
export function renderMarkdown(content) {
  const raw = marked.parse(content)
  // Mentions are added as elements on the sanitized tree: editing the sanitized HTML as a string would also change
  // attribute values, and could turn them back into markup
  const body = DOMPurify.sanitize(raw, { ...PURIFY_CONFIG, RETURN_DOM: true })
  highlightMentions(body)
  return body.innerHTML
}
