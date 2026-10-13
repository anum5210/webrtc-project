// Signaling server address. Override with ?signal=ws://host:port in the page
// URL.
//
// - Phase 6 (recommended): the signaling server also serves this page, so the
//   WebSocket lives on the same host and port as the page. That works on
//   localhost:8080 and through an HTTPS tunnel (wss:// on the tunnel host).
// - Phases 3-5: the page was served by a separate static server on port 3000
//   and the signaling server ran on port 8080.
const params = new URLSearchParams(window.location.search);
const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';

function defaultSignalingUrl() {
  const { hostname, host, port } = window.location;
  if (port === '3000') return `${wsProtocol}://${hostname}:8080`;
  return `${wsProtocol}://${host || 'localhost:8080'}`;
}

export const SIGNALING_URL = params.get('signal') || defaultSignalingUrl();

export const AUDIO_CONSTRAINTS = {
  audio: { echoCancellation: true, noiseSuppression: true },
  video: false,
};

// Public STUN servers (Google). STUN only tells a peer its public address, so
// it cannot help when both sides are behind strict NATs. Phase 9/10 add our
// own coturn STUN + TURN server here.
export const ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];