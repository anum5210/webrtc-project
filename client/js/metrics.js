// Phase 12: keeps the measurements of every call and exports them.
//
// A call record is what CallSession.record() returns, plus an id, the room
// and when it ended. Records are kept in this browser (localStorage) so a page
// reload during a series of test calls does not lose them.

const STORAGE_KEY = 'webrtc-project.calls';
const MAX_CALLS = 100;

const round1 = (value) => Math.round(value * 10) / 10;

function readStored() {
  try {
    const calls = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(calls) ? calls : [];
  } catch {
    return [];
  }
}

let calls = readStored();

function store() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(calls));
  } catch {
    // Storage full or blocked (private window): keep the records in memory.
  }
}

export function savedCalls() {
  return calls;
}

export function saveCall(call) {
  calls = [...calls, { id: (calls.at(-1)?.id ?? 0) + 1, ...call }].slice(-MAX_CALLS);
  store();
  return calls.at(-1);
}

export function clearCalls() {
  calls = [];
  store();
}

// avg, median, min and max of one sample field, or null if it was never measured.
function describe(samples, field) {
  const values = samples.map((sample) => sample[field]).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return null;
  const middle = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
  return {
    avg: round1(values.reduce((sum, value) => sum + value, 0) / values.length),
    median: round1(median),
    min: values[0],
    max: values.at(-1),
  };
}

export function summarizeCall(call) {
  const { samples } = call;
  const last = samples.at(-1);
  return {
    durationS: last ? last.t : 0,
    samples: samples.length,
    rttMs: describe(samples, 'rttMs'),
    jitterMs: describe(samples, 'jitterMs'),
    // Loss over the whole call is the last cumulative value.
    lossPct: last?.lossPct ?? null,
    bitrateInKbps: describe(samples, 'bitrateInKbps'),
    bitrateOutKbps: describe(samples, 'bitrateOutKbps'),
    // Phase 13: connection drops that were recovered during the call.
    interruptions: call.recoveries?.length ?? 0,
    recoveryMsTotal: (call.recoveries ?? []).reduce((sum, recovery) => sum + recovery.durationMs, 0),
  };
}

// One line for the event log.
export function describeSummary(call, summary = summarizeCall(call)) {
  const ms = (value) => (value === null ? 'n/a' : `${value.avg} ms`);
  const kbps = (value) => (value === null ? 'n/a' : `${value.avg}`);
  return `${call.connection ?? 'unknown path'}, ${summary.durationS} s, setup ${call.setupTimeMs ?? 'n/a'} ms, `
    + `RTT avg ${ms(summary.rttMs)}, jitter avg ${ms(summary.jitterMs)}, loss ${summary.lossPct ?? 'n/a'} %, `
    + `bitrate in/out avg ${kbps(summary.bitrateInKbps)}/${kbps(summary.bitrateOutKbps)} kbps`
    + (summary.interruptions ? `, ${summary.interruptions} interruption(s) recovered in ${summary.recoveryMsTotal} ms` : '');
}

// Averages over all calls of each kind of path (direct, stun, relay), and the
// TURN overhead: relay minus direct (or minus STUN when there are no direct
// calls).
export function compareByKind(list) {
  const groups = {};
  for (const call of list) {
    if (!call.kind || !call.samples.length) continue;
    (groups[call.kind] ??= []).push(call);
  }
  const mean = (values) => {
    const finite = values.filter(Number.isFinite);
    return finite.length ? round1(finite.reduce((sum, value) => sum + value, 0) / finite.length) : null;
  };
  const byKind = {};
  for (const [kind, group] of Object.entries(groups)) {
    const summaries = group.map((call) => summarizeCall(call));
    byKind[kind] = {
      calls: group.length,
      setupTimeMs: mean(group.map((call) => call.setupTimeMs)),
      rttMs: mean(summaries.map((s) => s.rttMs?.avg)),
      jitterMs: mean(summaries.map((s) => s.jitterMs?.avg)),
      lossPct: mean(summaries.map((s) => s.lossPct)),
      bitrateInKbps: mean(summaries.map((s) => s.bitrateInKbps?.avg)),
      bitrateOutKbps: mean(summaries.map((s) => s.bitrateOutKbps?.avg)),
    };
  }

  const baseKind = byKind.direct ? 'direct' : byKind.stun ? 'stun' : null;
  let turnOverhead = null;
  if (byKind.relay && baseKind) {
    turnOverhead = { comparedWith: baseKind };
    for (const metric of ['setupTimeMs', 'rttMs', 'jitterMs', 'lossPct', 'bitrateInKbps', 'bitrateOutKbps']) {
      const relay = byKind.relay[metric];
      const base = byKind[baseKind][metric];
      turnOverhead[metric] = relay === null || base === null ? null : round1(relay - base);
    }
  }
  return { byKind, turnOverhead };
}

// ---- Export -----------------------------------------------------------

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(header, rows) {
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

// One row per one-second sample, with the call it belongs to.
export function samplesCsv(list) {
  const header = [
    'call', 'call_started_at', 'room', 'role', 'force_relay', 'call_connection', 'setup_time_ms',
    'time', 't_s', 'connection', 'rtt_ms', 'jitter_ms', 'loss_pct', 'interval_loss_pct',
    'bitrate_in_kbps', 'bitrate_out_kbps', 'packets_received', 'packets_lost',
  ];
  const rows = list.flatMap((call) => call.samples.map((s) => [
    call.id, call.startedAt, call.room, call.role, call.forceRelay, call.connection, call.setupTimeMs,
    s.time, s.t, s.connection, s.rttMs, s.jitterMs, s.lossPct, s.intervalLossPct,
    s.bitrateInKbps, s.bitrateOutKbps, s.packetsReceived, s.packetsLost,
  ]));
  return toCsv(header, rows);
}

// One row per call.
export function summaryCsv(list) {
  const header = [
    'call', 'started_at', 'room', 'role', 'force_relay', 'connection', 'kind', 'setup_time_ms',
    'duration_s', 'samples', 'rtt_avg_ms', 'rtt_median_ms', 'rtt_max_ms', 'jitter_avg_ms', 'jitter_max_ms',
    'loss_pct', 'bitrate_in_avg_kbps', 'bitrate_out_avg_kbps', 'interruptions', 'recovery_ms_total',
  ];
  const rows = list.map((call) => {
    const s = summarizeCall(call);
    return [
      call.id, call.startedAt, call.room, call.role, call.forceRelay, call.connection, call.kind, call.setupTimeMs,
      s.durationS, s.samples, s.rttMs?.avg, s.rttMs?.median, s.rttMs?.max, s.jitterMs?.avg, s.jitterMs?.max,
      s.lossPct, s.bitrateInKbps?.avg, s.bitrateOutKbps?.avg, s.interruptions, s.recoveryMsTotal,
    ];
  });
  return toCsv(header, rows);
}

// Everything: every call with its summary and samples, plus the comparison.
export function exportJson(list) {
  return JSON.stringify({
    exportedAt: new Date().toISOString(),
    calls: list.map((call) => ({ ...call, summary: summarizeCall(call) })),
    ...compareByKind(list),
  }, null, 2);
}

export function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
