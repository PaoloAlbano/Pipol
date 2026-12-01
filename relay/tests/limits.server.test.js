// The relay needs no account: its limits keep anybody from using up its memory.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import WebSocket from 'ws'
import { startRelay } from './helpers/start-relay.js'

let relay
let room = 0

before(async () => {
  relay = await startRelay({
    MAX_MESSAGE_MB: '1',
    MAX_PEERS_PER_ROOM: '2',
    MAX_CONNECTIONS_PER_IP: '4',
    TRUST_PROXY_HOPS: '0',
  })
})

after(async () => {
  await relay.stop()
})

function open() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/signal`)
    ws.messages = []
    ws.on('message', (raw) => ws.messages.push(JSON.parse(raw)))
    ws.once('open', () => resolve(ws))
    ws.once('error', reject)
  })
}

const closed = (ws) => new Promise((resolve) => ws.once('close', (code) => resolve(code)))
const joined = (ws) =>
  new Promise((resolve) => {
    const check = () => (ws.messages.some((m) => m.type === 'joined') ? resolve(true) : setTimeout(check, 20))
    check()
  })

async function join(roomCode, peerId) {
  const ws = await open()
  ws.send(JSON.stringify({ type: 'join', room: roomCode, peerId }))
  return ws
}

test('closes a connection that joins a second room', async () => {
  const ws = await join(`limits-${room++}`, 'peer-a')
  await joined(ws)
  const code = closed(ws)
  ws.send(JSON.stringify({ type: 'join', room: `limits-${room++}`, peerId: 'peer-a' }))
  assert.equal(await code, 1008)
})

test('refuses a join whose room or peer id is not a short string', async () => {
  for (const msg of [
    { type: 'join', room: 'r'.repeat(200), peerId: 'peer-a' },
    { type: 'join', room: 'ok', peerId: { not: 'a string' } },
  ]) {
    const ws = await open()
    const code = closed(ws)
    ws.send(JSON.stringify(msg))
    assert.equal(await code, 1008)
  }
})

test('refuses one more peer when the room is full, but lets a peer of the room come back', async () => {
  const code = `limits-${room++}`
  const a = await join(code, 'peer-a')
  const b = await join(code, 'peer-b')
  await Promise.all([joined(a), joined(b)])

  const c = await join(code, 'peer-c')
  assert.equal(await closed(c), 1008)

  const again = await join(code, 'peer-b')
  assert.equal(await joined(again), true)
  for (const ws of [a, b, again]) ws.close()
})

test('closes a connection that sends a message bigger than the limit', async () => {
  const ws = await join(`limits-${room++}`, 'peer-a')
  await joined(ws)
  const code = closed(ws)
  ws.send(JSON.stringify({ type: 'relay-data', data: 'x'.repeat(1.5 * 1024 * 1024) }))
  assert.equal(await code, 1009)
})

test('refuses more connections from one address than the limit', async () => {
  await new Promise((r) => setTimeout(r, 200)) // the connections of the tests above are closed by now
  const sockets = []
  for (let i = 0; i < 4; i++) sockets.push(await open())
  const extra = await open()
  assert.equal(await closed(extra), 1008)

  // Once one closes, there is room for another
  const gone = closed(sockets[0])
  sockets[0].close()
  await gone
  await new Promise((r) => setTimeout(r, 100))
  const next = await open()
  assert.equal(next.readyState, WebSocket.OPEN)
  for (const ws of [...sockets.slice(1), next]) ws.close()
})
