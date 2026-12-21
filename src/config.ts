import 'dotenv/config';
import path from 'node:path';

function parseList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export const config = {
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiLiveModel: process.env.GEMINI_LIVE_MODEL ?? 'gemini-4-live',
  geminiImageModel: process.env.GEMINI_IMAGE_MODEL ?? 'gemini-3.1-flash-lite-image',
  geminiVoice: process.env.GEMINI_VOICE ?? 'Aoede',
  geminiVoiceBoy: process.env.GEMINI_VOICE_BOY ?? 'Puck',
  geminiVoiceGirl: process.env.GEMINI_VOICE_GIRL ?? 'Aoede',
  googleAccount: process.env.GOOGLE_ACCOUNT ?? '',
  allowedCallers: parseList(process.env.ALLOWED_CALLERS),
  port: Number(process.env.PORT ?? 3456),
  headless: process.env.HEADLESS === 'true',
  chromeProfileDir: path.resolve('chrome-profile'),
  generatedImagesDir: path.resolve('generated-images'),
};

export function assertConfig(): void {
  if (!config.geminiApiKey) {
    throw new Error('Missing GEMINI_API_KEY in .env');
  }
}
