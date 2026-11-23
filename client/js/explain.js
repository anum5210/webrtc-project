// AI explanation of the call statistics.
//
// Sends the recorded calls to the signaling server (POST /explain-stats),
// which asks an AI model on OpenRouter what the numbers mean and why. Only measurements and path
// types are sent: no IP addresses, room names or chat messages.

import { SIGNALING_URL } from './config.js';
import { compareByKind, summarizeCall } from './metrics.js';

export const EXPLAIN_URL = new URL('/explain-stats', SIGNALING_URL.replace(/^ws/, 'http')).href;

const MAX_CALLS = 10; // the latest calls
const MAX_TIMELINE_POINTS = 60; // per call

// Every n-th sample, so a long call still fits in a small request. The last
// sample is always kept.
function downsample(samples, maxPoints) {
  if (samples.length <= maxPoints) return samples;
  const step = samples.length / maxPoints;
  const picked = Array.from({ length: maxPoints - 1 }, (_, i) => samples[Math.floor(i * step)]);
  return [...picked, samples.at(-1)];
}

function compactCall(call) {
  return {
    call: call.id,
    live: call.id === 'current',
    startedAt: call.startedAt,
    kind: call.kind ?? null,
    connection: call.connection ?? null,
    forceRelay: Boolean(call.forceRelay),
    setupTimeMs: call.setupTimeMs ?? null,
    summary: summarizeCall(call),
    recoveries: (call.recoveries ?? []).map(({ at, durationMs, iceRestarts }) => ({ at, durationMs, iceRestarts })),
    timeline: downsample(call.samples, MAX_TIMELINE_POINTS).map((s) => ({
      t: s.t,
      kind: s.kind,
      rttMs: s.rttMs,
      jitterMs: s.jitterMs,
      intervalLossPct: s.intervalLossPct,
      bitrateInKbps: s.bitrateInKbps,
      bitrateOutKbps: s.bitrateOutKbps,
    })),
  };
}

export function explainRequest(calls) {
  const recent = calls.filter((call) => call.samples?.length).slice(-MAX_CALLS);
  return { calls: recent.map(compactCall), comparison: compareByKind(recent) };
}

export async function requestExplanation(calls) {
  const body = explainRequest(calls);
  if (!body.calls.length) throw new Error('No measured calls yet. Make a call first.');
  let response;
  try {
    response = await fetch(EXPLAIN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
  return { ...data, callsSent: body.calls.length };
}

// ---- Rendering ----------------------------------------------------------
// The server normally returns a structured result (verdict, one row per
// metric, tips), which is built with textContent so the model's text cannot
// inject HTML. If the model ignored the format, its plain text is shown with
// "## " headings, "- " bullets and **bold**, escaped first.

const VERDICT_TEXT = { good: 'Good call', ok: 'OK call', poor: 'Poor call' };
const RATING_TEXT = { good: 'Good', ok: 'OK', poor: 'Poor' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function note(label, text, tone) {
  const box = el('div', 'ai-note');
  box.dataset.tone = tone;
  box.append(el('span', 'ai-note-label', label));
  if (Array.isArray(text)) {
    const list = el('ul');
    for (const item of text) list.append(el('li', '', item));
    box.append(list);
  } else {
    box.append(el('p', '', text));
  }
  return box;
}

function resultNodes(result) {
  const nodes = [];
  const top = el('div', 'ai-verdict');
  if (result.verdict) {
    const chip = el('span', 'ai-chip', VERDICT_TEXT[result.verdict]);
    chip.dataset.rating = result.verdict;
    top.append(chip);
  }
  if (result.summary) top.append(el('p', 'ai-summary', result.summary));
  nodes.push(top);

  if (result.metrics.length) {
    const list = el('ul', 'ai-metrics');
    for (const metric of result.metrics) {
      const row = el('li', 'ai-metric');
      row.dataset.rating = metric.rating ?? 'none';
      const head = el('div', 'ai-metric-head');
      head.append(el('span', 'ai-metric-name', metric.name), el('span', 'ai-metric-value', metric.value));
      if (metric.rating) {
        const badge = el('span', 'ai-rating', RATING_TEXT[metric.rating]);
        badge.dataset.rating = metric.rating;
        head.append(badge);
      }
      row.append(head);
      if (metric.why) row.append(el('p', 'ai-metric-why', metric.why));
      list.append(row);
    }
    nodes.push(list);
  }

  if (result.comparison) nodes.push(note('Direct vs TURN', result.comparison, 'info'));
  if (result.unusual) nodes.push(note('Worth noting', result.unusual, 'warn'));
  if (result.tips.length) nodes.push(note('Try this', result.tips, 'tip'));
  return nodes;
}

export function showExplanation(container, { result, explanation }) {
  container.dataset.state = 'done';
  if (result) {
    container.replaceChildren(...resultNodes(result));
  } else {
    const text = el('div', 'ai-markdown');
    text.innerHTML = renderExplanation(explanation);
    container.replaceChildren(text);
  }
}

export function showLoading(container) {
  container.dataset.state = 'loading';
  const bars = [92, 64, 80, 56].map((width) => {
    const bar = el('div', 'ai-skeleton');
    bar.style.width = `${width}%`;
    return bar;
  });
  container.replaceChildren(el('p', 'ai-loading-text', 'Reading your call stats… this can take up to a minute.'), ...bars);
}

export function showError(container, message, onRetry) {
  container.dataset.state = 'error';
  const box = el('div', 'ai-error');
  box.append(el('p', '', message));
  const retry = el('button', 'button secondary small', 'Try again');
  retry.type = 'button';
  retry.addEventListener('click', onRetry);
  box.append(retry);
  container.replaceChildren(box);
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function inline(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function renderExplanation(markdown) {
  const html = [];
  let list = false;
  const closeList = () => {
    if (list) html.push('</ul>');
    list = false;
  };
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    const bullet = line.match(/^[-*]\s+(.*)$/);
    if (!line) {
      closeList();
    } else if (heading) {
      closeList();
      html.push(`<h3>${inline(heading[1])}</h3>`);
    } else if (bullet) {
      if (!list) html.push('<ul>');
      list = true;
      html.push(`<li>${inline(bullet[1])}</li>`);
    } else {
      closeList();
      html.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return html.join('');
}
