/**
 * peer.test.js
 * Tests WebRTCPeer track bookkeeping and screen-share renegotiation
 * against a minimal fake RTCPeerConnection.
 */

import { WebRTCPeer } from '../../src/webrtc/peer.js'

let pcs

class FakePC {
  constructor() {
    this.signalingState = 'stable'
    this.remoteDescription = null
    this.localDescription = null
    this.senders = []
    this.added = [] // transceivers added without a track
    pcs.push(this)
  }
  addTransceiver(kind, init) {
    this.added.push({ kind, ...init })
  }
  getTransceivers() {
    return this.senders.map((sender) => ({ mid: sender.mid ?? null, sender }))
  }
  // Like a browser: the m-lines of an offer take the transceivers that are not placed yet, in order
  placeSenders(count = this.senders.length) {
    for (const sender of this.senders.filter((s) => s.mid == null).slice(0, count))
      sender.mid = String(this.senders.indexOf(sender))
  }
  addTrack(track, stream) {
    const sender = { track, stream, replaceTrack: vi.fn().mockResolvedValue(undefined) }
    this.senders.push(sender)
    return sender
  }
  removeTrack(sender) {
    this.senders = this.senders.filter((s) => s !== sender)
  }
  async createOffer() {
    return { type: 'offer', sdp: 'offer' }
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'answer' }
  }
  async setLocalDescription(desc) {
    this.localDescription = desc
    if (desc.type === 'offer') this.placeSenders()
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable'
  }
  async setRemoteDescription(desc) {
    this.remoteDescription = desc
    if (desc.type === 'offer') this.placeSenders(desc.mlines)
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable'
  }
  async addIceCandidate() {}
  addEventListener() {}
  close() {}
}

function track(kind) {
  return { kind }
}
function stream(...tracks) {
  return {
    id: `s-${Math.random()}`,
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  }
}

beforeEach(() => {
  pcs = []
  globalThis.RTCPeerConnection = FakePC
  globalThis.RTCSessionDescription = class {
    constructor(init) {
      Object.assign(this, init)
    }
  }
  globalThis.RTCIceCandidate = class {}
})

async function connectedInitiator(screen = null) {
  const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')), screen)
  const offers = []
  peer.addEventListener('offer', (e) => offers.push(e.detail.sdp))
  await peer.init()
  await peer.handleAnswer({ type: 'answer', sdp: 'a' })
  return { peer, offers, pc: pcs[0] }
}

describe('WebRTCPeer — without a camera or a microphone', () => {
  it('as the one who offers, leaves a place to receive what it cannot send', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')), null)
    await peer.init()
    expect(pcs[0].senders).toHaveLength(1)
    expect(pcs[0].added).toEqual([{ kind: 'video', direction: 'recvonly' }])
  })

  it('with nothing to send, receives both', async () => {
    const peer = new WebRTCPeer('p', true, stream(), null)
    await peer.init()
    expect(pcs[0].added.map((t) => t.kind)).toEqual(['audio', 'video'])
  })

  it('adds nothing when it sends both, or when it answers (the offer brings the places)', async () => {
    await new WebRTCPeer('p', true, stream(track('audio'), track('video')), null).init()
    await new WebRTCPeer('q', false, stream(), null).init()
    expect(pcs[0].added).toEqual([])
    expect(pcs[1].added).toEqual([])
  })
})

describe('WebRTCPeer — a camera or microphone turned on later', () => {
  it('sends it from then on and renegotiates', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')), null)
    const offers = []
    peer.addEventListener('offer', (e) => offers.push(e.detail.sdp))
    await peer.init()
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    expect(offers).toHaveLength(1)

    const camera = track('video')
    const localStream = stream(track('audio'), camera)
    await peer.addLocalTrack(camera, localStream)

    expect(pcs[0].senders.map((s) => s.track)).toContain(camera)
    expect(offers).toHaveLength(2)
  })

  it('takes the place of the video that was missing, not a second one', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')), null)
    await peer.init()
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    await peer.addLocalTrack(track('video'), stream())
    await peer.addLocalTrack(track('video'), stream()) // already sending video: nothing to add
    expect(pcs[0].senders.filter((s) => s.track?.kind === 'video')).toHaveLength(1)
  })

  it('works for the microphone too', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('video')), null)
    await peer.init()
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    const mic = track('audio')
    await peer.addLocalTrack(mic, stream(mic))
    expect(pcs[0].senders.map((s) => s.track)).toContain(mic)
  })

  it('waits for the answer to the first offer before renegotiating', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')), null)
    const offers = []
    peer.addEventListener('offer', (e) => offers.push(e.detail.sdp))
    await peer.init()
    await peer.addLocalTrack(track('video'), stream())
    expect(offers).toHaveLength(1)
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    expect(offers).toHaveLength(2)
  })

  it('does nothing once closed', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')), null)
    await peer.init()
    peer.close()
    await peer.addLocalTrack(track('video'), stream())
    expect(pcs[0].senders.filter((s) => s.track?.kind === 'video')).toHaveLength(0)
  })
})

