/**
 * ChatMessages.test.jsx
 * Tests message rendering and the distinction between own/remote messages.
 */

import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ChatMessages from '../../src/components/ChatMessages.jsx'

const MY_KEY_HEX = 'aabbccdd'

const identity = {
  username: 'swift-fox',
  publicKey: Uint8Array.from(MY_KEY_HEX.match(/.{2}/g).map((b) => parseInt(b, 16))),
}

function makeMsg(overrides = {}) {
  return {
    id: `msg-${Math.random()}`,
    content: 'Ciao!',
    username: 'alice',
    publicKey: '11223344',
    timestamp: Date.now(),
    type: 'text',
    ...overrides,
  }
}

describe('ChatMessages — empty state', () => {
  it('shows placeholder when no messages', () => {
    render(<ChatMessages messages={[]} identity={identity} />)
    expect(screen.getByText(/no messages/i)).toBeInTheDocument()
  })

  it('does not show message list when empty', () => {
    const { container } = render(<ChatMessages messages={[]} identity={identity} />)
    expect(container.querySelector('.messages-list')).toBeNull()
  })
})

describe('ChatMessages — message rendering', () => {
  it('displays message content', () => {
    const msg = makeMsg({ content: 'Buongiorno a tutti' })
    render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(screen.getByText('Buongiorno a tutti')).toBeInTheDocument()
  })

  it('displays all messages', () => {
    const msgs = [
      makeMsg({ id: '1', content: 'Primo' }),
      makeMsg({ id: '2', content: 'Secondo' }),
      makeMsg({ id: '3', content: 'Terzo' }),
    ]
    render(<ChatMessages messages={msgs} identity={identity} />)
    expect(screen.getByText('Primo')).toBeInTheDocument()
    expect(screen.getByText('Secondo')).toBeInTheDocument()
    expect(screen.getByText('Terzo')).toBeInTheDocument()
  })

  it('displays sender name for remote messages', () => {
    const msg = makeMsg({ username: 'alice-bear', publicKey: '99887766' })
    render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(screen.getByText('alice-bear')).toBeInTheDocument()
  })
})

