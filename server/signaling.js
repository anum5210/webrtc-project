const { WebSocketServer, WebSocket } = require('ws');

const MAX_ROOM_ID_LENGTH = 128;

function createSignalingServer(port = 8080) {
  const wss = new WebSocketServer({ port });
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

  wss.on('connection', (ws) => {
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

      if (message.type !== 'offer' && message.type !== 'answer' && message.type !== 'candidate') {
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
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535.');
  }

  const wss = createSignalingServer(port);
  wss.on('listening', () => {
    console.log(`WebSocket signaling server listening on port ${wss.address().port}`);
  });
  wss.on('error', (error) => {
    console.error('WebSocket signaling server error:', error);
    process.exitCode = 1;
  });
}

module.exports = { createSignalingServer };