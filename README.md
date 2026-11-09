# WebRTC Voice + Text Calling

## Setup

You need Git and Node.js (which includes npm) installed.

If you already have a local clone, update it and install the server dependencies:

```sh
git pull
cd server
npm install
```

`npm install` uses `server/package-lock.json` to install the same dependency versions.

If you have not cloned the repository yet, clone it first:

```sh
git clone https://github.com/anum5210/webrtc-project.git
cd webrtc-project
cd server
npm install
```

## Phase 3: WebSocket signaling server

The signaling server lets two clients in the same room exchange WebRTC
connection setup messages. It listens on port `8081` by default and supports
these JSON messages:

- Send `{"type":"join","room":"abc123"}` to join a room. The server replies
  with `joined` and the current peer count, or `full` if two clients are
  already in the room. When another client joins, existing room members
  receive `peer-joined`.
- Send `offer` or `answer` messages with an `sdp` string, a `candidate`
  message with a candidate object, or `{"type":"hangup"}` to end a call. The
  server relays these to the other client in the room.
- Send `{"type":"leave"}` to leave. The other client receives `peer-left`.
  Disconnecting also removes the client from its room and notifies its peer.
- Invalid JSON, malformed messages, and unsupported message types receive an
  `error` response.

The server implementation is in `server/signaling.js`. To test Phase 3, run
the automated WebSocket tests from the `server` directory:

```sh
npm test
```

The tests verify room capacity, `peer-joined`/`peer-left` notifications,
offer/answer/candidate/hangup relaying, and that invalid JSON returns an error
without disconnecting the client.

## Run the signaling server

From the `server` directory, start the WebSocket signaling server:

```sh
npm start
```

The server listens on port `8081` by default (8080 is often taken by other
software, such as Oracle Database). Set the `PORT` environment
variable to use a different port.

## Phase 4: Client UI and microphone access

The browser client is in `client/`. It lets you enter a room ID, join the
room through the signaling server, and check that your microphone works.

| File | Purpose |
| --- | --- |
| `client/index.html` | Page layout: room input, Join/Leave, Start Call, Mute, status and connection-type badges, chat box, stats panel, event log |
| `client/style.css` | Styles (light and dark mode) |
| `client/js/main.js` | UI wiring: join/leave flow, mute, status updates |
| `client/js/signaling.js` | `SignalingClient`, a WebSocket wrapper that emits one event per server message type |
| `client/js/webrtc.js` | Microphone capture with `getUserMedia` and the live mic level meter |
| `client/js/config.js` | Signaling URL and audio constraints |

What works in this phase:

- **Join** asks for microphone permission (echo cancellation and noise
  suppression on), connects to the signaling server, and joins the room.
  The level meter moves when you speak.
- The status badge and room info show whether you are waiting for a peer or
  the peer is in the room. They update on `joined`, `peer-joined`,
  `peer-left`, `full`, and when the server disconnects.
- **Mute** turns the local audio track off and on. The meter drops to zero
  while muted.
- **Leave** sends `leave`, stops the microphone, and resets the UI.
- If the room already has two peers, the client shows "Room is full" and
  releases the microphone.
- The dice button fills in a random room ID. Once you have joined, **Copy
  invite link** copies a URL with `?room=<id>`, and opening that URL fills in
  the room ID automatically.

Chat, the connection-type badge, and the stats panel are shown but stay
inactive until later phases. Start Call works from Phase 5.

### Run the client

`getUserMedia` only works on HTTPS or `localhost`, and the client uses ES
modules, so you must serve the `client` folder over HTTP. Opening
`index.html` directly from disk will not work.

1. Start the signaling server in one terminal:

   ```sh
   cd server
   npm start
   ```

2. Serve the client from the repository root in a second terminal:

   ```sh
   npx http-server client -p 3000 -c-1
   ```

   Any static file server works, for example
   `python -m http.server 3000 --directory client`.

3. Open `http://localhost:3000`. Use `localhost`, not `127.0.0.1` or a LAN
   IP, so the browser allows microphone access.

The client connects to `ws://<page host>:8081` by default. To use a different
signaling server, add `?signal=ws://host:port` to the page URL.

### Test Phase 4

1. Open `http://localhost:3000` in two tabs.
2. In the first tab, enter `abc123`, press **Join**, and allow the
   microphone. The meter should move when you speak and the status should
   say "Waiting for peer".
3. Join `abc123` in the second tab. Both tabs should now say "Peer in room".
4. Press **Mute** and check that the meter drops to zero and the label says
   "Muted".
5. Open a third tab and join `abc123`. It should show "Room is full".
6. Press **Leave** in one tab. The other tab should go back to "Waiting for
   peer".
7. Stop the signaling server. Joined tabs should show "Disconnected from
   server".

## Phase 5: Peer connection and SDP offer/answer

Two browsers in the same room can now make a voice call. Audio flows directly
between the browsers over WebRTC; the signaling server only relays the setup
messages.

| File | What it does in this phase |
| --- | --- |
| `client/js/webrtc.js` | `CallSession` wraps one `RTCPeerConnection`: adds the mic track, creates the offer or answer, queues ICE candidates, and reports connection state |
| `client/js/main.js` | Start/End Call button, answers incoming offers, plays remote audio, maps connection states to the status badge |
| `client/js/config.js` | `ICE_SERVERS`: Google's public STUN server for now; replaced by our coturn server in a later phase |
| `server/signaling.js` | Also relays `hangup` |

How a call is set up:

1. When both peers are in the room, either one presses **Start Call**. That
   peer is the caller: it creates an `RTCPeerConnection`, adds its mic track,
   creates an SDP offer, and sends `{"type":"offer","sdp":"..."}`.
2. The other peer answers automatically: it sets the offer as its remote
   description, creates an answer, and sends `{"type":"answer","sdp":"..."}`.
3. Both peers send each ICE candidate they find as a `candidate` message and
   add the candidates they receive. Candidates that arrive before the remote
   description is set are queued and added afterwards.
4. When `connectionState` becomes `connected`, the status shows "In call",
   the remote audio plays through `<audio id="remoteAudio" autoplay>`, and the
   peer's avatar glows when they speak.