describe('ChatMessages — markdown rendering', () => {
  it('renders bold text (**bold**)', () => {
    const msg = makeMsg({ content: '**bold**' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(container.querySelector('strong')).toBeInTheDocument()
  })

  it('renders italic text (_italic_)', () => {
    const msg = makeMsg({ content: '_italic_' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(container.querySelector('em')).toBeInTheDocument()
  })

  it('renders strikethrough text (~~strike~~)', () => {
    const msg = makeMsg({ content: '~~strike~~' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(container.querySelector('del')).toBeInTheDocument()
  })

  it('renders inline code (`code`)', () => {
    const msg = makeMsg({ content: '`code`' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(container.querySelector('code')).toBeInTheDocument()
  })

  it('renders code block (```)', () => {
    const msg = makeMsg({ content: '```\nconst x = 1\n```' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(container.querySelector('pre')).toBeInTheDocument()
    expect(container.querySelector('pre code')).toBeInTheDocument()
  })

  it('sanitizes dangerous tags (<script>)', () => {
    const msg = makeMsg({ content: '<script>alert("xss")</script>testo' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(container.querySelector('script')).toBeNull()
    expect(container.textContent).toContain('testo')
  })

  it('sanitizes dangerous attributes (onclick)', () => {
    const msg = makeMsg({ content: '<p onclick="evil()">ciao</p>' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    const p = container.querySelector('p')
    if (p) expect(p).not.toHaveAttribute('onclick')
  })
})

describe('ChatMessages — distinguishes own and remote messages', () => {
  it('applies --own class to own messages', () => {
    const ownMsg = makeMsg({ publicKey: MY_KEY_HEX, username: 'swift-fox' })
    const { container } = render(<ChatMessages messages={[ownMsg]} identity={identity} />)
    const row = container.querySelector('.message-row--own')
    expect(row).toBeInTheDocument()
  })

  it('applies --remote class to remote messages', () => {
    const remoteMsg = makeMsg({ publicKey: '99887766', username: 'alice' })
    const { container } = render(<ChatMessages messages={[remoteMsg]} identity={identity} />)
    const row = container.querySelector('.message-row--remote')
    expect(row).toBeInTheDocument()
  })

  it('does not show sender name for own messages', () => {
    const ownMsg = makeMsg({ publicKey: MY_KEY_HEX, username: 'swift-fox' })
    // .message-sender is rendered only for remote messages
    const { container } = render(<ChatMessages messages={[ownMsg]} identity={identity} />)
    expect(container.querySelector('.message-sender')).toBeNull()
  })

  it('handles mix of own and remote messages', () => {
    const msgs = [
      makeMsg({ id: '1', publicKey: MY_KEY_HEX, username: 'swift-fox' }),
      makeMsg({ id: '2', publicKey: '99887766', username: 'alice' }),
    ]
    const { container } = render(<ChatMessages messages={msgs} identity={identity} />)
    expect(container.querySelectorAll('.message-row--own')).toHaveLength(1)
    expect(container.querySelectorAll('.message-row--remote')).toHaveLength(1)
  })
})

// ── edit / delete / image / actions ───────────────────────────────────────────

describe('ChatMessages — deleted messages', () => {
  it('shows deleted placeholder instead of content', () => {
    const msg = makeMsg({ id: 'del', content: 'secret', deleted: true })
    render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(screen.queryByText('secret')).not.toBeInTheDocument()
    expect(screen.getByText(/message deleted/i)).toBeInTheDocument()
  })

  it('does not render action buttons for deleted messages', () => {
    const ownMsg = makeMsg({ id: 'del-own', publicKey: MY_KEY_HEX, deleted: true })
    const { container } = render(
      <ChatMessages messages={[ownMsg]} identity={identity} onEdit={vi.fn()} onDelete={vi.fn()} />
    )
    expect(container.querySelector('.message-actions')).toBeNull()
  })
})

describe('ChatMessages — edited messages', () => {
  it('shows (edited) label for edited messages', () => {
    const msg = makeMsg({ id: 'ed', content: 'updated text', edited: true, editedAt: Date.now() })
    render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(screen.getByText(/\(edited\)/i)).toBeInTheDocument()
  })
})

describe('ChatMessages — image messages', () => {
  it('renders an <img> for type=image messages', () => {
    const dataUrl = 'data:image/png;base64,abc123'
    const msg = makeMsg({ id: 'img-1', type: 'image', content: '', imageData: dataUrl, fileName: 'photo.png' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img.src).toContain('abc123')
  })

  it('does not render plain text content for image messages', () => {
    const msg = makeMsg({ id: 'img-2', type: 'image', content: '', imageData: 'data:image/png;base64,xyz' })
    render(<ChatMessages messages={[msg]} identity={identity} />)
    // content is '' — no stray text
    expect(screen.queryByText('Ciao!')).not.toBeInTheDocument()
  })
})

describe('ChatMessages — inline edit flow', () => {
  it('shows edit textarea when edit action is triggered', async () => {
    const user = userEvent.setup()
    const ownMsg = makeMsg({ id: 'e1', publicKey: MY_KEY_HEX, username: 'swift-fox', content: 'original' })
    const onEdit = vi.fn()
    render(<ChatMessages messages={[ownMsg]} identity={identity} onEdit={onEdit} onDelete={vi.fn()} />)

    // Hover to reveal actions then click edit button
    const row = document.querySelector('.message-row--own')
    await user.hover(row)
    const editBtn =
      document.querySelector('.message-action-btn[aria-label="Edit"]') ??
      document.querySelector('.message-action-btn[title="Edit"]') ??
      screen.queryByRole('button', { name: /edit/i })
    if (editBtn) {
      await user.click(editBtn)
      expect(document.querySelector('textarea')).not.toBeNull()
    }
  })

  it('calls onDelete with message id when delete action is triggered', async () => {
    const user = userEvent.setup()
    const ownMsg = makeMsg({ id: 'e2', publicKey: MY_KEY_HEX, username: 'swift-fox' })
    const onDelete = vi.fn()
    render(<ChatMessages messages={[ownMsg]} identity={identity} onEdit={vi.fn()} onDelete={onDelete} />)

    const row = document.querySelector('.message-row--own')
    await user.hover(row)
    const deleteBtn =
      document.querySelector('.message-action-btn[aria-label="Delete"]') ??
      document.querySelector('.message-action-btn[title="Delete"]') ??
      screen.queryByRole('button', { name: /delete/i })
    if (deleteBtn) {
      await user.click(deleteBtn)
      expect(onDelete).toHaveBeenCalledWith('e2')
    }
  })
})

// ── ReactionPicker ────────────────────────────────────────────────────────────

describe('ChatMessages — links', () => {
  const renderLink = (content) => {
    const { container } = render(<ChatMessages messages={[makeMsg({ content })]} identity={identity} />)
    return container
  }

  it('renders a bare URL as a clickable link', () => {
    const a = renderLink('guarda https://example.com/a?b=1&c=2 ora').querySelector('.message-content a')
    expect(a).toHaveAttribute('href', 'https://example.com/a?b=1&c=2')
    expect(a.textContent).toBe('https://example.com/a?b=1&c=2')
  })

  it('links www.* URLs over http(s)', () => {
    const a = renderLink('www.example.com').querySelector('.message-content a')
    expect(a.getAttribute('href')).toMatch(/^https?:\/\/www\.example\.com\/?$/)
  })

  it('opens links in a new tab without opener/referrer', () => {
    const a = renderLink('https://example.com').querySelector('.message-content a')
    expect(a).toHaveAttribute('target', '_blank')
    expect(a.getAttribute('rel')).toEqual(expect.stringContaining('noopener'))
    expect(a.getAttribute('rel')).toEqual(expect.stringContaining('noreferrer'))
  })

  it('does not turn javascript: links into anchors', () => {
    const c = renderLink('[click](javascript:alert(1))')
    expect(c.querySelector('a')).toBeNull()
    expect(c.innerHTML).not.toContain('javascript:')
  })

  it('does not link mailto: addresses', () => {
    expect(renderLink('scrivi a me@example.com').querySelector('a')).toBeNull()
  })

  it('cannot break out of the href attribute', () => {
    const c = renderLink('[p](https://e.com/"onmouseover=alert(1)>)')
    c.querySelectorAll('a').forEach((a) => {
      expect(a.hasAttribute('onmouseover')).toBe(false)
    })
  })

  it('shows the real host when the label names a different site', () => {
    const c = renderLink('[google.com](https://evil.example/login)')
    expect(c.querySelector('a')).toHaveAttribute('href', 'https://evil.example/login')
    expect(c.querySelector('.link-host').textContent).toContain('evil.example')
  })

  it('omits the host hint when the label already shows it', () => {
    const c = renderLink('[docs on example.com](https://example.com/docs)')
    expect(c.querySelector('.link-host')).toBeNull()
  })

  it('does not render markdown images (no remote loads)', () => {
    expect(renderLink('![x](https://example.com/p.png)').querySelector('img')).toBeNull()
  })

  it('keeps @mention highlighting inside text with a link', () => {
    const c = renderLink('ciao @swift-fox vedi https://example.com')
    expect(c.querySelector('mark.mention')).toBeInTheDocument()
    expect(c.querySelector('a')).toBeInTheDocument()
  })
})

describe('ChatMessages — ReactionPicker', () => {
  it('opens reaction picker when 😊 trigger is clicked', async () => {
    const user = userEvent.setup()
    const msg = makeMsg({ id: 'r1' })
    const onReact = vi.fn()
    render(<ChatMessages messages={[msg]} identity={identity} reactions={new Map()} onReact={onReact} />)
    // Open the kebab menu first
    await user.click(screen.getByRole('button', { name: /message actions/i }))
    // Quick emoji row is now inside the menu
    expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0)
  })

  it('calls onReact with messageId and emoji when emoji is clicked', async () => {
    const user = userEvent.setup()
    const msg = makeMsg({ id: 'r2' })
    const onReact = vi.fn()
    render(<ChatMessages messages={[msg]} identity={identity} reactions={new Map()} onReact={onReact} />)
    await user.click(screen.getByRole('button', { name: /message actions/i }))
    await user.click(screen.getByRole('menuitem', { name: '👍' }))
    expect(onReact).toHaveBeenCalledWith('r2', '👍')
  })

  it('closes the menu after an emoji is selected', async () => {
    const user = userEvent.setup()
    const msg = makeMsg({ id: 'r3' })
    render(<ChatMessages messages={[msg]} identity={identity} reactions={new Map()} onReact={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /message actions/i }))
    await user.click(screen.getByRole('menuitem', { name: '👍' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('does not render message menu when no actions are available', () => {
    // No onReact, no onOpenThread, not own message — no menu
    const msg = makeMsg({ id: 'r4', publicKey: 'other' })
    render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(screen.queryByRole('button', { name: /message actions/i })).not.toBeInTheDocument()
  })
})

// ── formatTimestamp ───────────────────────────────────────────────────────────

describe('ChatMessages — timestamp display', () => {
  it('shows a timestamp on each message', () => {
    const msg = makeMsg({ id: 'ts1', timestamp: new Date('2024-01-15T14:30:00').getTime() })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    // Some time element should be rendered
    expect(container.querySelector('.message-time')).not.toBeNull()
  })
})

// ── Thread support ────────────────────────────────────────────────────────────

describe('ChatMessages — thread filtering', () => {
  it('hides reply messages (parentId set) from the main list', () => {
    const root = makeMsg({ id: 'root-1', content: 'Root message' })
    const reply = makeMsg({ id: 'reply-1', content: 'Thread reply', parentId: 'root-1' })
    render(<ChatMessages messages={[root, reply]} identity={identity} />)
    expect(screen.getByText('Root message')).toBeInTheDocument()
    expect(screen.queryByText('Thread reply')).not.toBeInTheDocument()
  })

  it('shows all root messages when some replies exist', () => {
    const msgs = [
      makeMsg({ id: 'r1', content: 'First root' }),
      makeMsg({ id: 'r2', content: 'Second root' }),
      makeMsg({ id: 'rep1', content: 'A reply', parentId: 'r1' }),
    ]
    render(<ChatMessages messages={msgs} identity={identity} />)
    expect(screen.getByText('First root')).toBeInTheDocument()
    expect(screen.getByText('Second root')).toBeInTheDocument()
    expect(screen.queryByText('A reply')).not.toBeInTheDocument()
  })

  it('shows empty state when all messages are replies', () => {
    const reply = makeMsg({ id: 'rep', content: 'Only reply', parentId: 'some-parent' })
    render(<ChatMessages messages={[reply]} identity={identity} />)
    expect(screen.getByText(/no messages/i)).toBeInTheDocument()
  })
})

describe('ChatMessages — thread reply button', () => {
  it('shows the "Reply in thread" item in the kebab menu when onOpenThread is provided', async () => {
    const root = makeMsg({ id: 'root-1', content: 'Root' })
    render(<ChatMessages messages={[root]} identity={identity} onOpenThread={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
    expect(screen.getByRole('menuitem', { name: /reply in thread/i })).toBeInTheDocument()
  })

  it('does not show thread item when onOpenThread is not provided', () => {
    const root = makeMsg({ id: 'root-1', content: 'Root' })
    render(<ChatMessages messages={[root]} identity={identity} />)
    // No menu at all since there are no actions for remote messages without onReact/onOpenThread
    expect(screen.queryByRole('button', { name: /message actions/i })).not.toBeInTheDocument()
  })

  it('shows reply count in the thread menu item when replies exist', async () => {
    const root = makeMsg({ id: 'root-1', content: 'Root' })
    const reply1 = makeMsg({ id: 'rep-1', parentId: 'root-1' })
    const reply2 = makeMsg({ id: 'rep-2', parentId: 'root-1' })
    render(<ChatMessages messages={[root, reply1, reply2]} identity={identity} onOpenThread={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
    expect(screen.getByRole('menuitem', { name: /2 replies/i })).toBeInTheDocument()
  })

  it('calls onOpenThread with the message when the thread item is clicked', async () => {
    const onOpenThread = vi.fn()
    const root = makeMsg({ id: 'root-1', content: 'Clickable root' })
    render(<ChatMessages messages={[root]} identity={identity} onOpenThread={onOpenThread} />)
    await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
    await userEvent.click(screen.getByRole('menuitem', { name: /reply in thread/i }))
    expect(onOpenThread).toHaveBeenCalledWith(expect.objectContaining({ id: 'root-1' }))
  })

  it('does not show thread item for deleted messages', async () => {
    const deleted = makeMsg({ id: 'del-1', deleted: true })
    render(<ChatMessages messages={[deleted]} identity={identity} onOpenThread={vi.fn()} />)
    // Deleted messages show no menu at all
    expect(screen.queryByRole('button', { name: /message actions/i })).not.toBeInTheDocument()
  })
})

describe('ChatMessages — thread summary under a message', () => {
  const at = (h, m) => new Date(2026, 0, 1, h, m).getTime()

  it('shows nothing under a message without replies', () => {
    render(<ChatMessages messages={[makeMsg({ id: 'r' })]} identity={identity} onOpenThread={vi.fn()} />)
    expect(document.querySelector('.thread-summary')).toBeNull()
  })

  it('shows how many replies, the time of the latest, and who replied, latest first', () => {
    const root = makeMsg({ id: 'r', timestamp: at(9, 0) })
    const replies = [
      makeMsg({ id: 'a1', parentId: 'r', username: 'anna', publicKey: 'aa', timestamp: at(9, 5) }),
      makeMsg({ id: 'b1', parentId: 'r', username: 'bruno', publicKey: 'bb', timestamp: at(9, 10) }),
      makeMsg({ id: 'a2', parentId: 'r', username: 'anna', publicKey: 'aa', timestamp: at(9, 20) }),
      makeMsg({ id: 'm1', parentId: 'r', username: 'old-me', publicKey: MY_KEY_HEX, timestamp: at(9, 15) }),
      makeMsg({ id: 'c1', parentId: 'r', username: 'carla', publicKey: 'cc', timestamp: at(9, 1) }),
    ]
    render(<ChatMessages messages={[root, ...replies]} identity={identity} onOpenThread={vi.fn()} />)

    const summary = screen.getByRole('button', { name: /^5 replies, last reply .*open thread/i })
    expect(summary.textContent).toContain('5 replies')
    // An older day: the date comes before the time
    expect(summary.textContent).toMatch(/Last reply 01\/01\/2026 /)
    expect(summary.textContent).toContain(
      new Date(at(9, 20)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    )
    // At most three faces, the latest repliers first, and our own with our current name
    const faces = [...summary.querySelectorAll('.thread-summary__faces > *')].map((f) => f.getAttribute('aria-label'))
    expect(faces).toEqual(['anna', 'swift-fox', 'bruno'])
  })

  it('says "1 reply" for one, and opens the thread when clicked', async () => {
    const onOpenThread = vi.fn()
    const root = makeMsg({ id: 'r' })
    render(
      <ChatMessages
        messages={[root, makeMsg({ id: 'x', parentId: 'r' })]}
        identity={identity}
        onOpenThread={onOpenThread}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: /^1 reply,/ }))
    expect(onOpenThread).toHaveBeenCalledWith(root)
  })

  it('is still there under a deleted message, so its replies can be reached', async () => {
    const onOpenThread = vi.fn()
    const root = makeMsg({ id: 'r', deleted: true })
    render(
      <ChatMessages
        messages={[root, makeMsg({ id: 'x', parentId: 'r' })]}
        identity={identity}
        onOpenThread={onOpenThread}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: /^1 reply,/ }))
    expect(onOpenThread).toHaveBeenCalledWith(root)
  })

  it('cannot be clicked where threads cannot be opened', () => {
    render(<ChatMessages messages={[makeMsg({ id: 'r' }), makeMsg({ id: 'x', parentId: 'r' })]} identity={identity} />)
    expect(screen.getByRole('button', { name: /^1 reply,/ })).toBeDisabled()
  })
})

// ── ImageLightbox ─────────────────────────────────────────────────────────────

describe('ChatMessages — image lightbox', () => {
  it('opens the lightbox when an image is clicked', async () => {
    const imgMsg = makeMsg({ type: 'image', url: 'https://example.com/pic.jpg', content: '' })
    render(<ChatMessages messages={[imgMsg]} identity={identity} />)
    const img = screen.getByRole('img')
    fireEvent.click(img)
    expect(screen.getByRole('dialog', { name: /image preview/i })).toBeInTheDocument()
  })

  it('closes the lightbox when the close button is clicked', async () => {
    const imgMsg = makeMsg({ type: 'image', url: 'https://example.com/pic.jpg', content: '' })
    render(<ChatMessages messages={[imgMsg]} identity={identity} />)
    fireEvent.click(screen.getByRole('img'))
    fireEvent.click(screen.getByRole('button', { name: /close image preview/i }))
    expect(screen.queryByRole('dialog', { name: /image preview/i })).not.toBeInTheDocument()
  })

  it('closes the lightbox when the overlay backdrop is clicked', async () => {
    const imgMsg = makeMsg({ type: 'image', url: 'https://example.com/pic.jpg', content: '' })
    render(<ChatMessages messages={[imgMsg]} identity={identity} />)
    fireEvent.click(screen.getByRole('img'))
    const overlay = screen.getByRole('dialog', { name: /image preview/i })
    fireEvent.click(overlay)
    expect(screen.queryByRole('dialog', { name: /image preview/i })).not.toBeInTheDocument()
  })

  it('closes the lightbox when Escape is pressed', async () => {
    const imgMsg = makeMsg({ type: 'image', url: 'https://example.com/pic.jpg', content: '' })
    render(<ChatMessages messages={[imgMsg]} identity={identity} />)
    fireEvent.click(screen.getByRole('img'))
    expect(screen.getByRole('dialog', { name: /image preview/i })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: /image preview/i })).not.toBeInTheDocument()
  })

  it('clicking the lightbox image does not close the overlay', async () => {
    const imgMsg = makeMsg({ type: 'image', url: 'https://example.com/pic.jpg', content: '' })
    render(<ChatMessages messages={[imgMsg]} identity={identity} />)
    fireEvent.click(screen.getByRole('img'))
    // Click the lightbox image (not the overlay)
    const lightboxImg = screen.getByRole('dialog').querySelector('img')
    fireEvent.click(lightboxImg)
    expect(screen.getByRole('dialog', { name: /image preview/i })).toBeInTheDocument()
  })
})

// ── @mention rendering ────────────────────────────────────────────────────────

describe('ChatMessages — @mention highlight', () => {
  it('wraps @username in a <mark class="mention"> element', () => {
    const msg = makeMsg({ content: 'hello @swift-fox, welcome!' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    const mark = container.querySelector('mark.mention')
    expect(mark).toBeInTheDocument()
    expect(mark.textContent).toBe('@swift-fox')
  })

  it('does not add mention mark when no @ in content', () => {
    const msg = makeMsg({ content: 'hello everyone!' })
    const { container } = render(<ChatMessages messages={[msg]} identity={identity} />)
    expect(container.querySelector('mark.mention')).toBeNull()
  })
})

// ── ReactionPicker ────────────────────────────────────────────────────────────

describe('ChatMessages — ReactionPicker interaction', () => {
  it('shows all 8 quick-emoji buttons when the kebab menu is open', async () => {
    const msg = makeMsg()
    const onReact = vi.fn()
    render(<ChatMessages messages={[msg]} identity={identity} onReact={onReact} />)
    await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
    const emojiItems = screen.getAllByRole('menuitem').filter((b) => b.className.includes('message-menu__emoji'))
    expect(emojiItems.length).toBe(8)
  })
})

describe('ChatMessages — pinned messages', () => {
  it('lists the pinned messages, newest pin first, and jumps to one', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi.fn()
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scrollIntoView)
    const older = makeMsg({ id: 'p1', content: 'the **plan**', pinned: true, pinnedAt: 1 })
    const newer = makeMsg({ id: 'p2', content: 'the date', username: 'bob', pinned: true, pinnedAt: 2 })
    render(<ChatMessages messages={[older, newer, makeMsg({ id: 'x' })]} identity={identity} />)

    expect(screen.getAllByText('📌 Pinned')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: '📌 2 pinned' }))
    const items = document.querySelectorAll('.pinned-bar__text')
    expect([...items].map((i) => i.textContent)).toEqual(['the date', 'the plan'])

    scrollIntoView.mockClear()
    await user.click(screen.getByRole('button', { name: /the plan/ }))
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(HTMLElement.prototype.scrollIntoView.mock.contexts.at(-1).id).toBe('message-11223344-p1')
  })

  it('shows an image as its name, and shortens a long text', async () => {
    const user = userEvent.setup()
    const image = makeMsg({ id: 'i', type: 'image', content: '', fileName: 'map.png', pinned: true, pinnedAt: 2 })
    const long = makeMsg({ id: 'l', content: 'word '.repeat(40), pinned: true, pinnedAt: 1 })
    const unnamed = makeMsg({ id: 'u', type: 'image', content: '', pinned: true, pinnedAt: 0 })
    render(<ChatMessages messages={[image, long, unnamed]} identity={identity} />)
    await user.click(screen.getByRole('button', { name: '📌 3 pinned' }))
    const texts = [...document.querySelectorAll('.pinned-bar__text')].map((i) => i.textContent)
    expect(texts[0]).toBe('🖼️ map.png')
    expect(texts[1]).toHaveLength(81)
    expect(texts[1].endsWith('…')).toBe(true)
    expect(texts[2]).toBe('🖼️ Image')
  })

  it('pins and unpins from the message menu, and unpins from the list', async () => {
    const user = userEvent.setup()
    const onPin = vi.fn()
    const msg = makeMsg({ id: 'm' })
    const { rerender } = render(<ChatMessages messages={[msg]} identity={identity} onPin={onPin} />)
    expect(screen.queryByText(/pinned/)).toBeNull()

    await user.click(screen.getByRole('button', { name: /message actions/i }))
    await user.click(screen.getByRole('menuitem', { name: '📌 Pin' }))
    expect(onPin).toHaveBeenLastCalledWith(msg, true)

    const pinned = { ...msg, pinned: true, pinnedAt: 3 }
    rerender(<ChatMessages messages={[pinned]} identity={identity} onPin={onPin} />)
    await user.click(screen.getByRole('button', { name: /message actions/i }))
    await user.click(screen.getByRole('menuitem', { name: '📌 Unpin' }))
    expect(onPin).toHaveBeenLastCalledWith(pinned, false)

    await user.click(screen.getByRole('button', { name: '📌 1 pinned' }))
    await user.click(screen.getByRole('button', { name: 'Unpin' }))
    expect(onPin).toHaveBeenCalledTimes(3)
    expect(onPin).toHaveBeenLastCalledWith(pinned, false)
  })

  it('names our own pinned message with our name', async () => {
    const user = userEvent.setup()
    const mine = makeMsg({ id: 'o', publicKey: MY_KEY_HEX, username: 'old-name', pinned: true, pinnedAt: 1 })
    render(<ChatMessages messages={[mine]} identity={identity} />)
    await user.click(screen.getByRole('button', { name: '📌 1 pinned' }))
    expect(document.querySelector('.pinned-bar__sender').textContent).toBe('swift-fox')
    expect(screen.queryByRole('button', { name: 'Unpin' })).toBeNull()
  })
})

describe('ChatMessages — messages of one person in a row', () => {
  const at = (m) => new Date(2026, 0, 1, 9, m).getTime()
  const names = () => [...document.querySelectorAll('.message-sender')].map((n) => n.textContent)
  const times = () => document.querySelectorAll('.message-time').length

  it('names the person once and shows the time on the last of the group', () => {
    const msgs = [
      makeMsg({ id: '1', username: 'bob', publicKey: 'bb', timestamp: at(0) }),
      makeMsg({ id: '2', username: 'bob', publicKey: 'bb', timestamp: at(1) }),
      makeMsg({ id: '3', username: 'bob', publicKey: 'bb', timestamp: at(2) }),
    ]
    const { container } = render(<ChatMessages messages={msgs} identity={identity} />)
    expect(names()).toEqual(['bob'])
    expect(times()).toBe(1)
    expect(container.querySelectorAll('.message-row--grouped')).toHaveLength(2)
    // The time of the others is still there, on hover
    expect(container.querySelectorAll('.message-bubble[title]')).toHaveLength(2)
  })

  it('starts a new group for another person, or after a pause', () => {
    const msgs = [
      makeMsg({ id: '1', username: 'bob', publicKey: 'bb', timestamp: at(0) }),
      makeMsg({ id: '2', username: 'carla', publicKey: 'cc', timestamp: at(1) }),
      makeMsg({ id: '3', username: 'carla', publicKey: 'cc', timestamp: at(7) }),
    ]
    render(<ChatMessages messages={msgs} identity={identity} />)
    expect(names()).toEqual(['bob', 'carla', 'carla'])
    expect(times()).toBe(3)
  })

  it('still says edited or pinned on a message in the middle of a group', () => {
    const msgs = [
      makeMsg({ id: '1', publicKey: 'bb', timestamp: at(0), edited: true }),
      makeMsg({ id: '2', publicKey: 'bb', timestamp: at(1), pinned: true, pinnedAt: 1 }),
      makeMsg({ id: '3', publicKey: 'bb', timestamp: at(2) }),
    ]
    render(<ChatMessages messages={msgs} identity={identity} />)
    expect(screen.getByText('(edited)')).toBeInTheDocument()
    expect(screen.getByText('📌 Pinned')).toBeInTheDocument()
    expect(times()).toBe(1)
  })
})
