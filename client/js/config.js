// Signaling server address. Override with ?signal=ws://host:port in the page
// URL.
//
// - Phase 6 (recommended): the signaling server also serves this page, so the
//   WebSocket lives on the same host and port as the page. That works on
//   localhost:8081 and through an HTTPS tunnel (wss:// on the tunnel host).
// - Phases 3-5: the page was served by a separate static server on port 3000
//   and the signaling server ran on port 8081.
const params = new URLSearchParams(window.location.search);
const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';

function defaultSignalingUrl() {
  const { hostname, host, port } = window.location;
  if (port === '3000') return `${wsProtocol}://${hostname}:8081`;
  return `${wsProtocol}://${host || 'localhost:8081'}`;
}

export const SIGNALING_URL = params.get('signal') || defaultSignalingUrl();

export const AUDIO_CONSTRAINTS = {
  audio: { echoCancellation: true, noiseSuppression: true },
  video: false,
};

// Phase 10: the STUN/TURN servers come from the signaling server
// (GET /ice-servers), which reads our coturn address and credentials from its
// environment variables. They are not written here because this file is in
// Git and is downloaded by every visitor, so a TURN password in it would let
// anyone relay traffic through our server. See ice.js.
export const ICE_SERVERS_URL = new URL('/ice-servers', SIGNALING_URL.replace(/^ws/, 'http')).href;

// Used when /ice-servers cannot be reached, for example when the page is
// served by the old static server on port 3000. Public STUN (Google) only, so
// calls behind strict NATs can fail.
export const ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

// Start with "Force TURN relay" ticked when the page URL has ?relay=1.
export const FORCE_RELAY = params.get('relay') === '1';