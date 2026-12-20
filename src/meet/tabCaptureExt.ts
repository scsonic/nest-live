import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface TabCaptureExtensionInfo {
  extDir: string;
  extId: string;
}

/**
 * Generates a lightweight local MV3 Chrome Extension that captures the Google Meet tab's
 * rendered audio output via `chrome.tabCapture.getMediaStreamId` (100% immune to WebRTC E2EE,
 * Insertable Streams, and Chromium remote-track silence bugs) and streams 16kHz PCM to
 * `ws://localhost:<port>/ws/tab-audio`.
 */
export function ensureTabCaptureExtension(port: number): TabCaptureExtensionInfo {
  const extDir = path.resolve('.tab-capture-ext');
  const keyFile = path.join(extDir, 'pubkey.der.b64');
  fs.mkdirSync(extDir, { recursive: true });

  let pubKeyB64: string;
  if (fs.existsSync(keyFile)) {
    pubKeyB64 = fs.readFileSync(keyFile, 'utf8').trim();
  } else {
    const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    pubKeyB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    fs.writeFileSync(keyFile, pubKeyB64, 'utf8');
  }

  const der = Buffer.from(pubKeyB64, 'base64');
  const hash = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  const extId = hash
    .split('')
    .map((c) => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16)))
    .join('');

  const manifest = {
    manifest_version: 3,
    name: 'Nest Live Tab Audio Capture',
    version: '1.0.0',
    key: pubKeyB64,
    permissions: ['tabCapture', 'tabs', 'offscreen'],
    host_permissions: ['<all_urls>'],
    background: {
      service_worker: 'sw.js',
    },
  };

  const swJs = `
self.getMeetStreamIdForConsumer = async () => {
  const allTabs = await chrome.tabs.query({});
  const target = allTabs.find((t) => (t.url || '').includes('meet.google.com')) || allTabs[0];
  const consumer = allTabs.find((t) => (t.url || '').startsWith('chrome-extension://'));
  if (!target || !target.id) throw new Error('No Meet tab found');
  if (!consumer || !consumer.id) throw new Error('No extension capture tab found');

  const streamId = await new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId(
      { targetTabId: target.id, consumerTabId: consumer.id },
      (id) => {
        if (id) resolve(id);
        else reject(new Error(chrome.runtime.lastError?.message || 'getMediaStreamId failed'));
      },
    );
  });

  return { ok: true, tabId: target.id, consumerTabId: consumer.id, title: target.title || '', streamId };
};
`;

  const offscreenHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body><script src="offscreen.js"></script></body>
</html>`;

  const offscreenJs = `
let activeStream = null;
let audioCtx = null;
let ws = null;
let captureStarted = false;

function downsampleTo16kBase64(float32, inputSampleRate) {
  const ratio = inputSampleRate / 16000;
  const outLen = Math.floor(float32.length / ratio);
  if (outLen <= 0) return '';
  const pcm = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const s = Math.max(-1, Math.min(1, float32[Math.floor(i * ratio)]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(pcm.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function connectWs(wsUrl) {
  return new Promise((resolve) => {
    if (ws && ws.readyState === WebSocket.OPEN) return resolve(ws);
    ws = new WebSocket(wsUrl);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => resolve(ws);
    ws.onclose = () => {
      if (captureStarted) {
        setTimeout(() => connectWs(wsUrl), 1500);
      }
    };
  });
}

function sendDebug(info) {
  try {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'tab_debug', info }));
    }
  } catch {}
}

window.startTabAudioCapture = async function startTabAudioCapture(streamId, wsUrl) {
  try {
    if (activeStream) {
      activeStream.getTracks().forEach((t) => t.stop());
      activeStream = null;
    }
    if (audioCtx) {
      await audioCtx.close().catch(() => {});
      audioCtx = null;
    }

    captureStarted = true;
    await connectWs(wsUrl);
    sendDebug('requesting_tab_stream');

    activeStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    });

    const tracks = activeStream.getAudioTracks();
    sendDebug('got_tab_stream: tracks=' + tracks.length + ' state=' + (tracks[0]?.readyState || 'none'));

    audioCtx = new AudioContext({ sampleRate: 48000 });
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    sendDebug('audio_ctx_state=' + audioCtx.state + '@' + audioCtx.sampleRate);

    const source = audioCtx.createMediaStreamSource(activeStream);
    const proc = audioCtx.createScriptProcessor(2048, 1, 1);

    const monitorGain = audioCtx.createGain();
    monitorGain.gain.value = 0;

    let sentFirst = false;
    proc.onaudioprocess = (ev) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const input = ev.inputBuffer.getChannelData(0);
      const b64 = downsampleTo16kBase64(input, audioCtx.sampleRate);
      if (b64) {
        if (!sentFirst) {
          sentFirst = true;
          sendDebug('first_pcm_sent');
        }
        ws.send(JSON.stringify({ type: 'tab_audio', data: b64 }));
      }
    };

    source.connect(proc);
    proc.connect(monitorGain);
    monitorGain.connect(audioCtx.destination);
    return { ok: true, ctxState: audioCtx.state, tracks: tracks.length };
  } catch (err) {
    const errStr = err && err.message ? err.message : String(err);
    sendDebug('capture_error:' + errStr);
    return { ok: false, error: errStr };
  }
};
`;

  fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(extDir, 'sw.js'), swJs, 'utf8');
  fs.writeFileSync(path.join(extDir, 'offscreen.html'), offscreenHtml, 'utf8');
  fs.writeFileSync(path.join(extDir, 'offscreen.js'), offscreenJs, 'utf8');

  return { extDir, extId };
}
