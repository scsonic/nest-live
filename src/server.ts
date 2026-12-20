import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from './config.js';
import type { GeminiLiveBridge } from './gemini/liveSession.js';
import type { StageSnapshot, StageStore } from './stage/stageState.js';
import type { TelemetrySnapshot, TelemetryStore } from './stage/telemetry.js';

export function startStageServer(
  stage: StageStore,
  gemini: GeminiLiveBridge,
  telemetry: TelemetryStore,
): http.Server {
  const app = express();
  app.use(express.static(path.resolve('public')));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiActive: gemini.active,
      stageVersion: stage.getSnapshot().version,
      telemetry: telemetry.getSnapshot(),
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws/stage' });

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
    telemetry.addEntry('system', `Gemini Live (${config.geminiLiveModel}) 已連線`);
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
    telemetry.addEntry('system', '偵測到插話打斷 (Barge-in)，已清空 AI 緩衝');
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
          telemetry.setCallState('connected', '本機麥克風測試 (Mac)');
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
