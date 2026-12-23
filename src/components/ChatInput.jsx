import { useState, useRef, useEffect } from 'react'
import '../styles/chat.css'
import { getDraft, saveDraft, clearDraft } from '../p2p/drafts.js'

// Maximum message length (prevents DoS and abuse)
const MAX_MESSAGE_LENGTH = 10000

// Same types accepted by the attach button / sendImageFile
const PASTEABLE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']

// execCommand-based commands toggle a "pending format" mode — subsequent typing
// is wrapped automatically. For code/pre there is no native command, so we
// insert an empty element and place the cursor inside.
const TOOLBAR = [
  { label: 'B', title: 'Bold', className: 'toolbar-btn--bold', command: 'bold', tag: null },
  { label: 'I', title: 'Italic', className: 'toolbar-btn--italic', command: 'italic', tag: null },
  {
    label: 'S',
    title: 'Strikethrough',
    className: 'toolbar-btn--strike',
    command: 'strikeThrough',
    tag: null,
  },
  { label: '</>', title: 'Code block', className: 'toolbar-btn--mono', command: null, tag: 'pre' },
]

// Serialize the editor's DOM tree back to markdown for sending
function serializeNode(node) {
  // Strip zero-width spaces used as cursor anchors in empty code elements
  if (node.nodeType === Node.TEXT_NODE) return node.textContent.replace(/\u200B/g, '')
  const tag = node.tagName?.toLowerCase()
  const children = Array.from(node.childNodes).map(serializeNode).join('')
  switch (tag) {
    case 'strong':
    case 'b':
      return `**${children}**`
    case 'em':
    case 'i':
      return `_${children}_`
    case 'del':
    case 's':
    case 'strike':
      return `~~${children}~~`
    case 'code':
      if (node.parentNode?.tagName?.toLowerCase() === 'pre') return children
      return `\`${children}\``
    case 'pre':
      return `\`\`\`\n${children}\n\`\`\``
    case 'br':
      return '\n'
    case 'a': {
      // Pasted hyperlinks keep their URL; non-http(s) hrefs fall back to plain text
      const href = node.getAttribute('href') ?? ''
      if (!/^https?:\/\//i.test(href)) return children
      const text = children.trim()
      if (!text || text === href) return href
      const safeHref = href.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20')
      return `[${text.replace(/[[\]]/g, '')}](${safeHref})`
    }
    case 'div':
      return '\n' + children
    default:
      return children
  }
}

function editorToMarkdown(el) {
  return Array.from(el.childNodes).map(serializeNode).join('').trim()
}

function findAncestor(node, tag, boundary) {
  let current = node
  while (current && current !== boundary) {
    if (current.tagName?.toLowerCase() === tag) return current
    current = current.parentNode
  }
  return null
}

function exitAfter(el, sel) {
  // Ensure there is a node after the element to land on (needed when el is the
  // last child — otherwise the cursor stays visually glued to the block end)
  if (!el.nextSibling) {
    el.parentNode.insertBefore(document.createElement('br'), null)
  }
  const range = document.createRange()
  range.setStartAfter(el)
  range.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range)
}

/**
 * Message composition input.
 * - Enter sends, Shift+Enter inserts a newline.
 * - Formatting toolbar (visible on focus): bold, italic, strikethrough,
 *   inline code, code block.
 * - Toolbar buttons stay highlighted while the cursor is inside that format.
 */
/**
 * Returns the @word being typed immediately before the cursor, or null.
 */
function getMentionQuery(editor) {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) return null
  const range = sel.getRangeAt(0)
  if (!range.collapsed) return null
  const pre = range.cloneRange()
  pre.selectNodeContents(editor)
  pre.setEnd(range.endContainer, range.endOffset)
  const m = pre.toString().match(/\B@(\w*)$/)
  return m ? m[1] : null
}

/** Puts plain text (a saved draft) in the editor, one line per line: no HTML, so nothing saved is ever run. */
function setEditorText(el, text) {
  el.replaceChildren()
  text.split('\n').forEach((line, i) => {
    if (i > 0) el.appendChild(document.createElement('br'))
    if (line) el.appendChild(document.createTextNode(line))
  })
}

/**
 * @param {string} [draftKey]  Where what is typed and not sent is kept (the room code); none: not kept
 */
