// @ts-check
/**
 * The "max" video quality: 60 fps, but only on a direct connection (here both browsers are on the same machine,
 * so it is one). The fallback through a TURN relay is covered by the unit tests, which can fake the route.
 */
import { test, expect } from '@playwright/test'
import { joinQuickRoom, startCall, joinCall, closeContexts, browserForReloadedPages } from './helpers.js'

const QUALITY_KEY = 'p2p-chat:video-quality'
const DATA_USAGE_KEY = 'p2p-chat:data-usage'

function recordPeerConnections() {
  const Native = window.RTCPeerConnection
  window.__pcs = []
  function Recording(...args) {
    const pc = new Native(...args)
    window.__pcs.push(pc)
    return pc
  }
  Recording.prototype = Native.prototype
  Object.setPrototypeOf(Recording, Native)
  window.RTCPeerConnection = Recording
}

/** What the camera sender of the call connection is allowed to send. */
function cameraEncoding() {
  const pc = window.__pcs.find(
    (p) => p.connectionState === 'connected' && p.getSenders().some((s) => s.track?.kind === 'video')
  )
  const sender = pc?.getSenders().find((s) => s.track?.kind === 'video')
  return sender ? sender.getParameters().encodings?.[0] : undefined
}

/** What the microphone sender of the call connection is allowed to send. */
function microphoneEncoding() {
  const pc = window.__pcs.find(
    (p) => p.connectionState === 'connected' && p.getSenders().some((s) => s.track?.kind === 'video')
  )
  const sender = pc?.getSenders().find((s) => s.track?.kind === 'audio')
  return sender ? sender.getParameters().encodings?.[0] : undefined
}

