import { AUDIO_CONSTRAINTS } from './config.js';
import { describeIceServers, hasTurn } from './ice.js';
import {
  CANDIDATE_TYPES, classifyPath, computeSample, parseCandidate, readAudioCounters, readEncryption, selectedPairFromReport,
} from './stats.js';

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

// Chrome never declares a call failed if it has no candidate pairs to try (for
// example when the peer never answers or no candidates arrive), so the call
// would sit in "connecting" forever. After this long it is ended as failed.
export const SETUP_TIMEOUT_MS = 30000;

// Phase 8: how often each peer pings the other over the chat channel to
// measure application-level round-trip time.
export const CHAT_PING_INTERVAL_MS = 2000;

// Phase 11/12: how often getStats() is read during a call. Each reading
// updates the selected path (so the badge follows a switch to another path)
// and records one RTT/jitter/loss/bitrate sample.
export const STATS_INTERVAL_MS = 1000;

// Phase 13: recovering a call whose connection dropped (Wi-Fi off and on,
// switching networks). "disconnected" often fixes itself, so ICE is only
// restarted after RECOVERY_DELAY_MS, then again every ICE_RESTART_INTERVAL_MS
// until it works or RECOVERY_TIMEOUT_MS has passed.
export const RECOVERY_DELAY_MS = 3000;
export const ICE_RESTART_INTERVAL_MS = 10000;
export const RECOVERY_TIMEOUT_MS = 45000;

// Longest chat message accepted from the peer (the input allows 1000).
const MAX_CHAT_LENGTH = 2000;

const emptyCounts = () => ({ host: 0, srflx: 0, prflx: 0, relay: 0 });

function formatCounts(counts) {
  const prflx = counts.prflx ? `, prflx ${counts.prflx}` : '';
  return `host ${counts.host}, srflx ${counts.srflx}${prflx}, relay ${counts.relay}`;
}

