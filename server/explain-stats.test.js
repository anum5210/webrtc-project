const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const test = require('node:test');
const { createSignalingServer } = require('./signaling');
const { createExplainHandler, parseExplanation, OPENROUTER_URL } = require('./explain-stats');

const CALL = {
  call: 1,
  kind: 'relay',
  connection: 'TURN (relay)',
  setupTimeMs: 1416,
  summary: { rttMs: { avg: 378 }, lossPct: 0 },
  timeline: [{ t: 1, rttMs: 380 }],
};

// A stand-in for fetch(): records the request and answers with `status` and
// `body` (or throws `body` if it is an Error).
function fakeFetch(status, body) {
  const requests = [];
  const fn = async (url, options) => {
    requests.push({ url, options, body: JSON.parse(options.body) });
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
  fn.requests = requests;
  return fn;
}

const answer = (text, model = 'some/free-model') => ({
  model,
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }],
});

async function withServer(explain, run) {
  const wss = createSignalingServer(0, { staticDir: path.join(__dirname, '..', 'client'), explain });
  await once(wss, 'listening');
  const url = `http://localhost:${wss.address().port}/explain-stats`;
  try {
    await run(url);
  } finally {
    await new Promise((resolve) => wss.close(resolve));
  }
}

const post = (url, body) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const handler = (fetchImpl, options = {}) => createExplainHandler({ apiKey: 'test-key', model: 'openrouter/free', fetchImpl, ...options });

test('the stats are sent to OpenRouter and the explanation comes back', async () => {
  const fetchImpl = fakeFetch(200, answer('## Verdict\nGood call.'));
  await withServer(handler(fetchImpl), async (url) => {
    const response = await post(url, { calls: [CALL] });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { explanation: '## Verdict\nGood call.', model: 'some/free-model' });
  });

  const [request] = fetchImpl.requests;
  assert.equal(request.url, OPENROUTER_URL);
  assert.equal(request.options.headers.Authorization, 'Bearer test-key');
  assert.equal(request.body.model, 'openrouter/free');
  assert.equal(request.body.messages[0].role, 'system');
  assert.match(request.body.messages[0].content, /Reply with ONLY this JSON object/);
  assert.match(request.body.messages[1].content, /"connection":"TURN \(relay\)"/);
});

test('a JSON answer is cleaned up; plain text is passed on as it is', async () => {
  const json = {
    verdict: 'OK',
    summary: 'Clear audio, but a noticeable delay.',
    metrics: [
      { name: 'Delay', value: '378 ms', rating: 'poor', why: 'Audio goes to the TURN server and back.' },
      { name: 'Jitter', value: 4, rating: 'excellent', why: 'Steady.' },
      { value: 'no name' },
    ],
    comparison: '',
    unusual: 'Nothing unusual.',
    tips: ['Try a direct call.', 'Use a closer TURN server.', 'Third tip'],
    extra: 'dropped',
  };
  assert.deepEqual(parseExplanation(`Here you go:\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\``), {
    verdict: 'ok',
    summary: 'Clear audio, but a noticeable delay.',
    metrics: [
      { name: 'Delay', value: '378 ms', rating: 'poor', why: 'Audio goes to the TURN server and back.' },
      { name: 'Jitter', value: '4', rating: null, why: 'Steady.' },
    ],
    comparison: '',
    unusual: '',
    tips: ['Try a direct call.', 'Use a closer TURN server.'],
  });
  assert.equal(parseExplanation('## Verdict\nGood call.'), null);
  assert.equal(parseExplanation('{"oops": true}'), null);

  const fetchImpl = fakeFetch(200, answer(JSON.stringify(json)));
  await withServer(handler(fetchImpl), async (url) => {
    const body = await (await post(url, { calls: [CALL] })).json();
    assert.equal(body.result.verdict, 'ok');
    assert.equal(body.explanation, undefined);
  });
});

test('bad requests are refused without calling OpenRouter', async () => {
  const fetchImpl = fakeFetch(200, answer('unused'));
  await withServer(handler(fetchImpl), async (url) => {
    assert.equal((await fetch(url)).status, 405);
    assert.equal((await post(url, 'not json')).status, 400);
    assert.equal((await post(url, { calls: [] })).status, 400);
    assert.equal((await post(url, { calls: [{ pad: 'x'.repeat(300 * 1024) }] })).status, 413);
  });
  await withServer(handler(fetchImpl, { apiKey: '' }), async (url) => {
    const response = await post(url, { calls: [CALL] });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /OPENROUTER_API_KEY/);
  });
  assert.equal(fetchImpl.requests.length, 0);
});

test('OpenRouter errors become a readable message', async () => {
  const cases = [
    [fakeFetch(401, { error: { code: 401, message: 'No auth credentials found' } }), 503, /OPENROUTER_API_KEY/],
    [fakeFetch(402, { error: { code: 402, message: 'Insufficient credits' } }), 402, /free model/],
    [fakeFetch(429, { error: { code: 429, message: 'Rate limit exceeded' } }), 429, /Rate limit exceeded/],
    [fakeFetch(400, { error: { code: 400, message: 'not a valid model ID' } }), 502, /OPENROUTER_MODEL/],
    // An error inside a 200 reply.
    [fakeFetch(200, { choices: [{ error: { code: 502, message: 'Provider down' }, message: { content: '' } }] }), 502, /Provider down/],
    [fakeFetch(200, { choices: [{ finish_reason: 'length', message: { content: '' } }] }), 502, /ran out of tokens/],
    [fakeFetch(200, new TypeError('fetch failed')), 502, /could not reach OpenRouter/],
  ];
  for (const [fetchImpl, status, message] of cases) {
    await withServer(handler(fetchImpl), async (url) => {
      const response = await post(url, { calls: [CALL] });
      assert.equal(response.status, status);
      assert.match((await response.json()).error, message);
    });
  }
});

test('at most 10 explanations per minute', async () => {
  let time = 0;
  await withServer(handler(fakeFetch(200, answer('ok')), { now: () => time }), async (url) => {
    for (let i = 0; i < 10; i += 1) assert.equal((await post(url, { calls: [CALL] })).status, 200);
    assert.equal((await post(url, { calls: [CALL] })).status, 429);
    time += 60_000;
    assert.equal((await post(url, { calls: [CALL] })).status, 200);
  });
});
