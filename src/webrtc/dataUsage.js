/**
 * dataUsage.js
 * The "Data usage" setting: how much a call may send.
 *   'normal' — what the video quality profile allows (see sendQuality.js)
 *   'saver'  — little video and audio, for metered or slow connections
 *   'auto'   — saver when the browser says the user wants to save data (the system's data saver is on) or the
 *              connection is very slow, normal otherwise. Chromium browsers tell, also on desktop; elsewhere it means
 *              normal. A merely slowish estimate is not enough: Chrome reports one on a desktop with a high round trip
 *              (a VPN, a far relay), where there is plenty of bandwidth.
 */

import { getDataUsage } from '../p2p/storage.js'

export const SAVER = 'saver'
export const NORMAL = 'normal'

const SLOW_NETWORKS = new Set(['slow-2g', '2g'])

const networkInfo = () => globalThis.navigator?.connection ?? null

/**
 * The mode a call uses now: 'saver' or 'normal'.
 * @param {string} [setting]  'auto' | 'saver' | 'normal' (default: the user's setting)
 * @param {{ saveData?: boolean, effectiveType?: string } | null} [network]  navigator.connection, where there is one
 */
export function dataMode(setting = getDataUsage(), network = networkInfo()) {
  if (setting === SAVER || setting === NORMAL) return setting
  return network?.saveData || SLOW_NETWORKS.has(network?.effectiveType) ? SAVER : NORMAL
}

const listeners = new Set()
let stopWatching = null

function notify() {
  const mode = dataMode()
  listeners.forEach((callback) => callback(mode))
}

/**
 * Calls back with the new mode when the setting changes, or when the network does (for 'auto').
 * @param {(mode: string) => void} callback
 * @returns {() => void} unsubscribe
 */
export function onDataModeChange(callback) {
  listeners.add(callback)
  if (listeners.size === 1) {
    const network = networkInfo()
    network?.addEventListener?.('change', notify)
    stopWatching = () => network?.removeEventListener?.('change', notify)
  }
  return () => {
    listeners.delete(callback)
    if (listeners.size === 0) {
      stopWatching?.()
      stopWatching = null
    }
  }
}

/** To call after the setting has been saved, so the calls in progress follow it. */
export function applyDataUsage() {
  notify()
}
