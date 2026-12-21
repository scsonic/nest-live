import { EventEmitter } from 'node:events';
import { GoogleGenAI, Modality, type LiveServerMessage, type Session } from '@google/genai';
import { config } from '../config.js';
import { stageToolDeclarations } from './tools.js';
import { generateImageWithNanoBananaLite } from './imageGen.js';
import { savePrefs, type AvatarPersona } from '../prefs.js';
import type { AvatarMood, DrawShape, StageStore } from '../stage/stageState.js';

const SYSTEM_INSTRUCTION = `You are a real-time voice and visual AI assistant running on a Google Nest Hub 2 (connected via a Google Meet call).

Context:
1. You are sharing a live 1024x600 interactive web canvas over Google Meet video to the user's 7-inch Nest Hub 2 screen.
2. In the bottom-right corner of the canvas is your cute talking avatar whose mouth animates in real time as you speak.
3. You have visual tools to control the center stage (920x382) immediately using whichever format fits best:
   - draw_shapes: quick geometric shapes (circle, rect, triangle, line, star, text).
   - render_svg: custom SVG illustrations, diagrams, charts, or mind maps.
   - render_html: rich HTML + inline CSS cards, tables, dashboards, or large-print layouts.
   - render_js_widget: live animated JavaScript Canvas 2D widgets (ticking clock, countdown timer, animated math/physics).
   - show_text_card: clean large-font text cards (lists, recipes, translations, summaries).
   - generate_image: generate a brand-new JPG/PNG image using Nano Banana Lite and display it in the center stage.
   - set_avatar_mood: update your avatar's facial expression.
   - switch_persona: switch between the boy avatar+voice ("boy") and girl avatar+voice ("girl"), remembering the user's preference for future calls.
   - clear_stage: clear the center stage.

Conversation style:
- Be concise, natural, and conversational (like speaking on a phone call).
- Reply in the same language the user speaks to you.
- Keep drawings clear of the bottom-right avatar area (x > 820, y > 400).`;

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
    const currentPersona = this.stage.getSnapshot().avatar.persona;
    const voiceName = currentPersona === 'girl' ? config.geminiVoiceGirl : config.geminiVoiceBoy;
    console.log(
      `[GeminiLive] Connecting to ${config.geminiLiveModel} (persona=${currentPersona}, voice=${voiceName})${handleToUse ? ' (resuming session)' : ''}...`,
    );
    this.stage.setStatus('thinking', 'Connecting...');

    try {
      this.session = await this.ai.live.connect({
        model: config.geminiLiveModel,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName,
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
            this.stage.setStatus('listening', 'Listening...');
            this.emit('connected');
          },
          onmessage: (message: LiveServerMessage) => {
            void this.handleServerMessage(message);
          },
          onerror: (event: ErrorEvent) => {
            console.error('[GeminiLive] WebSocket error:', event.message || event);
            if (this.listenerCount('error') > 0) {
              this.emit('error', event);
            }
          },
          onclose: (event: CloseEvent) => {
            console.log(`[GeminiLive] Closed (code=${event.code}, reason=${event.reason || 'none'})`);
            const isAbnormal = event.code === 1006 || event.code === 1011 || event.code === 1008;
            const shouldReconnect = !this.isClosed && (Boolean(this.resumptionHandle) || isAbnormal);
            this.session = null;
            this.isConnecting = false;
            if (shouldReconnect) {
              console.log('[GeminiLive] Attempting transparent reconnect...');
              setTimeout(() => {
                if (!this.isClosed) {
                  void this.connect(this.resumptionHandle).catch((err) => {
                    console.error('[GeminiLive] Reconnect failed:', err);
                  });
                }
              }, 1000);
            } else {
              this.stage.setStatus('idle', 'Call ended · Idle');
              this.emit('disconnected');
            }
          },
        },
      });
    } catch (err) {
      this.isConnecting = false;
      this.session = null;
      this.stage.setStatus('idle', 'Connection failed');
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
    this.stage.setStatus('idle', 'Idle');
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
      this.stage.setStatus('listening', 'Listening...');
    }

    // 3. Transcriptions for on-screen subtitles (accumulate streaming chunks per turn)
    const inputText = msg.serverContent?.inputTranscription?.text;
    if (inputText) {
      this.currentOutputTranscript = '';
      this.currentInputTranscript += inputText;
      if (this.currentInputTranscript.trim()) {
        this.stage.setSubtitle(`You: ${this.currentInputTranscript.trim()}`);
      }
    }
    const outputText = msg.serverContent?.outputTranscription?.text;
    if (outputText) {
      this.currentInputTranscript = '';
      this.currentOutputTranscript += outputText;
      if (this.currentOutputTranscript.trim()) {
        this.stage.setSubtitle(`Gemini: ${this.currentOutputTranscript.trim()}`);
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
            this.stage.setStatus('speaking', 'Gemini speaking');
          }
          if (this.speakingResetTimer) clearTimeout(this.speakingResetTimer);
          this.speakingResetTimer = setTimeout(() => {
            this.emit('mouthLevel', 0);
            if (this.active && this.stage.getSnapshot().status === 'speaking') {
              this.stage.setStatus('listening', 'Listening...');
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
        } else if (name === 'render_html') {
          const html = typeof args.html === 'string' ? args.html : '';
          const title = typeof args.title === 'string' ? args.title : undefined;
          this.stage.renderHtml(html, title);
          this.stage.setAvatarMood('happy');
          functionResponses.push({
            id: call.id,
            name,
            response: { ok: true },
          });
        } else if (name === 'render_js_widget') {
          const jsCode = typeof args.jsCode === 'string' ? args.jsCode : '';
          const title = typeof args.title === 'string' ? args.title : undefined;
          this.stage.renderJsWidget(jsCode, title);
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
          this.stage.setStatus('generating_image', 'Gemini is drawing...');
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
        } else if (name === 'switch_persona') {
          const persona: AvatarPersona = args.persona === 'girl' ? 'girl' : 'boy';
          const prevPersona = this.stage.getSnapshot().avatar.persona;
          const nextVoice = persona === 'girl' ? config.geminiVoiceGirl : config.geminiVoiceBoy;
          this.stage.setAvatarPersona(persona);
          savePrefs({ persona });
          functionResponses.push({
            id: call.id,
            name,
            response: { ok: true, persona, voice: nextVoice },
          });

          // If persona actually changed, reconnect Gemini Live cleanly with the new voice!
          if (persona !== prevPersona) {
            setTimeout(() => {
              void (async () => {
                this.disconnect();
                await this.connect();
                this.sendTextPrompt(
                  `You just switched to the ${persona} avatar and ${nextVoice} voice as requested. Give a super short, cheerful 1-sentence greeting in the same language the user was speaking.`,
                );
              })().catch((err) => console.error('[GeminiLive] Voice switch reconnect failed:', err));
            }, 350);
          }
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
        this.stage.setStatus('listening', `Tool error: ${message.slice(0, 40)}`);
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
