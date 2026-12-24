/**
 * Room.calls.test.jsx
 * Room.jsx: WebRTC call signaling, screen share, remote streams, chat handlers
 * and visibility handling, using a fake WebRTCPeer and a fake MessageStore.
 */

import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as crypto from 'hypercore-crypto'
import Room, { mergeViews } from '../../src/components/Room.jsx'
import { createRoomSwarm } from '../../src/p2p/swarm.js'
import { MessageStore } from '../../src/p2p/autobase.js'
import { WebRTCPeer } from '../../src/webrtc/peer.js'
import { reconnectDelay } from '../../src/webrtc/reconnect.js'
import { REACTION_MS } from '../../src/webrtc/callReactions.js'
import * as media from '../../src/webrtc/media.js'
import { sendImageFile } from '../../src/p2p/file-transfer.js'
import { encryptDM, decryptDM } from '../../src/p2p/dm-crypto.js'
import { signOp, toHex } from '../../src/p2p/signing.js'
import { clickStartCall, clickJoinCall } from './callUi.js'

// ── Module mocks ──────────────────────────────────────────────────────────────

let swarmListeners = {}
let swarmMock
let stores = []
let rtcPeers = []

vi.mock('../../src/p2p/swarm.js', () => ({ createRoomSwarm: vi.fn() }))

vi.mock('../../src/p2p/autobase.js', () => ({
  historyPages: (messages) => (messages.length > 0 ? [messages] : []),
  MessageStore: vi.fn().mockImplementation(function () {
    const listeners = {}
    const store = {
      init: vi.fn().mockResolvedValue(undefined),
      on: vi.fn((evt, cb) => {
        listeners[evt] = cb
      }),
      emitMessages: (msgs) => listeners.messages?.(msgs),
      getHistory: vi.fn().mockResolvedValue([]),
      getSignedHistory: vi.fn().mockResolvedValue([]),
      getLastTimestamp: vi.fn().mockResolvedValue(0),
      getLocalCoreKey: vi.fn().mockReturnValue('fake-key'),
      addMessage: vi.fn().mockResolvedValue({ id: 'm1', content: 'hi', timestamp: 1 }),
      receiveMessage: vi.fn(),
      receiveEdit: vi.fn(),
      receiveDelete: vi.fn(),
      createEdit: vi.fn((originalId, newContent) => ({
        originalId,
        newContent,
        editedAt: 5,
        publicKey: 'aabb',
        sig: 'edit-sig',
      })),
      createDelete: vi.fn((originalId) => ({ originalId, publicKey: 'aabb', sig: 'del-sig' })),
      receivePin: vi.fn(),
      createPin: vi.fn((messageId, messageAuthor, pinned) => ({
        messageId,
        messageAuthor,
        pinned,
        at: 7,
        publicKey: 'aabb',
        sig: 'pin-sig',
      })),
      close: vi.fn().mockResolvedValue(undefined),
    }
    stores.push(store)
    return store
  }),
}))

vi.mock('../../src/p2p/file-transfer.js', () => ({
  sendImageFile: vi.fn(),
  FileReceiver: vi.fn().mockImplementation(function () {
    return {
      onMeta: vi.fn(),
      onChunk: vi.fn().mockReturnValue({ id: 'file-msg', content: 'img' }),
    }
  }),
}))

vi.mock('../../src/p2p/dm-crypto.js', () => ({
  encryptDM: vi.fn().mockReturnValue({ nonce: 'n', ciphertext: 'c' }),
  decryptDM: vi.fn().mockReturnValue({ id: 'dm1', content: 'secret' }),
}))

vi.mock('../../src/webrtc/peer.js', () => ({ WebRTCPeer: vi.fn() }))
vi.mock('../../src/webrtc/reconnect.js', () => ({ reconnectDelay: vi.fn(() => 30) }))

const mockGetLocalStream = vi.fn()
vi.mock('../../src/webrtc/media.js', () => ({
  getLocalStream: (...args) => mockGetLocalStream(...args),
  getMissingDevices: vi.fn(() => ({ camera: false, microphone: false })),
  enableDevice: vi.fn(),
  stopLocalStream: vi.fn(),
  setAudioMuted: vi.fn(),
  setVideoMuted: vi.fn(),
  pauseVideoTracks: vi.fn(),
  resumeVideoTracks: vi.fn().mockReturnValue(true),
  switchCamera: vi.fn(),
  startScreenShare: vi.fn(),
  stopScreenShare: vi.fn(),
  getActiveScreenStream: vi.fn(() => null),
}))

// ── jsdom stubs ───────────────────────────────────────────────────────────────

Object.defineProperty(HTMLVideoElement.prototype, 'srcObject', {
  set() {},
  get() {
    return null
  },
  configurable: true,
})

// ── Helpers ───────────────────────────────────────────────────────────────────

const keyPair = crypto.keyPair()
const identity = { publicKey: keyPair.publicKey, secretKey: keyPair.secretKey, username: 'alice' }
const MY_HEX = toHex(keyPair.publicKey)
const peerKeys = crypto.keyPair()
const PEER_HEX = toHex(peerKeys.publicKey)

const baseProps = {
  roomCode: 'room-1',
  identity,
  showStats: false,
  onLeave: vi.fn(),
  onOpenSettings: vi.fn(),
}

function makeFakePeer(...args) {
  const peer = new EventTarget()
  peer.args = args
  peer.peerId = args[0]
  peer.isInitiator = args[1]
  peer.polite = args[4]
  peer.established = false
  peer.init = vi.fn().mockResolvedValue(undefined)
  peer.close = vi.fn(() => peer.dispatchEvent(new CustomEvent('closed')))
  peer.handleOffer = vi.fn().mockResolvedValue(undefined)
  peer.handleAnswer = vi.fn().mockResolvedValue(undefined)
  peer.handleIceCandidate = vi.fn().mockResolvedValue(undefined)
  peer.updateIceServers = vi.fn()
  peer.replaceVideoTrack = vi.fn().mockResolvedValue(undefined)
  peer.replaceAudioTrack = vi.fn().mockResolvedValue(undefined)
  peer.addScreenStream = vi.fn().mockResolvedValue(undefined)
  peer.removeScreenStream = vi.fn().mockResolvedValue(undefined)
  peer.addLocalTrack = vi.fn().mockResolvedValue(undefined)
  peer.getConnectionStats = vi.fn().mockResolvedValue(null)
  peer.setViewHint = vi.fn()
  peer.setVideoExpected = vi.fn()
  rtcPeers.push(peer)
  return peer
}

function resetMocks() {
  swarmListeners = {}
  stores = []
  rtcPeers = []
  swarmMock = {
    addEventListener: vi.fn((evt, cb) => {
      swarmListeners[evt] = cb
    }),
    removeEventListener: vi.fn(),
    sendToAll: vi.fn(),
    sendToPeer: vi.fn(),
    getPeers: vi.fn().mockReturnValue([]),
    leave: vi.fn().mockResolvedValue(undefined),
    peers: new Map(),
    _ws: { readyState: WebSocket.OPEN },
  }
  createRoomSwarm.mockResolvedValue(swarmMock)
  WebRTCPeer.mockImplementation(function (...args) {
    return makeFakePeer(...args)
  })
  mockGetLocalStream.mockResolvedValue(new MediaStream())
}

async function fire(name, detail = {}) {
  const handler = swarmListeners[name]
  if (!handler) throw new Error(`No swarm listener for '${name}'`)
  await act(async () => {
    await handler({ detail })
  })
}

async function setup(props = {}) {
  render(<Room {...baseProps} {...props} />)
  await waitFor(() => screen.getByText(/waiting for peers/i))
}

async function startCall(props = {}) {
  await setup(props)
  await clickStartCall()
  await waitFor(() => screen.getByTitle(/mute microphone/i))
}

function setPeers(...ids) {
  const list = ids.map((id) => ({ id, username: `user-${id}` }))
  swarmMock.getPeers.mockReturnValue(list)
  list.forEach((p) => swarmMock.peers.set(p.id, p))
}

beforeEach(() => {
  localStorage.removeItem('p2p-chat:call-defaults')
  resetMocks()
  vi.clearAllMocks()
  resetMocks()
})

// ── Call signaling ────────────────────────────────────────────────────────────

describe('Room — call signaling', () => {
  it('opens an initiator connection to every current peer when starting a call', async () => {
    setPeers('peer-1', 'peer-2')
    await startCall()
    expect(rtcPeers.map((p) => [p.peerId, p.isInitiator])).toEqual([
      ['peer-1', true],
      ['peer-2', true],
    ])
    rtcPeers.forEach((p) => expect(p.init).toHaveBeenCalled())
  })

  it('creates peer connections with the ICE configuration resolved by the swarm', async () => {
    const rtcConfiguration = { iceServers: [{ urls: ['turn:t:3478'], username: 'u', credential: 'p' }] }
    swarmMock.rtcConfiguration = rtcConfiguration
    setPeers('peer-1')
    await startCall()
    expect(rtcPeers[0].args[5]).toBe(rtcConfiguration)
  })

  it('relays offer, answer and ICE candidates through the swarm', async () => {
    setPeers('peer-1')
    await startCall()
    const [peer] = rtcPeers
    peer.dispatchEvent(new CustomEvent('offer', { detail: { sdp: 'o' } }))
    peer.dispatchEvent(new CustomEvent('answer', { detail: { sdp: 'a' } }))
    peer.dispatchEvent(new CustomEvent('ice-candidate', { detail: { candidate: 'c' } }))
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('peer-1', { type: 'VIDEO_OFFER', sdp: 'o' })
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('peer-1', { type: 'VIDEO_ANSWER', sdp: 'a' })
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('peer-1', { type: 'VIDEO_ICE', candidate: 'c' })
  })

  it('makes exactly one side of a pair polite', async () => {
    setPeers('zzzz', '0001')
    await startCall()
    const byId = Object.fromEntries(rtcPeers.map((p) => [p.peerId, p.args[4]]))
    expect(byId.zzzz).toBe(MY_HEX < 'zzzz')
    expect(byId['0001']).toBe(MY_HEX < '0001')
  })

  it('routes incoming offers to a responder peer when in a call', async () => {
    await startCall()
    await fire('video-offer', { peerId: 'peer-9', sdp: { type: 'offer' } })
    const peer = rtcPeers.find((p) => p.peerId === 'peer-9')
    expect(peer.isInitiator).toBe(false)
    expect(peer.handleOffer).toHaveBeenCalledWith({ type: 'offer' })
  })

  it('ignores offers, answers and ICE when not in a call', async () => {
    await setup()
    await fire('video-offer', { peerId: 'peer-9', sdp: {} })
    await fire('video-answer', { peerId: 'peer-9', sdp: {} })
    await fire('video-ice', { peerId: 'peer-9', candidate: {} })
    expect(rtcPeers).toHaveLength(0)
  })

  it('routes answers and ICE candidates to the matching peer', async () => {
    setPeers('peer-1')
    await startCall()
    await fire('video-answer', { peerId: 'peer-1', sdp: { type: 'answer' } })
    await fire('video-ice', { peerId: 'peer-1', candidate: { c: 1 } })
    expect(rtcPeers[0].handleAnswer).toHaveBeenCalledWith({ type: 'answer' })
    expect(rtcPeers[0].handleIceCandidate).toHaveBeenCalledWith({ c: 1 })
  })

  it('opens a responder connection when a peer starts a call we are already in', async () => {
    await startCall()
    await fire('call-init', { peerId: 'peer-5' })
    expect(rtcPeers.map((p) => [p.peerId, p.isInitiator])).toEqual([['peer-5', false]])
  })

  it('restarts a connection whose offer was sent before the other side joined (both see only themselves)', async () => {
    setPeers('peer-1')
    await startCall()
    const stale = rtcPeers[0]
    expect(stale.established).toBe(false)

    await fire('call-init', { peerId: 'peer-1' })

    expect(stale.close).toHaveBeenCalled()
    expect(rtcPeers).toHaveLength(2)
    expect(rtcPeers[1].peerId).toBe('peer-1')
    expect(rtcPeers[1].isInitiator).toBe(true)
    expect(rtcPeers[1].init).toHaveBeenCalled()
  })

  it('keeps an already established connection when the peer sends CALL_INIT again', async () => {
    setPeers('peer-1')
    await startCall()
    rtcPeers[0].established = true
    await fire('call-init', { peerId: 'peer-1' })
    expect(rtcPeers).toHaveLength(1)
    expect(rtcPeers[0].close).not.toHaveBeenCalled()
  })

  it('connects to a peer that joins the swarm during a call', async () => {
    await startCall()
    setPeers('late')
    await fire('peer-joined', { id: 'late' })
    expect(rtcPeers[0].peerId).toBe('late')
    expect(rtcPeers[0].isInitiator).toBe(true)
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('late', { type: 'CALL_INIT' })
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('late', expect.objectContaining({ type: 'HISTORY_REQ' }))
  })

  it('closes the connection when the peer leaves or ends the call', async () => {
    setPeers('peer-1', 'peer-2')
    await startCall()
    await fire('peer-left', { id: 'peer-1' })
    expect(rtcPeers[0].close).toHaveBeenCalled()
    await fire('call-end', { peerId: 'peer-2' })
    expect(rtcPeers[1].close).toHaveBeenCalled()
  })

  it('closes every connection when the local user ends the call', async () => {
    setPeers('peer-1')
    await startCall()
    await userEvent.click(screen.getByTitle(/leave video call/i))
    expect(rtcPeers[0].close).toHaveBeenCalled()
    expect(media.stopLocalStream).toHaveBeenCalled()
  })

  it('opens the choice of what to start with from the external trigger, and starts the call', async () => {
    const onCallActiveChange = vi.fn()
    const { rerender } = render(<Room {...baseProps} startCallTrigger={0} onCallActiveChange={onCallActiveChange} />)
    await waitFor(() => screen.getByText(/waiting for peers/i))
    rerender(<Room {...baseProps} startCallTrigger={1} onCallActiveChange={onCallActiveChange} />)
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start call' }))
    await waitFor(() => expect(onCallActiveChange).toHaveBeenCalledWith(true))
  })

  it('alerts when camera permission is denied', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    const err = Object.assign(new Error('denied'), { name: 'NotAllowedError' })
    mockGetLocalStream.mockRejectedValueOnce(err)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await setup()
    await clickStartCall()
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(expect.stringMatching(/permission denied/i)))
  })
})

