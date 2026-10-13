// Helpers for reading ICE candidates and the connection statistics of an
// RTCPeerConnection. Phase 6 uses them to show which kind of path a call
// ended up on; Phase 8 adds the live audio statistics (RTT, jitter, loss).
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

// Labels for the connection badge, keyed by connectionKind().
export const CONNECTION_LABELS = {
  host: 'Direct (host)',
  srflx: 'STUN (srflx)',
  prflx: 'Direct (prflx)',
  relay: 'TURN (relay)',
};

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
// none has been selected yet.
export async function getSelectedPair(pc) {
  const stats = await pc.getStats();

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
    localType: local.candidateType,
    remoteType: remote.candidateType,
    protocol: local.protocol,
    local: describeEndpoint(local),
    remote: describeEndpoint(remote),
    rttMs: typeof pair.currentRoundTripTime === 'number'
      ? Math.round(pair.currentRoundTripTime * 1000)
      : null,
  };
}

// Reduces a selected pair to one word: relay if either end is a TURN relay,
// otherwise srflx if a STUN-discovered address is used, otherwise prflx or host
// (both direct paths).
export function connectionKind(pair) {
  const types = [pair.localType, pair.remoteType];
  if (types.includes('relay')) return 'relay';
  if (types.includes('srflx')) return 'srflx';
  if (types.includes('prflx')) return 'prflx';
  return 'host';
}