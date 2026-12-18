/**
 * peer.recovery.test.js
 * WebRTCPeer: ICE restarts when a connection drops or the network changes, and what the camera is allowed to send
 * for the video quality profile (60 fps only on direct connections with "max").
 */

import {
  WebRTCPeer,
  DISCONNECT_GRACE_MS,
  RESTART_RETRY_MS,
  MAX_ICE_RESTARTS,
  NETWORK_CHANGE_DEBOUNCE_MS,
  ROUTE_LOG_DELAY_MS,
  CONNECT_TIMEOUT_MS,
  OFFER_RESEND_MS,
  HEALTH_POLL_MS,
  POOR_RTT_MS,
  HEALTH_SAMPLES,
  FROZEN_CHECKS,
  FROZEN_GIVE_UP_CHECKS,
  ROUTE_LOG_DELAY_MS,
  QUALITY_POLL_MS,
  DIRECT_RETRY_DELAYS_MS,
} from '../../src/webrtc/peer.js'

// The peer subscribes to quality changes of the media module: capture the callback to fire it from the tests
const media = vi.hoisted(() => ({ listeners: new Set() }))
vi.mock('../../src/webrtc/media.js', () => ({
  onVideoQualityChange: (cb) => {
    media.listeners.add(cb)
    return () => media.listeners.delete(cb)
  },
}))

let pcs

class FakePC {
  constructor() {
    this.signalingState = 'stable'
    this.connectionState = 'new'
    this.remoteDescription = null
    this.localDescription = null
    this.senders = []
    this.offerOptions = []
    this.listeners = new Map()
    this.route = { local: 'host', remote: 'host' }
    this.rtt = 0.02 // seconds
    this.inbound = [] // cumulative counters of what is received, as the browser reports them
    this.closed = false
    pcs.push(this)
  }
  addTrack(track, stream) {
    const sender = {
      track,
      stream,
      params: { encodings: [{}] },
      getParameters() {
        return structuredClone(this.params) // a copy, as browsers give: a refused change leaves the sender as it was
      },
      setParameters: vi.fn(async function (p) {
        this.params = p
      }),
      replaceTrack: vi.fn(async function (t) {
        this.track = t
      }),
    }
    this.senders.push(sender)
    return sender
  }
  removeTrack() {}
  addTransceiver() {}
  async createOffer(options) {
    this.offerOptions.push(options)
    return { type: 'offer', sdp: 'offer' }
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'answer' }
  }
  async setLocalDescription(desc) {
    this.localDescription = desc
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable'
  }
  async setRemoteDescription(desc) {
    this.remoteDescription = desc
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable'
  }
  async addIceCandidate() {}
  async getStats() {
    const { local, remote } = this.route
    return new Map([
      ['t', { type: 'transport', id: 't', selectedCandidatePairId: 'p' }],
      [
        'p',
        {
          type: 'candidate-pair',
          id: 'p',
          state: 'succeeded',
          localCandidateId: 'l',
          remoteCandidateId: 'r',
          currentRoundTripTime: this.rtt,
        },
      ],
      ['l', { type: 'local-candidate', id: 'l', candidateType: local }],
      ['r', { type: 'remote-candidate', id: 'r', candidateType: remote }],
      ...this.inbound.map((s, i) => [`in${i}`, { type: 'inbound-rtp', id: `in${i}`, ...s }]),
    ])
  }
  close() {
    this.closed = true
  }
  /** Moves ICE to a state, as the browser does (without touching connectionState). */
  setIceState(state) {
    this.iceConnectionState = state
    this.listeners.get('iceconnectionstatechange')?.forEach((fn) => fn())
  }
  /** Moves the connection to a state, as the browser does. */
  setState(state) {
    this.connectionState = state
    this.listeners.get('connectionstatechange')?.forEach((fn) => fn())
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
}

function track(kind, settings = { width: 1920, height: 1080 }) {
  return { kind, getSettings: () => settings }
}
function stream(...tracks) {
  return { id: 's', getTracks: () => tracks, getVideoTracks: () => tracks.filter((t) => t.kind === 'video') }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  pcs = []
  media.listeners.clear()
  localStorage.clear()
  globalThis.RTCPeerConnection = FakePC
  globalThis.RTCSessionDescription = class {
    constructor(init) {
      Object.assign(this, init)
    }
  }
  globalThis.RTCIceCandidate = class {}
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete navigator.connection
})

const advance = (ms) => vi.advanceTimersByTimeAsync(ms)

/** A peer whose first offer/answer exchange is done, with its connection connected. */
async function establishedPeer({ quality = '1080p', videoSettings, dataMode = 'normal' } = {}) {
  const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video', videoSettings)), null, true, undefined, {
    quality,
    dataMode,
  })
  const offers = []
  peer.addEventListener('offer', (e) => offers.push(e.detail.sdp))
  const closed = vi.fn()
  peer.addEventListener('closed', closed)
  await peer.init()
  await peer.handleAnswer({ type: 'answer', sdp: 'a' })
  const pc = pcs[0]
  pc.setState('connected')
  await advance(0)
  offers.length = 0
  pc.offerOptions.length = 0
  return { peer, pc, offers, closed }
}

const restarts = (pc) => pc.offerOptions.filter((o) => o?.iceRestart).length

// ── ICE restarts ──────────────────────────────────────────────────────────────

