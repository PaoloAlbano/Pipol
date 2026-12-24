import { describe, it, expect, vi, afterEach } from 'vitest'
import { getDraft, saveDraft } from '../../src/p2p/drafts.js'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('drafts', () => {
  it('keeps no longer a draft than a message can be', () => {
    saveDraft('r', 'x'.repeat(20000))
    expect(getDraft('r')).toHaveLength(10000)
  })

  it('goes on without the draft when the storage is full or not available', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(() => saveDraft('r', 'text')).not.toThrow()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    expect(getDraft('r')).toBe('')
  })
})
