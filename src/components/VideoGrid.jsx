import React, { useRef, useEffect, useState } from 'react'
import { layoutGrid, spotlightGeometry, stripRects, cameraFit, initials, avatarHue } from './videoLayout.js'
import { useElementSize } from './useElementSize.js'
import { useSpeaking } from '../webrtc/useSpeaking.js'
import '../styles/video.css'

/**
 * The video area of a call, with two layouts:
 *   'grid'      — everybody (you included) in tiles of the same size, as big as the area allows
 *   'spotlight' — one big tile and a strip of thumbnails, at the side of a wide area and below a narrow one
 *
 * A peer sharing their screen has two tiles: their camera and their screen. In spotlight the screen takes the big
 * tile by default while the camera moves to the strip. Clicking any tile of somebody else (in the grid or in the
 * strip) puts it in the big place, whether it is a camera or a screen. Your own tile is always there, last, so nobody
 * is covered by it.
 *
 * Tiles are placed with absolute positions computed from the real size of the area (see videoLayout.js).
 *
 * With `pip` the same layout is drawn in the Picture-in-Picture window: no top bar and no sound (the videos of the
 * page keep playing it), only the picture.
 */

const PADDING = 6
const LOCAL_KEY = '__local__'
const MORE_KEY = '__more__'
// Thumbnails narrower than this are too small to carry the connection statistics
const STATS_MIN_WIDTH = 200
const STATS_COMPACT_WIDTH = 110