describe('WebRTCPeer — ICE restart', () => {
  it('restarts ICE when the connection stays disconnected', async () => {
    const { pc, offers } = await establishedPeer()
    pc.setState('disconnected')

    await advance(DISCONNECT_GRACE_MS - 1)
    expect(offers).toHaveLength(0)
    await advance(1)

    expect(pc.offerOptions).toEqual([{ iceRestart: true }])
    expect(offers).toHaveLength(1)
  })

  it('does nothing when the connection heals by itself', async () => {
    const { pc, offers } = await establishedPeer()
    pc.setState('disconnected')
    await advance(DISCONNECT_GRACE_MS / 2)
    pc.setState('connected')
    await advance(DISCONNECT_GRACE_MS * 2)

    expect(offers).toHaveLength(0)
  })

  it('restarts ICE at once when the connection fails, instead of closing the call', async () => {
    const { pc, closed } = await establishedPeer()
    pc.setState('failed')
    await advance(0)

    expect(restarts(pc)).toBe(1)
    expect(closed).not.toHaveBeenCalled()
    expect(pc.closed).toBe(false)
  })

  it('closes a connection that fails before it ever worked', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')), null, true, undefined, { quality: '1080p' })
    const closed = vi.fn()
    peer.addEventListener('closed', closed)
    await peer.init() // offer sent, never answered
    pcs[0].setState('failed')

    expect(closed).toHaveBeenCalledOnce()
  })

  it('tries again when the restart did not bring the connection back, and gives up after a few times', async () => {
    const { peer, pc, closed } = await establishedPeer()
    pc.setState('failed')
    await advance(0)
    expect(restarts(pc)).toBe(1)

    // The other side answers each restart, but the connection stays failed: one more try per RESTART_RETRY_MS
    for (let attempt = 2; attempt <= MAX_ICE_RESTARTS; attempt++) {
      await peer.handleAnswer({ type: 'answer', sdp: 'a' })
      await advance(RESTART_RETRY_MS)
      expect(restarts(pc)).toBe(attempt)
    }
    expect(closed).not.toHaveBeenCalled()
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    await advance(RESTART_RETRY_MS)
    expect(closed).toHaveBeenCalledOnce()
    expect(restarts(pc)).toBe(MAX_ICE_RESTARTS)
  })

  it('sends its offer again when the restart got no answer (the signaling dropped with the network)', async () => {
    const { pc, offers } = await establishedPeer()
    pc.setState('failed')
    await advance(0)
    expect(offers).toHaveLength(1)

    await advance(RESTART_RETRY_MS) // still waiting for the answer
    expect(offers).toHaveLength(2)
    expect(offers[1]).toBe(offers[0])
    expect(restarts(pc)).toBe(1) // the same offer, not a new restart
  })

  it('gets all its tries back once the connection works again', async () => {
    const { pc, closed } = await establishedPeer()
    for (let i = 0; i < MAX_ICE_RESTARTS - 1; i++) {
      pc.setState('failed')
      await advance(0)
    }
    pc.setState('connected')
    await advance(0)

    for (let i = 0; i < MAX_ICE_RESTARTS; i++) {
      pc.setState('failed')
      await advance(0)
      pc.signalingState = 'stable'
    }
    expect(closed).not.toHaveBeenCalled()
  })

  it('does not close a connection that keeps working through the restart', async () => {
    const { peer, pc, closed } = await establishedPeer()
    expect(peer.requestIceRestart('test')).toBe(true)
    await advance(RESTART_RETRY_MS * 3)

    expect(closed).not.toHaveBeenCalled()
    expect(restarts(pc)).toBe(1)
  })

  it('waits for the connection to be idle, then sends the restart', async () => {
    const { peer, pc, offers } = await establishedPeer()
    pc.signalingState = 'have-remote-offer' // answering something right now

    peer.requestIceRestart('test')
    await advance(0)
    expect(offers).toHaveLength(0)

    pc.signalingState = 'have-local-offer'
    await peer.handleAnswer({ type: 'answer', sdp: 'a2' }) // the exchange ends, the restart goes out
    expect(offers).toHaveLength(1)
    expect(restarts(pc)).toBe(1)
  })

  it('asks for a restart only once per offer: the next offer is a normal one', async () => {
    const { peer, pc } = await establishedPeer()
    peer.requestIceRestart('test')
    await advance(0)
    pc.signalingState = 'stable'

    await peer.addScreenStream(stream(track('video')))
    expect(pc.offerOptions.map((o) => Boolean(o?.iceRestart))).toEqual([true, false])
  })

  it('cannot restart before the first exchange, or once closed', async () => {
    const fresh = new WebRTCPeer('p', true, stream(track('audio')), null, true, undefined, { quality: '1080p' })
    await fresh.init()
    expect(fresh.requestIceRestart()).toBe(false)

    const { peer } = await establishedPeer()
    peer.close()
    expect(peer.requestIceRestart()).toBe(false)
  })

  it('sends nothing after it is closed, even if timers and network events are pending', async () => {
    const { peer, pc, offers } = await establishedPeer()
    pc.setState('disconnected')
    window.dispatchEvent(new Event('online'))
    peer.close()

    await advance(RESTART_RETRY_MS * 3)
    window.dispatchEvent(new Event('online'))
    await advance(NETWORK_CHANGE_DEBOUNCE_MS * 2)

    expect(offers).toHaveLength(0)
  })
})

// ── Network changes ───────────────────────────────────────────────────────────

describe('WebRTCPeer — network changes', () => {
  it('restarts ICE when the device comes back online, even if the connection still looks fine', async () => {
    const { pc } = await establishedPeer()
    window.dispatchEvent(new Event('online'))

    await advance(NETWORK_CHANGE_DEBOUNCE_MS - 1)
    expect(restarts(pc)).toBe(0)
    await advance(1)
    expect(restarts(pc)).toBe(1)
  })

  it('acts once for a burst of changes', async () => {
    const { pc } = await establishedPeer()
    for (let i = 0; i < 4; i++) {
      window.dispatchEvent(new Event('online'))
      await advance(NETWORK_CHANGE_DEBOUNCE_MS / 2)
    }
    await advance(NETWORK_CHANGE_DEBOUNCE_MS)

    expect(restarts(pc)).toBe(1)
  })

  describe('connection type (Network Information API)', () => {
    function fakeConnection(type) {
      const connection = Object.assign(new EventTarget(), { type })
      Object.defineProperty(navigator, 'connection', { value: connection, configurable: true })
      return connection
    }

    it('restarts ICE when the type changes, from Wi-Fi to cellular', async () => {
      const connection = fakeConnection('wifi')
      const { pc } = await establishedPeer()

      connection.type = 'cellular'
      connection.dispatchEvent(new Event('change'))
      await advance(NETWORK_CHANGE_DEBOUNCE_MS)

      expect(restarts(pc)).toBe(1)
    })

    it('ignores changes that are not a change of network (speed, signal)', async () => {
      const connection = fakeConnection('wifi')
      const { pc } = await establishedPeer()

      connection.dispatchEvent(new Event('change'))
      await advance(NETWORK_CHANGE_DEBOUNCE_MS * 2)

      expect(restarts(pc)).toBe(0)
    })

    it('ignores a browser that does not tell the type', async () => {
      const connection = fakeConnection(undefined)
      const { pc } = await establishedPeer()

      connection.dispatchEvent(new Event('change'))
      await advance(NETWORK_CHANGE_DEBOUNCE_MS * 2)

      expect(restarts(pc)).toBe(0)
    })

    it('stops listening once closed', async () => {
      const connection = fakeConnection('wifi')
      const { peer, pc } = await establishedPeer()
      peer.close()

      connection.type = 'cellular'
      connection.dispatchEvent(new Event('change'))
      await advance(NETWORK_CHANGE_DEBOUNCE_MS * 2)

      expect(restarts(pc)).toBe(0)
    })
  })
})

