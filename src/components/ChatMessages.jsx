import { useEffect, useRef, useMemo, useState } from 'react'
import b4a from 'b4a'
import { renderMarkdown } from '../markdown.js'
import Avatar from './Avatar.jsx'
import '../styles/chat.css'

/**
 * Renders the scrollable list of chat messages.
 * Message content is parsed as Markdown (GFM subset, sanitized).
 * Auto-scrolls to the bottom when new messages arrive.
 *
 * @param {object[]} messages        All messages (root + replies). Root-only messages are shown in the list.
 * @param {object}   identity
 * @param {string[]} [typingUsers]   Usernames of peers currently typing
 * @param {object[]} [peers]         Peer list (unused currently, reserved for future)
 * @param {Map}      [reactions]     messageId → Map<emoji, Set<userPubkeyHex>>
 * @param {function} [onReact]       (messageId, emoji) => void
 * @param {function} [onEdit]        (messageId, newContent) => void
 * @param {function} [onDelete]      (messageId) => void
 * @param {function} [onPin]         (message, pinned) => void — pin or unpin a message for the whole room
 * @param {function} [onOpenThread]  (message) => void — open thread panel for a message
 */
export default function ChatMessages({
  messages,
  identity,
  typingUsers = [],
  reactions = new Map(),
  onReact,
  onEdit,
  onDelete,
  onPin,
  onOpenThread,
}) {
  const bottomRef = useRef(null)

  // Only root messages (no parentId) appear in the main list.
  // Reply counts are derived from messages that have a parentId.
  const rootMessages = useMemo(() => messages.filter((m) => !m.parentId), [messages])
  const pinnedMessages = useMemo(
    () => rootMessages.filter((m) => m.pinned).sort((a, b) => b.pinnedAt - a.pinnedAt),
    [rootMessages]
  )
  // For each message with replies: how many, when the latest came, and who replied (latest first)
  const threads = useMemo(() => {
    const byParent = new Map()
    for (const m of messages) {
      if (!m.parentId) continue
      const thread = byParent.get(m.parentId) ?? { count: 0, lastAt: 0, authors: new Map() }
      thread.count++
      thread.lastAt = Math.max(thread.lastAt, m.timestamp)
      const seen = thread.authors.get(m.publicKey)
      if (!seen || seen.at < m.timestamp) thread.authors.set(m.publicKey, { username: m.username, at: m.timestamp })
      byParent.set(m.parentId, thread)
    }
    return byParent
  }, [messages])

  // Scroll to bottom only when root messages (visible in main chat) change —
  // not when thread replies are added (they have parentId and are filtered out).
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [rootMessages, typingUsers])

  if (rootMessages.length === 0 && typingUsers.length === 0) {
    return (
      <div className="messages-empty">
        <p>No messages yet. Say hello! 👋</p>
      </div>
    )
  }

  return (
    <div className="messages-list">
      {pinnedMessages.length > 0 && <PinnedBar messages={pinnedMessages} identity={identity} onPin={onPin} />}
      {rootMessages.map((msg, i) => {
        const isOwn = msg.publicKey === b4a.toString(identity.publicKey, 'hex')
        const displayName = isOwn ? identity.username : msg.username
        const msgReactions = reactions.get(msg.id)
        const myPubkey = b4a.toString(identity.publicKey, 'hex')
        const thread = threads.get(msg.id)
        return (
          <MessageRow
            key={msg.id}
            msg={msg}
            isOwn={isOwn}
            displayName={displayName}
            msgReactions={msgReactions}
            myPubkey={myPubkey}
            onReact={onReact}
            onEdit={onEdit}
            onDelete={onDelete}
            onPin={onPin}
            thread={thread}
            identity={identity}
            onOpenThread={onOpenThread}
            firstOfGroup={!sameGroup(rootMessages[i - 1], msg)}
            lastOfGroup={!sameGroup(msg, rootMessages[i + 1])}
          />
        )
      })}

      {/* Typing indicator */}
      {typingUsers.length > 0 && (
        <div className="typing-indicator" aria-live="polite" aria-label={`${typingUsers.join(', ')} is typing`}>
          <span className="typing-indicator__dots">
            <span />
            <span />
            <span />
          </span>
          <span className="typing-indicator__text">
            {typingUsers.length === 1
              ? `${typingUsers[0]} is typing…`
              : typingUsers.length === 2
                ? `${typingUsers[0]} and ${typingUsers[1]} are typing…`
                : 'Several people are typing…'}
          </span>
        </div>
      )}

      <div ref={bottomRef} />
    </div>
  )
}