Other behaviour:

- **End Call** closes the connection and sends `hangup`, so the other peer
  ends the call immediately. Leaving the room or the peer leaving also ends
  the call.
- If both peers press Start Call at the same time (glare), the peer that
  joined the room first drops its own offer and answers the other one, so the
  call still connects.
- If the connection fails, the status shows "Call failed" and the call can
  be started again.

Only SDP and ICE candidates go through the server. The server needs `sdp` as a
string, so the client sends `offer.sdp`, not the whole offer object.

### Test Phase 5

1. Start the signaling server and the client as described in
   [Run the client](#run-the-client).
2. Open `http://localhost:3000` in two tabs and join the same room in both.
3. Press **Start Call** in one tab. Both tabs should show "In call" within a
   few seconds, and the event log shows the connection states.
4. Speak into the mic. Because both tabs are on the same machine you will
   hear yourself through the other tab, and the Peer avatar glows. Use
   headphones to avoid feedback. (A second device can't join yet: browsers
   only allow the microphone on `localhost` or HTTPS, and a LAN address over
   plain HTTP is neither. Cross-device testing comes with the HTTPS setup in
   a later phase.)
5. Press **Mute** in one tab and check that the other tab's Peer avatar stops
   glowing.
6. Press **End Call**. Both tabs should go back to "Peer in room".
7. Start a call again, then press **Leave** in one tab. The other tab should
   end the call and show "Waiting for peer".

To debug a call in Chrome, open `chrome://webrtc-internals` in another tab.
It shows the SDP, the ICE candidates, and the connection state of each peer
connection.


## Phase 6: ICE candidates, STUN and cross-network testing

**Goal:** make calls work between different networks and show where they stop
working. Two tabs on one computer always connect, because both sit on the
same network. Two devices on different networks have to find a path through
their routers (NAT), and that is what ICE and STUN do.

### How ICE and STUN fit together

Each browser gathers candidates, which are possible addresses where it could
receive audio. Both sides send their candidates to each other through the
signaling server, then try the pairs until one works.

| Candidate type | Where it comes from | Meaning |
| --- | --- | --- |
| `host` | The device's own network interface | Works on the same machine or LAN only |
| `srflx` | A STUN server | The public address the STUN server saw (server reflexive). Lets two peers behind ordinary NATs connect directly |
| `prflx` | The other peer, during connectivity checks | An address learned from the peer's connectivity checks instead of through signaling (peer reflexive). It can be a NAT mapping, but it also appears on a LAN when a candidate arrives late, so it does not prove STUN was needed |
| `relay` | A TURN server | The media is relayed through the server. Not used until the TURN phase |

STUN only tells a device its own public address. It never carries audio. If a
NAT gives a different public port for every destination (a symmetric NAT,
also common behind carrier-grade NAT on mobile networks), the address STUN
found is useless to the other peer, and the call fails. That is the reason
the project needs TURN in a later phase.

### What changed in Phase 6

| File | Change |
| --- | --- |
| `client/js/webrtc.js` | Logs every local and remote candidate by type, counts them, logs `iceGatheringState` and `iceConnectionState` with timings, logs `onicecandidateerror`, queues remote candidates until `setRemoteDescription` has run, reads the selected candidate pair once connected, and explains why ICE failed. Ends a call that is not connected after 30 seconds |
| `client/js/stats.js` | New: `parseCandidate`, `getSelectedPair` (reads `getStats()`), `connectionKind` |
| `client/js/main.js` | Shows the connection type in the **Connection** badge, adds ICE diagnostics to the event log, resets the badge when a call ends |
| `client/js/config.js` | The signaling URL defaults to the page's own host and port (so it works through an HTTPS tunnel); adds a second Google STUN server |
| `server/signaling.js` | Signaling logic is unchanged. It also serves the `client/` folder on the same port, so one tunnel carries both the page and the WebSocket, and pings every client every 25 seconds so tunnels do not close idle connections |

### What you see while a call connects

Open the browser console (F12, Console tab) on the device that presses Start
Call. The event log on the page shows the summaries, and the console also
shows every candidate (lines marked *console only*):

```text
ICE servers: stun:stun.l.google.com:19302, stun:stun1.l.google.com:19302
local ICE candidate: host udp 6c1d0e2a-....local:54321          (console only)
local ICE candidate: srflx udp 203.0.113.7:54321                (console only)
ICE gathering state: gathering (+4 ms)
ICE gathering state: complete (+310 ms)
Local candidates: host 1, srflx 1, relay 0
remote ICE candidate: srflx udp 198.51.100.20:61234             (console only)
ICE connection state: checking (+420 ms)
ICE connection state: connected (+1180 ms)
Connected +1185 ms after the call started
Candidates seen: local (host 1, srflx 1, relay 0); remote (host 1, srflx 1, relay 0)
Selected path: srflx 203.0.113.7:54321 ↔ srflx 198.51.100.20:61234 (udp, RTT 62 ms) → STUN (srflx)
```

Notes:

- `host` addresses usually appear as random names ending in `.local`.
  Browsers hide the real LAN address with mDNS for privacy. This is normal.
- The **Connection** badge shows the type of the path the call actually uses:
  Direct (host), Direct (prflx), STUN (srflx) or TURN (relay). The two peers
  can show different badges for the same call, because each one reports its
  own side of the selected pair. Hover over it to see both endpoints.
- A message such as `ICE server error 701 ...` means one STUN request got no
  answer. If the call still connects it can be ignored (it often refers to an
  IPv6 address).

### Run it on one computer (quick check)

```sh
cd server
npm install        # first time only
npm start
```

Open `http://localhost:8081` in two tabs, join the same room, and press
**Start Call**. The badge shows Direct (host) because both tabs are on the
same machine. This confirms the code works, but it does not test STUN.

### Test across two networks

To test STUN you need two devices on different networks, for example a
laptop on home Wi-Fi and a second laptop or a phone on a mobile hotspot or
mobile data. The microphone only works on HTTPS or `localhost`, and the other
network cannot reach your `localhost`, so you expose the server through an
HTTPS tunnel. The tunnel only carries the web page and the signaling
messages. The audio still travels directly between the devices.

1. Start the server on device A (the laptop on home Wi-Fi):

   ```sh
   cd server
   npm start
   ```

2. In a second terminal on device A, start a tunnel to port 8081. Use one of
   these:

   - Cloudflare Tunnel (no account needed):

     ```sh
     # install once: Windows  winget install --id Cloudflare.cloudflared
     #               macOS    brew install cloudflared
     cloudflared tunnel --url http://localhost:8081
     ```

   - ngrok (free account and auth token needed):

     ```sh
     ngrok http 8081
     ```

   The tunnel prints an address like `https://random-words.trycloudflare.com`.
   It changes every time you restart the tunnel.

3. On device A, open the `https://...` tunnel address (or
   `http://localhost:8081`), enter a room ID such as `abc123`, press **Join**,
   and allow the microphone. Open the browser console (F12).
4. On device B (on the other network), open the same `https://...` address,
   join the same room, and allow the microphone.
5. On device A press **Start Call**. Wait up to about 30 seconds: a failing
   call is only declared failed after the browser has tried every candidate
   pair.
6. Use headphones on both devices to avoid feedback. Speak on each side and
   check the other side hears you.
7. Record the result in `docs/phase6-test-log.md` (candidate counts, the
   `Selected path` line, and whether it connected).

Make sure the two devices really are on different networks. If both are on
the same Wi-Fi they connect with host candidates and you learn nothing about
STUN.

### Check with webrtc-internals

Open `chrome://webrtc-internals` (Edge: `edge://webrtc-internals`) in a
separate tab of the same browser before you press Start Call, on the device
you are testing from. Each browser only shows its own connections.

- Expand the peer connection. The event log lists `icegatheringstatechange`,
  `iceconnectionstatechange` and every `icecandidate` with its type.
- The ICE candidate grid shows every candidate pair that was tried (local and
  remote address and type) and its state: succeeded or failed. The nominated
  pair is the one carrying the audio.
- The statistics graphs show the live candidate-pair and audio statistics
  (round-trip time, bytes sent and received, packets lost).
- **Create dump** saves everything as a file you can attach to the report.

### Reading the result

| What you see | What it means |
| --- | --- |
| Badge **Direct (host)** | Both peers are on the same network or machine. Not a STUN test |
| Badge **STUN (srflx)** | The call connected through NAT using STUN. STUN works for this pair of networks |
| Badge **Direct (prflx)** | A direct path where one address was learned during connectivity checks. Check the other device's badge and the `Candidates seen` line: if the peers are on different networks this is still NAT traversal, on one network it is not |
| Badge **Connection: checking…** | The call has started and ICE is still trying candidate pairs. The path type is only known once the call connects |
| Badge **Connection: no path found** | ICE tried every candidate pair and none worked, so the call never had a path. Read the `ICE failed` line in the event log |
| `Local candidates: host 1, srflx 0` and a warning | No srflx candidate: the STUN server was unreachable (UDP is blocked on that network, for example some campus or office networks) |
| `ICE failed ... Both sides found public (srflx) addresses but the direct path still failed` | STUN worked but the NATs did not allow a direct path (symmetric or carrier-grade NAT). TURN is needed. This is the result that justifies the TURN phase |
| `ICE failed ... No candidates arrived from the peer` | A signaling problem: the peer's candidates never reached this device |
| `Call setup timed out after 30 s ... The peer never answered` | The offer reached no one, or the peer's page stopped responding. The call is ended after 30 seconds instead of staying on "Starting call…" |
| Status **Call failed** | `connectionState` reached `failed`; the event log has the reason |

Expect some network pairs (strict NATs, symmetric NAT, some mobile carriers)
to fail on STUN alone. Do not treat that as a bug: keep the log lines and the
webrtc-internals dump for the report.

### Troubleshooting

- **"Signaling server unreachable" on device B:** the tunnel is not running,
  or it points at the wrong port. It must point at the port the server prints
  (8081 by default). Restarting the tunnel gives a new address, so open the
  new one on both devices.
- **Port already in use:** choose another port and point the tunnel at it.
  PowerShell: `$env:PORT=8082; npm start`. macOS/Linux: `PORT=8082 npm start`.
- **Windows firewall prompt when the server starts:** allow Node.js on private
  networks.
- **No sound on a phone:** some mobile browsers block autoplay. The event log
  shows `Remote audio blocked`. Tap the page and press Start/End Call again.
- **Start Call is greyed out after waiting in the room:** tunnels close
  WebSockets that carry no traffic (Cloudflare quick tunnels after about 100
  seconds), and the server then tells the other device its peer left. The
  server pings every client every 25 seconds to keep the connection open, and
  drops a client that stops answering (for example a phone whose screen
  locked) within about 50 seconds. If it still happens, the device was
  disconnected: press **Join** again on it.
- **Mic permission blocked:** the page must be opened over the `https://`
  tunnel address or `http://localhost`, never a plain `http://` LAN address.
- **The Connection badge does not change:** the client finds the badge by its
  "Connection:" text. If you changed that text in `index.html`, restore it.

Only the server and client from this repo are needed; the old
`npx http-server client -p 3000` flow still works if you want it.

### Run the automated tests

The signaling tests run from the `server` directory:

```sh
npm test
```

## Phase 7: Call controls and connection-state handling

Phase 7 completes the call controls and records the call setup time, the
first metric for the evaluation.

| Control | What it does |
| --- | --- |
| **Start Call / End Call** | Starts a call when the peer is in the room. End Call closes the peer connection, sends `hangup` so the peer ends at once, and resets the call UI. The microphone stays on while you are in the room, so the next call can start straight away; **Leave** releases it |
| **Mute / Unmute** | Turns the local audio track off and on (`track.enabled`). Works before and during a call; the peer's avatar stops glowing when you are muted |
| **Leave** | Leaves the room. A call in progress ends on both sides |

### Status text

The status badge shows every `RTCPeerConnection.connectionState` as text:

| `connectionState` | Status badge |
| --- | --- |
| `new` | Starting call… |
| `connecting` | Connecting call… |
| `connected` | In call |
| `disconnected` | Connection interrupted |
| `failed` | Call failed |
| `closed` | Call ended |

While connected, the Peer tile shows the call duration, for example
`In call · 01:23`. When the call ends, the event log records
`Call duration: 01:23`.

### Call setup time

The setup time is measured with `performance.now()`:

- **Caller:** from just before `createOffer()` until `connectionState`
  first becomes `connected`.
- **Callee:** from the moment the offer arrives until `connected`.

The callee's time is shorter because it does not include the offer's trip
through the signaling server. Both values are shown in the **Setup time**
tile in Call stats (hover for which role was measured) and logged as, for
example, `Call setup time: 240 ms (caller, from offer created to connected)`.
The last value stays on screen after the call ends so you can record it. A
reconnect later in the same call does not change it.

### Test Phase 7

1. Start the server (`npm start` in `server`) and open
   `http://localhost:8081` in two tabs. Join the same room in both.
2. Press **Start Call** in one tab. The Setup time tile shows
   `measuring…`, then a value in ms in both tabs. The caller's value is
   larger.
3. Check that the Peer tile counts up: `In call · 00:01`, `00:02`, …
4. Press **Mute** and **Unmute** during the call.
5. Press **End Call** in the other tab. Both tabs return to "Peer in room",
   the log shows `Call duration`, and the setup time stays visible.
6. Start a call from the other tab. The roles swap: the tab that pressed
   Start Call is now the caller.
7. During a call, press **Leave** in one tab. The other tab logs
   `Call ended: peer left`.

For the report, repeat step 2 several times on each network setup (same
machine, same LAN, across networks once TURN works) and record the caller's
setup time each time.

## Phase 8: Text chat over a DataChannel

During a call the two peers can send text messages. The messages travel over
an `RTCDataChannel` on the same peer connection as the audio, so they go
directly between the browsers (or through the TURN relay later) and are
encrypted with DTLS like the media. The signaling server never sees them.

| File | Change |
| --- | --- |
| `client/js/webrtc.js` | `CallSession` creates the chat channel, sends and parses chat messages, and runs the ping/pong latency measurement |
| `client/js/main.js` | Enables the chat box while the channel is open, shows messages with timestamps, shows the channel state and latency |
| `client/index.html`, `client/style.css` | Chat state badge in the Chat card header and message bubbles |

### How the channel is set up

The channel must exist **before** `createOffer()`. Otherwise the SDP offer has
no data section (`m=application ... webrtc-datachannel`) and the channel can
never open. `CallSession` creates it in its constructor, which runs before the
caller's offer and before the callee's answer:

```js
pc.createDataChannel('chat', { negotiated: true, id: 0, ordered: true });
```

Both peers create the same **pre-negotiated** channel (`negotiated: true`,
`id: 0`) instead of the caller creating it and the callee waiting for
`ondatachannel`. The result is the same single, ordered, reliable channel, but:

- If both peers press Start Call at once (glare), there is still exactly one
  channel. With the `ondatachannel` pattern each peer could end up with its
  own channel.
- The callee does not depend on an extra event to get the channel.

### Messages

Every message on the channel is JSON with a `type`:

| Message | Sent when | Purpose |
| --- | --- | --- |
| `{"type":"chat","text":"hi","ts":1760000000000}` | You press Send | A chat message. `ts` is the sender's `Date.now()`, shown as the message time |
| `{"type":"ping","t":12345.6}` | Every 2 seconds while the channel is open | Latency probe. `t` is the sender's `performance.now()` |
| `{"type":"pong","t":12345.6}` | On receiving a ping | Echoes `t` back, so the sender computes the round-trip time with its own clock |

Received text is always inserted with `textContent`, so HTML in a message is
shown as text and never runs. Messages that are not valid JSON or have an
unknown type are ignored. The input allows up to 1000 characters.

### What you see

- The **Chat** card header shows the channel state: `Not connected`,
  `Connecting…` while the call connects, then `Open · 12 ms`. The number is
  the latest ping/pong round-trip time over the DataChannel (application-level
  latency, which includes SCTP and JavaScript overhead on top of the network
  RTT).
- The input and Send button are enabled only while the channel is `open`.
- Your messages appear on the right, the peer's on the left, each with the
  sender and time (`You · 9:41:07 PM`, `Peer · 9:41:09 PM`).
- `Chat connected` and `Chat closed` notices mark the start and end of each
  call. The history stays on screen after a call ends.
- The event log records `Chat channel open` and `Chat channel closed`.

### Test Phase 8

1. Start the server and open `http://localhost:8081` in two tabs. Join the
   same room in both. The chat box is disabled and the header says
   `Not connected`.
2. Press **Start Call**. When the call connects, the header changes to
   `Open · … ms` in both tabs and the chat box is enabled.
3. Send a message from each tab. It appears on the right in the sender's tab
   and on the left in the other tab, with a timestamp.
4. Send a message containing HTML, for example `<b>bold</b>`. It is shown as
   plain text.
5. Press **End Call**. Both tabs show `Chat closed`, the chat box is disabled
   again, and the earlier messages stay visible.
6. Press **Start Call** in both tabs at the same moment. The call and chat
   still work, and each message arrives once.

In `chrome://webrtc-internals` the data channel appears under the peer
connection, with `messagesSent`/`messagesReceived` and `bytesSent`/
`bytesReceived` statistics.

## Phase 9: Your own STUN and TURN server (coturn)

**Goal:** run our own STUN + TURN server on a machine with a public IP, and
prove with an independent tool that it works. Phase 6 showed that STUN alone
fails for some pairs of networks. TURN fixes that by relaying the media
through a server that both peers can reach.

The app does not use this server yet. In Phase 10 the server's address and
credentials go into `client/js/config.js`. Doing Phase 9 first means that if
something is wrong later, you already know the server itself is fine.

### What STUN and TURN do here

| Server | What it does | Carries audio? |
| --- | --- | --- |
| STUN | Tells a device its public address and port (the `srflx` candidate) | No |
| TURN | Gives a device a public relay address on the server (the `relay` candidate). The peer sends audio to that address and the server forwards it | Yes, all of it |

To get a relay address a client logs in with a username and password and asks
for an allocation. The server then opens a UDP port from its relay range
(49152-65535 here) for that client. That is why the whole range has to be open
in the firewall, and why the server needs a public IP.

### What was added in Phase 9

| File | Purpose |
| --- | --- |
| `coturn/turnserver.conf` | The coturn configuration, as a template with placeholders for the public IP, realm, username and password |
| `coturn/setup-coturn.sh` | Installs coturn on Ubuntu, fills in the template, opens the ufw ports and starts the service |
| `docs/phase9-test-log.md` | A table to record the server details and test results for the report |
| `client/js/config.js` | Comment only: shows the entries Phase 10 will add. The app's behavior has not changed |
| `.gitignore`, `.gitattributes` | Keep generated configs, keys and passwords out of Git, and keep Linux line endings on the shell script |

The committed `turnserver.conf` never contains real values. The script writes
the real configuration to `/etc/turnserver.conf` on the server only.

### Configuration explained

| Setting | Meaning |
| --- | --- |
| `listening-port=3478` | The standard STUN/TURN port, on UDP and TCP |
| `external-ip` | The public address handed out in relay candidates. On cloud servers the network card only has a private address, so this is written as `PUBLIC/PRIVATE`; the script detects both |
| `realm`, `fingerprint`, `lt-cred-mech`, `user=name:password` | Long-term credentials: clients must log in before they can relay |
| `min-port`, `max-port` | The UDP range for relay allocations |
| `no-tls`, `no-dtls` | TLS on port 5349 needs a certificate for a domain name, which this project does not use |
| `no-cli` | Turns off the telnet admin interface |
| `user-quota`, `total-quota` | Limits on how many allocations one user and the whole server can hold |
| `no-multicast-peers`, `denied-peer-ip=...` | Refuses to relay to private, loopback, link-local and reserved networks, so the server cannot be used to reach machines inside its own network |
| `log-file`, `simple-log`, `verbose` | One plain log that records every login and allocation |

### Step 1: Get a server with a public IP

Use any Ubuntu 22.04 or 24.04 machine that has a public IPv4 address, for
example Azure for Students, AWS (free tier), DigitalOcean (student credit) or
Oracle Cloud (free tier). A small instance (1 vCPU, 1 GB RAM) is enough.

Open these ports in the provider's firewall (called a security group, network
security group or firewall rules, depending on the provider). This is separate
from any firewall on the machine itself, and forgetting it is the most common
reason for a TURN server that does not work.