// ── Video quality ─────────────────────────────────────────────────────────────

describe('WebRTCPeer — what the camera sends', () => {
  const camera = (pc) => pc.senders.find((s) => s.track.kind === 'video')

  it('lets a direct connection send 60 fps with the "max" profile', async () => {
    const { pc } = await establishedPeer({ quality: 'max', videoSettings: { width: 3840, height: 2160 } })
    expect(camera(pc).params.encodings[0]).toEqual({
      maxFramerate: 60,
      maxBitrate: 25_000_000,
      scaleResolutionDownBy: 1,
    })
  })

  it('brings a connection through a TURN relay down to the 1080p profile', async () => {
    const peer = new WebRTCPeer(
      'p',
      true,
      stream(track('audio'), track('video', { width: 3840, height: 2160 })),
      null,
      true,
      undefined,
      {
        quality: 'max',
      }
    )
    await peer.init()
    pcs[0].route = { local: 'relay', remote: 'host' }
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    pcs[0].setState('connected')
    await advance(0)

    expect(camera(pcs[0]).params.encodings[0]).toEqual({ maxFramerate: 25, scaleResolutionDownBy: 2 })
  })

  it('also falls back when only the other side relays', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')), null, true, undefined, {
      quality: 'max',
    })
    await peer.init()
    pcs[0].route = { local: 'host', remote: 'relay' }
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    pcs[0].setState('connected')
    await advance(0)

    expect(camera(pcs[0]).params.encodings[0].maxFramerate).toBe(25)
  })

  it('raises and lowers the limits when the route changes during the call', async () => {
    const { pc } = await establishedPeer({ quality: 'max' })
    expect(camera(pc).params.encodings[0].maxFramerate).toBe(60)

    pc.route = { local: 'relay', remote: 'host' } // the network changed, TURN is all that is left
    await advance(QUALITY_POLL_MS)
    expect(camera(pc).params.encodings[0].maxFramerate).toBe(25)

    pc.route = { local: 'host', remote: 'host' }
    await advance(QUALITY_POLL_MS)
    expect(camera(pc).params.encodings[0].maxFramerate).toBe(60)
  })

  it('does not touch the limits of the other profiles', async () => {
    for (const quality of ['480p', '720p', '1080p']) {
      pcs = []
      const { pc } = await establishedPeer({ quality })
      await advance(QUALITY_POLL_MS * 3)
      expect(camera(pc).setParameters).not.toHaveBeenCalled()
    }
  })

  it('does not ask the browser again when nothing changed', async () => {
    const { pc } = await establishedPeer({ quality: 'max' })
    const calls = camera(pc).setParameters.mock.calls.length
    await advance(QUALITY_POLL_MS * 4)
    expect(camera(pc).setParameters.mock.calls.length).toBe(calls)
  })

  it('serves a shared screen first and makes the camera give way, then lets the camera back', async () => {
    const { peer, pc } = await establishedPeer({ quality: 'max', videoSettings: { width: 1920, height: 1080 } })
    expect(camera(pc).params.encodings[0].maxFramerate).toBe(60)

    await peer.addScreenStream(stream(track('video', { width: 2560, height: 1440 })))
    await advance(QUALITY_POLL_MS * 2)
    expect(pc.senders[2].params.encodings[0]).toEqual({
      maxBitrate: 8_000_000,
      scaleResolutionDownBy: 1,
      priority: 'high',
      networkPriority: 'high',
    })
    expect(camera(pc).params.encodings[0]).toEqual({
      maxBitrate: 400_000,
      scaleResolutionDownBy: 3,
      priority: 'low',
      networkPriority: 'low',
    })

    await peer.removeScreenStream()
    await advance(0)
    expect(camera(pc).params.encodings[0]).toMatchObject({ maxFramerate: 60, scaleResolutionDownBy: 1 })
    expect(camera(pc).params.encodings[0].priority).toBeUndefined()
  })

  it('brings a 2K screen down to 1080p when the connection moves to a TURN relay, and back up', async () => {
    const { peer, pc } = await establishedPeer({ quality: 'max' })
    await peer.addScreenStream(stream(track('video', { width: 2560, height: 1440 })))
    await advance(QUALITY_POLL_MS)
    expect(pc.senders[2].params.encodings[0].scaleResolutionDownBy).toBe(1)

    pc.route = { local: 'relay', remote: 'host' }
    await advance(QUALITY_POLL_MS)
    expect(pc.senders[2].params.encodings[0].scaleResolutionDownBy).toBeCloseTo(4 / 3)
    expect(pc.senders[2].params.encodings[0].maxBitrate).toBeUndefined()

    pc.route = { local: 'host', remote: 'host' }
    await advance(QUALITY_POLL_MS)
    expect(pc.senders[2].params.encodings[0].scaleResolutionDownBy).toBe(1)
  })

  it('changes with the profile during the call', async () => {
    const { peer, pc } = await establishedPeer({ quality: '1080p' })
    peer.setQualityProfile('max')
    await advance(0)
    expect(camera(pc).params.encodings[0].maxFramerate).toBe(60)

    peer.setQualityProfile('720p')
    await advance(0)
    expect(camera(pc).params.encodings[0]).toEqual({})
  })

  it('follows a change of the quality setting made in the media module', async () => {
    const { pc } = await establishedPeer({ quality: '1080p' })
    media.listeners.forEach((cb) => cb('max'))
    await advance(0)
    expect(camera(pc).params.encodings[0].maxFramerate).toBe(60)
  })

  it('uses the quality setting of the user by default', async () => {
    localStorage.setItem('p2p-chat:video-quality', 'max')
    const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')))
    await peer.init()
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    pcs[0].setState('connected')
    await advance(0)

    expect(camera(pcs[0]).params.encodings[0].maxFramerate).toBe(60)
  })

  it('works the limits out again for the new picture after switching camera', async () => {
    const { peer, pc } = await establishedPeer({ quality: 'max', videoSettings: { width: 1920, height: 1080 } })
    expect(camera(pc).params.encodings[0].maxBitrate).toBe(12_000_000)

    await peer.replaceVideoTrack(track('video', { width: 1280, height: 720 }))
    await advance(0)

    expect(camera(pc).params.encodings[0].maxBitrate).toBe(6_000_000)
  })

  it('stops checking the route and listening for changes once closed', async () => {
    const { peer, pc } = await establishedPeer({ quality: 'max' })
    peer.close()
    const calls = camera(pc).setParameters.mock.calls.length
    pc.route = { local: 'relay', remote: 'relay' }
    await advance(QUALITY_POLL_MS * 3)
    media.listeners.forEach((cb) => cb('720p'))

    expect(camera(pc).setParameters.mock.calls.length).toBe(calls)
    expect(media.listeners.size).toBe(0)
  })

  it('keeps the call going when the browser refuses the limits', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')), null, true, undefined, {
      quality: 'max',
    })
    await peer.init()
    camera(pcs[0]).setParameters.mockRejectedValue(new Error('refused'))
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    pcs[0].setState('connected')
    await advance(0)

    expect(pcs[0].closed).toBe(false)
  })
})

