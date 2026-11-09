// Helpers for reading ICE candidates and the connection statistics of an
// RTCPeerConnection. Phase 6 uses them to show which kind of path a call
// ended up on, Phase 11 classifies that path (classifyPath), and Phase 12
// turns the audio counters into RTT, jitter, loss and bitrate samples.
//
// Candidate types, as WebRTC reports them:
//   host  - an address on the device itself (same machine or same LAN)
//   srflx - "server reflexive": the public address a STUN server saw
//   prflx - "peer reflexive": an address learned from the other peer's
//           connectivity checks instead of through signaling. It can be a NAT
//           mapping, but it also appears on a LAN when a candidate arrives
//           late, so on its own it does not prove that STUN was needed.
//           The two peers can therefore show different badges for one call.
//   relay - an address on a TURN server; the media is relayed through it

export const CANDIDATE_TYPES = ['host', 'srflx', 'prflx', 'relay'];

// Accepts an RTCIceCandidate or the JSON object that came through signaling
// ({ candidate: "candidate:... typ srflx ...", sdpMid, ... }) and returns the
// parts worth logging.
export function parseCandidate(candidate) {
  const parts = (candidate?.candidate ?? '').split(' ');
  // candidate:<foundation> <component> <protocol> <priority> <address> <port> typ <type> ...
  const typIndex = parts.indexOf('typ');
  return {
    type: candidate?.type ?? (typIndex >= 0 ? parts[typIndex + 1] : 'unknown'),
    protocol: candidate?.protocol ?? parts[2]?.toLowerCase() ?? '?',
    address: candidate?.address ?? parts[4] ?? '?',
    port: candidate?.port ?? parts[5] ?? '?',
  };
}

function describeEndpoint(stat) {
  const address = stat.address ?? stat.ip ?? stat.ipAddress ?? '?';
  const port = stat.port ?? stat.portNumber ?? '?';
  return `${address}:${port}`;
}

// Returns the candidate pair the connection is actually using, or null if
// none has been selected yet. stats is a getStats() report (Phase 12 reads
// one report per second for both the path and the audio statistics).
export function selectedPairFromReport(stats) {
  let pair = null;
  for (const stat of stats.values()) {
    // Chrome, Edge and Safari point at the selected pair from the transport.
    if (stat.type === 'transport' && stat.selectedCandidatePairId) {
      pair = stats.get(stat.selectedCandidatePairId) ?? null;
    }
  }
  if (!pair) {
    // Firefox: look for the nominated pair that succeeded.
    for (const stat of stats.values()) {
      if (stat.type === 'candidate-pair' && (stat.selected || (stat.nominated && stat.state === 'succeeded'))) {
        pair = stat;
      }
    }
  }
  if (!pair) return null;

  const local = stats.get(pair.localCandidateId);
  const remote = stats.get(pair.remoteCandidateId);
  if (!local || !remote) return null;

  return {
    // Changes when the browser switches to another candidate pair.
    key: `${pair.localCandidateId}|${pair.remoteCandidateId}`,
    localType: local.candidateType,
    remoteType: remote.candidateType,
    localPrivate: isPrivateAddress(local.address ?? local.ip ?? local.ipAddress),
    remotePrivate: isPrivateAddress(remote.address ?? remote.ip ?? remote.ipAddress),
    protocol: local.protocol,
    local: describeEndpoint(local),
    remote: describeEndpoint(remote),
    rttMs: typeof pair.currentRoundTripTime === 'number'
      ? round1(pair.currentRoundTripTime * 1000)
      : null,
  };
}

const round1 = (value) => Math.round(value * 10) / 10;

// Phase 12: the audio counters of one getStats() report.
//   inbound-rtp  - what we receive: jitter, packets received and lost, bytes
//   outbound-rtp - what we send: bytes
export function readAudioCounters(stats) {
  let inbound = null;
  let outbound = null;
  for (const stat of stats.values()) {
    if ((stat.kind ?? stat.mediaType) !== 'audio') continue;
    if (stat.type === 'inbound-rtp') inbound = stat;
    else if (stat.type === 'outbound-rtp') outbound = stat;
  }
  return {
    timestamp: inbound?.timestamp ?? outbound?.timestamp ?? null,
    jitter: typeof inbound?.jitter === 'number' ? inbound.jitter : null,
    packetsReceived: inbound?.packetsReceived ?? 0,
    // Can briefly go negative when duplicate packets arrive.
    packetsLost: Math.max(0, inbound?.packetsLost ?? 0),
    bytesReceived: inbound?.bytesReceived ?? 0,
    bytesSent: outbound?.bytesSent ?? 0,
  };
}

const DTLS_VERSIONS = { FEFF: 'DTLS 1.0', FEFD: 'DTLS 1.2', FEFC: 'DTLS 1.3' };

