// POST /explain-stats: asks an AI model (through OpenRouter) to explain the
// call statistics.
//
// The page sends the recorded calls (summary, a short timeline, the path
// type); the model answers in plain language what the numbers mean and the
// networking reasons behind them. The API key stays on this server, so it
// never reaches the browser.
//
// Settings (environment variables, before `npm start`):
//   OPENROUTER_API_KEY  your key from https://openrouter.ai/keys
//   OPENROUTER_MODEL    optional, default "openrouter/free" (picks a free
//                       model); any model id from https://openrouter.ai/models

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODEL = 'openrouter/free';
const MAX_BODY_BYTES = 256 * 1024;
const TIMEOUT_MS = 90_000;
// Anyone who has the tunnel address can press the button, so cap the number
// of requests (free models also have a daily limit).
const MAX_REQUESTS_PER_MINUTE = 10;

const SYSTEM_PROMPT = `You explain the quality of voice calls to a student, in simple everyday words. The student built the app: peer-to-peer voice calls between two browsers (WebRTC), its own signaling server, and its own STUN/TURN server (coturn) on a cloud VM. The browser measured the call once per second.

The data, per call:
- kind: "direct" (same network), "stun" (direct path through the home router / NAT) or "relay" (audio goes through the TURN server). forceRelay means TURN was forced for a test.
- setupTimeMs: time from pressing Start call until the audio path was connected.
- summary.rttMs: round-trip delay (avg, median, min, max). summary.jitterMs: how uneven the packet arrival is. summary.lossPct: packets lost, in %. summary.bitrateInKbps / bitrateOutKbps: audio data received / sent.
- recoveries: connection drops the app fixed by itself. timeline: per-second samples (t in seconds). live: the call is still running.
- comparison: averages per kind, and turnOverhead = relay minus direct (or stun).

Ratings: delay under 150 ms good, 150-300 ms ok, over 300 ms poor. Jitter under 30 ms good, 30-50 ms ok, over 50 ms poor. Loss under 1% good, 1-5% ok, over 5% poor. Bitrate 20-80 kbps good, near 0 poor (muted or no audio). Setup under 1 s good, 1-3 s ok, over 3 s poor. Path: direct or stun good, relay ok (it works but adds a detour).

Reply with ONLY this JSON object, no other text:
{
  "verdict": "good" | "ok" | "poor",
  "summary": "one sentence, at most 20 words, on how the call was",
  "metrics": [
    { "name": "Path", "value": "TURN relay", "rating": "good" | "ok" | "poor", "why": "at most 18 words" }
  ],
  "comparison": "one sentence comparing direct and TURN calls, or empty if only one kind",
  "unusual": "one sentence about anything odd (spikes, drops, slow setup), or empty",
  "tips": ["at most 2 tips, each at most 15 words"]
}

metrics: in this order, and skip any that were not measured: Path, Delay, Jitter, Packet loss, Bitrate, Setup time. value is short, like "378 ms" or "0 %".
why: the reason in plain words, for example "Audio travels to the TURN server and back, a long detour." Explain any technical word in a few words. No jargon without explanation.

Describe the latest call; use earlier calls only for the comparison. Never invent values. When you guess a cause, say "probably".`;

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      // Past the limit the rest is read and dropped, so the 413 reply still
      // reaches the browser.
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) reject(Object.assign(new Error('Too much data.'), { status: 413 }));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

class ExplainError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Turns an OpenRouter error reply into a status and a message the page can show.
function describeHttpError(status, detail, model) {
  const why = detail ? ` (${String(detail).slice(0, 200)})` : '';
  if (status === 401) return new ExplainError(503, 'The OPENROUTER_API_KEY on the server is not valid.');
  if (status === 402) {
    return new ExplainError(402, `The model "${model}" is not free and the account has no credits. Use a free model (OPENROUTER_MODEL=openrouter/free or an id ending in ":free").`);
  }
  if (status === 429) return new ExplainError(429, `The free model limit was reached. Wait a minute, or try another model.${why}`);
  if (status === 400 || status === 404) {
    return new ExplainError(502, `OpenRouter refused the request; check that OPENROUTER_MODEL "${model}" exists.${why}`);
  }
  return new ExplainError(502, `OpenRouter returned an error (${status}).${why}`);
}

