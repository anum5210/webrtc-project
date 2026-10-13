import { SIGNALING_URL } from './config.js';
import { SignalingClient } from './signaling.js';
import { getLocalAudio, stopStream, watchAudioLevel } from './webrtc.js';

const $ = (id) => document.getElementById(id);

const ui = {
  joinForm: $('joinForm'),
  roomInput: $('roomInput'),
  joinButton: $('joinButton'),
  randomRoomButton: $('randomRoomButton'),
  copyLinkButton: $('copyLinkButton'),
  copyLinkLabel: $('copyLinkLabel'),
  roomInfo: $('roomInfo'),
  statusLabel: $('statusLabel'),
  localTile: $('localTile'),
  localAvatar: document.querySelector('#localTile .avatar'),
  peerTile: $('peerTile'),
  peerStatus: $('peerStatus'),
  callButton: $('callButton'),
  muteButton: $('muteButton'),
  muteLabel: $('muteLabel'),
  micLevel: $('micLevel'),
  micStatus: $('micStatus'),
  eventLog: $('eventLog'),
  logCount: $('logCount'),
};

const signaling = new SignalingClient(SIGNALING_URL);

const state = {
  room: null,
  joining: false,
  peers: 0,
  localStream: null,
  stopMeter: null,
};

function setStatus(text, kind = 'idle') {
  ui.statusLabel.textContent = text;
  ui.statusLabel.dataset.state = kind;
}

function log(text, isError = false) {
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

  // Calling is wired up in Phase 5; the button only becomes active then.
  ui.callButton.disabled = true;
  ui.muteButton.disabled = !micOn;
  ui.muteButton.setAttribute('aria-pressed', String(muted));
  ui.muteLabel.textContent = muted ? 'Unmute' : 'Mute';

  ui.localTile.dataset.mic = !micOn ? 'off' : muted ? 'muted' : 'live';
  ui.micStatus.textContent = !micOn ? 'Mic off' : muted ? 'Muted' : 'Mic live';

  const peerPresent = inRoom && state.peers === 2;
  ui.peerTile.dataset.present = String(peerPresent);
  ui.peerStatus.textContent = !inRoom ? 'Not in room' : peerPresent ? 'In room' : 'Waiting to join…';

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

function resetRoom() {
  stopMicrophone();
  state.room = null;
  state.peers = 0;
  state.joining = false;
  render();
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
    await signaling.connect();
    state.room = room;
    signaling.send({ type: 'join', room });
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

signaling.on('joined', ({ peers }) => {
  state.joining = false;
  state.peers = peers;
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
  log('Peer joined the room');
  setStatus('Peer in room', 'ok');
  render();
});

signaling.on('peer-left', () => {
  state.peers = 1;
  log('Peer left the room');
  setStatus('Waiting for peer', 'warn');
  render();
});

signaling.on('error', ({ message }) => log(`Server error: ${message}`, true));

signaling.on('close', () => {
  log('Signaling connection closed', state.room !== null);
  if (state.room !== null || state.joining) {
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

window.addEventListener('beforeunload', () => signaling.close());

render();
