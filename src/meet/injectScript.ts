import fs from 'node:fs';
import path from 'node:path';

export function buildMeetInitScript(): string {
  const rendererPath = path.resolve('public', 'stageRenderer.js');
  const rendererCode = fs.readFileSync(rendererPath, 'utf8');

  return `
${rendererCode}

(function initNestLiveMeetBridge() {
  if (!location.hostname.includes('meet.google.com')) return;
  if (window.__nestLiveInitialized) return;
  window.__nestLiveInitialized = true;

  // 1. Live 1024x600 Canvas -> Virtual Camera Video Track
  // Must be attached inside viewport (near-zero opacity) so Chrome compositor always paints frames into captureStream()
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 600;
  canvas.style.cssText = 'position:fixed;top:0;left:0;width:320px;height:188px;opacity:0.001;pointer-events:none;z-index:-9999;';
  const attachCanvas = () => {
    if (document.body && !canvas.parentNode) {
      document.body.appendChild(canvas);
    }
  };
  if (document.body) attachCanvas();
  else document.addEventListener('DOMContentLoaded', attachCanvas, { once: true });

  const renderer = window.createNestStageRenderer(canvas);
  renderer.start(true); // setInterval 20fps so background tabs keep rendering

  function getVirtualVideoTrack() {
    attachCanvas();
    const stream = canvas.captureStream(20);
    const track = stream.getVideoTracks()[0];
    return track || null;
  }

  // 2. Virtual Microphone Audio Pipeline (Gemini Live 24kHz PCM -> Meet WebRTC mic)
  // Use standard 48kHz AudioContext for WebRTC compatibility, fan-out via outMasterGain
  // so every getUserMedia({ audio: true }) call gets a fresh, un-cloned destination track!
  let outAudioCtx = null;
  let outMasterGain = null;
  let nextPlayTime = 0;
  let activeSources = [];

  function ensureOutputAudio() {
    if (!outAudioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      outAudioCtx = new AC({ sampleRate: 48000 });
      outMasterGain = outAudioCtx.createGain();
      outMasterGain.gain.value = 1.0;
      nextPlayTime = outAudioCtx.currentTime;

      // Tiny keep-alive signal so WebRTC audio sender never goes dormant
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
        try {
          master.disconnect(dest);
        } catch {}
      });
    }
    return track || null;
  }

  function flushAudio() {
    for (const src of activeSources) {
      try {
        src.stop();
      } catch {}
    }
    activeSources = [];
    if (outAudioCtx) {
      nextPlayTime = outAudioCtx.currentTime;
    }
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

    // Create 24kHz buffer; 48kHz AudioContext automatically resamples cleanly for WebRTC Opus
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

  // 3. Override getUserMedia & enumerateDevices so Meet uses our Virtual Mic + Virtual Camera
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

  // 4. Hook RTCPeerConnection to capture Nest Hub 2's remote audio -> single mixed 16kHz PCM -> Node bridge
  const capturedTrackIds = new Set();
  let activePeerCount = 0;
  let remoteMixerGain = null;
  let remoteProcessor = null;

  function ensureRemoteCapturePipeline() {
    ensureOutputAudio(); // guarantees outAudioCtx (48kHz) is created & running!
    if (remoteMixerGain) return remoteMixerGain;

    remoteMixerGain = outAudioCtx.createGain();
    remoteMixerGain.gain.value = 1.0;

    remoteProcessor = outAudioCtx.createScriptProcessor(2048, 1, 1);
    const zeroGain = outAudioCtx.createGain();
    zeroGain.gain.value = 0;

    let sentCount = 0;
    remoteProcessor.onaudioprocess = (ev) => {
      if (capturedTrackIds.size === 0) return;
      if (typeof window.__nestBridgeAudioIn !== 'function') return;
      const input = ev.inputBuffer.getChannelData(0);
      const b64 = downsampleTo16kBase64(input, outAudioCtx.sampleRate);
      if (b64) {
        sentCount++;
        if (sentCount === 1 && typeof window.__nestBridgeCallState === 'function') {
          window.__nestBridgeCallState('remote_capture_flowing@' + outAudioCtx.sampleRate);
        }
        window.__nestBridgeAudioIn(b64);
      }
    };

    remoteMixerGain.connect(remoteProcessor);
    remoteProcessor.connect(zeroGain);
    zeroGain.connect(outAudioCtx.destination);
    return remoteMixerGain;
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

  function attachRemoteAudioTrack(track) {
    if (!track || track.kind !== 'audio' || capturedTrackIds.has(track.id)) return;
    capturedTrackIds.add(track.id);

    const mixer = ensureRemoteCapturePipeline();
    const remoteStream = new MediaStream([track]);

    // Hidden audio sink attached to DOM so Chrome always pumps WebRTC audio into Web Audio
    const sinkEl = document.createElement('audio');
    sinkEl.srcObject = remoteStream;
    sinkEl.muted = true;
    sinkEl.autoplay = true;
    sinkEl.style.display = 'none';
    if (document.body) document.body.appendChild(sinkEl);
    sinkEl.play().catch(() => {});

    const source = outAudioCtx.createMediaStreamSource(remoteStream);
    source.connect(mixer);

    track.addEventListener('ended', () => {
      capturedTrackIds.delete(track.id);
      try {
        source.disconnect();
        sinkEl.remove();
      } catch {}
    });

    if (typeof window.__nestBridgeCallState === 'function') {
      window.__nestBridgeCallState('remote_audio_started');
    }
  }

  const OrigRTCPeerConnection = window.RTCPeerConnection;
  if (OrigRTCPeerConnection) {
    window.RTCPeerConnection = function PatchedRTCPeerConnection(...args) {
      const pc = new OrigRTCPeerConnection(...args);
      activePeerCount++;

      pc.addEventListener('track', (ev) => {
        if (ev.track && ev.track.kind === 'audio') {
          attachRemoteAudioTrack(ev.track);
        }
      });

      pc.addEventListener('connectionstatechange', () => {
        if (typeof window.__nestBridgeCallState === 'function') {
          window.__nestBridgeCallState('pc_' + pc.connectionState);
        }
      });

      return pc;
    };
    window.RTCPeerConnection.prototype = OrigRTCPeerConnection.prototype;
    Object.setPrototypeOf(window.RTCPeerConnection, OrigRTCPeerConnection);
  }

  // 5. Expose control API for Playwright Node side
  window.__nestLive = {
    updateStage: (snapshot) => renderer.updateState(snapshot),
    setMouthLevel: (level) => renderer.setMouthLevel(level),
    playPcm24k,
    flushAudio,
    getStats: () => ({
      activePeerCount,
      capturedTracks: capturedTrackIds.size,
    }),
  };
})();
`;
}