const RATINGS = new Set(['good', 'ok', 'poor']);
const clip = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const rating = (value) => {
  const text = clip(value, 10).toLowerCase();
  return RATINGS.has(text) ? text : null;
};
// "None", "Nothing unusual." and the like mean there is nothing to show.
const optional = (value) => {
  const text = clip(value, 300);
  return /^(none|nothing|n\/a|no\b|-)/i.test(text) ? '' : text;
};

// Reads the JSON answer (models sometimes wrap it in ``` or add a sentence
// around it) and keeps only the expected fields, with length limits.
// Returns null if there is no usable JSON.
function parseExplanation(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let raw;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const metrics = (Array.isArray(raw.metrics) ? raw.metrics : [])
    .slice(0, 8)
    .map((metric) => ({
      name: clip(metric?.name, 40),
      value: clip(String(metric?.value ?? ''), 40),
      rating: rating(metric?.rating),
      why: clip(metric?.why, 240),
    }))
    .filter((metric) => metric.name);
  const summary = clip(raw.summary, 300);
  if (!summary && !metrics.length) return null;
  return {
    verdict: rating(raw.verdict),
    summary,
    metrics,
    comparison: optional(raw.comparison),
    unusual: optional(raw.unusual),
    tips: (Array.isArray(raw.tips) ? raw.tips : []).map((tip) => clip(tip, 200)).filter(Boolean).slice(0, 2),
  };
}

async function askOpenRouter({ apiKey, model, fetchImpl, data }) {
  let response;
  try {
    response = await fetchImpl(OPENROUTER_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        max_tokens: 8000,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Explain these call statistics.\n\n<call_data>\n${JSON.stringify(data)}\n</call_data>` },
        ],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (error.name === 'TimeoutError') throw new ExplainError(504, 'The AI took too long to answer. Try again.');
    throw new ExplainError(502, 'The server could not reach OpenRouter. Check its internet connection.');
  }

  const body = await response.json().catch(() => null);
  if (!response.ok) throw describeHttpError(response.status, body?.error?.message, model);

  // OpenRouter can also report an error inside a 200 reply.
  const choice = body?.choices?.[0];
  const error = body?.error ?? choice?.error;
  if (error) throw describeHttpError(Number(error.code) || 502, error.message, model);

  const content = choice?.message?.content;
  const text = (Array.isArray(content) ? content.map((part) => part.text ?? '').join('') : content ?? '').trim();
  if (!text) {
    const cut = choice?.finish_reason === 'length' ? ' (it ran out of tokens)' : '';
    throw new ExplainError(502, `The AI returned an empty answer${cut}. Try again or use another model.`);
  }
  const result = parseExplanation(text);
  // A model that ignored the JSON format still gets its text shown.
  return result ? { result, model: body.model ?? model } : { explanation: text, model: body.model ?? model };
}

// fetchImpl and now are replaced in the tests.
function createExplainHandler({
  apiKey = process.env.OPENROUTER_API_KEY,
  model = process.env.OPENROUTER_MODEL || DEFAULT_MODEL,
  fetchImpl = fetch,
  now = Date.now,
} = {}) {
  let recent = [];

  return async function serveExplain(req, res) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST.' });
      return;
    }
    if (!apiKey) {
      sendJson(res, 503, { error: 'AI is not set up on the server: set OPENROUTER_API_KEY and restart npm start.' });
      return;
    }

    const time = now();
    recent = recent.filter((at) => time - at < 60_000);
    if (recent.length >= MAX_REQUESTS_PER_MINUTE) {
      sendJson(res, 429, { error: 'Too many explanations this minute. Wait a little and try again.' });
      return;
    }

    let data;
    try {
      data = JSON.parse(await readBody(req));
    } catch (error) {
      sendJson(res, error.status ?? 400, { error: error.status ? error.message : 'The request is not valid JSON.' });
      return;
    }
    if (!Array.isArray(data?.calls) || data.calls.length === 0) {
      sendJson(res, 400, { error: 'No calls to explain. Make a call first.' });
      return;
    }
    recent.push(time);

    try {
      sendJson(res, 200, await askOpenRouter({ apiKey, model, fetchImpl, data }));
    } catch (error) {
      console.error('explain-stats:', error.message);
      sendJson(res, error instanceof ExplainError ? error.status : 500, {
        error: error instanceof ExplainError ? error.message : 'Something went wrong on the server.',
      });
    }
  };
}

module.exports = { createExplainHandler, parseExplanation, DEFAULT_MODEL, OPENROUTER_URL, SYSTEM_PROMPT };
