/**
 * file-transfer.js
 * Send and receive image files (≤5 MB) via the P2P swarm DataChannel.
 *
 * Protocol:
 *   Sender → FILE_META  { fileId, name, mimeType, size, totalChunks, channelName, senderUsername,
 *                         senderPublicKey, timestamp, sig }
 *   Sender → FILE_CHUNK { fileId, index, data: base64_slice }  ×totalChunks
 *
 * The receiver reassembles the chunks into a complete base64 data URL, then
 * emits a synthetic chat message of type 'image' into the MessageStore, which
 * accepts it only if the sender's signature (covering a hash of the image) verifies.
 *
 * Chunk size: 48 KB (base64 slice) → safe for all WebRTC DataChannel
 * implementations (Chrome/Safari/Firefox all support ≥64 KB messages).
 */

import { signMessage, toHex } from './signing.js'

export const MAX_FILE_SIZE = 5 * 1024 * 1024 // 5 MB
const CHUNK_SIZE = 48 * 1024 // 48 KB of base64 per message
export const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
// The longest data URL a file of MAX_FILE_SIZE can become (base64 plus the `data:image/…;base64,` prefix)
export const MAX_IMAGE_DATA_LENGTH = Math.ceil(MAX_FILE_SIZE / 3) * 4 + 64

// ── Sender ────────────────────────────────────────────────────────────────────

/**
 * Read a File as a base64 data URL.
 * @param {File} file
 * @returns {Promise<string>}
 */
function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/**
 * Validate and send an image file via the swarm.
 * The image message is signed with the sender's identity key (the signature covers a hash of the image),
 * and the signature travels in FILE_META so the receiver can verify the reassembled message.
 *
 * @param {object}      swarm        RoomSwarm instance
 * @param {File}        file         The image file to send
 * @param {string|null} channelName  Channel scope (null for DMs)
 * @param {object}      identity     { publicKey, secretKey, username }
 * @param {string}      scope        Room code of the conversation (the scope of the signature)
 * @returns {Promise<object>}        The synthetic message object added locally
 * @throws {Error}  If file is too large or not an allowed image type
 */
export async function sendImageFile(swarm, file, channelName, identity, scope) {
  if (!ALLOWED_MIME_TYPES.includes(file.type)) {
    throw new Error(`Unsupported file type: ${file.type}. Allowed: ${ALLOWED_MIME_TYPES.join(', ')}`)
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`File too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Maximum is 5 MB.`)
  }

  const dataUrl = await readAsDataUrl(file)
  const fileId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const totalChunks = Math.ceil(dataUrl.length / CHUNK_SIZE)

  const msg = buildImageMessage(fileId, dataUrl, file.name, file.size, identity, Date.now())
  msg.sig = signMessage(scope, msg, identity.secretKey)

  // Send metadata first
  swarm.sendToAll({
    type: 'FILE_META',
    fileId,
    name: file.name,
    mimeType: file.type,
    size: file.size,
    totalChunks,
    channelName: channelName ?? null,
    senderUsername: msg.username,
    senderPublicKey: msg.publicKey,
    timestamp: msg.timestamp,
    sig: msg.sig,
  })

  // Send chunks sequentially
  for (let i = 0; i < totalChunks; i++) {
    swarm.sendToAll({
      type: 'FILE_CHUNK',
      fileId,
      index: i,
      data: dataUrl.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE),
    })
  }

  // Return the local message object (same shape as text messages)
  return msg
}

// ── Receiver ──────────────────────────────────────────────────────────────────

/**
 * Manages in-progress file transfers from remote peers.
 * One instance per Room — shared across all channels (filtered by channelName).
 *
 * Usage:
 *   const receiver = new FileReceiver()
 *   // on swarm 'file-meta' event:
 *   receiver.onMeta(detail)
 *   // on swarm 'file-chunk' event:
 *   const msg = receiver.onChunk(detail)
 *   if (msg) msgStore.receiveMessage(msg) // reassembly complete
 */
