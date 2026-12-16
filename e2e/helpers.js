// @ts-check
/**
 * E2E test helpers for Pipol.
 *
 * Login strategy: "guest" mode (no passphrase needed, ephemeral identity).
 * This is the fastest path through LoginScreen.
 */
import { expect } from '@playwright/test'

/**
 * Log in as a guest with a given display name.
 * Works on a fresh page (no localStorage) or after clearing storage.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
export async function loginAsGuest(page, name) {
  // Quick-room links open the guest form directly; otherwise click the guest shortcut at the bottom of the
  // default identity form first.
  const guestShortcut = page.locator('button.login-guest-btn')
  const guestName = page.locator('#guestName')
  await expect(guestShortcut.or(guestName)).toBeVisible({ timeout: 10000 })
  if (await guestShortcut.isVisible()) await guestShortcut.click()
  // Guest form: fill the display name
  await page.fill('#guestName', name)
  await page.click('button[type="submit"]')
  // Wait until the login screen is gone
  await expect(page.locator('.login-screen')).toHaveCount(0, { timeout: 8000 })
}

/**
 * Navigate to a quick room URL and log in as guest.
 * Returns when the Room view is visible (chat input present).
 * @param {import('@playwright/test').Page} page
 * @param {string} roomCode
 * @param {string} username
 */
export async function joinQuickRoom(page, roomCode, username) {
  await page.goto(`/?room=${roomCode}`)
  await loginAsGuest(page, username)
  // ChatInput uses a contenteditable div, not a textarea
  await expect(page.locator('[data-placeholder]')).toBeVisible({ timeout: 10000 })
}

/**
 * Send a chat message via the contenteditable ChatInput.
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
export async function sendMessage(page, text) {
  const input = page.locator('[data-placeholder]')
  await input.click()
  await input.fill(text)
  // Enter sends the message (Shift+Enter = newline)
  await page.keyboard.press('Enter')
}

/**
 * Wait for a message with the given text to appear in the chat.
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 * @param {number} [timeout=15000]
 */
export async function waitForMessage(page, text, timeout = 15000) {
  await expect(page.getByText(text, { exact: false })).toBeVisible({ timeout })
}

/**
 * The window that asks what to start a call with: the switches set as wanted, then its confirm button.
 * @param {import('@playwright/test').Page} page
 * @param {{ camera?: boolean, microphone?: boolean, confirm: string }} options
 */
async function confirmCallSetup(page, { camera = true, microphone = true, confirm }) {
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible({ timeout: 20000 })
  for (const [name, wanted] of [
    ['Microphone', microphone],
    ['Camera', camera],
  ]) {
    const toggle = dialog.getByRole('switch', { name })
    if (((await toggle.getAttribute('aria-checked')) === 'true') !== wanted) await toggle.click()
  }
  await dialog.getByRole('button', { name: confirm }).click()
}

/**
 * The browser for a test whose pages are reloaded or hidden. Firefox fails to close such a context (an error inside its
 * session store, "_maybeDontRestoreTabs") and is left broken, so the next test dies at once: there the test gets a
 * Firefox of its own, closed whole by `done`. Elsewhere it is the shared browser.
 * @param {{ browser: import('@playwright/test').Browser, browserName: 'chromium'|'firefox'|'webkit',
 *   playwright: typeof import('@playwright/test'), launchOptions: object }} fixtures
 */
export async function browserForReloadedPages({ browser, browserName, playwright, launchOptions }) {
  if (browserName !== 'firefox') return { browser, done: async () => {} }
  const own = await playwright[browserName].launch(launchOptions)
  return { browser: own, done: () => own.close() }
}

/**
 * Close the browser contexts of a test. Firefox sometimes fails to close a context whose page was reloaded or hidden
 * (see browserForReloadedPages): that is not the app, so it does not fail the test.
 * @param {import('@playwright/test').BrowserContext[]} contexts
 */
export async function closeContexts(contexts) {
  await Promise.all(
    contexts.map((c) =>
      c.close().catch((err) => {
        if (!String(err?.message).includes('_maybeDontRestoreTabs')) throw err
      })
    )
  )
}

/**
 * Start a call: "Start call", then the choice of what to start with (both on unless told otherwise).
 * @param {import('@playwright/test').Page} page
 * @param {{ camera?: boolean, microphone?: boolean }} [options]
 */
export async function startCall(page, options = {}) {
  await page.getByRole('button', { name: /start call/i }).click({ timeout: 15000 })
  await confirmCallSetup(page, { ...options, confirm: 'Start call' })
}

/**
 * Join the call of somebody else: "Join", then the choice of what to join with.
 * @param {import('@playwright/test').Page} page
 * @param {{ camera?: boolean, microphone?: boolean }} [options]
 */
export async function joinCall(page, options = {}) {
  await page.getByRole('button', { name: 'Join', exact: true }).first().click({ timeout: 20000 })
  await confirmCallSetup(page, { ...options, confirm: 'Join now' })
}