// ── Remote streams and screen share ───────────────────────────────────────────

describe('Room — remote streams', () => {
  const camStream = { id: 'cam-1' }
  const screenStream = { id: 'screen-1' }

  it('renders a tile when a remote stream arrives and removes it when the peer closes', async () => {
    setPeers('peer-1')
    await startCall()
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: camStream } }))
    })
    expect(screen.getByText('peer-1')).toBeInTheDocument()
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('closed'))
    })
    expect(screen.queryByText('peer-1')).toBeNull()
  })

  it('shows an announced screen stream as a separate tile and removes it when sharing ends', async () => {
    setPeers('peer-1')
    await startCall()
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: camStream } }))
    })
    await fire('screen-share-start', { peerId: 'peer-1', streamId: 'screen-1' })
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: screenStream } }))
    })
    expect(screen.getByText('peer-1 (screen)')).toBeInTheDocument()
    expect(screen.getByText('peer-1')).toBeInTheDocument()

    await fire('screen-share-end', { peerId: 'peer-1' })
    expect(screen.queryByText('peer-1 (screen)')).toBeNull()
    expect(screen.getByText('peer-1')).toBeInTheDocument()
  })

  it('still tells the screen from the camera after replacing the connection of a crossing offer', async () => {
    // Their id is above ours: we are the polite side and give way
    setPeers('zzzz')
    await startCall()
    expect(rtcPeers[0].polite).toBe(true)
    await fire('screen-share-start', { peerId: 'zzzz', streamId: 'screen-1' })
    // Our own offer is unanswered when theirs arrives: we answer on a fresh connection
    await fire('video-offer', { peerId: 'zzzz', sdp: { type: 'offer', sdp: 'x' } })
    expect(rtcPeers[0].close).toHaveBeenCalled()
    const fresh = rtcPeers.at(-1)
    expect(fresh).not.toBe(rtcPeers[0])
    await act(async () => {
      fresh.dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: camStream } }))
      fresh.dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: screenStream } }))
    })
    expect(screen.getByText('zzzz (screen)')).toBeInTheDocument()
  })

  it('removes remote streams when the peer leaves', async () => {
    setPeers('peer-1')
    await startCall()
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: camStream } }))
    })
    await fire('peer-left', { id: 'peer-1' })
    expect(screen.queryByText('peer-1')).toBeNull()
  })

  it('shows an avatar instead of the video while the peer has the camera off', async () => {
    setPeers('peer-1')
    await startCall()
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: camStream } }))
    })
    expect(document.querySelectorAll('.video-avatar')).toHaveLength(0)

    await fire('video-state', { peerId: 'peer-1', off: true })
    expect(document.querySelectorAll('.video-avatar')).toHaveLength(1)

    await fire('video-state', { peerId: 'peer-1', off: false })
    expect(document.querySelectorAll('.video-avatar')).toHaveLength(0)
  })

  it('forgets that the camera was off when the peer leaves the call', async () => {
    setPeers('peer-1')
    await startCall()
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: camStream } }))
    })
    await fire('video-state', { peerId: 'peer-1', off: true })
    await fire('call-end', { peerId: 'peer-1' })
    await fire('call-init', { peerId: 'peer-1' })
    await act(async () => {
      rtcPeers.at(-1).dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: camStream } }))
    })
    expect(document.querySelectorAll('.video-avatar')).toHaveLength(0)
  })

  it('announces an active screen share to a peer that connects later', async () => {
    media.getActiveScreenStream.mockReturnValue({ id: 'my-screen' })
    await startCall()
    await fire('call-init', { peerId: 'peer-7' })
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('peer-7', { type: 'SCREEN_SHARE_START', streamId: 'my-screen' })
    expect(rtcPeers[0].args[3]).toEqual({ id: 'my-screen' })
  })
})

describe('Room — local screen share and camera', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getDisplayMedia: vi.fn(), enumerateDevices: vi.fn().mockResolvedValue([]) },
      configurable: true,
    })
  })
  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  })

  function fakeScreen() {
    const track = Object.assign(new EventTarget(), { kind: 'video' })
    const stream = { id: 'my-screen' }
    media.startScreenShare.mockResolvedValue({ stream, screenTrack: track })
    return { track, stream }
  }

  it('adds the screen to every peer connection and removes it on stop', async () => {
    setPeers('peer-1')
    const { stream } = fakeScreen()
    await startCall()
    await userEvent.click(screen.getByTitle(/share screen/i))
    await waitFor(() => expect(rtcPeers[0].addScreenStream).toHaveBeenCalledWith(stream))

    await userEvent.click(screen.getByTitle(/stop screen share/i))
    expect(media.stopScreenShare).toHaveBeenCalled()
    expect(rtcPeers[0].removeScreenStream).toHaveBeenCalled()
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'SCREEN_SHARE_END' })
  })

  it('stops sharing when the browser "Stop sharing" bar ends the track', async () => {
    setPeers('peer-1')
    const { track } = fakeScreen()
    await startCall()
    await userEvent.click(screen.getByTitle(/share screen/i))
    await waitFor(() => screen.getByTitle(/stop screen share/i))
    await act(async () => {
      track.dispatchEvent(new Event('ended'))
    })
    expect(media.stopScreenShare).toHaveBeenCalled()
    expect(screen.getByTitle(/share screen/i)).toBeInTheDocument()
    expect(media.startScreenShare).toHaveBeenCalledTimes(1)
  })

  it('does not share when the picker is cancelled', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    media.startScreenShare.mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }))
    await startCall()
    await userEvent.click(screen.getByTitle(/share screen/i))
    expect(screen.getByTitle(/share screen/i)).toBeInTheDocument()
    media.startScreenShare.mockRejectedValue(new Error('boom'))
    await userEvent.click(screen.getByTitle(/share screen/i))
    expect(screen.getByTitle(/share screen/i)).toBeInTheDocument()
  })

  it('toggles the camera without touching screen share', async () => {
    await startCall()
    await userEvent.click(screen.getByTitle(/turn off camera/i))
    expect(media.setVideoMuted).toHaveBeenCalledWith(true)
    expect(screen.getByTitle(/turn on camera/i)).toBeInTheDocument()
  })

  it('tells the other peers when the camera goes off and on', async () => {
    await startCall()
    await userEvent.click(screen.getByTitle(/turn off camera/i))
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'VIDEO_STATE', off: true })
    await userEvent.click(screen.getByTitle(/turn on camera/i))
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'VIDEO_STATE', off: false })
  })

  it('tells a peer that connects later that the camera is off', async () => {
    await startCall()
    await userEvent.click(screen.getByTitle(/turn off camera/i))
    await fire('call-init', { peerId: 'peer-9' })
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('peer-9', { type: 'VIDEO_STATE', off: true })
  })

  describe('on a device without a camera or a microphone', () => {
    const missing = (camera, microphone) => media.getMissingDevices.mockReturnValueOnce({ camera, microphone })

    it('joins the call without the camera, tells the others it is off, and says so', async () => {
      missing(true, false)
      setPeers('peer-1')
      await startCall()
      expect(screen.getByText(/no camera found/i, { selector: '[role="status"] span' })).toBeInTheDocument()
      expect(swarmMock.sendToPeer).toHaveBeenCalledWith('peer-1', { type: 'VIDEO_STATE', off: true })
      expect(screen.getByTitle(/^turn on camera/i)).toBeEnabled()
      expect(screen.getByTitle(/mute microphone/i)).toBeEnabled()
    })

    it('joins the call without the microphone, which shows as muted', async () => {
      missing(false, true)
      await setup()
      await clickStartCall()
      await waitFor(() => screen.getByTitle(/^unmute microphone/i))
      expect(screen.getByText(/joined without audio/i)).toBeInTheDocument()
      expect(media.setAudioMuted).not.toHaveBeenCalled()
    })

    it('joins a call it can only watch when it has neither', async () => {
      missing(true, true)
      await setup()
      await clickStartCall()
      await waitFor(() => screen.getByTitle(/^turn on camera/i))
      expect(screen.getByText(/to watch and listen/i)).toBeInTheDocument()
      expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'CALL_INIT' })
    })

    it('lets the notice be dismissed, and starts the next call without it', async () => {
      missing(true, false)
      await startCall()
      await userEvent.click(screen.getByLabelText('Dismiss'))
      expect(screen.queryByText(/no camera found/i, { selector: '[role="status"] span' })).not.toBeInTheDocument()

      await userEvent.click(screen.getByTitle(/leave video call/i))
      await clickStartCall()
      await waitFor(() => screen.getByTitle(/turn off camera/i))
      expect(screen.queryByText(/no camera found/i)).not.toBeInTheDocument()
    })

    it('says nothing when both are there', async () => {
      await startCall()
      expect(screen.queryByText(/no camera/i)).not.toBeInTheDocument()
      expect(screen.getByTitle(/turn off camera/i)).toBeEnabled()
    })
  })

  it('says nothing to a peer that connects later while the camera is on', async () => {
    await startCall()
    await fire('call-init', { peerId: 'peer-9' })
    expect(swarmMock.sendToPeer).not.toHaveBeenCalledWith('peer-9', expect.objectContaining({ type: 'VIDEO_STATE' }))
  })

  it('replaces the camera track on every peer after switching camera', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { enumerateDevices: vi.fn().mockResolvedValue([{ kind: 'videoinput' }, { kind: 'videoinput' }]) },
      configurable: true,
    })
    setPeers('peer-1')
    const videoTrack = { kind: 'video' }
    media.switchCamera.mockResolvedValue({ stream: new MediaStream(), videoTrack })
    await startCall()
    await waitFor(() => screen.getByTitle(/switch camera/i))
    await userEvent.click(screen.getByTitle(/switch camera/i))
    await waitFor(() => expect(rtcPeers[0].replaceVideoTrack).toHaveBeenCalledWith(videoTrack))
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  })

  it('keeps the camera off after switching camera when the user had turned it off', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { enumerateDevices: vi.fn().mockResolvedValue([{ kind: 'videoinput' }, { kind: 'videoinput' }]) },
      configurable: true,
    })
    media.switchCamera.mockResolvedValue({ stream: new MediaStream(), videoTrack: { kind: 'video' }, switched: true })
    await startCall()
    await userEvent.click(screen.getByTitle(/turn off camera/i))
    media.setVideoMuted.mockClear()

    await waitFor(() => screen.getByTitle(/switch camera/i))
    await userEvent.click(screen.getByTitle(/switch camera/i))

    await waitFor(() => expect(media.setVideoMuted).toHaveBeenCalledWith(true))
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  })

  it('leaves the camera on after switching camera when it was on', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { enumerateDevices: vi.fn().mockResolvedValue([{ kind: 'videoinput' }, { kind: 'videoinput' }]) },
      configurable: true,
    })
    media.switchCamera.mockResolvedValue({ stream: new MediaStream(), videoTrack: { kind: 'video' }, switched: true })
    await startCall()
    media.setVideoMuted.mockClear()

    await waitFor(() => screen.getByTitle(/switch camera/i))
    await userEvent.click(screen.getByTitle(/switch camera/i))

    await waitFor(() => expect(media.setVideoMuted).toHaveBeenCalledWith(false))
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  })
})

