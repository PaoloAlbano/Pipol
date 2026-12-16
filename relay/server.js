import http from 'http'
import { WebSocketServer } from 'ws'
import DHT from 'hyperdht'
import { relay } from '@hyperswarm/dht-relay'
import Stream from '@hyperswarm/dht-relay/ws'
import { createIceProvider, isIceDisabled } from './ice.js'
import { createIceGuard } from './ice-guard.js'
import { createTurnstile } from './turnstile.js'
import { createUsageGuard } from './usage-guard.js'
import { getVersionInfo, describeVersion } from './version.js'

const PORT = process.env.PORT || 8787

const versionInfo = getVersionInfo()
console.log(`[relay] running ${describeVersion(versionInfo)}`)

// DHT_RELAY_ENABLED=true: also serve a Hyperswarm DHT relay for browsers on `/`. The app does not use it (it only
// talks to /signal), and without a check it would let anybody use this server as a DHT node, so it is off by default.
const dhtRelayEnabled = process.env.DHT_RELAY_ENABLED === 'true'
let dht = null
if (dhtRelayEnabled) {
  dht = new DHT()
  await dht.ready()
  console.log('[relay] DHT node ready, DHT relay on / (DHT_RELAY_ENABLED)')
}

// LOG_HIDE_SENSITIVE=true: do not log who connects, to which room, or from which address
const hideSensitive = process.env.LOG_HIDE_SENSITIVE === 'true'
if (hideSensitive) console.log('[relay] log: client IPs, room names and peer ids are not logged (LOG_HIDE_SENSITIVE)')

const iceDisabled = isIceDisabled()
if (iceDisabled) console.log('[relay] /ice endpoint: DISABLED (ICE_DISABLED=true), it answers 404')

const iceProvider = createIceProvider()
if (iceProvider.name) console.log(`[relay] TURN credentials: provider "${iceProvider.name}"`)
else if (iceProvider.error) console.warn(`[relay] TURN disabled: ${iceProvider.error}`)
else console.log('[relay] TURN credentials: not configured (clients use public STUN)')

const iceGuard = createIceGuard()
const guardSummary = iceGuard.describe()
console.log(`[relay] /ice access: ${guardSummary.text}`)
if (guardSummary.invalid.length > 0) {
  console.warn(`[relay] ICE_ALLOWED_ORIGINS: ignored invalid entries: ${guardSummary.invalid.join(', ')}`)
}

const turnstile = createTurnstile()
console.log(`[relay] /ice human check (Turnstile): ${turnstile.enabled ? 'required' : 'off (set TURNSTILE_SECRET to require it)'}`)

const usageGuard = createUsageGuard()
if (iceProvider.name === 'cloudflare' && !iceDisabled) {
  console.log(`[relay] TURN usage guard: ${usageGuard.describe()}`)
  usageGuard.start()
}

const rateLimitLogged = new Set()

const server = http.createServer(async (req, res) => {
  if (req.headers.upgrade) return

  // TURN credentials for browsers (any origin: the app and the relay are usually on different hosts)
  if (req.url?.split('?')[0] === '/ice') {
    if (iceDisabled) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not-found' }))
      return
    }
    const verdict = iceGuard.check(req, { rateLimit: req.method !== 'OPTIONS' })
    if (!verdict.ok) {
      // Log each blocked client once, with the proxy chain, so TRUST_PROXY_HOPS can be set from real data
      if (verdict.status === 429 && !hideSensitive && !rateLimitLogged.has(verdict.ip)) {
        if (rateLimitLogged.size >= 5000) rateLimitLogged.clear()
        rateLimitLogged.add(verdict.ip)
        const chain = req.headers['x-forwarded-for'] ?? 'none'
        console.warn(
          `[relay] /ice rate limit hit for ${verdict.ip} (TRUST_PROXY_HOPS=${iceGuard.hops}, X-Forwarded-For: ${chain}, socket: ${req.socket.remoteAddress})`
        )
      }
      res.writeHead(verdict.status, { ...verdict.headers, 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: verdict.error }))
      return
    }
    const cors = verdict.headers
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }
    if (turnstile.enabled) {
      const human = await turnstile.verify(req.headers['x-turnstile-token'], iceGuard.clientIp(req))
      if (!human.ok) {
        if (human.codes?.length) console.warn(`[relay] /ice Turnstile refused: ${human.codes.join(', ')}`)
        res.writeHead(human.status, { ...cors, 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: human.error }))
        return
      }
    }
    try {
      // Monthly budget used up: issue nothing, clients fall back to public STUN
      if (usageGuard.exhausted) {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({ iceServers: [], ttl: 0 }))
        return
      }
      const { iceServers, ttl } = await iceProvider.get()
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ iceServers, ttl }))
    } catch (err) {
      console.warn('[relay] /ice failed:', err.message)
      res.writeHead(502, { ...cors, 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'ice-unavailable' }))
    }
    return
  }

  // Which version is running (any origin: the app may show it)
  if (req.url?.split('?')[0] === '/version') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify(versionInfo))
    return
  }

  // Health check for tests / load balancers
  res.writeHead(200, { 'Content-Type': 'text/plain' })
  res.end('OK')
})