export default function ChatInput({ onSend, onTyping, peers = [], onSendFile, draftKey }) {
  const [hasContent, setHasContent] = useState(false)
  const [activeFormats, setActiveFormats] = useState(new Set())
  const [mentionQuery, setMentionQuery] = useState(null) // string | null
  const [mentionIdx, setMentionIdx] = useState(0)
  const [dragOver, setDragOver] = useState(false)
  const [pendingImages, setPendingImages] = useState([]) // [{ id, file, url (data URL) }]
  const editorRef = useRef(null)
  const dropdownRef = useRef(null)
  const fileInputRef = useRef(null)

  // The draft of this room comes back when the input is shown again
  useEffect(() => {
    const el = editorRef.current
    const draft = getDraft(draftKey)
    if (!el || !draft) return
    setEditorText(el, draft)
    setHasContent(draft.trim() !== '')
  }, [draftKey])

  const mentionMatches =
    mentionQuery !== null ? peers.filter((p) => p.username?.toLowerCase().startsWith(mentionQuery.toLowerCase())) : []

  // Clear dropdown on outside click
  useEffect(() => {
    if (mentionQuery === null) return
    function onPointerDown(e) {
      if (!dropdownRef.current?.contains(e.target) && !editorRef.current?.contains(e.target)) {
        setMentionQuery(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [mentionQuery])

  // On touch-only devices there is no physical keyboard, so the Shift+Enter
  // hint is irrelevant. matchMedia with 'pointer: fine' is the most reliable
  // cross-browser signal for "this device has a mouse/trackpad" (i.e. desktop).
  const hasFinePointer =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: fine)').matches
  const placeholder = hasFinePointer ? 'Type a message…  (Enter to send, Shift+Enter for new line)' : 'Type a message…'

  function updateActiveFormats() {
    const editor = editorRef.current
    if (!editor) return
    const next = new Set()
    try {
      if (document.queryCommandState('bold')) next.add('bold')
      if (document.queryCommandState('italic')) next.add('italic')
      if (document.queryCommandState('strikeThrough')) next.add('strikeThrough')
    } catch {
      /* not supported */
    }
    // Walk DOM to detect cursor inside code / pre
    const sel = window.getSelection()
    if (sel?.anchorNode) {
      let node = sel.anchorNode
      while (node && node !== editor) {
        const t = node.tagName?.toLowerCase()
        if (t === 'code' && node.parentNode?.tagName?.toLowerCase() !== 'pre') next.add('code')
        if (t === 'pre') next.add('pre')
        node = node.parentNode
      }
    }
    setActiveFormats(next)
  }

  function handleInput() {
    const el = editorRef.current
    setHasContent(!!el && el.textContent.trim() !== '')
    if (el && draftKey) saveDraft(draftKey, editorToMarkdown(el))
    updateActiveFormats()
    onTyping?.()
    const query = getMentionQuery(el)
    setMentionQuery(query)
    setMentionIdx(0)
  }

  function insertMention(username) {
    const editor = editorRef.current
    if (!editor) return
    editor.focus()
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    const textNode = range.endContainer
    if (textNode.nodeType !== Node.TEXT_NODE) return
    const text = textNode.textContent
    const atPos = text.lastIndexOf('@', range.endOffset - 1)
    if (atPos === -1) return
    const newRange = document.createRange()
    newRange.setStart(textNode, atPos)
    newRange.setEnd(textNode, range.endOffset)
    sel.removeAllRanges()
    sel.addRange(newRange)
    document.execCommand('insertText', false, `@${username} `)
    setMentionQuery(null)
    setMentionIdx(0)
  }

  function handleKeyDown(e) {
    if (mentionMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionIdx((i) => (i + 1) % mentionMatches.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionIdx((i) => (i - 1 + mentionMatches.length) % mentionMatches.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        insertMention(mentionMatches[mentionIdx].username)
        return
      }
      if (e.key === 'Escape') {
        setMentionQuery(null)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      doSend()
    }
  }

  function handlePaste(e) {
    if (!onSendFile) return
    const clipboard = e.clipboardData
    if (!clipboard) return
    // Prefer text when both are present (e.g. spreadsheet cells also expose an image)
    if (clipboard.getData('text/plain')) return
    const files = Array.from(clipboard.files ?? []).filter((f) => PASTEABLE_IMAGE_TYPES.includes(f.type))
    if (files.length === 0) return
    e.preventDefault()
    for (const file of files) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      // Preview as a data URL: the CSP allows img-src data: but not blob:
      const reader = new FileReader()
      reader.onload = () => setPendingImages((prev) => [...prev, { id, file, url: reader.result }])
      reader.readAsDataURL(file)
    }
  }

  function removePendingImage(id) {
    setPendingImages((prev) => prev.filter((img) => img.id !== id))
  }

  function doSend() {
    const el = editorRef.current
    if (!el) return
    const content = editorToMarkdown(el)
    if (!content.trim() && pendingImages.length === 0) return
    if (content.length > MAX_MESSAGE_LENGTH) {
      alert(`Message too long (${content.length}/${MAX_MESSAGE_LENGTH} characters). Please shorten it.`)
      return
    }
    if (content.trim()) onSend(content)
    pendingImages.forEach((img) => onSendFile?.(img.file))
    setPendingImages([])
    el.innerHTML = ''
    clearDraft(draftKey)
    setHasContent(false)
    setActiveFormats(new Set())
  }

  function handleFileChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = '' // allow re-selecting same file
    onSendFile?.(file)
  }

  function handleDrop(e) {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (!file) return
    onSendFile?.(file)
  }

  function handleToolbarClick(e, btn) {
    e.preventDefault()
    const editor = editorRef.current
    if (!editor) return
    editor.focus()

    if (btn.command) {
      // execCommand toggles format mode; browser handles wrapping typed text
      document.execCommand(btn.command)
    } else {
      // code / pre — insert empty element and place cursor inside
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0) return
      const range = sel.getRangeAt(0)

      // Toggle off: if already inside a <pre>, move cursor after it
      const existingPre = findAncestor(sel.anchorNode, 'pre', editor)
      if (existingPre) {
        exitAfter(existingPre, sel)
      } else {
        const pre = document.createElement('pre')
        const code = document.createElement('code')
        if (range.collapsed) {
          code.textContent = '\u200B'
        } else {
          code.textContent = range.toString()
          range.deleteContents()
        }
        pre.appendChild(code)
        range.insertNode(pre)
        const newRange = document.createRange()
        newRange.setStart(code.firstChild, code.firstChild.length)
        newRange.collapse(true)
        sel.removeAllRanges()
        sel.addRange(newRange)
      }
    }

    updateActiveFormats()
    setHasContent((editorRef.current?.textContent ?? '').trim() !== '')
  }

  return (
    <form
      className={`chat-input-form${dragOver ? ' chat-input-form--dragover' : ''}`}
      onSubmit={(e) => {
        e.preventDefault()
        doSend()
      }}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* @mention autocomplete dropdown */}
      {mentionMatches.length > 0 && (
        <ul className="mention-dropdown" ref={dropdownRef} role="listbox" aria-label="Mention suggestions">
          {mentionMatches.map((peer, i) => (
            <li
              key={peer.username}
              className={`mention-dropdown-item${i === mentionIdx ? ' mention-dropdown-item--active' : ''}`}
              role="option"
              aria-selected={i === mentionIdx}
              onPointerDown={(e) => {
                e.preventDefault()
                insertMention(peer.username)
              }}
            >
              @{peer.username}
            </li>
          ))}
        </ul>
      )}

      <div className="chat-input-wrapper">
        {/* Hidden file input — triggered by the attach button */}
        {onSendFile && (
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/gif,image/webp"
            className="chat-file-input-hidden"
            aria-hidden="true"
            tabIndex={-1}
            onChange={handleFileChange}
          />
        )}

        <div className="chat-input-toolbar" role="toolbar" aria-label="Formatting">
          {TOOLBAR.map((btn) => {
            const active = activeFormats.has(btn.command ?? btn.tag)
            return (
              <button
                key={btn.label}
                type="button"
                className={`toolbar-btn ${btn.className}${active ? ' toolbar-btn--active' : ''}`}
                title={btn.title}
                data-tooltip={btn.title}
                aria-pressed={active}
                onMouseDown={(e) => handleToolbarClick(e, btn)}
              >
                {btn.label}
              </button>
            )
          })}
        </div>

        {pendingImages.length > 0 && (
          <div className="chat-pending-images" aria-label="Images to send">
            {pendingImages.map((img) => (
              <div key={img.id} className="chat-pending-image">
                {img.url && <img src={img.url} alt={img.file.name || 'Pasted image'} />}
                <button
                  type="button"
                  className="chat-pending-image__remove"
                  title="Remove image"
                  aria-label="Remove image"
                  onClick={() => removePendingImage(img.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="chat-input-row">
          {onSendFile && (
            <button
              type="button"
              className="chat-input-icon-btn chat-attach-btn"
              title="Attach image (max 5 MB)"
              aria-label="Attach image"
              onClick={() => fileInputRef.current?.click()}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                <path
                  d="M21 11.5 12.6 19.9a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          <div
            ref={editorRef}
            className={`chat-input-field${hasContent ? '' : ' chat-input-field--empty'}`}
            contentEditable
            role="textbox"
            aria-multiline="true"
            aria-label="Message input"
            data-placeholder={placeholder}
            onInput={handleInput}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            onKeyUp={updateActiveFormats}
            onClick={updateActiveFormats}
            suppressContentEditableWarning
          />
          <button
            className="chat-input-icon-btn chat-send-btn"
            type="submit"
            disabled={!hasContent && pendingImages.length === 0}
            title="Send message"
            aria-label="Send"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path
                d="M12 19V5M5 12l7-7 7 7"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </form>
  )
}