| Port | Protocol | Used for |
| --- | --- | --- |
| 22 | TCP | SSH, so you can log in |
| 3478 | UDP | STUN and TURN |
| 3478 | TCP | TURN over TCP (for networks that block UDP) |
| 49152-65535 | UDP | Relayed media |

### Step 2: Copy the coturn folder to the server

From the repository root on your laptop (use the login name your provider
gives you: `ubuntu` on AWS and Oracle, `azureuser` on Azure, `root` on
DigitalOcean):

```sh
scp -r coturn ubuntu@<PUBLIC_IP>:~/
ssh ubuntu@<PUBLIC_IP>
```

If the repository is public you can instead run `git clone` on the server.

### Step 3: Run the installer

On the server:

```sh
cd ~/coturn
sudo TURN_USER=webrtcuser TURN_PASSWORD='ChooseALongPassword123' bash setup-coturn.sh
```

- User name, password and realm may contain only letters, digits and `. _ -`.
- Leave out `TURN_PASSWORD` and the script generates one and prints it.
- The public IP is detected automatically. If detection fails, add
  `PUBLIC_IP=<your public IP>` to the command.
- To see the generated config without installing anything, run it with
  `DRY_RUN=1 TARGET=./turnserver.generated.conf` (no `sudo` needed).

At the end the script prints the STUN URL, the two TURN URLs, the username and
the password. Save them: Phase 10 needs them.

