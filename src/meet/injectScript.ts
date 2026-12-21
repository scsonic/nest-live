import fs from 'node:fs';
import path from 'node:path';

export function buildMeetInitScript(): string {
  const spritesPath = path.resolve('public', 'avatarSprites.js');
  const spritesCode = fs.existsSync(spritesPath) ? fs.readFileSync(spritesPath, 'utf8') : '';
  const rendererPath = path.resolve('public', 'stageRenderer.js');
  const rendererCode = fs.readFileSync(rendererPath, 'utf8');

  return `
${spritesCode}
${rendererCode}

(function initNestLiveMeetBridge() {
  if (!location.hostname.includes('meet.google.com')) return;
  if (window.__nestLiveInitialized) return;
  window.__nestLiveInitialized = true;

  // 1. Live 1280x720 (16:9) Canvas -> Virtual Camera Video Track (matches Meet native 720p)
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  canvas.style.cssText = 'position:fixed;top:0;left:0;width:320px;height:180px;opacity:0.001;pointer-events:none;z-index:-9999;';
  const attachCanvas = () => {
    if (document.body && !canvas.parentNode) {
      document.body.appendChild(canvas);
    }
  };
  if (document.body) attachCanvas();
  else document.addEventListener('DOMContentLoaded', attachCanvas, { once: true });

  let lastStageSnapshot = null;
  let renderer = window.createNestStageRenderer(canvas);
  renderer.start(true);

  function reloadRendererCode(newCode) {
    try {
      if (renderer && renderer.stop) renderer.stop();
      // eslint-disable-next-line no-eval
      (0, eval)(newCode);
      renderer = window.createNestStageRenderer(canvas);
      if (lastStageSnapshot) renderer.updateState(lastStageSnapshot);
      renderer.start(true);
      return { ok: true, width: canvas.width, height: canvas.height };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }

  function getVirtualVideoTrack() {
    attachCanvas();
    const stream = canvas.captureStream(20);
    const track = stream.getVideoTracks()[0];
    return track || null;
  }

  // 2. Virtual Microphone Audio Pipeline (Gemini Live 24kHz PCM -> Meet 48kHz WebRTC mic)
  let outAudioCtx = null;
  let outMasterGain = null;
  let nextPlayTime = 0;
  let activeSources = [];

  function ensureOutputAudio() {
    if (!outAudioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      outAudioCtx = new AC({ sampleRate: 48000 });
      outAudioCtx.__isNestLiveInternal = true;
      outMasterGain = outAudioCtx.createGain();
      outMasterGain.gain.value = 1.0;
      nextPlayTime = outAudioCtx.currentTime;

      const silentGain = outAudioCtx.createGain();
      silentGain.gain.value = 0.00001;
      const osc = outAudioCtx.createOscillator();
      osc.connect(silentGain);
      silentGain.connect(outMasterGain);
      osc.start();
    }
    if (outAudioCtx.state === 'suspended') {
      outAudioCtx.resume().catch(() => {});
    }
    return outMasterGain;
  }

  function createVirtualMicTrack() {
    const master = ensureOutputAudio();
    const dest = outAudioCtx.createMediaStreamDestination();
    master.connect(dest);
    const track = dest.stream.getAudioTracks()[0];
    if (track) {
      track.addEventListener('ended', () => {
        try { master.disconnect(dest); } catch {}
      });
    }
    return track || null;
  }

  function flushAudio() {
    for (const src of activeSources) {
      try { src.stop(); } catch {}
    }
    activeSources = [];
    if (outAudioCtx) nextPlayTime = outAudioCtx.currentTime;
  }

  function playPcm24k(base64) {
    const master = ensureOutputAudio();
    const bin = atob(base64);
    const sampleCount = Math.floor(bin.length / 2);
    if (sampleCount === 0) return;

    const float32 = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      const lo = bin.charCodeAt(i * 2);
      const hi = bin.charCodeAt(i * 2 + 1);
      let val = (hi << 8) | lo;
      if (val >= 0x8000) val -= 0x10000;
      float32[i] = val / 32768;
    }

    const buffer = outAudioCtx.createBuffer(1, sampleCount, 24000);
    buffer.copyToChannel(float32, 0);

    const src = outAudioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(master);

    const now = outAudioCtx.currentTime;
    const startAt = Math.max(now + 0.015, nextPlayTime);
    src.start(startAt);
    nextPlayTime = startAt + buffer.duration;
    activeSources.push(src);
    src.onended = () => {
      activeSources = activeSources.filter((s) => s !== src);
    };
  }

  function playTestBeep() {
    const master = ensureOutputAudio();
    const now = outAudioCtx.currentTime;
    for (const [offset, freq] of [[0, 523.25], [0.16, 659.25]]) {
      const osc = outAudioCtx.createOscillator();
      const gain = outAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.18, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.14);
      osc.connect(gain);
      gain.connect(master);
      osc.start(now + offset);
      osc.stop(now + offset + 0.15);
    }
    return true;
  }

  // 3. Override getUserMedia & enumerateDevices
  const origMediaDevices = navigator.mediaDevices;
  if (origMediaDevices) {
    const origGetUserMedia = origMediaDevices.getUserMedia?.bind(origMediaDevices);
    origMediaDevices.getUserMedia = async function patchedGetUserMedia(constraints) {
      const wantAudio = Boolean(constraints && constraints.audio);
      const wantVideo = Boolean(constraints && constraints.video);
      if (!wantAudio && !wantVideo && origGetUserMedia) {
        return origGetUserMedia(constraints);
      }

      const stream = new MediaStream();
      if (wantAudio) {
        const audioTrack = createVirtualMicTrack();
        if (audioTrack) stream.addTrack(audioTrack);
      }
      if (wantVideo) {
        const videoTrack = getVirtualVideoTrack();
        if (videoTrack) stream.addTrack(videoTrack);
      }
      if (typeof window.__nestBridgeCallState === 'function') {
        window.__nestBridgeCallState('gum_audio=' + wantAudio + '_video=' + wantVideo);
      }
      return stream;
    };

    const origEnumerate = origMediaDevices.enumerateDevices?.bind(origMediaDevices);
    origMediaDevices.enumerateDevices = async function patchedEnumerateDevices() {
      const list = origEnumerate ? await origEnumerate().catch(() => []) : [];
      const hasAudioIn = list.some((d) => d.kind === 'audioinput');
      const hasVideoIn = list.some((d) => d.kind === 'videoinput');
      const augmented = [...list];
      if (!hasAudioIn) {
        augmented.push({
          deviceId: 'nest-live-mic',
          groupId: 'nest-live',
          kind: 'audioinput',
          label: 'Gemini Live Virtual Mic',
          toJSON() { return this; },
        });
      }
      if (!hasVideoIn) {
        augmented.push({
          deviceId: 'nest-live-cam',
          groupId: 'nest-live',
          kind: 'videoinput',
          label: 'Gemini Live Stage Camera (1024x600)',
          toJSON() { return this; },
        });
      }
      return augmented;
    };
  }

  // 4. Multi-Source Remote Audio Capture (Auto-picks whichever source actually has live audio!)
  let captureMode = 'auto'; // 'auto' | 'audio_dest' | 'media_elements' | 'rtc_tracks'
  let activeAutoSource = null;
  const sourceMetrics = {
    audio_dest: { packets: 0, lastRms: 0, peakRms: 0, tappedCount: 0 },
    media_elements: { packets: 0, lastRms: 0, peakRms: 0, tappedCount: 0 },
    rtc_tracks: { packets: 0, lastRms: 0, peakRms: 0, tappedCount: 0 },
  };

  function calcRms(float32) {
    let sumSq = 0;
    for (let i = 0; i < float32.length; i++) sumSq += float32[i] * float32[i];
    return float32.length > 0 ? Math.sqrt(sumSq / float32.length) : 0;
  }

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

  function handleCapturedChunk(sourceKey, float32, sampleRate) {
    const rms = calcRms(float32);
    const m = sourceMetrics[sourceKey];
    m.packets++;
    m.lastRms = Number(rms.toFixed(5));
    if (rms > m.peakRms) m.peakRms = Number(rms.toFixed(5));

    if (captureMode === 'auto') {
      // Lock onto the first source that actually carries non-zero audio!
      if (rms > 0.0005 && activeAutoSource !== sourceKey) {
        activeAutoSource = sourceKey;
        if (typeof window.__nestBridgeCallState === 'function') {
          window.__nestBridgeCallState('auto_locked_source:' + sourceKey + ' (rms=' + rms.toFixed(4) + ')');
        }
      }
      const chosen = activeAutoSource || 'rtc_tracks';
      if (sourceKey !== chosen) return;
    } else if (sourceKey !== captureMode) {
      return;
    }

    if (typeof window.__nestBridgeAudioIn === 'function') {
      const b64 = downsampleTo16kBase64(float32, sampleRate);
      if (b64) window.__nestBridgeAudioIn(b64);
    }
  }

  // Source A: Hook AudioNode.prototype.connect to tap Meet's own AudioContext.destination!
  const tappedDestContexts = new WeakMap();
  const OrigConnect = window.AudioNode && window.AudioNode.prototype.connect;
  if (OrigConnect) {
    window.AudioNode.prototype.connect = function patchedConnect(dest, ...rest) {
      const result = OrigConnect.call(this, dest, ...rest);
      try {
        const ctx = this.context;
        if (
          ctx &&
          !ctx.__isNestLiveInternal &&
          dest === ctx.destination &&
          !this.__isNestTapNode
        ) {
          let tap = tappedDestContexts.get(ctx);
          if (!tap) {
            const mixer = ctx.createGain();
            mixer.__isNestTapNode = true;
            const proc = ctx.createScriptProcessor(2048, 1, 1);
            proc.__isNestTapNode = true;
            const zero = ctx.createGain();
            zero.__isNestTapNode = true;
            zero.gain.value = 0;

            proc.onaudioprocess = (ev) => {
              handleCapturedChunk('audio_dest', ev.inputBuffer.getChannelData(0), ctx.sampleRate);
            };
            OrigConnect.call(mixer, proc);
            OrigConnect.call(proc, zero);
            OrigConnect.call(zero, ctx.destination);
            tap = mixer;
            tappedDestContexts.set(ctx, tap);
            sourceMetrics.audio_dest.tappedCount++;
            if (typeof window.__nestBridgeCallState === 'function') {
              window.__nestBridgeCallState('tapped_meet_audiocontext@' + ctx.sampleRate);
            }
          }
          OrigConnect.call(this, tap);
        }
      } catch {}
      return result;
    };
  }

  // Source B: Tap Meet's live <audio>/<video> DOM elements (via captureStream() & srcObject)
  const tappedMediaEls = new WeakSet();
  let mediaMixer = null;
  function ensureMediaMixer() {
    ensureOutputAudio();
    if (mediaMixer) return mediaMixer;
    mediaMixer = outAudioCtx.createGain();
    const proc = outAudioCtx.createScriptProcessor(2048, 1, 1);
    const zero = outAudioCtx.createGain();
    zero.gain.value = 0;
    proc.onaudioprocess = (ev) => {
      handleCapturedChunk('media_elements', ev.inputBuffer.getChannelData(0), outAudioCtx.sampleRate);
    };
    mediaMixer.connect(proc);
    proc.connect(zero);
    zero.connect(outAudioCtx.destination);
    return mediaMixer;
  }

  function scanAndTapMediaElements() {
    const els = Array.from(document.querySelectorAll('audio, video'));
    for (const el of els) {
      if (el.__isNestInternalSink || tappedMediaEls.has(el)) continue;
      const hasSrc = Boolean(el.srcObject) || Boolean(el.currentSrc);
      if (!hasSrc) continue;
      // Only tap audio elements or video elements that have audio tracks
      if (el.tagName === 'VIDEO' && el.srcObject && el.srcObject.getAudioTracks && el.srcObject.getAudioTracks().length === 0) {
        continue;
      }
      try {
        const mixer = ensureMediaMixer();
        let streamToTap = null;
        if (typeof el.captureStream === 'function') {
          try {
            const cs = el.captureStream();
            if (cs && cs.getAudioTracks().length > 0) streamToTap = cs;
          } catch {}
        }
        if (!streamToTap && el.srcObject && el.srcObject.getAudioTracks && el.srcObject.getAudioTracks().length > 0) {
          streamToTap = el.srcObject;
        }
        if (streamToTap) {
          const srcNode = outAudioCtx.createMediaStreamSource(streamToTap);
          srcNode.connect(mixer);
          tappedMediaEls.add(el);
          sourceMetrics.media_elements.tappedCount++;
          if (typeof window.__nestBridgeCallState === 'function') {
            window.__nestBridgeCallState('tapped_dom_' + el.tagName.toLowerCase() + '_tracks=' + streamToTap.getAudioTracks().length);
          }
        }
      } catch {}
    }
  }
  setInterval(scanAndTapMediaElements, 1500);

  // Source C: Hook RTCPeerConnection remote streams
  const capturedTrackIds = new Set();
  const peerConnections = [];
  let rtcMixer = null;

  function ensureRtcMixer() {
    ensureOutputAudio();
    if (rtcMixer) return rtcMixer;
    rtcMixer = outAudioCtx.createGain();
    const proc = outAudioCtx.createScriptProcessor(2048, 1, 1);
    const zero = outAudioCtx.createGain();
    zero.gain.value = 0;
    proc.onaudioprocess = (ev) => {
      if (capturedTrackIds.size === 0) return;
      handleCapturedChunk('rtc_tracks', ev.inputBuffer.getChannelData(0), outAudioCtx.sampleRate);
    };
    rtcMixer.connect(proc);
    proc.connect(zero);
    zero.connect(outAudioCtx.destination);
    return rtcMixer;
  }

  function attachRemoteAudioTrack(track, origStream) {
    if (!track || track.kind !== 'audio' || capturedTrackIds.has(track.id)) return;
    capturedTrackIds.add(track.id);
    sourceMetrics.rtc_tracks.tappedCount++;

    const mixer = ensureRtcMixer();
    const stream = origStream || new MediaStream([track]);

    // Mandatory Chromium fix: remote WebRTC audio track must be played by a muted <audio> element in DOM
    // or Chrome Web Audio API outputs flatline silence (0.0).
    const sinkEl = document.createElement('audio');
    sinkEl.__isNestInternalSink = true;
    sinkEl.srcObject = stream;
    sinkEl.muted = true;
    sinkEl.autoplay = true;
    sinkEl.style.display = 'none';
    if (document.body) document.body.appendChild(sinkEl);
    sinkEl.play().catch(() => {});

    const srcNode = outAudioCtx.createMediaStreamSource(stream);
    srcNode.connect(mixer);

    track.addEventListener('ended', () => {
      capturedTrackIds.delete(track.id);
      try {
        srcNode.disconnect();
        sinkEl.remove();
      } catch {}
    });

    if (typeof window.__nestBridgeCallState === 'function') {
      window.__nestBridgeCallState('remote_audio_started:' + track.id.slice(0, 8) + '(muted=' + track.muted + ')');
    }
  }

  function scanPeerReceivers() {
    for (const pc of peerConnections) {
      if (!pc.getReceivers) continue;
      for (const r of pc.getReceivers()) {
        if (r.track && r.track.kind === 'audio' && r.track.readyState === 'live') {
          attachRemoteAudioTrack(r.track, null);
        }
      }
    }
  }
  setInterval(scanPeerReceivers, 1000);

  const OrigRTCPeerConnection = window.RTCPeerConnection;
  if (OrigRTCPeerConnection) {
    window.RTCPeerConnection = function PatchedRTCPeerConnection(...args) {
      const pc = new OrigRTCPeerConnection(...args);
      peerConnections.push(pc);

      pc.addEventListener('track', (ev) => {
        if (ev.track && ev.track.kind === 'audio') {
          attachRemoteAudioTrack(ev.track, ev.streams && ev.streams[0]);
        }
      });

      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'connected') {
          scanPeerReceivers();
          scanAndTapMediaElements();
        }
        if (typeof window.__nestBridgeCallState === 'function') {
          window.__nestBridgeCallState('pc_' + pc.connectionState);
        }
      });

      return pc;
    };
    window.RTCPeerConnection.prototype = OrigRTCPeerConnection.prototype;
    Object.setPrototypeOf(window.RTCPeerConnection, OrigRTCPeerConnection);
  }

  function getMeetParticipants() {
    const names = new Set();
    const selectors = [
      '[data-participant-id] [data-self-name]',
      '[data-participant-id] span',
      '[data-self-name]',
      '[role="dialog"] h1',
      '[role="dialog"] h2',
      '[role="dialog"] [role="heading"]',
      '[aria-label*="@"]',
      'h1',
      'h2',
    ];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        const txt = (el.textContent || '').trim();
        if (
          txt &&
          txt.length >= 2 &&
          txt.length <= 60 &&
          !/^(你|You|Google Meet|通話|更多選項|More options|關閉|Close|靜音|Mute|接聽|掛斷|離開通話|開啟攝影機|關閉攝影機|開啟麥克風|關閉麥克風|與其他人通話)$/i.test(txt) &&
          !/^\d{1,2}:\d{2}/.test(txt)
        ) {
          names.add(txt);
        }
      }
    }
    // Also grab any visible email addresses on the page (e.g. scsonic@gmail.com)
    const bodyTxt = document.body?.innerText || '';
    const emails = bodyTxt.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    for (const em of emails) {
      if (!em.toLowerCase().includes('yougangkuo')) names.add(em);
    }
    return Array.from(names).slice(0, 8);
  }

  function scanAudioSources() {
    scanPeerReceivers();
    scanAndTapMediaElements();
    const domMedia = Array.from(document.querySelectorAll('audio, video')).map((el, idx) => ({
      idx,
      tag: el.tagName,
      paused: el.paused,
      muted: el.muted,
      volume: el.volume,
      readyState: el.readyState,
      audioTracks: el.srcObject && el.srcObject.getAudioTracks ? el.srcObject.getAudioTracks().length : 0,
      tapped: tappedMediaEls.has(el),
    }));
    const rtcReceivers = [];
    for (const pc of peerConnections) {
      for (const r of pc.getReceivers ? pc.getReceivers() : []) {
        if (r.track && r.track.kind === 'audio') {
          rtcReceivers.push({
            id: r.track.id.slice(0, 10),
            enabled: r.track.enabled,
            muted: r.track.muted,
            readyState: r.track.readyState,
            pcState: pc.connectionState,
          });
        }
      }
    }
    return {
      captureMode,
      activeAutoSource,
      outAudioCtxState: outAudioCtx ? outAudioCtx.state : 'none',
      sourceMetrics,
      domMedia,
      rtcReceivers,
    };
  }

  // 5. Expose control & live debug API for Playwright Node side
  window.__nestLive = {
    updateStage: (snapshot) => {
      lastStageSnapshot = snapshot;
      renderer.updateState(snapshot);
    },
    reloadRenderer: reloadRendererCode,
    setMouthLevel: (level) => renderer.setMouthLevel(level),
    setMicTelemetry: (name, vol) => renderer.setMicTelemetry(name, vol),
    playPcm24k,
    flushAudio,
    playTestBeep,
    scanAudioSources,
    getParticipants: getMeetParticipants,
    setCaptureMode: (mode) => {
      captureMode = mode;
      if (mode !== 'auto') activeAutoSource = mode;
      else activeAutoSource = null;
      return { captureMode, activeAutoSource };
    },
    getStats: () => ({
      activePeerCount: peerConnections.length,
      capturedTracks: capturedTrackIds.size,
      captureMode,
      activeAutoSource,
    }),
  };
})();
`;
}