// ── Visibility ────────────────────────────────────────────────────────────────

describe('Room — visibility changes', () => {
  function setVisibility(state) {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  afterEach(() => setVisibility('visible'))

  it('pauses video when hidden outside a call, and resumes when visible again', async () => {
    await setup()
    await act(async () => setVisibility('hidden'))
    expect(media.pauseVideoTracks).toHaveBeenCalled()
    await act(async () => setVisibility('visible'))
    expect(media.resumeVideoTracks).toHaveBeenCalled()
  })

  it('keeps video running when hidden during a call (PiP)', async () => {
    await startCall()
    media.pauseVideoTracks.mockClear()
    await act(async () => setVisibility('hidden'))
    expect(media.pauseVideoTracks).not.toHaveBeenCalled()
  })

  it('re-acquires the stream and swaps camera/mic tracks if the OS killed them', async () => {
    setPeers('peer-1')
    await startCall()
    const video = { kind: 'video' }
    const audio = { kind: 'audio' }
    media.resumeVideoTracks.mockReturnValueOnce(false)
    mockGetLocalStream.mockResolvedValueOnce({
      getVideoTracks: () => [video],
      getAudioTracks: () => [audio],
    })
    await act(async () => setVisibility('visible'))
    await waitFor(() => expect(rtcPeers[0].replaceVideoTrack).toHaveBeenCalledWith(video))
    expect(rtcPeers[0].replaceAudioTrack).toHaveBeenCalledWith(audio)
  })

  it('reconnects the swarm when the websocket closed while hidden', async () => {
    await setup()
    swarmMock._ws.readyState = WebSocket.CLOSED
    createRoomSwarm.mockClear()
    await act(async () => setVisibility('visible'))
    await waitFor(() => expect(createRoomSwarm).toHaveBeenCalled())
    expect(swarmMock.leave).toHaveBeenCalled()
  })

  it('shows an error status when reconnecting fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await setup()
    swarmMock._ws.readyState = WebSocket.CLOSED
    createRoomSwarm.mockRejectedValueOnce(new Error('nope'))
    await act(async () => setVisibility('visible'))
    await waitFor(() => screen.getByText(/reconnect failed: nope/i))
  })
})

// ── Chat handlers ─────────────────────────────────────────────────────────────

describe('Room — chat messages', () => {
  const msg = (over = {}) => ({
    id: 'x1',
    content: 'hello there',
    username: 'bob',
    publicKey: 'ffff',
    timestamp: 10,
    ...over,
  })

  it('stores and broadcasts a typed message', async () => {
    const onMessageSent = vi.fn()
    await setup({ onMessageSent })
    const editor = screen.getByRole('textbox')
    editor.focus()
    await userEvent.type(editor, 'hi{Enter}')
    await waitFor(() => expect(swarmMock.sendToAll).toHaveBeenCalledWith(expect.objectContaining({ type: 'MSG' })))
    expect(stores[0].addMessage).toHaveBeenCalledWith('hi')
    expect(onMessageSent).toHaveBeenCalled()
  })

  describe('before the message store is open', () => {
    /** The next store opens only when `open()` is called. */
    function slowStore() {
      let open
      const gate = new Promise((resolve) => (open = resolve))
      MessageStore.mockImplementationOnce(function () {
        const store = {
          init: vi.fn(() => gate),
          on: vi.fn(),
          getHistory: vi.fn().mockResolvedValue([]),
          getSignedHistory: vi.fn().mockResolvedValue([]),
          getLastTimestamp: vi.fn().mockResolvedValue(0),
          getLocalCoreKey: vi.fn().mockReturnValue('fake-key'),
          addMessage: vi.fn().mockResolvedValue({ id: 'late1', content: 'typed early', timestamp: 1 }),
          receiveMessage: vi.fn(),
          close: vi.fn().mockResolvedValue(undefined),
        }
        stores.push(store)
        return store
      })
      return open
    }

    it('keeps a message typed in the meantime and sends it once the store is open', async () => {
      const open = slowStore()
      render(<Room {...baseProps} />)
      const editor = await screen.findByRole('textbox')
      editor.focus()
      await userEvent.type(editor, 'typed early{Enter}')
      expect(stores[0].addMessage).not.toHaveBeenCalled() // nothing to store it in yet

      await act(async () => open())

      await waitFor(() => expect(stores[0].addMessage).toHaveBeenCalledWith('typed early'))
      await waitFor(() => expect(swarmMock.sendToAll).toHaveBeenCalledWith(expect.objectContaining({ type: 'MSG' })))
    })

    it('does not wait when the store is already open', async () => {
      await setup()
      const editor = screen.getByRole('textbox')
      editor.focus()
      await userEvent.type(editor, 'hi{Enter}')
      await waitFor(() => expect(stores[0].addMessage).toHaveBeenCalledWith('hi'))
    })

    it('gives up with a warning when the store never opens, and does not send anything', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        slowStore() // never opened
        render(<Room {...baseProps} />)
        const editor = await screen.findByRole('textbox')
        editor.focus()
        await userEvent.type(editor, 'lost{Enter}', { advanceTimers: vi.advanceTimersByTime })
        await act(async () => vi.advanceTimersByTime(10_001))

        await waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not open in time')))
        expect(swarmMock.sendToAll).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'MSG' }))
      } finally {
        vi.useRealTimers()
        warn.mockRestore()
      }
    })
  })

  it('broadcasts typing notifications, throttled', async () => {
    await setup()
    const editor = screen.getByRole('textbox')
    editor.focus()
    await userEvent.type(editor, 'abc')
    const typing = swarmMock.sendToAll.mock.calls.filter(([m]) => m.type === 'TYPING' && !m.stopped)
    expect(typing).toHaveLength(1)
  })

  it('says it stopped typing when it sends, for the same channel (otherwise the others drop it)', async () => {
    await setup({ channelName: 'general' })
    const editor = screen.getByRole('textbox')
    editor.focus()
    await userEvent.type(editor, 'hi{Enter}')
    await waitFor(() =>
      expect(swarmMock.sendToAll).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'TYPING', stopped: true, channelName: 'general' })
      )
    )
  })

  it('displays history and live messages from the store', async () => {
    await setup()
    await act(async () => stores[0].emitMessages([msg()]))
    expect(screen.getByText('hello there')).toBeInTheDocument()
  })

  it('stores incoming channel messages and flags mentions', async () => {
    const onPeerMessage = vi.fn()
    await setup({ onPeerMessage })
    await fire('chat-message', { channelName: null, message: msg({ content: 'hey @alice' }) })
    expect(stores[0].receiveMessage).toHaveBeenCalled()
    expect(onPeerMessage).toHaveBeenCalledWith(expect.objectContaining({ mentioned: true }))
  })

  it('ignores channel messages addressed to another channel', async () => {
    await setup({ channelName: 'general' })
    await fire('chat-message', { channelName: 'random', message: msg() })
    expect(stores[0].receiveMessage).not.toHaveBeenCalled()
    await fire('msg-pin', { messageId: 'a', pinned: true, channelName: 'random' })
    expect(stores[0].receivePin).not.toHaveBeenCalled()
  })

  it('answers history requests with newer messages only', async () => {
    await setup()
    stores[0].getSignedHistory.mockResolvedValue([msg({ timestamp: 5 }), msg({ id: 'x2', timestamp: 20 })])
    await fire('history-req', { peerId: 'p', since: 10, channelName: 'room-1' })
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith(
      'p',
      expect.objectContaining({
        type: 'HISTORY_RES',
        messages: [expect.objectContaining({ id: 'x2' })],
      })
    )
  })

  it('does not answer history requests for another channel or with nothing new', async () => {
    await setup()
    await fire('history-req', { peerId: 'p', since: 0, channelName: 'other' })
    await fire('history-req', { peerId: 'p', since: 99, channelName: 'room-1' })
    expect(swarmMock.sendToPeer).not.toHaveBeenCalledWith('p', expect.objectContaining({ type: 'HISTORY_RES' }))
  })

  it('applies remote edits and deletes (the store verifies the signatures)', async () => {
    await setup()
    const edit = { originalId: 'a', newContent: 'new', editedAt: 5, publicKey: 'ffff', sig: 's1' }
    const del = { originalId: 'a', publicKey: 'ffff', sig: 's2' }
    await fire('msg-edit', { ...edit, channelName: null })
    await fire('msg-delete', { ...del, channelName: null })
    expect(stores[0].receiveEdit).toHaveBeenCalledWith(expect.objectContaining(edit))
    expect(stores[0].receiveDelete).toHaveBeenCalledWith(expect.objectContaining(del))
    const pin = { messageId: 'a', messageAuthor: 'ffff', pinned: true, at: 5, publicKey: 'eeee', sig: 's3' }
    await fire('msg-pin', { ...pin, channelName: null })
    expect(stores[0].receivePin).toHaveBeenCalledWith(expect.objectContaining(pin))
  })

  const reaction = (over = {}, signer = peerKeys) =>
    signOp('reaction', 'room-1', { messageId: 'x1', emoji: '👍', removed: false, at: 100, ...over }, signer)

  it('adds a signed reaction from a peer and removes it again', async () => {
    await setup()
    await act(async () => stores[0].emitMessages([msg()]))
    await fire('reaction', { ...reaction(), channelName: null })
    expect(screen.getByText(/👍/)).toBeInTheDocument()
    await fire('reaction', { ...reaction({ removed: true, at: 200 }), channelName: null })
    expect(screen.queryByText(/👍/)).toBeNull()
  })

  it('ignores reactions that are unsigned, forged or signed for another room', async () => {
    await setup()
    await act(async () => stores[0].emitMessages([msg()]))
    const op = reaction()
    await fire('reaction', { ...op, sig: undefined, channelName: null })
    await fire('reaction', { ...op, publicKey: MY_HEX, channelName: null }) // claims to be somebody else
    await fire('reaction', { ...op, emoji: '🎉', channelName: null }) // changed after signing
    await fire('reaction', {
      ...signOp('reaction', 'other-room', { messageId: 'x1', emoji: '👍', removed: false, at: 100 }, peerKeys),
      channelName: null,
    })
    expect(screen.queryByText(/👍|🎉/)).toBeNull()
  })

  it('ignores an old reaction replayed after a newer one', async () => {
    await setup()
    await act(async () => stores[0].emitMessages([msg()]))
    await fire('reaction', { ...reaction({ at: 100 }), channelName: null })
    await fire('reaction', { ...reaction({ removed: true, at: 200 }), channelName: null })
    await fire('reaction', { ...reaction({ at: 100 }), channelName: null }) // replay of the first one
    expect(screen.queryByText(/👍/)).toBeNull()
  })

  it('shows and clears typing indicators', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await setup()
      await act(async () => stores[0].emitMessages([msg()]))
      await fire('typing', { peerId: 'p1', username: 'bob', channelName: null })
      expect(screen.getByText(/bob/i, { selector: '.typing-indicator, .typing-indicator *' })).toBeInTheDocument()
      await act(async () => {
        vi.advanceTimersByTime(3500)
      })
      expect(screen.queryByText(/bob is typing/i)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('receives chunked files through the file receiver', async () => {
    await setup()
    await fire('file-meta', { fileId: 'f', channelName: null })
    await fire('file-chunk', { fileId: 'f' })
    expect(stores[0].receiveMessage).toHaveBeenCalledWith({ id: 'file-msg', content: 'img' })
  })

  it('shows signaling errors as reconnecting', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setup()
    await fire('error', new Error('ws closed'))
    expect(screen.getByText(/reconnecting/i)).toBeInTheDocument()
  })

  it('sends a pasted image file and adds it locally', async () => {
    sendImageFile.mockResolvedValue({ id: 'img1', content: 'img' })
    await setup()
    const input = document.querySelector('input[type="file"]')
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } })
    })
    await waitFor(() => expect(stores[0].receiveMessage).toHaveBeenCalledWith({ id: 'img1', content: 'img' }))
  })

  it('alerts when sending an image fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    sendImageFile.mockRejectedValue(new Error('too big'))
    await setup()
    const input = document.querySelector('input[type="file"]')
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } })
    })
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('too big'))
  })
})

