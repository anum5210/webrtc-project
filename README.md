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
- Send `offer` or `answer` messages with an `sdp` string, or a `candidate`
  message with a candidate object. The server relays these to the other
  client in the room.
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
offer/answer/candidate relaying, and that invalid JSON returns an error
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

Start Call, chat, the connection-type badge, and the stats panel are shown
but stay inactive until later phases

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
