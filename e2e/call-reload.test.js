// @ts-check
/**
 * Three people in a call; two of them reload their page and join the call again. The one who stayed must see them
 * both, and they must see that one: a page reloaded comes back with the same identity (and so the same peer id),
 * and the others have to treat it as somebody who left and came back, not as the connection they had.
 */
import { test, expect } from '@playwright/test'
import { startCall, joinCall, closeContexts, browserForReloadedPages } from './helpers.js'

const PASSPHRASE = 'correct horse battery staple pipol e2e'

/** Signs in with a passphrase identity (it survives a reload), creating it the first time. */
async function signIn(page, room, handle) {
  await page.goto(`/?room=${room}`)
  // A quick-room link opens the guest form when there is no identity yet
  const passphraseField = page.locator('#passphrase')
  await expect(passphraseField.or(page.locator('#guestName'))).toBeVisible({ timeout: 10000 })
  if (!(await passphraseField.isVisible())) await page.locator('.login-note button.login-link').first().click()
  await expect(passphraseField).toBeVisible({ timeout: 10000 })
  if (await page.locator('#handle').isEditable().catch(() => false)) await page.fill('#handle', handle)
  await page.fill('#passphrase', PASSPHRASE)
  if (await page.locator('#confirmPassphrase').isVisible().catch(() => false)) {
    await page.fill('#confirmPassphrase', PASSPHRASE)
  }
  await page.locator('button.login-btn[type="submit"]').click()
  await expect(page.locator('[data-placeholder]')).toBeVisible({ timeout: 20000 })
}

/** Names on the tiles of the others (not our own). */
function othersOnTiles(page) {
  return page.locator('.video-tile:not(:has-text("(you)")) video')
}

async function seesPlaying(page, count) {
  const videos = othersOnTiles(page)
  await expect(videos).toHaveCount(count, { timeout: 30000 })
  for (let i = 0; i < count; i++) {
    await expect
      .poll(() => videos.nth(i).evaluate((v) => v.readyState >= 2 && !v.paused), { timeout: 30000 })
      .toBe(true)
  }
}

test.describe('Reloading the page during a call', () => {
  test.setTimeout(240_000)

  test('two people reload and join again: the one who stayed sees them both', async ({
    browser: shared,
    browserName,
    playwright,
    launchOptions,
  }) => {
    const { browser, done } = await browserForReloadedPages({ browser: shared, browserName, playwright, launchOptions })
    const room = `e2e-${Date.now()}-reload`
    const contexts = await Promise.all([browser.newContext(), browser.newContext(), browser.newContext()])
    const [pageA, pageB, pageC] = await Promise.all(contexts.map((c) => c.newPage()))
    try {
      await signIn(pageA, room, 'alice-reload')
      await signIn(pageB, room, 'bob-reload')
      await signIn(pageC, room, 'carol-reload')
      await pageA.waitForTimeout(2500)

      await startCall(pageC)
      await joinCall(pageA)
      await joinCall(pageB)
      for (const page of [pageA, pageB, pageC]) await seesPlaying(page, 2)

      // A and B reload their pages, one right after the other, and join the call again
      await Promise.all([pageA.reload(), pageB.reload()])
      await signIn(pageA, room, 'alice-reload')
      await signIn(pageB, room, 'bob-reload')
      await joinCall(pageA)
      await joinCall(pageB)

      for (const page of [pageC, pageA, pageB]) await seesPlaying(page, 2)
    } finally {
      await closeContexts(contexts)
      await done()
    }
  })
})