// ── DHT relay WebSocket server (path: /) ──────────────────────────────────────
const wssDHT = new WebSocketServer({ noServer: true })
const dhtConnections = new Set()

wssDHT.on('connection', (socket, req) => {
  const ip = req.socket.remoteAddress + ':' + req.socket.remotePort
  dhtConnections.add(socket)
  if (!hideSensitive) console.log(`[relay] DHT + connected: ${ip}  (total: ${dhtConnections.size})`)
  socket.on('close', () => {
    dhtConnections.delete(socket)
    if (!hideSensitive) console.log(`[relay] DHT - disconnected: ${ip}  (total: ${dhtConnections.size})`)
  })
  relay(dht, new Stream(false, socket))
})

// ── Signaling WebSocket server (path: /signal) ───────────────────────────────
// Simple room-based WebSocket signaling for browser-to-browser WebRTC.
// Signals and relay-data payloads are sealed by the clients (end-to-end): the relay forwards opaque data.
// Limits, so that nobody (no account is needed to connect) can use up the relay's memory. Each can be set in the
// environment; see docs/relay.md.
const envNumber = (name, fallback) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}
// The biggest legitimate message is one image (5 MB, as a data URL, sealed): a page of the history carries one at most
const MAX_MESSAGE_BYTES = envNumber('MAX_MESSAGE_MB', 16) * 1024 * 1024
const MAX_PEERS_PER_ROOM = envNumber('MAX_PEERS_PER_ROOM', 100)
const MAX_CONNECTIONS_PER_IP = envNumber('MAX_CONNECTIONS_PER_IP', 50)
// Room names are hashes and peer ids public keys (64 hex characters): anything much longer is not from the app
const MAX_ID_LENGTH = 128
const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH

const wssSignal = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })
const rooms = new Map() // roomCode → Map<peerId, ws>
const connectionsPerIp = new Map() // ip → number of open signaling connections

// Heartbeat: a ping every HEARTBEAT_INTERVAL_MS. A client that did not answer the previous one is gone (browsers
// answer pings by themselves): it is dropped so its room does not keep a dead peer, and the traffic also stops
// proxies and load balancers from closing connections that look idle.
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_INTERVAL_MS) || 25_000
setInterval(() => {
  for (const client of wssSignal.clients) {
    if (client.isAlive === false) {
      client.terminate()
      continue
    }
    client.isAlive = false
    client.ping()
  }
}, HEARTBEAT_MS).unref()

// A connection that drops without saying goodbye (a phone changing network, a tunnel) is given time to come back
// with the same peerId before the others are told it left: a call between them can carry on meanwhile. A client
// that leaves on purpose sends `leave` and is dropped at once. 0 turns the wait off.
const graceEnv = process.env.PEER_LEFT_GRACE_MS
const graceMs = graceEnv === undefined || graceEnv === '' ? NaN : Number(graceEnv)
const PEER_LEFT_GRACE_MS = Number.isFinite(graceMs) ? graceMs : 10_000

// A client that cannot keep up (its send buffer keeps growing) is cut off instead of using the relay's memory;
// it reconnects and catches up through the history sync.
const MAX_CLIENT_BUFFER = (Number(process.env.MAX_CLIENT_BUFFER_MB) || 32) * 1024 * 1024
let slowClientsClosed = 0

function deliver(peerWs, payload) {
  if (peerWs.readyState !== 1) return
  if (peerWs.bufferedAmount > MAX_CLIENT_BUFFER) {
    slowClientsClosed++
    peerWs.terminate()
    return
  }
  peerWs.send(payload)
}

// RELAY_STATS_INTERVAL_SEC=N: one line every N seconds with the load of the relay (no identifiers)
const statsSeconds = Number(process.env.RELAY_STATS_INTERVAL_SEC) || 0
if (statsSeconds > 0) {
  setInterval(() => {
    const { rss, heapUsed } = process.memoryUsage()
    const mb = (bytes) => Math.round(bytes / 1048576)
    console.log(
      `[relay] stats: connections=${wssSignal.clients.size} rooms=${rooms.size} rss=${mb(rss)}MB heap=${mb(heapUsed)}MB slowClientsClosed=${slowClientsClosed}`
    )
  }, statsSeconds * 1000).unref()
}

