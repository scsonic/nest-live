import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from './config.js';
import type { GeminiLiveBridge } from './gemini/liveSession.js';
import type { StageSnapshot, StageStore } from './stage/stageState.js';
import type { TelemetrySnapshot, TelemetryStore } from './stage/telemetry.js';

export interface MeetDebugHandlers {
  scanAudioSources: () => Promise<unknown>;
  setCaptureMode: (mode: string) => Promise<unknown>;
  playTestBeep: () => Promise<boolean>;
  evalInMeet: (code: string) => Promise<unknown>;
  restartTabCapture: () => Promise<unknown>;
  reloadRenderer: () => Promise<unknown>;
}

export function startStageServer(
  stage: StageStore,
  gemini: GeminiLiveBridge,
  telemetry: TelemetryStore,
  getMeetDebug?: () => MeetDebugHandlers | null,
): http.Server {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.resolve('public')));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiActive: gemini.active,
      stageVersion: stage.getSnapshot().version,
      telemetry: telemetry.getSnapshot(),
    });
  });

  app.get('/api/debug/scan', async (_req, res) => {
    const dbg = getMeetDebug?.();
    res.json(dbg ? await dbg.scanAudioSources() : { error: 'MeetBot not running' });
  });

  app.post('/api/debug/restart-tab-capture', async (_req, res) => {
    const dbg = getMeetDebug?.();
    res.json(dbg ? await dbg.restartTabCapture() : { error: 'MeetBot not running' });
  });

  app.post('/api/debug/reload-renderer', async (_req, res) => {
    const dbg = getMeetDebug?.();
    res.json(dbg ? await dbg.reloadRenderer() : { error: 'MeetBot not running' });
  });

  app.post('/api/debug/eval', async (req, res) => {
    const dbg = getMeetDebug?.();
    if (!dbg) return res.status(503).json({ error: 'MeetBot not running' });
    try {
      const result = await dbg.evalInMeet(String(req.body?.code ?? ''));
      res.json({ ok: true, result });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const tabAudioWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/ws/stage') {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    } else if (pathname === '/ws/tab-audio') {
      tabAudioWss.handleUpgrade(req, socket, head, (ws) => tabAudioWss.emit('connection', ws, req));
    } else {
      socket.destroy();
    }
  });

  let tabAudioPackets = 0;
  let loggedNonZeroTabAudio = false;
  tabAudioWss.on('connection', (ws) => {
    console.log('[StageServer] Chrome Tab Audio Capture extension connected!');
    telemetry.addEntry('system', 'Chrome Tab Audio Capture extension connected.');
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'tab_debug') {
          console.log('[TabAudio Debug]', msg.info);
          telemetry.addEntry('system', `TabAudio: ${msg.info}`);
        } else if (msg.type === 'tab_audio' && typeof msg.data === 'string') {
          const buf = Buffer.from(msg.data, 'base64');
          let sumSq = 0;
          const samples = Math.floor(buf.length / 2);
          for (let i = 0; i < samples; i++) {
            const s = buf.readInt16LE(i * 2) / 32768;
            sumSq += s * s;
          }
          const rms = samples > 0 ? Math.sqrt(sumSq / samples) : 0;
          const vol = Math.min(100, rms * 380);
          telemetry.recordMicAudio(vol);

          tabAudioPackets++;
          if (!loggedNonZeroTabAudio && vol >= 5) {
            loggedNonZeroTabAudio = true;
            console.log(`[TabAudio] FIRST NON-ZERO VOICE DETECTED! vol=${Math.round(vol)}%`);
            telemetry.addEntry('system', `Voice detected from Meet tab (vol=${Math.round(vol)}%)`);
          }
          if (tabAudioPackets === 1 || tabAudioPackets % 150 === 0) {
            console.log(`[TabAudio] packets=${tabAudioPackets} vol=${Math.round(vol)}% geminiActive=${gemini.active}`);
          }

          if (gemini.active) {
            gemini.sendAudioPcm16(msg.data);
          }
        }
      } catch {
        // ignore malformed frames
      }
    });
  });

  const broadcast = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  };

  stage.on('update', (snapshot: StageSnapshot) => {
    broadcast({ type: 'stage', state: snapshot });
  });

  telemetry.on('update', (snapshot: TelemetrySnapshot) => {
    broadcast({ type: 'telemetry', telemetry: snapshot });
  });

  gemini.on('connected', () => {
    telemetry.setAiStatus('ready');
    telemetry.addEntry('system', `Gemini Live (${config.geminiLiveModel}) connected`);
  });

  gemini.on('disconnected', () => {
    telemetry.setAiStatus('disconnected');
  });

  gemini.on('audio', (base64Pcm24k: string, rms: number) => {
    telemetry.recordAiAudio(rms * 100);
    broadcast({ type: 'audio', data: base64Pcm24k });
  });

  gemini.on('mouthLevel', (level: number) => {
    broadcast({ type: 'mouth', level });
  });

  gemini.on('interrupted', () => {
    telemetry.addEntry('system', 'User interrupted (barge-in); flushed AI audio queue');
    broadcast({ type: 'interrupted' });
  });

  gemini.on('transcript', (speaker: 'user' | 'gemini', text: string) => {
    telemetry.addEntry(speaker, text);
  });

  gemini.on('toolLog', (name: string, summary: string) => {
    telemetry.addEntry('tool', `${name}(${summary})`);
  });

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'stage', state: stage.getSnapshot() }));
    ws.send(JSON.stringify({ type: 'telemetry', telemetry: telemetry.getSnapshot() }));

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'local_start') {
          telemetry.resetPacketCounters();
          telemetry.setCallState('connected', 'Local Mic Test (Mac)');
          await gemini.connect();
        } else if (msg.type === 'local_stop') {
          gemini.disconnect();
          telemetry.setCallState('idle');
        } else if (msg.type === 'audio' && typeof msg.data === 'string') {
          const buf = Buffer.from(msg.data, 'base64');
          let sumSq = 0;
          const samples = Math.floor(buf.length / 2);
          for (let i = 0; i < samples; i++) {
            const s = buf.readInt16LE(i * 2) / 32768;
            sumSq += s * s;
          }
          const rms = samples > 0 ? Math.sqrt(sumSq / samples) : 0;
          telemetry.recordMicAudio(Math.min(100, rms * 380));
          gemini.sendAudioPcm16(msg.data);
        } else if (msg.type === 'text' && typeof msg.text === 'string') {
          telemetry.addEntry('user', msg.text);
          if (!gemini.active) {
            await gemini.connect();
          }
          gemini.sendTextPrompt(msg.text);
        } else if (msg.type === 'clear') {
          stage.clearStage();
        } else if (msg.type === 'debug_scan') {
          const dbg = getMeetDebug?.();
          const data = dbg ? await dbg.scanAudioSources() : { error: 'MeetBot is not running' };
          ws.send(JSON.stringify({ type: 'debug_scan_result', data }));
        } else if (msg.type === 'debug_mode' && typeof msg.mode === 'string') {
          const dbg = getMeetDebug?.();
          const data = dbg ? await dbg.setCaptureMode(msg.mode) : { error: 'MeetBot is not running' };
          telemetry.addEntry('system', `Switched capture mode to: ${msg.mode}`);
          ws.send(JSON.stringify({ type: 'debug_scan_result', data }));
        } else if (msg.type === 'debug_beep') {
          const dbg = getMeetDebug?.();
          const ok = dbg ? await dbg.playTestBeep() : false;
          telemetry.addEntry('system', ok ? 'Sent test chime to Meet virtual mic' : 'Unable to send test chime (Meet not open)');
        } else if (msg.type === 'debug_reconnect_gemini') {
          telemetry.addEntry('system', 'Reconnecting Gemini Live...');
          gemini.disconnect();
          await gemini.connect();
        }
      } catch (err) {
        console.error('[StageServer] WS message error:', err);
      }
    });
  });

  server.listen(config.port, () => {
    console.log(`[StageServer] Preview & local test UI: http://localhost:${config.port}`);
  });

  return server;
}
