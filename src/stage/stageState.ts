import { EventEmitter } from 'node:events';
import { loadPrefs, type AvatarPersona } from '../prefs.js';

export type StageStatus = 'idle' | 'listening' | 'speaking' | 'thinking' | 'generating_image';
export type AvatarMood = 'happy' | 'neutral' | 'thinking' | 'surprised' | 'excited';
export type { AvatarPersona };

export interface DrawShape {
  type: 'circle' | 'rect' | 'line' | 'triangle' | 'text' | 'star';
  x: number;
  y: number;
  radius?: number;
  width?: number;
  height?: number;
  x2?: number;
  y2?: number;
  text?: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  fontSize?: number;
}

export interface StageImage {
  dataUrl: string;
  caption?: string;
  prompt?: string;
}

export interface StageTextCard {
  title: string;
  body: string;
  theme?: 'dark' | 'warm' | 'ocean';
}

export interface StageSnapshot {
  version: number;
  status: StageStatus;
  statusDetail: string;
  title: string;
  subtitle: string;
  background: string;
  shapes: DrawShape[];
  svg: string | null;
  html: string | null;
  jsCode: string | null;
  image: StageImage | null;
  textCard: StageTextCard | null;
  avatar: {
    name: string;
    mood: AvatarMood;
    persona: AvatarPersona;
  };
  updatedAt: number;
}

export class StageStore extends EventEmitter {
  private state: StageSnapshot = {
    version: 1,
    status: 'idle',
    statusDetail: 'Idle · Waiting for call',
    title: 'Gemini Live × Nest Hub',
    subtitle: 'Say "draw a circle" or "generate an image of a cat in space"!',
    background: '#0f172a',
    shapes: [],
    svg: null,
    html: null,
    jsCode: null,
    image: null,
    textCard: null,
    avatar: {
      name: 'Gemini',
      mood: 'happy',
      persona: loadPrefs().persona,
    },
    updatedAt: Date.now(),
  };

  getSnapshot(): StageSnapshot {
    return this.state;
  }

  private commit(partial: Partial<StageSnapshot>): StageSnapshot {
    this.state = {
      ...this.state,
      ...partial,
      version: this.state.version + 1,
      updatedAt: Date.now(),
    };
    this.emit('update', this.state);
    return this.state;
  }

  setStatus(status: StageStatus, statusDetail?: string): void {
    this.commit({
      status,
      statusDetail: statusDetail ?? this.defaultStatusLabel(status),
    });
  }

  setSubtitle(subtitle: string): void {
    this.commit({ subtitle });
  }

  setAvatarMood(mood: AvatarMood): void {
    this.commit({
      avatar: { ...this.state.avatar, mood },
    });
  }

  setAvatarPersona(persona: AvatarPersona): void {
    this.commit({
      avatar: { ...this.state.avatar, persona },
    });
  }

  drawShapes(shapes: DrawShape[], options?: { clearFirst?: boolean; title?: string; background?: string }): void {
    const nextShapes = options?.clearFirst ? shapes : [...this.state.shapes, ...shapes];
    this.commit({
      shapes: nextShapes,
      svg: options?.clearFirst ? null : this.state.svg,
      html: null,
      jsCode: null,
      image: null,
      textCard: null,
      title: options?.title ?? this.state.title,
      background: options?.background ?? this.state.background,
    });
  }

  renderSvg(svg: string, title?: string): void {
    this.commit({
      svg,
      html: null,
      jsCode: null,
      shapes: [],
      image: null,
      textCard: null,
      title: title ?? 'Live Drawing',
    });
  }

  renderHtml(html: string, title?: string): void {
    this.commit({
      html,
      svg: null,
      jsCode: null,
      shapes: [],
      image: null,
      textCard: null,
      title: title ?? 'Live HTML View',
    });
  }

  renderJsWidget(jsCode: string, title?: string): void {
    this.commit({
      jsCode,
      html: null,
      svg: null,
      shapes: [],
      image: null,
      textCard: null,
      title: title ?? 'Live JS Widget',
    });
  }

  showTextCard(card: StageTextCard): void {
    this.commit({
      textCard: card,
      shapes: [],
      svg: null,
      html: null,
      jsCode: null,
      image: null,
      title: card.title,
    });
  }

  showImage(image: StageImage): void {
    this.commit({
      image,
      shapes: [],
      svg: null,
      html: null,
      jsCode: null,
      textCard: null,
      title: image.caption ?? 'Nano Banana Lite Image',
      status: 'listening',
      statusDetail: 'Image displayed',
    });
  }

  clearStage(): void {
    this.commit({
      shapes: [],
      svg: null,
      html: null,
      jsCode: null,
      image: null,
      textCard: null,
      title: 'Gemini Live × Nest Hub',
      subtitle: 'Stage cleared. Tell me what you want to draw or generate!',
      background: '#0f172a',
      avatar: { ...this.state.avatar, mood: 'happy' },
    });
  }

  private defaultStatusLabel(status: StageStatus): string {
    switch (status) {
      case 'idle':
        return 'Idle';
      case 'listening':
        return 'Listening...';
      case 'speaking':
        return 'Speaking';
      case 'thinking':
        return 'Thinking...';
      case 'generating_image':
        return 'Gemini is drawing...';
    }
  }
}
