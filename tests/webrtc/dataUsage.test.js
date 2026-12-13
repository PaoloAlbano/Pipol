/**
 * dataUsage.test.js
 * The "Data usage" setting: which mode a call uses, and telling the calls when it changes.
 */

import { dataMode, onDataModeChange, applyDataUsage } from '../../src/webrtc/dataUsage.js'
import { getDataUsage, setDataUsage } from '../../src/p2p/storage.js'

beforeEach(() => localStorage.clear())

describe('dataMode', () => {
  it('uses the mode chosen by the user', () => {
    expect(dataMode('saver', { saveData: false })).toBe('saver')
    expect(dataMode('normal', { saveData: true })).toBe('normal')
  })

  it('in Auto, saves data when the browser asks to or the network is very slow', () => {
    expect(dataMode('auto', { saveData: true })).toBe('saver')
    for (const effectiveType of ['slow-2g', '2g']) expect(dataMode('auto', { effectiveType })).toBe('saver')
    expect(dataMode('auto', { effectiveType: '4g' })).toBe('normal')
  })

  it('in Auto, does not save data on a "3g" network (what Chrome reports on a desktop with a high round trip)', () => {
    expect(dataMode('auto', { effectiveType: '3g' })).toBe('normal')
  })

  it('in Auto, is normal where the browser does not tell', () => {
    expect(dataMode('auto', null)).toBe('normal')
  })

  it('reads the saved setting, Auto by default and for anything unknown', () => {
    expect(getDataUsage()).toBe('auto')
    setDataUsage('saver')
    expect(getDataUsage()).toBe('saver')
    localStorage.setItem('p2p-chat:data-usage', 'whatever')
    expect(getDataUsage()).toBe('auto')
  })
})

describe('onDataModeChange', () => {
  let network
  beforeEach(() => {
    network = Object.assign(new EventTarget(), { saveData: false, effectiveType: '4g' })
    Object.defineProperty(navigator, 'connection', { value: network, configurable: true })
  })
  afterEach(() => {
    delete navigator.connection
  })

  it('tells the calls the new mode when the setting is saved', () => {
    const callback = vi.fn()
    const stop = onDataModeChange(callback)
    setDataUsage('saver')
    applyDataUsage()
    expect(callback).toHaveBeenCalledWith('saver')
    stop()
  })

  it('in Auto, follows the network', () => {
    const callback = vi.fn()
    const stop = onDataModeChange(callback)
    network.effectiveType = '2g'
    network.dispatchEvent(new Event('change'))
    expect(callback).toHaveBeenLastCalledWith('saver')
    stop()
  })

  it('stops listening to the network when nobody needs it', () => {
    const callback = vi.fn()
    onDataModeChange(callback)()
    network.dispatchEvent(new Event('change'))
    applyDataUsage()
    expect(callback).not.toHaveBeenCalled()
  })
})
