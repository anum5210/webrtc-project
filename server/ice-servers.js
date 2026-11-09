const crypto = require('crypto');

// ICE server list handed to the browser by GET /ice-servers (Phase 10).
//
// The TURN password must not be written into client/js/config.js: that file
// is committed to Git and downloaded by every visitor. The signaling server
// reads the TURN settings from environment variables instead and gives them
// to the page when it asks.
//
// Two ways to authenticate with coturn:
// - Time-limited credentials (recommended). coturn runs with use-auth-secret
//   and static-auth-secret=<TURN_SECRET>. For every request this server makes
//   a username "<expiry unix time>:<name>" and a password
//   base64(HMAC-SHA1(TURN_SECRET, username)). coturn computes the same HMAC
//   and refuses the login once the expiry time has passed, so a password
//   copied from the page stops working on its own. The secret never leaves
//   the two servers.
// - A fixed username and password (coturn's user= line). Simpler, but the
//   password works until it is changed on the server.

const PUBLIC_STUN = { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] };
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const CREDENTIAL_NAME = 'webrtc';

// Reads the settings from environment variables. Returns null when TURN_HOST
// is not set, which leaves the client on public STUN only (as in Phase 6).
//
//   TURN_HOST      public IP or host name of the coturn server (required)
//   TURN_PORT      STUN/TURN port                     (default 3478)
//   TURN_SECRET    shared secret for time-limited credentials
//   TURN_USER      fixed username, used when TURN_SECRET is not set
//   TURN_PASSWORD  fixed password, used when TURN_SECRET is not set
//   TURN_TTL       lifetime of time-limited credentials in seconds (default 86400)
function turnConfigFromEnv(env = process.env) {
  const host = env.TURN_HOST?.trim();
  if (!host) return null;

  const port = Number(env.TURN_PORT || 3478);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('TURN_PORT must be an integer between 1 and 65535.');
  }
  const ttlSeconds = Number(env.TURN_TTL || DEFAULT_TTL_SECONDS);
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60) {
    throw new Error('TURN_TTL must be a whole number of seconds, at least 60.');
  }

  if (env.TURN_SECRET) {
    return { host, port, secret: env.TURN_SECRET, ttlSeconds };
  }
  if (env.TURN_USER && env.TURN_PASSWORD) {
    return { host, port, username: env.TURN_USER, password: env.TURN_PASSWORD };
  }
  throw new Error('TURN_HOST is set, so set TURN_SECRET, or TURN_USER and TURN_PASSWORD, as well.');
}

// coturn's TURN REST API credentials (see use-auth-secret in turnserver.conf).
function timeLimitedCredentials(secret, ttlSeconds, now = Date.now()) {
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const username = `${expiry}:${CREDENTIAL_NAME}`;
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential, expiresAt: expiry * 1000 };
}

// Returns the body of the /ice-servers response:
//   { iceServers: [...], expiresAt: <ms since 1970> | null }
// expiresAt is null when the credentials do not expire (or there are none).
function buildIceServers(turn, now = Date.now()) {
  if (!turn) return { iceServers: [PUBLIC_STUN], expiresAt: null };

  const address = `${turn.host}:${turn.port}`;
  const { username, credential, expiresAt } = turn.secret
    ? timeLimitedCredentials(turn.secret, turn.ttlSeconds, now)
    : { username: turn.username, credential: turn.password, expiresAt: null };

  return {
    iceServers: [
      { urls: `stun:${address}` },
      {
        // UDP first; TCP is the fallback for networks that block UDP.
        urls: [`turn:${address}?transport=udp`, `turn:${address}?transport=tcp`],
        username,
        credential,
      },
    ],
    expiresAt,
  };
}

// HTTP handler for GET /ice-servers.
function createIceServersHandler(turn) {
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return;
    }
    const body = JSON.stringify(buildIceServers(turn));
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      // Every response carries fresh credentials, so never cache it.
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}

module.exports = { buildIceServers, createIceServersHandler, timeLimitedCredentials, turnConfigFromEnv };
