import { FORCE_RELAY, ICE_SERVERS_URL, SIGNALING_URL } from './config.js';
import { requestExplanation, showError, showExplanation, showLoading } from './explain.js';
import { currentIceServers, describeIceServers, hasTurn, loadIceServers } from './ice.js';
import {
  clearCalls, compareByKind, describeSummary, download, exportJson, samplesCsv, saveCall, savedCalls, summaryCsv,
} from './metrics.js';
import { SignalingClient } from './signaling.js';
import { CallSession, getLocalAudio, stopStream, watchAudioLevel } from './webrtc.js';

const $ = (id) => document.getElementById(id);

const ui = {
  joinForm: $('joinForm'),
  roomInput: $('roomInput'),
  joinButton: $('joinButton'),
  randomRoomButton: $('randomRoomButton'),
  copyLinkButton: $('copyLinkButton'),
  copyLinkLabel: $('copyLinkLabel'),
  relayToggle: $('relayToggle'),
  roomInfo: $('roomInfo'),
  statusLabel: $('statusLabel'),
  localTile: $('localTile'),
  localAvatar: document.querySelector('#localTile .avatar'),
  peerTile: $('peerTile'),
  peerAvatar: document.querySelector('#peerTile .avatar'),
  peerStatus: $('peerStatus'),
  remoteAudio: $('remoteAudio'),
  callButton: $('callButton'),
  callLabel: $('callLabel'),
  muteButton: $('muteButton'),
  muteLabel: $('muteLabel'),
  micLevel: $('micLevel'),
  micStatus: $('micStatus'),
  statSetup: $('statSetup'),
  statRtt: $('statRtt'),
  statJitter: $('statJitter'),
  statLoss: $('statLoss'),
  statBitrateIn: $('statBitrateIn'),
  statBitrateOut: $('statBitrateOut'),
  statsState: $('statsState'),
  recordCount: $('recordCount'),
  exportSamplesButton: $('exportSamplesButton'),
  exportSummaryButton: $('exportSummaryButton'),
  exportJsonButton: $('exportJsonButton'),
  clearRecordsButton: $('clearRecordsButton'),
  explainButton: $('explainButton'),
  aiPanel: $('aiPanel'),
  aiMeta: $('aiMeta'),
  aiText: $('aiText'),
  aiCloseButton: $('aiCloseButton'),
  chatLog: $('chatLog'),
  chatForm: $('chatForm'),
  chatInput: $('chatInput'),
  chatSendButton: $('chatSendButton'),
  chatState: $('chatState'),
  eventLog: $('eventLog'),
  logCount: $('logCount'),
};

// The "Connection: —" badge in the header. It is found by its text so this
// file does not depend on an id in index.html.
function findConnectionBadge() {
  const matches = [...document.body.querySelectorAll('*')].filter(
    (element) => element.textContent.trim().startsWith('Connection:'),
  );
  // Use the innermost match, the one that contains no other match.
  return matches.find((element) => !matches.some((other) => other !== element && element.contains(other))) ?? null;
}

const connectionBadge = findConnectionBadge();

function setConnectionBadge(text, title = '', kind = '') {
  if (!connectionBadge) return;
  connectionBadge.textContent = text;
  connectionBadge.title = title;
  if (kind) connectionBadge.dataset.kind = kind;
  else delete connectionBadge.dataset.kind;
}

const signaling = new SignalingClient(SIGNALING_URL);

// Phase 13: identifies this page to the signaling server, so after a lost
// WebSocket it can get its place in the room back (see RECONNECT_GRACE_MS in
// server/signaling.js). randomUUID needs a secure context, as the mic does.
const CLIENT_ID = crypto.randomUUID?.() ?? Math.random().toString(36).slice(2);

// Phase 13: waits between attempts to reconnect to the signaling server.
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
const MAX_RECONNECT_ATTEMPTS = 10; // about 2 minutes in total

