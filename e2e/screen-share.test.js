// @ts-check
/**
 * Screen share between two browsers (fake camera and microphone, a canvas as the screen):
 * somebody who joins, or comes back to, the call while another is sharing has to see the screen.
 */
import { test, expect } from '@playwright/test'
import { joinQuickRoom, startCall, joinCall } from './helpers.js'

/** getDisplayMedia that needs no picker: a canvas whose colour changes, captured as a stream. */
function fakeScreen() {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const ctx = canvas.getContext('2d')
    setInterval(() => {
      ctx.fillStyle = `hsl(${Math.floor(Math.random() * 360)} 70% 50%)`
      ctx.fillRect(0, 0, 640, 360)
    }, 100)
    return canvas.captureStream(15)
  }
}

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

/** The encoding parameters of the camera and of the screen of the call connection that sends both. */
function cameraAndScreen() {
  const pc = window.__pcs.find(
    (p) => p.connectionState === 'connected' && p.getSenders().filter((s) => s.track?.kind === 'video').length === 2
  )
  if (!pc) return null
  const [camera, screen] = pc.getSenders().filter((s) => s.track?.kind === 'video')
  return { camera: camera.getParameters().encodings?.[0], screen: screen.getParameters().encodings?.[0] }
}

async function screenIsPlaying(page) {
  const tile = page.locator('.video-tile', { hasText: '(screen)' })
  await expect(tile).toHaveCount(1, { timeout: 20000 })
  await expect
    .poll(() => tile.locator('video').evaluate((v) => v.readyState >= 2 && !v.paused), { timeout: 20000 })
    .toBe(true)
}

test.describe('Screen share', () => {
  test.setTimeout(120_000)

  test('is seen by somebody who joins the call, and again after they leave and come back', async ({ browser }) => {
    const room = `e2e-${Date.now()}-screen`
    const ctxA = await browser.newContext()
    const ctxB = await browser.newContext()
    await ctxA.addInitScript(fakeScreen)
    const pageA = await ctxA.newPage()
    const pageB = await ctxB.newPage()

    try {
      // The fake screen is a canvas captured as a stream; some browsers (WebKit on Linux) give a stream without video
      await pageA.goto('/')
      const canCapture = await pageA.evaluate(
        () => document.createElement('canvas').captureStream?.(1)?.getVideoTracks().length > 0
      )
      test.skip(!canCapture, 'this browser captures no video from a canvas, so there is no fake screen to share')

      await Promise.all([joinQuickRoom(pageA, room, 'alice-e2e'), joinQuickRoom(pageB, room, 'bob-e2e')])
      await pageA.waitForTimeout(2500)

      // Alice starts the call and shares her screen before Bob is in the call
      await startCall(pageA)
      await pageA
        .getByTitle(/share screen/i)
        .first()
        .click()
      await expect(pageA.getByTitle(/stop screen share/i).first()).toBeVisible()

      // Bob joins: he sees the screen
      await joinCall(pageB)
      await screenIsPlaying(pageB)

      // Bob leaves and joins again while Alice keeps sharing
      await pageB
        .getByTitle(/leave video call/i)
        .first()
        .click()
      await expect(pageB.locator('.video-tile')).toHaveCount(0)
      await joinCall(pageB)
      await screenIsPlaying(pageB)
    } finally {
      await ctxA.close()
      await ctxB.close()
    }
  })

  test('the screen comes first and the camera gives way; the others see the figures of each picture', async ({
    browser,
  }) => {
    const room = `e2e-${Date.now()}-screen-first`
    const ctxA = await browser.newContext()
    const ctxB = await browser.newContext()
    await ctxA.addInitScript(fakeScreen)
    await ctxA.addInitScript(recordPeerConnections)
    await ctxB.addInitScript(() => localStorage.setItem('p2p-chat:show-stats', 'true'))
    const pageA = await ctxA.newPage()
    const pageB = await ctxB.newPage()

    try {
      await pageA.goto('/')
      const canCapture = await pageA.evaluate(
        () => document.createElement('canvas').captureStream?.(1)?.getVideoTracks().length > 0
      )
      test.skip(!canCapture, 'this browser captures no video from a canvas, so there is no fake screen to share')

      await Promise.all([joinQuickRoom(pageA, room, 'alice-e2e'), joinQuickRoom(pageB, room, 'bob-e2e')])
      await pageA.waitForTimeout(2500)
      await startCall(pageA)
      await joinCall(pageB)
      await pageA
        .getByTitle(/share screen/i)
        .first()
        .click()
      await screenIsPlaying(pageB)

      await expect
        .poll(() => pageA.evaluate(cameraAndScreen), { timeout: 20000 })
        .toMatchObject({ screen: { priority: 'high' }, camera: { priority: 'low', maxBitrate: 400_000 } })

      // Bob sees, on the screen and on the camera of Alice, the size of each picture
      const screenTile = pageB.locator('.video-tile', { hasText: '(screen)' })
      await expect(screenTile.locator('.video-stats-video')).toHaveText(/^\d+×\d+ · \d+ fps/, { timeout: 15000 })
      const cameraTile = pageB.locator('.video-tile', { hasText: 'alice-e2e' }).filter({ hasNotText: '(screen)' })
      await expect(cameraTile.locator('.video-stats-video')).toHaveText(/^\d+×\d+/, { timeout: 15000 })
    } finally {
      await ctxA.close()
      await ctxB.close()
    }
  })
})