// ── Data saver ────────────────────────────────────────────────────────────────

describe('WebRTCPeer — the saver data mode', () => {
  const sender = (pc, kind, n = 0) => pc.senders.filter((s) => s.track.kind === kind)[n]
  const saverCamera = { maxFramerate: 15, maxBitrate: 250_000, scaleResolutionDownBy: 3 }

  it('limits the camera and the microphone of the connection', async () => {
    const { pc } = await establishedPeer({ dataMode: 'saver' })
    expect(sender(pc, 'video').params.encodings[0]).toEqual(saverCamera)
    expect(sender(pc, 'audio').params.encodings[0]).toEqual({ maxBitrate: 24_000 })
  })

  it('overrides the "max" profile, whatever the route', async () => {
    const { pc } = await establishedPeer({ quality: 'max', dataMode: 'saver' })
    expect(sender(pc, 'video').params.encodings[0]).toEqual(saverCamera)
    const calls = sender(pc, 'video').setParameters.mock.calls.length
    pc.route = { local: 'relay', remote: 'host' }
    await advance(QUALITY_POLL_MS * 3)
    expect(sender(pc, 'video').setParameters.mock.calls.length).toBe(calls)
  })

  it('limits a screen shared during the call to a few frames per second', async () => {
    const { peer, pc } = await establishedPeer({ dataMode: 'saver' })
    await peer.addScreenStream(stream(track('video')))
    await advance(0)
    expect(sender(pc, 'video', 1).params.encodings[0]).toMatchObject({ maxBitrate: 1_200_000, maxFramerate: 5 })
  })

  it('switches on and off during the call, and back to the limits of the profile', async () => {
    const { peer, pc } = await establishedPeer({ quality: 'max', videoSettings: { width: 1920, height: 1080 } })
    expect(sender(pc, 'video').params.encodings[0].maxFramerate).toBe(60)

    peer.setDataMode('saver')
    await advance(0)
    expect(sender(pc, 'video').params.encodings[0]).toEqual(saverCamera)
    expect(sender(pc, 'audio').params.encodings[0]).toEqual({ maxBitrate: 24_000 })

    peer.setDataMode('normal')
    await advance(0)
    expect(sender(pc, 'video').params.encodings[0].maxFramerate).toBe(60)
    expect(sender(pc, 'audio').params.encodings[0]).toEqual({})
  })

  it('follows the data usage setting', async () => {
    const { pc } = await establishedPeer()
    localStorage.setItem('p2p-chat:data-usage', 'saver')
    const { applyDataUsage } = await import('../../src/webrtc/dataUsage.js')
    applyDataUsage()
    await advance(0)
    expect(sender(pc, 'video').params.encodings[0]).toEqual(saverCamera)
    localStorage.removeItem('p2p-chat:data-usage')
  })

  it('works the camera limits out again for a camera turned on during the call', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')), null, true, undefined, { dataMode: 'saver' })
    await peer.init()
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    pcs[0].setState('connected')
    await advance(0)

    await peer.addLocalTrack(track('video', { width: 1280, height: 720 }), stream())
    await advance(0)
    expect(sender(pcs[0], 'video').params.encodings[0].scaleResolutionDownBy).toBe(2)
  })

  it('tries again after the renegotiation when the browser refused the limits of a new screen', async () => {
    const { peer, pc } = await establishedPeer({ dataMode: 'saver' })
    const original = pc.addTrack.bind(pc)
    pc.addTrack = (t, st) => {
      const s = original(t, st)
      s.setParameters.mockRejectedValueOnce(new Error('not negotiated yet'))
      return s
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await peer.addScreenStream(stream(track('video')))
    await advance(0)
    expect(sender(pc, 'video', 1).params.encodings[0]).toEqual({})

    await peer.handleAnswer({ type: 'answer', sdp: 'b' })
    await advance(0)
    expect(sender(pc, 'video', 1).params.encodings[0]).toMatchObject({ maxBitrate: 1_200_000, maxFramerate: 5 })
  })

  it('stops telling the senders once the connection is closed, even half-way', async () => {
    const { peer, pc } = await establishedPeer()
    let release
    sender(pc, 'video').setParameters.mockImplementationOnce(() => new Promise((r) => (release = r)))
    peer.setDataMode('saver')
    await advance(0)
    peer.close()
    release()
    await advance(0)
    expect(sender(pc, 'audio').setParameters).not.toHaveBeenCalled()

    await peer.replaceVideoTrack(track('video'))
    await advance(0)
    expect(sender(pc, 'video').setParameters).toHaveBeenCalledTimes(1)
  })

  it('sends the camera no bigger than the other side shows it, on top of its own limits', async () => {
    const { peer, pc } = await establishedPeer({ quality: 'max', videoSettings: { width: 1920, height: 1080 } })
    peer.setViewHint({ camera: { width: 320, height: 180 } })
    await advance(0)
    expect(sender(pc, 'video').params.encodings[0]).toEqual({
      maxFramerate: 15,
      maxBitrate: 150_000,
      scaleResolutionDownBy: 6,
    })

    peer.setViewHint({ camera: { width: 1920, height: 1080 } }) // put in the big place
    await advance(0)
    expect(sender(pc, 'video').params.encodings[0]).toEqual({
      maxFramerate: 60,
      maxBitrate: 3_000_000,
      scaleResolutionDownBy: 1,
    })
  })

  it('pauses a picture the other side does not show, and sends it again when it does', async () => {
    const { peer, pc } = await establishedPeer()
    peer.setViewHint({ camera: null })
    await advance(0)
    expect(sender(pc, 'video').params.encodings[0].active).toBe(false)

    peer.setViewHint({})
    await advance(0)
    expect(sender(pc, 'video').params.encodings[0]).toEqual({ active: true })
  })

  it('sends a shared screen no bigger than the other side shows it, still first', async () => {
    const { peer, pc } = await establishedPeer({ quality: 'max' })
    await peer.addScreenStream(stream(track('video', { width: 2560, height: 1440 })))
    peer.setViewHint({ screen: { width: 1280, height: 720 } })
    await advance(0)
    expect(sender(pc, 'video', 1).params.encodings[0]).toMatchObject({ scaleResolutionDownBy: 2, priority: 'high' })
  })

  it('does nothing for a hint that changes nothing, or once closed', async () => {
    const { peer, pc } = await establishedPeer()
    peer.setViewHint({ camera: { width: 320, height: 180 } })
    await advance(0)
    const calls = sender(pc, 'video').setParameters.mock.calls.length
    peer.setViewHint({ camera: { width: 320, height: 180 } })
    peer.close()
    peer.setViewHint({ camera: null })
    await advance(0)
    expect(sender(pc, 'video').setParameters.mock.calls.length).toBe(calls)
  })

  it('says in the stats which mode it sends with', async () => {
    const { peer } = await establishedPeer({ dataMode: 'saver' })
    expect((await peer.getConnectionStats()).dataMode).toBe('saver')
  })
})

