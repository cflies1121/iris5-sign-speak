// Exercise the shipped module with minimal DOM events and real loopback jobs.
// Native playback, layout and keyboard navigation still need browser-smoke.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from '../server.mjs';

class Element extends EventTarget {
  children = [];
  value = '';
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(key, value) { this[key] = value; }
  getAttribute(key) { return this[key]; }
  removeAttribute(key) { delete this[key]; }
  focus() { this.focused = true; }
  pause() {}
  load() { this.loads = (this.loads || 0) + 1; }
  fire(type) { this.dispatchEvent(new Event(type)); }
}

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await sleep(10);
  }
  assert.fail('Timed out waiting for ' + check);
}

async function mount(t, mode) {
  let calls = 0;
  const server = createServer({ mode, generate: async () => {
    calls++;
    return '/mock-preview.webm';
  } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const ui = {};
  for (const [tag, id] of html.matchAll(/<[^>]* id="([^"]+)"[^>]*>/g)) {
    ui[id] = Object.assign(new Element(), { hidden: tag.includes(' hidden') });
  }
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, {
    document: { getElementById: id => ui[id], createElement: () => new Element() },
    fetch: (path, init) => {
      const url = new URL(path, origin);
      assert.equal(url.origin, origin);
      return fetch(url, { ...init, redirect: 'error' });
    },
    AbortSignal, setTimeout: callback => setTimeout(callback, 1),
  });
  await until(() => ui.mode.textContent);
  assert.equal(ui.samples.children.length, 5);
  ui.samples.children[1].fire('click');
  assert.equal(ui.submit.disabled, false);
  ui.generate.fire('submit');
  assert.equal(ui['result-title'].focused, true);
  await until(() => ui.video.src && !ui.announcement.disabled);
  assert.match(ui.transcript.textContent, /Route 6/);
  return { ui, calls: () => calls };
}

test('mock preview is identified before submission and never called signing', async t => {
  const { ui } = await mount(t, 'mock');
  assert.match(ui.submit.textContent, /offline preview/i);
  assert.match(ui.video.getAttribute('aria-label'), /not ASL/i);
  assert.match(ui.status.textContent, /loading/i);
  ui.video.fire('canplay');
  assert.match(ui.status.textContent, /no ASL signing/);
  ui.announcement.value = '<b>Edited text</b>';
  ui.announcement.fire('input');
  assert.match(ui.transcript.textContent, /Route 6/);
  ui.generate.fire('submit');
  await until(() => ui.video.src && !ui.announcement.disabled);
  assert.equal(ui.transcript.textContent, ui.announcement.value);
});

test('media failure permits replay without another generation or credit', async t => {
  const { ui, calls } = await mount(t, 'live');
  await until(() => ui.limit.textContent.startsWith('0 '));
  assert.equal(ui.submit.disabled, true);
  assert.match(ui.status.textContent, /loading/i);
  ui.video.fire('error');
  assert.equal(ui.error.hidden, false);
  assert.equal(ui.retry.hidden, false);
  const loads = ui.video.loads;
  ui.retry.fire('click');
  assert.equal(ui.video.loads, loads + 1);
  assert.equal(ui.video.focused, true);
  assert.equal(ui.video.src, '/mock-preview.webm');
  assert.equal(ui.error.hidden, true);
  ui.video.fire('canplay');
  assert.match(ui.status.textContent, /Video ready/);
  assert.equal(ui.retry.hidden, true);
  assert.equal(ui.submit.disabled, true);
  assert.equal(calls(), 1);
});
