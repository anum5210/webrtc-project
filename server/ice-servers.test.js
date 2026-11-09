const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const path = require('node:path');
const test = require('node:test');
const { buildIceServers, timeLimitedCredentials, turnConfigFromEnv } = require('./ice-servers');
const { createSignalingServer } = require('./signaling');

test('time-limited credentials follow the coturn TURN REST API format', () => {
  const now = Date.UTC(2026, 10, 9, 12, 0, 0);
  const { username, credential, expiresAt } = timeLimitedCredentials('s3cret', 3600, now);

  const expiry = now / 1000 + 3600;
  assert.equal(username, `${expiry}:webrtc`);
  assert.equal(expiresAt, expiry * 1000);
  // coturn checks base64(HMAC-SHA1(static-auth-secret, username)).
  assert.equal(credential, crypto.createHmac('sha1', 's3cret').update(username).digest('base64'));
});

test('without TURN settings the page gets public STUN only', () => {
  assert.equal(turnConfigFromEnv({}), null);
  const { iceServers, expiresAt } = buildIceServers(null);
  assert.equal(expiresAt, null);
  assert.equal(iceServers.length, 1);
  assert.ok([].concat(iceServers[0].urls).every((url) => url.startsWith('stun:')));
  assert.equal(iceServers[0].credential, undefined);
});

test('fixed credentials are passed through and never expire', () => {
  const turn = turnConfigFromEnv({ TURN_HOST: '203.0.113.10', TURN_USER: 'webrtcuser', TURN_PASSWORD: 'pw' });
  assert.deepEqual(buildIceServers(turn), {
    iceServers: [
      { urls: 'stun:203.0.113.10:3478' },
      {
        urls: ['turn:203.0.113.10:3478?transport=udp', 'turn:203.0.113.10:3478?transport=tcp'],
        username: 'webrtcuser',
        credential: 'pw',
      },
    ],
    expiresAt: null,
  });
});

test('TURN_SECRET wins over a fixed user and invalid settings are rejected', () => {
  const turn = turnConfigFromEnv({
    TURN_HOST: 'turn.example.org', TURN_PORT: '3479', TURN_SECRET: 'x', TURN_USER: 'u', TURN_PASSWORD: 'p', TURN_TTL: '600',
  });
  assert.deepEqual(turn, { host: 'turn.example.org', port: 3479, secret: 'x', ttlSeconds: 600 });

  assert.throws(() => turnConfigFromEnv({ TURN_HOST: '203.0.113.10' }), /TURN_SECRET/);
  assert.throws(() => turnConfigFromEnv({ TURN_HOST: '203.0.113.10', TURN_SECRET: 'x', TURN_PORT: '70000' }), /TURN_PORT/);
  assert.throws(() => turnConfigFromEnv({ TURN_HOST: '203.0.113.10', TURN_SECRET: 'x', TURN_TTL: '5' }), /TURN_TTL/);
});

test('GET /ice-servers returns fresh, uncached credentials next to the client files', async (t) => {
  const turn = { host: '203.0.113.10', port: 3478, secret: 's3cret', ttlSeconds: 600 };
  const server = createSignalingServer(0, { staticDir: path.join(__dirname, '..', 'client'), turn });
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const before = Date.now();
  const response = await fetch(`${base}/ice-servers`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.iceServers[0].urls, 'stun:203.0.113.10:3478');
  const relay = body.iceServers[1];
  assert.match(relay.username, /^\d+:webrtc$/);
  assert.equal(relay.credential, crypto.createHmac('sha1', 's3cret').update(relay.username).digest('base64'));
  assert.ok(body.expiresAt >= before + 599000 && body.expiresAt <= Date.now() + 600000);

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>/);
});