export default function VideoGrid({
  localStream,
  remoteStreams,
  remoteScreens = {},
  peers,
  localUsername,
  localVideoMuted = false,
  remoteVideoOff = {},
  raisedHands = {},
  localHandRaised = false,
  reactions = {},
  peerStatus = {},
  pendingPeerIds = [],
  callElapsed = '',
  showStats,
  peerStats,
  layout,
  spotlightKey,
  onLayoutChange,
  onSpotlightChange,
  mirrorVideo = true,
  pip = false,
  onViewSizes,
}) {
  const stageRef = useRef(null)
  const size = useElementSize(stageRef)
  const area = {
    width: Math.max(0, size.width - 2 * PADDING),
    height: Math.max(0, size.height - 2 * PADDING),
  }

  const peerById = Object.fromEntries(peers.map((p) => [p.id, p]))
  const remoteEntries = Object.entries(remoteStreams)

  function nameOf(peerId) {
    return peerById[peerId]?.username ?? peerId.slice(0, 8)
  }

  // Camera tiles first, then one extra tile per active screen share, then yours
  const tiles = [
    ...remoteEntries.map(([peerId, stream]) => ({
      key: peerId,
      peerId,
      stream,
      screen: false,
      videoOff: Boolean(remoteVideoOff[peerId]),
      handRaised: Boolean(raisedHands[peerId]),
      status: peerStatus[peerId],
      name: nameOf(peerId),
      label: nameOf(peerId),
    })),
    // People in the call whose picture has not arrived (yet): a tile with their avatar and how it is going
    ...pendingPeerIds
      .filter((peerId) => !remoteStreams[peerId])
      .map((peerId) => ({
        key: peerId,
        peerId,
        stream: null,
        screen: false,
        handRaised: Boolean(raisedHands[peerId]),
        status: peerStatus[peerId] ?? 'connecting',
        name: nameOf(peerId),
        label: nameOf(peerId),
      })),
    ...Object.entries(remoteScreens).map(([peerId, stream]) => ({
      key: `${peerId}:screen`,
      peerId,
      stream,
      screen: true,
      name: nameOf(peerId),
      label: `${nameOf(peerId)} (screen)`,
    })),
  ]
  const selfTile = {
    key: LOCAL_KEY,
    local: true,
    stream: localStream,
    name: localUsername,
    label: `${localUsername} (you)`,
  }

  // The tile in the big place: the one asked for (a camera or a screen), else a shared screen (its owner may have no
  // camera or microphone in the call), else the first
  const resolvedSpotlightKey =
    spotlightKey && tiles.some((t) => t.key === spotlightKey)
      ? spotlightKey
      : (tiles.find((t) => t.screen)?.key ?? tiles[0]?.key ?? null)
  const isSpotlight = layout === 'spotlight' && resolvedSpotlightKey !== null

  // ── Where everything goes ──────────────────────────────────────────────────
  /** @type {{ key: string, tile: object, rect: object, role: 'grid'|'main'|'strip'|'more', hidden?: number }[]} */
  const placed = []
  const place = (rect) => ({ ...rect, x: rect.x + PADDING, y: rect.y + PADDING })

  if (isSpotlight) {
    const mainTile = tiles.find((t) => t.key === resolvedSpotlightKey)
    const others = tiles.filter((t) => t !== mainTile)
    const geometry = spotlightGeometry(area.width, area.height)

    // More thumbnails than places: show what fits and a "+N" tile for the rest. You are always shown.
    let strip = [...others, selfTile]
    let hidden = 0
    if (strip.length > geometry.slots) {
      const keep = Math.max(0, geometry.slots - 2)
      hidden = others.length - keep
      strip = [...others.slice(0, keep), { key: MORE_KEY, more: true }, selfTile]
    }
    const rects = stripRects(geometry, strip.length, area.width, area.height)

    placed.push({ key: mainTile.key, tile: mainTile, rect: place(geometry.main), role: 'main' })
    strip.forEach((tile, i) => {
      placed.push({
        key: tile.key,
        tile,
        rect: place(rects[i]),
        role: tile.more ? 'more' : 'strip',
        hidden,
      })
    })
  } else {
    const all = [...tiles, selfTile]
    const grid = layoutGrid(all.length, area.width, area.height)
    all.forEach((tile, i) => placed.push({ key: tile.key, tile, rect: place(grid.rects[i]), role: 'grid' }))
  }

  // Click on a thumbnail, or on a tile of the grid: it takes the big place
  function bigger(tile) {
    onSpotlightChange(tile.key)
    if (!isSpotlight) onLayoutChange('spotlight')
  }

  // How big each person's camera and screen are shown here, in device pixels, so they send no more than that (null:
  // not shown, in the "+N" of the strip). Rounded up, so a tile that moves by a few pixels changes nothing.
  const views = viewSizes(tiles, placed, globalThis.devicePixelRatio || 1)
  const viewsKey = JSON.stringify(views)
  useEffect(() => {
    onViewSizes?.(JSON.parse(viewsKey))
  }, [viewsKey, onViewSizes])

  // Every tile of somebody else shows the figures of its own picture (a camera and a screen are two videos on the same
  // connection); a tile wide enough also shows the connection. A thumbnail too narrow even for that shows nothing.
  function statsOf(tile, rect) {
    if (!showStats || tile.local || rect.width < STATS_COMPACT_WIDTH) return null
    const connection = peerStats?.[tile.peerId]
    if (!connection) return null
    const trackId = tile.stream?.getVideoTracks?.()[0]?.id
    return { ...connection, video: connection.videoIn?.[trackId] ?? null, compact: rect.width < STATS_MIN_WIDTH }
  }

  // ── Layout toggle ──────────────────────────────────────────────────────────
  const layoutToggle = tiles.length > 0 && (
    <button
      className="video-layout-toggle"
      onClick={() => onLayoutChange(isSpotlight ? 'grid' : 'spotlight')}
      title={isSpotlight ? 'Switch to grid layout' : 'Switch to spotlight layout'}
    >
      {isSpotlight ? '⊞' : '⊡'}
    </button>
  )

  return (
    <div
      className={`video-container${isSpotlight ? ' video-container--spotlight' : ''}${pip ? ' video-container--pip' : ''}`}
    >
      {!pip && (callElapsed || layoutToggle) && (
        <div className="video-topbar">
          {callElapsed ? (
            <span className="video-call-timer" aria-label="Call duration" aria-live="off">
              {callElapsed}
            </span>
          ) : (
            <span />
          )}
          {layoutToggle}
        </div>
      )}

      <div className="video-stage" ref={stageRef}>
        {placed.map(({ key, tile, rect, role, hidden }) => {
          if (role === 'more') {
            return (
              <button
                key={key}
                type="button"
                className="video-tile video-tile--more"
                style={boxOf(rect)}
                title="Show everybody (grid layout)"
                onClick={() => onLayoutChange('grid')}
              >
                +{hidden}
              </button>
            )
          }
          const isMain = role === 'main'
          return (
            <VideoTile
              key={key}
              stream={tile.stream}
              label={tile.label}
              name={tile.name}
              rect={rect}
              role={role}
              muted={Boolean(tile.local) || pip}
              silent={pip}
              mirror={Boolean(tile.local) && mirrorVideo}
              videoOff={tile.local ? localVideoMuted : Boolean(tile.videoOff)}
              handRaised={tile.local ? localHandRaised : Boolean(tile.handRaised)}
              reactions={tile.screen ? undefined : tile.local ? reactions.local : reactions[tile.peerId]}
              status={tile.local || tile.screen ? undefined : tile.status}
              fit={tile.screen ? 'contain' : isMain ? cameraFit(rect.width, rect.height) : 'cover'}
              stats={statsOf(tile, rect)}
              onClick={role !== 'main' && !tile.local && !pip ? () => bigger(tile) : undefined}
            />
          )
        })}
      </div>
    </div>
  )
}

