# Phase 9 Test Log: Self-hosted STUN/TURN server (coturn)

The password is deliberately not recorded here. It is stored only in
`/etc/turnserver.conf` on the server.

## Server details

| Item | Value |
| --- | --- |
| Date | 2026-11-09 |
| Provider | Oracle Cloud (Always Free) |
| Region | _fill in_ |
| Shape | VM.Standard.E2.1.Micro (1 OCPU, 1 GB RAM) |
| OS | Ubuntu 24.04 LTS |
| Public IP | 130.210.20.21 |
| Private IP | _fill in (10.0.0.x)_ |
| STUN URL | `stun:130.210.20.21:3478` |
| TURN URLs | `turn:130.210.20.21:3478?transport=udp`, `turn:130.210.20.21:3478?transport=tcp` |
| Username | `webrtcuser` |
| Realm | `webrtc-project` |
| Relay port range | UDP 49152-65535 |

## Firewall rules opened

| Port | Protocol | Oracle security list | Server iptables |
| --- | --- | --- | --- |
| 22 | TCP | Yes (default) | Yes (default) |
| 3478 | UDP | Yes | Yes |
| 3478 | TCP | Yes | Yes |
| 49152-65535 | UDP | Yes | Yes |

## Test results

Client: Windows 10 laptop, Chrome, on a different network from the server
(client public IP 116.90.96.2).

| # | Test | Expected | Result | Pass |
| --- | --- | --- | --- | --- |
| 1 | `systemctl status coturn` | `active (running)` | _fill in_ | |
| 2 | `Test-NetConnection 130.210.20.21 -Port 3478` | `TcpTestSucceeded : True` | _fill in_ | |
| 3 | Trickle ICE, `stun:130.210.20.21:3478` | `srflx` candidate with the client's public IP | `srflx 116.90.96.2:17759` | ✅ |
| 4 | Trickle ICE, `turn:...?transport=udp` | `relay` candidate on the server's IP, port 49152-65535 | `relay 130.210.20.21:53645` (gathered at 0.451 s) | ✅ |
| 5 | Trickle ICE, `turn:...?transport=tcp` | `relay` candidate | _fill in_ | |
| 6 | Trickle ICE, wrong password | No `relay` candidate, error 401 | _fill in_ | |
| 7 | Trickle ICE, IceTransports = relay | Only the `relay` candidate | _fill in_ | |
| 8 | coturn log | `401 Unauthorized` then `ALLOCATE processed, success` | _fill in_ | |

### Trickle ICE output (test 3 and 4)

| Time (s) | Type | Protocol | Address | Port | URL |
| --- | --- | --- | --- | --- | --- |
| 0.006 | host | udp | `3c63aa37-....local` (mDNS) | 62384 | |
| 0.037 | srflx | udp | 116.90.96.2 | 17760 | `stun:stun.l.google.com:19302` |
| 0.202 | srflx | udp | 116.90.96.2 | 17759 | `stun:130.210.20.21:3478` |
| 0.451 | relay | udp | 130.210.20.21 | 53645 | `turn:130.210.20.21:3478?transport=udp` |

The page also reported error 701 from `stun:stun.l.google.com:19302` (STUN
host lookup). That came from the Google server left in the list, not from our
server, and did not affect the result.

## Conclusion

The server answers STUN requests and hands out relay allocations to
authenticated clients over UDP.
