/**
 * sendQuality.test.js
 * What a connection may send for each quality profile.
 */

import {
  DIRECT_FPS,
  FALLBACK_FPS,
  MAX_PROFILE,
  sendLimits,
  applySendLimits,
  audioSendLimits,
  screenSendLimits,
  viewLimits,
  stricterLimits,
} from '../../src/webrtc/sendQuality.js'

describe('sendLimits', () => {
  it.each(['480p', '720p', '1080p'])('puts no limits on the %s profile, whatever the route', (profile) => {
    for (const route of ['direct', 'relayed', 'unknown']) {
      expect(sendLimits(profile, route, { height: 2160 })).toBeNull()
    }
  })

  it('lets a direct connection send 60 fps with a bitrate that suits the picture', () => {
    expect(sendLimits(MAX_PROFILE, 'direct', { width: 1280, height: 720 })).toEqual({
      maxFramerate: DIRECT_FPS,
      maxBitrate: 6_000_000,
      scaleResolutionDownBy: 1,
    })
    expect(sendLimits(MAX_PROFILE, 'direct', { width: 1920, height: 1080 }).maxBitrate).toBe(12_000_000)
    expect(sendLimits(MAX_PROFILE, 'direct', { width: 3840, height: 2160 })).toEqual({
      maxFramerate: 60,
      maxBitrate: 25_000_000,
      scaleResolutionDownBy: 1,
    })
  })

  it('brings a relayed connection down to the 1080p profile: 25 fps and at most 1080 lines', () => {
    const limits = sendLimits(MAX_PROFILE, 'relayed', { width: 3840, height: 2160 })
    expect(limits).toEqual({ maxFramerate: FALLBACK_FPS, scaleResolutionDownBy: 2 })
    expect(limits.maxBitrate).toBeUndefined()
  })

  it('scales a 1440p picture to 1080 lines, and leaves a smaller one alone', () => {
    expect(sendLimits(MAX_PROFILE, 'relayed', { height: 1440 }).scaleResolutionDownBy).toBeCloseTo(4 / 3)
    expect(sendLimits(MAX_PROFILE, 'relayed', { height: 1080 }).scaleResolutionDownBy).toBe(1)
    expect(sendLimits(MAX_PROFILE, 'relayed', { height: 720 }).scaleResolutionDownBy).toBe(1)
  })

  it('stays on the safe side while the route is not known yet', () => {
    expect(sendLimits(MAX_PROFILE, 'unknown', { height: 2160 })).toEqual(
      sendLimits(MAX_PROFILE, 'relayed', { height: 2160 })
    )
  })

  it('copes with a camera that has not reported its size', () => {
    expect(sendLimits(MAX_PROFILE, 'relayed', {})).toEqual({ maxFramerate: 25, scaleResolutionDownBy: 1 })
    expect(sendLimits(MAX_PROFILE, 'relayed')).toEqual({ maxFramerate: 25, scaleResolutionDownBy: 1 })
    expect(sendLimits(MAX_PROFILE, 'direct').maxFramerate).toBe(60)
  })
})

describe('applySendLimits', () => {
  function fakeSender(encodings) {
    const sender = {
      params: { encodings },
      getParameters: () => sender.params,
      setParameters: vi.fn(async (p) => {
        sender.params = p
      }),
    }
    return sender
  }

  it('sets the limits on the first encoding', async () => {
    const sender = fakeSender([{ active: true }])
    expect(await applySendLimits(sender, { maxFramerate: 60, maxBitrate: 1, scaleResolutionDownBy: 1 })).toBe(true)
    expect(sender.params.encodings[0]).toEqual({
      active: true,
      maxFramerate: 60,
      maxBitrate: 1,
      scaleResolutionDownBy: 1,
    })
  })

  it('removes limits that no longer apply, and all of them for null', async () => {
    const sender = fakeSender([{ maxFramerate: 60, maxBitrate: 1, scaleResolutionDownBy: 2 }])
    await applySendLimits(sender, { maxFramerate: 25, scaleResolutionDownBy: 2 })
    expect(sender.params.encodings[0]).toEqual({ maxFramerate: 25, scaleResolutionDownBy: 2 })
    await applySendLimits(sender, null)
    expect(sender.params.encodings[0]).toEqual({})
  })

  it('creates the encoding when the browser has none yet', async () => {
    const sender = fakeSender([])
    await applySendLimits(sender, { maxFramerate: 25, scaleResolutionDownBy: 1 })
    expect(sender.params.encodings).toEqual([{ maxFramerate: 25, scaleResolutionDownBy: 1 }])
  })

  it('does not throw when the browser refuses', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sender = fakeSender([{}])
    sender.setParameters.mockRejectedValue(new Error('InvalidModificationError'))
    expect(await applySendLimits(sender, { maxFramerate: 25, scaleResolutionDownBy: 1 })).toBe(false)
  })
})

