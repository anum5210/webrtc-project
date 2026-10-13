import { AUDIO_CONSTRAINTS, ICE_SERVERS } from './config.js';

export async function getLocalAudio() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access needs HTTPS or http://localhost.');
  }
  return navigator.mediaDevices.getUserMedia(AUDIO_CONSTRAINTS);
}

export function stopStream(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

// Calls onLevel with a 0..1 loudness value on every animation frame so the UI
// can show that the microphone is live. Returns a function that stops it.
export function watchAudioLevel(stream, onLevel) {
  const audioContext = new AudioContext();
  const source = audioContext.createMediaStreamSource(stream);
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);

  const samples = new Float32Array(analyser.fftSize);
  let frame = 0;

  const tick = () => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const rms = Math.sqrt(sum / samples.length);
    onLevel(Math.min(1, rms * 4));
    frame = requestAnimationFrame(tick);
  };
  tick();

  return () => {
    cancelAnimationFrame(frame);
    source.disconnect();
    audioContext.close();
    onLevel(0);
  };
}

// One call with the other peer in the room. The caller runs start(), the
// callee feeds the received offer into handleOffer(). Outgoing SDP and ICE
// candidates go through onSignal, which main.js forwards to the server.
//
// "polite" decides who backs off when both peers send an offer at the same
// time (glare): the polite peer drops its own offer and answers instead.
export class CallSession {
  constructor({ localStream, polite, onSignal, onRemoteStream, onStateChange }) {
    this.polite = polite;
    this.onSignal = onSignal;
    this.pendingCandidates = [];

    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    localStream.getTracks().forEach((track) => this.pc.addTrack(track, localStream));

    this.pc.ontrack = (event) => onRemoteStream(event.streams[0]);
    this.pc.onicecandidate = (event) => {
      // A null candidate means gathering finished; the server only relays real ones.
      if (event.candidate) onSignal({ type: 'candidate', candidate: event.candidate.toJSON() });
    };
    this.pc.onconnectionstatechange = () => onStateChange(this.pc.connectionState);
  }

  async start() {
    // signalingState stays "stable" until setLocalDescription finishes, so
    // this flag is what tells handleOffer that our own offer is in progress.
    this.makingOffer = true;
    try {
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      this.onSignal({ type: 'offer', sdp: offer.sdp });
    } finally {
      this.makingOffer = false;
    }
  }

  // Returns false if the offer was ignored because of glare.
  async handleOffer(sdp) {
    const collision = this.makingOffer || this.pc.signalingState !== 'stable';
    if (collision && !this.polite) return false;
    // On collision the polite peer's own offer is rolled back implicitly by
    // setRemoteDescription (supported in Chrome, Edge, Firefox and Safari).
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    await this.flushCandidates();
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this.onSignal({ type: 'answer', sdp: answer.sdp });
    return true;
  }

  async handleAnswer(sdp) {
    if (this.pc.signalingState !== 'have-local-offer') return;
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
    await this.flushCandidates();
  }

  // Candidates can arrive before the remote description is set (the peer
  // starts sending them right after its offer). Queue those until it is.
  async handleCandidate(candidate) {
    if (!this.pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    await this.addCandidate(candidate);
  }

  async flushCandidates() {
    const queued = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const candidate of queued) {
      await this.addCandidate(candidate);
    }
  }

  // A candidate from an offer that was dropped during glare no longer matches
  // the current session. That is harmless, so it is logged and skipped.
  async addCandidate(candidate) {
    try {
      await this.pc.addIceCandidate(candidate);
    } catch (error) {
      console.warn('Skipping ICE candidate:', error.message);
    }
  }

  close() {
    this.pc.ontrack = null;
    this.pc.onicecandidate = null;
    this.pc.onconnectionstatechange = null;
    this.pc.close();
  }
}