### Step 4: Check that the service is running

```sh
systemctl status coturn
sudo ss -lunp | grep 3478        # the UDP listener
sudo ss -ltnp | grep 3478        # the TCP listener
turnutils_stunclient -p 3478 <PUBLIC_IP>
```

`turnutils_stunclient` should print your server's address as the reflexive
address, which shows the server answers STUN requests. The status should be
`active (running)`.

The log has one harmless warning about `STUN CHANGE_REQUEST`. It only means the
server has a single IP address.

### Step 5: Test with the Trickle ICE page

This tests the server from outside, exactly as a browser would use it, with no
code of ours involved. Do it from a device that is not on the server's
network, for example a laptop on a phone hotspot, so that the cloud firewall is
tested too.

1. Open
   `https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/`.
2. Select the default Google STUN entry in the list and press **Remove
   Server**.
3. Enter `stun:<PUBLIC_IP>:3478` and press **Add Server**.
4. Enter `turn:<PUBLIC_IP>:3478?transport=udp`, the username and the
   password, and press **Add Server**.
5. Press **Gather candidates**.

Expected result in the table of candidates:

| Type | Address | What it proves |
| --- | --- | --- |
| `host` | the device's own address | Normal, always present |
| `srflx` | your network's public IP | The STUN part works |
| `relay` | the server's public IP and a port between 49152 and 65535 | The TURN part works |

