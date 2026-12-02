/**
 * workspace.channels.test.js
 * The channel list a peer sends is saved and passed on to everyone who joins: only channels the app could have made
 * are merged in.
 */

import { mergeChannelList } from '../../src/p2p/workspace.js'

const local = [{ name: 'general', topic: '', createdAt: 1, createdBy: null }]
const KEY = 'a'.repeat(64)

describe('mergeChannelList — what a peer can add', () => {
  it('adds a new channel with only the fields the app uses', () => {
    const merged = mergeChannelList(local, [{ name: 'Design', topic: 'UI', createdAt: 5, createdBy: KEY, evil: 'x' }])
    expect(merged[1]).toEqual({ name: 'design', topic: 'UI', createdAt: 5, createdBy: KEY })
  })

  it('skips names the app would not make, and huge ones', () => {
    const merged = mergeChannelList(local, [
      { name: 'has space' },
      { name: '<b>x</b>' },
      { name: 'x'.repeat(81) },
      { name: 42 },
    ])
    expect(merged).toBe(local)
  })

  it('cuts a topic longer than the app lets you write', () => {
    const merged = mergeChannelList(local, [{ name: 'general', topic: 't'.repeat(5000) }])
    expect(merged[0].topic).toHaveLength(120)
  })

  it('adds no more than 200 channels', () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ name: `c${i}` }))
    expect(mergeChannelList(local, many)).toHaveLength(200)
  })

  it('ignores a creator that is not a public key and a time that is not a number', () => {
    const [, added] = mergeChannelList(local, [{ name: 'x', createdBy: { a: 1 }, createdAt: 'yesterday' }])
    expect(added.createdBy).toBeNull()
    expect(typeof added.createdAt).toBe('number')
  })
})
