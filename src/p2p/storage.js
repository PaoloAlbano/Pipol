/**
 * storage.js
 * Identity management and Corestore setup.
 *
 * Identity is derived from a (handle, passphrase) pair via PBKDF2 — never stored in clear.
 * The masterSeed lives only in memory and is re-derived on each session.
 * localStorage stores only non-secret metadata: handle, publicKey (hex), username.
 */

import Corestore from 'corestore'
import RAM from 'random-access-memory'
import * as crypto from 'hypercore-crypto'
import b4a from 'b4a'

const webcrypto = globalThis.crypto

const IDENTITY_STORAGE_KEY = 'p2p-chat:identity'
const QUALITY_KEY = 'p2p-chat:video-quality'
const SHOW_STATS_KEY = 'p2p-chat:show-stats'
const RELAY_URL_KEY = 'p2p-chat:relay-url'
const MIRROR_VIDEO_KEY = 'p2p-chat:mirror-video'
const ICE_SETTINGS_KEY = 'p2p-chat:ice-settings'
const DATA_USAGE_KEY = 'p2p-chat:data-usage'

export function getVideoQuality() {
  return localStorage.getItem(QUALITY_KEY) || '1080p'
}
export function setVideoQuality(q) {
  localStorage.setItem(QUALITY_KEY, q)
}

/** How much a call may send: 'auto' (default), 'saver' or 'normal' (see webrtc/dataUsage.js). */
export function getDataUsage() {
  const value = localStorage.getItem(DATA_USAGE_KEY)
  return value === 'saver' || value === 'normal' ? value : 'auto'
}
export function setDataUsage(value) {
  localStorage.setItem(DATA_USAGE_KEY, value)
}

export function getShowStats() {
  return localStorage.getItem(SHOW_STATS_KEY) === 'true'
}
export function setShowStats(v) {
  localStorage.setItem(SHOW_STATS_KEY, String(v))
}

export function getMirrorVideo() {
  return localStorage.getItem(MIRROR_VIDEO_KEY) !== 'false'
}
export function setMirrorVideo(v) {
  localStorage.setItem(MIRROR_VIDEO_KEY, String(v))
}

/** Returns the custom relay base URL (e.g. "wss://relay.example.com"), or '' if using the default. */
export function getRelayUrl() {
  return localStorage.getItem(RELAY_URL_KEY) || ''
}

/** Persists a custom relay base URL. Pass '' or null to reset to default. */
export function setRelayUrl(url) {
  if (url) {
    localStorage.setItem(RELAY_URL_KEY, url)
  } else {
    localStorage.removeItem(RELAY_URL_KEY)
  }
}

/**
 * ICE (STUN/TURN) preferences.
 *   mode 'default' — use the workspace / app TURN
 *   mode 'custom'  — use `servers` ([{ urls: string[], username?, credential? }])
 *   mode 'off'     — public STUN only, no TURN
 *   forceRelay     — only use relayed candidates (hides this device's IP from other participants)
 *   chatTurn       — also use TURN for chat connections (by default TURN is for calls only)
 */
export function getIceSettings() {
  const defaults = { mode: 'default', servers: [], forceRelay: false, chatTurn: false }
  try {
    const stored = JSON.parse(localStorage.getItem(ICE_SETTINGS_KEY) || 'null')
    if (!stored || typeof stored !== 'object') return defaults
    return {
      mode: ['default', 'custom', 'off'].includes(stored.mode) ? stored.mode : 'default',
      servers: Array.isArray(stored.servers) ? stored.servers : [],
      forceRelay: stored.forceRelay === true,
      chatTurn: stored.chatTurn === true,
    }
  } catch {
    return defaults
  }
}

export function setIceSettings(settings) {
  localStorage.setItem(ICE_SETTINGS_KEY, JSON.stringify(settings))
}

export const ADJECTIVES = [
  'swift',
  'dark',
  'bright',
  'cool',
  'wild',
  'calm',
  'bold',
  'warm',
  'deep',
  'tall',
  'grand',
  'wise',
  'brave',
  'free',
  'sharp',
  'silent',
  'golden',
  'silver',
  'crimson',
  'azure',
  'amber',
  'jade',
  'storm',
  'frost',
]

