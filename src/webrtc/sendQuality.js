/**
 * sendQuality.js
 * What a connection is allowed to send, for a video quality profile and a data mode (see dataUsage.js).
 *
 * The "max" profile captures the best the camera can do (up to 4K at 60 fps). That only makes sense when the media
 * goes straight from one device to the other: through a TURN relay (which costs bandwidth and adds delay) a
 * connection falls back to what the "1080p" profile sends. Every other profile sends whatever the browser decides.
 *
 * The "saver" data mode overrides the profile: a small picture at a low frame rate, and a lower audio bitrate, about
 * a tenth of what a browser sends by default. In a call each connection is encoded on its own, so these are per
 * connection.
 */

import { SAVER } from './dataUsage.js'

export const MAX_PROFILE = 'max'

/** The camera in the saver mode: a face stays recognisable at this size, frame rate and bitrate. */
export const SAVER_VIDEO = { maxBitrate: 250_000, maxFramerate: 15, shortSide: 360 }
/** Opus is still clear for speech at this bitrate (browsers send about 32–40 kbps). */
export const SAVER_AUDIO = { maxBitrate: 24_000 }
/**
 * A shared screen in the saver mode: few frames, but enough bitrate for text to stay sharp (a full-screen 1080p
 * picture with text needs about 1 Mbps to arrive crisp; less and it arrives blurred). Movement is jerky.
 */
export const SAVER_SCREEN = { maxBitrate: 1_200_000, maxFramerate: 5 }
/** A shared screen is captured up to 2K; it is sent at that size only with "max" on a direct connection. */
export const SCREEN_DIRECT_MAX = { maxBitrate: 8_000_000 }
/** Otherwise its short side is brought down to this (1080p). */
export const SCREEN_SHORT_SIDE = 1080
/**
 * The camera of somebody sharing a screen: the others see it as a thumbnail next to the screen, and the two share the
 * bandwidth of the connection, so the camera gives way.
 */
export const CAMERA_WHILE_SHARING = { maxBitrate: 400_000, shortSide: 360 }

// Which of the two the browser serves first when the connection cannot carry both (RTCRtpEncodingParameters.priority
// shares the bitrate, networkPriority marks the packets)
const FIRST = { priority: 'high', networkPriority: 'high' }
const LAST = { priority: 'low', networkPriority: 'low' }

/** Frame rate of a direct connection with the "max" profile. */
export const DIRECT_FPS = 60
/** The 1080p profile: up to 1920×1080 at 25 fps (see QUALITY_CONSTRAINTS in media.js). */
export const FALLBACK_FPS = 25
export const FALLBACK_HEIGHT = 1080

// Upper bound of the bitrate on a direct connection, by the height of the picture; the browser still follows what
// the network allows. The defaults of the browsers are lower than what 60 fps at these sizes needs.
const DIRECT_BITRATE_BY_HEIGHT = [
  [720, 6_000_000],
  [1080, 12_000_000],
  [Infinity, 25_000_000],
]

/**
 * @param {string} profile  '480p' | '720p' | '1080p' | 'max'
 * @param {'direct'|'relayed'|'unknown'} route  How the media reaches the other side (unknown until measured)
 * @param {{ width?: number, height?: number }} [captured]  Size of the picture the camera delivers
 * @param {string} [mode]  'normal' | 'saver' (see dataUsage.js)
 * @param {boolean} [sharing]  A screen is being shared on the same connection
 * @returns {{ maxFramerate?: number, maxBitrate?: number, scaleResolutionDownBy: number } | null}
 *   The limits of the video encoding, or null for no limits (the browser's own).
 */
export function sendLimits(profile, route, captured = {}, mode = 'normal', sharing = false) {
  if (mode === SAVER) {
    const { maxBitrate, maxFramerate, shortSide } = SAVER_VIDEO
    return { maxFramerate, maxBitrate, scaleResolutionDownBy: scaleTo(captured, shortSide), ...(sharing ? LAST : {}) }
  }
  if (sharing) {
    const { maxBitrate, shortSide } = CAMERA_WHILE_SHARING
    return { maxBitrate, scaleResolutionDownBy: scaleTo(captured, shortSide), ...LAST }
  }
  if (profile !== MAX_PROFILE) return null

  const height = Number(captured.height) || 0
  if (route === 'direct') {
    const [, maxBitrate] = DIRECT_BITRATE_BY_HEIGHT.find(([upTo]) => height <= upTo)
    return { maxFramerate: DIRECT_FPS, maxBitrate, scaleResolutionDownBy: 1 }
  }

  // Not known to be direct: stay on the safe side
  return {
    maxFramerate: FALLBACK_FPS,
    scaleResolutionDownBy: height > FALLBACK_HEIGHT ? height / FALLBACK_HEIGHT : 1,
  }
}

/** How much to scale a picture down so its short side is `shortSide` (a phone held upright is scaled like one held
 * sideways); 1 for a smaller picture or one of unknown size. */
function scaleTo(captured, shortSide) {
  const side = Math.min(Number(captured.width) || Infinity, Number(captured.height) || Infinity)
  return Number.isFinite(side) && side > shortSide ? side / shortSide : 1
}

