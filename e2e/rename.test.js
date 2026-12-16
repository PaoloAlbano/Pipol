// @ts-check
/**
 * A participant changes their name: the others see the new one at once, in the room's participants list and in the
 * workspace members, without anybody reloading.
 */
import { test, expect } from '@playwright/test'
import { joinCall, joinQuickRoom, loginAsGuest } from './helpers.js'

/** Changes the display name from the settings, as a user would. */
async function rename(page, name) {
  await page.locator('button[title="Settings"]:visible').first().click()
  await page.getByPlaceholder('Your name').fill(name)
  await page.getByRole('button', { name: /save/i }).click()
  await expect(page.getByRole('button', { name: /save/i })).toBeHidden({ timeout: 10000 })
}

test('the participants list shows the new name of who renames', async ({ browser }) => {
  const room = `e2e-${Date.now()}-rename`
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const pageA = await ctxA.newPage()
  const pageB = await ctxB.newPage()

  try {
    await Promise.all([joinQuickRoom(pageA, room, 'alice-rn'), joinQuickRoom(pageB, room, 'bob-rn')])
    const participants = pageA.locator('.peer-list .peer-name')
    await expect(participants.filter({ hasText: 'bob-rn' })).toBeVisible({ timeout: 20000 })

    await rename(pageB, 'roberto-rn')

    await expect(participants.filter({ hasText: 'roberto-rn' })).toBeVisible({ timeout: 10000 })
    await expect(participants.filter({ hasText: 'bob-rn' })).toHaveCount(0)
  } finally {
    await ctxA.close()
    await ctxB.close()
  }
})

/** A creates a workspace and B joins it with the invite; returns when A lists B among the members. */
async function workspaceOfTwo(pageA, pageB, nameA, nameB) {
  await pageA.goto('/')
  await loginAsGuest(pageA, nameA)
  await pageA.click('button:has-text("Create workspace →")')
  await pageA.fill('#cwm-name', `${nameA}-workspace`)
  await pageA.click('button:has-text("Next →")')
  await pageA.click('button:has-text("Create workspace")')
  const inviteUrl = (await pageA.locator('.cwm__invite-box').textContent())?.trim() ?? ''
  await pageA.click('button:has-text("Go to workspace")')

  await pageB.goto(inviteUrl)
  await loginAsGuest(pageB, nameB)
  await pageB.click('button.btn-primary:has-text("Join")', { timeout: 10000 })
  await expect(pageB.locator('.sidebar')).toBeVisible({ timeout: 15000 })
  await expect(pageA.locator('.sidebar__item-name', { hasText: nameB })).toBeVisible({ timeout: 60000 })
}

test('the workspace members show the new name well before the periodic re-announce', async ({ browser }) => {
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const pageA = await ctxA.newPage()
  const pageB = await ctxB.newPage()

  try {
    await workspaceOfTwo(pageA, pageB, 'alice-wrn', 'bob-wrn')
    const members = pageA.locator('.sidebar__item-name')

    await rename(pageB, 'roberto-wrn')

    // The re-announce comes every 30 s: the name must arrive before
    await expect(members.filter({ hasText: 'roberto-wrn' })).toBeVisible({ timeout: 10000 })
    await expect(members.filter({ hasText: 'bob-wrn' })).toHaveCount(0)
  } finally {
    await ctxA.close()
    await ctxB.close()
  }
})

test('renaming during a workspace call keeps the call and shows the new name on the tile', async ({ browser }) => {
  const ctxA = await browser.newContext({ permissions: ['camera', 'microphone'] })
  const ctxB = await browser.newContext({ permissions: ['camera', 'microphone'] })
  const pageA = await ctxA.newPage()
  const pageB = await ctxB.newPage()

  try {
    await workspaceOfTwo(pageA, pageB, 'alice-crn', 'bob-crn')
    for (const page of [pageA, pageB]) await page.locator('.sidebar__item-name', { hasText: 'general' }).click()
    await pageA.getByRole('button', { name: 'Start video call' }).click()
    await pageA.getByRole('dialog').getByRole('button', { name: 'Start call' }).click()
    await joinCall(pageB)
    const labels = pageA.locator('.video-label')
    await expect(labels.filter({ hasText: 'bob-crn' })).toBeVisible({ timeout: 30000 })

    await rename(pageB, 'roberto-crn')

    await expect(labels.filter({ hasText: 'roberto-crn' })).toBeVisible({ timeout: 10000 })
    // Still the same call a few seconds later: nobody left it
    await pageA.waitForTimeout(5000)
    await expect(labels.filter({ hasText: 'roberto-crn' })).toBeVisible()
    await expect(pageB.locator('.video-label').filter({ hasText: 'alice-crn' })).toBeVisible()
  } finally {
    await ctxA.close()
    await ctxB.close()
  }
})
