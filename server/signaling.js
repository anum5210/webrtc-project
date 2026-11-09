const fs = require('fs');
const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const { createIceServersHandler, turnConfigFromEnv } = require('./ice-servers');

const MAX_ROOM_ID_LENGTH = 128;

// Content types for the client files. ES modules only load if .js is served
// as JavaScript.
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

// Minimal static file handler for the client/ folder (Phase 6). Serving the
// page and the WebSocket from one port means a single HTTPS tunnel is enough
// to test from another network.
function createStaticHandler(rootDir) {
  const root = path.resolve(rootDir);

  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    if (pathname.includes('\0')) {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    if (pathname.endsWith('/')) pathname += 'index.html';

    // path.join resolves any "..", so this also blocks path traversal.
    const filePath = path.join(root, pathname);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.stat(filePath, (error, stats) => {
      if (error || !stats.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stats.size,
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
    });
  };
}

// Proxies and tunnels close WebSockets that carry no traffic for a while
// (Cloudflare quick tunnels after about 100 seconds), which made an idle peer
// "leave" its room. The server pings every client at this interval; browsers
// answer with a pong automatically. A client that misses a whole interval is
// terminated, so a phone that went to sleep does not keep its place in a room.
const HEARTBEAT_INTERVAL_MS = 25000;

// With no options this behaves exactly as before (WebSocket only). With
// { staticDir } it also serves that folder over HTTP on the same port, and
// GET /ice-servers returns the STUN/TURN servers for the page (Phase 10).
// turn is the result of turnConfigFromEnv(); null means public STUN only.
function createSignalingServer(port = 8081, { staticDir, turn = null, heartbeatMs = HEARTBEAT_INTERVAL_MS } = {}) {
  let wss;
  if (staticDir) {
    const serveStatic = createStaticHandler(staticDir);
    const serveIceServers = createIceServersHandler(turn);
    const httpServer = http.createServer((req, res) => {
      if (req.url.split('?')[0] === '/ice-servers') serveIceServers(req, res);
      else serveStatic(req, res);
    });
    wss = new WebSocketServer({ server: httpServer });
    httpServer.listen(port);

    // ws does not close an HTTP server it was given, so do it here.
    const closeWss = wss.close.bind(wss);
    wss.close = (callback) => {
      for (const client of wss.clients) client.terminate();
      closeWss(() => httpServer.close(callback));
    };
  } else {
    wss = new WebSocketServer({ port });
  }

  const rooms = new Map();
  const roomByClient = new WeakMap();

  function send(ws, message) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  function leaveRoom(ws) {
    const roomId = roomByClient.get(ws);
    if (!roomId) return;

    const room = rooms.get(roomId);
    roomByClient.delete(ws);
    if (!room) return;

    room.delete(ws);
    for (const peer of room) {
      send(peer, { type: 'peer-left' });
    }

    if (room.size === 0) {
      rooms.delete(roomId);
    }
  }

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (!client.isAlive) {
        client.terminate(); // fires 'close', which runs leaveRoom
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();
  wss.on('close', () => clearInterval(heartbeat));

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        send(ws, { type: 'error', message: 'Message must be valid JSON.' });
        return;
      }

      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        send(ws, { type: 'error', message: 'Message must be a JSON object.' });
        return;
      }

      if (message.type === 'join') {
        if (
          typeof message.room !== 'string' ||
          message.room.trim().length === 0 ||
          message.room.length > MAX_ROOM_ID_LENGTH
        ) {
          send(ws, { type: 'error', message: 'Room must be a non-empty string of at most 128 characters.' });
          return;
        }

        const currentRoomId = roomByClient.get(ws);
        if (currentRoomId === message.room) {
          send(ws, { type: 'joined', peers: rooms.get(message.room).size });
          return;
        }

        const room = rooms.get(message.room) || new Set();
        if (room.size >= 2) {
          send(ws, { type: 'full' });
          return;
        }

        leaveRoom(ws);
        const targetRoom = rooms.get(message.room) || new Set();
        const existingPeers = [...targetRoom];
        targetRoom.add(ws);
        rooms.set(message.room, targetRoom);
        roomByClient.set(ws, message.room);
        send(ws, { type: 'joined', peers: targetRoom.size });

        for (const peer of existingPeers) {
          send(peer, { type: 'peer-joined' });
        }
        return;
      }

      if (message.type === 'leave') {
        leaveRoom(ws);
        return;
      }

      if (!['offer', 'answer', 'candidate', 'hangup'].includes(message.type)) {
        send(ws, { type: 'error', message: 'Unsupported message type.' });
        return;
      }

      if (
        (message.type === 'offer' || message.type === 'answer') &&
        typeof message.sdp !== 'string'
      ) {
        send(ws, { type: 'error', message: `${message.type} must include an SDP string.` });
        return;
      }

      if (
        message.type === 'candidate' &&
        message.candidate !== null &&
        (typeof message.candidate !== 'object' || Array.isArray(message.candidate))
      ) {
        send(ws, { type: 'error', message: 'Candidate must be an object or null.' });
        return;
      }

      const roomId = roomByClient.get(ws);
      const room = roomId && rooms.get(roomId);
      if (!room) {
        send(ws, { type: 'error', message: 'Join a room before sending signaling messages.' });
        return;
      }

      for (const peer of room) {
        if (peer !== ws) {
          send(peer, message);
        }
      }
    });

    ws.on('close', () => leaveRoom(ws));
  });

  return wss;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8081);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535.');
  }

  // Serve ../client on the same port unless SERVE_CLIENT=false.
  const clientDir = path.resolve(__dirname, '..', 'client');
  const serveClient = process.env.SERVE_CLIENT !== 'false' && fs.existsSync(clientDir);

  const turn = turnConfigFromEnv();
  const wss = createSignalingServer(port, serveClient ? { staticDir: clientDir, turn } : {});
  wss.on('listening', () => {
    const listeningPort = wss.address().port;
    console.log(`WebSocket signaling server listening on port ${listeningPort}`);
    if (serveClient) {
      console.log(`Client served at http://localhost:${listeningPort}`);
      if (!turn) {
        console.log('ICE servers: public STUN only (set TURN_HOST to use your own STUN/TURN server)');
      } else {
        const auth = turn.secret ? `time-limited credentials, valid ${turn.ttlSeconds} s` : `fixed user "${turn.username}"`;
        console.log(`ICE servers: STUN + TURN on ${turn.host}:${turn.port} (${auth})`);
      }
    }
  });
  wss.on('error', (error) => {
    console.error('WebSocket signaling server error:', error);
    process.exitCode = 1;
  });
}

module.exports = { createSignalingServer };