describe('the saver data mode', () => {
  it('sends a small picture at 15 fps and 250 kbps, whatever the profile and the route', () => {
    for (const profile of ['480p', '1080p', MAX_PROFILE]) {
      expect(sendLimits(profile, 'direct', { width: 1920, height: 1080 }, 'saver')).toEqual({
        maxFramerate: 15,
        maxBitrate: 250_000,
        scaleResolutionDownBy: 3,
      })
    }
  })

  it('scales by the short side, so a phone held upright gets the same size', () => {
    expect(sendLimits('720p', 'unknown', { width: 720, height: 1280 }, 'saver').scaleResolutionDownBy).toBe(2)
  })

  it('does not scale up a small picture, or one of unknown size', () => {
    expect(sendLimits('480p', 'unknown', { width: 320, height: 240 }, 'saver').scaleResolutionDownBy).toBe(1)
    expect(sendLimits('480p', 'unknown', {}, 'saver').scaleResolutionDownBy).toBe(1)
  })

  it('lowers the audio bitrate, only in the saver mode', () => {
    expect(audioSendLimits('saver')).toEqual({ maxBitrate: 24_000 })
    expect(audioSendLimits('normal')).toBeNull()
  })

  it('sends a shared screen at a few frames per second, with enough bitrate for text', () => {
    expect(screenSendLimits('saver')).toMatchObject({ maxBitrate: 1_200_000, maxFramerate: 5 })
  })
})

describe('sharing a screen', () => {
  const qhd = { width: 2560, height: 1440 }
  const first = { priority: 'high', networkPriority: 'high' }

  it('sends a screen at up to 2K with "max" on a direct connection', () => {
    expect(screenSendLimits('normal', MAX_PROFILE, 'direct', qhd)).toEqual({
      maxBitrate: 8_000_000,
      scaleResolutionDownBy: 1,
      ...first,
    })
  })

  it('brings a screen down to 1080p otherwise: other profiles, TURN, a route not measured yet', () => {
    for (const [profile, route] of [
      ['1080p', 'direct'],
      [MAX_PROFILE, 'relayed'],
      [MAX_PROFILE, 'unknown'],
    ]) {
      expect(screenSendLimits('normal', profile, route, qhd)).toEqual({ scaleResolutionDownBy: 4 / 3, ...first })
    }
    expect(screenSendLimits('normal', '1080p', 'direct', { width: 1920, height: 1080 }).scaleResolutionDownBy).toBe(1)
  })

  it('serves the screen first in every data mode, at 1080p at most in the saver mode', () => {
    expect(screenSendLimits('saver', MAX_PROFILE, 'direct', qhd)).toMatchObject({
      scaleResolutionDownBy: 4 / 3,
      ...first,
    })
    expect(screenSendLimits('normal')).toEqual({ scaleResolutionDownBy: 1, ...first })
  })

  it('makes the camera of whoever shares give way: a thumbnail at 400 kbps, served last', () => {
    for (const profile of ['1080p', MAX_PROFILE]) {
      expect(sendLimits(profile, 'direct', { width: 1920, height: 1080 }, 'normal', true)).toEqual({
        maxBitrate: 400_000,
        scaleResolutionDownBy: 3,
        priority: 'low',
        networkPriority: 'low',
      })
    }
  })

  it('keeps the saver limits of the camera, served last', () => {
    expect(sendLimits('720p', 'unknown', { width: 1280, height: 720 }, 'saver', true)).toEqual({
      maxFramerate: 15,
      maxBitrate: 250_000,
      scaleResolutionDownBy: 2,
      priority: 'low',
      networkPriority: 'low',
    })
  })
})

