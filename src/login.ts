import { chromium } from 'playwright';
import { config } from './config.js';

async function main() {
  console.log('======================================================');
  console.log(`正在開啟專用 Chrome Profile：${config.chromeProfileDir}`);
  console.log(`請在瀏覽器中登入你的 Google 帳號：${config.googleAccount}`);
  console.log('登入完成並看到 Google Meet 通話畫面後，直接關閉視窗即可。');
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

  console.log('登入工作階段已儲存到 chrome-profile/！現在可以執行 npm start 啟動橋接。');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
