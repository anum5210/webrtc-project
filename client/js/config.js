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

// Temporary public STUN server. Phase 9/10 replace this with our own coturn
// STUN + TURN server.
export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
];