// One call with the other peer in the room. The caller runs start(), the
// callee feeds the received offer into handleOffer(). Outgoing SDP and ICE
// candidates go through onSignal, which main.js forwards to the server.
//
// "polite" decides who backs off when both peers send an offer at the same
// time (glare): the polite peer drops its own offer and answers instead.
//
// Phase 6 additions:
// - onLog(text, level) receives ICE diagnostics. level is 'debug' (console
//   only), 'info' or 'error'.
// - onConnectionType(pair) receives the selected candidate pair once the call
//   is connected (see selectedPairFromReport in stats.js).
// - A call that is not connected after SETUP_TIMEOUT_MS is reported to
//   onStateChange as 'failed', with the same diagnosis as an ICE failure.
//
// Phase 7: setupTimeMs is the call setup time, from the moment the offer was
// created (caller) or received (callee) until connectionState first became
// "connected". role says which of the two this peer was.
//
// Phase 8: text chat over an RTCDataChannel on the same connection.
// - onChatState(readyState) reports 'connecting', 'open' or 'closed'.
// - onChatMessage({ text, ts }) receives a message; ts is the sender's clock.
// - onChatLatency(ms) receives the round-trip time of each ping/pong.
// - sendChat(text) sends a message and returns it, or null if not open.
//
// Phase 10: iceServers is the STUN/TURN list from the signaling server (see
// ice.js). forceRelay sets iceTransportPolicy to 'relay', so this browser only
// offers TURN relay candidates and the call has to go through the TURN server.
//
// Phase 11: once connected, the selected pair is checked every
// STATS_INTERVAL_MS. Each peer sends the type of its own end over the chat
// channel ({ type: 'path' }), so both can classify the path the same way (see
// classifyPath in stats.js). onConnectionType({ pair, peer, kind, label,
// note }) is called when the pair changes or the peer's report arrives.
//
// Phase 12: every STATS_INTERVAL_MS a sample (see computeSample in stats.js)
// is added to samples and passed to onStats(sample). Each sample also has
// time (ISO), t (seconds since connected) and the connection label and kind
// at that moment. record() returns the whole call for export.
//
// Phase 13: once a call has been connected, a lost connection is recovered
// with an ICE restart (a new offer with iceRestart: true, which gathers fresh
// candidates and finds a new path). The impolite peer restarts first and the
// polite one waits twice as long, so they rarely both send an offer. While
// this runs onStateChange receives 'reconnecting'; it receives 'failed' only
// when RECOVERY_TIMEOUT_MS has passed. Each recovery is kept in recoveries.
// onSignal returns false if the message could not be sent (signaling down);
// resumeRecovery() is called when signaling is back.
export class CallSession {
  constructor({
    localStream,
    polite,
    iceServers,
    forceRelay = false,
    onSignal,
    onRemoteStream,
    onStateChange,
    onLog = () => {},
    onConnectionType = () => {},
    onChatState = () => {},
    onChatMessage = () => {},
    onChatLatency = () => {},
    onStats = () => {},
  }) {
    this.polite = polite;
    this.onSignal = onSignal;
    this.onStateChange = onStateChange;
    this.onLog = onLog;
    this.onConnectionType = onConnectionType;
    this.onChatState = onChatState;
    this.onChatMessage = onChatMessage;
    this.onChatLatency = onChatLatency;
    this.onStats = onStats;
    this.pingTimer = null;
    this.statsTimer = null;
    this.polling = false;
    this.path = null;
    this.peerPath = null;
    this.lastCounters = null;
    this.samples = [];
    this.startedAtIso = new Date().toISOString();
    this.connectedAt = null;
    this.encryptionLogged = false;
    this.recovery = null; // { startedAt, restarts, timer } while recovering
    this.recoveries = [];
    this.pendingCandidates = [];
    this.localCounts = emptyCounts();
    this.remoteCounts = emptyCounts();
    this.startedAt = performance.now();
    this.announced = false;
    this.diagnosed = false;
    this.closed = false;
    this.role = null;
    this.setupStartedAt = null;
    this.setupTimeMs = null;
    this.setupTimer = setTimeout(() => this.setupTimedOut(), SETUP_TIMEOUT_MS);
    this.iceServers = iceServers;
    this.forceRelay = forceRelay;

    this.pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: forceRelay ? 'relay' : 'all',
    });
    localStream.getTracks().forEach((track) => this.pc.addTrack(track, localStream));

    this.pc.ontrack = (event) => onRemoteStream(event.streams[0]);

    // The chat channel must exist before createOffer(), otherwise the offer
    // has no data (SCTP) section and the channel can never open. Both peers
    // create the same pre-negotiated channel (id 0) here, instead of the
    // caller creating it and the callee waiting for ondatachannel. That way
    // there is exactly one channel even when both peers press Start Call at
    // once (glare), and the callee does not depend on an extra event.
    this.chat = this.pc.createDataChannel('chat', { negotiated: true, id: 0, ordered: true });
    this.chat.onopen = () => {
      this.log('Chat channel open');
      this.onChatState('open');
      this.pingTimer = setInterval(() => this.sendChatData({ type: 'ping', t: performance.now() }), CHAT_PING_INTERVAL_MS);
      this.sendChatData({ type: 'ping', t: performance.now() });
      this.sendPathReport();
    };
    this.chat.onclose = () => {
      clearInterval(this.pingTimer);
      this.log('Chat channel closed');
      this.onChatState('closed');
      // Phase 13: the channel only closes when the peer closed its connection
      // (a network drop does not close it). That also ends calls whose hangup
      // message was lost because the signaling connection was down.
      if (this.setupTimeMs !== null) {
        this.log('The peer closed the connection');
        this.onStateChange('closed');
      }
    };
    this.chat.onmessage = (event) => this.handleChatData(event.data);

    this.pc.onicecandidate = (event) => {
      // A null candidate means gathering finished; the server only relays real ones.
      if (!event.candidate) return;
      this.noteCandidate('local', event.candidate);
      onSignal({ type: 'candidate', candidate: event.candidate.toJSON() });
    };

    // Fired when a STUN/TURN server cannot be reached. Browsers also report
    // this for IPv6 or unreachable interfaces even when the call still works,
    // so it is information, not necessarily a failure.
    this.pc.onicecandidateerror = (event) => {
      // 401 from a TURN server means the login was refused. Browsers may also
      // report the normal 401 challenge that comes before a successful login,
      // so it only matters if no relay candidate appears.
      const hint = event.errorCode === 401 && /^turns?:/.test(event.url ?? '')
        ? ' (TURN login refused: wrong or expired credentials, if no relay candidate follows)'
        : '';
      this.log(
        `ICE server error ${event.errorCode} for ${event.url || 'a local address'}: ${event.errorText || 'no details'}${hint}`,
      );
    };

    this.pc.onicegatheringstatechange = () => {
      const state = this.pc.iceGatheringState;
      this.log(`ICE gathering state: ${state} (${this.elapsed()})`);
      if (state === 'complete') this.summariseLocalCandidates();
    };

    this.pc.oniceconnectionstatechange = () => {
      const state = this.pc.iceConnectionState;
      // A call that was connected before can be recovered (Phase 13).
      const recoverable = this.setupTimeMs !== null;
      this.log(`ICE connection state: ${state} (${this.elapsed()})`, state === 'failed' && !recoverable ? 'error' : 'info');
      if (!recoverable) {
        if (state === 'failed') this.diagnoseFailure();
      } else if (state === 'disconnected' || state === 'failed') {
        this.connectionLost(state);
      } else if (state === 'connected' || state === 'completed') {
        this.connectionRestored();
      }
    };

    this.pc.onconnectionstatechange = () => {
      const state = this.pc.connectionState;
      if (state === 'failed' && this.setupTimeMs !== null) {
        // Not the end of the call yet: the ICE restarts may still work.
        onStateChange('reconnecting');
        return;
      }
      if (state === 'connected' || state === 'failed') clearTimeout(this.setupTimer);
      if (state === 'connected') {
        this.log(`Connected ${this.elapsed()} after the call started`);
        // Only the first connection counts; a later reconnect is not setup.
        if (this.setupTimeMs === null) {
          this.setupTimeMs = Math.round(performance.now() - (this.setupStartedAt ?? this.startedAt));
          this.connectedAt = Date.now();
          const from = this.role === 'callee' ? 'offer received' : 'offer created';
          this.log(`Call setup time: ${this.setupTimeMs} ms (${this.role ?? 'caller'}, from ${from} to connected)`);
        }
        this.watchStats();
      }
      // Explain a failure before onStateChange tears the call down.
      if (state === 'failed') this.diagnoseFailure();
      onStateChange(state);
    };
  }

  log(text, level = 'info') {
    if (!this.closed) this.onLog(text, level);
  }

  elapsed() {
    return `+${Math.round(performance.now() - this.startedAt)} ms`;
  }

  // Logs which ICE servers are in use, once per call.
  announce() {
    if (this.announced) return;
    this.announced = true;
    this.log(`ICE servers: ${describeIceServers(this.iceServers)}`);
    if (this.forceRelay) this.log('Forced TURN relay: only relay candidates are gathered (iceTransportPolicy "relay")');
  }

  // Counts a candidate by type and logs it to the console. Local candidates
  // come from this browser, remote candidates arrive through signaling.
  noteCandidate(side, candidate) {
    const info = parseCandidate(candidate);
    const counts = side === 'local' ? this.localCounts : this.remoteCounts;
    counts[info.type] = (counts[info.type] ?? 0) + 1;
    this.log(`${side} ICE candidate: ${info.type} ${info.protocol} ${info.address}:${info.port}`, 'debug');
  }

  summariseLocalCandidates() {
    this.log(`Local candidates: ${formatCounts(this.localCounts)}`);
    if (hasTurn(this.iceServers) && this.localCounts.relay === 0) {
      this.log(
        'Warning: no relay candidates. The TURN server was not reachable or refused the login '
        + '(check the server address, the firewall ports and the credentials).',
        'error',
      );
    }
    // With a forced relay no srflx candidates are gathered on purpose.
    if (!this.forceRelay && this.localCounts.srflx === 0) {
      this.log(
        'Warning: no srflx candidates. The STUN server was not reachable from this device, '
        + 'so only addresses on the local network can be offered to the peer.',
        'error',
      );
    }
  }

  async start() {
    this.announce();
    this.role = 'caller';
    this.setupStartedAt = performance.now();
    await this.makeOffer();
  }

  // Returns false if the offer could not be sent.
  async makeOffer(options = {}) {
    // signalingState stays "stable" until setLocalDescription finishes, so
    // this flag is what tells handleOffer that our own offer is in progress.
    this.makingOffer = true;
    try {
      // An earlier offer that was never answered (for example sent while the
      // signaling connection was down) has to be withdrawn first.
      if (this.pc.signalingState === 'have-local-offer') {
        await this.pc.setLocalDescription({ type: 'rollback' });
      }
      const offer = await this.pc.createOffer(options);
      await this.pc.setLocalDescription(offer);
      return this.onSignal({ type: 'offer', sdp: offer.sdp }) !== false;
    } finally {
      this.makingOffer = false;
    }
  }

  // Returns false if the offer was ignored because of glare.
  async handleOffer(sdp) {
    this.announce();
    const receivedAt = performance.now();
    const collision = this.makingOffer || this.pc.signalingState !== 'stable';
    if (collision && !this.polite) return false;
    if (this.setupTimeMs === null) {
      // We answer this offer, so we are the callee, even if we had started an
      // offer of our own that is now being rolled back.
      this.role = 'callee';
      this.setupStartedAt = receivedAt;
    } else if (this.recovery) {
      // The peer is restarting ICE; give its restart time before sending our own.
      this.scheduleRestart(ICE_RESTART_INTERVAL_MS);
    }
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
  // starts sending them right after its offer). addIceCandidate would reject
  // them, so queue those until setRemoteDescription has run.
  async handleCandidate(candidate) {
    if (!candidate?.candidate) return; // end-of-candidates marker, nothing to add
    this.noteCandidate('remote', candidate);
    if (!this.pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      this.log(`Queued remote candidate (${this.pendingCandidates.length} waiting for the remote description)`, 'debug');
      return;
    }
    await this.addCandidate(candidate);
  }

  async flushCandidates() {
    const queued = this.pendingCandidates;
    this.pendingCandidates = [];
    if (queued.length) this.log(`Adding ${queued.length} queued remote candidate(s)`, 'debug');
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

  // Once connected, read getStats() every STATS_INTERVAL_MS for the path and
  // the audio statistics. The selected pair can take a moment to show up, and
  // it can change later.
  watchStats() {
    if (this.statsTimer) return; // a reconnect after "disconnected" keeps the same timer
    this.pollStats();
    this.statsTimer = setInterval(() => this.pollStats(), STATS_INTERVAL_MS);
  }

  async pollStats() {
    if (this.closed || this.polling) return;
    this.polling = true;
    let report;
    try {
      report = await this.pc.getStats();
    } catch (error) {
      this.log(`Could not read connection statistics: ${error.message}`, 'debug');
      return;
    } finally {
      this.polling = false;
    }
    if (this.closed) return;

    const pair = selectedPairFromReport(report);
    if (pair) this.updatePath(pair);
    if (!this.encryptionLogged) this.logEncryption(report);
    // An ICE restart sent while ICE still looked connected changes no ICE
    // state, so notice here that it was answered and the path works.
    if (this.recovery?.restarts > 0 && this.pc.signalingState === 'stable'
      && ['connected', 'completed'].includes(this.pc.iceConnectionState)) {
      this.connectionRestored();
    }

    // Samples keep being recorded while the connection is interrupted, so a
    // drop shows up as zero bitrate in the export.
    const counters = readAudioCounters(report);
    const sample = computeSample(counters, this.lastCounters, pair?.rttMs ?? null);
    this.lastCounters = counters;
    if (!sample) return;
    const { label, kind } = this.path ? classifyPath(this.path, this.peerPath) : { label: null, kind: null };
    const now = Date.now();
    const timed = {
      time: new Date(now).toISOString(),
      t: Math.round((now - (this.connectedAt ?? now)) / 100) / 10,
      connection: label,
      kind,
      ...sample,
    };
    this.samples.push(timed);
    this.onStats(timed);
  }

  updatePath(pair) {
    const previous = this.path;
    this.path = pair; // also keeps the RTT current
    if (pair.key === previous?.key) return;

    if (!previous) {
      this.log(`Candidates seen: local (${formatCounts(this.localCounts)}); remote (${formatCounts(this.remoteCounts)})`);
    } else {
      const describe = (p) => `${p.localType} ${p.local} ↔ ${p.remoteType} ${p.remote}`;
      this.log(`Path changed from ${describe(previous)} to ${describe(pair)}`);
    }
    this.sendPathReport();
    this.reportPath();
  }

  // Tells the peer what kind of candidate our end of the path is. Only the
  // type and whether the address is private are sent, not the address.
  sendPathReport() {
    if (!this.path) return;
    this.sendChatData({ type: 'path', localType: this.path.localType, localPrivate: this.path.localPrivate });
  }

  reportPath() {
    this.onConnectionType({ pair: this.path, peer: this.peerPath, ...classifyPath(this.path, this.peerPath) });
  }

  // Phase 12: everything measured in this call, for the export. The call's
  // connection type is the one most samples had.
  record() {
    const counts = new Map();
    for (const { connection, kind } of this.samples) {
      if (!connection) continue;
      const entry = counts.get(connection) ?? { connection, kind, count: 0 };
      entry.count += 1;
      counts.set(connection, entry);
    }
    const main = [...counts.values()].sort((a, b) => b.count - a.count)[0];
    return {
      startedAt: this.startedAtIso,
      role: this.role ?? 'caller',
      forceRelay: this.forceRelay,
      setupTimeMs: this.setupTimeMs,
      connection: main?.connection ?? null,
      kind: main?.kind ?? null,
      recoveries: this.recoveries,
      samples: this.samples,
    };
  }

  // Phase 13: WebRTC always encrypts. The DTLS handshake runs over the ICE
  // path and its keys protect the audio (SRTP) and the chat (SCTP over DTLS).
  // The certificate fingerprint is the a=fingerprint line in the SDP, which is
  // how each peer checks it is talking to the browser that sent the offer.
  logEncryption(report) {
    const encryption = readEncryption(report);
    if (!encryption) return;
    this.encryptionLogged = true;
    const fingerprint = encryption.fingerprint ? ` Local certificate (a=fingerprint in the SDP): ${encryption.fingerprint}` : '';
    this.log(`Encrypted: ${encryption.dtlsVersion} (${encryption.dtlsCipher}), audio SRTP (${encryption.srtpCipher}).${fingerprint}`);
  }

  // ---- Phase 13: recovery -----------------------------------------------

  connectionLost(state) {
    if (this.recovery) return;
    this.recovery = { startedAt: performance.now(), restarts: 0, timer: null };
    this.log(`Connection lost (ICE ${state}). Trying to recover…`, 'error');
    // The polite peer waits longer, so normally only one side restarts.
    this.scheduleRestart(this.polite ? RECOVERY_DELAY_MS * 2 : RECOVERY_DELAY_MS);
  }

  connectionRestored() {
    const { recovery } = this;
    if (!recovery) return;
    clearTimeout(recovery.timer);
    this.recovery = null;
    const durationMs = Math.round(performance.now() - recovery.startedAt);
    this.recoveries.push({ at: new Date().toISOString(), durationMs, iceRestarts: recovery.restarts });
    this.log(`Connection recovered after ${durationMs} ms (${recovery.restarts} ICE restart${recovery.restarts === 1 ? '' : 's'})`);
  }

  scheduleRestart(delayMs) {
    if (!this.recovery) return;
    clearTimeout(this.recovery.timer);
    this.recovery.timer = setTimeout(() => this.restartIce(), delayMs);
  }

  async restartIce() {
    const { recovery } = this;
    if (this.closed || !recovery) return;
    if (performance.now() - recovery.startedAt > RECOVERY_TIMEOUT_MS) {
      this.recovery = null;
      this.log(`Could not recover the connection within ${RECOVERY_TIMEOUT_MS / 1000} s (${recovery.restarts} ICE restarts)`, 'error');
      this.onStateChange('failed');
      return;
    }
    // Try again later if this restart does not bring the connection back.
    this.scheduleRestart(ICE_RESTART_INTERVAL_MS);
    try {
      const sent = await this.makeOffer({ iceRestart: true });
      if (sent) {
        recovery.restarts += 1;
        this.log(`ICE restart ${recovery.restarts}: sent a new offer to find a new path`);
      } else {
        this.log('ICE restart postponed: the signaling connection is down');
      }
    } catch (error) {
      this.log(`ICE restart failed: ${error.message}`, 'error');
    }
  }

  // Signaling is back after an outage. Offers sent meanwhile were lost, so
  // restart now (the polite peer a little later) if the call still needs it.
  resumeRecovery() {
    if (this.recovery) this.scheduleRestart(this.polite ? RECOVERY_DELAY_MS : 0);
  }

  setupTimedOut() {
    if (this.closed || this.pc.connectionState === 'connected') return;
    this.log(
      `Call setup timed out after ${SETUP_TIMEOUT_MS / 1000} s `
      + `(signaling: ${this.pc.signalingState}, ICE: ${this.pc.iceConnectionState})`,
      'error',
    );
    this.diagnoseFailure();
    this.onStateChange('failed');
  }

  // Explains why ICE failed, using the candidate counts from both sides.
  diagnoseFailure() {
    if (this.diagnosed) return;
    this.diagnosed = true;

    const local = this.localCounts;
    const remote = this.remoteCounts;
    const remoteTotal = remote.host + remote.srflx + remote.prflx + remote.relay;
    const turn = hasTurn(this.iceServers);
    let reason;
    if (!this.pc.remoteDescription) {
      reason = 'The peer never answered (no SDP answer arrived). Check that the peer is still in the room and its signaling connection is up.';
    } else if (remoteTotal === 0 && !(this.forceRelay && local.relay === 0)) {
      // With a forced relay and no relay candidate of our own, the TURN login
      // below is the real problem; the peer may have hit the same one.
      reason = 'No candidates arrived from the peer, so check the signaling connection.';
    } else if (turn && local.relay === 0) {
      reason = 'This device got no relay candidate: the TURN server was unreachable (UDP/TCP 3478 blocked) '
        + 'or refused the login (wrong or expired credentials).';
    } else if (turn && (this.forceRelay || remote.relay > 0)) {
      reason = 'TURN gave out relay addresses but no path through the relay worked. Check that UDP 49152-65535 '
        + 'is open in the cloud firewall and on the server itself (iptables), so coturn can carry the media.';
    } else if (local.srflx === 0) {
      reason = 'This device found no srflx candidate: the STUN server was unreachable (UDP is probably blocked on this network).';
    } else if (remote.srflx === 0) {
      reason = 'The peer found no srflx candidate: its STUN server was unreachable (UDP is probably blocked on its network).';
    } else {
      reason = 'Both sides found public (srflx) addresses but the direct path still failed. '
        + 'This points to a symmetric NAT or carrier-grade NAT, which STUN alone cannot traverse. A TURN relay is needed.';
    }
    this.log(
      `ICE failed (${this.elapsed()}). Local: ${formatCounts(local)}. Remote: ${formatCounts(remote)}. ${reason}`,
      'error',
    );
  }

  sendChatData(message) {
    if (this.chat.readyState !== 'open') return false;
    this.chat.send(JSON.stringify(message));
    return true;
  }

  sendChat(text) {
    const message = { type: 'chat', text, ts: Date.now() };
    return this.sendChatData(message) ? message : null;
  }

  // Everything on the channel is JSON with a type. Anything else is ignored,
  // so a misbehaving peer cannot break the page.
  handleChatData(data) {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message?.type === 'chat' && typeof message.text === 'string') {
      const ts = Number.isFinite(message.ts) ? message.ts : Date.now();
      this.onChatMessage({ text: message.text.slice(0, MAX_CHAT_LENGTH), ts });
    } else if (message?.type === 'ping' && Number.isFinite(message.t)) {
      this.sendChatData({ type: 'pong', t: message.t });
    } else if (message?.type === 'pong' && Number.isFinite(message.t)) {
      // t is our own performance.now() echoed back, so no clock sync is needed.
      this.onChatLatency(Math.round(performance.now() - message.t));
    } else if (message?.type === 'path' && CANDIDATE_TYPES.includes(message.localType)) {
      const localPrivate = typeof message.localPrivate === 'boolean' ? message.localPrivate : null;
      if (this.peerPath?.localType === message.localType && this.peerPath.localPrivate === localPrivate) return;
      this.peerPath = { localType: message.localType, localPrivate };
      if (this.path) this.reportPath();
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.setupTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.statsTimer);
    clearTimeout(this.recovery?.timer);
    this.chat.onopen = null;
    this.chat.onclose = null;
    this.chat.onmessage = null;
    this.pc.ontrack = null;
    this.pc.onicecandidate = null;
    this.pc.onicecandidateerror = null;
    this.pc.onicegatheringstatechange = null;
    this.pc.oniceconnectionstatechange = null;
    this.pc.onconnectionstatechange = null;
    this.pc.close();
  }
}