wssSignal.on('connection', (ws, req) => {
  let peerId = null
  let roomCode = null

  const ip = iceGuard.clientIp(req)
  const open = (connectionsPerIp.get(ip) ?? 0) + 1
  connectionsPerIp.set(ip, open)
  ws.on('close', () => {
    const left = (connectionsPerIp.get(ip) ?? 1) - 1
    if (left > 0) connectionsPerIp.set(ip, left)
    else connectionsPerIp.delete(ip)
  })
  if (open > MAX_CONNECTIONS_PER_IP) {
    ws.close(1008, 'too many connections')
    return
  }

  ws.isAlive = true
  ws.on('pong', () => {
    ws.isAlive = true
  })

  ws.on('message', (raw) => {
    let msg
    try { msg = JSON.parse(raw) } catch { return }

    if (msg.type === 'join') {
      // One room per connection: the app opens a new connection to join again. A second join would leave the first
      // room's entry behind forever.
      if (peerId !== null || !isId(msg.peerId) || !isId(msg.room)) {
        ws.close(1008, 'invalid join')
        return
      }
      const room = rooms.get(msg.room) ?? new Map()
      if (room.size >= MAX_PEERS_PER_ROOM && !room.has(msg.peerId)) {
        ws.close(1008, 'room full')
        return
      }
      peerId = msg.peerId
      roomCode = msg.room
      rooms.set(roomCode, room)

      // Notify new peer about all existing peers, and existing peers about newcomer
      for (const [existingId, existingWs] of room) {
        // A peer that reconnects while its old connection is still open here is not told about itself
        if (existingId === peerId) continue
        if (existingWs.readyState === 1) {
          existingWs.send(JSON.stringify({ type: 'peer-joined', peerId }))
          ws.send(JSON.stringify({ type: 'peer-joined', peerId: existingId }))
        }
      }

      room.set(peerId, ws)
      ws.send(JSON.stringify({ type: 'joined', peerId }))
      if (!hideSensitive) {
        console.log(`[signal] ${peerId.slice(0, 8)}… joined room "${roomCode}"  (room size: ${room.size})`)
      }
      return
    }

    if (msg.type === 'leave') {
      ws.leftOnPurpose = true
      return
    }

    // Forward signaling messages (offer/answer/ice) to the target peer
    if (msg.type === 'signal' && msg.to && roomCode) {
      const room = rooms.get(roomCode)
      const target = room?.get(msg.to)
      if (target) deliver(target, JSON.stringify({ ...msg, from: peerId }))
      return
    }

    // ── WebSocket data relay fallback ──────────────────────────────────────
    // Broadcast to all other peers in the room (used when WebRTC DataChannel
    // is not available, e.g. behind symmetric NAT on mobile).
    if (msg.type === 'relay-data' && roomCode) {
      const room = rooms.get(roomCode)
      if (!room) return
      const payload = JSON.stringify({ type: 'relay-data', from: peerId, data: msg.data })
      for (const [id, peerWs] of room) {
        if (id !== peerId) deliver(peerWs, payload)
      }
      return
    }

    // Unicast relay to a specific peer (used for HISTORY_REQ/RES etc.)
    if (msg.type === 'relay-data-to' && msg.to && roomCode) {
      const room = rooms.get(roomCode)
      const target = room?.get(msg.to)
      if (target) deliver(target, JSON.stringify({ type: 'relay-data', from: peerId, data: msg.data }))
    }
  })

  // Takes the peer out of the room and tells the rest, unless it came back on a newer connection meanwhile
  function dropPeer() {
    const room = rooms.get(roomCode)
    if (!room || room.get(peerId) !== ws) return
    room.delete(peerId)
    if (room.size === 0) rooms.delete(roomCode)
    for (const [, peerWs] of room) {
      if (peerWs.readyState === 1) {
        peerWs.send(JSON.stringify({ type: 'peer-left', peerId }))
      }
    }
    if (!hideSensitive) console.log(`[signal] ${peerId.slice(0, 8)}… left room "${roomCode}"  (room size: ${room.size})`)
  }

  ws.on('close', () => {
    if (!peerId || !roomCode) return
    if (rooms.get(roomCode)?.get(peerId) !== ws) return
    if (ws.leftOnPurpose || PEER_LEFT_GRACE_MS <= 0) {
      dropPeer()
      return
    }
    // The peer stays in the room meanwhile; if it joins again, its new connection replaces this one and the timer
    // finds nothing to do
    setTimeout(dropPeer, PEER_LEFT_GRACE_MS).unref()
  })
})

// ── Route HTTP upgrades by path ───────────────────────────────────────────────
server.on('upgrade', (req, socket, head) => {
  if (req.url === '/signal') {
    wssSignal.handleUpgrade(req, socket, head, (ws) => wssSignal.emit('connection', ws, req))
  } else if (dhtRelayEnabled && req.url === '/') {
    wssDHT.handleUpgrade(req, socket, head, (ws) => wssDHT.emit('connection', ws, req))
  } else {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
  }
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[relay] Listening on port ${PORT}`)
  if (dhtRelayEnabled) console.log(`[relay]   DHT relay:  /`)
  console.log(`[relay]   Signaling:  /signal`)
})

process.on('SIGINT', async () => {
  console.log('\n[relay] Shutting down…')
  await dht?.destroy()
  process.exit(0)
})

process.on('uncaughtException', (err) => {
  console.warn('[relay] uncaught error (ignored):', err.message)
})