// ── Route in the console ──────────────────────────────────────────────────────

describe('WebRTCPeer — route in the console', () => {
  const routeLines = () => console.info.mock.calls.map((c) => c[0]).filter((m) => String(m).includes('route:'))

  it('says which pair carries the media once the connection has settled', async () => {
    const { pc } = await establishedPeer()
    pc.route = { local: 'relay', remote: 'host' }
    console.info.mockClear()

    pc.setState('connected')
    await advance(ROUTE_LOG_DELAY_MS - 1)
    expect(routeLines()).toHaveLength(0)
    await advance(1)

    expect(routeLines()).toHaveLength(1)
    expect(routeLines()[0]).toContain('relay<->host=succeeded*')
  })

  it('says nothing for a connection closed in the meantime', async () => {
    const { peer, pc } = await establishedPeer()
    console.info.mockClear()
    pc.setState('connected')
    peer.close()
    await advance(ROUTE_LOG_DELAY_MS * 2)

    expect(routeLines()).toHaveLength(0)
  })
})

// ── Giving up ─────────────────────────────────────────────────────────────────

describe('WebRTCPeer — why a connection is closed', () => {
  const unanswered = async (options = {}) => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')), null, true, undefined, { quality: '1080p' })
    const events = { closed: [], offers: [] }
    peer.addEventListener('closed', (e) => events.closed.push(e.detail.reason))
    peer.addEventListener('offer', (e) => events.offers.push(e.detail.sdp))
    await peer.init()
    return { peer, pc: pcs.at(-1), events, ...options }
  }

  it('says "closed" when the caller closes it', async () => {
    const { peer, events } = await unanswered()
    peer.close()
    expect(events.closed).toEqual(['closed'])
  })

  it('says "failed" when a connection that never worked fails', async () => {
    const { pc, events } = await unanswered()
    pc.setState('failed')
    expect(events.closed).toEqual(['failed'])
  })

  it('says "failed" when the restarts do not help', async () => {
    const { peer, pc, closed } = await establishedPeer()
    const reasons = []
    peer.addEventListener('closed', (e) => reasons.push(e.detail.reason))
    pc.setState('failed')
    for (let i = 0; i < MAX_ICE_RESTARTS; i++) {
      await peer.handleAnswer({ type: 'answer', sdp: 'a' })
      await advance(RESTART_RETRY_MS)
    }
    expect(closed).toHaveBeenCalledOnce()
    expect(reasons).toEqual(['failed'])
  })

  it('says "failed" when the browser closes the connection from outside', async () => {
    const { pc, events } = await unanswered()
    pc.setState('closed')
    expect(events.closed).toEqual(['failed'])
  })

  it('gives up with "timeout" a connection that does not connect in time', async () => {
    const { events } = await unanswered()
    await advance(CONNECT_TIMEOUT_MS - 1)
    expect(events.closed).toEqual([])
    await advance(1)
    expect(events.closed).toEqual(['timeout'])
  })

  it('also gives up a connection that waits for an offer which never comes', async () => {
    const peer = new WebRTCPeer('p', false, stream(track('audio')), null, true, undefined, { quality: '1080p' })
    const reasons = []
    peer.addEventListener('closed', (e) => reasons.push(e.detail.reason))
    await peer.init()
    await advance(CONNECT_TIMEOUT_MS)
    expect(reasons).toEqual(['timeout'])
  })

  it('does not give up a connection that connected, even long after', async () => {
    const { closed } = await establishedPeer()
    await advance(CONNECT_TIMEOUT_MS * 3)
    expect(closed).not.toHaveBeenCalled()
  })

  it('sends an offer nobody answered once more, in case the first was lost', async () => {
    const { events } = await unanswered()
    expect(events.offers).toHaveLength(1)
    await advance(OFFER_RESEND_MS)
    expect(events.offers).toHaveLength(2)
    expect(events.offers[1]).toBe(events.offers[0])
    await advance(CONNECT_TIMEOUT_MS)
    expect(events.offers).toHaveLength(2) // only once
  })

  it('does not send it again once it was answered', async () => {
    const { peer, events } = await unanswered()
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    await advance(OFFER_RESEND_MS * 2)
    expect(events.offers).toHaveLength(1)
  })
})