const state = {
  room: null,
  joining: false,
  // Phase 13: { attempt, timer } while reconnecting to the signaling server.
  reconnect: null,
  peers: 0,
  localStream: null,
  stopMeter: null,
  // The peer that joined the room first is "polite": if both peers press
  // Start Call at the same time, it gives way and answers the other offer.
  polite: false,
  call: null,
  callState: 'idle',
  stopRemoteMeter: null,
  // When the current call connected (Date.now()), for the duration timer.
  connectedAt: null,
  durationTimer: null,
  // Phase 8: chat DataChannel readyState and the latest ping/pong RTT.
  chatState: 'closed',
  chatLatencyMs: null,
  // Phase 10: use only TURN relay candidates (iceTransportPolicy 'relay').
  forceRelay: FORCE_RELAY,
  // Phase 11: the last path written to the event log, so it is not repeated.
  loggedPath: null,
  // True while waiting for the AI explanation of the stats.
  explaining: false,
};

// Readable text for every RTCPeerConnection.connectionState. failed and
// closed end the call (see onStateChange), so their text is shown after it.
const CALL_STATUS = {
  new: ['Starting call…', 'warn'],
  connecting: ['Connecting call…', 'warn'],
  connected: ['In call', 'ok'],
  disconnected: ['Connection interrupted', 'warn'],
  reconnecting: ['Reconnecting call…', 'warn'],
  failed: ['Call failed', 'error'],
  closed: ['Call ended', 'idle'],
};

