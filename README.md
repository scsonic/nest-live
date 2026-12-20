# Nest Live · Nest Hub 2 × Gemini Live × Google Meet Bridge

將舊的 **Google Nest Hub 2** 透過 **Google Meet** 橋接到 **Gemini Live API**，並把即時互動網頁畫布（含會隨語音動嘴的小頭像、即時繪圖／SVG、Nano Banana 2 Lite 生圖）透過虛擬鏡頭直接串流到 Nest Hub 2 的 7 吋螢幕。

## 功能特色
- **免虛擬音效卡（方案 A）**：透過 Playwright 攔截 Google Meet 的 WebRTC 音軌與 `getUserMedia`，完全不佔用 Mac 本機喇叭與麥克風。
- **即時語音雙向串接**：Nest Hub 2 遠場麥克風（含硬體回音消除）→ 16kHz PCM → Gemini Live API → 24kHz PCM → Meet 麥克風，支援插話打斷（Barge-in）瞬間清空緩衝。
- **虛擬鏡頭互動畫布（1024×600）**：
  - 右下角**即時動嘴頭像**（隨 Gemini 語音音量即時 Lip-sync + 眨眼 + 表情切換）
  - 口說畫圖（`draw_shapes` / `render_svg` / `show_text_card`）
  - 口說生圖（`generate_image` → 呼叫 **Nano Banana 2 Lite** `gemini-3.1-flash-lite-image` 並全螢幕顯示）
- **本機預覽與麥克風測試介面**：`http://localhost:3456`

## 快速開始

### 1. 登入 Google Meet 帳號（僅需一次）
```bash
npm run login
```
瀏覽器會開啟專用 Chrome Profile，請登入你的 Google 帳號（`.env` 中的 `GOOGLE_ACCOUNT`）並確認看到 Google Meet 畫面後關閉視窗。

### 2. 先在本機測試語音、畫圖與生圖（可選）
```bash
npm run stage
```
打開 `http://localhost:3456`，點「🎙️ 啟動本機麥克風測試」即可直接對 Gemini 說「畫一個圓」或「幫我生一張太空貓咪」。

### 3. 啟動 Google Meet 自動接聽橋接（接 Nest Hub 2）
```bash
npm start
```
啟動後會開啟 Google Meet 通話頁待命。從 Nest Hub 2 撥打 Meet 給你的帳號，Mac 會自動接聽並將互動畫面傳到 Nest Hub 2 螢幕！

> 若只希望自動接聽來自 Nest Hub 帳號的來電，可在 `.env` 設定 `ALLOWED_CALLERS=你的NestHub聯絡人名稱或Email`。