const VIEW_ROUNDING = 32

/** { [peerId]: { camera?, screen? } }: { width, height } of each picture shown, null for one that is not. */
function viewSizes(tiles, placed, pixelRatio) {
  const shown = new Map(placed.map(({ key, rect }) => [key, rect]))
  const round = (n) => Math.ceil((n * pixelRatio) / VIEW_ROUNDING) * VIEW_ROUNDING
  const views = {}
  for (const tile of tiles) {
    const rect = shown.get(tile.key)
    const view =
      rect && rect.width > 0 && rect.height > 0 ? { width: round(rect.width), height: round(rect.height) } : null
    views[tile.peerId] = { ...views[tile.peerId], [tile.screen ? 'screen' : 'camera']: view }
  }
  return views
}

function boxOf(rect) {
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
}

/** Where the media of a connection passes, in a few words. */
function routeLabel(stats) {
  if (stats.relayed) return `via TURN${stats.relayProtocol ? ` (${stats.relayProtocol})` : ''}`
  return stats.localType === 'host' && stats.remoteType === 'host' ? 'direct · same network' : 'direct · internet'
}

function routeHelp(stats) {
  if (stats.relayed) return 'The media passes through a TURN relay server, which cannot read it (it is encrypted).'
  if (stats.localType === 'host' && stats.remoteType === 'host') return 'Peer to peer, inside the same local network.'
  return 'Peer to peer over the internet, no server in between.'
}

