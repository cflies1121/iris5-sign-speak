import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { DEFAULT_GENERATION_MODEL, GenerationError, liveGenerator, mockGenerator } from './adapter.mjs';

export const MAX_TEXT = 400;
const MAX_BODY = 4096;
const JOB_TTL = 15 * 60 * 1000;
const MAX_JOBS = 100;
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/mock-preview.webm', ['mock-preview.webm', 'video/webm']],
]);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
async function readJSON(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Send JSON.');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) {
      // Drain the rest without buffering it, then reject without submitting.
      continue;
    }
    chunks.push(chunk);
  }
  if (bytes > MAX_BODY) throw new HttpError(413, 'Request too large.');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON.'); }
}

export function configFromEnv(env = process.env) {
  const mode = env.SIGN_SPEAK_MODE || 'mock';
  if (!['mock', 'live'].includes(mode)) throw new Error('SIGN_SPEAK_MODE must be mock or live.');
  const maxGenerations = Number(env.SIGN_SPEAK_MAX_GENERATIONS || 1);
  if (!Number.isSafeInteger(maxGenerations) || maxGenerations < 1 || maxGenerations > 20) {
    throw new Error('SIGN_SPEAK_MAX_GENERATIONS must be 1–20.');
  }
  return { mode, maxGenerations, generate: mode === 'live'
    ? liveGenerator({ apiKey: env.SIGN_SPEAK_API_KEY, model: env.SIGN_SPEAK_GENERATION_MODEL || DEFAULT_GENERATION_MODEL,
      inputShape: env.SIGN_SPEAK_GENERATION_INPUT || 'nested' })
    : mockGenerator() };
}

export function createServer({ mode = 'mock', maxGenerations = 1, generate = mockGenerator() } = {}) {
  const jobs = new Map();
  let submissions = 0;
  let inFlight = false;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self' https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      // Local-only demo; protect the credit-consuming endpoint against cross-origin
      // browser requests and DNS rebinding. No CORS, no arbitrary provider URLs.
      const host = req.headers.host || '';
      if (!/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host)) {
        throw new HttpError(403, 'This prototype is local-only.');
      }
      if (req.headers.origin && req.headers.origin !== 'http://' + host) {
        throw new HttpError(403, 'Cross-origin requests are not allowed.');
      }
      if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Cross-origin requests are not allowed.');
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && staticFiles.has(path)) {
        const [file, type] = staticFiles.get(path);
        const data = await readFile(new URL('./public/' + file, import.meta.url));
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
        res.end(data);
        return;
      }

      if (req.method === 'GET' && path === '/api/config') {
        return json(res, 200, { mode, remaining: mode === 'live' ? Math.max(0, maxGenerations - submissions) : null, maxText: MAX_TEXT });
      }
      for (const [id, job] of jobs) {
        if (job.status !== 'pending' && Date.now() - job.updatedAt > JOB_TTL) jobs.delete(id);
      }
      if (req.method === 'POST' && path === '/api/generations') {
        const body = await readJSON(req);
        const text = typeof body?.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > MAX_TEXT) throw new HttpError(400, 'Enter an announcement of 1–400 characters.');
        if (mode === 'live' && inFlight) throw new HttpError(409, 'A live generation is already running.');
        if (jobs.size >= MAX_JOBS) throw new HttpError(429, 'Too many recent jobs. Wait before creating another.');
        if (mode === 'live' && submissions >= maxGenerations) throw new HttpError(429, 'Live generation limit reached for this server session.');
        const id = randomUUID();
        const job = { status: 'pending', updatedAt: Date.now() };
        jobs.set(id, job);
        if (mode === 'live') { submissions++; inFlight = true; }
        json(res, 202, { id, status: 'pending' });
        // No auto-resubmission even when the upstream request fails.
        void (async () => {
          try {
            job.videoUrl = await generate(text);
            job.status = 'completed';
          } catch (error) {
            job.error = error instanceof GenerationError ? error.message : 'Could not generate video. Check the server configuration.';
            job.status = 'failed';
          } finally {
            job.updatedAt = Date.now();
            if (mode === 'live') inFlight = false;
          }
        })();
        return;
      }
      const match = /^\/api\/generations\/([a-f0-9-]{36})$/.exec(path);
      if (req.method === 'GET' && match) {
        const job = jobs.get(match[1]);
        if (!job) throw new HttpError(404, 'Job expired or not found.');
        return json(res, 200, { status: job.status, ...(job.videoUrl ? { videoUrl: job.videoUrl } : {}),
          ...(job.error ? { error: job.error } : {}) });
      }
      throw new HttpError(404, 'Not found.');
    } catch (error) {
      if (!res.headersSent) json(res, error instanceof HttpError ? error.status : 500,
        { error: error instanceof HttpError ? error.message : 'Unexpected server error.' });
      else res.end();
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const config = configFromEnv();
    const port = Number(process.env.PORT || 8787);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
    createServer(config).listen(port, '127.0.0.1', () => console.log('Transit Rider Info, Signed: http://127.0.0.1:' + port + ' (' + config.mode + ')'));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