describe('applySendLimits — priority', () => {
  it('sets the priority and clears it again', async () => {
    let params = { encodings: [{}] }
    const sender = { getParameters: () => structuredClone(params), setParameters: async (p) => (params = p) }
    await applySendLimits(sender, { priority: 'high', networkPriority: 'high' })
    expect(params.encodings[0]).toEqual({ priority: 'high', networkPriority: 'high' })
    await applySendLimits(sender, null)
    expect(params.encodings[0]).toEqual({})
  })
})

describe('viewLimits — sending no more than the other side shows', () => {
  const hd = { width: 1920, height: 1080 }

  it('limits nothing when the other side did not say', () => {
    expect(viewLimits(undefined, hd)).toBeNull()
  })

  it('pauses a picture the other side does not show', () => {
    expect(viewLimits(null, hd)).toEqual({ active: false })
  })

  it('sends a camera shown as a thumbnail small, light and at 15 fps', () => {
    expect(viewLimits({ width: 320, height: 180 }, hd, 'cover')).toEqual({
      scaleResolutionDownBy: 6,
      maxBitrate: 150_000,
      maxFramerate: 15,
    })
  })

  it('fills a tile of another shape: the camera is cropped, so the side that is cut decides', () => {
    // A tall tile of 360×640 shows a 1920×1080 camera by its height: it needs all 640 of it
    expect(viewLimits({ width: 360, height: 640 }, hd, 'cover')).toEqual({
      scaleResolutionDownBy: 1.5,
      maxBitrate: 1_500_000,
    })
  })

  it('fits a screen whole in its tile: the side that fits decides, and the bitrate is left to the screen', () => {
    // 2560 wide in 960: scaled by 8/3, to 960×540
    const limits = viewLimits({ width: 960, height: 960 }, { width: 2560, height: 1440 }, 'contain')
    expect(Object.keys(limits)).toEqual(['scaleResolutionDownBy'])
    expect(limits.scaleResolutionDownBy).toBeCloseTo(8 / 3)
  })

  it('sends a picture shown at full size as it is', () => {
    expect(viewLimits({ width: 3840, height: 2160 }, { width: 3840, height: 2160 }, 'cover')).toBeNull()
    expect(viewLimits({ width: 1920, height: 1080 }, hd, 'cover')).toEqual({
      scaleResolutionDownBy: 1,
      maxBitrate: 3_000_000,
    })
  })

  it('limits nothing when the size of either side is not known', () => {
    expect(viewLimits({ width: 320, height: 180 }, {}, 'cover')).toBeNull()
    expect(viewLimits({ width: 0, height: 180 }, hd, 'cover')).toBeNull()
  })
})

describe('stricterLimits', () => {
  it('keeps the smaller bitrate and frame rate, the bigger scale-down, and the priority of the first', () => {
    expect(
      stricterLimits(
        { maxBitrate: 400_000, scaleResolutionDownBy: 3, priority: 'low' },
        { maxBitrate: 150_000, maxFramerate: 15, scaleResolutionDownBy: 2 }
      )
    ).toEqual({ maxBitrate: 150_000, maxFramerate: 15, scaleResolutionDownBy: 3, priority: 'low' })
  })

  it('pauses if either says so, and returns either one when the other is empty', () => {
    expect(stricterLimits({ maxBitrate: 1 }, { active: false })).toEqual({ maxBitrate: 1, active: false })
    expect(stricterLimits(null, { maxBitrate: 2 })).toEqual({ maxBitrate: 2 })
    const base = { maxBitrate: 3 }
    expect(stricterLimits(base, null)).toBe(base)
  })

  it('takes the limit of the second when the first has none', () => {
    expect(stricterLimits({ maxBitrate: 5 }, { maxFramerate: 15, scaleResolutionDownBy: 2 })).toEqual({
      maxBitrate: 5,
      maxFramerate: 15,
      scaleResolutionDownBy: 2,
    })
  })
})

describe('applySendLimits — pausing', () => {
  it('pauses the picture and sends it again', async () => {
    let params = { encodings: [{ active: true }] }
    const sender = { getParameters: () => structuredClone(params), setParameters: async (p) => (params = p) }
    await applySendLimits(sender, { active: false })
    expect(params.encodings[0].active).toBe(false)
    await applySendLimits(sender, { maxBitrate: 1 })
    expect(params.encodings[0]).toEqual({ active: true, maxBitrate: 1 })
  })
})
