import { chromium, type BrowserContext, type Page } from 'playwright';
import { config } from '../config.js';
import { buildMeetInitScript } from './injectScript.js';
import type { GeminiLiveBridge } from '../gemini/liveSession.js';
import type { StageSnapshot, StageStore } from '../stage/stageState.js';
import type { TelemetryStore } from '../stage/telemetry.js';

export class MeetBot {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private disconnectGraceTimer: NodeJS.Timeout | null = null;
  private inCall = false;
  private audioInPackets = 0;
  private audioOutPackets = 0;
  private gemini: GeminiLiveBridge;
  private stage: StageStore;
  private telemetry: TelemetryStore;

  constructor(gemini: GeminiLiveBridge, stage: StageStore, telemetry: TelemetryStore) {
    this.gemini = gemini;
    this.stage = stage;
    this.telemetry = telemetry;

    // Forward stage updates to Meet's virtual camera canvas
    this.stage.on('update', (snapshot: StageSnapshot) => {
      void this.pushStageToPage(snapshot);
    });

    // Forward Gemini Live audio & mouth animation to Meet's virtual mic & avatar
    this.gemini.on('audio', (base64Pcm24k: string, rms: number) => {
      void this.pushAudioToPage(base64Pcm24k, rms);
    });

    this.gemini.on('mouthLevel', (level: number) => {
      void this.pushMouthToPage(level);
    });

    this.gemini.on('interrupted', () => {
      void this.flushPageAudio();
    });
  }

  async start(targetUrl = 'https://meet.google.com/calling'): Promise<void> {
    console.log(`[MeetBot] Launching Chrome with persistent profile: ${config.chromeProfileDir}`);
    this.context = await chromium.launchPersistentContext(config.chromeProfileDir, {
      channel: 'chrome',
      headless: config.headless,
      viewport: { width: 1280, height: 800 },
      permissions: ['microphone', 'camera', 'notifications'],
      args: [
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--use-fake-ui-for-media-stream',
        '--disable-blink-features=AutomationControlled',
      ],
    });

    const initScript = buildMeetInitScript();
    await this.context.addInitScript(initScript);

    this.page = this.context.pages()[0] ?? (await this.context.newPage());

    // Expose CSP-proof CDP bindings for remote audio & call state
    await this.page.exposeFunction('__nestBridgeAudioIn', (base64Pcm16k: string) => {
      const buf = Buffer.from(base64Pcm16k, 'base64');
      let sumSq = 0;
      const samples = Math.floor(buf.length / 2);
      for (let i = 0; i < samples; i++) {
        const s = buf.readInt16LE(i * 2) / 32768;
        sumSq += s * s;
      }
      const rms = samples > 0 ? Math.sqrt(sumSq / samples) : 0;
      const vol = Math.min(100, rms * 380);
      this.telemetry.recordMicAudio(vol);

      if (this.gemini.active) {
        this.audioInPackets++;
        if (this.audioInPackets === 1 || this.audioInPackets % 100 === 0) {
          console.log(`[MeetBot] Audio IN packets: ${this.audioInPackets} (vol=${Math.round(vol)}%)`);
        }
        this.gemini.sendAudioPcm16(base64Pcm16k);
      }
    });

    await this.page.exposeFunction('__nestBridgeCallState', (state: string) => {
      console.log(`[MeetBot] WebRTC event: ${state}`);
      this.telemetry.addEntry('system', `Meet WebRTC: ${state}`);
      if (state === 'remote_audio_started' || state === 'pc_connected') {
        this.onCallConnected();
      } else if (state === 'pc_disconnected' || state === 'pc_closed' || state === 'pc_failed') {
        this.scheduleCallDisconnectCheck();
      }
    });

    console.log(`[MeetBot] Opening ${targetUrl} ...`);
    await this.page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
    await this.pushStageToPage(this.stage.getSnapshot());

    this.pollTimer = setInterval(() => {
      void this.pollMeetUi();
    }, 1500);
  }

  async stop(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
    if (this.context) {
      await this.context.close().catch(() => {});
      this.context = null;
      this.page = null;
    }
  }

  private onCallConnected(): void {
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
    if (this.inCall) return;
    this.inCall = true;
    this.audioInPackets = 0;
    this.audioOutPackets = 0;
    this.telemetry.resetPacketCounters();
    this.telemetry.setCallState('connected', 'Nest Hub 2 (Google Meet)');
    this.telemetry.addEntry('system', '通話已接通，正在連線 Gemini Live...');
    console.log('[MeetBot] Call connected! Starting Gemini Live session...');
    void this.pushStageToPage(this.stage.getSnapshot());
    void this.gemini
      .connect()
      .then(() => {
        // Greet user immediately so they confirm both voice & talking avatar work
        setTimeout(() => {
          if (this.gemini.active && this.inCall) {
            this.gemini.sendTextPrompt('通話剛接通，請用繁體中文簡短親切地向使用者打聲招呼（一句話就好），並提醒他可以叫你畫圖或生圖。');
          }
        }, 600);
      })
      .catch((err) => {
        console.error('[MeetBot] Failed to connect Gemini Live:', err);
      });
  }