export const NOUNS = [
  'fox',
  'hawk',
  'wolf',
  'bear',
  'lion',
  'deer',
  'crow',
  'swan',
  'owl',
  'cat',
  'ray',
  'elk',
  'bat',
  'ram',
  'seal',
  'lynx',
  'kite',
  'carp',
  'fern',
  'sage',
  'reef',
  'peak',
  'tide',
  'dusk',
  'otter',
  'badger',
  'heron',
  'falcon',
  'raven',
  'eagle',
  'finch',
  'robin',
  'crane',
  'stork',
  'ibis',
  'puma',
  'jaguar',
  'panda',
  'koala',
  'lemur',
  'moose',
  'bison',
  'yak',
  'ibex',
  'fawn',
  'hare',
  'mole',
  'newt',
  'toad',
  'frog',
  'gecko',
  'cobra',
  'viper',
  'adder',
  'shark',
  'whale',
  'dolphin',
  'orca',
  'squid',
  'crab',
  'prawn',
  'trout',
  'perch',
  'pike',
  'bass',
  'eel',
  'moth',
  'wasp',
  'beetle',
  'cricket',
  'spider',
  'ant',
  'bee',
  'oak',
  'pine',
  'birch',
  'cedar',
  'maple',
  'willow',
  'aspen',
  'alder',
  'elm',
  'fir',
  'moss',
  'lily',
  'iris',
  'rose',
  'tulip',
  'daisy',
  'poppy',
  'clover',
  'thistle',
  'cliff',
  'ridge',
  'dune',
  'delta',
  'lake',
  'brook',
  'creek',
  'glade',
  'grove',
  'meadow',
  'canyon',
  'cove',
  'island',
  'lagoon',
  'harbor',
  'comet',
  'nova',
  'orbit',
  'lunar',
  'solar',
  'aurora',
  'ember',
  'flint',
  'pebble',
  'coral',
  'pearl',
  'pizza',
  'pasta',
  'taco',
  'sushi',
  'ramen',
  'bagel',
  'waffle',
  'donut',
  'cookie',
  'pretzel',
  'nacho',
  'olive',
  'mango',
  'peach',
  'lemon',
  'lime',
  'melon',
  'grape',
  'cherry',
  'apple',
  'pear',
  'plum',
  'fig',
  'kiwi',
  'berry',
  'bean',
  'rice',
  'honey',
  'cocoa',
  'mocha',
  'latte',
  'tofu',
  'curry',
  'salsa',
  'pesto',
  'gelato',
  'crepe',
  'muffin',
  'scone',
  'toast',
  'jam',
  'cheese',
  'butter',
  'bread',
  'pie',
  'cake',
  'candy',
  'mint',
  'basil',
  'thyme',
  'sesame',
  'ginger',
  'pepper',
  'onion',
  'garlic',
  'carrot',
  'radish',
  'squash',
  'pumpkin',
  'almond',
  'walnut',
  'pecan',
  'cashew',
  'peanut',
  'noodle',
  'dumpling',
  'falafel',
  'hummus',
  'kebab',
  'burrito',
  'pancake',
  'brownie',
  'cupcake',
  'truffle',
]

// Singleton references
let _masterSeed = null // Uint8Array(32), only in memory — never persisted
let _passphrase = null // string, only in memory — needed for biometric setup
let _identity = null
let _store = null

/** Generates a random adjective-noun username. */
export function generateUsername() {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)]
  return `${adj}-${noun}`
}

/** Returns the 32-byte masterSeed for this session, or null if not yet derived. */
export function getMasterSeed() {
  return _masterSeed
}

/**
 * Returns the passphrase for this session, or null if not yet derived.
 * Used by biometric setup to encrypt credentials without re-prompting the user.
 */
export function getPassphrase() {
  return _passphrase
}

/**
 * Restores the in-memory identity from a masterSeed obtained externally
 * (e.g. decrypted by WebAuthn PRF). Verifies the derived public key against
 * the stored metadata before accepting the seed.
 *
 * @param {Uint8Array} masterSeed
 * @throws {Error} 'no-stored-identity' | 'seed-mismatch'
 */
export function restoreFromMasterSeed(masterSeed) {
  const storedMeta = getStoredIdentityMeta()
  if (!storedMeta) throw new Error('no-stored-identity')

  const keyPair = crypto.keyPair(masterSeed.slice(0, 32))
  const pubKeyHex = b4a.toString(keyPair.publicKey, 'hex')

  if (storedMeta.publicKey !== pubKeyHex) throw new Error('seed-mismatch')

  _masterSeed = masterSeed
  _store = null
  _identity = {
    publicKey: keyPair.publicKey,
    secretKey: keyPair.secretKey,
    username: storedMeta.username,
  }
}

/**
 * Creates a temporary guest identity — random keypair, nothing saved to localStorage.
 * The identity is lost when the page is closed or the session is locked.
 * @param {string} displayName
 */
export function createGuestIdentity(displayName) {
  const masterSeed = webcrypto.getRandomValues(new Uint8Array(32))
  const keyPair = crypto.keyPair(masterSeed.slice(0, 32))
  _masterSeed = masterSeed
  _store = null
  _identity = {
    publicKey: keyPair.publicKey,
    secretKey: keyPair.secretKey,
    username: displayName,
    isGuest: true,
  }
}