// ── Direct messages ───────────────────────────────────────────────────────────

describe('Room — direct messages', () => {
  const dmProps = { isDM: true, dmPeerPublicKey: Uint8Array.from([1, 2]), dmPeerPubkeyHex: '0102' }

  it('encrypts outgoing DMs for the recipient only', async () => {
    await setup(dmProps)
    const editor = screen.getByRole('textbox')
    editor.focus()
    await userEvent.type(editor, 'psst{Enter}')
    await waitFor(() =>
      expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'DM', to: '0102', nonce: 'n', ciphertext: 'c' })
    )
    expect(swarmMock.sendToAll).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'MSG' }))
    // In a DM the typing messages carry no channel
    expect(swarmMock.sendToAll).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'TYPING', stopped: true, channelName: null })
    )
  })

  it('decrypts DMs addressed to us from the expected peer', async () => {
    await setup(dmProps)
    await fire('dm-message', { from: '0102', to: MY_HEX, nonce: 'n', ciphertext: 'c' })
    expect(stores[0].receiveMessage).toHaveBeenCalledWith({ id: 'dm1', content: 'secret' })
  })

  it('ignores DMs from other senders or addressed to someone else', async () => {
    await setup(dmProps)
    await fire('dm-message', { from: '9999', to: MY_HEX, nonce: 'n', ciphertext: 'c' })
    await fire('dm-message', { from: '0102', to: 'ffff', nonce: 'n', ciphertext: 'c' })
    expect(stores[0].receiveMessage).not.toHaveBeenCalled()
  })

  it('ignores channel messages in a DM room', async () => {
    await setup(dmProps)
    await fire('chat-message', { channelName: null, message: { id: 'z', content: 'x', timestamp: 1 } })
    expect(stores[0].receiveMessage).not.toHaveBeenCalled()
  })

  describe('edits, deletions and reactions', () => {
    const own = { id: 'own1', content: 'my text', username: 'alice', publicKey: MY_HEX, timestamp: 10 }

    async function openOwnMessageMenu() {
      await setup(dmProps)
      await act(async () => stores[0].emitMessages([own]))
      await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
    }

    it('go to the recipient inside the encrypted DM, never in clear to the whole workspace', async () => {
      await openOwnMessageMenu()
      await userEvent.click(screen.getByRole('menuitem', { name: /edit/i }))
      const box = document.querySelector('.message-edit-textarea')
      await userEvent.clear(box)
      await userEvent.type(box, 'changed{Enter}')

      expect(encryptDM).toHaveBeenCalledWith(
        expect.objectContaining({ op: 'edit', originalId: 'own1', newContent: 'changed', sig: 'edit-sig' }),
        identity.secretKey,
        dmProps.dmPeerPublicKey
      )
      expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'DM', to: '0102', nonce: 'n', ciphertext: 'c' })
      expect(swarmMock.sendToAll).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'MSG_EDIT' }))
    })

    it('also keep deletions and reactions out of the clear', async () => {
      await openOwnMessageMenu()
      await userEvent.click(screen.getByRole('menuitem', { name: '👍' }))
      expect(encryptDM).toHaveBeenLastCalledWith(
        expect.objectContaining({ op: 'reaction', messageId: 'own1', emoji: '👍' }),
        identity.secretKey,
        dmProps.dmPeerPublicKey
      )
      await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
      await userEvent.click(screen.getByRole('menuitem', { name: /delete/i }))
      expect(encryptDM).toHaveBeenLastCalledWith(
        expect.objectContaining({ op: 'delete', originalId: 'own1' }),
        identity.secretKey,
        dmProps.dmPeerPublicKey
      )
      expect(swarmMock.sendToAll).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'REACTION' }))
      expect(swarmMock.sendToAll).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'MSG_DELETE' }))
    })

    it('are applied when they arrive inside a DM', async () => {
      await setup(dmProps)
      const dm = (payload) => {
        decryptDM.mockReturnValueOnce(payload)
        return fire('dm-message', { from: '0102', to: MY_HEX, nonce: 'n', ciphertext: 'c' })
      }
      await dm({ op: 'edit', originalId: 'a', newContent: 'x', editedAt: 1, publicKey: '0102', sig: 's' })
      await dm({ op: 'delete', originalId: 'a', publicKey: '0102', sig: 's' })
      await dm({ op: 'pin', messageId: 'a', messageAuthor: '0102', pinned: true, at: 1, publicKey: '0102', sig: 's' })
      expect(stores[0].receivePin).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'a', pinned: true }))
      expect(stores[0].receiveEdit).toHaveBeenCalledWith(expect.objectContaining({ originalId: 'a', newContent: 'x' }))
      expect(stores[0].receiveDelete).toHaveBeenCalledWith(expect.objectContaining({ originalId: 'a' }))

      await act(async () => stores[0].emitMessages([{ ...own, publicKey: '0102' }]))
      await dm({
        ...signOp('reaction', 'room-1', { messageId: 'own1', emoji: '👍', removed: false, at: 1 }, peerKeys),
        op: 'reaction',
      })
      expect(screen.getByText(/👍/)).toBeInTheDocument()
      expect(stores[0].receiveMessage).not.toHaveBeenCalled()
    })

    it('are ignored when they arrive in clear in a DM room', async () => {
      await setup(dmProps)
      await fire('msg-edit', {
        originalId: 'a',
        newContent: 'x',
        editedAt: 1,
        publicKey: 'ffff',
        sig: 's',
        channelName: null,
      })
      await fire('msg-delete', { originalId: 'a', publicKey: 'ffff', sig: 's', channelName: null })
      await fire('msg-pin', { messageId: 'a', messageAuthor: 'ffff', pinned: true, at: 1, channelName: null })
      await fire('reaction', {
        ...signOp('reaction', 'room-1', { messageId: 'a', emoji: '👍', removed: false, at: 1 }, peerKeys),
        channelName: null,
      })
      expect(stores[0].receiveEdit).not.toHaveBeenCalled()
      expect(stores[0].receiveDelete).not.toHaveBeenCalled()
      expect(stores[0].receivePin).not.toHaveBeenCalled()
      expect(screen.queryByText(/👍/)).toBeNull()
    })
  })
})

// ── Audio-only calls ──────────────────────────────────────────────────────────

