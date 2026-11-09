const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const WebSocket = require('ws');
const { createSignalingServer } = require('./signaling');

function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  return once(ws, 'open').then(() => ws);
}

function nextMessage(ws) {
  return new Promise((resolve, reject) => {
    ws.once('message', (raw) => resolve(JSON.parse(raw.toString())));
    ws.once('error', reject);
  });
}

function send(ws, message) {
  ws.send(JSON.stringify(message));
}

function closeServer(server) {
  for (const client of server.clients) {
    client.terminate();
  }
  return new Promise((resolve) => server.close(resolve));
}

test('rooms admit two peers, relay signaling, and notify on leave', async (t) => {
  const server = createSignalingServer(0, { reconnectGraceMs: 0 });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const port = server.address().port;
  const first = await connect(port);
  const second = await connect(port);
  const third = await connect(port);

  const firstJoined = nextMessage(first);
  send(first, { type: 'join', room: 'abc123' });
  assert.deepEqual(await firstJoined, { type: 'joined', peers: 1 });

  const firstPeerJoined = nextMessage(first);
  const secondJoined = nextMessage(second);
  send(second, { type: 'join', room: 'abc123' });
  assert.deepEqual(await secondJoined, { type: 'joined', peers: 2 });
  assert.deepEqual(await firstPeerJoined, { type: 'peer-joined' });

  const offer = { type: 'offer', sdp: 'test-sdp' };
  const receivedOffer = nextMessage(second);
  send(first, offer);
  assert.deepEqual(await receivedOffer, offer);

  const candidate = { type: 'candidate', candidate: { candidate: 'test' } };
  const receivedCandidate = nextMessage(first);
  send(second, candidate);
  assert.deepEqual(await receivedCandidate, candidate);

  const answer = { type: 'answer', sdp: 'test-answer-sdp' };
  const receivedAnswer = nextMessage(first);
  send(second, answer);
  assert.deepEqual(await receivedAnswer, answer);

  const receivedHangup = nextMessage(second);
  send(first, { type: 'hangup' });
  assert.deepEqual(await receivedHangup, { type: 'hangup' });

  const full = nextMessage(third);
  send(third, { type: 'join', room: 'abc123' });
  assert.deepEqual(await full, { type: 'full' });

  const peerLeft = nextMessage(first);
  send(second, { type: 'leave' });
  assert.deepEqual(await peerLeft, { type: 'peer-left' });

  const firstPeerJoinedAgain = nextMessage(first);
  const thirdJoined = nextMessage(third);
  send(third, { type: 'join', room: 'abc123' });
  assert.deepEqual(await thirdJoined, { type: 'joined', peers: 2 });
  assert.deepEqual(await firstPeerJoinedAgain, { type: 'peer-joined' });

  const peerDisconnected = nextMessage(first);
  third.close();
  assert.deepEqual(await peerDisconnected, { type: 'peer-left' });
});

test('invalid JSON receives an error without disconnecting the client', async (t) => {
  const server = createSignalingServer(0);
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const client = await connect(server.address().port);

  const response = nextMessage(client);
  client.send('{invalid json');
  assert.deepEqual(await response, {
    type: 'error',
    message: 'Message must be valid JSON.',
  });
  assert.equal(client.readyState, WebSocket.OPEN);
});

test('heartbeat keeps responsive clients and drops ones that stop answering pings', async (t) => {
  const server = createSignalingServer(0, { heartbeatMs: 50, reconnectGraceMs: 0 });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const port = server.address().port;
  const alive = await connect(port);
  const silent = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: false });
  await once(silent, 'open');

  const aliveJoined = nextMessage(alive);
  send(alive, { type: 'join', room: 'hb' });
  await aliveJoined;
  const peerJoined = nextMessage(alive);
  const silentJoined = nextMessage(silent);
  send(silent, { type: 'join', room: 'hb' });
  await silentJoined;
  await peerJoined;

  // The silent client misses a ping and is terminated; its peer is told.
  const peerLeft = nextMessage(alive);
  await once(silent, 'close');
  assert.deepEqual(await peerLeft, { type: 'peer-left' });

  // Several more intervals pass and the responsive client is still connected.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(alive.readyState, WebSocket.OPEN);
});

test('a client that reconnects within the grace period gets its place back', async (t) => {
  const server = createSignalingServer(0, { reconnectGraceMs: 300 });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const port = server.address().port;
  const first = await connect(port);
  const second = await connect(port);

  const firstJoined = nextMessage(first);
  send(first, { type: 'join', room: 'r', clientId: 'client-a' });
  await firstJoined;
  const peerJoined = nextMessage(first);
  const secondJoined = nextMessage(second);
  send(second, { type: 'join', room: 'r', clientId: 'client-b' });
  await secondJoined;
  await peerJoined;

  // The second client's connection drops: the first is told, but not "peer-left".
  const disconnected = nextMessage(first);
  second.terminate();
  assert.deepEqual(await disconnected, { type: 'peer-disconnected', graceMs: 300 });

  // A stranger cannot take the reserved place.
  const stranger = await connect(port);
  const strangerReply = nextMessage(stranger);
  send(stranger, { type: 'join', room: 'r', clientId: 'client-c' });
  assert.deepEqual(await strangerReply, { type: 'full' });

  // The same client comes back on a new connection.
  const again = await connect(port);
  const rejoined = nextMessage(again);
  const peerRejoined = nextMessage(first);
  send(again, { type: 'join', room: 'r', clientId: 'client-b' });
  assert.deepEqual(await rejoined, { type: 'joined', peers: 2, rejoined: true });
  assert.deepEqual(await peerRejoined, { type: 'peer-rejoined' });

  // Relaying works with the new connection, and the grace timer no longer fires.
  const offer = nextMessage(again);
  send(first, { type: 'offer', sdp: 'restart' });
  assert.deepEqual(await offer, { type: 'offer', sdp: 'restart' });
  let extra = null;
  first.once('message', (raw) => { extra = JSON.parse(raw.toString()); });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(extra, null);
});

test('the place is freed when the grace period ends, and at once on leave', async (t) => {
  const server = createSignalingServer(0, { reconnectGraceMs: 100 });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const port = server.address().port;
  const first = await connect(port);
  const second = await connect(port);

  const firstJoined = nextMessage(first);
  send(first, { type: 'join', room: 'g', clientId: 'a' });
  await firstJoined;
  const peerJoined = nextMessage(first);
  const secondJoined = nextMessage(second);
  send(second, { type: 'join', room: 'g', clientId: 'b' });
  await secondJoined;
  await peerJoined;

  const disconnected = nextMessage(first);
  second.terminate();
  await disconnected;
  const left = nextMessage(first);
  assert.deepEqual(await left, { type: 'peer-left' });

  // An explicit leave does not wait.
  const third = await connect(port);
  const thirdJoined = nextMessage(third);
  const peerJoinedAgain = nextMessage(first);
  send(third, { type: 'join', room: 'g', clientId: 'c' });
  assert.deepEqual(await thirdJoined, { type: 'joined', peers: 2 });
  await peerJoinedAgain;
  const leftAtOnce = nextMessage(first);
  send(third, { type: 'leave' });
  assert.deepEqual(await leftAtOnce, { type: 'peer-left' });
});