/**
 * Clears all session secrets from memory without touching localStorage.
 * After this call getIdentity() returns null and the user must re-derive
 * their identity by entering their passphrase again.
 */
export function lockSession() {
  _masterSeed = null
  _passphrase = null
  _identity = null
  _store = null
}

/**
 * Clears the passphrase from memory without ending the session.
 * Called after biometric unlock is set up — the passphrase is no longer
 * needed in RAM since the authenticator will provide the key material.
 */
export function clearPassphrase() {
  _passphrase = null
}

/**
 * Returns the non-secret identity metadata stored in localStorage, or null.
 * Format: { handle, publicKey (hex), username, method }
 */
export function getStoredIdentityMeta() {
  const raw = localStorage.getItem(IDENTITY_STORAGE_KEY)
  if (!raw) return null
  const parsed = JSON.parse(raw)
  // Discard legacy format that stored secretKey in clear
  if (!parsed.method) return null
  return parsed
}

/**
 * Returns the in-memory identity for the current session.
 * Returns null if deriveIdentityA() has not been called yet this session.
 * @returns {{ publicKey: Buffer, secretKey: Buffer, username: string } | null}
 */
export function getIdentity() {
  if (!_masterSeed) return null
  return _identity
}

/**
 * Derives the user identity from a handle + passphrase (Option A).
 *
 * - If the handle matches an existing stored identity, verifies the passphrase
 *   by comparing the derived public key against the stored one.
 * - If the handle is new, creates and persists the identity metadata.
 *
 * masterSeed = PBKDF2(passphrase, SHA-256("pipol:" + handle), 600_000, SHA-256)
 *
 * @param {string} handle     Any stable identifier (email, username, …)
 * @param {string} passphrase Must score ≥ 3 on the strength meter for new accounts
 * @returns {Promise<{ isNewAccount: boolean }>}
 * @throws {Error} 'wrong-passphrase' if handle exists but passphrase is incorrect
 */
export async function deriveIdentityA(handle, passphrase, { method = 'passphrase', hasPIN = false } = {}) {
  const normHandle = handle.toLowerCase().trim()

  // Normalise origin: strip leading "www." so pipol.app and www.pipol.app share the same salt.
  // Each distinct deployment (different domain) produces a different identity space by design.
  const { protocol, hostname, port } = window.location
  const normHostname = hostname.replace(/^www\./, '')
  const normOrigin = `${protocol}//${normHostname}${port ? ':' + port : ''}`

  // salt = SHA-256("pipol:" + origin + ":" + handle)
  const saltBytes = new TextEncoder().encode(`pipol:${normOrigin}:${normHandle}`)
  const saltHash = await webcrypto.subtle.digest('SHA-256', saltBytes)

  // masterSeed = PBKDF2(passphrase, salt, 600_000 iter, SHA-256, 256 bits)
  const keyMaterial = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, [
    'deriveBits',
  ])
  const derived = await webcrypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltHash, iterations: 600_000, hash: 'SHA-256' },
    keyMaterial,
    256
  )
  const masterSeed = new Uint8Array(derived)

  // Ed25519 keypair from first 32 bytes of masterSeed
  const keyPair = crypto.keyPair(masterSeed.slice(0, 32))
  const pubKeyHex = b4a.toString(keyPair.publicKey, 'hex')

  const storedMeta = getStoredIdentityMeta()
  const isNewAccount = !storedMeta || storedMeta.handle !== normHandle

  if (!isNewAccount) {
    if (storedMeta.publicKey !== pubKeyHex) {
      throw new Error('wrong-passphrase')
    }
  }

  // Commit to memory
  _masterSeed = masterSeed
  _passphrase = passphrase
  _store = null // reset store so it re-initialises with new primaryKey

  const username = isNewAccount ? generateUsername() : storedMeta.username

  if (isNewAccount) {
    const meta = { handle: normHandle, publicKey: pubKeyHex, username, method }
    if (method === 'symbols' || method === 'emoji') meta.hasPIN = hasPIN
    localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(meta))
  }

  _identity = {
    publicKey: keyPair.publicKey,
    secretKey: keyPair.secretKey,
    username,
  }

  return { isNewAccount }
}

/**
 * Derives the user identity from an OIDC serverSecret (Option D).
 *
 * masterSeed = PBKDF2(serverSecret, SHA-256("pipol:" + origin), 600_000)
 *
 * No PIN required — authentication is delegated entirely to the IDP.
 * The serverSecret is a 32-byte value returned by the Pipol auth server
 * after verifying the id_token; it is deterministic per user per deployment.
 *
 * @param {string} serverSecret  Hex-encoded 32-byte value from /derive
 * @param {string} keyVersion    Version tag returned by the auth server (e.g. "v1")
 * @param {string} providerId    Provider id (e.g. "google")
 * @returns {Promise<{ isNewAccount: boolean }>}
 */
