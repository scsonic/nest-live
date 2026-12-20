import { EventEmitter } from 'node:events';
import { GoogleGenAI, Modality, type LiveServerMessage, type Session } from '@google/genai';
import { config } from '../config.js';
import { stageToolDeclarations } from './tools.js';
import { generateImageWithNanoBananaLite } from './imageGen.js';
import type { AvatarMood, DrawShape, StageStore } from '../stage/stageState.js';

const SYSTEM_INSTRUCTION = `你是運行在 Google Nest Hub 2 上的即時語音與視覺 AI 助理（透過 Google Meet 通話連線）。

重要情境：
1. 你正在 Google Meet 通話中，透過即時視訊畫面分享一個 1024x600 的互動網頁畫布給使用者看（Nest Hub 2 的 7 吋螢幕）。
2. 畫面右下角有一個代表你的可愛小頭像，你說話時頭像的嘴巴會即時跟著動。
3. 你擁有以下即時操控畫面的工具：
   - draw_shapes：在畫布上畫幾何圖形（圓形、矩形、三角形、線條、星星、文字）。例如使用者說「畫一個圓」，請立刻呼叫 draw_shapes！
   - render_svg：畫更複雜的 SVG 插圖、圖表、時鐘、心智圖或流程圖。
   - show_text_card：在螢幕上顯示清晰好讀的重點文字卡片（清單、翻譯、步驟等）。
   - generate_image：呼叫 Nano Banana Lite 生圖模型，生成全新圖片並全螢幕顯示給使用者看！當使用者說「幫我生一張...的圖」、「畫一張逼真的...」，請呼叫 generate_image。
   - set_avatar_mood：改變右下角頭像的表情。
   - clear_stage：清空畫布。

互動風格：
- 預設使用自然親切的繁體中文（台灣口語），回答簡潔俐落，像在講電話一樣不要長篇大論。
- 當使用者要你畫東西或生圖時，立刻呼叫對應的工具，並用一句話告訴使用者你畫了／生了什麼。
- 畫圖時避開右下角頭像區域（x > 820, y > 400）。`;

export class GeminiLiveBridge extends EventEmitter {
  private ai: GoogleGenAI;
  private session: Session | null = null;
  private isConnecting = false;
  private isClosed = true;
  private resumptionHandle: string | undefined;
  private stage: StageStore;
  private speakingResetTimer: NodeJS.Timeout | null = null;
  private currentInputTranscript = '';
  private currentOutputTranscript = '';

  constructor(stage: StageStore) {
    super();
    this.stage = stage;
    this.ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
  }

  get active(): boolean {
    return this.session !== null && !this.isClosed;
  }