Repeat with `turn:<PUBLIC_IP>:3478?transport=tcp` and check that a `relay`
candidate also appears. Finally try a wrong password: no `relay` candidate
should appear and an error 401 is reported, which shows that the server
refuses users who are not logged in.

A quick extra check from Windows PowerShell that the TCP port is reachable
(UDP cannot be tested this way):

```powershell
Test-NetConnection <PUBLIC_IP> -Port 3478
```

`TcpTestSucceeded : True` means the port is open.

### Step 6: Read the coturn log

```sh
sudo tail -f /var/log/turnserver/turnserver.log
sudo journalctl -u coturn -f
```

While you press **Gather candidates**, the log shows lines like:

```text
session ...: realm <webrtc-project> user <>: incoming packet message processed, error 401: Unauthorized
session ...: new, realm=<webrtc-project>, username=<webrtcuser>, lifetime=777
session ...: realm <webrtc-project> user <webrtcuser>: incoming packet ALLOCATE processed, success
```

The `401 Unauthorized` line is not a failure. It is the first step of the
login: the client sends a request without credentials, the server answers 401
with a challenge, and the client repeats the request with the credentials. The
`ALLOCATE ... success` line that follows is the relay being created. A `401`
that is never followed by `success` means the credentials are wrong.

### Reading the result