/** Limits of the microphone sender for a data mode, or null for the browser's own. */
export function audioSendLimits(mode) {
  return mode === SAVER ? { ...SAVER_AUDIO } : null
}

/**
 * Limits of the screen-share sender: it always comes first, ahead of the camera. Sent as captured (up to 2K) only with
 * the "max" profile on a direct connection; otherwise at 1080p at most.
 * @param {string} mode  'normal' | 'saver'
 * @param {string} [profile]  The video quality profile
 * @param {'direct'|'relayed'|'unknown'} [route]
 * @param {{ width?: number, height?: number }} [captured]  Size of the captured screen
 */
export function screenSendLimits(mode, profile, route = 'unknown', captured = {}) {
  const scaled = { scaleResolutionDownBy: scaleTo(captured, SCREEN_SHORT_SIDE) }
  if (mode === SAVER) return { ...SAVER_SCREEN, ...scaled, ...FIRST }
  if (profile === MAX_PROFILE && route === 'direct') return { ...SCREEN_DIRECT_MAX, scaleResolutionDownBy: 1, ...FIRST }
  return { ...scaled, ...FIRST }
}

// ── What the other side shows ─────────────────────────────────────────────────
// Each person tells each other person how big they show their camera and their screen (see Room.jsx), and each
// connection sends no more than that: a thumbnail does not need Full HD. A picture they do not show at all is paused.

/** Sizes of picture sent for what is shown (the short side), smallest first: small changes of a tile change nothing. */
const VIEW_STEPS = [180, 360, 540, 720, 1080, 1440]
/** Upper bound of the bitrate of a camera for each of those sizes; above the last one the other limits decide. */
const VIEW_CAMERA_BITRATE = { 180: 150_000, 360: 400_000, 540: 800_000, 720: 1_500_000, 1080: 3_000_000 }
/** A camera shown this small is sent at this frame rate at most. */
const VIEW_THUMBNAIL = { shortSide: 180, maxFramerate: 15 }

/**
 * Limits for a picture shown `view` big by the other side (null: not shown).
 * @param {{ width: number, height: number } | null | undefined} view  In device pixels; undefined when not known
 * @param {{ width?: number, height?: number }} captured  Size of the picture captured here
 * @param {'cover'|'contain'} fit  A camera fills its tile (cover), a screen fits in it whole (contain)
 * @returns {object | null}  null: nothing to limit
 */
export function viewLimits(view, captured = {}, fit = 'cover') {
  if (view === undefined) return null
  if (view === null) return { active: false }
  const width = Number(captured.width) || 0
  const height = Number(captured.height) || 0
  if (!width || !height || !(view.width > 0) || !(view.height > 0)) return null

  // How much the picture can be scaled down and still be as big as it is shown
  const ratios = [width / view.width, height / view.height]
  const fitScale = Math.max(1, fit === 'cover' ? Math.min(...ratios) : Math.max(...ratios))
  const shortSide = Math.min(width, height)
  const needed = shortSide / fitScale
  const step = VIEW_STEPS.find((s) => s >= needed)
  if (!step) return null
  const limits = { scaleResolutionDownBy: Math.max(1, shortSide / step) }
  if (fit === 'cover' && VIEW_CAMERA_BITRATE[step]) limits.maxBitrate = VIEW_CAMERA_BITRATE[step]
  if (fit === 'cover' && step <= VIEW_THUMBNAIL.shortSide) limits.maxFramerate = VIEW_THUMBNAIL.maxFramerate
  return limits
}

/**
 * The stricter of two sets of limits: the smaller bitrate and frame rate, the bigger scale-down, paused if either is.
 * The priority comes from `base`.
 */
export function stricterLimits(base, extra) {
  if (!extra) return base
  if (!base) return { ...extra }
  const merged = { ...base }
  for (const key of ['maxBitrate', 'maxFramerate']) {
    if (extra[key] != null) merged[key] = base[key] != null ? Math.min(base[key], extra[key]) : extra[key]
  }
  if (extra.scaleResolutionDownBy != null) {
    merged.scaleResolutionDownBy = Math.max(base.scaleResolutionDownBy ?? 1, extra.scaleResolutionDownBy)
  }
  if (extra.active === false) merged.active = false
  return merged
}

/**
 * Applies limits to a sender (null clears them). Never throws: a browser that refuses keeps its defaults.
 * @param {RTCRtpSender} sender
 * @param {ReturnType<typeof sendLimits>} limits
 * @returns {Promise<boolean>} whether the parameters were applied
 */
export async function applySendLimits(sender, limits) {
  try {
    const params = sender.getParameters()
    if (!params.encodings?.length) params.encodings = [{}]
    const [encoding] = params.encodings
    for (const key of ['maxFramerate', 'maxBitrate', 'scaleResolutionDownBy', 'priority', 'networkPriority']) {
      if (limits?.[key] != null) encoding[key] = limits[key]
      else delete encoding[key]
    }
    // Paused when the other side does not show the picture; sending again as soon as it does
    if (limits?.active === false) encoding.active = false
    else if (encoding.active === false) encoding.active = true
    await sender.setParameters(params)
    return true
  } catch (err) {
    console.warn('[webrtc] could not set the sending limits', err?.message ?? err)
    return false
  }
}
