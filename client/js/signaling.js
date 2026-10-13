// Thin wrapper around the WebSocket connection to the signaling server.
// Every JSON message from the server is dispatched as an event named after its
// `type` field (joined, full, peer-joined, peer-left, offer, answer, candidate,
// error). The wrapper also emits `open` and `close` for the socket itself.
export class SignalingClient extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.ws = null;
  }

  get isOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect() {
    if (this.isOpen) return Promise.resolve();

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.emit('open');
        resolve();
      }, { once: true });

      ws.addEventListener('error', () => {
        reject(new Error(`Could not connect to signaling server at ${this.url}`));
      }, { once: true });

      ws.addEventListener('message', (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          console.warn('Ignoring non-JSON signaling message:', event.data);
          return;
        }
        if (message && typeof message.type === 'string') {
          this.emit(message.type, message);
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) this.ws = null;
        this.emit('close');
      });
    });
  }

  send(message) {
    if (!this.isOpen) {
      throw new Error('Signaling connection is not open.');
    }
    this.ws.send(JSON.stringify(message));
  }

  close() {
    this.ws?.close();
    this.ws = null;
  }

  on(type, handler) {
    this.addEventListener(type, (event) => handler(event.detail));
  }

  emit(type, detail = null) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