function formatDuration(ms) {
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${seconds}`
    : `${String(minutes).padStart(2, '0')}:${seconds}`;
}

function setStatus(text, kind = 'idle') {
  ui.statusLabel.textContent = text;
  ui.statusLabel.dataset.state = kind;
}

// level: 'info' (default), 'error' (or true), or 'debug' (browser console
// only, used for the per-candidate details).
function log(text, level = 'info') {
  if (level === 'debug') {
    console.log(text);
    return;
  }
  const isError = level === true || level === 'error';
  const item = document.createElement('li');
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = new Date().toLocaleTimeString();
  item.append(time, text);
  if (isError) item.className = 'error';
  ui.eventLog.append(item);
  ui.eventLog.scrollTop = ui.eventLog.scrollHeight;
  ui.logCount.textContent = ui.eventLog.children.length;
  (isError ? console.error : console.log)(text);
}

function render() {
  const inRoom = state.room !== null;
  const micOn = state.localStream !== null;
  const muted = micOn && !state.localStream.getAudioTracks()[0]?.enabled;

  ui.roomInput.disabled = inRoom || state.joining;
  ui.randomRoomButton.disabled = inRoom || state.joining;
  ui.joinButton.disabled = state.joining;
  ui.joinButton.textContent = state.joining ? 'Joining…' : inRoom ? 'Leave' : 'Join';
  ui.joinButton.classList.toggle('danger', inRoom && !state.joining);
  ui.copyLinkButton.hidden = !inRoom;

  const inCall = state.call !== null;
  ui.callButton.disabled = !inCall && !(inRoom && !state.joining && state.peers === 2);
  ui.callButton.classList.toggle('end', inCall);
  ui.callLabel.textContent = inCall ? 'End call' : 'Start call';
  // The transport policy is fixed when the connection is created, so it can
  // only be changed between calls.
  ui.relayToggle.checked = state.forceRelay;
  ui.relayToggle.disabled = inCall;
  ui.muteButton.disabled = !micOn;
  ui.muteButton.setAttribute('aria-pressed', String(muted));
  ui.muteLabel.textContent = muted ? 'Unmute' : 'Mute';

  ui.localTile.dataset.mic = !micOn ? 'off' : muted ? 'muted' : 'live';
  ui.micStatus.textContent = !micOn ? 'Mic off' : muted ? 'Muted' : 'Mic live';

  const peerPresent = inRoom && state.peers === 2;
  ui.peerTile.dataset.present = String(peerPresent);
  ui.peerTile.dataset.inCall = String(state.callState === 'connected');
  ui.peerStatus.textContent = !inRoom ? 'Not in room'
    : !peerPresent ? 'Waiting to join…'
    : !inCall ? 'In room'
    : state.callState === 'connected'
      ? `In call · ${formatDuration(Date.now() - (state.connectedAt ?? Date.now()))}`
    : state.callState === 'disconnected' ? 'Connection interrupted'
    : state.callState === 'reconnecting' ? 'Reconnecting…'
    : 'Connecting…';

  const chatOpen = state.chatState === 'open';
  ui.chatInput.disabled = !chatOpen;
  ui.chatSendButton.disabled = !chatOpen;
  ui.chatInput.placeholder = chatOpen ? 'Type a message…'
    : inCall ? 'Chat opens when the call connects…'
    : 'Chat opens once a call is connected';
  ui.chatState.dataset.state = state.chatState;
  ui.chatState.textContent = chatOpen
    ? `Open${state.chatLatencyMs === null ? '' : ` · ${state.chatLatencyMs} ms`}`
    : state.chatState === 'connecting' ? 'Connecting…' : 'Not connected';
  ui.chatState.title = chatOpen
    ? 'DataChannel open. The number is the round-trip time of a ping/pong over the channel.'
    : `DataChannel readyState: ${state.chatState}`;

  const samples = state.call?.samples.length ?? 0;
  ui.statsState.dataset.state = samples ? 'open' : 'closed';
  ui.statsState.textContent = samples ? `Measuring · ${samples} s` : 'Not measuring';
  const recorded = savedCalls().length;
  const exportable = recorded > 0 || samples > 0;
  ui.recordCount.textContent = recorded === 0 ? 'No calls recorded yet'
    : `${recorded} call${recorded === 1 ? '' : 's'} recorded in this browser`;
  ui.exportSamplesButton.disabled = !exportable;
  ui.exportSummaryButton.disabled = !exportable;
  ui.exportJsonButton.disabled = !exportable;
  ui.clearRecordsButton.disabled = recorded === 0;
  ui.explainButton.disabled = !exportable || state.explaining;
  ui.explainButton.textContent = state.explaining ? 'Explaining…' : 'Explain with AI';

  ui.roomInfo.textContent = inRoom
    ? `Room "${state.room}": ${state.peers} of 2 peers present.`
    : 'Enter a room ID and press Join. Open the same room in a second tab or browser to add a peer.';
}

async function startMicrophone() {
  state.localStream = await getLocalAudio();
  state.stopMeter = watchAudioLevel(state.localStream, (level) => {
    ui.micLevel.style.width = `${Math.round(level * 100)}%`;
    ui.localAvatar.style.setProperty('--level', level.toFixed(2));
  });
  const [track] = state.localStream.getAudioTracks();
  log(`Microphone on: ${track?.label || 'default device'}`);
}

function stopMicrophone() {
  state.stopMeter?.();
  state.stopMeter = null;
  stopStream(state.localStream);
  state.localStream = null;
}

function chatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function scrollChat() {
  ui.chatLog.scrollTop = ui.chatLog.scrollHeight;
}

// from is 'me' or 'peer'. ts is when the sender sent it, on the sender's clock.
function addChatMessage(from, text, ts) {
  const item = document.createElement('li');
  item.className = `msg ${from}`;
  const bubble = document.createElement('span');
  bubble.className = 'bubble';
  bubble.textContent = text; // textContent, never innerHTML: messages are untrusted
  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = `${from === 'me' ? 'You' : 'Peer'} · ${chatTime(ts)}`;
  item.append(bubble, meta);
  ui.chatLog.append(item);
  scrollChat();
}

function addChatNotice(text) {
  const item = document.createElement('li');
  item.className = 'notice';
  item.textContent = `${text} · ${chatTime(Date.now())}`;
  ui.chatLog.append(item);
  scrollChat();
}

function roomStatus() {
  if (state.room === null) return;
  setStatus(state.peers === 2 ? 'Peer in room' : 'Waiting for peer', state.peers === 2 ? 'ok' : 'warn');
}

function describePeerEnd(peer) {
  if (!peer) return 'not reported yet';
  const where = peer.localPrivate === null ? '' : peer.localPrivate ? ', private address' : ', public address';
  return `${peer.localType}${where}`;
}

// Phase 11: shows which kind of path the call is using (see classifyPath in
// stats.js). Called when the path changes and when the peer reports its end.
function showConnectionType({ pair, peer, kind, label, note }) {
  const rtt = pair.rttMs === null ? '' : `, RTT ${pair.rttMs} ms`;
  setConnectionBadge(
    `Connection: ${label}`,
    `${label}: ${note}\nThis end: ${pair.localType} ${pair.local}\nPeer's end: ${describePeerEnd(peer)} (seen here as ${pair.remoteType} ${pair.remote})\n${pair.protocol}${rtt}`,
    kind,
  );
  // Log each pair once, and again only if the peer's report changes the result.
  const logKey = `${pair.key}|${label}`;
  if (logKey === state.loggedPath) return;
  const firstForPair = !state.loggedPath?.startsWith(`${pair.key}|`);
  state.loggedPath = logKey;
  if (firstForPair) {
    log(`Selected path: ${pair.localType} ${pair.local} ↔ ${pair.remoteType} ${pair.remote} (${pair.protocol}${rtt}) → ${label}`);
  }
  log(`Connection type: ${label} (${note}). Peer's end: ${describePeerEnd(peer)}`);
}

