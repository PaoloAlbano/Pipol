/**
 * server.js — Node.js HTTP entry point (Docker / self-hosted)
 *
 * Thin adapter: handles HTTP plumbing and delegates to src/derive.js.
 * Reads configuration from process.env instead of the CF Worker env object.
 * Requires Node.js 18+.
 */

import http from 'http'
import { derive, DeriveError, getPublicProviders } from './src/derive.js'
import { html } from './src/landing.js'
import { getVersionInfo, describeVersion } from './src/version.js'

const PORT = process.env.PORT ?? 8080

// ALLOWED_ORIGINS is optional — if not set, origin check is skipped.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  }
}

function sendJson(res, status, body, origin) {
  const headers = { 'Content-Type': 'application/json' }
  if (origin) Object.assign(headers, corsHeaders(origin))
  res.writeHead(status, headers)
  res.end(JSON.stringify(body))
}

// A /derive request is a few hundred bytes: reading more would only let anybody fill the server's memory
const MAX_BODY_BYTES = 16 * 1024

// /derive calls the provider (GitHub, Google…) on every request: at most DERIVE_RATE_LIMIT per minute and client address.
// The address is read through TRUST_PROXY_HOPS reverse proxies (from the right of X-Forwarded-For, which a client can
// only prepend to), as the relay does.
const RATE_WINDOW_MS = 60_000
const RATE_LIMIT = Number(process.env.DERIVE_RATE_LIMIT) || 30
const PROXY_HOPS =
  process.env.TRUST_PROXY_HOPS === undefined || process.env.TRUST_PROXY_HOPS === ''
    ? 1
    : Number(process.env.TRUST_PROXY_HOPS)
const buckets = new Map() // ip → { count, resetAt }

function clientIp(req) {
  const socketIp = req.socket.remoteAddress ?? 'unknown'
  if (!PROXY_HOPS) return socketIp
  const forwarded = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  return forwarded.length === 0 ? socketIp : forwarded[Math.max(forwarded.length - PROXY_HOPS, 0)]
}

function allowDerive(req) {
  const now = Date.now()
  if (buckets.size > 5000) {
    for (const [key, b] of buckets) if (b.resetAt <= now) buckets.delete(key)
  }
  const ip = clientIp(req)
  let bucket = buckets.get(ip)
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS }
    buckets.set(ip, bucket)
  }
  bucket.count++
  return bucket.count <= RATE_LIMIT
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        req.removeAllListeners('data')
        req.removeAllListeners('end')
        reject(new Error('too-large'))
        return
      }
      data += chunk
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(data))
      } catch {
        reject(new Error('invalid-json'))
      }
    })
    req.on('error', reject)
  })
}

async function handleRequest(req, res) {
  const origin = req.headers['origin'] ?? ''
  const originAllowed = ALLOWED_ORIGINS.length === 0 || ALLOWED_ORIGINS.includes(origin)

  if (req.method === 'OPTIONS') {
    if (!originAllowed) {
      res.writeHead(403)
      res.end()
      return
    }
    res.writeHead(204, corsHeaders(origin))
    res.end()
    return
  }

  if (!originAllowed) {
    sendJson(res, 403, { error: 'origin-not-allowed' })
    return
  }

  const url = new URL(req.url, `http://${req.headers.host}`)

  if (url.pathname === '/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(html)
    return
  }

  if (url.pathname === '/healthcheck' && req.method === 'GET') {
    sendJson(res, 200, { ok: true }, origin)
    return
  }

  if (url.pathname === '/version' && req.method === 'GET') {
    sendJson(res, 200, getVersionInfo(), origin)
    return
  }

  if (url.pathname === '/providers' && req.method === 'GET') {
    sendJson(res, 200, getPublicProviders(process.env), origin)
    return
  }

  if (url.pathname === '/derive' && req.method === 'POST') {
    if (!allowDerive(req)) {
      res.setHeader('Retry-After', String(RATE_WINDOW_MS / 1000))
      sendJson(res, 429, { error: 'rate-limited' }, origin)
      return
    }
    let body
    try {
      body = await readBody(req)
    } catch (err) {
      if (err.message === 'too-large') {
        // Stop reading what is left of the body: close the connection once the answer is sent
        res.setHeader('Connection', 'close')
        sendJson(res, 413, { error: 'too-large' }, origin)
        res.on('finish', () => req.destroy())
        return
      }
      sendJson(res, 400, { error: 'invalid-json' }, origin)
      return
    }

    try {
      const result = await derive(body, process.env)
      sendJson(res, 200, result, origin)
    } catch (err) {
      if (err instanceof DeriveError) {
        sendJson(res, err.status, { error: err.code }, origin)
        return
      }
      console.error('[server] unhandled error:', err)
      sendJson(res, 500, { error: 'internal-error' }, origin)
    }
    return
  }

  sendJson(res, 404, { error: 'not-found' }, origin)
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('[server] unhandled error:', err)
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'internal-error' }))
    }
  })
})

server.listen(PORT, () => {
  console.log(`[pipol-auth] running ${describeVersion(getVersionInfo())}`)
  console.log(`[pipol-auth] listening on port ${PORT}`)
})