  async connect(resumeHandle?: string): Promise<void> {
    if (this.isConnecting || this.session) return;
    this.isConnecting = true;
    this.isClosed = false;

    const handleToUse = resumeHandle ?? this.resumptionHandle;
    console.log(
      `[GeminiLive] Connecting to ${config.geminiLiveModel}${handleToUse ? ' (resuming session)' : ''}...`,
    );
    this.stage.setStatus('thinking', '正在連線 Gemini Live...');

    try {
      this.session = await this.ai.live.connect({
        model: config.geminiLiveModel,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: config.geminiVoice,
              },
            },
          },
          systemInstruction: SYSTEM_INSTRUCTION,
          tools: [{ functionDeclarations: stageToolDeclarations }],
          sessionResumption: handleToUse ? { handle: handleToUse } : {},
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            console.log('[GeminiLive] Connected!');
            this.stage.setStatus('listening', '已連線 · 請說話');
            this.emit('connected');
          },
          onmessage: (message: LiveServerMessage) => {
            void this.handleServerMessage(message);
          },
          onerror: (event: ErrorEvent) => {
            console.error('[GeminiLive] WebSocket error:', event.message || event);
            this.emit('error', event);
          },
          onclose: (event: CloseEvent) => {
            console.log(`[GeminiLive] Closed (code=${event.code}, reason=${event.reason || 'none'})`);
            const shouldReconnect = !this.isClosed && Boolean(this.resumptionHandle);
            this.session = null;
            this.isConnecting = false;
            if (shouldReconnect) {
              console.log('[GeminiLive] Attempting transparent session resumption...');
              setTimeout(() => {
                if (!this.isClosed) {
                  void this.connect(this.resumptionHandle);
                }
              }, 800);
            } else {
              this.stage.setStatus('idle', '通話已結束 · 待機中');
              this.emit('disconnected');
            }
          },
        },
      });
    } catch (err) {
      this.isConnecting = false;
      this.session = null;
      this.stage.setStatus('idle', '連線失敗');
      throw err;
    } finally {
      this.isConnecting = false;
    }
  }

  disconnect(): void {
    this.isClosed = true;
    this.resumptionHandle = undefined;
    if (this.speakingResetTimer) {
      clearTimeout(this.speakingResetTimer);
      this.speakingResetTimer = null;
    }
    if (this.session) {
      try {
        this.session.close();
      } catch {
        // ignore close errors
      }
      this.session = null;
    }
    this.stage.setStatus('idle', '待機中');
    console.log('[GeminiLive] Disconnected cleanly.');
  }

  sendAudioPcm16(base64Pcm16k: string): void {
    if (!this.session || this.isClosed) return;
    try {
      this.session.sendRealtimeInput({
        audio: {
          data: base64Pcm16k,
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch (err) {
      console.warn('[GeminiLive] sendRealtimeInput failed:', err instanceof Error ? err.message : err);
    }
  }

  sendTextPrompt(text: string): void {
    if (!this.session || this.isClosed) return;
    this.session.sendClientContent({
      turns: [{ role: 'user', parts: [{ text }] }],
      turnComplete: true,
    });
  }

  private async handleServerMessage(msg: LiveServerMessage): Promise<void> {
    // 1. Session resumption handle updates
    if (msg.sessionResumptionUpdate?.newHandle) {
      this.resumptionHandle = msg.sessionResumptionUpdate.newHandle;
    }

    if (msg.goAway) {
      console.log('[GeminiLive] Received GoAway notice, will resume session on close.');
    }

    // 2. Barge-in / interruption -> immediately flush Meet/preview audio queue
    if (msg.serverContent?.interrupted) {
      console.log('[GeminiLive] Interrupted by user (barge-in) -> flushing audio');
      this.emit('interrupted');
      this.emit('mouthLevel', 0);
      this.stage.setStatus('listening', '聆聽中...');
    }

    // 3. Transcriptions for on-screen subtitles (accumulate streaming chunks per turn)
    const inputText = msg.serverContent?.inputTranscription?.text;
    if (inputText) {
      this.currentOutputTranscript = '';
      this.currentInputTranscript += inputText;
      if (this.currentInputTranscript.trim()) {
        this.stage.setSubtitle(`你：${this.currentInputTranscript.trim()}`);
      }
    }
    const outputText = msg.serverContent?.outputTranscription?.text;
    if (outputText) {
      this.currentInputTranscript = '';
      this.currentOutputTranscript += outputText;
      if (this.currentOutputTranscript.trim()) {
        this.stage.setSubtitle(`Gemini：${this.currentOutputTranscript.trim()}`);
      }
    }

    // 4. Audio chunks from modelTurn
    const parts = msg.serverContent?.modelTurn?.parts ?? [];
    for (const part of parts) {
      if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/pcm')) {
        const base64Audio = part.inlineData.data;
        const rms = computePcm16Rms(base64Audio);
        this.emit('audio', base64Audio, rms);
        this.emit('mouthLevel', rms);

        if (this.stage.getSnapshot().status !== 'generating_image') {
          if (this.stage.getSnapshot().status !== 'speaking') {
            this.stage.setStatus('speaking', 'Gemini 說話中');
          }
          if (this.speakingResetTimer) clearTimeout(this.speakingResetTimer);
          this.speakingResetTimer = setTimeout(() => {
            this.emit('mouthLevel', 0);
            if (this.active && this.stage.getSnapshot().status === 'speaking') {
              this.stage.setStatus('listening', '聆聽中...');
            }
          }, 450);
        }
      }
    }

    // 5. Turn complete
    if (msg.serverContent?.turnComplete) {
      if (this.currentInputTranscript.trim()) {
        this.emit('transcript', 'user', this.currentInputTranscript.trim());
      }
      if (this.currentOutputTranscript.trim()) {
        this.emit('transcript', 'gemini', this.currentOutputTranscript.trim());
      }
      this.currentInputTranscript = '';
      this.currentOutputTranscript = '';
      this.emit('turnComplete');
    }

    // 6. Tool / Function calls
    if (msg.toolCall?.functionCalls?.length) {
      await this.handleToolCalls(msg.toolCall.functionCalls);
    }
  }

  private async handleToolCalls(
    functionCalls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>,
  ): Promise<void> {
    const functionResponses: Array<{ id?: string; name: string; response: Record<string, unknown> }> = [];

    for (const call of functionCalls) {
      const name = call.name ?? '';
      const args = call.args ?? {};
      console.log(`[GeminiLive] Tool call: ${name}`, JSON.stringify(args).slice(0, 200));
      this.emit('toolLog', name, JSON.stringify(args).slice(0, 120));

      try {
        if (name === 'draw_shapes') {
          const shapes = Array.isArray(args.shapes) ? (args.shapes as DrawShape[]) : [];
          this.stage.drawShapes(shapes, {
            clearFirst: Boolean(args.clearFirst),
            title: typeof args.title === 'string' ? args.title : undefined,
            background: typeof args.background === 'string' ? args.background : undefined,
          });
          this.stage.setAvatarMood('happy');
          functionResponses.push({
            id: call.id,
            name,
            response: { ok: true, drawnCount: shapes.length },
          });
        } else if (name === 'render_svg') {
          const svg = typeof args.svg === 'string' ? args.svg : '';
          const title = typeof args.title === 'string' ? args.title : undefined;
          this.stage.renderSvg(svg, title);
          this.stage.setAvatarMood('excited');
          functionResponses.push({
            id: call.id,
            name,
            response: { ok: true },
          });
        } else if (name === 'show_text_card') {
          this.stage.showTextCard({
            title: String(args.title ?? ''),
            body: String(args.body ?? ''),
            theme: (args.theme as 'dark' | 'warm' | 'ocean') ?? 'dark',
          });
          functionResponses.push({
            id: call.id,
            name,
            response: { ok: true },
          });
        } else if (name === 'generate_image') {
          const prompt = String(args.prompt ?? '');
          const caption = typeof args.caption === 'string' ? args.caption : prompt;
          this.stage.setStatus('generating_image', 'Nano Banana Lite 生圖中...');
          this.stage.setAvatarMood('thinking');

          const result = await generateImageWithNanoBananaLite(this.ai, prompt);
          this.stage.showImage({
            dataUrl: result.dataUrl,
            caption,
            prompt,
          });
          this.stage.setAvatarMood('excited');

          functionResponses.push({
            id: call.id,
            name,
            response: {
              ok: true,
              modelUsed: result.modelUsed,
              message: 'Image generated and is now displayed full-screen on the Meet stage.',
            },
          });
        } else if (name === 'set_avatar_mood') {
          const mood = (args.mood as AvatarMood) ?? 'happy';
          this.stage.setAvatarMood(mood);
          functionResponses.push({ id: call.id, name, response: { ok: true, mood } });
        } else if (name === 'clear_stage') {
          this.stage.clearStage();
          functionResponses.push({ id: call.id, name, response: { ok: true } });
        } else {
          functionResponses.push({
            id: call.id,
            name,
            response: { ok: false, error: `Unknown tool: ${name}` },
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[GeminiLive] Tool ${name} failed:`, message);
        this.stage.setStatus('listening', `工具執行失敗：${message.slice(0, 40)}`);
        functionResponses.push({
          id: call.id,
          name,
          response: { ok: false, error: message },
        });
      }
    }

    if (this.session && !this.isClosed && functionResponses.length > 0) {
      this.session.sendToolResponse({ functionResponses });
    }
  }
}

function computePcm16Rms(base64Pcm: string): number {
  const buf = Buffer.from(base64Pcm, 'base64');
  const sampleCount = Math.floor(buf.length / 2);
  if (sampleCount === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = buf.readInt16LE(i * 2) / 32768;
    sumSq += sample * sample;
  }
  const rms = Math.sqrt(sumSq / sampleCount);
  // Normalize to 0..1 for mouth animation
  return Math.min(1, rms * 4.5);
}