// Phase 10: loads the STUN/TURN list from the signaling server when joining.
async function loadIceConfig() {
  const ice = await loadIceServers();
  if (ice.error) {
    log(
      `Could not load ICE servers from ${ICE_SERVERS_URL} (${ice.error}). `
      + (ice.fromServer ? 'Keeping the previous list.' : 'Using public STUN only, without TURN.'),
      'error',
    );
    return;
  }
  const expiry = ice.expiresAt === null ? '' : `, TURN credentials valid until ${new Date(ice.expiresAt).toLocaleString()}`;
  const turn = hasTurn(ice.iceServers) ? '' : ' (no TURN server configured on the signaling server)';
  log(`ICE servers from the signaling server: ${describeIceServers(ice.iceServers)}${turn}${expiry}`);
}

// Phase 12: the live values in the stats panel, from one sample per second.
function showStats(sample) {
  const value = (number, unit) => (number === null ? '—' : `${number} ${unit}`);
  ui.statRtt.textContent = value(sample.rttMs, 'ms');
  ui.statJitter.textContent = value(sample.jitterMs, 'ms');
  ui.statLoss.textContent = sample.lossPct === null ? '—' : `${sample.lossPct.toFixed(2)} %`;
  ui.statLoss.title = sample.intervalLossPct === null ? '' : `Last second: ${sample.intervalLossPct} %`;
  ui.statBitrateIn.textContent = value(sample.bitrateInKbps, 'kbps');
  ui.statBitrateOut.textContent = value(sample.bitrateOutKbps, 'kbps');
}

function clearStats() {
  for (const element of [ui.statRtt, ui.statJitter, ui.statLoss, ui.statBitrateIn, ui.statBitrateOut]) {
    element.textContent = '—';
    element.title = '';
  }
}

// Asks the server (and through it an AI model on OpenRouter) to explain the
// recorded stats.
async function explainStats() {
  const calls = exportableCalls();
  if (!calls.length || state.explaining) return;
  state.explaining = true;
  ui.aiPanel.hidden = false;
  ui.aiMeta.textContent = '';
  showLoading(ui.aiText);
  render();
  try {
    const answer = await requestExplanation(calls);
    showExplanation(ui.aiText, answer);
    const { callsSent, model } = answer;
    ui.aiMeta.textContent = `Based on ${callsSent} call${callsSent === 1 ? '' : 's'} · ${model} · `
      + `${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. AI can be wrong.`;
    log(`AI explanation received for ${callsSent} call(s)`);
  } catch (error) {
    showError(ui.aiText, error.message, explainStats);
    log(`AI explanation failed: ${error.message}`, 'error');
  } finally {
    state.explaining = false;
    render();
  }
}

// The finished calls plus the current one, so a call can be exported while
// it is still running.
function exportableCalls() {
  const calls = [...savedCalls()];
  if (state.call?.samples.length) {
    calls.push({ id: 'current', room: state.room, endedAt: null, ...state.call.record() });
  }
  return calls;
}

