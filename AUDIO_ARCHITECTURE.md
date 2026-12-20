# Google Meet Bidirectional Audio Architecture & Troubleshooting Notes

This document explains the audio engineering challenges encountered when bridging **Google Nest Hub 2 ↔ Google Meet ↔ Gemini Live API** inside Playwright/Chromium without virtual audio cables (such as BlackHole), and documents the exact solution implemented in this repository.

---

## 1. End-to-End Audio Flow

```text
[Nest Hub 2 / Phone Mic] (Hardware AEC enabled by Google Meet)
        │  Google Meet WebRTC (E2EE 1:1 Calling)
        ▼
[Chrome for Testing · Google Meet Tab]
   ├── Incoming Audio (Meet -> Gemini):
   │     Built-in MV3 Extension (chrome.tabCapture.getMediaStreamId + consumerTabId)
   │     -> Extension capture tab calls getUserMedia({ chromeMediaSource: 'tab' })
   │     -> 48kHz AudioContext -> downsample to 16kHz 16-bit PCM mono
   │     -> WebSocket ws://127.0.0.1:3456/ws/tab-audio -> Gemini Live API
   │
   └── Outgoing Audio (Gemini -> Meet):
         Gemini Live API (24kHz 16-bit PCM mono)
         -> Playwright CDP push to Meet page (window.__nestLive.playPcm24k)
         -> 48kHz AudioContext Master GainNode fan-out
         -> Fresh MediaStreamAudioDestinationNode per getUserMedia({ audio: true })
         -> Injected into Google Meet's WebRTC upstream microphone
```

---

## 2. Why Direct WebRTC Remote Audio Capture Failed (`vol = 0%`)

During development, we observed a striking symptom: **the caller's voice was clearly audible on the Mac's speakers, yet every in-page WebRTC audio capture method produced flatline silence (`RMS = 0.0`, `vol = 0%`)**.

We tested and ruled out four separate in-page approaches:

1. **`RTCPeerConnection` `track` event + `AudioContext.createMediaStreamSource()`**:
   - Google Meet 1:1 calling creates multiple audio receivers (4 `RTCRtpReceiver`s), where 3 start `muted: true` and the active `muted: false` receiver is attached dynamically.
   - Even after scanning `pc.getReceivers()` every second and attaching Chrome's mandatory hidden muted `<audio>` decode sink (`audio.srcObject = stream; audio.muted = true; audio.play()`), `createMediaStreamSource()` still yielded `0.0` for all 4 tracks.
   - **Root cause**: Google Meet 1:1 calling uses **End-to-End Encryption (E2EE)** via WebRTC Encoded Transform / Insertable Streams and isolated media sinks; Chromium blocks or zeroes out raw Web Audio taps on these remote WebRTC tracks.
2. **`MediaStreamTrackProcessor` (WebCodecs)**:
   - On remote WebRTC audio tracks in Chromium, `reader.read()` stalled indefinitely without throwing an error or delivering `AudioData` frames.
3. **DOM `<audio>` / `<video>` scraping (`document.querySelectorAll('audio')`)**:
   - Returned `[]` for Meet's own playback elements because Meet renders audio through unattached `new Audio()` instances or isolated contexts outside the main light DOM.
4. **Hooking `AudioNode.prototype.connect(..., ctx.destination)`**:
   - Captured `0` nodes because Meet's 1:1 playback path did not route through a standard page-level `AudioContext.destination`.

---

## 3. The Working Solution: `chrome.tabCapture` Extension + `consumerTabId`

