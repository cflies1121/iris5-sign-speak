import { setTimeout as sleep } from 'node:timers/promises';

const endpoint = 'https://api.sign-speak.com/v1/sign/generations';
export const DEFAULT_GENERATION_MODEL = 'slg.3.md';
const pending = new Set(['queued', 'pending', 'processing', 'running', 'in_progress']);
const failed = new Set(['failed', 'canceled', 'cancelled', 'expired']);

export class GenerationError extends Error {}

function validVideoUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
}

// The required generation model, nested input, polling path and video
// output were verified against the live API. Flat input remains an
// unverified compatibility override; use the verified nested default.
// Tests use synthetic fixtures.
export function generationPayload(text, { model, inputShape = 'nested' } = {}) {
  if (!['flat', 'nested'].includes(inputShape)) throw new Error('Invalid generation input shape');
  return { model: model || DEFAULT_GENERATION_MODEL, ...(inputShape === 'flat' ? { text } : { input: { text } }) };
}

export function parseGeneration(value) {
  if (!value || typeof value !== 'object') throw new GenerationError('Invalid generation response.');
  const status = value.status;
  if (pending.has(status)) return { state: 'pending' };
  if (failed.has(status)) throw new GenerationError('Sign-Speak could not generate the signing video.');
  if (status !== 'completed' && status !== 'succeeded') throw new GenerationError('Unrecognized generation status.');
  const url = [value.video_url, value.output?.url, value.output?.video_url,
    value.video?.url, value.result?.video_url].find(validVideoUrl);
  if (!url) throw new GenerationError('Generation completed without a usable HTTPS video URL.');
  return { state: 'completed', videoUrl: url };
}

export function liveGenerator({ apiKey, model, inputShape, fetchImpl = fetch,
  wait = sleep, pollMs = 2000, maxPolls = 90, timeoutMs = 15000, overallMs = 180000 } = {}) {
  if (!apiKey || apiKey === 'YOUR_KEY_HERE') throw new Error('Set SIGN_SPEAK_API_KEY before enabling live mode.');
  if (!['flat', 'nested'].includes(inputShape ?? 'nested')) throw new Error('Invalid SIGN_SPEAK_GENERATION_INPUT');
  async function request(url, init) {
    let response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // Never replay a failed/uncertain POST: it may already have consumed credits.
      throw new GenerationError('Sign-Speak connection failed. Check request history before retrying.');
    }
    if (!response.ok) {
      const messages = {
        401: 'Sign-Speak rejected the API key.',
        403: 'Sign-Speak denied API access.',
        402: 'Sign-Speak credit limit reached.',
        429: 'Sign-Speak rate or usage limit reached.',
      };
      throw new GenerationError(messages[response.status] || 'Sign-Speak returned HTTP ' + response.status + '.');
    }
    let data;
    try { data = await response.json(); }
    catch { throw new GenerationError('Sign-Speak returned invalid JSON.'); }
    return { status: response.status, data };
  }
  return async function generate(text) {
    const deadline = Date.now() + overallMs;
    const response = await request(endpoint, {
      method: 'POST', body: JSON.stringify(generationPayload(text, { model, inputShape })),
    });
    if (response.status !== 202) throw new GenerationError('Expected an asynchronous generation job (HTTP 202).');
    const id = response.data?.id;
    // Do not trust arbitrary response-provided polling URLs or forward the key.
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      throw new GenerationError('Sign-Speak did not return a valid job ID.');
    }
    const url = endpoint + '/' + encodeURIComponent(id);
    let state = parseGeneration(response.data);
    for (let i = 0; state.state === 'pending' && i < maxPolls && Date.now() + pollMs < deadline; i++) {
      await wait(pollMs);
      state = parseGeneration((await request(url, { method: 'GET' })).data);
    }
    if (state.state !== 'completed') {
      throw new GenerationError('Still processing after the polling limit. Check the provider job history before retrying.');
    }
    return state.videoUrl;
  };
}

export function mockGenerator({ wait = sleep } = {}) {
  return async () => {
    await wait(1100);
    return '/mock-preview.webm';
  };
}