function MessageContent({ content }) {
  const html = useMemo(() => renderMarkdown(content), [content])
  return <span className="message-content" dangerouslySetInnerHTML={{ __html: html }} />
}

/** A short plain-text line for a message (in the pinned list). */
function messagePreview(msg) {
  if (msg.type === 'image') return `🖼️ ${msg.fileName ?? 'Image'}`
  const text = msg.content
    .replace(/[*_~`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > 80 ? `${text.slice(0, 80)}…` : text
}

/** Element id of a message in the list, to scroll to it. */
const messageElementId = (msg) => `message-${msg.publicKey}-${msg.id}`

/** Messages of one person closer than this (ms) are shown as one group: the name once, the time on the last. */
const GROUP_WITHIN_MS = 5 * 60 * 1000

/** True when `msg` continues the group of `prev` (same author, soon after). */
function sameGroup(prev, msg) {
  return Boolean(prev && msg) && prev.publicKey === msg.publicKey && msg.timestamp - prev.timestamp < GROUP_WITHIN_MS
}

// ── PinnedBar ─────────────────────────────────────────────────────────────────

function PinnedBar({ messages, identity, onPin }) {
  const [open, setOpen] = useState(false)
  const myPubkey = b4a.toString(identity.publicKey, 'hex')
  return (
    <div className="pinned-bar">
      <button className="pinned-bar__toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        📌 {messages.length} pinned
      </button>
      {open && (
        <ul className="pinned-bar__list">
          {messages.map((msg) => (
            <li key={messageElementId(msg)} className="pinned-bar__item">
              <button
                className="pinned-bar__jump"
                onClick={() => {
                  document
                    .getElementById(messageElementId(msg))
                    ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                  setOpen(false)
                }}
              >
                <span className="pinned-bar__sender">
                  {msg.publicKey === myPubkey ? identity.username : msg.username}
                </span>
                <span className="pinned-bar__text">{messagePreview(msg)}</span>
              </button>
              {onPin && (
                <button
                  className="pinned-bar__unpin"
                  onClick={() => onPin(msg, false)}
                  aria-label="Unpin"
                  title="Unpin"
                >
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ── ThreadSummary ─────────────────────────────────────────────────────────────

/** Who replied, at most this many faces. */
const THREAD_FACES = 3

/** Under a message with replies: who replied, how many, and when the latest came. Opens the thread. */
function ThreadSummary({ thread, onOpen, identity, myPubkey }) {
  const label = `${thread.count} ${thread.count === 1 ? 'reply' : 'replies'}`
  const faces = [...thread.authors.entries()].sort(([, a], [, b]) => b.at - a.at).slice(0, THREAD_FACES)
  return (
    <button
      type="button"
      className="thread-summary"
      onClick={onOpen}
      disabled={!onOpen}
      aria-label={`${label}, last reply ${formatTime(thread.lastAt)}. Open thread`}
    >
      <span className="thread-summary__faces" aria-hidden="true">
        {faces.map(([pubkey, { username }]) => (
          <Avatar
            key={pubkey}
            pubkey={pubkey}
            username={pubkey === myPubkey ? identity.username : username}
            size="sm"
          />
        ))}
      </span>
      <span className="thread-summary__count">{label}</span>
      <span className="thread-summary__last">Last reply {formatTime(thread.lastAt)}</span>
    </button>
  )
}

// ── MessageMenu (kebab) ───────────────────────────────────────────────────────

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '👀']

function MessageMenu({ messageId, replyCount, onReact, onOpenThread, onEdit, onDelete, pinned, onTogglePin }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    function onOutside(e) {
      if (!ref.current?.contains(e.target)) setOpen(false)
    }
    function onEsc(e) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onEsc)
    }
  }, [open])

  return (
    <div className="message-menu-wrap" ref={ref}>
      <button
        className="message-kebab-btn"
        onClick={() => setOpen((v) => !v)}
        aria-label="Message actions"
        aria-haspopup="true"
        aria-expanded={open}
      >
        ···
      </button>
      {open && (
        <div className="message-menu" role="menu">
          {onReact && (
            <div className="message-menu__emoji-row">
              {QUICK_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  className="message-menu__emoji"
                  onClick={() => {
                    onReact(messageId, emoji)
                    setOpen(false)
                  }}
                  aria-label={emoji}
                  role="menuitem"
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          {onOpenThread && (
            <button
              className="message-menu__item"
              onClick={() => {
                onOpenThread()
                setOpen(false)
              }}
              role="menuitem"
            >
              💬 {replyCount > 0 ? `${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}` : 'Reply in thread'}
            </button>
          )}
          {onTogglePin && (
            <button
              className="message-menu__item"
              onClick={() => {
                onTogglePin()
                setOpen(false)
              }}
              role="menuitem"
            >
              📌 {pinned ? 'Unpin' : 'Pin'}
            </button>
          )}
          {onEdit && (
            <button
              className="message-menu__item"
              onClick={() => {
                onEdit()
                setOpen(false)
              }}
              role="menuitem"
            >
              ✏️ Edit
            </button>
          )}
          {onDelete && (
            <button
              className="message-menu__item message-menu__item--danger"
              onClick={() => {
                onDelete()
                setOpen(false)
              }}
              role="menuitem"
            >
              🗑️ Delete
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ── MessageRow ────────────────────────────────────────────────────────────────

function MessageRow({
  msg,
  isOwn,
  displayName,
  msgReactions,
  myPubkey,
  onReact,
  onEdit,
  onDelete,
  onPin,
  thread,
  identity,
  onOpenThread,
  firstOfGroup = true,
  lastOfGroup = true,
}) {
  const rowClass = [
    'message-row',
    isOwn ? 'message-row--own' : 'message-row--remote',
    firstOfGroup ? '' : 'message-row--grouped',
    msg.pinned ? 'message-row--pinned' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const replyCount = thread?.count ?? 0
  const threadSummary = thread ? (
    <ThreadSummary
      thread={thread}
      identity={identity}
      myPubkey={myPubkey}
      onOpen={onOpenThread ? () => onOpenThread(msg) : undefined}
    />
  ) : null
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [lightbox, setLightbox] = useState(false)
  const textareaRef = useRef(null)

  // Focus textarea when edit mode opens
  useEffect(() => {
    if (editing && textareaRef.current) {
      textareaRef.current.focus()
      const len = textareaRef.current.value.length
      textareaRef.current.setSelectionRange(len, len)
    }
  }, [editing])

  function startEdit() {
    setDraft(msg.content)
    setEditing(true)
  }

  function cancelEdit() {
    setEditing(false)
    setDraft(msg.content)
  }

  function confirmEdit() {
    const trimmed = draft.trim()
    if (!trimmed || trimmed === msg.content) {
      cancelEdit()
      return
    }
    onEdit?.(msg.id, trimmed)
    setEditing(false)
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      confirmEdit()
    } else if (e.key === 'Escape') {
      cancelEdit()
    }
  }

  if (msg.deleted) {
    return (
      <div className={rowClass}>
        <div className="message-bubble message-bubble--deleted">
          <span className="message-deleted-label">Message deleted</span>
          <span className="message-time">{formatTime(msg.timestamp)}</span>
          {threadSummary}
        </div>
      </div>
    )
  }

  return (
    <div id={messageElementId(msg)} className={rowClass}>
      <div className="message-bubble" title={lastOfGroup ? undefined : formatTime(msg.timestamp)}>
        {!isOwn && firstOfGroup && <span className="message-sender">{displayName}</span>}

        {editing ? (
          <div className="message-edit-wrap">
            <textarea
              ref={textareaRef}
              className="message-edit-textarea"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={Math.min(6, draft.split('\n').length + 1)}
            />
            <div className="message-edit-actions">
              <span className="message-edit-hint">
                Esc to{' '}
                <button className="message-edit-link" onClick={cancelEdit}>
                  cancel
                </button>{' '}
                · Enter to save
              </span>
              <button className="message-edit-save" onClick={confirmEdit}>
                Save
              </button>
            </div>
          </div>
        ) : msg.type === 'image' ? (
          <div className="message-bubble__body">
            <div className="message-image-wrap">
              <img
                src={msg.imageData}
                alt={msg.fileName ?? 'image'}
                className="message-image"
                loading="lazy"
                onClick={() => setLightbox(true)}
              />
              <span className="message-image-name">{msg.fileName}</span>
            </div>
            {lightbox && (
              <ImageLightbox src={msg.imageData} alt={msg.fileName ?? 'image'} onClose={() => setLightbox(false)} />
            )}
          </div>
        ) : (
          <div className="message-bubble__body">
            <MessageContent content={msg.content} />
          </div>
        )}

        {(lastOfGroup || msg.edited || msg.pinned) && (
          <div className="message-meta">
            {lastOfGroup && <span className="message-time">{formatTime(msg.timestamp)}</span>}
            {msg.edited && <span className="message-edited-label">(edited)</span>}
            {msg.pinned && <span className="message-pinned-label">📌 Pinned</span>}
          </div>
        )}

        {msgReactions && msgReactions.size > 0 && (
          <div className="message-reactions">
            {Array.from(msgReactions.entries()).map(([emoji, users]) => (
              <button
                key={emoji}
                className={`reaction-pill${users.has(myPubkey) ? ' reaction-pill--own' : ''}`}
                onClick={() => onReact?.(msg.id, emoji)}
                aria-label={`${emoji} ${users.size}`}
                title={`${users.size} reaction${users.size !== 1 ? 's' : ''}`}
              >
                {emoji} <span className="reaction-pill__count">{users.size}</span>
              </button>
            ))}
          </div>
        )}

        {threadSummary}

        {/* Kebab menu — replaces separate edit/delete/reaction/thread buttons */}
        {!editing && (onReact || onOpenThread || onPin || (isOwn && (onEdit || onDelete))) && (
          <MessageMenu
            messageId={msg.id}
            replyCount={replyCount}
            onReact={onReact}
            onOpenThread={onOpenThread && !msg.deleted ? () => onOpenThread(msg) : undefined}
            onEdit={isOwn && onEdit && !msg.deleted ? startEdit : undefined}
            onDelete={isOwn && onDelete && !msg.deleted ? () => onDelete(msg.id) : undefined}
            pinned={Boolean(msg.pinned)}
            onTogglePin={onPin ? () => onPin(msg, !msg.pinned) : undefined}
          />
        )}
      </div>
    </div>
  )
}

function formatTime(ts) {
  const date = new Date(ts)
  const now = new Date()
  const isToday =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()

  const timePart = date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  })

  if (isToday) return timePart

  // In the language of the browser, as the time
  const datePart = date.toLocaleDateString(undefined, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })

  return `${datePart} ${timePart}`
}

// ── ImageLightbox ─────────────────────────────────────────────────────────────

function ImageLightbox({ src, alt, onClose }) {
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="lightbox-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="Image preview">
      <img src={src} alt={alt} className="lightbox-img" onClick={(e) => e.stopPropagation()} />
      <button className="lightbox-close" onClick={onClose} aria-label="Close image preview">
        ✕
      </button>
    </div>
  )
}
