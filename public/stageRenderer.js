/**
 * Shared 1280x720 (16:9) Canvas Stage Renderer — Tuned for 7" Nest Hub 2 viewing distance
 * Supports:
 *  - JPG / PNG images (Nano Banana 2 Lite)
 *  - SVG illustrations / diagrams
 *  - HTML + CSS layouts (via SVG foreignObject)
 *  - Live animated Canvas JS widgets (via renderJs)
 *  - Vector shapes & large-print text cards
 *  - Expressive, energetic smart-kid talking avatar with glasses & lip-sync
 */
(function (globalScope) {
  const WIDTH = 1280;
  const HEIGHT = 720;

  // Nest Hub 2 Google Meet safe-area insets
  const SAFE_TOP = 84;
  const SAFE_BOTTOM = 114; // usable bottom y = 606
  const SAFE_LEFT = 46;
  const SAFE_RIGHT = 46;

  const CONTENT_X = SAFE_LEFT;
  const CONTENT_Y = SAFE_TOP + 54; // 138
  const CONTENT_W = 920;           // 46..966 (leaves right column for smart-kid avatar)
  const CONTENT_H = 382;           // 138..520 (leaves room below for large subtitle bar)

  function utf8ToBase64(str) {
    try {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
      }
      return btoa(bin);
    } catch {
      return btoa(unescape(encodeURIComponent(str)));
    }
  }

  function createStageRenderer(canvas) {
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext('2d');

    let state = {
      version: 0,
      status: 'idle',
      statusDetail: 'Idle',
      title: 'Gemini Live',
      subtitle: 'Say "draw a circle" or "generate an image"!',
      background: '#0f172a',
      shapes: [],
      svg: null,
      html: null,
      jsCode: null,
      image: null,
      textCard: null,
      avatar: { name: 'Gemini', mood: 'happy' },
    };

    let targetMouth = 0;
    let smoothMouth = 0;
    let cachedImageUrl = null;
    let cachedImageEl = null;
    let cachedSvgKey = null;
    let cachedSvgEl = null;
    let cachedHtmlKey = null;
    let cachedHtmlEl = null;
    let cachedJsKey = null;
    let cachedJsFn = null;
    let rafId = null;
    let timerId = null;

    function updateState(nextState) {
      if (!nextState) return;
      state = nextState;

      // 1. Generated JPG / PNG image
      const nextImgUrl = state.image && state.image.dataUrl ? state.image.dataUrl : null;
      if (nextImgUrl !== cachedImageUrl) {
        cachedImageUrl = nextImgUrl;
        cachedImageEl = null;
        if (nextImgUrl) {
          const img = new Image();
          img.onload = () => {
            if (cachedImageUrl === nextImgUrl) cachedImageEl = img;
          };
          img.src = nextImgUrl;
        }
      }

      // 2. SVG markup
      const nextSvg = state.svg || null;
      if (nextSvg !== cachedSvgKey) {
        cachedSvgKey = nextSvg;
        cachedSvgEl = null;
        if (nextSvg) {
          let normalized = nextSvg.trim();
          if (!normalized.includes('xmlns=')) {
            normalized = normalized.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
          }
          const img = new Image();
          img.onload = () => {
            if (cachedSvgKey === nextSvg) cachedSvgEl = img;
          };
          img.src = 'data:image/svg+xml;base64,' + utf8ToBase64(normalized);
        }
      }

      // 3. HTML + CSS snippet rendered via SVG foreignObject
      const nextHtml = state.html || null;
      if (nextHtml !== cachedHtmlKey) {
        cachedHtmlKey = nextHtml;
        cachedHtmlEl = null;
        if (nextHtml) {
          const wrappedSvg =
            `<svg xmlns="http://www.w3.org/2000/svg" width="${CONTENT_W}" height="${CONTENT_H}">` +
            `<foreignObject width="100%" height="100%">` +
            `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${CONTENT_W}px;height:${CONTENT_H}px;box-sizing:border-box;overflow:hidden;font-family:'PingFang TC','Noto Sans TC',system-ui,sans-serif;color:#f8fafc;">` +
            nextHtml +
            `</div></foreignObject></svg>`;
          const img = new Image();
          img.onload = () => {
            if (cachedHtmlKey === nextHtml) cachedHtmlEl = img;
          };
          img.src = 'data:image/svg+xml;base64,' + utf8ToBase64(wrappedSvg);
        }
      }

      // 4. Live animated Canvas JS renderer: function(ctx, w, h, t) { ... }
      const nextJs = state.jsCode || null;
      if (nextJs !== cachedJsKey) {
        cachedJsKey = nextJs;
        cachedJsFn = null;
        if (nextJs) {
          try {
            // eslint-disable-next-line no-new-func
            cachedJsFn = new Function('ctx', 'w', 'h', 't', nextJs);
          } catch {
            cachedJsFn = null;
          }
        }
      }
    }

    function setMouthLevel(level) {
      targetMouth = Math.max(0, Math.min(1, Number(level) || 0));
    }

    // Kept as no-op for compatibility (top mic badge hidden on Nest Hub 2 screen)
    function setMicTelemetry() {}

    function drawRoundedRect(x, y, w, h, r) {
      const radius = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }

    function drawBackground(t) {
      const bg = state.background || '#0f172a';
      if (bg === '#0f172a') {
        const grad = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
        grad.addColorStop(0, '#0b1120');
        grad.addColorStop(0.55, '#111c36');
        grad.addColorStop(1, '#1a103c');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);

        const pulse = 0.5 + 0.5 * Math.sin(t * 1.4);
        const orbGrad = ctx.createRadialGradient(
          CONTENT_X + CONTENT_W * 0.5,
          CONTENT_Y + CONTENT_H * 0.5,
          20,
          CONTENT_X + CONTENT_W * 0.5,
          CONTENT_Y + CONTENT_H * 0.5,
          380 + pulse * 40,
        );
        const glowColor =
          state.status === 'speaking'
            ? 'rgba(56, 189, 248, 0.16)'
            : state.status === 'generating_image'
              ? 'rgba(251, 191, 36, 0.18)'
              : 'rgba(129, 140, 248, 0.12)';
        orbGrad.addColorStop(0, glowColor);
        orbGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = orbGrad;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
      } else {
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
      }
    }

    function drawShapesLayer() {
      const shapes = state.shapes || [];
      ctx.save();
      const scale = Math.min(CONTENT_W / 1024, CONTENT_H / 600);
      const offsetX = CONTENT_X + (CONTENT_W - 1024 * scale) / 2;
      const offsetY = CONTENT_Y + (CONTENT_H - 600 * scale) / 2;
      ctx.translate(offsetX, offsetY);
      ctx.scale(scale, scale);

      for (const s of shapes) {
        ctx.save();
        const fill = s.fill;
        const stroke = s.stroke;
        ctx.lineWidth = s.strokeWidth || 5;
        if (fill && fill !== 'none') ctx.fillStyle = fill;
        if (stroke && stroke !== 'none') ctx.strokeStyle = stroke;

        if (s.type === 'circle') {
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.radius || 80, 0, Math.PI * 2);
          if (fill && fill !== 'none') ctx.fill();
          if (stroke && stroke !== 'none') ctx.stroke();
          if (!fill && !stroke) {
            ctx.fillStyle = '#38bdf8';
            ctx.fill();
          }
        } else if (s.type === 'rect') {
          const w = s.width || 160;
          const h = s.height || 100;
          drawRoundedRect(s.x - w / 2, s.y - h / 2, w, h, 14);
          if (fill && fill !== 'none') ctx.fill();
          if (stroke && stroke !== 'none') ctx.stroke();
          if (!fill && !stroke) {
            ctx.fillStyle = '#818cf8';
            ctx.fill();
          }
        } else if (s.type === 'line') {
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(s.x2 ?? s.x + 120, s.y2 ?? s.y);
          ctx.strokeStyle = stroke || fill || '#f8fafc';
          ctx.lineCap = 'round';
          ctx.stroke();
        } else if (s.type === 'triangle') {
          const w = s.width || 140;
          const h = s.height || 120;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y - h / 2);
          ctx.lineTo(s.x + w / 2, s.y + h / 2);
          ctx.lineTo(s.x - w / 2, s.y + h / 2);
          ctx.closePath();
          if (fill && fill !== 'none') ctx.fill();
          if (stroke && stroke !== 'none') ctx.stroke();
          if (!fill && !stroke) {
            ctx.fillStyle = '#34d399';
            ctx.fill();
          }
        } else if (s.type === 'star') {
          const spikes = 5;
          const outerR = s.radius || 70;
          const innerR = outerR * 0.45;
          ctx.beginPath();
          for (let i = 0; i < spikes * 2; i++) {
            const r = i % 2 === 0 ? outerR : innerR;
            const angle = (i * Math.PI) / spikes - Math.PI / 2;
            const px = s.x + Math.cos(angle) * r;
            const py = s.y + Math.sin(angle) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle = fill || '#fbbf24';
          ctx.fill();
          if (stroke && stroke !== 'none') ctx.stroke();
        } else if (s.type === 'text') {
          ctx.font = `700 ${Math.max(42, s.fontSize || 46)}px "PingFang TC", "Noto Sans TC", system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = fill || '#f8fafc';
          ctx.fillText(s.text || '', s.x, s.y);
        }
        ctx.restore();
      }
      ctx.restore();
    }

    function wrapText(text, maxWidth) {
      const paragraphs = String(text || '').split('\n');
      const lines = [];
      for (const p of paragraphs) {
        let current = '';
        for (const ch of p) {
          const test = current + ch;
          if (ctx.measureText(test).width > maxWidth && current.length > 0) {
            lines.push(current);
            current = ch;
          } else {
            current = test;
          }
        }
        if (current) lines.push(current);
        else lines.push('');
      }
      return lines;
    }

    function drawTextCardLayer() {
      const card = state.textCard;
      if (!card) return;
      ctx.save();
      const x = CONTENT_X;
      const y = CONTENT_Y;
      const w = CONTENT_W;
      const h = CONTENT_H;
      const themes = {
        dark: { bg: 'rgba(15, 23, 42, 0.88)', border: 'rgba(148, 163, 184, 0.32)', accent: '#38bdf8' },
        warm: { bg: 'rgba(41, 24, 15, 0.90)', border: 'rgba(251, 191, 36, 0.38)', accent: '#fbbf24' },
        ocean: { bg: 'rgba(8, 37, 56, 0.90)', border: 'rgba(56, 189, 248, 0.38)', accent: '#22d3ee' },
      };
      const th = themes[card.theme || 'dark'] || themes.dark;

      drawRoundedRect(x, y, w, h, 24);
      ctx.fillStyle = th.bg;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = th.border;
      ctx.stroke();

      // Large 7-inch-friendly heading & body
      ctx.fillStyle = th.accent;
      ctx.font = '800 42px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(card.title || '', x + 32, y + 26, w - 64);

      ctx.fillStyle = '#f1f5f9';
      ctx.font = '500 32px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      const lines = wrapText(card.body || '', w - 64);
      let lineY = y + 92;
      for (const line of lines.slice(0, 6)) {
        ctx.fillText(line, x + 32, lineY);
        lineY += 46;
      }
      ctx.restore();
    }

    function drawImageLayer() {
      if (!cachedImageEl) return;
      ctx.save();
      const maxW = CONTENT_W;
      const maxH = CONTENT_H;
      const imgRatio = cachedImageEl.width / cachedImageEl.height;
      let drawW = maxW;
      let drawH = drawW / imgRatio;
      if (drawH > maxH) {
        drawH = maxH;
        drawW = drawH * imgRatio;
      }
      const dx = CONTENT_X + (maxW - drawW) / 2;
      const dy = CONTENT_Y + (maxH - drawH) / 2;

      ctx.shadowColor = 'rgba(0,0,0,0.48)';
      ctx.shadowBlur = 24;
      drawRoundedRect(dx, dy, drawW, drawH, 22);
      ctx.save();
      ctx.clip();
      ctx.drawImage(cachedImageEl, dx, dy, drawW, drawH);
      ctx.restore();

      ctx.lineWidth = 2.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.24)';
      drawRoundedRect(dx, dy, drawW, drawH, 22);
      ctx.stroke();
      ctx.restore();
    }

    function drawCustomJsLayer(t) {
      if (!cachedJsFn) return;
      ctx.save();
      drawRoundedRect(CONTENT_X, CONTENT_Y, CONTENT_W, CONTENT_H, 22);
      ctx.clip();
      ctx.translate(CONTENT_X, CONTENT_Y);
      try {
        cachedJsFn(ctx, CONTENT_W, CONTENT_H, t);
      } catch {
        // ignore runtime errors inside user/AI generated JS frame
      }
      ctx.restore();
    }

    function drawIdleCenter(t) {
      ctx.save();
      const cx = CONTENT_X + CONTENT_W / 2;
      const cy = CONTENT_Y + CONTENT_H / 2;

      const barCount = 19;
      const barWidth = 12;
      const gap = 14;
      const totalW = barCount * barWidth + (barCount - 1) * gap;
      const startX = cx - totalW / 2;

      for (let i = 0; i < barCount; i++) {
        const dist = Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2);
        const wave = Math.sin(t * 4.5 + i * 0.55) * 0.5 + 0.5;
        const amp = state.status === 'speaking' ? 0.25 + smoothMouth * 0.95 : 0.22;
        const h = 20 + (1 - dist * 0.65) * (wave * 110 * amp + 16);
        const bx = startX + i * (barWidth + gap);
        const by = cy - h / 2;
        const grad = ctx.createLinearGradient(bx, by, bx, by + h);
        grad.addColorStop(0, '#38bdf8');
        grad.addColorStop(1, '#a855f7');
        ctx.fillStyle = grad;
        drawRoundedRect(bx, by, barWidth, h, 6);
        ctx.fill();
      }

      if (state.status === 'generating_image') {
        ctx.fillStyle = '#fde68a';
        ctx.font = '700 34px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Gemini is drawing...', cx, cy + 112);
      }
      ctx.restore();
    }

    function drawTopBar() {
      if (!state.title) return;
      ctx.save();
      // Clean large title aligned above the center content (Listening pill moved under the avatar)
      const titleY = SAFE_TOP + 22;
      ctx.font = '800 32px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      ctx.fillStyle = 'rgba(248, 250, 252, 0.96)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(state.title, SAFE_LEFT, titleY, CONTENT_W);
      ctx.restore();
    }

    function drawSubtitleBar() {
      if (!state.subtitle) return;
      ctx.save();
      // Large, high-contrast subtitle strip readable from across the room
      const x = SAFE_LEFT;
      const y = HEIGHT - SAFE_BOTTOM - 72; // 534..604
      const w = 876;                       // clears bottom-right Nest Hub self-view PiP
      const h = 68;

      drawRoundedRect(x, y, w, h, 18);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.20)';
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = '600 30px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let text = state.subtitle;
      if (text.length > 32) {
        const prefixMatch = text.match(/^(Gemini|You):\s*/);
        if (prefixMatch) {
          const rest = text.slice(prefixMatch[0].length);
          text = prefixMatch[0] + '...' + rest.slice(-(30 - prefixMatch[0].length));
        } else {
          text = '...' + text.slice(-31);
        }
      }
      ctx.fillText(text, x + 22, y + h / 2 + 1, w - 44);
      ctx.restore();
    }

    /**
     * Energetic, clever kid mascot avatar with sleek glasses, expressive hair tuft,
     * sparkling eyes, natural blinking, hoodie collar, animated talking mouth,
     * and the Listening/Speaking status pill cleanly underneath (zero overlap!).
     */
    function drawTalkingAvatar(t) {
      ctx.save();
      const cx = 1106;
      const cy = 248;
      const r = 86;
      const mood = (state.avatar && state.avatar.mood) || 'happy';

      // Energetic bounce (stronger while speaking)
      const isSpeaking = state.status === 'speaking' || smoothMouth > 0.05;
      const bob = Math.sin(t * (isSpeaking ? 5.2 : 2.6)) * (isSpeaking ? 4 : 2.5);
      const ay = cy + bob;

      // 1. Dynamic glowing aura behind avatar
      const auraR = r + 16 + smoothMouth * 24;
      const auraGrad = ctx.createRadialGradient(cx, ay, r * 0.65, cx, ay, auraR);
      if (state.status === 'speaking') {
        auraGrad.addColorStop(0, 'rgba(56, 189, 248, 0.62)');
        auraGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      } else if (state.status === 'generating_image' || mood === 'thinking') {
        auraGrad.addColorStop(0, 'rgba(251, 191, 36, 0.55)');
        auraGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
      } else {
        auraGrad.addColorStop(0, 'rgba(129, 140, 248, 0.42)');
        auraGrad.addColorStop(1, 'rgba(129, 140, 248, 0)');
      }
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(cx, ay, auraR, 0, Math.PI * 2);
      ctx.fill();

      // 2. Circular sky-tech badge background (clipped)
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, ay, r, 0, Math.PI * 2);
      const bgGrad = ctx.createLinearGradient(cx - r, ay - r, cx + r, ay + r);
      bgGrad.addColorStop(0, '#0ea5e9');
      bgGrad.addColorStop(0.5, '#6366f1');
      bgGrad.addColorStop(1, '#7c3aed');
      ctx.fillStyle = bgGrad;
      ctx.fill();
      ctx.clip();

      // Subtle star sparkles in badge bg
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      for (const [sx, sy, sr] of [[-58, -48, 4], [60, -34, 3], [-64, 18, 2.5], [56, 26, 3.5]]) {
        ctx.beginPath();
        ctx.arc(cx + sx, ay + sy, sr + Math.sin(t * 3 + sx) * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3. Kid's hoodie shoulders & bright collar
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.ellipse(cx, ay + 88, 66, 36, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      // Cyan hoodie trim + tiny golden star pin
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, ay + 62, 24, 0.25, Math.PI - 0.25);
      ctx.stroke();

      // Neck
      ctx.fillStyle = '#f5cfa0';
      drawRoundedRect(cx - 12, ay + 42, 24, 24, 8);
      ctx.fill();

      // 4. Ears
      ctx.fillStyle = '#fde0bd';
      ctx.beginPath();
      ctx.ellipse(cx - 52, ay + 6, 11, 15, -0.15, 0, Math.PI * 2);
      ctx.ellipse(cx + 52, ay + 6, 11, 15, 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f5bfa0';
      ctx.beginPath();
      ctx.arc(cx - 51, ay + 7, 5, 0, Math.PI * 2);
      ctx.arc(cx + 51, ay + 7, 5, 0, Math.PI * 2);
      ctx.fill();

      // 5. Face shape (soft warm skin with subtle shading)
      const faceGrad = ctx.createRadialGradient(cx - 10, ay - 12, 10, cx, ay + 4, 58);
      faceGrad.addColorStop(0, '#fff2df');
      faceGrad.addColorStop(1, '#fbd5ab');
      ctx.fillStyle = faceGrad;
      ctx.beginPath();
      ctx.ellipse(cx, ay + 4, 52, 54, 0, 0, Math.PI * 2);
      ctx.fill();

      // 6. Energetic messy-smart hair + bangs + lively ahoge (hair tuft)
      ctx.fillStyle = '#1e1b4b';
      // Main hair dome
      ctx.beginPath();
      ctx.arc(cx, ay - 6, 56, Math.PI * 0.96, Math.PI * 2.04);
      ctx.fill();
      // Side locks framing face
      ctx.beginPath();
      ctx.moveTo(cx - 55, ay - 8);
      ctx.quadraticCurveTo(cx - 56, ay + 12, cx - 44, ay + 18);
      ctx.lineTo(cx - 46, ay - 14);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx + 55, ay - 8);
      ctx.quadraticCurveTo(cx + 56, ay + 12, cx + 44, ay + 18);
      ctx.lineTo(cx + 46, ay - 14);
      ctx.closePath();
      ctx.fill();
      // Swept dynamic bangs
      ctx.beginPath();
      ctx.moveTo(cx - 50, ay - 16);
      ctx.quadraticCurveTo(cx - 28, ay - 4, cx - 16, ay - 22);
      ctx.quadraticCurveTo(cx - 4, ay - 2, cx + 10, ay - 24);
      ctx.quadraticCurveTo(cx + 26, ay - 4, cx + 48, ay - 18);
      ctx.lineTo(cx + 48, ay - 44);
      ctx.lineTo(cx - 48, ay - 44);
      ctx.closePath();
      ctx.fill();

      // Soft indigo hair sheen highlight
      ctx.strokeStyle = 'rgba(129, 140, 248, 0.55)';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, ay - 10, 42, Math.PI * 1.18, Math.PI * 1.48);
      ctx.stroke();

      // 7. Expressive eyebrows
      ctx.strokeStyle = '#1e1b4b';
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      const browLift = mood === 'surprised' ? -4 : mood === 'excited' ? -3 : 0;
      ctx.beginPath();
      ctx.moveTo(cx - 32, ay - 14 + browLift);
      ctx.quadraticCurveTo(cx - 21, ay - 18 + browLift, cx - 11, ay - 14 + browLift);
      ctx.moveTo(cx + 11, ay - 14 + browLift);
      ctx.quadraticCurveTo(cx + 21, ay - 18 + browLift, cx + 32, ay - 14 + browLift);
      ctx.stroke();

      // 8. Big bright clever eyes (with natural blink)
      const blinkCycle = t % 3.6;
      const isBlinking = blinkCycle > 3.46;
      const eyeY = ay + 2;
      const eyeOffset = 21;

      if (isBlinking || mood === 'excited') {
        ctx.strokeStyle = '#1e1b4b';
        ctx.lineWidth = 3.8;
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(cx + side * eyeOffset, eyeY + 3, 8, Math.PI * 1.12, Math.PI * 1.88);
          ctx.stroke();
        }
      } else {
        for (const side of [-1, 1]) {
          const ex = cx + side * eyeOffset;
          // Eye white
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.ellipse(ex, eyeY, 9.5, 10.5, 0, 0, Math.PI * 2);
          ctx.fill();
          // Deep bright iris
          ctx.fillStyle = '#1e3a8a';
          ctx.beginPath();
          ctx.arc(ex, eyeY + 1, 7.2, 0, Math.PI * 2);
          ctx.fill();
          // Pupil
          ctx.fillStyle = '#0f172a';
          ctx.beginPath();
          ctx.arc(ex, eyeY + 1.5, 3.8, 0, Math.PI * 2);
          ctx.fill();
          // Dual lively specular sparkles
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(ex - 2.6, eyeY - 2.5, 2.8, 0, Math.PI * 2);
          ctx.arc(ex + 2.4, eyeY + 3.5, 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 9. Smart round glasses (sleek dark-teal frames + subtle lens glint)
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 3.2;
      for (const side of [-1, 1]) {
        const gx = cx + side * eyeOffset;
        ctx.fillStyle = 'rgba(186, 230, 253, 0.16)';
        ctx.beginPath();
        ctx.arc(gx, eyeY + 1, 15.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // Diagonal lens reflection
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(gx - 8, eyeY - 7);
        ctx.lineTo(gx - 3, eyeY - 11);
        ctx.stroke();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 3.2;
      }
      // Glasses bridge & side arms
      ctx.beginPath();
      ctx.moveTo(cx - 5.5, eyeY + 1);
      ctx.quadraticCurveTo(cx, eyeY - 2, cx + 5.5, eyeY + 1);
      ctx.moveTo(cx - 36.5, eyeY);
      ctx.lineTo(cx - 49, eyeY - 2);
      ctx.moveTo(cx + 36.5, eyeY);
      ctx.lineTo(cx + 49, eyeY - 2);
      ctx.stroke();

      // Cute tiny nose & rosy cheeks
      ctx.fillStyle = 'rgba(244, 114, 182, 0.34)';
      ctx.beginPath();
      ctx.ellipse(cx - 31, ay + 19, 9, 4.5, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 31, ay + 19, 9, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // 10. Lively Lip-Sync Mouth (clearly animates whenever speaking!)
      const mouthY = ay + 27;
      const animPulse = state.status === 'speaking' ? 0.22 + 0.55 * Math.abs(Math.sin(t * 13.5)) : 0;
      const openness = Math.min(1, Math.max(smoothMouth, animPulse));
      if (openness > 0.06) {
        const mouthW = 12 + openness * 11;
        const mouthH = 5 + openness * 16;
        ctx.beginPath();
        ctx.ellipse(cx, mouthY + 2, mouthW, mouthH, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#9f1239';
        ctx.fill();
        // Upper teeth gleam
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(cx, mouthY - mouthH * 0.45 + 2, mouthW * 0.65, Math.min(4, mouthH * 0.3), 0, 0, Math.PI * 2);
        ctx.fill();
        // Tongue
        ctx.beginPath();
        ctx.ellipse(cx, mouthY + mouthH * 0.45 + 1, mouthW * 0.58, mouthH * 0.42, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#fb7185';
        ctx.fill();
      } else if (mood === 'thinking') {
        ctx.strokeStyle = '#1e1b4b';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(cx - 9, mouthY + 2);
        ctx.quadraticCurveTo(cx, mouthY - 2, cx + 9, mouthY + 1);
        ctx.stroke();
      } else if (mood === 'surprised') {
        ctx.fillStyle = '#9f1239';
        ctx.beginPath();
        ctx.arc(cx, mouthY + 3, 7.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Cheerful energetic grin
        ctx.strokeStyle = '#1e1b4b';
        ctx.lineWidth = 3.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx, mouthY - 4, 13, Math.PI * 0.18, Math.PI * 0.82);
        ctx.stroke();
      }
      ctx.restore(); // end circular badge clip

      // Crisp outer ring border
      ctx.beginPath();
      ctx.arc(cx, ay, r, 0, Math.PI * 2);
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = isSpeaking ? '#7dd3fc' : 'rgba(255,255,255,0.88)';
      ctx.stroke();

      // Lively bouncy ahoge hair tuft sticking playfully above the badge
      const tuftSway = Math.sin(t * 4.2) * 4;
      ctx.strokeStyle = '#1e1b4b';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + 4, ay - r + 14);
      ctx.quadraticCurveTo(cx + 16 + tuftSway, ay - r - 18, cx + 32 + tuftSway, ay - r - 6);
      ctx.stroke();

      // Glowing golden "smart idea" sparkle star when thinking or generating image
      if (state.status === 'thinking' || state.status === 'generating_image' || mood === 'excited') {
        const spX = cx + r - 14;
        const spY = ay - r + 16;
        const spScale = 1 + Math.sin(t * 7) * 0.18;
        ctx.save();
        ctx.translate(spX, spY);
        ctx.scale(spScale, spScale);
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const rad = i % 2 === 0 ? 15 : 5;
          const ang = (i * Math.PI) / 4;
          if (i === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
          else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Status pill ("Listening...", "Gemini speaking", "Gemini is drawing...") cleanly BELOW the avatar
      const rawStatus = state.statusDetail || 'Idle';
      const statusLabel =
        state.status === 'generating_image' || /nano banana|generating image/i.test(rawStatus)
          ? 'Gemini is drawing...'
          : rawStatus;
      ctx.font = '700 22px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      const labelW = ctx.measureText(statusLabel).width;
      const pillW = Math.min(260, Math.max(170, labelW + 56));
      const pillH = 42;
      const pillX = cx - pillW / 2;
      const pillY = cy + r + 14; // fixed Y cleanly below circle (y = 348..390), above Nest Hub PiP!

      drawRoundedRect(pillX, pillY, pillW, pillH, 21);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = isSpeaking ? 'rgba(56, 189, 248, 0.65)' : 'rgba(255, 255, 255, 0.22)';
      ctx.stroke();

      const dotColor =
        state.status === 'speaking'
          ? '#38bdf8'
          : state.status === 'listening'
            ? '#34d399'
            : state.status === 'generating_image'
              ? '#fbbf24'
              : '#94a3b8';
      ctx.beginPath();
      const dotR = isSpeaking ? 6.5 + openness * 2.5 : 6.5 + Math.sin(t * 3) * 1.2;
      ctx.arc(pillX + 22, pillY + pillH / 2, dotR, 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(statusLabel, pillX + 38, pillY + pillH / 2 + 1, pillW - 50);

      ctx.restore();
    }

    function renderFrame() {
      const t = performance.now() / 1000;
      smoothMouth += (targetMouth - smoothMouth) * 0.35;
      if (targetMouth < 0.01 && smoothMouth < 0.01) smoothMouth = 0;

      drawBackground(t);

      if (cachedImageEl) {
        drawImageLayer();
      } else if (cachedJsFn) {
        drawCustomJsLayer(t);
      } else if (cachedHtmlEl) {
        ctx.drawImage(cachedHtmlEl, CONTENT_X, CONTENT_Y, CONTENT_W, CONTENT_H);
      } else if (cachedSvgEl) {
        ctx.drawImage(cachedSvgEl, CONTENT_X, CONTENT_Y, CONTENT_W, CONTENT_H);
      } else if (state.textCard) {
        drawTextCardLayer();
      } else if (state.shapes && state.shapes.length > 0) {
        drawShapesLayer();
      } else {
        drawIdleCenter(t);
      }

      drawTopBar();
      drawSubtitleBar();
      drawTalkingAvatar(t);
    }

    function start(useIntervalForBackgroundTab) {
      stop();
      if (useIntervalForBackgroundTab) {
        timerId = setInterval(renderFrame, 50); // 20 fps
      } else {
        const loop = () => {
          renderFrame();
          rafId = requestAnimationFrame(loop);
        };
        rafId = requestAnimationFrame(loop);
      }
      renderFrame();
    }

    function stop() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    }

    return {
      updateState,
      setMouthLevel,
      setMicTelemetry,
      renderFrame,
      start,
      stop,
    };
  }

  globalScope.createNestStageRenderer = createStageRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