describe('WebRTCPeer — screen share', () => {
  it('sends the screen stream in the initial offer when already sharing', async () => {
    const screen = stream(track('video'))
    const { pc } = await connectedInitiator(screen)
    expect(pc.senders.filter((s) => s.stream === screen)).toHaveLength(1)
    expect(pc.senders).toHaveLength(3)
  })

  it('adds the screen as an extra sender and renegotiates, keeping the camera sender', async () => {
    const { peer, offers, pc } = await connectedInitiator()
    expect(offers).toHaveLength(1)
    const screen = stream(track('video'))
    await peer.addScreenStream(screen)
    expect(pc.senders).toHaveLength(3)
    expect(offers).toHaveLength(2)
  })

  it('removes the screen sender and renegotiates when sharing stops', async () => {
    const { peer, offers, pc } = await connectedInitiator()
    const screen = stream(track('video'))
    await peer.addScreenStream(screen)
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    await peer.removeScreenStream()
    expect(pc.senders).toHaveLength(2)
    expect(offers).toHaveLength(3)
  })

  it('defers renegotiation until the pending offer is answered', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')))
    const offers = []
    peer.addEventListener('offer', (e) => offers.push(e.detail.sdp))
    await peer.init()
    await peer.addScreenStream(stream(track('video')))
    expect(offers).toHaveLength(1)
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    expect(offers).toHaveLength(2)
  })

  it('replaceVideoTrack only touches the camera sender', async () => {
    const { peer, pc } = await connectedInitiator()
    const screen = stream(track('video'))
    await peer.addScreenStream(screen)
    const newCam = track('video')
    await peer.replaceVideoTrack(newCam)
    const [audio, cam, scr] = pc.senders
    expect(cam.replaceTrack).toHaveBeenCalledWith(newCam)
    expect(audio.replaceTrack).not.toHaveBeenCalled()
    expect(scr.replaceTrack).not.toHaveBeenCalled()
  })

  it('initiator ignores a colliding offer', async () => {
    const { peer, pc } = await connectedInitiator()
    pc.signalingState = 'have-local-offer'
    const answers = []
    peer.addEventListener('answer', (e) => answers.push(e.detail.sdp))
    await peer.handleOffer({ type: 'offer', sdp: 'x' })
    expect(answers).toHaveLength(0)
  })

  it('exposes the remote track together with the stream', async () => {
    const peer = new WebRTCPeer('p', false, stream(track('audio')))
    await peer.init()
    const received = []
    peer.addEventListener('remote-stream', (e) => received.push(e.detail))
    const s = { id: 'remote' }
    pcs[0].ontrack({ track: track('video'), streams: [s] })
    expect(received[0].stream).toBe(s)
  })

  it('the polite side rolls back and answers a colliding offer', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio'), track('video')), null, true)
    const answers = []
    peer.addEventListener('answer', (e) => answers.push(e.detail.sdp))
    await peer.init() // sends its own offer -> have-local-offer
    await peer.handleOffer({ type: 'offer', sdp: 'x' })
    expect(answers).toHaveLength(1)
    expect(peer.established).toBe(true)
  })

  it('sends no offer once closed while it was being created', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')))
    const offers = []
    peer.addEventListener('offer', (e) => offers.push(e.detail.sdp))
    globalThis.RTCPeerConnection = class extends FakePC {
      async createOffer() {
        peer.close()
        return { type: 'offer', sdp: 'late' }
      }
    }
    await expect(peer.init()).resolves.toBeUndefined()
    expect(offers).toHaveLength(0)
  })

  describe('answering while sharing the screen', () => {
    async function answerer(mlines) {
      const screen = stream(track('video'))
      const peer = new WebRTCPeer('p', false, stream(track('audio'), track('video')), screen, false)
      const sent = []
      peer.addEventListener('answer', () => sent.push('answer'))
      peer.addEventListener('offer', () => sent.push('offer'))
      await peer.init()
      await peer.handleOffer({ type: 'offer', sdp: 'x', mlines })
      return sent
    }

    it('offers the screen itself when the offer had no m-line for it', async () => {
      // The one who joins offers audio and camera only; our screen has no place in the answer
      expect(await answerer(2)).toEqual(['answer', 'offer'])
    })

    it('does not offer again when the offer had a place for every track', async () => {
      expect(await answerer(3)).toEqual(['answer'])
    })

    it('does not offer when there is no screen', async () => {
      const peer = new WebRTCPeer('p', false, stream(track('audio'), track('video')), null, false)
      const sent = []
      peer.addEventListener('offer', () => sent.push('offer'))
      await peer.init()
      await peer.handleOffer({ type: 'offer', sdp: 'x', mlines: 2 })
      expect(sent).toEqual([])
    })
  })

  it('the impolite side wins even when it is not the initiator', async () => {
    const peer = new WebRTCPeer('p', false, stream(track('audio')), null, false)
    await peer.init()
    pcs[0].signalingState = 'have-local-offer'
    const answers = []
    peer.addEventListener('answer', (e) => answers.push(e.detail.sdp))
    await peer.handleOffer({ type: 'offer', sdp: 'x' })
    expect(answers).toHaveLength(0)
  })

  it('is established only after the first answer', async () => {
    const peer = new WebRTCPeer('p', true, stream(track('audio')))
    await peer.init()
    expect(peer.established).toBe(false)
    await peer.handleAnswer({ type: 'answer', sdp: 'a' })
    expect(peer.established).toBe(true)
  })

  it('creates the connection with the given ICE configuration', async () => {
    const seen = []
    globalThis.RTCPeerConnection = class extends FakePC {
      constructor(config) {
        super()
        seen.push(config)
      }
    }
    const rtcConfig = {
      iceServers: [{ urls: ['turn:t:3478'], username: 'u', credential: 'p' }],
      iceTransportPolicy: 'relay',
    }
    const peer = new WebRTCPeer('p', false, stream(track('audio')), null, false, rtcConfig)
    await peer.init()
    expect(seen[0]).toBe(rtcConfig)
  })

  it('falls back to public STUN when no configuration is given', async () => {
    const seen = []
    globalThis.RTCPeerConnection = class extends FakePC {
      constructor(config) {
        super()
        seen.push(config)
      }
    }
    await new WebRTCPeer('p', false, stream(track('audio'))).init()
    expect(seen[0].iceServers[0].urls).toMatch(/^stun:/)
  })

  describe('getConnectionStats', () => {
    async function statsFor(localCandidate, remoteCandidate) {
      const peer = new WebRTCPeer('p', true, stream(track('audio')))
      await peer.init()
      const entries = [
        { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'l', remoteCandidateId: 'r' },
        { type: 'local-candidate', id: 'l', ...localCandidate },
        { type: 'remote-candidate', id: 'r', ...remoteCandidate },
      ]
      pcs[0].getStats = async () => new Map(entries.map((e, i) => [e.id ?? `p${i}`, e]))
      return peer.getConnectionStats()
    }

    it('reports a direct connection', async () => {
      const stats = await statsFor({ candidateType: 'host' }, { candidateType: 'srflx' })
      expect(stats).toMatchObject({ localType: 'host', remoteType: 'srflx', relayed: false, relayProtocol: null })
    })

    it('names the video codecs in use each way, once each, and none for audio only', async () => {
      const peer = new WebRTCPeer('p', true, stream(track('audio')))
      await peer.init()
      const entries = [
        {
          type: 'candidate-pair',
          id: 'p',
          nominated: true,
          state: 'succeeded',
          localCandidateId: 'l',
          remoteCandidateId: 'r',
        },
        { type: 'local-candidate', id: 'l', candidateType: 'host' },
        { type: 'remote-candidate', id: 'r', candidateType: 'host' },
        { type: 'codec', id: 'c1', mimeType: 'video/VP8' },
        { type: 'codec', id: 'c2', mimeType: 'video/AV1' },
        { type: 'codec', id: 'c3', mimeType: 'audio/opus' },
        { type: 'outbound-rtp', id: 'o1', kind: 'video', codecId: 'c1' }, // camera
        { type: 'outbound-rtp', id: 'o2', kind: 'video', codecId: 'c1' }, // screen
        { type: 'outbound-rtp', id: 'o3', kind: 'audio', codecId: 'c3' },
        {
          type: 'inbound-rtp',
          id: 'i1',
          mediaType: 'video',
          codecId: 'c2',
          trackIdentifier: 'remote-screen',
          frameWidth: 1920,
          frameHeight: 1080,
          framesPerSecond: 4.8,
          bytesReceived: 5000,
        },
        { type: 'inbound-rtp', id: 'i2', kind: 'video', codecId: 'c2' }, // a browser that does not name the track
        { type: 'inbound-rtp', id: 'i3', kind: 'video', trackIdentifier: 'just-started' }, // nothing decoded yet
      ]
      pcs[0].getStats = async () => new Map(entries.map((e) => [e.id, e]))
      const stats = await peer.getConnectionStats()
      expect(stats).toMatchObject({ videoCodecSent: 'VP8', videoCodecReceived: 'AV1' })
      expect(stats.videoIn).toEqual({
        'remote-screen': { codec: 'AV1', width: 1920, height: 1080, fps: 5, bytes: 5000 },
        'just-started': { codec: null, width: null, height: null, fps: null, bytes: 0 },
      })

      pcs[0].getStats = async () => new Map(entries.filter((e) => e.type !== 'inbound-rtp').map((e) => [e.id, e]))
      expect((await peer.getConnectionStats()).videoCodecReceived).toBeNull()
    })

    it('flags a connection relayed through our TURN allocation, with its protocol', async () => {
      const stats = await statsFor({ candidateType: 'relay', relayProtocol: 'udp' }, { candidateType: 'host' })
      expect(stats).toMatchObject({ relayed: true, relayProtocol: 'udp' })
    })

    it('follows the pair the transport says is selected, whatever the nominated flags', async () => {
      const peer = new WebRTCPeer('p', true, stream(track('audio')))
      await peer.init()
      const entries = [
        { type: 'transport', id: 't', selectedCandidatePairId: 'sel' },
        {
          type: 'candidate-pair',
          id: 'old',
          nominated: true,
          state: 'succeeded',
          localCandidateId: 'l1',
          remoteCandidateId: 'r1',
        },
        { type: 'candidate-pair', id: 'sel', state: 'succeeded', localCandidateId: 'l2', remoteCandidateId: 'r2' },
        { type: 'local-candidate', id: 'l1', candidateType: 'relay' },
        { type: 'remote-candidate', id: 'r1', candidateType: 'host' },
        { type: 'local-candidate', id: 'l2', candidateType: 'host' },
        { type: 'remote-candidate', id: 'r2', candidateType: 'host' },
      ]
      pcs[0].getStats = async () => new Map(entries.map((e) => [e.id, e]))
      expect(await peer.getConnectionStats()).toMatchObject({ localType: 'host', remoteType: 'host', relayed: false })
    })

    it('finds the pair in use by its traffic in a browser that flags nothing', async () => {
      const peer = new WebRTCPeer('p', true, stream(track('audio')))
      await peer.init()
      const entries = [
        { type: 'candidate-pair', id: 'idle', state: 'succeeded', localCandidateId: 'l1', remoteCandidateId: 'r1' },
        {
          type: 'candidate-pair',
          id: 'busy',
          state: 'succeeded',
          bytesSent: 10,
          localCandidateId: 'l2',
          remoteCandidateId: 'r2',
        },
        { type: 'local-candidate', id: 'l1', candidateType: 'host' },
        { type: 'remote-candidate', id: 'r1', candidateType: 'host' },
        { type: 'local-candidate', id: 'l2', candidateType: 'relay', relayProtocol: 'tcp' },
        { type: 'remote-candidate', id: 'r2', candidateType: 'srflx' },
      ]
      pcs[0].getStats = async () => new Map(entries.map((e) => [e.id, e]))
      expect(await peer.getConnectionStats()).toMatchObject({ relayed: true, relayProtocol: 'tcp' })
    })

    it('reports nothing before a pair has succeeded', async () => {
      const peer = new WebRTCPeer('p', true, stream(track('audio')))
      await peer.init()
      pcs[0].getStats = async () => new Map([['x', { type: 'candidate-pair', id: 'x', state: 'in-progress' }]])
      expect(await peer.getConnectionStats()).toBeNull()
    })

    it('flags a connection relayed by the other side', async () => {
      const stats = await statsFor({ candidateType: 'host' }, { candidateType: 'relay' })
      expect(stats).toMatchObject({ relayed: true, relayProtocol: null })
    })
  })

  describe('updateIceServers', () => {
    it('swaps the ICE servers on a live connection and keeps the rest of its configuration', async () => {
      const peer = new WebRTCPeer('p', true, stream(track('audio')), null, true, {
        iceServers: [],
        iceTransportPolicy: 'relay',
      })
      await peer.init()
      const calls = []
      pcs[0].getConfiguration = () => ({ iceTransportPolicy: 'relay', iceServers: ['old'] })
      pcs[0].setConfiguration = (c) => calls.push(c)

      const fresh = [{ urls: ['turn:t:3478'], username: 'u', credential: 'new' }]
      peer.updateIceServers({ iceServers: fresh })
      expect(calls).toEqual([{ iceTransportPolicy: 'relay', iceServers: fresh }])
    })

    it('does nothing once the connection is closed, and survives a browser that refuses', async () => {
      const peer = new WebRTCPeer('p', true, stream(track('audio')))
      await peer.init()
      pcs[0].getConfiguration = () => ({})
      pcs[0].setConfiguration = () => {
        throw new Error('InvalidModificationError')
      }
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect(() => peer.updateIceServers({ iceServers: [] })).not.toThrow()

      peer.close()
      expect(() => peer.updateIceServers({ iceServers: [] })).not.toThrow()
    })
  })
})