export async function deriveIdentityOIDC(serverSecret, keyVersion, providerId) {
  const { protocol, hostname, port } = window.location
  const normHostname = hostname.replace(/^www\./, '')
  const normOrigin = `${protocol}//${normHostname}${port ? ':' + port : ''}`

  const saltBytes = new TextEncoder().encode(`pipol:${normOrigin}`)
  const saltHash = await webcrypto.subtle.digest('SHA-256', saltBytes)

  const keyMaterial = await webcrypto.subtle.importKey('raw', b4a.from(serverSecret, 'hex'), 'PBKDF2', false, [
    'deriveBits',
  ])
  const derived = await webcrypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltHash, iterations: 600_000, hash: 'SHA-256' },
    keyMaterial,
    256
  )
  const masterSeed = new Uint8Array(derived)

  const keyPair = crypto.keyPair(masterSeed.slice(0, 32))
  const pubKeyHex = b4a.toString(keyPair.publicKey, 'hex')

  const storedMeta = getStoredIdentityMeta()
  const isNewAccount = !storedMeta || storedMeta.method !== 'oidc' || storedMeta.provider !== providerId

  if (!isNewAccount && storedMeta.publicKey !== pubKeyHex) {
    // The serverSecret changed (key rotation on the backend). Treat as new account.
    throw new Error('key-version-changed')
  }

  _masterSeed = masterSeed
  _store = null

  const username = isNewAccount ? generateUsername() : storedMeta.username

  if (isNewAccount) {
    localStorage.setItem(
      IDENTITY_STORAGE_KEY,
      JSON.stringify({
        publicKey: pubKeyHex,
        username,
        method: 'oidc',
        provider: providerId,
        serverSecretVersion: keyVersion,
      })
    )
  }

  _identity = {
    publicKey: keyPair.publicKey,
    secretKey: keyPair.secretKey,
    username,
  }

  return { isNewAccount }
}

/**
 * Updates the username in memory and localStorage.
 * @param {string} newUsername
 */
export function setUsername(newUsername) {
  if (!_identity) return
  _identity.username = newUsername
  const stored = JSON.parse(localStorage.getItem(IDENTITY_STORAGE_KEY) || 'null')
  if (stored) {
    stored.username = newUsername
    localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(stored))
  }
}

/**
 * Returns the singleton Corestore backed by RAM.
 * Requires deriveIdentityA() to have been called first.
 * @returns {Promise<Corestore>}
 */
export async function getStore() {
  if (_store) return _store
  if (!_masterSeed) throw new Error('[storage] identity not derived — call deriveIdentityA first')

  _store = new Corestore(RAM, { primaryKey: _masterSeed })
  await _store.ready()
  console.info('[storage] Corestore ready (in-memory)')
  return _store
}

/**
 * A uniform random integer in [0, max). Values from the part of the 32-bit range that does not divide evenly by `max`
 * are discarded, so no result is more likely than another (a plain `% max` favours the low ones).
 * @param {number} max
 * @returns {number}
 */
function randomBelow(max) {
  const limit = 2 ** 32 - (2 ** 32 % max)
  let value
  do {
    value = webcrypto.getRandomValues(new Uint32Array(1))[0]
  } while (value >= limit)
  return value % max
}

/**
 * Generates a random room code (e.g. "cloud-x7q2p9-river").
 * The words are for readability; the 6-char random middle segment is what
 * actually prevents collisions and blind guessing — words alone only cover
 * ~1.3k combinations, too small to be safe once this is the sole room secret.
 * @returns {string}
 */
export function generateRoomCode() {
  const words = [
    'apple',
    'ocean',
    'cloud',
    'stone',
    'river',
    'flame',
    'tower',
    'night',
    'storm',
    'forest',
    'valley',
    'castle',
    'bridge',
    'garden',
    'temple',
    'silver',
    'crystal',
    'thunder',
    'voyage',
    'anchor',
    'compass',
    'diamond',
    'feather',
    'glacier',
    'harvest',
    'island',
    'lantern',
    'marble',
    'orchid',
    'rainbow',
    'sunrise',
    'willow',
    'copper',
    'nebula',
    'canyon',
    'meadow',
  ]
  const pick = () => words[randomBelow(words.length)]
  const charset = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const randomChars = Array.from({ length: 6 }, () => charset[randomBelow(charset.length)]).join('')
  return `${pick()}-${randomChars}-${pick()}`
}