/** "1920×1080 · 5 fps · 180KB/s", with the parts that are known. */
function videoLabel(video) {
  return [
    video.width && video.height ? `${video.width}×${video.height}` : null,
    video.fps != null ? `${video.fps} fps` : null,
    video.bytesPerSec != null ? `${formatBytes(video.bytesPerSec)}/s` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** "VP8" when both ways use the same codec, else "↑VP8 ↓AV1". */
function codecLabel({ videoCodecSent: sent, videoCodecReceived: received }) {
  if (sent && sent === received) return sent
  return [sent && `↑${sent}`, received && `↓${received}`].filter(Boolean).join(' ')
}

function formatBytes(n) {
  if (n == null) return ''
  if (n < 1024) return `${n}B`
  if (n < 1048576) return `${(n / 1024).toFixed(0)}KB`
  return `${(n / 1048576).toFixed(1)}MB`
}

function Avatar({ name, size }) {
  const diameter = Math.round(Math.min(120, Math.max(36, size * 0.4)))
  return (
    <div
      className="video-avatar"
      aria-hidden="true"
      style={{
        width: diameter,
        height: diameter,
        fontSize: Math.round(diameter * 0.4),
        background: `hsl(${avatarHue(name)} 45% 36%)`,
      }}
    >
      {initials(name)}
    </div>
  )
}

const STATUS_TEXT = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  poor: 'Weak connection',
}

/** How the connection to somebody is going, when it is not fine: over the tile while there is no (good) picture. */
function ConnectionStatus({ status }) {
  const text = STATUS_TEXT[status]
  if (!text) return null
  const busy = status === 'connecting' || status === 'reconnecting'
  return (
    <div className={`video-status video-status--${status}`} role="status">
      {busy && <span className="video-status-spinner" aria-hidden="true" />}
      <span>{text}</span>
    </div>
  )
}

function VideoTile({
  stream,
  label,
  name,
  rect,
  role,
  muted = false,
  mirror = false,
  videoOff = false,
  handRaised = false,
  reactions = [],
  silent = false,
  status,
  fit = 'cover',
  stats = null,
  onClick,
}) {
  const videoRef = useRef(null)
  // Listening to the sound of a remote stream before its video has started playing can keep the video from ever
  // starting in Chrome: the level is only read once the stream is really playing.
  const [playingStream, setPlayingStream] = useState(null)
  const speaking = useSpeaking(!silent && playingStream === stream ? stream : null)

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream
      // Set via DOM API — React filters this attribute in JSX
      if (!muted) {
        videoRef.current.setAttribute('autopictureinpicture', '')
      } else {
        videoRef.current.removeAttribute('autopictureinpicture')
      }
    }
  }, [stream, muted])

  const showVideo = Boolean(stream) && !videoOff
  const classes = [
    'video-tile',
    `video-tile--${role}`,
    onClick ? 'video-tile--clickable' : '',
    speaking ? 'video-tile--speaking' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={classes} style={boxOf(rect)} onClick={onClick}>
      {stream && (
        // Kept mounted while the camera is off, so it resumes without reconnecting
        <video
          ref={videoRef}
          className={`video-element${mirror ? ' video-element--mirror' : ''}${fit === 'contain' ? ' video-element--contain' : ''}${showVideo ? '' : ' video-element--hidden'}`}
          autoPlay
          playsInline
          muted={muted}
          onPlaying={() => setPlayingStream(stream)}
        />
      )}
      {!showVideo && <Avatar name={name} size={Math.min(rect.width, rect.height)} />}
      <span className="video-label">{label}</span>
      {handRaised && (
        <span className="video-hand" role="img" aria-label={`${name} raised a hand`}>
          ✋
        </span>
      )}
      {reactions.length > 0 && (
        <div className="video-reactions" aria-hidden="true">
          {reactions.map((r) => (
            <span key={r.id} className="video-reaction" style={{ left: `${15 + ((r.id * 37) % 60)}%` }}>
              {r.emoji}
            </span>
          ))}
        </div>
      )}
      <ConnectionStatus status={status} />
      {stats && (
        <div className={`video-stats-badge${stats.compact ? ' video-stats-badge--compact' : ''}`}>
          {!stats.compact && (
            <>
              <span
                className={`video-stats-route${stats.relayed ? ' video-stats-route--relay' : ''}`}
                title={routeHelp(stats)}
              >
                {routeLabel(stats)}
              </span>
              <span className="video-stats-path">
                {stats.localType} ↔ {stats.remoteType}
              </span>
              {stats.rtt != null && <span className="video-stats-rtt">{stats.rtt}ms</span>}
              {(stats.bytesSentPerSec != null || stats.bytesReceivedPerSec != null) && (
                <span className="video-stats-bytes" title="All the data of the connection, sent ↑ and received ↓">
                  ↑{formatBytes(stats.bytesSentPerSec)}/s ↓{formatBytes(stats.bytesReceivedPerSec)}/s
                </span>
              )}
            </>
          )}
          {stats.video && (
            <span className="video-stats-video" title="This picture as it arrives: size, frames per second, data">
              {videoLabel(stats.video)}
            </span>
          )}
          {!stats.compact && (stats.videoCodecSent || stats.video?.codec || stats.videoCodecReceived) && (
            <span className="video-stats-codec" title="Video codec sent ↑ and received ↓">
              {codecLabel({
                videoCodecSent: stats.videoCodecSent,
                videoCodecReceived: stats.video?.codec ?? stats.videoCodecReceived,
              })}
            </span>
          )}
          {!stats.compact && stats.dataMode === 'saver' && (
            <span className="video-stats-saver" title="You send little data to everyone (Settings → Data usage)">
              data saver
            </span>
          )}
        </div>
      )}
    </div>
  )
}
