import { chromium } from 'playwright';
import { config } from './config.js';

async function main() {
  console.log('======================================================');
  console.log(`Opening dedicated Chrome profile: ${config.chromeProfileDir}`);
  console.log(`Please sign in to your Google account: ${config.googleAccount || '(set GOOGLE_ACCOUNT in .env)'}`);
  console.log('Once you see the Google Meet calling screen, close the browser window.');
  console.log('======================================================');

  const context = await chromium.launchPersistentContext(config.chromeProfileDir, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1280, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const page = context.pages()[0] ?? (await context.newPage());
  const loginHintUrl = `https://accounts.google.com/AccountChooser?Email=${encodeURIComponent(config.googleAccount)}&continue=${encodeURIComponent('https://meet.google.com/calling')}`;
  await page.goto(loginHintUrl, { waitUntil: 'domcontentloaded' });

  await new Promise<void>((resolve) => {
    context.on('close', () => resolve());
  });

  console.log('Login session saved to chrome-profile/. Run `npm start` to launch the bridge.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
