import fs from 'node:fs';
import path from 'node:path';

export type AvatarPersona = 'boy' | 'girl';

export interface UserPrefs {
  persona: AvatarPersona;
}

const PREFS_FILE = path.resolve('.nest-live-prefs.json');

export function loadPrefs(): UserPrefs {
  try {
    if (fs.existsSync(PREFS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8'));
      if (parsed?.persona === 'boy' || parsed?.persona === 'girl') {
        return { persona: parsed.persona };
      }
    }
  } catch {
    // ignore corrupt prefs
  }
  return { persona: 'boy' };
}

export function savePrefs(prefs: UserPrefs): void {
  try {
    fs.writeFileSync(PREFS_FILE, JSON.stringify(prefs, null, 2), 'utf8');
  } catch (err) {
    console.warn('[Prefs] Failed to save preferences:', err);
  }
}