| What you see | What it means |
| --- | --- |
| `srflx` and `relay` candidates appear | The server works. Phase 9 is done |
| `srflx` but no `relay`, and error 401 | Wrong username, password or realm |
| Neither `srflx` nor `relay`, error 701 | The server is not reachable: UDP/TCP 3478 is blocked in the cloud firewall, the service is not running, or the IP is wrong |
| `relay` candidate has a private address such as `10.x.x.x` | `external-ip` is wrong. Rerun the script with the correct `PUBLIC_IP` |
| `Test-NetConnection` fails | TCP 3478 is blocked in the cloud firewall |

### Troubleshooting

- **`coturn did not start`:** the script prints the last log lines. A typo in
  the config is reported there. You can also run
  `journalctl -xeu coturn --no-pager | tail -40`.
- **Everything looks right but nothing can connect (Oracle Cloud and some
  other images):** the machine's own firewall rules block the ports even
  though the cloud security group is open. Check with `sudo iptables -L INPUT -n --line-numbers`.
  If there is a `REJECT` rule, insert the ports before it:

  ```sh
  sudo iptables -I INPUT 1 -p udp --dport 3478 -j ACCEPT
  sudo iptables -I INPUT 1 -p tcp --dport 3478 -j ACCEPT
  sudo iptables -I INPUT 1 -p udp --dport 49152:65535 -j ACCEPT
  ```

- **`bash: setup-coturn.sh: $'\r': command not found`:** the file was saved
  with Windows line endings. Fix it with `sed -i 's/\r$//' setup-coturn.sh`.
  The included `.gitattributes` prevents this when the file comes from Git.
- **Port 3478 is already in use:** another STUN/TURN service is running. Find
  it with `sudo ss -lunp | grep 3478` and stop it, or change
  `listening-port` in the template and open that port instead.
- **Change the password later:** edit the `user=` line in
  `/etc/turnserver.conf`, then `sudo systemctl restart coturn`.

### Security and cost notes

- The credentials are only in `/etc/turnserver.conf` on the server (readable
  by root and the `turnserver` group) and in whatever you copy into
  `config.js` in Phase 10. Do not commit real passwords. Phase 10 can replace
  the fixed password with time-limited credentials; the template already has
  the two lines for that.
- Anything in `client/js/config.js` is visible to every visitor of the page.
  A fixed TURN password there lets anyone use your server's bandwidth, so
  stop the server (or the cloud instance) when you are not testing.
- WebRTC media stays encrypted end to end (DTLS-SRTP) even when it passes
  through the relay: TURN forwards packets and cannot read them.
- Many providers charge for traffic that leaves the server. A voice call uses
  only about 30-50 kbit/s per direction, so tests cost very little.

### What to keep for the report

- A screenshot of `systemctl status coturn` showing `active (running)`.
- The Trickle ICE result showing both a `srflx` and a `relay` candidate, and
  the failed attempt with a wrong password.
- The coturn log lines for a successful allocation.
- The firewall rules you opened and the list of settings above.

Record the details in `docs/phase9-test-log.md`.

## Phase 10: Using our TURN server from the app

**Goal:** make the app use our own coturn server (from Phase 9) for every
call, and be able to force a call through the TURN relay.

### How it works

- The TURN address, username and password are **not** written in the client
  code. `client/js/config.js` is public, so anyone could copy them from there.
- Instead, the signaling server reads them from environment variables when it
  starts.
- When a page joins a room, it asks the signaling server for them at
  `/ice-servers`, and uses them for the call.
- The **Force TURN relay** checkbox makes the call use only the TURN server
  (`iceTransportPolicy: 'relay'`). This lets us test and measure the relay
  path even when a direct path would work.

### Run it

From the `server` folder in PowerShell. Use your own server IP and password,
exactly as shown (no `< >` brackets):

```powershell
$env:TURN_HOST = '130.210.20.21'
$env:TURN_USER = 'webrtcuser'
$env:TURN_PASSWORD = 'your-password'
npm start
```

The server should print:

```text
ICE servers: STUN + TURN on 130.210.20.21:3478 (fixed user "webrtcuser")
```

The variables only last for that PowerShell window. Set them again in every
new window before `npm start`.

### Test 1: one computer

1. Open `http://localhost:8081` in two tabs.
2. In the first tab, tick **Force TURN relay**.
3. Join the same room in both tabs and press **Start call** in the first tab.

It works if:

- The badge shows **Connection: TURN (relay)**.
- The event log shows `Local candidates: host 0, srflx 0, relay 2` and
  `Selected path: relay 130.210.20.21:...`.

Without the checkbox the two tabs connect directly (**Direct (host)**). That
is correct: TURN is only used when it is needed or forced.

### Test 2: two different networks

1. Start the server as above.
2. In a second PowerShell window, start a tunnel:

   ```powershell
   cloudflared tunnel --url http://localhost:8081
   ```

3. Open the `https://....trycloudflare.com` address it prints on your laptop
   and on a phone using **mobile data** (Wi-Fi off). Join the same room on both.
4. **Normal call:** leave **Force TURN relay** unticked and start a call. The
   badge shows **STUN (srflx)** if a direct path worked, or **TURN (relay)** if
   TURN had to rescue the call.
5. **Forced relay:** tick **Force TURN relay** on the laptop and start a new
   call. The badge must show **TURN (relay)**.
6. For each call, write down the badge, the **Setup time** and the chat ping
   (the number next to Chat). The relay call is usually slower, because the
   audio goes through the server.

### If it does not work

| What you see in the event log | Fix |
| --- | --- |
| `ICE server error 401 ... TURN login refused` | Wrong username or password. Check with `Get-ChildItem Env:TURN*` (look for stray `<` `>` or spaces), fix it, restart `npm start` |
| `ICE server error 701` and `no relay candidates` | The TURN server cannot be reached. Check that coturn is running and the ports are open (Phase 9) |
| `no TURN server configured` | The server was started without `TURN_HOST`. Set the variables and restart |
| `Could not load ICE servers` | Open the page from the server's address (`localhost:8081` or the tunnel), not from another static server |

