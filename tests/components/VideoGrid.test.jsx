/**
 * VideoGrid.test.jsx
 * Tests the two layouts (grid / spotlight), the toggle, the thumbnail strip, the avatar and the speaking highlight.
 * jsdom has no layout: the area measures the fallback size of useElementSize (960×540).
 */

import React from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import VideoGrid from '../../src/components/VideoGrid.jsx'
import { useSpeaking } from '../../src/webrtc/useSpeaking.js'

vi.mock('../../src/webrtc/useSpeaking.js', () => ({ useSpeaking: vi.fn(() => false) }))

// jsdom does not support HTMLVideoElement.srcObject — we stub it
Object.defineProperty(HTMLVideoElement.prototype, 'srcObject', {
  set() {},
  get() {
    return null
  },
})

// ── Fake stream ────────────────────────────────────────────────────────────────

function makeFakeStream() {
  return { id: Math.random().toString() }
}

// ── Default props ─────────────────────────────────────────────────────────────

function setup(overrides = {}) {
  const defaults = {
    localStream: makeFakeStream(),
    remoteStreams: {},
    peers: [],
    localUsername: 'swift-fox',
    showStats: false,
    peerStats: {},
    layout: 'grid',
    spotlightKey: null,
    onLayoutChange: vi.fn(),
    onSpotlightChange: vi.fn(),
  }
  const props = { ...defaults, ...overrides }
  render(<VideoGrid {...props} />)
  return props
}

// ── Layout grid — solo ────────────────────────────────────────────────────────

describe('VideoGrid — layout grid, solo', () => {
  it('displays local tile when no remote peers', () => {
    setup()
    expect(screen.getByText(/swift-fox.*you/i)).toBeInTheDocument()
  })

  it('does not show layout toggle button when no remote peers', () => {
    setup()
    expect(screen.queryByTitle(/layout/i)).toBeNull()
  })

  it('shows only your own tile when alone', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{}}
        peers={[]}
        localUsername="swift-fox"
        showStats={false}
        peerStats={{}}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    expect(container.querySelectorAll('.video-tile')).toHaveLength(1)
  })
})

// ── Layout grid — with remote peers ───────────────────────────────────────────

describe('VideoGrid — layout grid, with remote peers', () => {
  const peer1 = { id: 'peer-1', username: 'alice' }
  const peer2 = { id: 'peer-2', username: 'bob' }

  it('displays remote peer tiles', () => {
    setup({
      peers: [peer1, peer2],
      remoteStreams: {
        'peer-1': makeFakeStream(),
        'peer-2': makeFakeStream(),
      },
    })
    expect(screen.getByText('alice')).toBeInTheDocument()
    expect(screen.getByText('bob')).toBeInTheDocument()
  })

  it('puts your own tile last, in the same grid as the others', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream(), 'peer-2': makeFakeStream() }}
        peers={[peer1, peer2]}
        localUsername="swift-fox"
        showStats={false}
        peerStats={{}}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    const tiles = [...container.querySelectorAll('.video-tile--grid')]
    expect(tiles).toHaveLength(3)
    expect(tiles[2].textContent).toContain('swift-fox')
    // Same size for everybody
    expect(new Set(tiles.map((t) => `${t.style.width}x${t.style.height}`)).size).toBe(1)
  })

  it('never overlaps the tiles', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={Object.fromEntries([1, 2, 3, 4].map((n) => [`p${n}`, makeFakeStream()]))}
        peers={[1, 2, 3, 4].map((n) => ({ id: `p${n}`, username: `user${n}` }))}
        localUsername="swift-fox"
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    const boxes = [...container.querySelectorAll('.video-tile')].map((t) => ({
      l: parseFloat(t.style.left),
      t: parseFloat(t.style.top),
      r: parseFloat(t.style.left) + parseFloat(t.style.width),
      b: parseFloat(t.style.top) + parseFloat(t.style.height),
    }))
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        expect(a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b).toBe(false)
      }
    }
  })

  it('displays layout toggle button when remote peers are present', () => {
    setup({
      peers: [peer1],
      remoteStreams: { 'peer-1': makeFakeStream() },
    })
    expect(screen.getByTitle(/spotlight layout/i)).toBeInTheDocument()
  })

  it('calls onLayoutChange with "spotlight" on toggle click', async () => {
    const user = userEvent.setup()
    const { onLayoutChange } = setup({
      peers: [peer1],
      remoteStreams: { 'peer-1': makeFakeStream() },
      layout: 'grid',
    })
    await user.click(screen.getByTitle(/spotlight layout/i))
    expect(onLayoutChange).toHaveBeenCalledWith('spotlight')
  })
})

