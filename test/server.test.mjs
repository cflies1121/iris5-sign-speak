import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer, configFromEnv } from '../server.mjs';

async function start(t, config) {
  const server = createServer(config);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  return { request: (path, opts) => fetch(base+path, opts), base };
}
const post = (text, extra = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...extra }, body: JSON.stringify({ text }) });
async function settled(request, id) {
  for (let i = 0; i < 40; i++) {
    const result = await (await request('/api/generations/'+id)).json();
    if (result.status !== 'pending') return result;
    await sleep(10);
  }
  throw new Error('Job did not settle.');
}
test('default configuration uses offline mock even if a key exists', () => {
  assert.equal(configFromEnv({ SIGN_SPEAK_API_KEY: 'synthetic-test-token' }).mode, 'mock');
  assert.throws(() => configFromEnv({ SIGN_SPEAK_MODE: 'live' }), /SIGN_SPEAK_API_KEY/);
  assert.throws(() => configFromEnv({ SIGN_SPEAK_MODE: 'typo' }));
  assert.throws(() => configFromEnv({ SIGN_SPEAK_MAX_GENERATIONS: '0' }));
});
test('live configuration submits required default model for missing or blank env and preserves explicit model', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({
      id: 'generation_test', status: 'completed', output: { url: 'https://example.invalid/avatar.mp4' },
    }), { status: 202 });
  });
  const base = { SIGN_SPEAK_MODE: 'live', SIGN_SPEAK_API_KEY: 'synthetic-test-token' };
  for (const model of [undefined, '', 'slg.3.sm']) {
    const config = configFromEnv({ ...base, SIGN_SPEAK_GENERATION_MODEL: model });
    assert.equal(await config.generate('Bus delayed.'), 'https://example.invalid/avatar.mp4');
  }
  assert.deepEqual(calls.map(call => call.body), [
    { model: 'slg.3.md', input: { text: 'Bus delayed.' } },
    { model: 'slg.3.md', input: { text: 'Bus delayed.' } },
    { model: 'slg.3.sm', input: { text: 'Bus delayed.' } },
  ]);
  assert.ok(calls.every(call => call.url === 'https://api.sign-speak.com/v1/sign/generations'));
});
test('HTTP mock job transitions, static UI and actual WebM served', async t => {
  const { request } = await start(t, { generate: async () => '/mock-preview.webm' });
  assert.equal((await request('/')).status, 200);
  assert.match(await (await request('/')).text(), /Fictional service examples/);
  assert.equal((await (await request('/api/config')).json()).mode, 'mock');
  const response = await request('/api/generations', post('Bus delayed.'));
  assert.equal(response.status, 202);
  const job = await response.json();
  assert.equal(job.status, 'pending');
  assert.deepEqual(await settled(request, job.id), { status: 'completed', videoUrl: '/mock-preview.webm' });
  const video = await request('/mock-preview.webm');
  assert.equal(video.headers.get('content-type'), 'video/webm');
  const bytes = Buffer.from(await video.arrayBuffer());
  assert.equal(bytes.subarray(0,4).toString('hex'), '1a45dfa3');
});
test('request validation and origin checks prevent generation', async t => {
  let count = 0;
  const { request, base } = await start(t, { generate: async () => { count++; return '/mock-preview.webm'; } });
  for (const val of [' ', 'a'.repeat(401), null, 123]) {
    assert.equal((await request('/api/generations', post(val))).status, 400);
  }
  assert.equal((await request('/api/generations', post('valid', { Origin: 'https://attacker.invalid' }))).status, 403);
  assert.equal((await request('/api/generations', post('valid', { 'Sec-Fetch-Site': 'cross-site' }))).status, 403);
  // fetch normalizes Host in this runtime; use raw HTTP to actually test rebinding.
  const hostileHostStatus = await new Promise((resolve, reject) => {
    const body = JSON.stringify({ text: 'valid' });
    const req = http.request(base + '/api/generations', { method: 'POST', headers: {
      Host: 'attacker.invalid', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
    } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(body);
  });
  assert.equal(hostileHostStatus, 403);
  assert.equal((await request('/api/generations', { method: 'POST', body: 'valid' })).status, 415);
  assert.equal((await request('/api/generations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  assert.equal((await request('/api/generations', post('a'.repeat(5000)))).status, 413);
  assert.equal((await request('/.env')).status, 404);
  assert.equal((await request('/api/generations/11111111-1111-1111-1111-111111111111')).status, 404);
  assert.equal(count, 0);
});
test('one live job at a time and hard per-process submission cap', async t => {
  let unblock, calls = 0;
  const generate = () => { calls++; return new Promise(resolve => { unblock = resolve; }); };
  const { request } = await start(t, { mode: 'live', maxGenerations: 1, generate });
  const job = await (await request('/api/generations', post('Hello'))).json();
  assert.equal((await request('/api/generations', post('Second attempt'))).status, 409);
  unblock('https://example.invalid/avatar.mp4');
  assert.equal((await settled(request, job.id)).status, 'completed');
  assert.equal((await request('/api/generations', post('Second attempt'))).status, 429);
  assert.equal((await (await request('/api/config')).json()).remaining, 0);
  assert.equal(calls, 1);
});
test('failed jobs consume budget and do not expose arbitrary exceptions', async t => {
  const { request } = await start(t, { mode: 'live', generate: async () => { throw new Error('secret diagnostic'); } });
  const job = await (await request('/api/generations', post('Alert'))).json();
  assert.deepEqual(await settled(request, job.id), { status: 'failed', error: 'Could not generate video. Check the server configuration.' });
  assert.equal((await request('/api/generations', post('Retry'))).status, 429);
});