function exportFile(kind) {
  const calls = exportableCalls();
  if (!calls.length) return;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  if (kind === 'samples') download(`webrtc-samples-${stamp}.csv`, samplesCsv(calls), 'text/csv');
  if (kind === 'summary') download(`webrtc-summary-${stamp}.csv`, summaryCsv(calls), 'text/csv');
  if (kind === 'json') download(`webrtc-calls-${stamp}.json`, exportJson(calls), 'application/json');
  log(`Exported ${calls.length} call(s) as ${kind === 'json' ? 'JSON' : `${kind} CSV`}`);

  const { byKind, turnOverhead } = compareByKind(calls);
  for (const [pathKind, averages] of Object.entries(byKind)) {
    log(`Average over ${averages.calls} ${pathKind} call(s): setup ${averages.setupTimeMs} ms, RTT ${averages.rttMs} ms, `
      + `jitter ${averages.jitterMs} ms, loss ${averages.lossPct} %, bitrate in ${averages.bitrateInKbps} kbps`);
  }
  if (turnOverhead) {
    const sign = (number) => (number === null ? 'n/a' : `${number > 0 ? '+' : ''}${number}`);
    log(`TURN overhead vs ${turnOverhead.comparedWith}: setup ${sign(turnOverhead.setupTimeMs)} ms, `
      + `RTT ${sign(turnOverhead.rttMs)} ms, jitter ${sign(turnOverhead.jitterMs)} ms, loss ${sign(turnOverhead.lossPct)} %`);
  }
}

function createCall() {
  const { iceServers } = currentIceServers();
  if (state.forceRelay && !hasTurn(iceServers)) {
    log('Force TURN relay is on, but there is no TURN server in the ICE server list, so this call cannot connect.', 'error');
  }
  const session = new CallSession({
    localStream: state.localStream,
    polite: state.polite,
    iceServers,
    forceRelay: state.forceRelay,
    onSignal: (message) => {
      if (!signaling.isOpen) return false;
      signaling.send(message);
      return true;
    },
    onRemoteStream: (stream) => {
      if (session !== state.call || ui.remoteAudio.srcObject === stream) return;
      ui.remoteAudio.srcObject = stream;
      ui.remoteAudio.play().catch((error) => log(`Remote audio blocked: ${error.message}`, true));
      state.stopRemoteMeter = watchAudioLevel(stream, (level) => {
        ui.peerAvatar.style.setProperty('--level', level.toFixed(2));
      });
      log('Receiving remote audio');
    },
    onStateChange: (connectionState) => {
      if (session !== state.call) return;
      state.callState = connectionState;
      log(`Connection state: ${connectionState}`, connectionState === 'failed');
      if (connectionState === 'failed' || connectionState === 'closed') {
        endCall(CALL_STATUS[connectionState][0]);
        if (connectionState === 'failed') {
          setStatus(...CALL_STATUS.failed);
          // No candidate pair was ever selected, so there is no path type to
          // show. Say so until the next call starts.
          setConnectionBadge('Connection: no path found', 'ICE tried every candidate pair and none worked. See the event log for the reason.', 'failed');
        }
        return;
      }
      if (connectionState === 'connected') {
        // Only the first connect starts the timer and sets the setup time; a
        // reconnect after "disconnected" keeps counting the same call.
        if (state.connectedAt === null) {
          state.connectedAt = Date.now();
          state.durationTimer = setInterval(render, 1000);
        }
        if (session.setupTimeMs !== null) {
          ui.statSetup.textContent = `${session.setupTimeMs} ms`;
          ui.statSetup.title = `Measured as ${session.role}: from the offer being ${session.role === 'callee' ? 'received' : 'created'} until connected`;
        }
      }
      setStatus(...CALL_STATUS[connectionState]);
      render();
    },
    onLog: (text, level) => {
      if (session === state.call) log(text, level);
    },
    onConnectionType: (pair) => {
      if (session === state.call) showConnectionType(pair);
    },
    onChatState: (chatState) => {
      if (session !== state.call) return;
      state.chatState = chatState;
      if (chatState === 'open') addChatNotice('Chat connected');
      render();
    },
    onChatMessage: ({ text, ts }) => {
      if (session === state.call) addChatMessage('peer', text, ts);
    },
    onChatLatency: (ms) => {
      if (session !== state.call) return;
      state.chatLatencyMs = ms;
      render();
    },
    onStats: (sample) => {
      if (session !== state.call) return;
      showStats(sample);
      render();
    },
  });
  state.call = session;
  state.callState = 'new';
  state.chatState = 'connecting';
  state.chatLatencyMs = null;
  state.loggedPath = null;
  ui.statSetup.textContent = 'measuring…';
  ui.statSetup.title = '';
  // The path type is only known once connected; until then ICE is still
  // trying candidate pairs.
  setConnectionBadge('Connection: checking…');
  render();
  return session;
}