describe('Room — what to start the call with', () => {
  const cam = { kind: 'video', id: 'cam' }
  const mic = { kind: 'audio', id: 'mic' }

  it('asks first, with both on, and starts with the choice', async () => {
    setPeers('peer-1')
    await setup()
    await userEvent.click(screen.getByRole('button', { name: /start call/i }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('switch', { name: 'Microphone' })).toHaveAttribute('aria-checked', 'true')
    expect(dialog.getByRole('switch', { name: 'Camera' })).toHaveAttribute('aria-checked', 'true')
    expect(mockGetLocalStream).not.toHaveBeenCalled() // nothing is asked of the browser before the choice

    await userEvent.click(dialog.getByRole('button', { name: 'Start call' }))
    await waitFor(() => screen.getByTitle(/mute microphone/i))
    expect(mockGetLocalStream).toHaveBeenCalledWith({ video: true, audio: true })
  })

  it('does not start when the choice is cancelled', async () => {
    await setup()
    await userEvent.click(screen.getByRole('button', { name: /start call/i }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mockGetLocalStream).not.toHaveBeenCalled()
  })

  it('does not ask for a camera left off, and tells the others it is off', async () => {
    setPeers('peer-1')
    await setup()
    await clickStartCall(userEvent, { camera: false })
    await waitFor(() => screen.getByTitle(/^turn on camera/i))

    expect(mockGetLocalStream).toHaveBeenCalledWith({ video: false, audio: true })
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('peer-1', { type: 'VIDEO_STATE', off: true })
    expect(document.querySelector('.room-call-notice')).toBeNull() // the choice needs no explaining
    expect(screen.getByTitle(/mute microphone/i)).toBeInTheDocument()
  })

  it('does not ask for a microphone left off', async () => {
    await setup()
    await clickStartCall(userEvent, { microphone: false })
    await waitFor(() => screen.getByTitle(/^unmute microphone/i))
    expect(mockGetLocalStream).toHaveBeenCalledWith({ video: true, audio: false })
  })

  it('asks for nothing when both are left off, and joins to watch and listen', async () => {
    await setup()
    await clickStartCall(userEvent, { camera: false, microphone: false })
    await waitFor(() => screen.getByTitle(/^turn on camera/i))
    expect(mockGetLocalStream).toHaveBeenCalledWith({ video: false, audio: false })
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'CALL_INIT' })
  })

  it('remembers the choice for the next call', async () => {
    await setup()
    await clickStartCall(userEvent, { camera: false })
    await waitFor(() => screen.getByTitle(/^turn on camera/i))
    await userEvent.click(screen.getByTitle(/leave video call/i))

    await userEvent.click(screen.getByRole('button', { name: /start call/i }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('switch', { name: 'Camera' })).toHaveAttribute('aria-checked', 'false')
    expect(dialog.getByRole('switch', { name: 'Microphone' })).toHaveAttribute('aria-checked', 'true')
  })

  it('is asked also when joining a call, naming who started it', async () => {
    setPeers('p1')
    await setup()
    await fire('call-init', { peerId: 'p1' })
    const modal = within(screen.getByText(/has started a call/i).closest('.call-modal'))
    await userEvent.click(modal.getByRole('button', { name: /^join$/i }))
    expect(screen.queryByText(/has started a call/i)).toBeNull()
    expect(within(screen.getByRole('dialog')).getByText(/^Join .+'s call$/)).toBeInTheDocument()

    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Join now' }))
    await waitFor(() => screen.getByTitle(/mute microphone/i))
    expect(mockGetLocalStream).toHaveBeenCalledWith({ video: true, audio: true })
  })

  it('is asked when joining from the call in progress, and the call can still be declined first', async () => {
    setPeers('p1')
    await setup()
    await fire('call-init', { peerId: 'p1' })
    await userEvent.click(screen.getByRole('button', { name: /decline/i }))
    await clickJoinCall(userEvent, { camera: false })
    await waitFor(() => screen.getByTitle(/^turn on camera/i))
    expect(mockGetLocalStream).toHaveBeenCalledWith({ video: false, audio: true })
  })

  describe('turning on, during the call, what was left off', () => {
    it('opens the camera, shows it, sends it to the others and says it is on', async () => {
      setPeers('peer-1')
      await setup()
      await clickStartCall(userEvent, { camera: false })
      await waitFor(() => screen.getByTitle(/^turn on camera/i))
      const stream = new MediaStream([cam])
      media.enableDevice.mockResolvedValueOnce({ stream, track: cam })

      await userEvent.click(screen.getByTitle(/^turn on camera/i))

      await waitFor(() => screen.getByTitle(/turn off camera/i))
      expect(media.enableDevice).toHaveBeenCalledWith('camera')
      expect(rtcPeers[0].addLocalTrack).toHaveBeenCalledWith(cam, stream)
      expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'VIDEO_STATE', off: false })
      expect(media.setVideoMuted).not.toHaveBeenCalled() // a new track is on already
    })

    it('opens the microphone', async () => {
      setPeers('peer-1')
      await setup()
      await clickStartCall(userEvent, { microphone: false })
      await waitFor(() => screen.getByTitle(/^unmute microphone/i))
      const stream = new MediaStream([mic])
      media.enableDevice.mockResolvedValueOnce({ stream, track: mic })

      await userEvent.click(screen.getByTitle(/^unmute microphone/i))

      await waitFor(() => screen.getByTitle(/^mute microphone/i))
      expect(media.enableDevice).toHaveBeenCalledWith('microphone')
      expect(rtcPeers[0].addLocalTrack).toHaveBeenCalledWith(mic, stream)
    })

    it('does the same from the phone bar', async () => {
      window.innerWidth = 400
      try {
        await setup()
        await clickStartCall(userEvent, { camera: false })
        await waitFor(() => document.querySelector('.room-mobile-callbar'))
        media.enableDevice.mockResolvedValueOnce({ stream: new MediaStream([cam]), track: cam })
        await userEvent.click(
          within(document.querySelector('.room-mobile-callbar')).getByRole('button', { name: 'Turn on camera' })
        )
        expect(media.enableDevice).toHaveBeenCalledWith('camera')
      } finally {
        window.innerWidth = 1024
      }
    })

    it('says so when there is no camera to turn on, and keeps the button for another try', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await setup()
      await clickStartCall(userEvent, { camera: false })
      await waitFor(() => screen.getByTitle(/^turn on camera/i))
      media.enableDevice.mockRejectedValueOnce(Object.assign(new Error('none'), { name: 'NotFoundError' }))

      await userEvent.click(screen.getByTitle(/^turn on camera/i))

      await waitFor(() => screen.getByText('No camera found (or it is in use).'))
      expect(screen.getByTitle(/^turn on camera/i)).toBeInTheDocument()
    })

    it('alerts when the permission is refused', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
      await setup()
      await clickStartCall(userEvent, { microphone: false })
      await waitFor(() => screen.getByTitle(/^unmute microphone/i))
      media.enableDevice.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }))

      await userEvent.click(screen.getByTitle(/^unmute microphone/i))

      await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(expect.stringMatching(/permission.*microphone/i)))
    })

    it('uses the normal toggle again once the device is on', async () => {
      await setup()
      await clickStartCall(userEvent, { camera: false })
      await waitFor(() => screen.getByTitle(/^turn on camera/i))
      media.enableDevice.mockResolvedValueOnce({ stream: new MediaStream([cam]), track: cam })
      await userEvent.click(screen.getByTitle(/^turn on camera/i))
      await waitFor(() => screen.getByTitle(/turn off camera/i))

      await userEvent.click(screen.getByTitle(/turn off camera/i))
      expect(media.enableDevice).toHaveBeenCalledOnce()
      expect(media.setVideoMuted).toHaveBeenLastCalledWith(true)
    })
  })
})

// ── Raised hands and reactions ────────────────────────────────────────────────

describe('Room — raised hands and reactions', () => {
  const cam = { id: 'cam-1' }
  async function callWithPeer() {
    setPeers('peer-1')
    await startCall()
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: cam } }))
    })
  }
  const reactionsOf = (text) =>
    [...document.querySelectorAll('.video-tile')]
      .find((t) => t.textContent.includes(text))
      ?.querySelectorAll('.video-reaction')

  it('shows the hand of somebody who raises it, and takes it away when they lower it', async () => {
    await callWithPeer()
    await fire('hand-raise', { peerId: 'peer-1', raised: true })
    expect(screen.getByRole('img', { name: 'peer-1 raised a hand' })).toBeInTheDocument()
    await fire('hand-raise', { peerId: 'peer-1', raised: true }) // again: nothing changes
    expect(screen.getAllByRole('img', { name: /raised a hand/i })).toHaveLength(1)

    await fire('hand-raise', { peerId: 'peer-1', raised: false })
    expect(screen.queryByRole('img', { name: /raised a hand/i })).toBeNull()
    await fire('hand-raise', { peerId: 'peer-1', raised: false }) // lowering a hand that is not up: nothing
  })

  it('forgets a hand when the person ends their call or leaves', async () => {
    await callWithPeer()
    await fire('hand-raise', { peerId: 'peer-1', raised: true })
    await fire('call-end', { peerId: 'peer-1' })
    await fire('call-init', { peerId: 'peer-1' })
    await act(async () => {
      rtcPeers.at(-1).dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: cam } }))
    })
    expect(screen.queryByRole('img', { name: /raised a hand/i })).toBeNull()

    await fire('hand-raise', { peerId: 'peer-1', raised: true })
    await fire('peer-left', { id: 'peer-1' })
    expect(screen.queryByRole('img', { name: /raised a hand/i })).toBeNull()
  })

  it('raises and lowers our hand, telling the others', async () => {
    await startCall()
    await userEvent.click(screen.getByTitle(/^raise hand/i))
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'HAND_RAISE', raised: true })
    expect(screen.getByRole('img', { name: 'alice raised a hand' })).toBeInTheDocument()

    await userEvent.click(screen.getByTitle(/^lower hand/i))
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'HAND_RAISE', raised: false })
    expect(screen.queryByRole('img', { name: /raised a hand/i })).toBeNull()
  })

  it('tells somebody who connects later that our hand is up, and says nothing when it is down', async () => {
    await startCall()
    await fire('call-init', { peerId: 'peer-8' })
    expect(swarmMock.sendToPeer).not.toHaveBeenCalledWith('peer-8', expect.objectContaining({ type: 'HAND_RAISE' }))

    await userEvent.click(screen.getByTitle(/^raise hand/i))
    await fire('call-init', { peerId: 'peer-9' })
    expect(swarmMock.sendToPeer).toHaveBeenCalledWith('peer-9', { type: 'HAND_RAISE', raised: true })
  })

  it('lowers our hand and clears the tiles when the call ends', async () => {
    await startCall()
    await userEvent.click(screen.getByTitle(/^raise hand/i))
    await userEvent.click(screen.getByTitle(/leave video call/i))
    await clickStartCall()
    await waitFor(() => screen.getByTitle(/^raise hand/i))
    expect(screen.queryByRole('img', { name: /raised a hand/i })).toBeNull()
  })

  describe('reactions', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    })
    afterEach(() => {
      vi.useRealTimers()
    })
    const advance = (ms) => act(async () => vi.advanceTimersByTime(ms))

    it('sends ours, shows it on our tile for a few seconds', async () => {
      await startCall()
      await userEvent.click(screen.getByTitle(/send a reaction/i))
      await userEvent.click(screen.getByRole('menuitem', { name: 'React 🎉' }))
      expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'CALL_REACTION', emoji: '🎉' })
      expect(reactionsOf('(you)')).toHaveLength(1)

      await advance(REACTION_MS)
      expect(reactionsOf('(you)')).toHaveLength(0)
    })

    it('shows what the others send on their tile, each for its own few seconds', async () => {
      await callWithPeer()
      await fire('call-reaction', { peerId: 'peer-1', emoji: '👍' })
      await advance(REACTION_MS / 2)
      await fire('call-reaction', { peerId: 'peer-1', emoji: '😮' })
      expect(reactionsOf('peer-1')).toHaveLength(2)

      await advance(REACTION_MS / 2 + 100) // the first is over, the second is not
      expect(reactionsOf('peer-1')).toHaveLength(1)
      expect(reactionsOf('peer-1')[0].textContent).toBe('😮')

      await advance(REACTION_MS)
      expect(reactionsOf('peer-1')).toHaveLength(0)
    })

    it('shows at most a few at once on a tile', async () => {
      await callWithPeer()
      for (let i = 0; i < 9; i++) await fire('call-reaction', { peerId: 'peer-1', emoji: '👏' })
      expect(reactionsOf('peer-1')).toHaveLength(6)
    })
  })
})

// ── Keyboard shortcuts ────────────────────────────────────────────────────────

