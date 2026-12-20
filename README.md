# Nest Live · Nest Hub 2 × Gemini Live × Google Meet Bridge

Bridge a **Google Nest Hub (2nd Gen)** to the **Gemini Live API** over **Google Meet**, streaming an interactive 1024×600 visual canvas (with a lip-synced talking avatar, live vector/SVG drawing, and Nano Banana 2 Lite image generation) directly to the Nest Hub 2 screen.

For a deep dive into how bidirectional Google Meet audio works—and why `chrome.tabCapture` was required to bypass Chromium/Meet E2EE WebRTC silence—see [AUDIO_ARCHITECTURE.md](./AUDIO_ARCHITECTURE.md).

## Features
- **Zero Virtual Audio Drivers**: Uses a built-in Chrome Extension (`chrome.tabCapture`) for Meet→Gemini audio capture and a 48 kHz Web Audio `MediaStreamAudioDestinationNode` fan-out for Gemini→Meet virtual mic injection.
- **Bidirectional Real-Time Voice (`gemini-4-live`)**: Supports low-latency 16 kHz PCM input, 24 kHz PCM output, barge-in (`interrupted` instant buffer flush), and transparent session resumption.
- **Interactive 1024×600 Virtual Camera Stage**:
  - Real-time lip-synced talking avatar (RMS-driven mouth animation, blinking, mood expressions).
  - Agent tool calling for live visuals: `draw_shapes`, `render_svg`, `show_text_card`, `clear_stage`, `set_avatar_mood`.
  - AI image generation via **Nano Banana 2 Lite** (`gemini-3.1-flash-lite-image`) displayed full-screen on the Nest Hub 2.
- **Local Preview & Live Debug Dashboard**: `http://localhost:3456` with caller/mic volume meters, conversation logs, and zero-restart debug endpoints.

## Quick Start

### 1. Configure Environment
Copy `.env.example` to `.env` and fill in your `GEMINI_API_KEY` and `GOOGLE_ACCOUNT`:
```bash
cp .env.example .env
```

### 2. Sign In to Google Meet (One-Time)
```bash
npm run login
```
Sign in with your Meet account in the dedicated `chrome-profile/` window, wait until `meet.google.com/calling` loads, then close the browser window.

### 3. Optional: Local Mic Test (Without Meet)
```bash
npm run stage
```
Open `http://localhost:3456` and click **Start Local Mic Test** to test voice, drawing, and image generation directly on your Mac.

### 4. Start the Google Meet Bridge
```bash
npm start
```
The bridge opens `meet.google.com/calling`, attaches tab audio capture, and waits for incoming calls from your Nest Hub 2.

> To restrict auto-answering to specific callers, set `ALLOWED_CALLERS` in `.env` (comma-separated names or email addresses).