// ── Status ────────────────────────────────────────────────────────────────────

describe('WebRTCPeer — status', () => {
  const watch = (peer) => {
    const seen = []
    peer.addEventListener('status', (e) => seen.push(e.detail.status))
    return seen
  }

  it('is "connecting" until it connects, then "connected"', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')), null, true, undefined, {
      quality: '1080p',
    })
    const seen = watch(peer)
    await peer.init()
    expect(peer.status).toBe('connecting')
    pcs[0].setState('connecting')
    expect(peer.status).toBe('connecting') // never worked, so it is not a "re-connecting"

    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    pcs[0].setState('connected')
    expect(peer.status).toBe('connected')
    expect(seen).toEqual(['connected'])
  })

  it('is "connected" when ICE connects although connectionState stays behind (WebKit), and is not timed out', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')), null, true, undefined, {
      quality: '1080p',
    })
    const closed = []
    peer.addEventListener('closed', (e) => closed.push(e.detail))
    await peer.init()
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    pcs[0].setState('connecting')
    pcs[0].setIceState('checking')
    expect(peer.status).toBe('connecting')

    pcs[0].setIceState('connected')
    expect(peer.status).toBe('connected')
    await advance(CONNECT_TIMEOUT_MS)
    expect(peer.status).toBe('connected')
    expect(closed).toEqual([])
  })

  it('leaves a later drop of ICE to connectionState, once it has connected', async () => {
    const { peer, pc } = await establishedPeer()
    pc.setState('connecting')
    expect(peer.status).toBe('reconnecting')
    pc.setIceState('completed')
    expect(peer.status).toBe('reconnecting')
  })

  it('is "reconnecting" while a connection that worked is being recovered, then "connected" again', async () => {
    const { peer, pc } = await establishedPeer()
    const seen = watch(peer)

    pc.setState('disconnected')
    expect(peer.status).toBe('connected') // short drops are not worth showing
    await advance(DISCONNECT_GRACE_MS)
    expect(peer.status).toBe('reconnecting')

    pc.setState('connected')
    expect(peer.status).toBe('connected')
    expect(seen).toEqual(['reconnecting', 'connected'])
  })

  it('is "reconnecting" as soon as a connection that worked fails, or goes back to connecting', async () => {
    const { peer, pc } = await establishedPeer()
    pc.setState('connecting')
    expect(peer.status).toBe('reconnecting')

    pc.setState('connected')
    pc.setState('failed')
    expect(peer.status).toBe('reconnecting')
  })

  it('is "reconnecting" for a restart asked for by a change of network', async () => {
    const { peer } = await establishedPeer()
    peer.requestIceRestart('test')
    expect(peer.status).toBe('reconnecting')
  })

  it('is "closed" once closed, announced once', async () => {
    const { peer } = await establishedPeer()
    const seen = watch(peer)
    peer.close()
    peer.close()
    expect(peer.status).toBe('closed')
    expect(seen).toEqual(['closed'])
  })
})

// ── Health ────────────────────────────────────────────────────────────────────

describe('WebRTCPeer — weak connection', () => {
  /** Lets one more check go by, with the given counters since the last one. */
  async function check(pc, { rtt = 0.02, lost = 0, received = 100 } = {}) {
    const total = pc.inbound[0] ?? { packetsLost: 0, packetsReceived: 0 }
    pc.inbound = [{ packetsLost: total.packetsLost + lost, packetsReceived: total.packetsReceived + received }]
    pc.rtt = rtt
    await advance(HEALTH_POLL_MS)
  }

  it('is not shown for one bad check, only for several in a row', async () => {
    const { peer, pc } = await establishedPeer()
    await check(pc) // baseline
    await check(pc, { rtt: (POOR_RTT_MS + 100) / 1000 })
    expect(peer.status).toBe('connected')
    await check(pc, { rtt: (POOR_RTT_MS + 100) / 1000 })
    expect(peer.status).toBe('poor')
  })

  it('is shown when many packets are lost', async () => {
    const { peer, pc } = await establishedPeer()
    await check(pc)
    for (let i = 0; i < HEALTH_SAMPLES; i++) await check(pc, { lost: 20, received: 80 })
    expect(peer.status).toBe('poor')
  })

  it('does not count a few packets lost out of a handful', async () => {
    const { peer, pc } = await establishedPeer()
    await check(pc)
    for (let i = 0; i < HEALTH_SAMPLES + 2; i++) await check(pc, { lost: 5, received: 5 }) // 50% of too few
    expect(peer.status).toBe('connected')
  })

  it('goes away once the connection is fine again, after several good checks', async () => {
    const { peer, pc } = await establishedPeer()
    await check(pc)
    for (let i = 0; i < HEALTH_SAMPLES; i++) await check(pc, { rtt: 1 })
    expect(peer.status).toBe('poor')

    await check(pc)
    expect(peer.status).toBe('poor')
    await check(pc)
    expect(peer.status).toBe('connected')
  })

  it('announces the changes', async () => {
    const { peer, pc } = await establishedPeer()
    const seen = []
    peer.addEventListener('status', (e) => seen.push(e.detail.status))
    await check(pc)
    for (let i = 0; i < HEALTH_SAMPLES; i++) await check(pc, { rtt: 1 })
    for (let i = 0; i < HEALTH_SAMPLES; i++) await check(pc)
    expect(seen).toEqual(['poor', 'connected'])
  })

  it('does not call it weak while it is reconnecting, and stops checking once closed', async () => {
    const { peer, pc } = await establishedPeer()
    pc.setState('disconnected')
    await advance(DISCONNECT_GRACE_MS)
    for (let i = 0; i < 4; i++) await check(pc, { rtt: 1 })
    expect(peer.status).toBe('reconnecting')

    peer.close()
    const spy = vi.spyOn(pc, 'getStats')
    await advance(HEALTH_POLL_MS * 3)
    expect(spy).not.toHaveBeenCalled()
  })
})

