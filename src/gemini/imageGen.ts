import fs from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { config } from '../config.js';

export interface GeneratedImageResult {
  dataUrl: string;
  filePath: string;
  mimeType: string;
  modelUsed: string;
}

export async function generateImageWithNanoBananaLite(
  ai: GoogleGenAI,
  prompt: string,
): Promise<GeneratedImageResult> {
  const modelsToTry = [config.geminiImageModel, 'gemini-2.5-flash-image'];
  let lastError: unknown;

  for (const model of modelsToTry) {
    try {
      console.log(`[ImageGen] Generating with ${model}: ${prompt}`);
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseModalities: ['IMAGE'],
        },
      });

      const candidates = response.candidates ?? [];
      for (const candidate of candidates) {
        const parts = candidate.content?.parts ?? [];
        for (const part of parts) {
          if (part.inlineData?.data) {
            const mimeType = part.inlineData.mimeType || 'image/png';
            const base64 = part.inlineData.data;
            const ext = mimeType.includes('jpeg') ? 'jpg' : 'png';

            await fs.mkdir(config.generatedImagesDir, { recursive: true });
            const filename = `img-${Date.now()}.${ext}`;
            const filePath = path.join(config.generatedImagesDir, filename);
            await fs.writeFile(filePath, Buffer.from(base64, 'base64'));

            console.log(`[ImageGen] Saved ${filePath} (${model})`);
            return {
              dataUrl: `data:${mimeType};base64,${base64}`,
              filePath,
              mimeType,
              modelUsed: model,
            };
          }
        }
      }

      throw new Error(`Model ${model} returned no image inlineData`);
    } catch (err) {
      console.warn(`[ImageGen] Failed with ${model}:`, err instanceof Error ? err.message : err);
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Image generation failed');
}
