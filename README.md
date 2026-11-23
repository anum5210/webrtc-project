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
- **Explain with AI**: a free AI model (OpenRouter) explains the stats and the networking reasons behind them
- Recovery from network drops (ICE restart) and signaling drops (reconnect)

## Project structure

| Folder | Contents |
| --- | --- |
| `server/` | Signaling server (`signaling.js`), TURN credentials (`ice-servers.js`), AI explanation (`explain-stats.js`), tests |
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

Settings and passwords go in `server/.env` (it is in `.gitignore`, so it is
never committed). From the `server` folder (PowerShell):

```powershell
copy .env.example .env
notepad .env      # fill in your TURN server IP, user, password, API key
npm start
```

Open `http://localhost:8081` in two tabs, join the same room, press
**Start call**.

- Empty `TURN_HOST`: the app still works, with public STUN only.
- Empty `OPENROUTER_API_KEY`: everything works except **Explain with AI**
  (free key at <https://openrouter.ai/keys>). The default model
  `openrouter/free` picks a free model; to choose one, set `OPENROUTER_MODEL`
  to an id from <https://openrouter.ai/models> (filter by free).
- A variable set in PowerShell (`$env:TURN_PASSWORD = '...'`) wins over
  `.env`. Restart `npm start` after editing `.env`.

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
   signaling server with `TURN_SECRET` in `server/.env` (no user/password).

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
- **Explain with AI**: sends the last 10 calls' measurements (no IP
  addresses, room names or chat) to the AI model through the server. It answers
  whether each number is good, why (TURN hop, NAT, Wi-Fi, congestion...),
  what was unusual, and what to try. Limited to 10 requests per minute.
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
| `ICE server error 401` | Wrong TURN username/password in `server/.env` (no `<` `>` or spaces). Also check `Get-ChildItem Env:TURN*`: old PowerShell values win over `.env` (close the window). Restart `npm start` |
| `ICE server error 701`, no relay candidates | TURN server stopped or ports blocked |
| Mic not allowed | Open the page via `http://localhost` or the `https://` tunnel |
| Both devices show Direct (LAN) | They are on the same Wi-Fi; put one on mobile data |
| Port 8081 in use | `$env:PORT = 8082; npm start` |
| No sound on a phone | Tap the page, then end and start the call again |
| `AI is not set up on the server` | Set `OPENROUTER_API_KEY` in `server/.env`, restart `npm start` |
| AI says model not found / not free | Set `OPENROUTER_MODEL` in `server/.env` to a model marked free on openrouter.ai/models |

## Documentation

- [docs/architecture.md](docs/architecture.md): diagrams, call sequence,
  recovery, security, limitations, future work
- [docs/test-checklist.md](docs/test-checklist.md): tests to run for the report
- [docs/phase9-test-log.md](docs/phase9-test-log.md): TURN server test results