Because the caller's voice **was** playing out of the Meet tab's audio output—and Gemini's own voice is injected into Meet's **upstream microphone** (never looped back to the tab's speakers)—capturing the Meet tab's final rendered audio output gives **100% decrypted, echo-free caller audio**.

### Key Implementation Details (`src/meet/tabCaptureExt.ts` & `src/meet/meetBot.ts`)

1. **Use Chrome for Testing (Playwright Chromium), not branded Google Chrome**:
   - Branded Google Chrome (137+) removed support for `--load-extension`. Launching Playwright's `Google Chrome for Testing` binary allows loading our auto-generated local MV3 extension.
2. **Deterministic Extension ID + `--allowlisted-extension-id`**:
   - Generating an RSA public key in `.tab-capture-ext/pubkey.der.b64` and embedding it as `"key"` in `manifest.json` yields a stable extension ID.
   - Passing `--allowlisted-extension-id=<extId>` bypasses the interactive `activeTab` user-gesture requirement for `chrome.tabCapture.getMediaStreamId`.
3. **Use `consumerTabId` with a dedicated background extension tab (not MV3 Offscreen alone)**:
   - Calling `getMediaStreamId({ targetTabId })` for an offscreen document threw `DOMException: Requested device not found`.
   - Opening a background `chrome-extension://<extId>/offscreen.html` tab and passing **`{ targetTabId: meetTab.id, consumerTabId: extTab.id }`** succeeded immediately with a `live` audio track.
4. **CRITICAL: Do NOT pass `--use-fake-ui-for-media-stream`**:
   - In Chrome for Testing, combining `--use-fake-ui-for-media-stream` with `navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId } } })` causes Chrome to reject the tab stream with `NotFoundError: Requested device not found`.
   - Removing `--use-fake-ui-for-media-stream` (relying on Playwright's `permissions: ['microphone', 'camera']` and our in-page `getUserMedia` hook instead) resolved the error completely.
5. **Filter Extension Service Worker Explicitly**:
   - Google Meet registers its own Service Worker, so `context.serviceWorkers()[0]` can point to Meet instead of the extension. We explicitly match `w.url().startsWith('chrome-extension://<extId>')` and run `chrome.tabCapture.getMediaStreamId` inline in `sw.evaluate()`.

---

## 4. Outgoing Audio (Gemini Live → Google Meet Mic)

Two pitfalls also had to be solved on the outgoing path (`src/meet/injectScript.ts`):

1. **Google Meet calls `getUserMedia({ audio: true })` multiple times**:
   - Meet acquires a mic track during call setup, stops it, and acquires a new track once WebRTC connects.
   - Returning `.clone()` of a single `MediaStreamAudioDestinationNode` track caused audio to go silent after Meet closed the first stream.
   - **Fix**: Route all Gemini `AudioBufferSourceNode`s into a persistent **48 kHz `outMasterGain`**, and create a **fresh `MediaStreamAudioDestinationNode`** connected to `outMasterGain` on every `getUserMedia({ audio: true })` call.
2. **Sample Rate Alignment (24 kHz → 48 kHz)**:
   - Gemini Live outputs `audio/pcm;rate=24000`. Creating 24 kHz `AudioBuffer`s inside a standard **48 kHz** `AudioContext` lets Chrome's native resampler feed clean 48 kHz audio into Meet's Opus encoder.
3. **Barge-In (Interruption) Flushing**:
   - Whenever Gemini Live sends `serverContent.interrupted`, `window.__nestLive.flushAudio()` immediately calls `.stop()` on all queued `AudioBufferSourceNode`s and resets `nextPlayTime` so stale audio stops within milliseconds.

---

## 5. Zero-Restart Live Debugging Endpoints

To avoid dropping active Meet calls during debugging, the bridge launches Chrome with `--remote-debugging-port=9222` and exposes live endpoints on `http://localhost:3456`:

- `GET /api/health` — Bridge status, active Gemini session, and live audio telemetry/transcripts.
- `GET /api/debug/scan` — Live inspection of DOM media elements, `RTCRtpReceiver`s, and capture metrics.
- `POST /api/debug/restart-tab-capture` — Re-attaches `chrome.tabCapture` to the active Meet tab mid-call.
- `POST /api/debug/eval` (`{ "code": "..." }`) — Evaluates diagnostic JS inside the live Meet tab.