// What a peer may ask us to hold for it: the transfers of a file the app can send, a few at a time, for a limited time.
// The signature is only checked once the file is complete, so these are what keep a peer from using up our memory.
const MAX_CHUNKS = Math.ceil(MAX_IMAGE_DATA_LENGTH / CHUNK_SIZE)
const MAX_TRANSFERS_PER_PEER = 3
const TRANSFER_TIMEOUT_MS = 2 * 60 * 1000

export class FileReceiver {
  /** @param {{ now?: () => number }} [opts] */
  constructor({ now = Date.now } = {}) {
    // fileId → { meta, chunks: string[], received, startedAt }
    this._transfers = new Map()
    this._now = now
  }

  /** Register incoming file metadata. */
  onMeta({
    fileId,
    name,
    mimeType,
    size,
    totalChunks,
    channelName,
    peerId,
    identity,
    senderUsername,
    senderPublicKey,
    timestamp,
    sig,
  }) {
    if (typeof fileId !== 'string' || this._transfers.has(fileId)) return
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > MAX_CHUNKS) return
    if (!ALLOWED_MIME_TYPES.includes(mimeType) || !(size <= MAX_FILE_SIZE)) return
    this._dropExpired()
    let ofPeer = 0
    for (const t of this._transfers.values()) if (t.meta.peerId === peerId) ofPeer++
    if (ofPeer >= MAX_TRANSFERS_PER_PEER) return

    // Build identity from either the legacy `identity` field or the new flat fields
    const resolvedIdentity =
      identity ??
      (senderUsername || senderPublicKey
        ? { username: senderUsername ?? 'unknown', publicKey: senderPublicKey ?? peerId }
        : null)
    this._transfers.set(fileId, {
      meta: {
        fileId,
        name,
        mimeType,
        size,
        totalChunks,
        channelName,
        peerId,
        identity: resolvedIdentity,
        timestamp,
        sig,
      },
      chunks: new Array(totalChunks).fill(null),
      received: 0,
      startedAt: this._now(),
    })
  }

  _dropExpired() {
    const oldest = this._now() - TRANSFER_TIMEOUT_MS
    for (const [id, t] of this._transfers) if (t.startedAt < oldest) this._transfers.delete(id)
  }

  /**
   * Process an incoming chunk.
   * @returns {object|null}  Complete image message if all chunks received, else null.
   *   It carries the sender's signature: the message store verifies it before accepting the message.
   */
  onChunk({ fileId, index, data, peerId }) {
    const transfer = this._transfers.get(fileId)
    if (!transfer || transfer.meta.peerId !== peerId) return null // only the sender fills its own file
    if (!Number.isInteger(index) || index < 0 || index >= transfer.chunks.length) return null
    if (typeof data !== 'string' || data.length > CHUNK_SIZE) return null
    if (transfer.chunks[index] !== null) return null // duplicate

    transfer.chunks[index] = data
    transfer.received++

    if (transfer.received < transfer.meta.totalChunks) return null

    // All chunks received — reassemble
    const dataUrl = transfer.chunks.join('')
    this._transfers.delete(fileId)

    const msg = buildImageMessage(
      fileId,
      dataUrl,
      transfer.meta.name,
      transfer.meta.size,
      transfer.meta.identity ?? { username: 'unknown', publicKey: peerId },
      transfer.meta.timestamp
    )
    msg.sig = transfer.meta.sig
    return msg
  }

  /** Remove stale transfers (e.g. peer disconnected mid-transfer). */
  evict(peerId) {
    for (const [id, t] of this._transfers) {
      if (t.meta.peerId === peerId) this._transfers.delete(id)
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildImageMessage(fileId, dataUrl, name, size, identity, timestamp) {
  return {
    id: fileId,
    type: 'image',
    content: '', // empty text content; imageData carries the payload
    imageData: dataUrl,
    fileName: name,
    fileSize: size,
    username: identity?.username ?? 'unknown',
    publicKey: toHex(identity?.publicKey ?? ''),
    timestamp,
  }
}