// Phase 13: how the connection is encrypted, from the transport stats, or
// null until the DTLS handshake has finished (Firefox does not report it).
export function readEncryption(stats) {
  for (const stat of stats.values()) {
    if (stat.type !== 'transport' || stat.dtlsState !== 'connected') continue;
    const certificate = stat.localCertificateId ? stats.get(stat.localCertificateId) : null;
    return {
      dtlsVersion: DTLS_VERSIONS[String(stat.tlsVersion).toUpperCase()] ?? `DTLS (version ${stat.tlsVersion ?? 'unknown'})`,
      dtlsCipher: stat.dtlsCipher ?? 'unknown cipher',
      srtpCipher: stat.srtpCipher ?? 'unknown cipher',
      fingerprint: certificate ? `${certificate.fingerprintAlgorithm} ${certificate.fingerprint}` : null,
    };
  }
  return null;
}

// Phase 12: one measurement from two consecutive readings, one second apart.
//   rttMs           - round-trip time of the selected pair (ICE consent checks)
//   jitterMs        - variation in packet arrival time of the received audio
//   lossPct         - packets lost / (lost + received) since the call started
//   intervalLossPct - the same, for this interval only
//   bitrate*Kbps    - change in bytes received/sent, x 8, per second
// Returns null when there is no earlier reading to compare with.
export function computeSample(current, previous, rttMs) {
  if (!previous || current.timestamp === null || previous.timestamp === null) return null;
  const seconds = (current.timestamp - previous.timestamp) / 1000;
  if (seconds <= 0) return null;

  const kbps = (now, before) => round1(Math.max(0, now - before) * 8 / seconds / 1000);
  const percent = (lost, received) => (lost + received > 0 ? Math.round(lost / (lost + received) * 10000) / 100 : null);
  const lostDelta = Math.max(0, current.packetsLost - previous.packetsLost);
  const receivedDelta = Math.max(0, current.packetsReceived - previous.packetsReceived);

  return {
    rttMs,
    jitterMs: current.jitter === null ? null : round1(current.jitter * 1000),
    lossPct: percent(current.packetsLost, current.packetsReceived),
    intervalLossPct: percent(lostDelta, receivedDelta),
    bitrateInKbps: kbps(current.bytesReceived, previous.bytesReceived),
    bitrateOutKbps: kbps(current.bytesSent, previous.bytesSent),
    packetsReceived: current.packetsReceived,
    packetsLost: current.packetsLost,
  };
}

// true for addresses that only exist inside a local network (RFC 1918,
// carrier-grade NAT, loopback, link-local, IPv6 ULA, mDNS ".local" names),
// false for public addresses, null when the browser hides the address (Chrome
// does that for the peer's prflx candidates).
export function isPrivateAddress(address) {
  if (!address) return null;
  const value = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (value.endsWith('.local')) return true;
  const ipv4 = value.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return a === 10 || a === 127
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 169 && b === 254)
      || (a === 100 && b >= 64 && b <= 127);
  }
  if (value.includes(':')) return value === '::1' || /^f[cd]/.test(value) || /^fe[89ab]/.test(value);
  return null;
}

// Phase 11: decides what kind of path the call uses.
//
// Each browser only knows its own end of the selected pair exactly; the
// peer's end can show up as prflx with a hidden address. So both peers send
// the type of their own (local) candidate over the chat channel, and the
// classification uses the two local ends. Both peers then show the same
// result. Until the peer's report arrives, the remote end of our pair is used.
//
//   relay on either end                       -> TURN (relay)
//   srflx on either end                       -> STUN (srflx)
//   prflx with a public address on either end -> STUN (prflx): a NAT mapping
//                                                found during the checks
//   host/prflx, all private addresses         -> Direct (LAN)
//   host with a public address (e.g. IPv6)    -> Direct (public IP)
//
// pair is what selectedPairFromReport() returned, peer is { localType, localPrivate }
// from the other browser, or null. Returns { kind, label, note }, where kind
// is 'direct', 'stun' or 'relay'.
export function classifyPath(pair, peer = null) {
  const mine = { type: pair.localType, isPrivate: pair.localPrivate };
  const theirs = peer
    ? { type: peer.localType, isPrivate: peer.localPrivate }
    : { type: pair.remoteType, isPrivate: pair.remotePrivate };
  const ends = [mine, theirs];

  if (mine.type === 'relay' || theirs.type === 'relay') {
    const where = mine.type === theirs.type ? 'both peers send through TURN'
      : mine.type === 'relay' ? 'this browser sends through TURN' : 'the peer sends through TURN';
    return { kind: 'relay', label: 'TURN (relay)', note: where };
  }
  if (ends.some((end) => end.type === 'srflx')) {
    return { kind: 'stun', label: 'STUN (srflx)', note: 'direct path through NAT, using an address found by STUN' };
  }
  if (ends.some((end) => end.type === 'prflx' && end.isPrivate === false)) {
    return { kind: 'stun', label: 'STUN (prflx)', note: 'direct path through NAT, using an address learned during the connectivity checks' };
  }
  if (ends.some((end) => end.isPrivate === null)) {
    return { kind: 'direct', label: 'Direct', note: 'direct path; waiting for the peer to report its side' };
  }
  if (ends.every((end) => end.isPrivate)) {
    return { kind: 'direct', label: 'Direct (LAN)', note: 'both peers on the same local network' };
  }
  return { kind: 'direct', label: 'Direct (public IP)', note: 'direct path without NAT (a public address on the device)' };
}