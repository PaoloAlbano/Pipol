// @vitest-environment node
// The Node entry point (Docker / self-hosted): the limits that keep anybody from using up its memory or its calls to
// the providers. Started as a real process on a free port.

import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import http from 'node:http'
import path from 'node:path'

const authDir = path.resolve(import.meta.dirname, '..')
let child
let port

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port: p } = srv.address()
      srv.close(() => resolve(p))
    })
  })
}

beforeAll(async () => {
  port = await freePort()
  child = spawn(process.execPath, ['server.js'], {
    cwd: authDir,
    env: { ...process.env, PORT: String(port), DERIVE_RATE_LIMIT: '3', TRUST_PROXY_HOPS: '1', ALLOWED_ORIGINS: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('auth server did not start')), 15_000)
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('listening on port')) {
        clearTimeout(timer)
        resolve()
      }
    })
  })
})

afterAll(() => child?.kill())

function post(body, ip) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/derive',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

it('answers 413 to a body bigger than a request to /derive can be, without reading it all', async () => {
  expect(await post('{"provider":"' + 'x'.repeat(64 * 1024) + '"}', '198.51.100.1')).toBe(413)
})

it('answers 429 after DERIVE_RATE_LIMIT requests from one address in a minute', async () => {
  const ip = '198.51.100.2'
  const statuses = []
  for (let i = 0; i < 4; i++) statuses.push(await post('{}', ip))
  expect(statuses.slice(0, 3)).not.toContain(429)
  expect(statuses[3]).toBe(429)
  expect(await post('{}', '198.51.100.3')).not.toBe(429)
})
