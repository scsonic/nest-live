import { EventEmitter } from 'node:events';

export type StageStatus = 'idle' | 'listening' | 'speaking' | 'thinking' | 'generating_image';
export type AvatarMood = 'happy' | 'neutral' | 'thinking' | 'surprised' | 'excited';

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
  image: StageImage | null;
  textCard: StageTextCard | null;
  avatar: {
    name: string;
    mood: AvatarMood;
  };
  updatedAt: number;
}

export class StageStore extends EventEmitter {
  private state: StageSnapshot = {
    version: 1,
    status: 'idle',
    statusDetail: '待機中 · 等待連線',
    title: 'Gemini Live × Nest Hub',
    subtitle: '說「畫一個圓」或「幫我生一張圖」試試看！',
    background: '#0f172a',
    shapes: [],
    svg: null,
    image: null,
    textCard: null,
    avatar: {
      name: 'Gemini',
      mood: 'happy',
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

  drawShapes(shapes: DrawShape[], options?: { clearFirst?: boolean; title?: string; background?: string }): void {
    const nextShapes = options?.clearFirst ? shapes : [...this.state.shapes, ...shapes];
    this.commit({
      shapes: nextShapes,
      svg: options?.clearFirst ? null : this.state.svg,
      image: null,
      textCard: null,
      title: options?.title ?? this.state.title,
      background: options?.background ?? this.state.background,
    });
  }

  renderSvg(svg: string, title?: string): void {
    this.commit({
      svg,
      shapes: [],
      image: null,
      textCard: null,
      title: title ?? '即時繪圖',
    });
  }

  showTextCard(card: StageTextCard): void {
    this.commit({
      textCard: card,
      shapes: [],
      svg: null,
      image: null,
      title: card.title,
    });
  }

  showImage(image: StageImage): void {
    this.commit({
      image,
      shapes: [],
      svg: null,
      textCard: null,
      title: image.caption ?? 'Nano Banana Lite 生成圖片',
      status: 'listening',
      statusDetail: '圖片已顯示',
    });
  }

  clearStage(): void {
    this.commit({
      shapes: [],
      svg: null,
      image: null,
      textCard: null,
      title: 'Gemini Live × Nest Hub',
      subtitle: '畫面已清空，隨時告訴我你想畫什麼！',
      background: '#0f172a',
      avatar: { ...this.state.avatar, mood: 'happy' },
    });
  }

  private defaultStatusLabel(status: StageStatus): string {
    switch (status) {
      case 'idle':
        return '待機中';
      case 'listening':
        return '聆聽中...';
      case 'speaking':
        return '說話中';
      case 'thinking':
        return '思考中...';
      case 'generating_image':
        return 'Nano Banana Lite 生圖中...';
    }
  }
}
