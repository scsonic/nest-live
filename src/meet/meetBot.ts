import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { config } from '../config.js';
import { buildMeetInitScript } from './injectScript.js';
import { ensureTabCaptureExtension } from './tabCaptureExt.js';
import type { GeminiLiveBridge } from '../gemini/liveSession.js';
import type { StageSnapshot, StageStore } from '../stage/stageState.js';
import type { TelemetryStore } from '../stage/telemetry.js';

function findChromiumForTesting(): string | undefined {
  const cacheDir = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!fs.existsSync(cacheDir)) return undefined;
  const entries = fs
    .readdirSync(cacheDir)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort()
    .reverse();
  for (const dir of entries) {
    const candidate = path.join(
      cacheDir,
      dir,
      'chrome-mac-arm64',
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    );
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

export class MeetBot {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private capturePage: Page | null = null;
  private extId: string | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private disconnectGraceTimer: NodeJS.Timeout | null = null;
  private inCall = false;
  private tabCaptureActive = false;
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

    this.telemetry.on('update', (snap) => {
      void this.pushMicTelemetryToPage(snap.callerId, snap.micVolume);
    });
  }

  async debugScanAudioSources(): Promise<unknown> {
    if (!this.page || this.page.isClosed()) return { error: 'Meet page not open' };
    return this.page.evaluate(() => window.__nestLive?.scanAudioSources?.() ?? { error: 'hook not loaded' });
  }

  async debugSetCaptureMode(mode: string): Promise<unknown> {
    if (!this.page || this.page.isClosed()) return { error: 'Meet page not open' };
    return this.page.evaluate((m) => window.__nestLive?.setCaptureMode?.(m), mode);
  }

  async debugPlayTestBeep(): Promise<boolean> {
    if (!this.page || this.page.isClosed()) return false;
    return Boolean(await this.page.evaluate(() => window.__nestLive?.playTestBeep?.()));
  }

  async debugEval(code: string): Promise<unknown> {
    if (!this.page || this.page.isClosed()) return { error: 'Meet page not open' };
    return this.page.evaluate((src) => {
      // eslint-disable-next-line no-eval
      return eval(src);
    }, code);
  }

  async debugRestartTabCapture(): Promise<unknown> {
    await this.startExtensionTabCapture();
    return { tabCaptureActive: this.tabCaptureActive };
  }

  async debugReloadRenderer(): Promise<unknown> {
    if (!this.page || this.page.isClosed()) return { error: 'Meet page not open' };
    const spritesPath = path.resolve('public', 'avatarSprites.js');
    const spritesCode = fs.existsSync(spritesPath) ? fs.readFileSync(spritesPath, 'utf8') : '';
    const code = spritesCode + '\n' + fs.readFileSync(path.resolve('public', 'stageRenderer.js'), 'utf8');
    return this.page.evaluate((src) => window.__nestLive?.reloadRenderer?.(src) ?? { error: 'reloadRenderer missing' }, code);
  }

  async start(targetUrl = 'https://meet.google.com/calling'): Promise<void> {
    const chromiumExe = findChromiumForTesting();
    const ext = chromiumExe ? ensureTabCaptureExtension(config.port) : null;
    console.log(
      `[MeetBot] Launching ${chromiumExe ? 'Chrome for Testing (+ TabCapture Ext)' : 'Google Chrome'} with profile: ${config.chromeProfileDir}`,
    );

    const launchArgs = [
      '--remote-debugging-port=9222',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-blink-features=AutomationControlled',
    ];

    if (ext) {
      this.extId = ext.extId;
      launchArgs.push(
        `--disable-extensions-except=${ext.extDir}`,
        `--load-extension=${ext.extDir}`,
        `--allowlisted-extension-id=${ext.extId}`,
      );
    }

    this.context = await chromium.launchPersistentContext(config.chromeProfileDir, {
      ...(chromiumExe ? { executablePath: chromiumExe } : { channel: 'chrome' }),
      headless: config.headless,
      bypassCSP: true,
      viewport: { width: 1280, height: 800 },
      permissions: ['microphone', 'camera', 'notifications'],
      args: launchArgs,
    });

    const initScript = buildMeetInitScript();
    await this.context.addInitScript(initScript);

    this.page = this.context.pages()[0] ?? (await this.context.newPage());

    // Expose CSP-proof CDP bindings for fallback WebRTC audio & call state
    await this.page.exposeFunction('__nestBridgeAudioIn', (base64Pcm16k: string) => {
      // When Chrome Tab Audio Capture extension is active, it streams directly to /ws/tab-audio
      if (this.tabCaptureActive) return;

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
          console.log(`[MeetBot] Fallback Audio IN packets: ${this.audioInPackets} (vol=${Math.round(vol)}%)`);
        }
        this.gemini.sendAudioPcm16(base64Pcm16k);
      }
    });

    await this.page.exposeFunction('__nestBridgeCallState', (state: string) => {
      console.log(`[MeetBot] WebRTC event: ${state}`);
      this.telemetry.addEntry('system', `Meet WebRTC: ${state}`);
      if (state.startsWith('remote_audio_started') || state === 'pc_connected') {
        this.onCallConnected();
      } else if (state === 'pc_disconnected' || state === 'pc_closed' || state === 'pc_failed') {
        this.scheduleCallDisconnectCheck();
      }
    });

    console.log(`[MeetBot] Opening ${targetUrl} ...`);
    await this.page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
    await this.debugReloadRenderer();
    await this.pushStageToPage(this.stage.getSnapshot());

    if (ext) {
      await this.startExtensionTabCapture();
    }

    this.pollTimer = setInterval(() => {
      void this.pollMeetUi();
    }, 1500);
  }

  private async startExtensionTabCapture(): Promise<void> {
    if (!this.context || !this.extId) return;
    try {
      if (!this.capturePage || this.capturePage.isClosed()) {
        this.capturePage = await this.context.newPage();
        await this.capturePage.goto(`chrome-extension://${this.extId}/offscreen.html`, {
          waitUntil: 'domcontentloaded',
        });
        await this.page?.bringToFront();
      }

      let sw = this.context.serviceWorkers().find((w) => w.url().startsWith(`chrome-extension://${this.extId}`));
      if (!sw) {
        sw = await this.context.waitForEvent('serviceworker', {
          predicate: (w) => w.url().startsWith(`chrome-extension://${this.extId}`),
          timeout: 6000,
        });
      }
      const info = (await sw.evaluate(async () => {
        const c = (globalThis as unknown as { chrome: any }).chrome;
        const allTabs = await c.tabs.query({});
        const target = allTabs.find((t: any) => (t.url || '').includes('meet.google.com')) || allTabs[0];
        const consumer = allTabs.find((t: any) => (t.url || '').startsWith('chrome-extension://'));
        if (!target?.id) throw new Error('No Meet tab found');
        if (!consumer?.id) throw new Error('No extension capture tab found');
        const streamId = await new Promise<string>((resolve, reject) => {
          c.tabCapture.getMediaStreamId(
            { targetTabId: target.id, consumerTabId: consumer.id },
            (id: string) => (id ? resolve(id) : reject(new Error(c.runtime.lastError?.message || 'getMediaStreamId failed'))),
          );
        });
        return { streamId, tabId: target.id, title: target.title || '' };
      })) as { streamId: string; tabId: number; title: string };

      const wsUrl = `ws://127.0.0.1:${config.port}/ws/tab-audio`;
      const capRes = await this.capturePage.evaluate(
        ({ sid, url }) =>
          (window as unknown as { startTabAudioCapture: (s: string, u: string) => Promise<{ ok: boolean; error?: string }> }).startTabAudioCapture(
            sid,
            url,
          ),
        { sid: info.streamId, url: wsUrl },
      );

      this.tabCaptureActive = Boolean(capRes?.ok);
      console.log('[MeetBot] Chrome Tab Audio Capture result:', { ...info, streamId: '***', capRes });
      this.telemetry.addEntry(
        'system',
        this.tabCaptureActive
          ? `Tab Audio Capture active (${info.title})`
          : `Tab Audio Capture failed: ${capRes?.error || 'unknown'}`,
      );
    } catch (err) {
      console.warn('[MeetBot] Tab Audio Capture failed (falling back to WebRTC hook):', err);
      this.tabCaptureActive = false;
    }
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
    if (this.inCall && this.gemini.active) return;
    const isFreshCall = !this.inCall;
    this.inCall = true;
    this.audioInPackets = 0;
    this.audioOutPackets = 0;
    this.telemetry.resetPacketCounters();
    this.telemetry.setCallState('connected', 'Google Meet Call');
    this.telemetry.addEntry('system', isFreshCall ? 'Call connected; connecting to Gemini Live...' : 'Redial detected; reconnecting Gemini Live...');
    console.log('[MeetBot] Call connected! Starting Gemini Live session...');
    void this.pushStageToPage(this.stage.getSnapshot());
    // Ensure tab audio capture is attached if not already running
    if (!this.tabCaptureActive) {
      void this.startExtensionTabCapture();
    }
    void this.gemini
      .connect()
      .then(() => {
        // Greet user immediately so they confirm both voice & talking avatar work
        setTimeout(() => {
          if (this.gemini.active && this.inCall) {
            this.gemini.sendTextPrompt(
              'The Google Meet call just connected. Give a brief, friendly one-sentence greeting and mention that the user can ask you to draw or generate images on screen.',
            );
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
    this.telemetry.addEntry('system', 'Call ended; disconnected Gemini Live');
    this.telemetry.setCallState('idle');
    this.gemini.disconnect();
  }

  private async pollMeetUi(): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      // Check all frames (Meet sometimes renders incoming call banners inside sub-frames)
      for (const frame of this.page.frames()) {
        const clicked = await frame
          .evaluate((allowedCallers: string[]) => {
            const bodyText = (document.body?.innerText || '').toLowerCase();
            const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
            const answerBtn = buttons.find((el) => {
              const text = (
                (el.textContent || '') +
                ' ' +
                (el.getAttribute('aria-label') || '') +
                ' ' +
                (el.getAttribute('data-tooltip') || '')
              ).trim();
              const rect = el.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0) return false;
              if (/(拒接|拒绝|掛斷|挂断|取消|離開|离开|decline|reject|hang up|leave|dismiss)/i.test(text)) return false;
              return /(^|\s)(answer|accept|join now|接聽|接听|接受|立即加入|加入通話|加入通话|語音接聽|语音接听|視訊接聽|视频接听)/i.test(text);
            });

            if (answerBtn) {
              if (allowedCallers.length > 0) {
                const matched = allowedCallers.some((c) => bodyText.includes(c));
                if (!matched) return { action: 'ignored_unlisted_caller', label: '' };
              }
              (answerBtn as HTMLElement).click();
              return {
                action: 'clicked_answer',
                label: (answerBtn.textContent || answerBtn.getAttribute('aria-label') || '').trim(),
              };
            }
            return null;
          }, config.allowedCallers)
          .catch(() => null);

        if (clicked?.action === 'clicked_answer') {
          console.log(`[MeetBot] Auto-answered Meet call! (${clicked.label})`);
          this.telemetry.addEntry('system', `Playwright auto-answered call (${clicked.label})`);
          this.onCallConnected();
          break;
        } else if (clicked?.action === 'ignored_unlisted_caller') {
          console.log('[MeetBot] Incoming call ignored (caller not in ALLOWED_CALLERS whitelist).');
        }
      }

      const result = await this.page.evaluate(() => {
        const rawText = document.body?.innerText || '';
        const bodyText = rawText.toLowerCase();
        const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));

        // Extract caller name from incoming call announcement (both Traditional & Simplified Chinese + English)
        const ringMatch = rawText.match(/收到\s*(.+?)\s*的(?:视频|语音|視訊|語音)(?:通话|通話)邀请|Incoming (?:video |audio )?call from (.+)/i);
        const ringingCaller = (ringMatch?.[1] || ringMatch?.[2] || '').trim();

        // If in call and camera is currently OFF, click "Turn on camera / 開啟攝影機 / 开启摄像头"
        const camOffBtn = buttons.find((el) => {
          const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-tooltip') || '')).trim();
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          return /(turn on camera|開啟攝影機|開啟鏡頭|開啟視訊|开启摄像头|打开摄像头)/i.test(label);
        });
        if (camOffBtn) {
          (camOffBtn as HTMLElement).click();
          return { action: 'enabled_camera', label: camOffBtn.getAttribute('aria-label') || '', participants: [] as string[], ringingCaller };
        }

        const participants = window.__nestLive?.getParticipants?.() ?? [];
        if (ringingCaller && !participants.includes(ringingCaller)) {
          participants.unshift(ringingCaller);
        }

        // Detect if call ended screen appeared
        if (/(you left the call|the call has ended|你已離開通話|通話已結束|你已离开通话|通话已结束)/i.test(bodyText)) {
          return { action: 'call_ended_ui', label: '', participants, ringingCaller };
        }

        return { action: 'idle', label: '', participants, ringingCaller };
      });

      if (result.ringingCaller) {
        this.telemetry.setCallerId(result.ringingCaller);
      }
      if (result.participants.length > 0 && this.inCall) {
        this.telemetry.setParticipants(result.participants);
      }

      if (result.action === 'enabled_camera') {
        console.log(`[MeetBot] Auto-enabled virtual camera in Meet! (${result.label})`);
      } else if (result.action === 'call_ended_ui' && this.inCall) {
        this.onCallEnded();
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

  private async pushMicTelemetryToPage(callerId: string, micVolume: number): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      await this.page.evaluate(
        ({ name, vol }) => {
          window.__nestLive?.setMicTelemetry?.(name, vol);
        },
        { name: callerId, vol: micVolume },
      );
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
      reloadRenderer?: (code: string) => unknown;
      setMouthLevel: (level: number) => void;
      setMicTelemetry?: (name: string, vol: number) => void;
      playPcm24k: (base64: string) => void;
      flushAudio: () => void;
      playTestBeep?: () => boolean;
      scanAudioSources?: () => unknown;
      getParticipants?: () => string[];
      setCaptureMode?: (mode: string) => unknown;
      getStats: () => { activePeerCount: number; capturedTracks: number };
    };
  }
}
