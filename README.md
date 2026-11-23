# WebRTC Voice + Text Calling

Peer-to-peer voice calls and text chat between two browsers, with our own
signaling server (Node.js) and our own STUN/TURN server (coturn).

## Features

- Rooms of two, joined by room ID or invite link
- Voice calls with mute, end call, setup time and call duration
- Text chat over a DataChannel, with ping/pong latency
- Own STUN/TURN server; **Force TURN relay** option
- Connection type badge: Direct, STUN or TURN
- Live stats (RTT, jitter, packet loss, bitrate) with CSV/JSON export
- Recovery from network drops (ICE restart) and signaling drops (reconnect)

## Project structure

| Folder | Contents |
| --- | --- |
| `server/` | Signaling server (`signaling.js`), TURN credentials (`ice-servers.js`), tests |
| `client/` | Web page: `index.html`, `style.css`, `js/` (UI, WebRTC, stats, export) |
| `coturn/` | coturn config template and install script |
| `docs/` | Architecture, test checklist, test logs |

## Setup

Install Git and Node.js, then:

```sh
git clone https://github.com/anum5210/webrtc-project.git
cd webrtc-project/server
npm install
```

## Run

From the `server` folder (PowerShell). Replace the IP and password with your
own TURN server's values:

```powershell
$env:TURN_HOST = '130.210.20.21'
$env:TURN_USER = 'webrtcuser'
$env:TURN_PASSWORD = 'your-password'
npm start
```

Open `http://localhost:8081` in two tabs, join the same room, press
**Start call**.

Without the `TURN_*` variables the app still works, with public STUN only.
The variables only last for that PowerShell window.

## Call between two networks

The microphone needs HTTPS, so share the server through a tunnel. In a second
window:

```powershell
cloudflared tunnel --url http://localhost:8081
```

Open the printed `https://....trycloudflare.com` address on both devices (for
example laptop on Wi-Fi, phone on mobile data). If the tunnel times out, try
again, or use `ngrok http 8081`.

## TURN server (coturn)

1. Create an Ubuntu VM with a public IP (we used Oracle Cloud Always Free).
2. Open these ports in the cloud firewall: TCP 22, UDP+TCP 3478, UDP 49152-65535.
   On Oracle also run on the VM:

   ```sh
   sudo iptables -I INPUT 1 -p udp --dport 3478 -j ACCEPT
   sudo iptables -I INPUT 1 -p tcp --dport 3478 -j ACCEPT
   sudo iptables -I INPUT 1 -p udp --dport 49152:65535 -j ACCEPT
   sudo netfilter-persistent save
   ```

3. From the project folder on your laptop, copy the folder and log in:

   ```powershell
   scp -i "$env:USERPROFILE\.ssh\turn.key" -r coturn ubuntu@130.210.20.21:~/
   ssh -i "$env:USERPROFILE\.ssh\turn.key" ubuntu@130.210.20.21
   ```

   Then on the server:

   ```sh
   cd ~/coturn
   sudo TURN_USER=webrtcuser TURN_PASSWORD='your-password' bash setup-coturn.sh
   ```

   For passwords that expire after 24 hours, run
   `sudo TURN_SECRET=generate bash setup-coturn.sh` instead and start the
   signaling server with `$env:TURN_SECRET` (no user/password).

4. Check it on the [Trickle ICE page](https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/):
   add `turn:130.210.20.21:3478?transport=udp` with the username and
   password, press **Gather candidates**. A `relay` row means it works.

## Using the app

| Badge | Meaning |
| --- | --- |
| Direct (LAN) | Same network, no server in between |
| STUN (srflx / prflx) | Direct path through NAT |
| TURN (relay) | Audio goes through the TURN server |
| no path found | The call failed (see the event log) |

- **Force TURN relay**: tick before a call to send it through TURN.
- **Call stats**: live values; every call is recorded in the browser.
  **Samples CSV**, **Summary CSV** and **JSON** export the results, and the
  event log shows the averages and the TURN overhead.
- **Event log**: every step of the call, including errors and their cause.

## Tests

```sh
cd server
npm test
```

Manual tests: [docs/test-checklist.md](docs/test-checklist.md).

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `ICE server error 401` | Wrong TURN username/password. Check with `Get-ChildItem Env:TURN*` (no `<` `>` or spaces), restart `npm start` |
| `ICE server error 701`, no relay candidates | TURN server stopped or ports blocked |
| Mic not allowed | Open the page via `http://localhost` or the `https://` tunnel |
| Both devices show Direct (LAN) | They are on the same Wi-Fi; put one on mobile data |
| Port 8081 in use | `$env:PORT = 8082; npm start` |
| No sound on a phone | Tap the page, then end and start the call again |

## Documentation

- [docs/architecture.md](docs/architecture.md): diagrams, call sequence,
  recovery, security, limitations, future work
- [docs/test-checklist.md](docs/test-checklist.md): tests to run for the report
- [docs/phase9-test-log.md](docs/phase9-test-log.md): TURN server test results