function endCall(reason) {
  if (!state.call) return;
  const { setupTimeMs } = state.call;
  // Phase 12: keep the measurements of every call that got at least one sample.
  if (state.call.samples.length) {
    const saved = saveCall({ room: state.room, endedAt: new Date().toISOString(), ...state.call.record() });
    log(`Call ${saved.id} recorded: ${describeSummary(saved)}`);
  }
  clearStats();
  if (state.chatState === 'open') addChatNotice('Chat closed');
  state.chatState = 'closed';
  state.chatLatencyMs = null;
  state.call.close();
  state.call = null;
  state.callState = 'idle';
  clearInterval(state.durationTimer);
  state.durationTimer = null;
  if (state.connectedAt !== null) {
    log(`Call duration: ${formatDuration(Date.now() - state.connectedAt)}`);
  }
  state.connectedAt = null;
  // Keep the last setup time on screen so it can be recorded after the call;
  // a call that never connected has none.
  if (setupTimeMs === null) ui.statSetup.textContent = '—';
  state.stopRemoteMeter?.();
  state.stopRemoteMeter = null;
  ui.remoteAudio.srcObject = null;
  setConnectionBadge('Connection: —');
  log(reason);
  roomStatus();
  render();
}

async function startCall() {
  const session = createCall();
  setStatus(...CALL_STATUS.new);
  log('Calling peer…');
  try {
    await session.start();
  } catch (error) {
    log(`Could not start call: ${error.message}`, true);
    endCall('Call ended');
  }
}

function resetRoom() {
  endCall('Call ended');
  stopMicrophone();
  clearTimeout(state.reconnect?.timer);
  state.reconnect = null;
  state.room = null;
  state.peers = 0;
  state.joining = false;
  render();
}

// Phase 13: the signaling connection dropped while in a room. The audio and
// chat go directly between the browsers, so the call keeps running; only new
// signaling (such as an ICE restart) has to wait until the server is back.
function scheduleReconnect() {
  const attempt = (state.reconnect?.attempt ?? 0) + 1;
  if (attempt > MAX_RECONNECT_ATTEMPTS) {
    log(`Could not reach the signaling server after ${MAX_RECONNECT_ATTEMPTS} attempts`, true);
    resetRoom();
    setStatus('Disconnected from server', 'error');
    return;
  }
  const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length) - 1];
  if (attempt === 1) {
    log(`Signaling connection lost${state.call ? '. The call continues' : ''}; reconnecting…`, true);
  }
  log(`Reconnecting to the signaling server in ${delay / 1000} s (attempt ${attempt} of ${MAX_RECONNECT_ATTEMPTS})`);
  setStatus('Reconnecting to server…', 'warn');
  state.reconnect = { attempt, timer: setTimeout(reconnect, delay) };
}

async function reconnect() {
  if (state.room === null) return;
  try {
    await signaling.connect();
    signaling.send({ type: 'join', room: state.room, clientId: CLIENT_ID });
  } catch {
    // The 'close' event that follows a failed attempt schedules the next one.
  }
}