// ── Layout spotlight ───────────────────────────────────────────────────────────

describe('VideoGrid — layout spotlight', () => {
  const peer1 = { id: 'peer-1', username: 'alice' }
  const peer2 = { id: 'peer-2', username: 'bob' }

  function spotlightSetup(overrides = {}) {
    return setup({
      peers: [peer1, peer2],
      remoteStreams: {
        'peer-1': makeFakeStream(),
        'peer-2': makeFakeStream(),
      },
      layout: 'spotlight',
      spotlightKey: 'peer-1',
      ...overrides,
    })
  }

  it('uses video-container--spotlight class', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream(), 'peer-2': makeFakeStream() }}
        peers={[peer1, peer2]}
        localUsername="swift-fox"
        showStats={false}
        peerStats={{}}
        layout="spotlight"
        spotlightKey="peer-1"
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    expect(container.querySelector('.video-container--spotlight')).toBeInTheDocument()
  })

  it('displays spotlight peer in main panel', () => {
    spotlightSetup()
    const main = document.querySelector('.video-tile--main')
    expect(main).toBeInTheDocument()
    expect(main.textContent).toContain('alice')
  })

  it('displays other peers in the strip', () => {
    spotlightSetup()
    const strip = [...document.querySelectorAll('.video-tile--strip')]
    expect(strip.map((t) => t.textContent).join(' ')).toContain('bob')
  })

  it('displays your own tile in the strip', () => {
    spotlightSetup()
    const strip = [...document.querySelectorAll('.video-tile--strip')]
    expect(strip.at(-1).textContent).toContain('swift-fox')
  })

  it('makes the main tile fill the area next to the strip', () => {
    spotlightSetup()
    const main = document.querySelector('.video-tile--main')
    // Fallback area 960×540: a side strip, so the main tile takes the full height
    expect(main.style.height).toBe('528px')
  })

  it('toggle in spotlight mode calls onLayoutChange with "grid"', async () => {
    const user = userEvent.setup()
    const { onLayoutChange } = spotlightSetup()
    await user.click(screen.getByTitle(/grid layout/i))
    expect(onLayoutChange).toHaveBeenCalledWith('grid')
  })

  it('click on a strip tile calls onSpotlightChange with peerId', async () => {
    const user = userEvent.setup()
    const { onSpotlightChange } = spotlightSetup()
    await user.click(document.querySelector('.video-tile--clickable'))
    expect(onSpotlightChange).toHaveBeenCalledWith('peer-2')
  })

  it('your own tile in the strip is not clickable', () => {
    spotlightSetup()
    const localTile = [...document.querySelectorAll('.video-tile--strip')].find((t) =>
      t.textContent.includes('swift-fox')
    )
    expect(localTile).not.toHaveClass('video-tile--clickable')
  })

  it('shows a "+N" tile for the people that do not fit in the strip, which goes back to the grid', async () => {
    const user = userEvent.setup()
    const ids = [1, 2, 3, 4, 5, 6].map((n) => `p${n}`)
    const { onLayoutChange } = setup({
      peers: ids.map((id) => ({ id, username: id })),
      remoteStreams: Object.fromEntries(ids.map((id) => [id, makeFakeStream()])),
      layout: 'spotlight',
      spotlightKey: 'p1',
    })
    // 5 places in the strip: 3 people, the "+N" tile and you (6 peers, one of them in the main tile)
    expect(document.querySelectorAll('.video-tile--strip')).toHaveLength(4)
    const more = document.querySelector('.video-tile--more')
    expect(more.textContent).toBe('+2')
    expect([...document.querySelectorAll('.video-tile--strip')].at(-1).textContent).toContain('swift-fox')
    await user.click(more)
    expect(onLayoutChange).toHaveBeenCalledWith('grid')
  })

  it('has no "+N" tile when everybody fits', () => {
    spotlightSetup()
    expect(document.querySelector('.video-tile--more')).toBeNull()
  })
})

// ── Own camera off, speaking, timer ───────────────────────────────────────────

describe('VideoGrid — a screen shared by somebody who has no camera or microphone in the call', () => {
  const sharer = { id: 'peer-1', username: 'alice' }
  const withScreenOnly = (overrides = {}) =>
    setup({
      peers: [sharer],
      remoteStreams: {},
      remoteScreens: { 'peer-1': makeFakeStream() },
      ...overrides,
    })

  it('shows the layout toggle', () => {
    withScreenOnly()
    expect(document.querySelector('.video-layout-toggle')).toBeInTheDocument()
  })

  it('puts the screen in the big tile in spotlight', () => {
    withScreenOnly({ layout: 'spotlight', spotlightKey: 'peer-1' })
    expect(document.querySelector('.video-tile--main').textContent).toContain('alice (screen)')
  })

  it('falls back to the screen when the spotlight points at nobody in the call', () => {
    withScreenOnly({ layout: 'spotlight', spotlightKey: 'gone' })
    expect(document.querySelector('.video-tile--main').textContent).toContain('alice (screen)')
  })
})

