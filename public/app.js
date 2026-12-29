const samples = [
  { type: 'Detour', text: 'Route 4 is on detour. Buses will use Packard instead of Washtenaw until further notice.' },
  { type: 'Delay', text: 'Route 6 buses are running about 15 minutes late due to traffic.' },
  { type: 'Holiday service', text: 'On New Year’s Day, buses will operate on a Sunday schedule.' },
  { type: 'Fare change', text: 'Starting Monday, the regular adult cash fare will be $2. Please have exact change.' },
  { type: 'Stop closure', text: 'The stop at Michigan Avenue and Huron Street is closed. Please use the next marked stop.' },
];
const $ = id => document.getElementById(id);
let config;
let busy = false;
let preview = false;
let loadingMedia = false;

for (const sample of samples) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'sample';
  button.setAttribute('aria-pressed', 'false');
  const title = document.createElement('strong');
  title.textContent = sample.type;
  const text = document.createElement('span');
  text.textContent = sample.text;
  const arrow = document.createElement('span');
  arrow.className = 'arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '→';
  button.append(title, text, arrow);
  button.addEventListener('click', () => {
    $('announcement').value = sample.text;
    syncSelection();
  });
  $('samples').append(button);
}

function syncSelection() {
  const text = $('announcement').value;
  $('count').textContent = text.length + ' / 400';
  [...$('samples').children].forEach((button, i) => button.setAttribute('aria-pressed', String(text === samples[i].text)));
  $('submit').disabled = busy || !config || !text.trim() || (config.mode === 'live' && config.remaining === 0);
}
$('announcement').addEventListener('input', syncSelection);

async function api(path, init = {}) {
  const response = await fetch(path, { ...init, signal: AbortSignal.timeout(12000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
async function loadConfig() {
  config = await api('/api/config');
  $('mode').textContent = config.mode === 'live' ? 'Live API' : 'Offline mock';
  $('submit').textContent = config.mode === 'mock' ? 'Load offline preview' : 'Generate signing video';
  $('result-title').textContent = config.mode === 'mock' ? 'Offline preview (not ASL)' : 'Signing video';
  $('limit').textContent = config.mode === 'live' ? config.remaining + ' live requests left this session' : 'No API credits used';
  syncSelection();
}
function showError(message) {
  $('error').hidden = false;
  $('error').textContent = message;
  $('status').textContent = 'Video unavailable.';
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

$('generate').addEventListener('submit', async event => {
  event.preventDefault();
  const text = $('announcement').value.trim();
  if (busy || !config || !text || (config.mode === 'live' && config.remaining === 0)) return;
  busy = true;
  $('announcement').disabled = true;
  for (const button of $('samples').children) button.disabled = true;
  syncSelection();
  $('error').hidden = true;
  loadingMedia = false;
  $('retry').hidden = true;
  $('video').pause();
  $('video').hidden = true;
  $('video').removeAttribute('src');
  $('video').load();
  $('placeholder').hidden = false;
  $('transcript').textContent = text;
  $('transcript-panel').hidden = false;
  $('status').textContent = config.mode === 'mock' ? 'Preparing offline preview…' : 'Submitting announcement…';
  // Move focus once, before polling. Completion must not interrupt reading.
  $('result-title').focus();
  try {
    const job = await api('/api/generations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
    });
    $('status').textContent = config.mode === 'mock' ? 'Simulating processing…' : 'Sign-Speak is generating the signing video…';
    const deadline = Date.now() + 210000;
    while (Date.now() < deadline) {
      await wait(1200);
      const state = await api('/api/generations/' + encodeURIComponent(job.id));
      if (state.status === 'failed') throw new Error(state.error);
      if (state.status === 'completed') {
        preview = config.mode === 'mock';
        $('video').setAttribute('aria-label', preview ? 'Offline test clip, not ASL' : 'Generated signing video');
        loadingMedia = true;
        $('video').src = state.videoUrl;
        $('placeholder').hidden = true;
        $('video').hidden = false;
        $('status').textContent = 'Loading video…';
        return;
      }
    }
    throw new Error('Waiting timed out. Check the provider job history before retrying.');
  } catch (error) {
    showError(error.message || 'Could not create video.');
  } finally {
    busy = false;
    $('announcement').disabled = false;
    for (const button of $('samples').children) button.disabled = false;
    try { await loadConfig(); }
    catch { config = undefined; $('mode').textContent = 'Disconnected'; syncSelection(); }
  }
});
$('video').addEventListener('canplay', () => {
  if (!loadingMedia) return;
  loadingMedia = false;
  $('status').textContent = preview
    ? 'Offline test clip — no ASL signing is shown.' : 'Video ready. Press play to watch.';
});
$('video').addEventListener('error', () => {
  if ($('video').hidden || !$('video').getAttribute('src')) return;
  loadingMedia = false;
  showError(preview ? 'The offline clip could not be played.' : 'The video could not be played. Its link may have expired.');
  $('retry').hidden = false;
});
$('retry').addEventListener('click', () => {
  if ($('retry').hidden || !$('video').getAttribute('src')) return;
  $('retry').hidden = true;
  $('error').hidden = true;
  $('status').textContent = 'Reloading video…';
  loadingMedia = true;
  $('video').load();
  $('video').focus();
});
loadConfig().catch(() => showError('Cannot connect to the local server.'));