// The status badge for the current call, or for the room if there is none.
function refreshStatus() {
  if (state.call) setStatus(...(CALL_STATUS[state.callState] ?? CALL_STATUS.connecting));
  else roomStatus();
}

async function join(room) {
  state.joining = true;
  render();
  setStatus('Requesting microphone…', 'warn');

  try {
    await startMicrophone();
  } catch (error) {
    log(`Microphone error: ${error.name === 'NotAllowedError' ? 'permission denied' : error.message}`, true);
    setStatus('Microphone unavailable', 'error');
    resetRoom();
    return;
  }

  try {
    setStatus('Connecting to signaling server…', 'warn');
    await Promise.all([signaling.connect(), loadIceConfig()]);
    state.room = room;
    signaling.send({ type: 'join', room, clientId: CLIENT_ID });
  } catch (error) {
    log(error.message, true);
    setStatus('Signaling server unreachable', 'error');
    resetRoom();
  }
}

function leave() {
  if (signaling.isOpen) signaling.send({ type: 'leave' });
  log(`Left room "${state.room}"`);
  resetRoom();
  setStatus('Not connected');
}

function toggleMute() {
  const [track] = state.localStream?.getAudioTracks() ?? [];
  if (!track) return;
  track.enabled = !track.enabled;
  log(track.enabled ? 'Microphone unmuted' : 'Microphone muted');
  render();
}

signaling.on('open', () => log(`Connected to signaling server ${SIGNALING_URL}`));

signaling.on('joined', ({ peers, rejoined }) => {
  const wasReconnecting = state.reconnect !== null;
  clearTimeout(state.reconnect?.timer);
  state.reconnect = null;
  state.joining = false;
  state.peers = peers;
  if (wasReconnecting) {
    if (rejoined) {
      log(`Reconnected: back in room "${state.room}" (${peers}/2 peers)`);
      state.call?.resumeRecovery();
    } else {
      // The server no longer knew our place: it expired, or the server was
      // restarted. The direct connection decides whether the call goes on: if
      // the peer ended it, the chat channel closes and the call ends here too.
      // polite must not change during a call, or both peers could yield.
      if (!state.call) state.polite = peers === 1;
      log(`Reconnected and joined room "${state.room}" again (${peers}/2 peers); the server had lost the old place`
        + `${state.call ? '. The call continues while the direct connection works' : ''}`);
    }
    refreshStatus();
    render();
    return;
  }
  state.polite = peers === 1;
  log(`Joined room "${state.room}" (${peers}/2 peers)`);
  setStatus(peers === 2 ? 'Peer in room' : 'Waiting for peer', peers === 2 ? 'ok' : 'warn');
  render();
});

signaling.on('full', () => {
  log(`Room "${state.room}" is full`, true);
  setStatus('Room is full', 'error');
  resetRoom();
});

signaling.on('peer-joined', () => {
  state.peers = 2;
  if (state.call) {
    // Our peer joining again after the server restarted.
    log('The peer joined the room again');
    state.call.resumeRecovery();
    refreshStatus();
    render();
    return;
  }
  log('Peer joined the room');
  setStatus('Peer in room', 'ok');
  render();
});

// Phase 13: the peer's WebSocket dropped; the server keeps its place for a
// while and the call keeps running.
signaling.on('peer-disconnected', ({ graceMs }) => {
  log(`The peer lost its connection to the signaling server. Waiting up to ${Math.round(graceMs / 1000)} s for it to come back${state.call ? '; the call continues' : ''}`);
});

signaling.on('peer-rejoined', () => {
  log('The peer is back on the signaling server');
  state.call?.resumeRecovery();
});

signaling.on('peer-left', () => {
  state.peers = 1;
  state.polite = true;
  log('Peer left the room');
  endCall('Call ended: peer left');
  setStatus('Waiting for peer', 'warn');
  render();
});

signaling.on('offer', async ({ sdp }) => {
  if (state.room === null || !state.localStream) return;
  if (!state.call) log('Incoming call, answering');
  const session = state.call ?? createCall();
  try {
    const answered = await session.handleOffer(sdp);
    if (!answered) log('Both peers called at once; waiting for the peer to answer our offer');
  } catch (error) {
    log(`Could not answer call: ${error.message}`, true);
    endCall('Call ended');
  }
});

