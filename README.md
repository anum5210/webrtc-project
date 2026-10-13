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

## Phase 2: WebSocket signaling server

The signaling server lets two clients in the same room exchange WebRTC
connection setup messages. It listens on port `8080` by default and supports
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

The server implementation is in `server/signaling.js`. To test Phase 2, run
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

The server listens on port `8080` by default. Set the `PORT` environment
variable to use a different port.

## Phase 3: Client UI and microphone access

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
inactive until later phases. Start Call works from Phase 4.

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

The client connects to `ws://<page host>:8080` by default. To use a different
signaling server, add `?signal=ws://host:port` to the page URL.

### Test Phase 3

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

## Phase 4: Peer connection and SDP offer/answer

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

### Test Phase 4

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
