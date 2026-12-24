import React, { useState } from 'react'
import '../styles/channel-header.css'

/** Outline icons, in the colour of the button (the same set as the message input). */
const ICON_PATHS = {
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM21 21l-4.3-4.3',
  video: 'M15 10l5-3v10l-5-3M4 6h11v12H4z',
}

function Icon({ name }) {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
      <path
        d={ICON_PATHS[name]}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * ChannelHeader — 48px top bar for the active channel.
 *
 * Shows: channel prefix + name | optional topic | action buttons.
 *
 * @param {string}   channelName
 * @param {boolean}  [isPrivate=false]     Shows lock icon instead of #
 * @param {boolean}  [callActive=false]    Video call in progress
 * @param {string}   [topic]              Optional channel description
 * @param {function} [onSetTopic]         If provided, shows edit button for topic
 * @param {function} [onStartCall]
 * @param {function} [onSearch]
 */
export default function ChannelHeader({
  channelName,
  isPrivate = false,
  callActive = false,
  topic,
  onSetTopic,
  onStartCall,
  onSearch,
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  function startEdit() {
    setDraft(topic ?? '')
    setEditing(true)
  }

  function commitEdit() {
    onSetTopic?.(draft.trim())
    setEditing(false)
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter') commitEdit()
    if (e.key === 'Escape') setEditing(false)
  }

  return (
    <div className="channel-header">
      {/* Prefix */}
      <span className="channel-header__prefix" aria-hidden="true">
        {isPrivate ? '🔒' : '#'}
      </span>

      {/* Channel name + topic */}
      <div className="channel-header__title">
        <span className="channel-header__name">{channelName}</span>
        {editing ? (
          <input
            className="channel-header__topic-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitEdit}
            onKeyDown={handleKeyDown}
            placeholder="Add a description…"
            maxLength={120}
            autoFocus
          />
        ) : (
          topic && <span className="channel-header__topic">{topic}</span>
        )}
      </div>

      {/* Action buttons */}
      <div className="channel-header__actions" role="toolbar" aria-label="Channel actions">
        {onSetTopic && !editing && (
          <button
            className="channel-header__btn"
            onClick={startEdit}
            title={topic ? 'Edit description' : 'Add description'}
            aria-label={topic ? 'Edit channel description' : 'Add channel description'}
          >
            <Icon name="edit" />
          </button>
        )}

        {onSearch && (
          <button className="channel-header__btn" onClick={onSearch} title="Search in channel" aria-label="Search">
            <Icon name="search" />
          </button>
        )}

        {onStartCall && (
          <button
            className={['channel-header__btn', callActive ? 'channel-header__btn--call-active' : ''].join(' ')}
            onClick={onStartCall}
            title={callActive ? 'Video call in progress' : 'Start video call'}
            aria-label={callActive ? 'Video call in progress' : 'Start video call'}
            aria-pressed={callActive}
          >
            <Icon name="video" />
          </button>
        )}
      </div>
    </div>
  )
}
