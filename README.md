# Transit Rider Info, Signed

An IRIS 5 Hackathon prototype that turns written transit service announcements into signed video, so signing riders get the same service information hearing riders get from audio announcements — with the original written text always visible alongside the video.

It is an independent prototype, not an official service of any transit agency. The five example announcements are fictional, not live transit data. AI-generated signing must be evaluated with fluent Deaf/ASL users before any real deployment, and this prototype should not be relied on for emergency or operational information.

## Try it (free, no API key needed)

Requirements: **Node.js 22 or later.** There are no dependencies to install.

```bash
git clone https://github.com/cflies1121/iris5-sign-speak.git
cd iris5-sign-speak
npm start
```

Then open **http://localhost:8787** in a browser.

Out of the box the app runs in **mock mode**: it makes no API calls and spends no credits. Pick one of the five example announcements (detour, delay, holiday schedule, fare change, stop closure) or type your own text, and the full request flow runs against a bundled preview clip so judges can exercise the complete interface. Mock output is a placeholder preview, **not** ASL signing, and the app labels it as such.

Run the test suite (synthetic fixtures only, no network calls to the provider):

```bash
npm test
```

## Live mode (optional — bring your own key)

To generate real signed video you need your own Sign-Speak API key, available from https://client.sign-speak.com after signing up for the IRIS 5 Hackathon.

1. Copy `.env.example` to `.env`.
2. Set `SIGN_SPEAK_MODE=live` and `SIGN_SPEAK_API_KEY=` to your key.
3. Run `npm start` again.

The key is read only by the local server and is **never sent to the browser**. A per-session submission cap (`SIGN_SPEAK_MAX_GENERATIONS`, default 1) protects your credits from runaway test loops.

## How it works

- The browser talks only to the local Node server — never to the provider directly.
- For a live request, the server calls `POST /v1/sign/generations` with bearer authentication held server-side, sending the announcement text in the verified nested input shape with the generation model `slg.3.md`.
- Generation is asynchronous: the server receives a job (HTTP 202), polls `GET /v1/sign/generations/{id}` with bounded retries, and returns the finished video URL to the page.
- The page plays the video in a native player next to the original announcement text, waits for the player's `canplay` event before announcing readiness, and offers **Reload this video without generating again** if playback fails, so a retry never spends another generation.
- Security posture: the server binds to loopback, rejects non-local Host and cross-origin requests, validates input (400 characters max), does not retry upstream submissions automatically, does not expose provider responses or exception details to the browser, and does not store submitted text.

## Verification status (honest)

- Live generation was verified end-to-end against the real Sign-Speak API during the hackathon submission period: the "Holiday service" example returned a valid H.264 MP4 (720×512, about 4 seconds) in roughly 6 seconds, and the generation contract above (required model field, nested input, polling path, returned video URL) was confirmed from live responses.
- The automated test suite covers the request adapter and the local server with synthetic fixtures; mock mode exercises the full UI flow offline.
- **Not yet done:** evaluation of signing accuracy by fluent Deaf/ASL reviewers. That review is a requirement before any operational use, not an optional extra. The alternative "flat" input shape is an unverified compatibility override; the nested default is the verified path.

## Files

- `server.mjs` — local HTTP server and provider proxy
- `adapter.mjs` — Sign-Speak generation request/polling adapter
- `public/` — the rider-facing page (`index.html`, `app.js`, `style.css`, bundled mock preview)
- `test/` — Node test suite (adapter, server, UI) plus an optional Playwright/Chromium smoke script
- `.env.example` — documented configuration; mock mode is the default
