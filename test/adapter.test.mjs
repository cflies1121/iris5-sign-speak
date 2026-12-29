import test from 'node:test';
import assert from 'node:assert/strict';
import { generationPayload, parseGeneration, liveGenerator } from '../adapter.mjs';

const base = 'https://api.sign-speak.com/v1/sign/generations';
const fixture = {
  accepted: { id: 'generation_test', status: 'queued' },
  running: { id: 'generation_test', status: 'processing' },
  completed: { id: 'generation_test', status: 'completed', output: { url: 'https://example.invalid/avatar.mp4' } },
};
const response = (value, status = 200) => new Response(JSON.stringify(value), { status });
const noWait = async () => {};

test('payload includes required default model and supports explicit model and input shape', () => {
  assert.deepEqual(generationPayload('Delay'), { model: 'slg.3.md', input: { text: 'Delay' } });
  assert.deepEqual(generationPayload('Delay', { model: '' }), { model: 'slg.3.md', input: { text: 'Delay' } });
  assert.deepEqual(generationPayload('Delay', { model: 'confirmed-production-model', inputShape: 'flat' }),
    { model: 'confirmed-production-model', text: 'Delay' });
  assert.throws(() => generationPayload('Delay', { inputShape: 'invalid' }));
});
test('queued → processing → completed with server-only bearer auth and fixed polling URL', async () => {
  const calls = [];
  const answers = [response(fixture.accepted, 202), response(fixture.running), response(fixture.completed)];
  const generate = liveGenerator({ apiKey: 'synthetic-test-token', wait: noWait, fetchImpl: async (url, opts) => {
    calls.push({ url, opts });
    return answers.shift();
  } });
  assert.equal(await generate('Route delayed.'), fixture.completed.output.url);
  assert.deepEqual(calls.map(c => [c.url, c.opts.method]), [[base, 'POST'], [base+'/generation_test', 'GET'], [base+'/generation_test', 'GET']]);
  assert.deepEqual(JSON.parse(calls[0].opts.body), { model: 'slg.3.md', input: { text: 'Route delayed.' } });
  assert.ok(calls.every(c => c.opts.headers.Authorization === 'Bearer synthetic-test-token' && c.opts.redirect === 'error'));
  assert.equal(calls[1].opts.body, undefined);
});
test('missing key, placeholder key, malformed status and unsafe video URLs rejected', () => {
  assert.throws(() => liveGenerator({}));
  assert.throws(() => liveGenerator({ apiKey: 'YOUR_KEY_HERE' }));
  for (const url of ['http://example.invalid/a.mp4', 'javascript:alert(1)', 'https://u:p@example.invalid/a.mp4']) {
    assert.throws(() => parseGeneration({ status: 'completed', video_url: url }), /HTTPS/);
  }
  assert.throws(() => parseGeneration({ status: 'unknown' }), /Unrecognized/);
  assert.throws(() => parseGeneration({ status: 'failed' }), /could not generate/);
  assert.throws(() => parseGeneration(null), /Invalid/);
});
test('invalid job ID never becomes a polling URL', async () => {
  let calls = 0;
  const generate = liveGenerator({ apiKey: 'synthetic-test-token', wait: noWait, fetchImpl: async () => {
    calls++;
    return response({ id: 'https://attacker.invalid', status: 'queued' }, 202);
  } });
  await assert.rejects(generate('Delay'), /valid job ID/);
  assert.equal(calls, 1);
});
test('bounded polling does not submit again', async () => {
  let posts = 0, gets = 0;
  const generate = liveGenerator({ apiKey: 'synthetic-test-token', maxPolls: 3, wait: noWait, fetchImpl: async (_, opts) => {
    if (opts.method === 'POST') { posts++; return response(fixture.accepted, 202); }
    gets++; return response(fixture.running);
  } });
  await assert.rejects(generate('Delay'), /polling limit/);
  assert.deepEqual([posts, gets], [1, 3]);
});
test('ambiguous POST failure is not retried and provider detail is not leaked', async () => {
  let calls = 0;
  const generate = liveGenerator({ apiKey: 'synthetic-test-token', fetchImpl: async () => {
    calls++; throw new Error('synthetic-test-token private diagnostics');
  } });
  await assert.rejects(generate('Delay'), error => /check request history/i.test(error.message) && !error.message.includes('synthetic-test-token'));
  assert.equal(calls, 1);
});
test('provider HTTP failure is sanitized and no second POST', async () => {
  let calls = 0;
  const generate = liveGenerator({ apiKey: 'synthetic-test-token', fetchImpl: async () => {
    calls++; return response({ message: 'synthetic-test-token' }, 429);
  } });
  await assert.rejects(generate('Delay'), /usage limit/);
  assert.equal(calls, 1);
});
test('202 contract rejects successful but unexpected non-202 POST', async () => {
  const generate = liveGenerator({ apiKey: 'synthetic-test-token', fetchImpl: async () => response(fixture.accepted) });
  await assert.rejects(generate('Delay'), /HTTP 202/);
});