### Optional: passwords that expire

A fixed password works forever for anyone who sees it. coturn can instead
accept passwords that expire after 24 hours, signed with a secret that only
the two servers know.

1. Copy the `coturn` folder to the server again, then on the server run:

   ```sh
   cd ~/coturn
   sudo TURN_SECRET=generate bash setup-coturn.sh
   ```

   It prints a secret. The old password stops working.

2. Start the signaling server with the secret instead of the username and
   password:

   ```powershell
   Remove-Item Env:TURN_USER, Env:TURN_PASSWORD -ErrorAction SilentlyContinue
   $env:TURN_HOST = '130.210.20.21'
   $env:TURN_SECRET = 'the-secret-it-printed'
   npm start
   ```

The browser now gets a username like `1794220256:webrtc` (the expiry time)
and a password calculated from it with HMAC-SHA1. coturn refuses it after it
expires.

### Files changed in Phase 10

| File | Change |
| --- | --- |
| `server/ice-servers.js` | Builds the STUN/TURN list from the environment variables |
| `server/signaling.js` | Serves it at `/ice-servers` |
| `client/js/ice.js` | Fetches the list when joining a room |
| `client/js/webrtc.js` | Uses the list, adds the forced relay option and clearer TURN error messages |
| `client/js/main.js`, `index.html`, `style.css` | The **Force TURN relay** checkbox |
| `coturn/setup-coturn.sh` | `TURN_SECRET` option for expiring passwords |
| `server/ice-servers.test.js` | Tests, run with `npm test` |

## Phase 11: Connection type detection

**Goal:** show whether a call is direct, STUN-assisted or relayed through
TURN.

### How it works

- Once a call connects, the browser is asked every second (`getStats()`)
  which candidate pair it is using.
