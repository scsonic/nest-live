import dns from 'node:dns';
import { assertConfig, config } from './config.js';

// Avoid Node 24 IPv6 EHOSTUNREACH/ETIMEDOUT stalls on Wi-Fi networks without IPv6 routing
dns.setDefaultResultOrder('ipv4first');
import { StageStore } from './stage/stageState.js';
import { TelemetryStore } from './stage/telemetry.js';
import { GeminiLiveBridge } from './gemini/liveSession.js';
import { startStageServer } from './server.js';
import { MeetBot } from './meet/meetBot.js';

async function main() {
  assertConfig();

  const stageOnly = process.argv.includes('--stage-only');
  const meetUrlArg = process.argv.find((a) => a.startsWith('--meet-url='))?.split('=')[1];

  const stage = new StageStore();
  const telemetry = new TelemetryStore();
  const gemini = new GeminiLiveBridge(stage);
  gemini.on('error', (err) => {
    telemetry.addEntry('system', `Gemini Live transient error: ${err?.message || 'network timeout'}`);
  });

  let meetBot: MeetBot | null = null;
  startStageServer(stage, gemini, telemetry, () =>
    meetBot
      ? {
          scanAudioSources: () => meetBot!.debugScanAudioSources(),
          setCaptureMode: (m) => meetBot!.debugSetCaptureMode(m),
          playTestBeep: () => meetBot!.debugPlayTestBeep(),
          evalInMeet: (code) => meetBot!.debugEval(code),
          restartTabCapture: () => meetBot!.debugRestartTabCapture(),
          reloadRenderer: () => meetBot!.debugReloadRenderer(),
        }
      : null,
  );
  if (!stageOnly) {
    meetBot = new MeetBot(gemini, stage, telemetry);
    await meetBot.start(meetUrlArg || 'https://meet.google.com/calling');
    console.log(`[NestLive] Ready! Waiting for Google Meet call on ${config.googleAccount}...`);
  } else {
    console.log(`[NestLive] Running in --stage-only mode. Open http://localhost:${config.port} to test!`);
  }

  const shutdown = async () => {
    console.log('\n[NestLive] Shutting down...');
    gemini.disconnect();
    telemetry.dispose();
    if (meetBot) await meetBot.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[NestLive] Fatal error:', err);
  process.exit(1);
});