describe('VideoGrid — choosing what is in the big place', () => {
  const peer1 = { id: 'peer-1', username: 'alice' }
  const peer2 = { id: 'peer-2', username: 'bob' }
  const sharing = (overrides = {}) =>
    setup({
      peers: [peer1, peer2],
      remoteStreams: { 'peer-1': makeFakeStream(), 'peer-2': makeFakeStream() },
      remoteScreens: { 'peer-1': makeFakeStream() },
      layout: 'spotlight',
      spotlightKey: 'peer-1:screen',
      ...overrides,
    })
  const tileOf = (text) => [...document.querySelectorAll('.video-tile')].find((t) => t.textContent.includes(text))

  it('puts the screen in the big place when it is the one chosen', () => {
    sharing()
    expect(document.querySelector('.video-tile--main').textContent).toContain('alice (screen)')
  })

  it('lets the camera of somebody who shares a screen take the big place', () => {
    sharing({ spotlightKey: 'peer-1' })
    const main = document.querySelector('.video-tile--main')
    expect(main.textContent).toContain('alice')
    expect(main.textContent).not.toContain('(screen)')
  })

  it('chooses the screen from the strip, as a tile of its own', async () => {
    const { onSpotlightChange } = sharing({ spotlightKey: 'peer-2' })
    await userEvent.setup().click(tileOf('alice (screen)'))
    expect(onSpotlightChange).toHaveBeenCalledWith('peer-1:screen')
  })

  it('takes a tile of the grid to the big place, switching to spotlight', async () => {
    const { onSpotlightChange, onLayoutChange } = sharing({ layout: 'grid' })
    await userEvent.setup().click(tileOf('bob'))
    expect(onSpotlightChange).toHaveBeenCalledWith('peer-2')
    expect(onLayoutChange).toHaveBeenCalledWith('spotlight')
  })

  it('does not switch the layout when a thumbnail is chosen in spotlight', async () => {
    const { onLayoutChange } = sharing()
    await userEvent.setup().click(tileOf('bob'))
    expect(onLayoutChange).not.toHaveBeenCalled()
  })

  it('leaves the big tile, and your own, alone', async () => {
    const { onSpotlightChange } = sharing()
    const user = userEvent.setup()
    await user.click(document.querySelector('.video-tile--main'))
    await user.click(tileOf('(you)'))
    expect(onSpotlightChange).not.toHaveBeenCalled()
  })

  it('does not react to clicks in the Picture-in-Picture window', async () => {
    const { onSpotlightChange } = sharing({ pip: true, layout: 'grid' })
    await userEvent.setup().click(tileOf('bob'))
    expect(onSpotlightChange).not.toHaveBeenCalled()
  })
})

