# Architecture

Material for the report: how the parts fit together, the order of messages in
a call, how a call recovers, how it is secured, and what the project does not
do. The diagrams are Mermaid and render on GitHub; to put them in the report,
paste them into <https://mermaid.live> and export a PNG.

## Components

```mermaid
flowchart LR
  A["Browser A<br/>getUserMedia, RTCPeerConnection"]
  B["Browser B<br/>getUserMedia, RTCPeerConnection"]
  S["Signaling server<br/>Node.js + ws, port 8081<br/>rooms, SDP and ICE relay,<br/>/ice-servers"]
  T["coturn on Oracle Cloud<br/>STUN + TURN, port 3478<br/>relay ports 49152-65535"]

  A <-- "WebSocket: join, offer, answer, candidates" --> S
  B <-- "WebSocket" --> S
  A -. "STUN: what is my public address?" .-> T
  B -. "STUN" .-> T
  A <== "Audio (SRTP) + chat (DataChannel), direct" ==> B
  A <-. "Audio + chat through TURN, when no direct path works" .-> T
  T <-.-> B
```

| Part | Job | Carries audio? |
| --- | --- | --- |
| Browser client (`client/`) | Microphone, peer connection, UI, statistics | Yes (sends and receives) |
| Signaling server (`server/signaling.js`) | Rooms of two, relays SDP and ICE candidates, hands out TURN credentials | No |
| STUN (coturn) | Tells a browser its public address (`srflx` candidate) | No |
| TURN (coturn) | Relays packets when the browsers cannot reach each other directly (`relay` candidate) | Only when relayed |

## Call setup

```mermaid
sequenceDiagram
  participant A as Browser A (first in room)
  participant S as Signaling server
  participant B as Browser B
  participant T as STUN/TURN (coturn)

  A->>S: GET /ice-servers
  A->>S: join {room, clientId}
  S-->>A: joined {peers: 1}
  B->>S: GET /ice-servers
  B->>S: join {room, clientId}
  S-->>B: joined {peers: 2}
  S-->>A: peer-joined
  Note over A: Start call
  A->>A: createOffer, setLocalDescription
  A->>S: offer {sdp}
  S->>B: offer {sdp}
  B->>B: setRemoteDescription, createAnswer, setLocalDescription
  B->>S: answer {sdp}
  S->>A: answer {sdp}
  par ICE gathering (trickle)
    A->>T: STUN binding / TURN allocate
    A->>S: candidate (host, srflx, relay)
    S->>B: candidate
  and
    B->>T: STUN binding / TURN allocate
    B->>S: candidate
    S->>A: candidate
  end
  A-->>B: ICE connectivity checks on candidate pairs
  A-->>B: DTLS handshake (fingerprints from the SDP)
  Note over A,B: connected: setup time measured here
  A-->>B: Audio over SRTP
  A-->>B: Chat, path reports, ping/pong over the DataChannel (SCTP over DTLS)
```

## Recovery

Two things can break during a call, and they are handled separately:

```mermaid
sequenceDiagram
  participant A as Browser A (polite)
  participant S as Signaling server
  participant B as Browser B (impolite)

  Note over A,B: Network drop: ICE "disconnected" on both sides
  B->>B: wait 3 s (A waits 6 s)
  B->>S: offer {iceRestart}
  S->>A: offer
  A->>S: answer
  S->>B: answer
  Note over A,B: new candidates, new path, "connected" again

  Note over B,S: Signaling drop: the WebSocket closes
  S-->>A: peer-disconnected (place kept 15 s)
  Note over A,B: the call continues: audio does not use the server
  B->>S: reconnect after 1, 2, 4, 8, 15 s ... and join with the same clientId
  S-->>B: joined {rejoined: true}
  S-->>A: peer-rejoined
```

| Problem | What happens | Gives up after |
| --- | --- | --- |
| ICE `disconnected` or `failed` on a connected call | ICE restart after 3 s (impolite peer) or 6 s (polite peer), then every 10 s | 45 s, then the call fails |
| Signaling WebSocket closes | The call keeps running; reconnect with back-off and rejoin the room | 10 attempts (about 2 minutes) |
| Peer's WebSocket closes | Its place is kept for 15 s, then `peer-left` | 15 s |
| Peer closes its connection | The chat channel closes and the call ends | immediately |
| Signaling server restarts | Both peers rejoin as new members; the call continues while the direct path works | — |

## Security

- **Media is always encrypted.** WebRTC runs a DTLS handshake over the ICE
  path; the keys from it encrypt the audio (SRTP) and the chat (SCTP over
  DTLS). There is no way to turn this off.
- **Fingerprints stop a man in the middle.** Each SDP carries
  `a=fingerprint:sha-256 ...`, the hash of the browser's DTLS certificate. The
  DTLS handshake fails unless the certificate matches the fingerprint that
  arrived through signaling. The event log shows it:
  `Encrypted: DTLS 1.3 (TLS_AES_128_GCM_SHA256), audio SRTP (SRTP_AES128_CM_HMAC_SHA1_80). Local certificate (a=fingerprint in the SDP): sha-256 61:E5:...`
- **TURN cannot listen in.** coturn only forwards encrypted packets.
- **TURN access is limited.** Credentials come from the signaling server, not
  the page source, and can expire (Phase 10). coturn refuses to relay to
  private networks (`denied-peer-ip`).
- **Showing it in the demo:**
  - `chrome://webrtc-internals`: the transport section shows
    `dtlsState: connected`, the DTLS and SRTP ciphers, and the SDP shows
    `a=fingerprint`.
  - Wireshark during a call, filter `stun || dtls || rtp || rtcp`. You see the
    STUN binding requests, the DTLS handshake (Client Hello, Server Hello),
    then UDP packets whose payload is unreadable. To see them as RTP/SRTP,
    right-click a packet, **Decode As**, and choose RTP; the payload is still
    encrypted. On a forced-relay call all of this goes to the TURN server's
    IP on port 3478 / 49152-65535.

## Limitations

- Two people per room. More would need a mesh (every peer connected to every
  other) or a media server.
- Audio only, no video.
- No user accounts: anyone with the page can join any room and fetch TURN
  credentials.
- One TURN server in one region; calls far from it get a high relay RTT
  (about 380 ms from Pakistan to Oracle in our tests).
- TURN over TLS (port 443) is not set up, so networks that allow only HTTPS
  can block the relay.
- The signaling server keeps rooms in memory: a restart forgets them (calls
  in progress survive, see Recovery).
- Recorded statistics stay in the browser that made the call until exported.

## Future work

- Group calls through an SFU (for example mediasoup, LiveKit or Janus).
- Video, and screen sharing.
- TURN over TLS on port 443 with a domain name and a Let's Encrypt
  certificate.
- Login, and TURN credentials only for logged-in users.
- Several TURN servers in different regions, picked by latency.
- Store measurements on the server and draw the graphs automatically.