describe('Room — keyboard shortcuts in a call', () => {
  const press = (init) => fireEvent.keyDown(document.body, init)
  const release = (init) => fireEvent.keyUp(document.body, init)
  const space = { key: ' ', code: 'Space' }

  it('M mutes and unmutes, V turns the camera off and on, H raises and lowers the hand', async () => {
    await startCall()
    press({ key: 'm' })
    expect(media.setAudioMuted).toHaveBeenLastCalledWith(true)
    await waitFor(() => screen.getByTitle(/^unmute microphone/i))
    press({ key: 'm' })
    expect(media.setAudioMuted).toHaveBeenLastCalledWith(false)

    press({ key: 'v' })
    expect(media.setVideoMuted).toHaveBeenLastCalledWith(true)
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'VIDEO_STATE', off: true })

    press({ key: 'h' })
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'HAND_RAISE', raised: true })
  })

  it('does nothing outside a call, nor while writing a message', async () => {
    await setup()
    press({ key: 'h' })
    expect(swarmMock.sendToAll).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'HAND_RAISE' }))

    await clickStartCall()
    await waitFor(() => screen.getByTitle(/mute microphone/i))
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'h' })
    expect(swarmMock.sendToAll).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'HAND_RAISE' }))
  })

  it('M and V turn on a camera and a microphone that are off, as the buttons do', async () => {
    media.getMissingDevices.mockReturnValueOnce({ camera: true, microphone: true })
    media.enableDevice.mockResolvedValue({ stream: new MediaStream(), track: { kind: 'audio' } })
    await setup()
    await clickStartCall()
    await waitFor(() => screen.getByTitle(/^turn on camera/i))
    press({ key: 'm' })
    await waitFor(() => expect(media.enableDevice).toHaveBeenCalledWith('microphone'))
    press({ key: 'v' })
    await waitFor(() => expect(media.enableDevice).toHaveBeenCalledWith('camera'))
  })

  it('push-to-talk is left out while the microphone is off: there is nothing to open', async () => {
    media.getMissingDevices.mockReturnValueOnce({ camera: false, microphone: true })
    await setup()
    await clickStartCall()
    await waitFor(() => screen.getByTitle(/^unmute microphone/i))
    expect(fireEvent.keyDown(document.body, space)).toBe(true) // not taken from the page
    release(space)
    expect(media.setAudioMuted).not.toHaveBeenCalled()
  })

  it('push-to-talk: the microphone is open while Space is held, and muted again after', async () => {
    await startCall()
    press({ key: 'm' })
    await waitFor(() => screen.getByTitle(/^unmute microphone/i))

    press(space)
    expect(media.setAudioMuted).toHaveBeenLastCalledWith(false)
    await waitFor(() => screen.getByTitle(/^mute microphone/i))

    release(space)
    expect(media.setAudioMuted).toHaveBeenLastCalledWith(true)
    await waitFor(() => screen.getByTitle(/^unmute microphone/i))
  })

  it('push-to-talk does nothing when the microphone is already open', async () => {
    await startCall()
    media.setAudioMuted.mockClear()
    press(space)
    release(space)
    expect(media.setAudioMuted).not.toHaveBeenCalled()
  })

  it('a call ended with Space held does not leave the next one muted', async () => {
    await startCall()
    press({ key: 'm' })
    await waitFor(() => screen.getByTitle(/^unmute microphone/i))
    press(space)
    await userEvent.click(screen.getByTitle(/leave video call/i))
    release(space)

    await clickStartCall()
    await waitFor(() => screen.getByTitle(/^mute microphone/i))
  })

  it('shows the keys in the titles of the buttons', async () => {
    await startCall()
    expect(screen.getByTitle('Mute microphone (M)')).toBeInTheDocument()
    expect(screen.getByTitle('Turn off camera (V)')).toBeInTheDocument()
    expect(screen.getByTitle('Raise hand (H)')).toBeInTheDocument()
    press({ key: 'm' })
    await waitFor(() => screen.getByTitle('Unmute microphone (M, or hold Space to talk)'))
  })
})

// ── Peers and incoming calls ──────────────────────────────────────────────────

describe('Room — peers', () => {
  it('updates the status as peers join and leave', async () => {
    await setup()
    setPeers('p1')
    await fire('peer-joined', { id: 'p1' })
    expect(screen.getByText(/1 peer\(s\) connected/i)).toBeInTheDocument()
    swarmMock.getPeers.mockReturnValue([])
    await fire('peer-left', { id: 'p1' })
    expect(screen.getByText(/waiting for peers/i)).toBeInTheDocument()
  })

  it('dismisses the incoming call banner when the caller leaves', async () => {
    setPeers('p1')
    await setup()
    await fire('call-init', { peerId: 'p1' })
    expect(screen.getByText(/has started a call/i)).toBeInTheDocument()
    await fire('peer-left', { id: 'p1' })
    expect(screen.queryByText(/has started a call/i)).toBeNull()
  })

  it('removes the swarm listeners on unmount', async () => {
    const { unmount } = render(<Room {...baseProps} />)
    await waitFor(() => screen.getByText(/waiting for peers/i))
    unmount()
    expect(swarmMock.removeEventListener).toHaveBeenCalledWith('call-init', expect.any(Function))
  })

  it('shows a retry banner when the relay is unreachable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    createRoomSwarm.mockRejectedValueOnce(new Error('down'))
    render(<Room {...baseProps} />)
    await waitFor(() => screen.getByText(/relay unreachable/i))
  })

  it('reports unsupported browsers', async () => {
    createRoomSwarm.mockRejectedValueOnce(Object.assign(new Error('no webrtc'), { code: 'BROWSER_UNSUPPORTED' }))
    render(<Room {...baseProps} />)
    await waitFor(() => screen.getByText(/no webrtc/i))
  })
})

// ── Own message actions ───────────────────────────────────────────────────────

describe('Room — own message actions', () => {
  const own = { id: 'own1', content: 'my text', username: 'alice', publicKey: MY_HEX, timestamp: 10 }

  async function setupWithOwnMessage() {
    await setup()
    await act(async () => stores[0].emitMessages([own]))
    await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
  }

  it('toggles a reaction optimistically and broadcasts it signed', async () => {
    await setupWithOwnMessage()
    await userEvent.click(screen.getByRole('menuitem', { name: '👍' }))
    expect(swarmMock.sendToAll).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'REACTION',
        messageId: 'own1',
        emoji: '👍',
        removed: false,
        publicKey: MY_HEX,
        sig: expect.stringMatching(/^[0-9a-f]{128}$/),
      })
    )
    expect(screen.getByLabelText(/👍 1/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
    await userEvent.click(screen.getByRole('menuitem', { name: '👍' }))
    expect(swarmMock.sendToAll).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'REACTION', removed: true }))
    expect(screen.queryByLabelText(/👍 1/)).toBeNull()
  })

  it('deletes with a signed operation and broadcasts MSG_DELETE', async () => {
    await setupWithOwnMessage()
    await userEvent.click(screen.getByRole('menuitem', { name: /delete/i }))
    expect(stores[0].createDelete).toHaveBeenCalledWith('own1')
    expect(swarmMock.sendToAll).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'MSG_DELETE', originalId: 'own1', publicKey: 'aabb', sig: 'del-sig' })
    )
  })

  it('edits with a signed operation and broadcasts MSG_EDIT', async () => {
    await setupWithOwnMessage()
    await userEvent.click(screen.getByRole('menuitem', { name: /edit/i }))
    const box = document.querySelector('.message-edit-textarea')
    await userEvent.clear(box)
    await userEvent.type(box, 'changed{Enter}')
    expect(stores[0].createEdit).toHaveBeenCalledWith('own1', 'changed')
    expect(swarmMock.sendToAll).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MSG_EDIT',
        originalId: 'own1',
        newContent: 'changed',
        editedAt: 5,
        sig: 'edit-sig',
      })
    )
  })

  it('pins a message for the whole room with a signed operation, and unpins it', async () => {
    await setupWithOwnMessage()
    await userEvent.click(screen.getByRole('menuitem', { name: /^📌 pin$/i }))
    expect(stores[0].createPin).toHaveBeenCalledWith('own1', MY_HEX, true)
    expect(swarmMock.sendToAll).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'MSG_PIN', messageId: 'own1', pinned: true, sig: 'pin-sig' })
    )

    await act(async () => stores[0].emitMessages([{ ...own, pinned: true, pinnedAt: 7 }]))
    await userEvent.click(screen.getByRole('button', { name: /message actions/i }))
    await userEvent.click(screen.getByRole('menuitem', { name: /unpin/i }))
    expect(stores[0].createPin).toHaveBeenLastCalledWith('own1', MY_HEX, false)
  })

  it('sends a thread reply with the parent id', async () => {
    await setupWithOwnMessage()
    await userEvent.click(screen.getByRole('menuitem', { name: /reply in thread/i }))
    const boxes = screen.getAllByRole('textbox')
    const threadBox = boxes[boxes.length - 1]
    threadBox.focus()
    await userEvent.type(threadBox, 'reply{Enter}')
    await waitFor(() => expect(stores[0].addMessage).toHaveBeenCalledWith('reply', { parentId: 'own1' }))
    expect(swarmMock.sendToAll).toHaveBeenCalledWith(expect.objectContaining({ type: 'MSG' }))
  })
})

// ── Connection stats ──────────────────────────────────────────────────────────

describe('Room — connection stats', () => {
  it('polls peer stats and shows the path and bandwidth badge', async () => {
    setPeers('peer-1')
    await setup({ showStats: true })
    await clickStartCall()
    await waitFor(() => screen.getByTitle(/mute microphone/i))
    rtcPeers[0].getConnectionStats.mockResolvedValue({
      localType: 'host',
      remoteType: 'srflx',
      rtt: 12,
      bytesSent: 1000,
      bytesReceived: 2000,
    })
    await act(async () => {
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: { id: 's' } } }))
    })
    await waitFor(() => expect(screen.getByText(/host ↔ srflx/)).toBeInTheDocument(), { timeout: 4000 })
  })
})

describe('Room — figures of each picture', () => {
  it('works out the data per second of each video received, from one poll to the next', async () => {
    setPeers('peer-1')
    await setup({ showStats: true })
    await clickStartCall()
    await waitFor(() => screen.getByTitle(/mute microphone/i))
    let bytes = 0
    rtcPeers[0].getConnectionStats.mockImplementation(async () => {
      bytes += 4096 // 4 KB more at each poll, every 2 s
      return {
        localType: 'host',
        remoteType: 'srflx',
        rtt: 12,
        bytesSent: 0,
        bytesReceived: bytes,
        videoIn: { cam: { codec: 'VP8', width: 640, height: 360, fps: 15, bytes } },
      }
    })
    await act(async () => {
      const stream = { id: 's', getVideoTracks: () => [{ id: 'cam' }], getTracks: () => [] }
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream } }))
    })
    await waitFor(() => expect(screen.getByText('640×360 · 15 fps · 2KB/s')).toBeInTheDocument(), {
      timeout: 6000,
    })
  })
})

describe('mergeViews', () => {
  it('takes the biggest size of the windows that show a picture, and null when none shows it', () => {
    const big = { width: 1280, height: 720 }
    const small = { width: 320, height: 180 }
    expect(
      mergeViews([
        { camera: small, screen: null },
        { camera: big, screen: null },
      ])
    ).toEqual({
      camera: big,
      screen: null,
    })
    expect(mergeViews([{ camera: small }, undefined])).toEqual({ camera: small })
  })
})

