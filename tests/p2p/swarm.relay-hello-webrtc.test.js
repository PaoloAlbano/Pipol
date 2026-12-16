/**
 * The HELLO sent through the relay is faster than the WebRTC offer (which needs createOffer first), so a peer is
 * often registered, without a connection, before the WebRTC handshake starts. That handshake must still happen.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { RoomSwarm } from '../../src/p2p/swarm.js'
import { RelayCipher } from '../../src/p2p/relay-crypto.js'

vi.mock('../../src/p2p/storage.js', () => ({
  getIdentity: () => ({
    publicKey: new Uint8Array([1, 2, 3, 4]),
    secretKey: new Uint8Array(8),
    username: 'me',
  }),
  getRelayUrl: () => null,
  getIceSettings: () => ({ mode: 'default', servers: [], forceRelay: false, chatTurn: false }),
}))

const KEY = new Uint8Array(32).fill(5)
const ROOM = 'workspace-topic'
const ME = '1'.repeat(64)
const ALICE = 'a'.repeat(64)

let peerConnections

class FakePC extends EventTarget {
  constructor() {
    super()
    peerConnections.push(this)
  }
  createDataChannel() {
    this.dc = Object.assign(new EventTarget(), { readyState: 'connecting', send() {}, close: vi.fn() })
    return this.dc
  }
  async createOffer() {
    return { type: 'offer', sdp: 'a=fingerprint:sha-256 AA:BB' }
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'a=fingerprint:sha-256 CC:DD' }
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  close = vi.fn()
}

function makeSwarm() {
  const swarm = new RoomSwarm(ROOM, { relayKey: KEY })
  swarm._localPeerId = ME
  swarm._ws = { readyState: 1, send: vi.fn() }
  const sent = () => swarm._ws.send.mock.calls.map(([raw]) => JSON.parse(raw))
  return { swarm, sent, alice: new RelayCipher(KEY, ROOM) }
}

function helloFromAlice(alice, extra = {}) {
  return {
    type: 'relay-data',
    from: ALICE,
    data: alice.seal({ type: 'HELLO', username: 'alice', messageCoreKey: 'core', ...extra }, ALICE),
  }
}

beforeEach(() => {
  peerConnections = []
  vi.stubGlobal('RTCPeerConnection', FakePC)
  vi.stubGlobal(
    'RTCSessionDescription',
    class {
      constructor(init) {
        Object.assign(this, init)
      }
    }
  )
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('RoomSwarm — WebRTC handshake after a relay HELLO', () => {
  it('answers an offer from a peer already registered by its relay HELLO', async () => {
    const { swarm, sent, alice } = makeSwarm()
    swarm._handleSignal(helloFromAlice(alice))
    expect(swarm.peers.get(ALICE).pc).toBeNull()

    await swarm._handleRTCSignal(ALICE, {
      type: 'offer',
      sdp: { type: 'offer', sdp: 'x' },
      fingerprint: 'AA',
    })

    expect(peerConnections).toHaveLength(1)
    expect(swarm.peers.get(ALICE).pc).toBe(peerConnections[0])
    expect(sent().some((f) => f.type === 'signal' && f.to === ALICE)).toBe(true)
  })

  it('keeps what the HELLO said about the peer when the connection is created', async () => {
    const { swarm, alice } = makeSwarm()
    const joined = []
    swarm.addEventListener('peer-joined', (e) => joined.push(e.detail))
    swarm._handleSignal(helloFromAlice(alice))

    await swarm._handleRTCSignal(ALICE, { type: 'offer', sdp: { type: 'offer', sdp: 'x' } })

    const peer = swarm.peers.get(ALICE)
    expect(peer.username).toBe('alice')
    expect(peer.messageCoreKey).toBe('core')
    expect(peer._joinedFired).toBe(true)
    expect(joined).toHaveLength(1)
  })

  it('initiates the connection to a peer already registered by its relay HELLO', async () => {
    const { swarm, alice } = makeSwarm()
    swarm._handleSignal(helloFromAlice(alice))

    await swarm._initiateConnection(ALICE)

    expect(peerConnections).toHaveLength(1)
    expect(swarm.peers.get(ALICE).pc).toBe(peerConnections[0])
  })

  it('ignores a second offer while a connection to the peer exists', async () => {
    const { swarm } = makeSwarm()
    await swarm._handleRTCSignal(ALICE, { type: 'offer', sdp: { type: 'offer', sdp: 'x' } })
    await swarm._handleRTCSignal(ALICE, { type: 'offer', sdp: { type: 'offer', sdp: 'y' } })
    expect(peerConnections).toHaveLength(1)
  })
})

describe('RoomSwarm — a WebRTC link that ends is not a peer that leaves', () => {
  async function connectedPeer(swarm, alice) {
    swarm._handleSignal(helloFromAlice(alice))
    await swarm._initiateConnection(ALICE)
    return swarm.peers.get(ALICE).pc
  }

  function fail(pc) {
    pc.connectionState = 'failed'
    pc.dispatchEvent(new Event('connectionstatechange'))
  }

  it('keeps the peer, reachable through the relay, when the link fails while signaling is up', async () => {
    const { swarm, sent, alice } = makeSwarm()
    const left = []
    swarm.addEventListener('peer-left', (e) => left.push(e.detail.id))
    const pc = await connectedPeer(swarm, alice)

    fail(pc)

    expect(left).toEqual([])
    expect(swarm.peers.has(ALICE)).toBe(true)
    expect(swarm.peers.get(ALICE)).toMatchObject({ pc: null, dc: null, sendControl: null })
    expect(pc.close).toHaveBeenCalled()
    swarm._ws.send.mockClear()
    swarm.sendToPeer(ALICE, { type: 'CALL_INIT' })
    expect(sent()[0]).toMatchObject({ type: 'relay-data-to', to: ALICE })
  })

  it('keeps the peer when the data channel closes while signaling is up', async () => {
    const { swarm, alice } = makeSwarm()
    const left = []
    swarm.addEventListener('peer-left', (e) => left.push(e.detail.id))
    const pc = await connectedPeer(swarm, alice)

    pc.dc.dispatchEvent(new Event('close'))

    expect(left).toEqual([])
    expect(swarm.peers.has(ALICE)).toBe(true)
  })

  it('drops the peer when the link fails and there is no signaling to say whether they are still there', async () => {
    const { swarm, alice } = makeSwarm()
    const left = []
    swarm.addEventListener('peer-left', (e) => left.push(e.detail.id))
    const pc = await connectedPeer(swarm, alice)
    swarm._ws.readyState = 3

    fail(pc)

    expect(left).toEqual([ALICE])
    expect(swarm.peers.has(ALICE)).toBe(false)
  })

  it('still removes the peer when the signaling server says they left', async () => {
    const { swarm, alice } = makeSwarm()
    const left = []
    swarm.addEventListener('peer-left', (e) => left.push(e.detail.id))
    await connectedPeer(swarm, alice)

    swarm._handleSignal({ type: 'peer-left', peerId: ALICE })

    expect(left).toEqual([ALICE])
  })

  it('ignores the end of a link that has already been replaced', async () => {
    const { swarm, alice } = makeSwarm()
    const left = []
    swarm.addEventListener('peer-left', (e) => left.push(e.detail.id))
    const oldPc = await connectedPeer(swarm, alice)
    fail(oldPc)
    await swarm._initiateConnection(ALICE)
    const newPc = swarm.peers.get(ALICE).pc

    fail(oldPc)

    expect(swarm.peers.get(ALICE).pc).toBe(newPc)
    expect(left).toEqual([])
  })

  it('never becomes its own peer when the relay announces it (it comes back while its old connection is open)', async () => {
    const { swarm, sent } = makeSwarm()
    swarm._handleSignal({ type: 'peer-joined', peerId: ME })
    // What a relay does with a HELLO addressed to the peer that sent it: gives it back
    for (const frame of sent().filter((f) => f.type === 'relay-data-to' && f.to === ME)) {
      swarm._handleSignal({ type: 'relay-data', from: ME, data: frame.data })
    }
    await Promise.resolve()

    expect(sent().filter((f) => f.to === ME)).toHaveLength(0)
    expect(swarm.getPeers().map((p) => p.id)).not.toContain(ME)
    expect(peerConnections).toHaveLength(0)
  })
})

describe('RoomSwarm — a peer that comes back on a new page', () => {
  function events(swarm) {
    const seen = []
    swarm.addEventListener('peer-joined', (e) => seen.push(['joined', e.detail.id]))
    swarm.addEventListener('peer-left', (e) => seen.push(['left', e.detail.id]))
    return seen
  }

  it('is somebody who left and came back when the HELLO comes from another page (a reload)', () => {
    const { swarm, alice } = makeSwarm()
    const seen = events(swarm)
    swarm._handleSignal(helloFromAlice(alice, { session: 'page-1' }))
    swarm._handleSignal(helloFromAlice(alice, { session: 'page-2' }))
    expect(seen).toEqual([
      ['joined', ALICE],
      ['left', ALICE],
      ['joined', ALICE],
    ])
    expect(swarm.peers.has(ALICE)).toBe(true)
  })

  it('is somebody who came back also when we connect to the new page before its HELLO arrives', async () => {
    const { swarm, alice } = makeSwarm()
    const seen = events(swarm)
    swarm._handleSignal(helloFromAlice(alice, { session: 'page-1' }))
    // The relay announces the new page, and we (the smaller id) start the connection to it at once
    swarm._handleSignal({ type: 'peer-joined', peerId: ALICE })
    await vi.waitFor(() => expect(swarm.peers.get(ALICE).pc).toBeTruthy())
    swarm._handleSignal(helloFromAlice(alice, { session: 'page-2' }))
    expect(seen).toEqual([
      ['joined', ALICE],
      ['left', ALICE],
      ['joined', ALICE],
    ])
  })

  it('is the same person when the HELLO comes again from the same page, or from an app that does not say', () => {
    const { swarm, alice } = makeSwarm()
    const seen = events(swarm)
    swarm._handleSignal(helloFromAlice(alice, { session: 'page-1' }))
    swarm._handleSignal(helloFromAlice(alice, { session: 'page-1' })) // the DataChannel and the relay both say hello
    swarm._handleSignal(helloFromAlice(alice))
    swarm._handleSignal(helloFromAlice(alice, { session: 'x'.repeat(100) })) // not a session of the app
    expect(seen).toEqual([['joined', ALICE]])
  })

  it('says which page it is in its own HELLO', () => {
    const { swarm, sent } = makeSwarm()
    swarm._handleSignal({ type: 'peer-joined', peerId: ALICE })
    const hello = sent().find((f) => f.type === 'relay-data-to' && f.to === ALICE)
    const opened = new RelayCipher(KEY, ROOM).open(hello.data, ME, ALICE)
    expect(opened.session).toMatch(/^[0-9a-f]{24}$/)
  })

  it('tells the relay it leaves on purpose when the page is closed or reloaded, until it has left', async () => {
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1
        readyState = 0
        addEventListener() {}
        send() {}
        close() {}
      }
    )
    const swarm = new RoomSwarm(ROOM, { relayKey: KEY, relayUrl: 'wss://relay.example.com' })
    swarm.join().catch(() => {})
    swarm._ws = { readyState: 1, send: vi.fn(), close: vi.fn() }

    window.dispatchEvent(new Event('pagehide'))
    expect(swarm._ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'leave' }))

    const ws = swarm._ws
    await swarm.leave()
    ws.send.mockClear()
    window.dispatchEvent(new Event('pagehide'))
    expect(ws.send).not.toHaveBeenCalled()
  })
})