signaling.on('answer', async ({ sdp }) => {
  try {
    await state.call?.handleAnswer(sdp);
  } catch (error) {
    log(`Could not apply answer: ${error.message}`, true);
    endCall('Call ended');
  }
});

signaling.on('candidate', ({ candidate }) => {
  state.call?.handleCandidate(candidate);
});

signaling.on('hangup', () => endCall('Peer ended the call'));

signaling.on('error', ({ message }) => log(`Server error: ${message}`, true));

signaling.on('close', () => {
  if (state.room !== null) {
    scheduleReconnect();
    return;
  }
  log('Signaling connection closed');
  if (state.joining) {
    resetRoom();
    setStatus('Disconnected from server', 'error');
  }
});

ui.joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (state.room !== null) {
    leave();
    return;
  }
  const room = ui.roomInput.value.trim();
  if (room) join(room);
});

ui.muteButton.addEventListener('click', toggleMute);

ui.exportSamplesButton.addEventListener('click', () => exportFile('samples'));
ui.exportSummaryButton.addEventListener('click', () => exportFile('summary'));
ui.exportJsonButton.addEventListener('click', () => exportFile('json'));
ui.explainButton.addEventListener('click', explainStats);
ui.aiCloseButton.addEventListener('click', () => {
  ui.aiPanel.hidden = true;
});
ui.clearRecordsButton.addEventListener('click', () => {
  const count = savedCalls().length;
  if (!window.confirm(`Delete the ${count} recorded call(s) from this browser? Export them first if you need them.`)) return;
  clearCalls();
  log(`Deleted ${count} recorded call(s)`);
  render();
});

ui.relayToggle.addEventListener('change', () => {
  state.forceRelay = ui.relayToggle.checked;
  log(state.forceRelay
    ? 'Force TURN relay on: the next call only uses relay candidates'
    : 'Force TURN relay off: the next call may use any path');
  render();
});

ui.chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = ui.chatInput.value.trim();
  if (!text || !state.call) return;
  const sent = state.call.sendChat(text);
  if (!sent) {
    log('Chat message not sent: the chat channel is not open', 'error');
    return;
  }
  addChatMessage('me', sent.text, sent.ts);
  ui.chatInput.value = '';
  ui.chatInput.focus();
});

ui.callButton.addEventListener('click', () => {
  if (state.call) {
    if (signaling.isOpen) signaling.send({ type: 'hangup' });
    endCall('Call ended');
  } else {
    startCall();
  }
});

ui.randomRoomButton.addEventListener('click', () => {
  ui.roomInput.value = Math.random().toString(36).slice(2, 8);
  ui.roomInput.focus();
});

ui.copyLinkButton.addEventListener('click', async () => {
  const url = new URL(window.location.href);
  url.searchParams.set('room', state.room);
  try {
    await navigator.clipboard.writeText(url.href);
    ui.copyLinkLabel.textContent = 'Copied!';
    log(`Invite link copied: ${url.href}`);
  } catch {
    ui.copyLinkLabel.textContent = 'Copy failed';
    log(`Could not copy invite link. Share this URL: ${url.href}`, true);
  }
  setTimeout(() => { ui.copyLinkLabel.textContent = 'Copy invite link'; }, 1500);
});

// Pre-fill the room from an invite link (?room=abc123).
ui.roomInput.value = new URLSearchParams(window.location.search).get('room') || '';

window.addEventListener('beforeunload', () => {
  // An explicit leave tells the peer at once, instead of after the grace period.
  if (state.room !== null && signaling.isOpen) signaling.send({ type: 'leave' });
  state.room = null;
  signaling.close();
});

// For the browser console and automated tests, for example
// webrtcDebug.call.pc.getStats() or webrtcDebug.call.connectionLost('test')
// (starts the recovery as if the connection had dropped).
window.webrtcDebug = { state, signaling, get call() { return state.call; } };

render();