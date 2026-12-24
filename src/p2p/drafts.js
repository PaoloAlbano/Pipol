/**
 * drafts.js — what was typed and not sent, kept per room (a channel, a DM) in localStorage, so that it is still there
 * after switching channel or reloading the page. Kept as the markdown that would be sent.
 */

const PREFIX = 'p2p-chat:draft:'
/** Same limit as a message: a longer draft could not be sent anyway. */
const MAX_DRAFT_LENGTH = 10000

/** @param {string} key  Usually the room code */
export function getDraft(key) {
  if (!key) return ''
  try {
    return localStorage.getItem(PREFIX + key) ?? ''
  } catch {
    return ''
  }
}

/** Saves the draft of `key`; an empty one is removed. @param {string} text */
export function saveDraft(key, text) {
  if (!key) return
  try {
    const value = text.slice(0, MAX_DRAFT_LENGTH)
    if (value.trim()) localStorage.setItem(PREFIX + key, value)
    else localStorage.removeItem(PREFIX + key)
  } catch (err) {
    // Storage full or not available: the draft is only lost on reload
    console.warn('[drafts] could not save the draft', err)
  }
}

export function clearDraft(key) {
  saveDraft(key, '')
}
