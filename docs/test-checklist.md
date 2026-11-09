# Test checklist

Run the server with the TURN variables (Phase 10). For tests between two
networks use the tunnel (Phase 6) with a laptop on Wi-Fi and a phone on mobile
data. Fill in the Result column (pass/fail plus a note) and keep a screenshot
of the event log for each test.

| # | Test | Steps | Expected | Result |
| --- | --- | --- | --- | --- |
| 1 | Same-LAN call | Two tabs, or two devices on one Wi-Fi; join, Start call | Badge **Direct (LAN)**, audio both ways, chat works | |
| 2 | Cross-network call | Laptop on Wi-Fi, phone on mobile data | Badge **STUN (srflx/prflx)** or **TURN (relay)**, audio both ways | |
| 3 | Forced TURN call | As 2, with **Force TURN relay** ticked | Badge **TURN (relay)** on both, audio both ways | |
| 4 | Mute / unmute | Press Mute during a call, then Unmute | The peer stops hearing you, then hears you again; the peer's avatar stops/starts moving | |
| 5 | End call | Press End call | Both sides show "Call ended"; the call is recorded in the stats panel | |
| 6 | Call again in the same room | After 5, press Start call again | Connects again, new setup time | |
| 7 | Leave and rejoin | Leave, then Join the same room again | The peer sees "Peer left", then "Peer joined"; a new call works | |
| 8 | Room full | Open a third tab and join the same room | "Room is full", the microphone is released | |
| 9 | Peer leaves mid-call | During a call, close the peer's tab | "Call ended: peer left" (within 15 s if the tab could not say goodbye) | |
| 10 | Network drop | During a call, turn Wi-Fi off on one device for about 5 s, then on | Status "Connection interrupted"/"Reconnecting call…", then "In call" again; log shows `ICE restart` and `Connection recovered after ... ms` | |
| 11 | Network switch | During a call on a phone, switch from Wi-Fi to mobile data | As 10; log shows `Path changed`, the badge may change | |
| 12 | Signaling drop | During a call, stop the server (Ctrl+C) for 5 s, then `npm start` again | Audio and chat keep working; log shows `Reconnecting to the signaling server` then `Reconnected` | |
| 13 | Encryption | During a call, open the event log | Line `Encrypted: DTLS ... audio SRTP ...` with the certificate fingerprint | |
| 14 | Chrome | Tests 1 and 3 in Chrome | Pass | |
| 15 | Firefox | Tests 1 and 3 in Firefox | Pass (Firefox shows no `Encrypted:` line; use `about:webrtc`) | |
| 16 | Edge | Tests 1 and 3 in Edge | Pass | |
| 17 | Wrong TURN password | Start the server with a wrong `TURN_PASSWORD`, forced relay call | Log shows `ICE server error 401` and `no relay candidates`; the call fails with that reason | |