describe('VideoGrid — how big each picture is shown', () => {
  const peer = (id) => ({ id, username: id })
  const views = (onViewSizes) => onViewSizes.mock.calls.at(-1)[0]

  it('tells the size of each camera and screen in device pixels, rounded up', () => {
    const onViewSizes = vi.fn()
    vi.stubGlobal('devicePixelRatio', 2)
    try {
      setup({
        peers: [peer('p1')],
        remoteStreams: { p1: makeFakeStream() },
        remoteScreens: { p1: makeFakeStream() },
        layout: 'spotlight',
        spotlightKey: 'p1:screen',
        onViewSizes,
      })
    } finally {
      vi.unstubAllGlobals()
    }
    const { camera, screen: shared } = views(onViewSizes).p1
    expect(shared.width).toBeGreaterThan(camera.width)
    for (const v of [camera, shared]) {
      expect(v.width % 32).toBe(0)
      expect(v.height % 32).toBe(0)
    }
  })

  it('tells that a camera in the "+N" of the strip is not shown', () => {
    const onViewSizes = vi.fn()
    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`)
    setup({
      peers: ids.map(peer),
      remoteStreams: Object.fromEntries(ids.map((id) => [id, makeFakeStream()])),
      layout: 'spotlight',
      spotlightKey: 'p0',
      onViewSizes,
    })
    const sizes = views(onViewSizes)
    expect(sizes.p0.camera.width).toBeGreaterThan(0)
    expect(Object.values(sizes).filter((v) => v.camera === null).length).toBeGreaterThan(0)
  })

  it('counts a pixel as a device pixel where the browser does not tell the ratio', () => {
    const onViewSizes = vi.fn()
    vi.stubGlobal('devicePixelRatio', undefined)
    try {
      setup({ peers: [peer('p1')], remoteStreams: { p1: makeFakeStream() }, onViewSizes })
    } finally {
      vi.unstubAllGlobals()
    }
    expect(views(onViewSizes).p1.camera.width).toBeGreaterThan(0)
  })

  it('tells again only when a size changes', () => {
    const onViewSizes = vi.fn()
    const props = { peers: [peer('p1')], remoteStreams: { p1: makeFakeStream() }, onViewSizes }
    const { rerender } = render(<VideoGrid {...{ localStream: makeFakeStream(), localUsername: 'me', ...props }} />)
    rerender(<VideoGrid {...{ localStream: makeFakeStream(), localUsername: 'me', ...props }} />)
    expect(onViewSizes).toHaveBeenCalledTimes(1)
  })
})

describe('VideoGrid — Picture-in-Picture window', () => {
  const peers = [
    { id: 'peer-1', username: 'alice' },
    { id: 'peer-2', username: 'bob' },
  ]

  function pipSetup(overrides = {}) {
    return render(
      <VideoGrid
        pip
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream(), 'peer-2': makeFakeStream() }}
        peers={peers}
        localUsername="swift-fox"
        callElapsed="01:00"
        layout="grid"
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
        {...overrides}
      />
    )
  }

  it('shows every tile, with no top bar', () => {
    const { container } = pipSetup()
    expect(container.querySelectorAll('.video-tile')).toHaveLength(3)
    expect(container.querySelector('.video-topbar')).toBeNull()
    expect(container.querySelector('.video-container--pip')).toBeInTheDocument()
  })

  it('keeps every video silent, so the sound is not played twice', () => {
    const { container } = pipSetup()
    for (const video of container.querySelectorAll('video')) {
      expect(video.muted).toBe(true)
      expect(video).not.toHaveAttribute('autopictureinpicture')
    }
  })

  it('does not listen to the sound of the streams', () => {
    useSpeaking.mockClear()
    pipSetup()
    expect(useSpeaking.mock.calls.every(([stream]) => stream === null)).toBe(true)
  })
})

describe('VideoGrid — avatar, speaking and timer', () => {
  const peer1 = { id: 'peer-1', username: 'alice' }

  it('shows your initials when your camera is off, keeping the video element', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{}}
        peers={[]}
        localUsername="swift-fox"
        localVideoMuted
        layout="grid"
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    expect(container.querySelector('.video-avatar').textContent).toBe('SF')
    expect(container.querySelector('video')).toHaveClass('video-element--hidden')
  })

  it('shows the initials of a remote peer whose camera is off, keeping their video element', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream() }}
        remoteVideoOff={{ 'peer-1': true }}
        peers={[peer1]}
        localUsername="swift-fox"
        layout="grid"
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    expect(container.querySelectorAll('.video-avatar')).toHaveLength(1)
    expect(container.querySelector('.video-avatar').textContent).toBe('AL')
    expect(container.querySelectorAll('video')[0]).toHaveClass('video-element--hidden')
    expect(container.querySelectorAll('video')[1]).not.toHaveClass('video-element--hidden')
  })

  it('keeps showing the screen of a peer whose camera is off', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream() }}
        remoteScreens={{ 'peer-1': makeFakeStream() }}
        remoteVideoOff={{ 'peer-1': true }}
        peers={[peer1]}
        localUsername="swift-fox"
        layout="grid"
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    expect(container.querySelectorAll('.video-avatar')).toHaveLength(1)
    const screenTile = [...container.querySelectorAll('.video-tile')].find((t) => t.textContent.includes('(screen)'))
    expect(screenTile.querySelector('video')).not.toHaveClass('video-element--hidden')
  })

  it('shows no avatar while your camera is on', () => {
    setup()
    expect(document.querySelector('.video-avatar')).toBeNull()
  })

  it('highlights the tile of whoever is speaking', () => {
    useSpeaking.mockReturnValue(true)
    setup({ peers: [peer1], remoteStreams: { 'peer-1': makeFakeStream() } })
    expect(document.querySelector('.video-tile--speaking')).toBeInTheDocument()
    useSpeaking.mockReturnValue(false)
  })

  it('does not highlight anybody in silence', () => {
    setup({ peers: [peer1], remoteStreams: { 'peer-1': makeFakeStream() } })
    expect(document.querySelector('.video-tile--speaking')).toBeNull()
  })

  it('shows the call duration in the top bar', () => {
    setup({ callElapsed: '05:42' })
    expect(screen.getByLabelText('Call duration')).toHaveTextContent('05:42')
  })

  it('shows no top bar when there is neither a timer nor a toggle', () => {
    setup()
    expect(document.querySelector('.video-topbar')).toBeNull()
  })
})

// ── autopictureinpicture ───────────────────────────────────────────────────────

describe('VideoGrid — autopictureinpicture attribute', () => {
  const peer1 = { id: 'peer-1', username: 'alice' }

  it('remote (unmuted) videos have the autopictureinpicture attribute', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream() }}
        peers={[peer1]}
        localUsername="me"
        showStats={false}
        peerStats={{}}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    const videos = container.querySelectorAll('video')
    const remoteVideos = [...videos].filter((v) => !v.muted)
    expect(remoteVideos.length).toBeGreaterThan(0)
    remoteVideos.forEach((v) => {
      expect(v.hasAttribute('autopictureinpicture')).toBe(true)
    })
  })

  it('local (muted) video does not have the autopictureinpicture attribute', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream() }}
        peers={[peer1]}
        localUsername="me"
        showStats={false}
        peerStats={{}}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    const videos = container.querySelectorAll('video')
    const localVideos = [...videos].filter((v) => v.muted)
    expect(localVideos.length).toBeGreaterThan(0)
    localVideos.forEach((v) => {
      expect(v.hasAttribute('autopictureinpicture')).toBe(false)
    })
  })
})

// ── Stats overlay ─────────────────────────────────────────────────────────────

describe('VideoGrid — stats overlay: connection route', () => {
  function renderWithStats(stats) {
    return render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-a': makeFakeStream() }}
        peers={[{ id: 'peer-a', username: 'alice' }]}
        localUsername="swift-fox"
        showStats
        peerStats={{ 'peer-a': { rtt: 20, bytesSentPerSec: 1, bytesReceivedPerSec: 1, ...stats } }}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
  }

  it('labels a direct connection', () => {
    const { container } = renderWithStats({
      localType: 'host',
      remoteType: 'srflx',
      relayed: false,
    })
    const route = container.querySelector('.video-stats-route')
    expect(route.textContent).toBe('direct · internet')
    expect(route.className).not.toContain('--relay')
  })

  it('tells a direct connection inside the same local network from one over the internet', () => {
    const { container } = renderWithStats({ localType: 'host', remoteType: 'host', relayed: false })
    expect(container.querySelector('.video-stats-route').textContent).toBe('direct · same network')
  })

  it('explains the route in a tooltip', () => {
    const { container } = renderWithStats({ localType: 'relay', remoteType: 'host', relayed: true })
    expect(container.querySelector('.video-stats-route').title).toMatch(/TURN relay server/)
  })

  it('shows the video codec once when both ways use the same', () => {
    const { container } = renderWithStats({ videoCodecSent: 'VP8', videoCodecReceived: 'VP8' })
    expect(container.querySelector('.video-stats-codec').textContent).toBe('VP8')
  })

  it('shows the codec of each way when they differ, or the one there is', () => {
    const { container, rerender } = renderWithStats({ videoCodecSent: 'H265', videoCodecReceived: 'AV1' })
    expect(container.querySelector('.video-stats-codec').textContent).toBe('↑H265 ↓AV1')
    rerender(null)
    const only = renderWithStats({ videoCodecSent: null, videoCodecReceived: 'VP9' })
    expect(only.container.querySelector('.video-stats-codec').textContent).toBe('↓VP9')
  })

  it('says when you send in the saver mode, and shows no codec without video', () => {
    const { container } = renderWithStats({ dataMode: 'saver' })
    expect(container.querySelector('.video-stats-saver')).not.toBeNull()
    expect(container.querySelector('.video-stats-codec')).toBeNull()
  })

  it('highlights a connection relayed through TURN, with its protocol', () => {
    const { container } = renderWithStats({
      localType: 'relay',
      remoteType: 'host',
      relayed: true,
      relayProtocol: 'tls',
    })
    const route = container.querySelector('.video-stats-route')
    expect(route.textContent).toBe('via TURN (tls)')
    expect(route.className).toContain('--relay')
  })

  it('also flags the case where only the remote side relays', () => {
    const { container } = renderWithStats({ localType: 'host', remoteType: 'relay', relayed: true })
    expect(container.querySelector('.video-stats-route').textContent).toBe('via TURN')
  })
})

describe('VideoGrid — stats overlay with a screen share', () => {
  const withTrack = (id) => ({ id: `stream-${id}`, getVideoTracks: () => [{ id }] })
  const peerStats = {
    'peer-1': {
      rtt: 20,
      localType: 'host',
      remoteType: 'srflx',
      relayed: false,
      videoIn: {
        cam: { codec: 'VP8', width: 640, height: 360, fps: 15, bytesPerSec: 40_000 },
        scr: { codec: 'VP9', width: 1920, height: 1080, fps: 5, bytesPerSec: 150_000 },
      },
    },
  }
  const withScreen = (overrides = {}) =>
    setup({
      peers: [{ id: 'peer-1', username: 'alice' }],
      remoteStreams: { 'peer-1': withTrack('cam') },
      remoteScreens: { 'peer-1': withTrack('scr') },
      showStats: true,
      peerStats,
      layout: 'grid',
      ...overrides,
    })
  const tileOf = (text) => [...document.querySelectorAll('.video-tile')].find((t) => t.textContent.includes(text))
  const figures = (tile) => tile.querySelector('.video-stats-video')?.textContent

  it('shows on the camera and on the screen the figures of each picture', () => {
    withScreen()
    const camera = [...document.querySelectorAll('.video-tile')].find(
      (t) => t.textContent.includes('alice') && !t.textContent.includes('(screen)')
    )
    expect(figures(tileOf('alice (screen)'))).toBe('1920×1080 · 5 fps · 146KB/s')
    expect(figures(camera)).toBe('640×360 · 15 fps · 39KB/s')
  })

  it('shows the codec of each picture', () => {
    withScreen()
    expect(tileOf('alice (screen)').querySelector('.video-stats-codec').textContent).toBe('↓VP9')
  })

  it('shows only the figures of its picture on a thumbnail', () => {
    withScreen({ layout: 'spotlight', spotlightKey: 'peer-1:screen' })
    const thumbnail = document.querySelector('.video-tile--strip .video-stats-badge--compact')
    expect(thumbnail.textContent).toBe('640×360 · 15 fps · 39KB/s')
    expect(document.querySelector('.video-tile--main .video-stats-route')).not.toBeNull()
  })

  it('shows only the figures known so far for a picture that has just started', () => {
    withScreen({
      peerStats: { 'peer-1': { ...peerStats['peer-1'], videoIn: { scr: { width: null, fps: null, bytesPerSec: 0 } } } },
    })
    expect(figures(tileOf('alice (screen)'))).toBe('0B/s')
  })

  it('shows the connection without picture figures when the browser does not tell which video is which', () => {
    withScreen({ remoteScreens: { 'peer-1': withTrack('unknown') } })
    const screenTile = tileOf('alice (screen)')
    expect(screenTile.querySelector('.video-stats-route')).not.toBeNull()
    expect(screenTile.querySelector('.video-stats-video')).toBeNull()
  })
})

describe('VideoGrid — stats overlay', () => {
  const peer1 = { id: 'peer-1', username: 'alice' }

  it('does not show stats if showStats=false', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream() }}
        peers={[peer1]}
        localUsername="swift-fox"
        showStats={false}
        peerStats={{
          'peer-1': {
            localType: 'host',
            remoteType: 'srflx',
            rtt: 20,
            bytesSentPerSec: 1024,
            bytesReceivedPerSec: 2048,
          },
        }}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    expect(container.querySelector('.video-stats-badge')).toBeNull()
  })

  it('displays stats badge if showStats=true and data is present', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream() }}
        peers={[peer1]}
        localUsername="swift-fox"
        showStats={true}
        peerStats={{
          'peer-1': {
            localType: 'host',
            remoteType: 'srflx',
            rtt: 20,
            bytesSentPerSec: 1024,
            bytesReceivedPerSec: 2048,
          },
        }}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    expect(container.querySelector('.video-stats-badge')).toBeInTheDocument()
    expect(container.querySelector('.video-stats-path').textContent).toContain('host')
    expect(container.querySelector('.video-stats-path').textContent).toContain('srflx')
    expect(container.querySelector('.video-stats-rtt').textContent).toContain('20ms')
  })
})

// ── Mirror video ──────────────────────────────────────────────────────────────

describe('VideoGrid — mirrorVideo prop', () => {
  it('applies video-element--mirror to local tile when mirrorVideo=true (solo)', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{}}
        peers={[]}
        localUsername="swift-fox"
        showStats={false}
        peerStats={{}}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
        mirrorVideo={true}
      />
    )
    expect(container.querySelector('.video-element--mirror')).toBeInTheDocument()
  })

  it('does not apply video-element--mirror when mirrorVideo=false (solo)', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{}}
        peers={[]}
        localUsername="swift-fox"
        showStats={false}
        peerStats={{}}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
        mirrorVideo={false}
      />
    )
    expect(container.querySelector('.video-element--mirror')).toBeNull()
  })

  it('does not apply mirror to remote peer tiles', () => {
    const peer1 = { id: 'peer-1', username: 'bob' }
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream() }}
        peers={[peer1]}
        localUsername="swift-fox"
        showStats={false}
        peerStats={{}}
        layout="grid"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
        mirrorVideo={true}
      />
    )
    // Only the self-preview tile should be mirrored, not the remote tile
    const mirroredVideos = container.querySelectorAll('.video-element--mirror')
    const allLabels = container.querySelectorAll('.video-label')
    // All mirrored tiles must be the "You" self-preview, not remote peers
    for (const mirrored of mirroredVideos) {
      const tile = mirrored.closest('.video-tile')
      const label = tile?.querySelector('.video-label')
      expect(label?.textContent).toMatch(/you/i)
    }
    expect(allLabels.length).toBeGreaterThan(0)
  })
})

// ── Screen share tiles ───────────────────────────────────────────────────────

describe('VideoGrid — screen share', () => {
  const peers = [{ id: 'peer-a', username: 'alice' }]

  it('shows the camera and the screen of a presenting peer as separate tiles', () => {
    setup({
      peers,
      remoteStreams: { 'peer-a': makeFakeStream() },
      remoteScreens: { 'peer-a': makeFakeStream() },
    })
    expect(screen.getByText('alice')).toBeInTheDocument()
    expect(screen.getByText('alice (screen)')).toBeInTheDocument()
  })

  it('puts the screen in the spotlight and the camera in the strip when nothing else was chosen', () => {
    const { container } = render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-a': makeFakeStream() }}
        remoteScreens={{ 'peer-a': makeFakeStream() }}
        peers={peers}
        localUsername="swift-fox"
        layout="spotlight"
        spotlightKey={null}
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
      />
    )
    const main = container.querySelector('.video-tile--main')
    const strip = [...container.querySelectorAll('.video-tile--strip')].map((t) => t.textContent).join(' ')
    expect(main.textContent).toContain('alice (screen)')
    expect(strip).toContain('alice')
    expect(strip).not.toContain('(screen)')
  })
})

// ── Connection status ─────────────────────────────────────────────────────────

describe('VideoGrid — connection status', () => {
  const alice = { id: 'peer-1', username: 'alice' }
  const bob = { id: 'peer-2', username: 'bob' }

  function statusSetup(overrides = {}) {
    return render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{}}
        peers={[alice, bob]}
        localUsername="swift-fox"
        layout="grid"
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
        {...overrides}
      />
    )
  }

  it('shows a tile for somebody in the call whose picture has not arrived, "Connecting…" by default', () => {
    const { container } = statusSetup({ pendingPeerIds: ['peer-1'] })
    expect(container.querySelectorAll('.video-tile')).toHaveLength(2)
    expect(screen.getByText('alice')).toBeInTheDocument()
    expect(screen.getByText('Connecting…')).toBeInTheDocument()
    expect(container.querySelector('.video-avatar').textContent).toBe('AL')
    expect(container.querySelectorAll('video')).toHaveLength(1) // only yours: nothing to play for alice
  })

  it('shows what is known about each: connecting, reconnecting', () => {
    statusSetup({
      pendingPeerIds: ['peer-1', 'peer-2'],
      peerStatus: { 'peer-1': 'connecting', 'peer-2': 'reconnecting' },
    })
    expect(screen.getByText('Connecting…')).toBeInTheDocument()
    expect(screen.getByText('Reconnecting…')).toBeInTheDocument()
  })

  it('does not add a second tile for somebody whose picture is there', () => {
    const { container } = statusSetup({
      remoteStreams: { 'peer-1': makeFakeStream() },
      pendingPeerIds: ['peer-1'],
    })
    expect(container.querySelectorAll('.video-tile')).toHaveLength(2)
    expect(screen.queryByText('Connecting…')).toBeNull()
  })

  it('says "Reconnecting…" over a tile that still has its (frozen) picture', () => {
    const { container } = statusSetup({
      remoteStreams: { 'peer-1': makeFakeStream() },
      peerStatus: { 'peer-1': 'reconnecting' },
    })
    expect(screen.getByText('Reconnecting…')).toBeInTheDocument()
    expect(container.querySelectorAll('video')).toHaveLength(2)
  })

  it('marks a weak connection with a badge, not over the whole tile', () => {
    const { container } = statusSetup({
      remoteStreams: { 'peer-1': makeFakeStream() },
      peerStatus: { 'peer-1': 'poor' },
    })
    expect(screen.getByText('Weak connection')).toBeInTheDocument()
    expect(container.querySelector('.video-status--poor')).toBeInTheDocument()
    expect(container.querySelector('.video-status-spinner')).toBeNull()
  })

  it('shows nothing for a connection that is fine', () => {
    const { container } = statusSetup({
      remoteStreams: { 'peer-1': makeFakeStream() },
      peerStatus: { 'peer-1': 'connected' },
    })
    expect(container.querySelector('.video-status')).toBeNull()
  })

  it('announces the status to screen readers, with a spinner they do not read', () => {
    const { container } = statusSetup({ pendingPeerIds: ['peer-1'] })
    expect(screen.getByRole('status')).toHaveTextContent('Connecting…')
    expect(container.querySelector('.video-status-spinner')).toHaveAttribute('aria-hidden', 'true')
  })

  it('never shows a status on your own tile or on a screen share', () => {
    const { container } = statusSetup({
      remoteStreams: { 'peer-1': makeFakeStream() },
      remoteScreens: { 'peer-1': makeFakeStream() },
      peerStatus: { 'peer-1': 'reconnecting', __local__: 'reconnecting' },
    })
    const withStatus = [...container.querySelectorAll('.video-tile')].filter((t) => t.querySelector('.video-status'))
    expect(withStatus).toHaveLength(1)
    expect(withStatus[0].textContent).toContain('alice')
    expect(withStatus[0].textContent).not.toContain('(screen)')
  })

  it('keeps a tile in the grid while the picture is missing, so the layout does not jump', () => {
    const { container } = statusSetup({ pendingPeerIds: ['peer-1', 'peer-2'] })
    const tiles = container.querySelectorAll('.video-tile--grid')
    expect(tiles).toHaveLength(3)
    expect(tiles[2].textContent).toContain('swift-fox')
  })

  it('also shows it in the strip of the spotlight layout', () => {
    const { container } = statusSetup({
      remoteStreams: { 'peer-1': makeFakeStream() },
      pendingPeerIds: ['peer-2'],
      layout: 'spotlight',
      spotlightKey: 'peer-1',
    })
    const strip = [...container.querySelectorAll('.video-tile--strip')].map((t) => t.textContent).join(' ')
    expect(strip).toContain('bob')
    expect(strip).toContain('Connecting…')
  })
})

describe('VideoGrid — raised hands and reactions', () => {
  const peer1 = { id: 'peer-1', username: 'alice' }
  const grid = (props = {}) =>
    render(
      <VideoGrid
        localStream={makeFakeStream()}
        remoteStreams={{ 'peer-1': makeFakeStream() }}
        peers={[peer1]}
        localUsername="swift-fox"
        layout="grid"
        onLayoutChange={vi.fn()}
        onSpotlightChange={vi.fn()}
        {...props}
      />
    )

  it('shows a hand on the tile of whoever raised it, and on no other', () => {
    grid({ raisedHands: { 'peer-1': true } })
    expect(screen.getAllByRole('img', { name: /raised a hand/i })).toHaveLength(1)
    expect(screen.getByRole('img', { name: 'alice raised a hand' })).toBeInTheDocument()
  })

  it('shows our own raised hand on our tile', () => {
    grid({ localHandRaised: true })
    expect(screen.getByRole('img', { name: 'swift-fox raised a hand' })).toBeInTheDocument()
  })

  it('shows the hand of somebody whose picture has not arrived yet', () => {
    grid({ remoteStreams: {}, pendingPeerIds: ['peer-1'], raisedHands: { 'peer-1': true } })
    expect(screen.getByRole('img', { name: 'alice raised a hand' })).toBeInTheDocument()
  })

  it('shows no hand when nobody raised one', () => {
    grid()
    expect(screen.queryByRole('img', { name: /raised a hand/i })).toBeNull()
  })

  it('shows the reactions of a peer and ours on their own tiles, not on the screen tile', () => {
    const { container } = grid({
      remoteScreens: { 'peer-1': makeFakeStream() },
      reactions: { 'peer-1': [{ id: 1, emoji: '👍' }], local: [{ id: 2, emoji: '🎉' }] },
    })
    const tileOf = (text) => [...container.querySelectorAll('.video-tile')].find((t) => t.textContent.includes(text))
    expect(tileOf('alice').querySelectorAll('.video-reaction')).toHaveLength(1)
    expect(tileOf('alice').textContent).toContain('👍')
    expect(tileOf('(you)').textContent).toContain('🎉')
    expect(tileOf('(screen)').querySelector('.video-reaction')).toBeNull()
  })
})