describe('Room — telling the others how big we show them', () => {
  const hintsTo = (peerId) =>
    swarmMock.sendToPeer.mock.calls.filter(([to, msg]) => to === peerId && msg.type === 'VIEW_HINT').map(([, m]) => m)

  function setHidden(hidden) {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  afterEach(() => {
    delete document.hidden
  })

  async function callWithPicture() {
    setPeers('peer-1')
    await startCall()
    await act(async () => {
      const stream = { id: 's', getVideoTracks: () => [{ id: 'cam' }], getTracks: () => [] }
      rtcPeers[0].dispatchEvent(new CustomEvent('remote-stream', { detail: { stream } }))
    })
  }

  it('tells each person in the call how big their camera is shown, once the tiles have settled', async () => {
    await callWithPicture()
    await waitFor(() => expect(hintsTo('peer-1')).toHaveLength(1), { timeout: 3000 })
    const [hint] = hintsTo('peer-1')
    expect(hint.camera.width).toBeGreaterThan(0)
    expect(hint.camera.height).toBeGreaterThan(0)
  })

  it('asks them to pause their pictures while the page is hidden, and to send them again when it is shown', async () => {
    await callWithPicture()
    await waitFor(() => expect(hintsTo('peer-1')).toHaveLength(1), { timeout: 3000 })

    act(() => setHidden(true))
    await waitFor(() => expect(hintsTo('peer-1').at(-1)).toEqual({ type: 'VIEW_HINT', camera: null }), {
      timeout: 3000,
    })
    expect(rtcPeers[0].setVideoExpected).toHaveBeenLastCalledWith(false)

    act(() => setHidden(false))
    expect(hintsTo('peer-1').at(-1).camera.width).toBeGreaterThan(0) // at once, not after the delay
    expect(rtcPeers[0].setVideoExpected).toHaveBeenLastCalledWith(true)
  })

  it('keeps telling the sizes of the Picture-in-Picture window while the page is hidden behind it', async () => {
    Object.defineProperty(document, 'pictureInPictureEnabled', { value: true, configurable: true })
    const pip = {
      document: document.implementation.createHTMLDocument('pip'),
      addEventListener: vi.fn(),
      closed: false,
    }
    pip.close = vi.fn(() => (pip.closed = true))
    window.documentPictureInPicture = { requestWindow: vi.fn().mockResolvedValue(pip) }
    try {
      await callWithPicture()
      await waitFor(() => expect(hintsTo('peer-1')).toHaveLength(1), { timeout: 3000 })
      // Room opens the window for a video that is ready to play
      const video = document.createElement('video')
      video.className = 'video-element'
      Object.defineProperty(video, 'readyState', { value: 1 })
      document.body.appendChild(video)
      await userEvent.click(screen.getAllByTitle(/open picture-in-picture/i)[0])
      video.remove()
      await waitFor(() => expect(pip.document.querySelector('.video-container--pip')).not.toBeNull())

      act(() => setHidden(true))
      await new Promise((r) => setTimeout(r, 900))
      const last = hintsTo('peer-1').at(-1)
      expect(last.camera).not.toBeNull()
      expect(last.camera.width).toBeGreaterThan(0)
    } finally {
      delete window.documentPictureInPicture
      delete document.pictureInPictureEnabled
    }
  })

  it('asks for nothing of a picture shown in no window', async () => {
    await callWithPicture()
    await waitFor(() => expect(hintsTo('peer-1')).toHaveLength(1), { timeout: 3000 })
    act(() => setHidden(true))
    await waitFor(() => expect(hintsTo('peer-1').at(-1).camera).toBeNull(), { timeout: 3000 })
  })

  it('applies what a person says about how they show us to the connection with them', async () => {
    setPeers('peer-1')
    await startCall()
    await fire('view-hint', { peerId: 'peer-1', camera: { width: 320, height: 192 }, screen: undefined })
    expect(rtcPeers[0].setViewHint).toHaveBeenCalledWith({ camera: { width: 320, height: 192 }, screen: undefined })
  })

  it('keeps what a person said until the connection with them is made', async () => {
    await startCall()
    await fire('view-hint', { peerId: 'peer-5', camera: null })
    await fire('call-init', { peerId: 'peer-5' })
    expect(rtcPeers[0].setViewHint).toHaveBeenCalledWith({ camera: null, screen: undefined })
  })

  it('tells nothing after the call has ended', async () => {
    await callWithPicture()
    await userEvent.click(screen.getAllByTitle(/leave video call/i)[0])
    swarmMock.sendToPeer.mockClear()
    await new Promise((r) => setTimeout(r, 700))
    expect(hintsTo('peer-1')).toHaveLength(0)
  })
})

// ── TURN credential renewal ───────────────────────────────────────────────────

describe('Room — TURN credentials', () => {
  const first = { iceServers: [{ urls: ['turn:t:3478'], username: 'u', credential: 'one' }], refreshInMs: 60_000 }
  const second = { iceServers: [{ urls: ['turn:t:3478'], username: 'u', credential: 'two' }], refreshInMs: 60_000 }

  afterEach(() => vi.useRealTimers())

  it('starts a call from freshly renewed credentials', async () => {
    swarmMock.refreshIceConfig = vi.fn().mockResolvedValue(first)
    await startCall()
    expect(swarmMock.refreshIceConfig).toHaveBeenCalled()
  })

  it('renews credentials on the live connections before they expire, and keeps doing so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    swarmMock.rtcConfiguration = first
    swarmMock.refreshIceConfig = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    setPeers('peer-1')
    await startCall()
    swarmMock.refreshIceConfig.mockClear()
    swarmMock.refreshIceConfig.mockResolvedValue(second)

    await act(async () => {
      vi.advanceTimersByTime(61_000)
    })
    expect(swarmMock.refreshIceConfig).toHaveBeenCalledTimes(1)
    expect(rtcPeers[0].updateIceServers).toHaveBeenCalledWith(second)

    await act(async () => {
      vi.advanceTimersByTime(61_000)
    })
    expect(swarmMock.refreshIceConfig).toHaveBeenCalledTimes(2)
  })

  it('stops renewing when the call ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    swarmMock.rtcConfiguration = first
    swarmMock.refreshIceConfig = vi.fn().mockResolvedValue(first)
    await startCall()
    swarmMock.refreshIceConfig.mockClear()

    await userEvent.click(screen.getByTitle(/leave video call/i))
    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(swarmMock.refreshIceConfig).not.toHaveBeenCalled()
  })

  it('does not schedule anything when the credentials never expire (static or no TURN)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    swarmMock.rtcConfiguration = { iceServers: [] }
    swarmMock.refreshIceConfig = vi.fn().mockResolvedValue({ iceServers: [] })
    await startCall()
    swarmMock.refreshIceConfig.mockClear()

    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(swarmMock.refreshIceConfig).not.toHaveBeenCalled()
  })

  it('keeps working if renewing fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    swarmMock.rtcConfiguration = first
    swarmMock.refreshIceConfig = vi.fn().mockResolvedValueOnce(first).mockRejectedValue(new Error('offline'))
    setPeers('peer-1')
    await startCall()

    await act(async () => {
      vi.advanceTimersByTime(61_000)
    })
    expect(rtcPeers[0].updateIceServers).not.toHaveBeenCalled()
    expect(screen.getByTitle(/mute microphone/i)).toBeInTheDocument()
  })
})

// ── Phone layout: the sidebar with the controls is hidden ─────────────────────