- Each peer sends the type of its own end to the other peer over the chat
  channel. That way **both peers show the same badge**. (In Phase 6 they could
  disagree, because a browser cannot always see the peer's real address.)
- If the path changes during a call, the badge and the event log update.

### What the badge means

| Badge | Colour | Meaning |
| --- | --- | --- |
| **Direct (LAN)** | Green | Both peers on the same network, no server in between |
| **Direct (public IP)** | Green | Direct path to a device with a public address (no NAT) |
| **STUN (srflx)** | Purple | Direct path through NAT, using the public address found by STUN |
| **STUN (prflx)** | Purple | Direct path through NAT, using a public address found during the connection checks |
| **TURN (relay)** | Orange | The audio goes through our TURN server |
| **no path found** | Red | The call failed |

Hover over the badge to see both ends of the path, which side uses TURN, and
the round-trip time.

### Test it

1. Start the server with the TURN variables (see Phase 10).
2. **Direct:** open `http://localhost:8081` in two tabs, join the same room,
   start a call. Both badges show **Direct (LAN)**.
3. **TURN:** end the call, tick **Force TURN relay** in one tab, start a new
   call. Both badges show **TURN (relay)**. The tooltip says
   `this browser sends through TURN` in that tab and
   `the peer sends through TURN` in the other.
4. **STUN:** call between two networks (laptop on Wi-Fi, phone on mobile data,
   through the tunnel from Phase 6). Without the checkbox the badge shows
   **STUN (srflx)** or **STUN (prflx)**, or **TURN (relay)** if no direct path
   was possible.

The event log shows each result as:

```text
Selected path: relay 130.210.20.21:57672 ↔ prflx :17708 (udp, RTT 380 ms) → TURN (relay)
Connection type: TURN (relay) (this browser sends through TURN). Peer's end: prflx, public address
```

### Files changed in Phase 11

| File | Change |
| --- | --- |
| `client/js/stats.js` | `classifyPath()` decides the connection type; `isPrivateAddress()` tells LAN addresses from public ones |
| `client/js/webrtc.js` | Checks the path every second and exchanges each side's type with the peer |
| `client/js/main.js` | Badge text, tooltip and event log lines |
| `client/style.css` | Badge colours |

## Phase 12: Performance monitoring and measurement

**Goal:** measure the quality of each call and export the numbers, so direct,
STUN and TURN calls can be compared in the report.

### What is measured

During a call the browser's statistics (`getStats()`) are read once per
second. The **Call stats** panel shows the live values:

| Value | What it means | Where it comes from |
| --- | --- | --- |
| RTT | Round-trip time between the two peers | `candidate-pair.currentRoundTripTime` |
| Jitter | How unevenly the audio packets arrive | `inbound-rtp.jitter` |
| Packet loss | Lost packets as a share of all packets, since the call started (hover for the last second) | `packetsLost / (packetsLost + packetsReceived)` |
| Bitrate in / out | Audio data received / sent per second | change in `bytesReceived` / `bytesSent`, x 8 |
| Setup time | From the offer to connected (Phase 7) | measured once per call |

Every call is recorded automatically. When it ends, the event log shows a
summary:

```text
Call 2 recorded: TURN (relay), 60 s, setup 1416 ms, RTT avg 378.1 ms, jitter avg 5.7 ms, loss 0 %, bitrate in/out avg 27.2/24.9 kbps
```

The recorded calls are kept in this browser, even after a page reload, until
you press **Clear**.

### Export the results

Under the stats panel:

| Button | File | Use it for |
| --- | --- | --- |
| **Samples CSV** | One row per second of every call | Graphs over time (RTT, bitrate) |
| **Summary CSV** | One row per call, with averages | The results table in the report |
| **JSON** | Everything, plus the averages per connection type and the TURN overhead | Keeping the raw data |

Exporting also writes the averages per connection type and the **TURN
overhead** (TURN minus direct) to the event log:

```text
Average over 3 direct call(s): setup 175 ms, RTT 1 ms, jitter 0.8 ms, loss 0 %, bitrate in 18.6 kbps
Average over 3 relay call(s): setup 1416 ms, RTT 378.1 ms, jitter 5.7 ms, loss 0 %, bitrate in 27.2 kbps
TURN overhead vs direct: setup +1241 ms, RTT +377.1 ms, jitter +4.9 ms, loss 0 %
```

Export before pressing **Clear**. Each browser only records its own calls, so
export from the same device every time (the one that presses Start call).

### Run the experiments

Start the server with the TURN variables (Phase 10). Do each scenario 3 to 5
times, and let each call run **at least 60 seconds** (talk or play some audio
near the microphone):

| Scenario | How | Expected badge |
| --- | --- | --- |
| Direct | Two tabs on one computer, or two devices on the same Wi-Fi | Direct (LAN) |
| STUN | Laptop on Wi-Fi and phone on mobile data, through the tunnel (Phase 6) | STUN (srflx) or STUN (prflx) |
| TURN | Same as STUN, with **Force TURN relay** ticked | TURN (relay) |

Then press **Summary CSV** and **Samples CSV** and open the files in Excel.
Fill in the table for the report:

| Scenario | Calls | Setup time (ms) | RTT (ms) | Jitter (ms) | Loss (%) | Bitrate in (kbps) |
| --- | --- | --- | --- | --- | --- | --- |
| Direct | | | | | | |
| STUN | | | | | | |
| TURN | | | | | | |
| **TURN overhead** (TURN minus direct) | | | | | | |

### Optional: a bad network

To see how the call behaves on a poor connection, add delay and loss with
[Clumsy](https://jagt.github.io/clumsy/) on Windows (for example "Lag 100 ms"
and "Drop 5 %"), make a call, and compare the numbers. Chrome DevTools
throttling does not affect WebRTC audio.

### Files changed in Phase 12

| File | Change |
| --- | --- |
| `client/js/stats.js` | Reads the audio counters and turns two readings into one sample |
| `client/js/webrtc.js` | Reads `getStats()` every second (path and audio) and records the samples |
| `client/js/metrics.js` | New. Stores the calls, makes the summaries, the comparison and the CSV/JSON files |
| `client/js/main.js`, `index.html`, `style.css` | Live values and the export buttons |

## Phase 13: Recovery, testing and the demo

**Goal:** keep calls alive when the network or the server has a problem, test
everything, and prepare the report and the demo.

### What happens when something breaks

| Problem | What the app does |
| --- | --- |
| The network drops for a moment (Wi-Fi off and on, switching to mobile data) | Waits 3 seconds, then does an **ICE restart**: a new offer that finds a new path. Tries every 10 seconds, gives up after 45 seconds |
| The connection to the signaling server drops | **The call keeps going** (audio does not use the server). Reconnects after 1, 2, 4, 8, 15 seconds… and rejoins the room |
| The peer's connection to the server drops | The server keeps the peer's place for 15 seconds, so the call is not ended |
| The signaling server is restarted | Both peers rejoin; the call keeps going |
| The peer closes the page | The call ends |

The event log shows each step, for example:

```text
Connection lost (ICE disconnected). Trying to recover…
ICE restart 1: sent a new offer to find a new path
Connection recovered after 3087 ms (1 ICE restart)
```

Recovered drops are also counted in the **Summary CSV** (`interruptions`,
`recovery_ms_total`).

### Encryption

When a call connects, the event log shows how it is encrypted:

```text
Encrypted: DTLS 1.3 (TLS_AES_128_GCM_SHA256), audio SRTP (SRTP_AES128_CM_HMAC_SHA1_80). Local certificate (a=fingerprint in the SDP): sha-256 61:E5:DD:...
```

[docs/architecture.md](docs/architecture.md) explains what this means and how
to show it with `chrome://webrtc-internals` and Wireshark.

### Test it

Two quick checks on one computer (two tabs, start a call):

1. **Server drop:** press Ctrl+C in the server window, wait 5 seconds, run
   `npm start` again. The audio and chat keep working, and the log shows
   `Reconnecting to the signaling server…` and then `Reconnected`.
2. **Network drop (simulated):** in one tab press F12 and run
   `webrtcDebug.call.connectionLost('test')` in the Console. Within a few
   seconds the log shows `ICE restart 1` and `Connection recovered`.

The real test is on two devices: during a call, turn Wi-Fi off on one of them
for about 5 seconds, then back on. The status shows "Connection interrupted",
then "In call" again.

The full list of tests (same LAN, cross-network, forced TURN, mute, room
full, network drop, browsers, …) is in
[docs/test-checklist.md](docs/test-checklist.md). Fill in the Result column as
you go.

### Report material

[docs/architecture.md](docs/architecture.md) has:

- the architecture diagram and the call sequence diagram,
- how recovery works,
- the security explanation (DTLS-SRTP, fingerprints, Wireshark),
- limitations and future work.

The results come from Phase 12 (Summary CSV and the TURN overhead lines), and
the screenshots from the event log, the badge and `chrome://webrtc-internals`.

### Demo plan

1. Start the server with the TURN variables and the tunnel **before** the
   presentation. Check the TURN server is running (Phase 9).
2. Show a call between a laptop and a phone on mobile data: the badge, the
   live stats, the chat.
3. Tick **Force TURN relay**, call again, and compare the RTT and setup time.
4. Turn Wi-Fi off and on during a call to show the recovery.
5. Show the `Encrypted:` line and `chrome://webrtc-internals`.
6. Export the Summary CSV and show the results table.

Record a screen video of the whole demo beforehand, in case the network fails
on the day.

### Files changed in Phase 13

| File | Change |
| --- | --- |
| `server/signaling.js` | Keeps a disconnected client's place for 15 s (`clientId`, `peer-disconnected`, `peer-rejoined`) |
| `server/signaling.test.js` | Tests for rejoining and for the place being freed |
| `client/js/webrtc.js` | ICE restart recovery, the encryption line, ends the call when the peer closes its connection |
| `client/js/stats.js` | Reads the DTLS/SRTP details |
| `client/js/main.js` | Reconnects to the signaling server and rejoins the room; `webrtcDebug` for the console |
| `client/js/metrics.js` | Interruptions in the summary |
| `docs/architecture.md`, `docs/test-checklist.md` | New. Report material and the test list |