// ── Looking for a direct path ─────────────────────────────────────────────────

describe('WebRTCPeer — a relayed connection looks for a direct path now and then', () => {
  const [first, second] = DIRECT_RETRY_DELAYS_MS
  const RELAYED = { local: 'relay', remote: 'srflx' }

  /** A connection on the side that restarts (not the polite one), connected through the route given. */
  async function connected({ route = RELAYED, polite = false, rtcConfig } = {}) {
    const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')), null, polite, rtcConfig)
    await peer.init()
    const pc = pcs[0]
    pc.route = route
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    pc.setState('connected')
    await advance(0)
    pc.offerOptions.length = 0
    return { peer, pc }
  }

  it('restarts ICE after a while, without telling the call it is reconnecting', async () => {
    const { peer, pc } = await connected()
    await advance(first - 1)
    expect(restarts(pc)).toBe(0)
    await advance(1)
    expect(restarts(pc)).toBe(1)
    expect(peer.status).toBe('connected')
  })

  it('tries again later, further apart, then at the last delay for as long as it stays relayed', async () => {
    const { peer, pc } = await connected()
    const answer = () => peer.handleAnswer({ type: 'answer', sdp: 'b' })
    let expected = 0
    for (const delay of [...DIRECT_RETRY_DELAYS_MS, DIRECT_RETRY_DELAYS_MS.at(-1), DIRECT_RETRY_DELAYS_MS.at(-1)]) {
      await advance(delay - 1)
      expect(restarts(pc)).toBe(expected)
      await advance(1)
      expect(restarts(pc)).toBe(++expected)
      await answer()
    }
    expect(second).toBeGreaterThan(first)
  })

  it('looks again later when the route cannot be read', async () => {
    const { peer, pc } = await connected()
    vi.spyOn(peer, 'getConnectionStats').mockRejectedValueOnce(new Error('busy'))
    await advance(first)
    expect(restarts(pc)).toBe(0)
    await advance(first)
    expect(restarts(pc)).toBe(1)
  })

  it('stops once the connection is direct', async () => {
    const { peer, pc } = await connected()
    await advance(first)
    await peer.handleAnswer({ type: 'answer', sdp: 'b' })
    pc.route = { local: 'host', remote: 'host' } // the restart found a direct path
    await advance(DIRECT_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) * 2)
    expect(restarts(pc)).toBe(1)
  })

  it('does nothing on a connection that is direct from the start', async () => {
    const { pc } = await connected({ route: { local: 'host', remote: 'srflx' } })
    await advance(first * 10)
    expect(restarts(pc)).toBe(0)
  })

  it('leaves it to the other side when this one is polite, and never tries with "Always relay"', async () => {
    const { pc } = await connected({ polite: true })
    await advance(first * 10)
    expect(restarts(pc)).toBe(0)

    pcs = []
    const relayOnly = await connected({ rtcConfig: { iceServers: [], iceTransportPolicy: 'relay' } })
    await advance(first * 10)
    expect(restarts(relayOnly.pc)).toBe(0)
  })

  it('waits while the connection is busy, without counting it as a try', async () => {
    const { peer, pc } = await connected()
    pc.signalingState = 'have-remote-offer' // the other side is renegotiating
    await advance(first)
    expect(restarts(pc)).toBe(0)
    pc.signalingState = 'stable'
    await advance(first) // looked at again after the first delay, not the second
    expect(restarts(pc)).toBe(1)
    expect(peer.status).toBe('connected')
  })

  it('does not restart a connection closed while its route was being read', async () => {
    const { peer, pc } = await connected()
    let read
    vi.spyOn(peer, 'getConnectionStats').mockImplementationOnce(() => new Promise((r) => (read = r)))
    await advance(first)
    peer.close()
    read({ relayed: true })
    await advance(0)
    expect(restarts(pc)).toBe(0)
  })

  it('keeps the call going when the restart cannot be made, and tries again later', async () => {
    const { pc } = await connected()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    pc.createOffer = vi.fn().mockRejectedValueOnce(new Error('no')).mockImplementation(FakePC.prototype.createOffer)
    await advance(first)
    expect(console.warn).toHaveBeenCalledWith('[webrtc] ICE restart failed', expect.any(Error))
    await advance(second)
    expect(restarts(pc)).toBe(1)
  })

  it('stops looking once closed', async () => {
    const { peer, pc } = await connected()
    peer.close()
    await advance(first * 10)
    expect(restarts(pc)).toBe(0)
  })
})

// ── Frozen video ──────────────────────────────────────────────────────────────

