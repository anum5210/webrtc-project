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