test.describe('Video quality', () => {
  test.setTimeout(120_000)

  async function call(browser, quality, dataUsage = 'normal', { viewportB, noPictureInPictureB = false } = {}) {
    const room = `e2e-${Date.now()}-quality-${quality}`
    const contexts = [await browser.newContext(), await browser.newContext(viewportB ? { viewport: viewportB } : {})]
    if (noPictureInPictureB) await contexts[1].addInitScript(() => delete window.documentPictureInPicture)
    for (const ctx of contexts) {
      await ctx.addInitScript(recordPeerConnections)
      await ctx.addInitScript(([key, value]) => localStorage.setItem(key, value), [QUALITY_KEY, quality])
      await ctx.addInitScript(([key, value]) => localStorage.setItem(key, value), [DATA_USAGE_KEY, dataUsage])
    }
    const [pageA, pageB] = await Promise.all(contexts.map((c) => c.newPage()))
    await Promise.all([joinQuickRoom(pageA, room, 'alice-e2e'), joinQuickRoom(pageB, room, 'bob-e2e')])
    await pageA.waitForTimeout(2500)
    await startCall(pageA)
    await joinCall(pageB)
    return { contexts, pageA, pageB }
  }

  test('"max" sends up to 60 fps on a direct connection', async ({ browser }) => {
    const { contexts, pageA, pageB } = await call(browser, 'max')
    try {
      for (const page of [pageA, pageB]) {
        // Only the frame rate: the bitrate and the size also follow how big the other side shows the camera, which
        // arrives a moment later (the limits of "max" itself are in the unit tests)
        await expect.poll(() => page.evaluate(cameraEncoding), { timeout: 30000 }).toMatchObject({ maxFramerate: 60 })
      }
      // The picture arrives
      const video = pageA.locator('.video-tile:not(:has-text("(you)")) video').first()
      await expect.poll(() => video.evaluate((v) => v.readyState >= 2 && !v.paused), { timeout: 20000 }).toBe(true)
    } finally {
      await Promise.all(contexts.map((c) => c.close()))
    }
  })

  test('the other qualities leave the frame rate to the browser', async ({ browser }) => {
    const { contexts, pageA } = await call(browser, '1080p')
    try {
      const video = pageA.locator('.video-tile:not(:has-text("(you)")) video').first()
      await expect.poll(() => video.evaluate((v) => v.readyState >= 2 && !v.paused), { timeout: 20000 }).toBe(true)
      // The bitrate may be capped by how big the other side shows the camera (see the tests below), not the frame rate
      await pageA.waitForTimeout(1500)
      const encoding = await pageA.evaluate(cameraEncoding)
      expect(encoding?.maxFramerate).toBeUndefined()
    } finally {
      await Promise.all(contexts.map((c) => c.close()))
    }
  })

  /** Chooses a quality in the settings, as a user would. */
  async function chooseQuality(page, label) {
    await page.getByTitle('Settings').first().click()
    await page.getByText(label, { exact: true }).click()
    await page.getByRole('button', { name: /save/i }).click()
    await expect(page.getByRole('button', { name: /save/i })).toBeHidden({ timeout: 10000 })
  }

  test('changing to "max" in the settings during the call raises the limits, and back lowers them', async ({
    browser,
  }) => {
    const { contexts, pageA } = await call(browser, '1080p')
    try {
      await expect(pageA.locator('.video-tile')).toHaveCount(2, { timeout: 20000 })
      await expect
        .poll(() => pageA.evaluate(() => window.__pcs.some((p) => p.connectionState === 'connected')), {
          timeout: 30000,
        })
        .toBe(true)

      await chooseQuality(pageA, 'Max')
      await expect.poll(() => pageA.evaluate(cameraEncoding), { timeout: 15000 }).toMatchObject({ maxFramerate: 60 })

      await chooseQuality(pageA, '720p')
      await expect
        .poll(() => pageA.evaluate(cameraEncoding).then((e) => e?.maxFramerate), { timeout: 15000 })
        .toBeUndefined()
    } finally {
      await Promise.all(contexts.map((c) => c.close()))
    }
  })

  test('the data saver limits the camera and the microphone, even with "max"', async ({ browser }) => {
    const { contexts, pageA } = await call(browser, 'max', 'saver')
    try {
      await expect
        .poll(() => pageA.evaluate(cameraEncoding), { timeout: 30000 })
        .toMatchObject({ maxFramerate: 15, maxBitrate: 250_000 })
      await expect.poll(() => pageA.evaluate(microphoneEncoding)).toMatchObject({ maxBitrate: 24_000 })
      // The picture still arrives
      const video = pageA.locator('.video-tile:not(:has-text("(you)")) video').first()
      await expect.poll(() => video.evaluate((v) => v.readyState >= 2 && !v.paused), { timeout: 20000 }).toBe(true)
    } finally {
      await Promise.all(contexts.map((c) => c.close()))
    }
  })

  test('turning the data saver on in the settings during the call lowers what is sent', async ({ browser }) => {
    const { contexts, pageA } = await call(browser, '1080p')
    try {
      await expect
        .poll(() => pageA.evaluate(() => window.__pcs.some((p) => p.connectionState === 'connected')), {
          timeout: 30000,
        })
        .toBe(true)
      // Not the saver yet (how big the other side shows the camera may cap it already, but not that low)
      expect((await pageA.evaluate(cameraEncoding))?.maxBitrate ?? Infinity).toBeGreaterThan(250_000)

      await chooseQuality(pageA, 'Saver')
      await expect
        .poll(() => pageA.evaluate(cameraEncoding), { timeout: 15000 })
        .toMatchObject({ maxFramerate: 15, maxBitrate: 250_000 })
    } finally {
      await Promise.all(contexts.map((c) => c.close()))
    }
  })

  /** Makes the page look hidden (or shown again) to the app, as switching to another tab does. */
  function setHidden(hidden) {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  test('sends the camera no bigger than the other side shows it, and pauses it while their page is hidden', async ({
    browser,
  }) => {
    // Bob's window is small, so Alice's camera is a small tile there; without Picture-in-Picture, a hidden page
    // shows no picture at all
    const { contexts, pageA, pageB } = await call(browser, '1080p', 'normal', {
      viewportB: { width: 520, height: 420 },
      noPictureInPictureB: true,
    })
    try {
      await expect
        .poll(() => pageA.evaluate(cameraEncoding).then((e) => e?.scaleResolutionDownBy ?? 1), { timeout: 30000 })
        .toBeGreaterThan(1)
      expect((await pageA.evaluate(cameraEncoding)).maxBitrate).toBeLessThanOrEqual(800_000)

      await pageB.evaluate(setHidden, true)
      await expect.poll(() => pageA.evaluate(cameraEncoding).then((e) => e?.active), { timeout: 15000 }).toBe(false)

      await pageB.evaluate(setHidden, false)
      await expect.poll(() => pageA.evaluate(cameraEncoding).then((e) => e?.active), { timeout: 15000 }).toBe(true)
      // The picture arrives again
      const video = pageB.locator('.video-tile:not(:has-text("(you)")) video').first()
      await expect.poll(() => video.evaluate((v) => v.readyState >= 2 && !v.paused), { timeout: 20000 }).toBe(true)
    } finally {
      await Promise.all(contexts.map((c) => c.close()))
    }
  })

  test('keeps sending the camera for the Picture-in-Picture window that opens when the page is hidden', async ({
    browser: shared,
    browserName,
    playwright,
    launchOptions,
  }) => {
    const { browser, done } = await browserForReloadedPages({ browser: shared, browserName, playwright, launchOptions })
    const { contexts, pageA, pageB } = await call(browser, '1080p')
    try {
      await expect.poll(() => pageA.evaluate(cameraEncoding), { timeout: 30000 }).toBeTruthy()
      await pageB.evaluate(setHidden, true)
      const pipOpened = await expect
        .poll(() => pageB.evaluate(() => Boolean(window.documentPictureInPicture?.window)), { timeout: 10000 })
        .toBe(true)
        .then(() => true)
        .catch(() => false)
      test.skip(!pipOpened, 'this browser opens no Picture-in-Picture window here')

      // The PiP window is small: the camera is sent small, but it is not paused
      await expect
        .poll(() => pageA.evaluate(cameraEncoding).then((e) => e?.scaleResolutionDownBy ?? 1), { timeout: 15000 })
        .toBeGreaterThan(1)
      expect((await pageA.evaluate(cameraEncoding)).active).not.toBe(false)
    } finally {
      await closeContexts(contexts)
      await done()
    }
  })
})