describe('WebRTCPeer — video that freezes on a connection that says it is fine', () => {
  /** One more check, with the video counters moved on by the given number of frames (and packets). */
  async function check(pc, { frames = 30, withFrames = true } = {}) {
    const video = pc.inbound.find((s) => s.kind === 'video') ?? { kind: 'video', packetsReceived: 0, bytesReceived: 0 }
    video.packetsReceived += frames
    video.bytesReceived += frames * 1000
    if (withFrames) video.framesDecoded = (video.framesDecoded ?? 0) + frames
    pc.inbound = [video]
    await advance(HEALTH_POLL_MS)
  }

  async function frozenAfterMoving({ withFrames = true } = {}) {
    const ctx = await establishedPeer()
    await check(ctx.pc, { withFrames }) // the video is arriving
    await check(ctx.pc, { withFrames })
    return ctx
  }

  it('restarts ICE once the frames have stopped for a few checks', async () => {
    const { pc } = await frozenAfterMoving()
    for (let i = 0; i < FROZEN_CHECKS - 1; i++) await check(pc, { frames: 0 })
    expect(restarts(pc)).toBe(0)

    await check(pc, { frames: 0 })
    expect(restarts(pc)).toBe(1)
  })

  it('shows "reconnecting" meanwhile, and is fine again when the frames are back', async () => {
    const { peer, pc } = await frozenAfterMoving()
    for (let i = 0; i < FROZEN_CHECKS; i++) await check(pc, { frames: 0 })
    expect(peer.status).toBe('reconnecting')

    await check(pc)
    expect(peer.status).toBe('connected')
  })

  it('restarts only once while it stays frozen, then gives the connection up so that it is made again', async () => {
    const { pc, closed } = await frozenAfterMoving()
    for (let i = 0; i < FROZEN_GIVE_UP_CHECKS - 1; i++) await check(pc, { frames: 0 })
    expect(restarts(pc)).toBe(1)
    expect(closed).not.toHaveBeenCalled()

    await check(pc, { frames: 0 })
    expect(closed).toHaveBeenCalledOnce()
    expect(closed.mock.calls[0][0].detail).toEqual({ reason: 'failed' })
  })

  it('does it again for a second freeze after the picture came back', async () => {
    const { peer, pc } = await frozenAfterMoving()
    for (let i = 0; i < FROZEN_CHECKS; i++) await check(pc, { frames: 0 })
    await peer.handleAnswer({ type: 'answer', sdp: 'a' }) // the first restart is answered
    await check(pc)
    for (let i = 0; i < FROZEN_CHECKS; i++) await check(pc, { frames: 0 })
    expect(restarts(pc)).toBe(2)
  })

  it('counts the bytes when the browser does not report decoded frames', async () => {
    const { pc } = await frozenAfterMoving({ withFrames: false })
    for (let i = 0; i < FROZEN_CHECKS - 1; i++) await check(pc, { frames: 0, withFrames: false })
    expect(restarts(pc)).toBe(0)
    await check(pc, { frames: 0, withFrames: false })
    expect(restarts(pc)).toBe(1)
  })

  it('leaves alone a connection that never sent any video (camera off, audio only)', async () => {
    const { peer, pc, closed } = await establishedPeer()
    for (let i = 0; i < FROZEN_GIVE_UP_CHECKS + 2; i++) await check(pc, { frames: 0 })
    expect(restarts(pc)).toBe(0)
    expect(closed).not.toHaveBeenCalled()
    expect(peer.status).toBe('connected')
  })

  it('does not count the time while this tab is in the background', async () => {
    const { pc, closed } = await frozenAfterMoving()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    try {
      for (let i = 0; i < FROZEN_GIVE_UP_CHECKS + 2; i++) await check(pc, { frames: 0 })
    } finally {
      hidden.mockRestore()
    }
    expect(restarts(pc)).toBe(0)
    expect(closed).not.toHaveBeenCalled()
  })

  it('is called weak when the restart cannot be done', async () => {
    const { peer, pc } = await frozenAfterMoving()
    vi.spyOn(peer, 'requestIceRestart').mockReturnValue(false)
    for (let i = 0; i < FROZEN_CHECKS; i++) await check(pc, { frames: 0 })
    expect(peer.status).toBe('poor')
  })

  it('does not count the time while we asked the other side to pause its pictures', async () => {
    const { peer, pc, closed } = await frozenAfterMoving()
    peer.setVideoExpected(false)
    for (let i = 0; i < FROZEN_GIVE_UP_CHECKS + 2; i++) await check(pc, { frames: 0 })
    expect(restarts(pc)).toBe(0)
    expect(closed).not.toHaveBeenCalled()
  })

  it('waits for the pictures to arrive again before judging them, once they are asked for again', async () => {
    const { peer, pc } = await frozenAfterMoving()
    peer.setVideoExpected(false)
    await check(pc, { frames: 0 })
    peer.setVideoExpected(true)
    peer.setVideoExpected(true) // telling it twice changes nothing
    for (let i = 0; i < FROZEN_CHECKS + 1; i++) await check(pc, { frames: 0 }) // the first frames take a moment
    expect(restarts(pc)).toBe(0)

    await check(pc) // they are arriving
    for (let i = 0; i < FROZEN_CHECKS; i++) await check(pc, { frames: 0 })
    expect(restarts(pc)).toBe(1)
  })
})

// ── Fingerprint of the other side ─────────────────────────────────────────────

describe('WebRTCPeer — remote fingerprint', () => {
  it('is the fingerprint of the description we have from the other side', async () => {
    const { pc, peer } = await establishedPeer()
    expect(peer.remoteFingerprint).toBeNull() // the fake answer has none

    pc.remoteDescription = { type: 'answer', sdp: 'a=fingerprint:sha-256 AB:CD' }
    expect(peer.remoteFingerprint).toBe('ab:cd')
  })

  it('is null once closed', async () => {
    const { peer, pc } = await establishedPeer()
    pc.remoteDescription = { type: 'answer', sdp: 'a=fingerprint:sha-256 AB:CD' }
    peer.close()
    expect(peer.remoteFingerprint).toBeNull()
  })
})
