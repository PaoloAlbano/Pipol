<div align="center">
  <img src="public/icons/icon.svg" alt="Pipol" width="96" />

# Pipol

[![CI](https://github.com/PaoloAlbano/Pipol/actions/workflows/ci.yml/badge.svg)](https://github.com/PaoloAlbano/Pipol/actions/workflows/ci.yml)
[![E2E](https://github.com/PaoloAlbano/Pipol/actions/workflows/e2e.yml/badge.svg?branch=main)](https://github.com/PaoloAlbano/Pipol/actions/workflows/e2e.yml)
[![Coverage](https://codecov.io/gh/PaoloAlbano/Pipol/branch/main/graph/badge.svg)](https://codecov.io/gh/PaoloAlbano/Pipol)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE.md)

</div>

**Pipol** ([pipol.dev](https://pipol.dev)) is a fully peer-to-peer group chat and video call Progressive Web App (PWA). No backend, no central server — all data stays on your device.

## Features

- **Group chat** — persistent, encrypted message history via Hypercore; threads, reactions, edits, **pinned messages** (anybody can pin a message for the whole channel, listed at the top) and **drafts** (what you typed and did not send stays there for each channel, on this device)
- **Video calls** — WebRTC mesh with mute, camera toggle (the others see your avatar), screen sharing, a highlight on whoever is speaking, and Picture-in-Picture of the whole call
- **Layouts** — adaptive grid and spotlight view that fit any screen, phones included; spotlight switches on by itself when somebody shares their screen
- **Video quality** — 480p, 720p, 1080p, or **Max** (up to 4K at 60 fps on direct connections), see [Video calls](#video-calls)
- **Calls that survive a change of network** — the connection restarts, or is made again, by itself when a device moves from Wi-Fi to 4G or drops; every tile says *Connecting…*, *Reconnecting…* or *Weak connection* when it is not fine
- **E2E encrypted by design** — all traffic is encrypted end-to-end; no server can read your messages, not even the relay when it has to forward them
- **Signed messages** — messages, edits, deletions, reactions and pins are signed with the author's key: nobody can write as, or change the messages of, another member ([details](docs/security.md))
- **Installable PWA** — works offline, installable on desktop and mobile
- **No account required** — identity is a local cryptographic keypair

## Video calls

Everybody in a call connects to everybody else (a full mesh): there is no media server. Camera and microphone controls, screen sharing and the layout switch are in the call bar; on a phone, the microphone and camera buttons are under the video.

**How many people.** There is no fixed limit on a call (the relay allows up to 100 people in a room). What limits it is the mesh: each person has one connection, and one encoding of their picture, per other person. Since each picture is sent no bigger than it is shown and is paused for whoever does not see it (see *Sending what is shown* below), most of them are light thumbnails or not sent at all, while the voice always flows. As a rough guide:

| People | What to expect |
|--------|----------------|
| up to 4 | Fine everywhere, also at 1080p |
| 5–8 | Fine on recent computers; phones may run warm |
| 9–12 | Possible with the strip layout (the big tile and a few thumbnails, the rest paused); it depends on the devices and the upload |
| more | Not practical without a media server (SFU) |

Max is meant for calls of 3–4 people at most. Every connection through a TURN relay also uses the bandwidth of that server.

**Video quality** (Settings → Video quality, it can be changed during a call):

| Profile | Camera | What is sent |
|---------|--------|--------------|
| 480p | 640×480, about 20 fps | the browser decides |
| 720p | 1280×720, about 20 fps | the browser decides |
| 1080p (default) | 1920×1080, about 20 fps | the browser decides |
| Max | the biggest picture the camera has, up to 4K, at 60 fps | up to 60 fps on a **direct** connection, and a shared screen up to 2K; through a TURN relay that connection goes down to 1080p, the camera at 25 fps |

Max encodes the video once per direct connection, so it needs a powerful device when several people are in the call.

**Data usage** (Settings → Data usage in calls, it can be changed during a call):

| Setting | What is sent |
|---------|--------------|
| Auto (default) | Saver when the browser reports that you want to save data (the system's data saver is on) or that the connection is very slow, Normal otherwise. Chromium browsers report it; elsewhere Auto is Normal |
| Saver | Whatever the video quality: the camera at about 360p, 15 fps and 250 kbps, the voice at 24 kbps, a shared screen at 5 fps and 1.2 Mbps (enough for text to stay sharp). About a tenth of what a browser sends by default, per person in the call |
| Normal | What the video quality allows |

**Sending what is shown.** Everybody tells each other person how big they show that person's camera and screen, and each connection sends no more than that: a camera seen as a thumbnail is sent small and light (down to 180p at 15 fps), and goes back to full quality as soon as it is put in the big place. A picture that is not shown at all (in the "+N" of the strip, or while the page is hidden with no Picture-in-Picture window) is paused for that person, and comes back when it is shown again. In a call of three or more this saves most of the upload and of the work of encoding. A version of the app that does not tell is sent the full picture, as before.

A shared screen is sent at up to 1080p and 30 fps, and up to 2K (2560×1440) with Max on a direct connection. While you share a screen, it comes first: the browser keeps its text sharp rather than its motion smooth, and your camera, which the others see as a thumbnail next to it, goes down to about 360p and 400 kbps so the screen gets the bandwidth.

**Starting a call.** *Start call* (and *Join*, when somebody else started one) first asks what to start with: the microphone and the camera, each on or off, remembered for the next time. What is left off is not asked of the browser, so a call with the camera off is an audio call, and the others see your avatar. During the call, the camera and microphone buttons turn on what you left off.

**Raise hand and reactions.** The hand button puts a ✋ on your tile for everybody until you lower it (or leave the call); the reaction button sends a 👍 👏 ❤️ 😂 😮 or 🎉 that rises on your tile for a few seconds.

**Keyboard shortcuts** (in a call, not while typing in a text field, and never with Ctrl, Cmd or Alt, so the browser's own keys are left alone):

| Key | What it does |
|-----|--------------|
| `M` | Mute or unmute the microphone |
| `V` | Turn the camera off or on |
| `H` | Raise or lower your hand |
| Hold `Space` | Push-to-talk: while muted, the microphone is open as long as you hold the key |

They work in the Picture-in-Picture window too. The buttons show their key when you hover them.

**No camera or microphone.** A computer without a camera (unplugged, in use by another app) or without a microphone can still join: it joins with what it has, down to just watching and listening, and the others see an avatar for it. The buttons it cannot use are disabled, and a message says what is missing.

**Screen on.** The screen stays on during a call, so a phone does not lock itself and drop the camera (in browsers that support the Screen Wake Lock; it is taken again if you leave the page and come back).

**Network changes and dropped connections.** If the connection to somebody drops or the device changes network, the call restarts its connection on its own (a few tries, a few seconds apart) instead of ending. If it cannot be kept, or never connects, the call connects to that person again, waiting a little longer after each failure (2 s, 4 s, … up to 30 s), for as long as they are in the call. A picture that freezes while the connection still looks fine is treated the same way: the connection is restarted, and made again if that does not help. If your connection to the relay drops for a few seconds, the others are not told you left, so a call carries on meanwhile. Closing or reloading the page is leaving: the others are told at once, and after a reload you see the call in progress and can join it again. A connection that ended up going through a TURN relay looks for a direct path again now and then (after 15 s, 1 min, 3 min, then every 5 min) without interrupting the call, and stops once it is direct: the first path that works is the one used, so a direct path that was slow to be found, or a network that changed, can win the next time. "Always relay" turns this off.

**What you see.** Everybody in the call has a tile from the moment they join: *Connecting…* while their picture has not arrived, *Reconnecting…* while a connection that worked is being recovered, and a *Weak connection* badge when the round trip is slow or many packets are lost.

**Picture-in-Picture.** The button in the call bar opens a small window with the whole call and the mute, camera and end-call buttons. It opens by itself when you switch to another tab. Browsers without Document Picture-in-Picture show only one video in a standard Picture-in-Picture window.

**Where the video passes.** Turn on *Show network stats overlay* in Settings to see, on each tile, whether the video goes `direct · same network`, `direct · internet` or `via TURN`, the data sent and received per second, the video codec in use (`VP8`, or `↑VP8 ↓AV1` when the two ways differ) and *data saver* when you send in the saver mode. Each picture, the camera and a shared screen alike, also shows its own size, frame rate and data per second (`1920×1080 · 5 fps · 150KB/s`); a thumbnail shows only that.

### Browser requirements

- A recent Chromium-based browser (Chrome or Edge) gives the full experience. Document Picture-in-Picture needs Chrome or Edge 116 or later.
- Camera, microphone and storage need HTTPS or `localhost`.
- Screen sharing is not available in most mobile browsers.

## Architecture

```
User A (browser)                                        User B (browser)
────────────────                                        ────────────────
  WebSocket ──────────────▶  relay (/signal)  ◀──────────────  WebSocket
  [join the room; offers, answers and ICE candidates, all sealed]
        │                                                          │
  RTCPeerConnection ◀──── DataChannel: chat, history, files ────▶ RTCPeerConnection
                    ◀──── audio and video (calls) ──────────────▶
        │                                                          │
  Local history (IndexedDB, encrypted)                    Local history (IndexedDB, encrypted)
```

The relay is a small server that introduces the peers to each other. Once two browsers are connected, chat and calls go straight between them. If a direct connection cannot be made, chat falls back to the relay and calls can go through a TURN server; both only see data that is already end-to-end encrypted. Nothing is stored on a server.

| Layer | Technology | Role |
|-------|-----------|------|
| Signaling | **WebSocket relay** (`/signal`) | Rooms: peers join with the same room name and exchange WebRTC offers, answers and ICE candidates. A connection that drops is given a few seconds to come back before the others are told the peer left |
| Chat and files | **WebRTC DataChannel** | Messages, edits, reactions, pins, history sync and file transfer, directly between browsers |
| Chat fallback | **Relay** (`relay-data`) | Used only for a peer whose DataChannel cannot open (symmetric NAT, mobile networks) |
| Relay encryption | **NaCl secretbox** | Everything sent through the relay is sealed with a key the relay does not know ([details](docs/relay.md#what-the-relay-can-see)) |
| Authenticity | **Ed25519 signatures** | Every message, edit, deletion, reaction and pin is signed by its author ([details](docs/security.md)) |
| Local history | **IndexedDB** | Messages are kept in the browser, encrypted with a key derived from your identity |
| Calls | **WebRTC** (`RTCPeerConnection`) | Full mesh: media never touches a server, except a TURN relay as a last resort |

### Room code

A workspace has a secret that the members share. A quick room has only its room code, which the relay never sees: it gets a hash of it as the room name, and the key that seals the traffic is derived from the code.

### Message flow

1. When two peers connect they exchange a hello and the messages each of them has.
2. New messages are signed, sent on the DataChannel (or through the relay when there is no DataChannel) and saved locally.
3. Everyone checks the signature, drops what is not valid and merges the messages by time.

### Calls

1. Starting a call tells the others in the room; whoever joins sends an offer to each person already in it.
2. Offers, answers and candidates travel through the relay, sealed; then the media goes directly, or through TURN.
3. If a connection drops, ICE is restarted; if that does not help, or the picture freezes while the connection looks fine, the connection is made again.

## Getting started

```bash
pnpm install
pnpm run dev 
```

Open `http://localhost:5173` in two browser tabs, on two devices on the same network, or anywhere with internet access (Hyperswarm uses public DHT relay nodes for NAT traversal).

### Production build

```bash
pnpm run build
pnpm run preview
```

### Everything in Docker

```bash
docker build -t pipol-web .
docker build -t pipol-relay relay
docker build -t pipol-auth auth
```

Runs the whole app as three images (the web app, the relay and the auth server). See [Running everything with Docker](docs/docker.md) for how to start them, the configuration, capacity and the stress test.

## TURN server (calls behind strict NATs and firewalls)

Direct connections work on most networks. Behind symmetric NATs, mobile carriers or strict firewalls a TURN server relays the traffic; it only sees packets that are already end-to-end encrypted, though it does see IP addresses. TURN is used for **video calls only**, and only as a last resort. When chat cannot connect directly it goes through the relay server, also end-to-end encrypted: see [What the relay can see](docs/relay.md#what-the-relay-can-see).

Everyone can choose their own TURN (user setting, then the workspace, then the app default served by the relay's `GET /ice`), and it can be switched off per user (Settings), per app build (`VITE_TURN_DISABLED=true`) or on the relay (`ICE_DISABLED=true`). The relay works with Cloudflare Realtime TURN, coturn, any TURN with a fixed login, and services such as Metered or Xirsys, and protects `/ice` with an origin allow-list, a rate limit, optional Cloudflare Turnstile and, with Cloudflare, a usage guard.

- [Relay server](docs/relay.md): every environment variable, how to configure each TURN provider, verify it and disable it.
- [TURN and calls](docs/turn.md): how the app uses STUN/TURN, settings, build variables, diagnostics, security model.
- Hardened coturn example: [`relay/turnserver.example.conf`](relay/turnserver.example.conf).

## Running in a closed network

The goal is to run everything on a private network with no calls to third parties. It is not fully supported yet: a few outgoing requests are still built in (public STUN, emoji images). See [Closed networks](docs/closed-network.md) for what to set and what is still pending.

## Development

```bash
make install       # install dependencies
make dev           # start dev server
make test          # run tests once
make test-watch    # watch mode
make coverage      # test coverage report
make e2e           # browser tests with Playwright (two or more real browsers, fake camera)
make e2e-browsers  # the same tests in WebKit (Safari's engine) and Firefox; first: pnpm exec playwright install webkit firefox
make lint          # ESLint
make format        # Prettier
```

Releases and versions (one version for the app, the relay and the auth server, made by itself from the commit messages; release notes and Docker images): [Releases](docs/releasing.md).

## Known limitations

| Area | Limitation | Potential improvement |
|------|-----------|----------------------|
| **Browser P2P** | Browsers cannot open raw UDP or TCP connections, so peers find each other through a relay server (WebSocket) that you have to run or use. Data is still E2E encrypted; the relay only introduces peers and forwards sealed data. | Chat and calls already go straight between browsers once connected; the relay is only needed to start. |
| **Multi-writer convergence** | Messages are merged by timestamp — concurrent writes with identical timestamps may appear in non-deterministic order. | Integrate [Autobase v6](https://github.com/holepunchto/autobase) for true causal-order convergence. |
| **Group video (large rooms)** | WebRTC mesh means N×(N-1)/2 connections, and each person encodes their picture once per other person. Pictures are sent only as big as they are shown and paused when nobody sees them, which keeps calls of about 8 people workable (see [How many people](#video-calls)); beyond about 12 the connections themselves are too many. | Integrate a Selective Forwarding Unit (SFU) such as [LiveKit](https://livekit.io). |
| **TURN is optional** | Without a configured TURN server only public STUN is used and connections behind symmetric NATs may fail. | See [TURN server](#turn-server-calls-behind-strict-nats-and-firewalls). |
| **OPFS availability** | OPFS requires HTTPS or localhost and is not available in all browsers. Falls back to RAM with a console warning. | Show a persistent UI warning if persistence is unavailable. |
| **Key storage** | Identity keypair is stored in `localStorage`. | Encrypt with a user passphrase via Web Crypto (`SubtleCrypto` + AES-GCM). |