describe('Room — call controls on a phone', () => {
  const realWidth = window.innerWidth

  beforeEach(() => {
    window.innerWidth = 400
  })
  afterEach(() => {
    window.innerWidth = realWidth
  })

  it('has microphone and camera buttons under the video', async () => {
    await startCall()
    const bar = document.querySelector('.room-mobile-callbar')
    expect(bar).toBeInTheDocument()
    expect(within(bar).getByRole('button', { name: /mute microphone/i })).toBeInTheDocument()
    expect(within(bar).getByRole('button', { name: /turn off camera/i })).toBeInTheDocument()
  })

  it('mutes and unmutes the microphone', async () => {
    await startCall()
    const bar = document.querySelector('.room-mobile-callbar')
    await userEvent.click(within(bar).getByRole('button', { name: /mute microphone/i }))
    expect(media.setAudioMuted).toHaveBeenCalledWith(true)
    const unmute = within(bar).getByRole('button', { name: /unmute microphone/i })
    expect(unmute).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(unmute)
    expect(media.setAudioMuted).toHaveBeenLastCalledWith(false)
  })

  it('turns the camera off and on, telling the others', async () => {
    await startCall()
    const bar = document.querySelector('.room-mobile-callbar')
    await userEvent.click(within(bar).getByRole('button', { name: /turn off camera/i }))
    expect(media.setVideoMuted).toHaveBeenCalledWith(true)
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'VIDEO_STATE', off: true })
    await userEvent.click(within(bar).getByRole('button', { name: /turn on camera/i }))
    expect(media.setVideoMuted).toHaveBeenLastCalledWith(false)
  })

  it('has one button to start a call in the top bar, which asks what to start with', async () => {
    await setup()
    const header = within(document.querySelector('.room-mobile-header'))
    expect(header.queryByRole('button', { name: /audio/i })).toBeNull()
    await userEvent.click(header.getByRole('button', { name: /call/i }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Start call' }))
    await waitFor(() => document.querySelector('.room-mobile-callbar'))
    expect(mockGetLocalStream).toHaveBeenCalledWith({ video: true, audio: true })
  })

  it('has one button to join a call in progress, which asks what to start with', async () => {
    setPeers('p1')
    await setup()
    await fire('call-init', { peerId: 'p1' })
    await userEvent.click(screen.getByRole('button', { name: /decline/i }))
    const header = within(document.querySelector('.room-mobile-header'))
    await userEvent.click(header.getByRole('button', { name: /📹 1/ }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Join now' }))
    await waitFor(() => document.querySelector('.room-mobile-callbar'))
  })

  it('raises the hand and sends a reaction from the bar', async () => {
    await startCall()
    const bar = within(document.querySelector('.room-mobile-callbar'))
    await userEvent.click(bar.getByRole('button', { name: 'Raise hand' }))
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'HAND_RAISE', raised: true })
    expect(bar.getByRole('button', { name: 'Lower hand' })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(bar.getByTitle(/send a reaction/i))
    await userEvent.click(bar.getByRole('menuitem', { name: 'React 👍' }))
    expect(swarmMock.sendToAll).toHaveBeenCalledWith({ type: 'CALL_REACTION', emoji: '👍' })
  })

  it('is not there before the call', async () => {
    await setup()
    expect(document.querySelector('.room-mobile-callbar')).toBeNull()
  })

  it('is not there on a wide screen, where the sidebar has the controls', async () => {
    window.innerWidth = realWidth
    await startCall()
    expect(document.querySelector('.room-mobile-callbar')).toBeNull()
  })
})

// ── Connecting again, and how it is going ─────────────────────────────────────

describe('Room — reconnecting to somebody in the call', () => {
  const tick = (ms = 120) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))
  const closeWith = (peer, reason) =>
    act(async () => {
      peer.dispatchEvent(new CustomEvent('closed', { detail: reason ? { reason } : undefined }))
    })

  /** A call with peer-1 in it (they sent CALL_INIT), connected through the last connection made. */
  async function callWith(...ids) {
    setPeers(...ids)
    await startCall()
    for (const id of ids) await fire('call-init', { peerId: id })
    return () => rtcPeers.at(-1)
  }

  // The tests that check that NO new connection is made give the wait a safe length: whatever stops the retry
  // (the person leaving, the call ending) has to happen before it is over, on a slow machine too.
  const SLOW_WAIT = 1000
  const afterTheWait = () => tick(SLOW_WAIT + 400)

  beforeEach(() => {
    reconnectDelay.mockClear()
    reconnectDelay.mockReturnValue(30)
  })

  it('connects again, as the one who offers, when a connection could not be kept', async () => {
    const current = await callWith('peer-1')
    const before = rtcPeers.length

    await closeWith(current(), 'failed')

    await waitFor(() => expect(rtcPeers).toHaveLength(before + 1))
    expect(current()).toMatchObject({ peerId: 'peer-1', isInitiator: true })
    expect(current().init).toHaveBeenCalled()
  })

  it('does the same for a connection that never connected in time', async () => {
    const current = await callWith('peer-1')
    const before = rtcPeers.length
    await closeWith(current(), 'timeout')
    await waitFor(() => expect(rtcPeers).toHaveLength(before + 1))
  })

  it('does not, for a connection closed on purpose', async () => {
    const current = await callWith('peer-1')
    const before = rtcPeers.length
    await closeWith(current(), 'closed')
    await closeWith(current())
    await tick()
    expect(rtcPeers).toHaveLength(before)
  })

  it('does not, for somebody who is not in the call', async () => {
    setPeers('peer-1')
    await startCall() // peer-1 never sent CALL_INIT
    const before = rtcPeers.length
    await closeWith(rtcPeers.at(-1), 'timeout')
    await tick()
    expect(rtcPeers).toHaveLength(before)
  })

  it('waits longer at every try, and starts again from the short wait once connected', async () => {
    const current = await callWith('peer-1')
    await closeWith(current(), 'failed')
    await waitFor(() => expect(reconnectDelay).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(rtcPeers.length).toBeGreaterThan(2))

    await closeWith(current(), 'failed')
    await waitFor(() => expect(reconnectDelay).toHaveBeenCalledTimes(2))
    expect(reconnectDelay.mock.calls.map((c) => c[0])).toEqual([0, 1])

    await waitFor(() => expect(rtcPeers.length).toBeGreaterThan(3))
    await act(async () => current().dispatchEvent(new CustomEvent('status', { detail: { status: 'connected' } })))
    await closeWith(current(), 'failed')
    await waitFor(() => expect(reconnectDelay).toHaveBeenCalledTimes(3))
    expect(reconnectDelay.mock.calls[2][0]).toBe(0)
  })

  it('tells which side gives way, so that the two do not offer at once', async () => {
    const current = await callWith('zzzz') // their id is above ours: we are the polite side
    await closeWith(current(), 'failed')
    await waitFor(() => expect(reconnectDelay).toHaveBeenCalled())
    expect(reconnectDelay.mock.calls[0][1]).toBe(true)
  })

  it('does not connect again when the person leaves in the meantime', async () => {
    const current = await callWith('peer-1')
    reconnectDelay.mockReturnValue(SLOW_WAIT)
    const before = rtcPeers.length
    await closeWith(current(), 'failed')
    await fire('peer-left', { id: 'peer-1' })
    await afterTheWait()
    expect(rtcPeers).toHaveLength(before)
  })

  it('does not connect again when the person ends their call in the meantime', async () => {
    const current = await callWith('peer-1')
    reconnectDelay.mockReturnValue(SLOW_WAIT)
    const before = rtcPeers.length
    await closeWith(current(), 'failed')
    await fire('call-end', { peerId: 'peer-1' })
    await afterTheWait()
    expect(rtcPeers).toHaveLength(before)
  })

  it('does not connect again after we end the call', async () => {
    const current = await callWith('peer-1')
    reconnectDelay.mockReturnValue(SLOW_WAIT)
    const before = rtcPeers.length
    await closeWith(current(), 'failed')
    await userEvent.click(screen.getByTitle(/leave video call/i))
    await afterTheWait()
    expect(rtcPeers).toHaveLength(before)
  })

  it('leaves it to the other side when they connected to us first', async () => {
    reconnectDelay.mockReturnValue(SLOW_WAIT)
    const current = await callWith('peer-1')
    await closeWith(current(), 'failed')
    // Their offer arrives before our wait is over: a new connection is made to answer it
    await fire('video-offer', { peerId: 'peer-1', sdp: { type: 'offer', sdp: 'x' } })
    const during = rtcPeers.length
    await afterTheWait()
    expect(rtcPeers).toHaveLength(during)
  })

  it('lets a connection be made to the same person again after one closed (it is not kept in the list)', async () => {
    const current = await callWith('peer-1')
    await closeWith(current(), 'closed')
    const before = rtcPeers.length
    await fire('video-offer', { peerId: 'peer-1', sdp: { type: 'offer', sdp: 'x' } })
    expect(rtcPeers).toHaveLength(before + 1)
  })
})

describe('Room — how the connections are going', () => {
  const statusOf = (peer, status) =>
    act(async () => {
      peer.dispatchEvent(new CustomEvent('status', { detail: { status } }))
    })

  it('shows a tile "Connecting…" for somebody in the call whose picture has not arrived', async () => {
    setPeers('peer-1')
    await startCall()
    expect(screen.queryByText('Connecting…')).toBeNull() // not in the call yet

    await fire('call-init', { peerId: 'peer-1' })
    expect(screen.getByText('Connecting…')).toBeInTheDocument()
    expect(screen.getByText('peer-1')).toBeInTheDocument()
  })

  it('replaces it with the picture once it arrives', async () => {
    setPeers('peer-1')
    await startCall()
    await fire('call-init', { peerId: 'peer-1' })
    await act(async () => {
      rtcPeers.at(-1).dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: { id: 'cam-1' } } }))
      rtcPeers.at(-1).dispatchEvent(new CustomEvent('status', { detail: { status: 'connected' } }))
    })
    expect(screen.queryByText('Connecting…')).toBeNull()
    expect(screen.getByText('peer-1')).toBeInTheDocument()
  })

  it('says "Reconnecting…" over the tile while a connection that worked is recovered', async () => {
    setPeers('peer-1')
    await startCall()
    await fire('call-init', { peerId: 'peer-1' })
    await act(async () => {
      rtcPeers.at(-1).dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: { id: 'cam-1' } } }))
    })
    await statusOf(rtcPeers.at(-1), 'reconnecting')
    expect(screen.getByText('Reconnecting…')).toBeInTheDocument()

    await statusOf(rtcPeers.at(-1), 'connected')
    expect(screen.queryByText('Reconnecting…')).toBeNull()
  })

  it('says "Weak connection" for a connection that works badly', async () => {
    setPeers('peer-1')
    await startCall()
    await fire('call-init', { peerId: 'peer-1' })
    await act(async () => {
      rtcPeers.at(-1).dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: { id: 'cam-1' } } }))
    })
    await statusOf(rtcPeers.at(-1), 'poor')
    expect(screen.getByText('Weak connection')).toBeInTheDocument()
  })

  it('shows the tile as reconnecting, not missing, between the failure and the next try', async () => {
    reconnectDelay.mockReturnValue(60_000) // the next try is far away
    setPeers('peer-1')
    await startCall()
    await fire('call-init', { peerId: 'peer-1' })
    await act(async () => {
      rtcPeers.at(-1).dispatchEvent(new CustomEvent('remote-stream', { detail: { stream: { id: 'cam-1' } } }))
    })
    await statusOf(rtcPeers.at(-1), 'connected')
    await act(async () => {
      rtcPeers.at(-1).dispatchEvent(new CustomEvent('closed', { detail: { reason: 'failed' } }))
    })

    expect(screen.getByText('Reconnecting…')).toBeInTheDocument()
    expect(screen.getByText('peer-1')).toBeInTheDocument()
    reconnectDelay.mockReturnValue(30)
  })

  it('drops the tile of somebody who leaves', async () => {
    setPeers('peer-1')
    await startCall()
    await fire('call-init', { peerId: 'peer-1' })
    expect(screen.getByText('Connecting…')).toBeInTheDocument()

    await fire('peer-left', { id: 'peer-1' })
    expect(screen.queryByText('Connecting…')).toBeNull()
  })
})

describe('Room — an offer from a connection we have never seen', () => {
  const offerWith = (fingerprint) => ({ type: 'offer', sdp: `v=0\r\na=fingerprint:sha-256 ${fingerprint}\r\n` })

  async function establishedWith(id, fingerprint) {
    setPeers(id)
    await startCall()
    rtcPeers[0].established = true
    rtcPeers[0].remoteFingerprint = fingerprint
    return rtcPeers[0]
  }

  it('replaces the connection when they made a new one (theirs failed before ours did)', async () => {
    const old = await establishedWith('peer-1', 'aa:bb')
    const before = rtcPeers.length

    await fire('video-offer', { peerId: 'peer-1', sdp: offerWith('CC:DD') })

    expect(old.close).toHaveBeenCalled()
    expect(rtcPeers).toHaveLength(before + 1)
    expect(rtcPeers.at(-1).handleOffer).toHaveBeenCalled()
    expect(old.handleOffer).not.toHaveBeenCalled()
  })

  it('keeps the connection for an offer of the same one (renegotiation, ICE restart)', async () => {
    const old = await establishedWith('peer-1', 'aa:bb')
    const before = rtcPeers.length

    await fire('video-offer', { peerId: 'peer-1', sdp: offerWith('AA:BB') })

    expect(old.close).not.toHaveBeenCalled()
    expect(rtcPeers).toHaveLength(before)
    expect(old.handleOffer).toHaveBeenCalled()
  })

  it('keeps it when the fingerprint cannot be read on either side', async () => {
    const old = await establishedWith('peer-1', null)
    await fire('video-offer', { peerId: 'peer-1', sdp: { type: 'offer', sdp: 'v=0' } })
    expect(old.close).not.toHaveBeenCalled()
  })

  it('does not touch a connection that is not established yet', async () => {
    setPeers('peer-1')
    await startCall()
    rtcPeers[0].remoteFingerprint = 'aa:bb'
    rtcPeers[0].polite = false // not the case of two offers crossing, which has its own rule
    await fire('video-offer', { peerId: 'peer-1', sdp: offerWith('CC:DD') })
    expect(rtcPeers[0].close).not.toHaveBeenCalled()
    expect(rtcPeers[0].handleOffer).toHaveBeenCalled()
  })
})

// ── Screen kept on during the call ────────────────────────────────────────────

describe('Room — screen wake lock', () => {
  let request
  let lock

  beforeEach(() => {
    lock = Object.assign(new EventTarget(), { release: vi.fn().mockResolvedValue(undefined) })
    request = vi.fn().mockResolvedValue(lock)
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true })
  })
  afterEach(() => {
    delete navigator.wakeLock
  })

  it('keeps the screen on once the call starts, and not before', async () => {
    await setup()
    expect(request).not.toHaveBeenCalled()

    await clickStartCall()
    await waitFor(() => expect(request).toHaveBeenCalledWith('screen'))
  })

  it('lets the screen go when the call ends', async () => {
    await startCall()
    await waitFor(() => expect(request).toHaveBeenCalled())

    await userEvent.click(screen.getByTitle(/leave video call/i))

    await waitFor(() => expect(lock.release).toHaveBeenCalled())
  })
})
