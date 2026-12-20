import { EventEmitter } from 'node:events';

export interface ConversationEntry {
  id: number;
  time: string;
  speaker: 'user' | 'gemini' | 'tool' | 'system';
  text: string;
}

export interface TelemetrySnapshot {
  callState: 'idle' | 'ringing' | 'connected';
  callerId: string;
  participants: string[];
  micStatus: 'disconnected' | 'capturing' | 'active';
  micVolume: number; // 0..100
  micPackets: number;
  aiStatus: 'disconnected' | 'ready' | 'speaking';
  aiVolume: number; // 0..100
  aiPackets: number;
  entries: ConversationEntry[];
}

export class TelemetryStore extends EventEmitter {
  private state: TelemetrySnapshot = {
    callState: 'idle',
    callerId: 'No active call',
    participants: [],
    micStatus: 'disconnected',
    micVolume: 0,
    micPackets: 0,
    aiStatus: 'disconnected',
    aiVolume: 0,
    aiPackets: 0,
    entries: [],
  };

  private nextEntryId = 1;
  private lastEmitAt = 0;
  private decayTimer: NodeJS.Timeout | null = null;

  constructor() {
    super();
    this.decayTimer = setInterval(() => {
      let changed = false;
      if (this.state.micVolume > 0) {
        this.state.micVolume = Math.max(0, this.state.micVolume - 12);
        if (this.state.micVolume === 0 && this.state.micStatus === 'active') {
          this.state.micStatus = 'capturing';
        }
        changed = true;
      }
      if (this.state.aiVolume > 0) {
        this.state.aiVolume = Math.max(0, this.state.aiVolume - 12);
        if (this.state.aiVolume === 0 && this.state.aiStatus === 'speaking') {
          this.state.aiStatus = 'ready';
        }
        changed = true;
      }
      if (changed) this.emitNow();
    }, 140);
  }

  dispose(): void {
    if (this.decayTimer) clearInterval(this.decayTimer);
  }

  getSnapshot(): TelemetrySnapshot {
    return this.state;
  }

  setCallState(callState: 'idle' | 'ringing' | 'connected', callerId?: string): void {
    this.state.callState = callState;
    if (callerId) this.state.callerId = callerId;
    if (callState === 'idle') {
      this.state.callerId = 'No active call';
      this.state.participants = [];
      this.state.micStatus = 'disconnected';
      this.state.micVolume = 0;
      this.state.aiStatus = 'disconnected';
      this.state.aiVolume = 0;
    }
    this.emitNow();
  }

  setCallerId(callerId: string): void {
    if (!callerId || callerId === this.state.callerId) return;
    this.state.callerId = callerId;
    this.emitNow();
  }

  setParticipants(participants: string[]): void {
    const key = participants.join('|');
    if (key === this.state.participants.join('|')) return;
    this.state.participants = participants;
    if (participants.length > 0) {
      this.state.callerId = participants.join(' · ');
    }
    this.emitNow();
  }

  setAiStatus(status: 'disconnected' | 'ready' | 'speaking'): void {
    this.state.aiStatus = status;
    if (status === 'disconnected') this.state.aiVolume = 0;
    this.emitNow();
  }

  recordMicAudio(volume0to100: number): void {
    this.state.micPackets++;
    this.state.micVolume = Math.max(0, Math.min(100, Math.round(volume0to100)));
    this.state.micStatus = this.state.micVolume >= 4 ? 'active' : 'capturing';
    this.emitThrottled();
  }

  recordAiAudio(volume0to100: number): void {
    this.state.aiPackets++;
    this.state.aiVolume = Math.max(0, Math.min(100, Math.round(volume0to100)));
    this.state.aiStatus = 'speaking';
    this.emitThrottled();
  }

  resetPacketCounters(): void {
    this.state.micPackets = 0;
    this.state.aiPackets = 0;
    this.emitNow();
  }

  addEntry(speaker: ConversationEntry['speaker'], text: string): void {
    const clean = text.trim();
    if (!clean) return;
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    this.state.entries = [
      ...this.state.entries.slice(-39),
      { id: this.nextEntryId++, time, speaker, text: clean },
    ];
    this.emitNow();
  }

  private emitThrottled(): void {
    const now = Date.now();
    if (now - this.lastEmitAt >= 75) {
      this.emitNow();
    }
  }

  private emitNow(): void {
    this.lastEmitAt = Date.now();
    this.emit('update', this.state);
  }
}
