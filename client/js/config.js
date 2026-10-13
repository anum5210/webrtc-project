// Signaling server address. Defaults to port 8080 on the host that served the
// page, so the same build works on localhost and on a LAN/VPS deployment.
// Override with ?signal=ws://host:port in the page URL.
const params = new URLSearchParams(window.location.search);
const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
const host = window.location.hostname || 'localhost';

export const SIGNALING_URL = params.get('signal') || `${wsProtocol}://${host}:8080`;

export const AUDIO_CONSTRAINTS = {
  audio: { echoCancellation: true, noiseSuppression: true },
  video: false,
};

// ICE servers are added in Phase 5 (STUN) and Phase 10 (TURN).
export const ICE_SERVERS = [];