  private scheduleCallDisconnectCheck(): void {
    if (!this.inCall || this.disconnectGraceTimer) return;
    this.disconnectGraceTimer = setTimeout(async () => {
      this.disconnectGraceTimer = null;
      if (!this.page) return;
      try {
        const stats = await this.page.evaluate(() => window.__nestLive?.getStats?.() ?? { capturedTracks: 0 });
        if (stats.capturedTracks === 0) {
          this.onCallEnded();
        }
      } catch {
        this.onCallEnded();
      }
    }, 3500);
  }

  private onCallEnded(): void {
    if (!this.inCall) return;
    this.inCall = false;
    console.log('[MeetBot] Call ended. Disconnecting Gemini Live to save tokens.');
    this.telemetry.addEntry('system', '通話已結束，已斷開 Gemini Live');
    this.telemetry.setCallState('idle');
    this.gemini.disconnect();
  }

  private async pollMeetUi(): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      const result = await this.page.evaluate((allowedCallers: string[]) => {
        const bodyText = (document.body?.innerText || '').toLowerCase();

        // Check for incoming call answer button (supports English & Traditional Chinese Meet UI)
        const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
        const answerBtn = buttons.find((el) => {
          const text = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')).trim();
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          return /^(answer|accept|接聽|語音接聽|視訊接聽|join now|立即加入)$/i.test(text) ||
            /(answer call|accept call|video answer|接聽來電|語音接聽|視訊接聽)/i.test(text);
        });

        if (answerBtn) {
          if (allowedCallers.length > 0) {
            const matched = allowedCallers.some((c) => bodyText.includes(c));
            if (!matched) {
              return { action: 'ignored_unlisted_caller' };
            }
          }
          (answerBtn as HTMLElement).click();
          return { action: 'clicked_answer', label: answerBtn.textContent || answerBtn.getAttribute('aria-label') };
        }

        // If in call and camera is currently OFF, click "Turn on camera / 開啟攝影機" so Nest Hub sees our canvas
        const camOffBtn = buttons.find((el) => {
          const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-tooltip') || '')).trim();
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          return /(turn on camera|開啟攝影機|開啟鏡頭|開啟視訊)/i.test(label);
        });
        if (camOffBtn) {
          (camOffBtn as HTMLElement).click();
          return { action: 'enabled_camera', label: camOffBtn.getAttribute('aria-label') };
        }

        // Try extracting remote caller / participant name from Meet UI
        const participantEl = document.querySelector('[data-self-name], [data-participant-id] [jsname], [aria-label*="參與者"], [role="dialog"] h1, [role="dialog"] h2');
        const callerName = participantEl?.textContent?.trim() || '';

        // Detect if call ended screen appeared
        if (/(you left the call|the call has ended|你已離開通話|通話已結束)/i.test(bodyText)) {
          return { action: 'call_ended_ui', callerName };
        }

        return { action: 'idle', callerName };
      }, config.allowedCallers);

      if (result.callerName && this.inCall && result.callerName.length < 40) {
        this.telemetry.setCallerId(result.callerName);
      }

      if (result.action === 'clicked_answer') {
        console.log(`[MeetBot] Auto-answered Meet call! (${result.label})`);
        this.onCallConnected();
      } else if (result.action === 'enabled_camera') {
        console.log(`[MeetBot] Auto-enabled virtual camera in Meet! (${result.label})`);
      } else if (result.action === 'ignored_unlisted_caller') {
        console.log('[MeetBot] Incoming call ignored (caller not in ALLOWED_CALLERS whitelist).');
      } else if (result.action === 'call_ended_ui' && this.inCall) {
        this.onCallEnded();
        // Return to calling lobby ready for next call
        setTimeout(() => {
          void this.page?.goto('https://meet.google.com/calling', { waitUntil: 'domcontentloaded' }).catch(() => {});
        }, 2500);
      }
    } catch {
      // Page may be navigating; ignore transient errors
    }
  }

  private async pushStageToPage(snapshot: StageSnapshot): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      await this.page.evaluate((s) => {
        window.__nestLive?.updateStage(s);
      }, snapshot);
    } catch {
      // ignore if page is navigating
    }
  }

  private async pushAudioToPage(base64Pcm24k: string, rms: number): Promise<void> {
    if (!this.page || this.page.isClosed() || !this.inCall) return;
    this.audioOutPackets++;
    if (this.audioOutPackets === 1 || this.audioOutPackets % 100 === 0) {
      console.log(`[MeetBot] Audio OUT packets (Gemini -> NestHub): ${this.audioOutPackets}`);
    }
    try {
      await this.page.evaluate(
        ({ audio, level }) => {
          window.__nestLive?.playPcm24k(audio);
          window.__nestLive?.setMouthLevel(level);
        },
        { audio: base64Pcm24k, level: rms },
      );
    } catch {
      // ignore transient eval errors
    }
  }

  private async pushMouthToPage(level: number): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      await this.page.evaluate((l) => {
        window.__nestLive?.setMouthLevel(l);
      }, level);
    } catch {
      // ignore
    }
  }

  private async flushPageAudio(): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      await this.page.evaluate(() => {
        window.__nestLive?.flushAudio();
        window.__nestLive?.setMouthLevel(0);
      });
    } catch {
      // ignore
    }
  }
}

declare global {
  interface Window {
    __nestLive?: {
      updateStage: (snapshot: StageSnapshot) => void;
      setMouthLevel: (level: number) => void;
      playPcm24k: (base64: string) => void;
      flushAudio: () => void;
      getStats: () => { activePeerCount: number; capturedTracks: number };
    };
  }
}
