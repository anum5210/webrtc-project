import { ICE_SERVERS, ICE_SERVERS_URL } from './config.js';

// Phase 10: fetches the STUN/TURN servers (with TURN credentials) from the
// signaling server and keeps the latest list for new calls.
//
// Time-limited credentials expire (24 hours by default), so the list is loaded
// again when joining a room, and refreshed in the background for the next call
// once half its lifetime has passed. A call keeps the credentials it started
// with.

let current = { iceServers: ICE_SERVERS, expiresAt: null, fetchedAt: 0, fromServer: false };
let refreshing = null;

export async function loadIceServers() {
  try {
    const response = await fetch(ICE_SERVERS_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    if (!Array.isArray(body?.iceServers) || body.iceServers.length === 0) {
      throw new Error('the response has no ICE servers');
    }
    current = {
      iceServers: body.iceServers,
      expiresAt: Number.isFinite(body.expiresAt) ? body.expiresAt : null,
      fetchedAt: Date.now(),
      fromServer: true,
    };
    return current;
  } catch (error) {
    // Keep the last good list if there is one, otherwise the public STUN fallback.
    return { ...current, error: error.message };
  }
}

// The list to use for a call that starts now. Never waits: a callee has to
// create its connection as soon as the offer arrives.
export function currentIceServers() {
  const { expiresAt, fetchedAt } = current;
  if (expiresAt !== null && Date.now() > fetchedAt + (expiresAt - fetchedAt) / 2 && !refreshing) {
    refreshing = loadIceServers().finally(() => { refreshing = null; });
  }
  return current;
}

// "turn:203.0.113.10:3478?transport=udp" etc., for the event log. Never
// includes the credentials.
export function describeIceServers(iceServers) {
  return iceServers.flatMap((server) => [].concat(server.urls)).join(', ');
}

export function hasTurn(iceServers) {
  return iceServers.some((server) => [].concat(server.urls).some((url) => /^turns?:/.test(url)));
}
