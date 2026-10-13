import { AUDIO_CONSTRAINTS } from './config.js';

// Microphone capture. RTCPeerConnection logic is added here in Phase 5.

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
