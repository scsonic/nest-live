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
  const CONTENT_Y = SAFE_TOP;      // 84 (top-left title moved to right column above avatar!)
  const CONTENT_W = 916;           // 46..962 (leaves right column for title + avatar + status)
  const CONTENT_H = 434;           // 84..518 (+66px taller drawing/image canvas!)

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

    // Preload Pixar boy/girl closed & open-mouth sprites
    const spriteImgs = {};
    const rawSprites = (typeof window !== 'undefined' && window.__NEST_AVATAR_SPRITES) || {};
    for (const key of ['boy_closed', 'boy_open', 'girl_closed', 'girl_open']) {
      if (rawSprites[key]) {
        const img = new Image();
        img.src = rawSprites[key];
        spriteImgs[key] = img;
      }
    }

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
          ctx.font = `800 ${Math.max(54, s.fontSize || 58)}px "PingFang TC", "Noto Sans TC", system-ui, sans-serif`;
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

      // Extra-large kid-friendly heading & body
      ctx.fillStyle = th.accent;
      ctx.font = '800 48px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(card.title || '', x + 30, y + 22, w - 60);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '600 38px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      const lines = wrapText(card.body || '', w - 60);
      let lineY = y + 92;
      for (const line of lines.slice(0, 5)) {
        ctx.fillText(line, x + 30, lineY);
        lineY += 52;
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
        ctx.font = '800 42px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Gemini is drawing...', cx, cy + 112);
      }
      ctx.restore();
    }

    function drawTopBar() {
      // Title has been moved into the 2-line text box directly above the avatar
      // so the main drawing/image area expands all the way to SAFE_TOP.
    }

    function drawSubtitleBar() {
      if (!state.subtitle) return;
      ctx.save();
      // Clean 32px bold subtitle strip readable from across the room
      const x = SAFE_LEFT;
      const y = HEIGHT - SAFE_BOTTOM - 74; // 532..604
      const w = 876;                       // clears bottom-right Nest Hub self-view PiP
      const h = 72;

      drawRoundedRect(x, y, w, h, 18);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.90)';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 32px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let text = state.subtitle;
      if (text.length > 28) {
        const prefixMatch = text.match(/^(Gemini|You):\s*/);
        if (prefixMatch) {
          const rest = text.slice(prefixMatch[0].length);
          text = prefixMatch[0] + '...' + rest.slice(-(26 - prefixMatch[0].length));
        } else {
          text = '...' + text.slice(-27);
        }
      }
      ctx.fillText(text, x + 22, y + h / 2 + 1, w - 44);
      ctx.restore();
    }

    /**
     * Right column layout:
     *  - Top: 2-line title text area (y = 84..164)
     *  - Middle: Studio-quality Pixar kid talking avatar (cy = 264, r = 82)
     *  - Bottom: Status pill (y = 358..402, safely above Nest Hub 2 bottom-right PiP)
     */
    function drawTalkingAvatar(t) {
      ctx.save();
      const cx = 1104;
      const cy = 264;
      const r = 82;
      const mood = (state.avatar && state.avatar.mood) || 'happy';
      const persona = state.avatar && state.avatar.persona === 'girl' ? 'girl' : 'boy';

      // 0. Two-line Title Text Area directly ABOVE the avatar
      const titleText = state.title || 'Gemini Live';
      const boxW = 248;
      const boxH = 80;
      const boxX = cx - boxW / 2;
      const boxY = SAFE_TOP; // 84..164

      drawRoundedRect(boxX, boxY, boxW, boxH, 16);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 26px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const titleLines = wrapText(titleText, boxW - 24).filter((l) => l.length > 0).slice(0, 2);
      if (titleLines.length === 1) {
        ctx.fillText(titleLines[0], cx, boxY + boxH / 2 + 1, boxW - 20);
      } else if (titleLines.length >= 2) {
        ctx.fillText(titleLines[0], cx, boxY + 25, boxW - 20);
        ctx.fillText(titleLines[1], cx, boxY + 57, boxW - 20);
      }

      const isSpeaking = state.status === 'speaking' || smoothMouth > 0.05;
      const bob = Math.sin(t * (isSpeaking ? 5.2 : 2.4)) * (isSpeaking ? 3.5 : 2);
      const ay = cy + bob;

      // 1. Dynamic glowing aura behind avatar
      const auraR = r + 18 + (isSpeaking ? 10 + smoothMouth * 16 : 0);
      const auraGrad = ctx.createRadialGradient(cx, ay, r * 0.65, cx, ay, auraR);
      if (isSpeaking) {
        auraGrad.addColorStop(0, persona === 'girl' ? 'rgba(244, 114, 182, 0.60)' : 'rgba(56, 189, 248, 0.65)');
        auraGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      } else if (state.status === 'generating_image' || mood === 'thinking') {
        auraGrad.addColorStop(0, 'rgba(251, 191, 36, 0.58)');
        auraGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
      } else {
        auraGrad.addColorStop(0, 'rgba(129, 140, 248, 0.40)');
        auraGrad.addColorStop(1, 'rgba(129, 140, 248, 0)');
      }
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(cx, ay, auraR, 0, Math.PI * 2);
      ctx.fill();

      // 2. Choose closed vs open-mouth sprite (natural talking alternation when speaking)
      const mouthOpen = isSpeaking && (smoothMouth > 0.16 || Math.sin(t * 14) > 0.15);
      const spriteKey = persona + '_' + (mouthOpen ? 'open' : 'closed');
      const sprite = spriteImgs[spriteKey] || spriteImgs[persona + '_closed'];

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, ay, r, 0, Math.PI * 2);
      ctx.clip();
      if (sprite && sprite.complete && sprite.naturalWidth > 0) {
        ctx.drawImage(sprite, cx - r, ay - r, r * 2, r * 2);
      } else {
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(cx - r, ay - r, r * 2, r * 2);
      }
      ctx.restore();

      // 3. Crisp outer ring border
      ctx.beginPath();
      ctx.arc(cx, ay, r, 0, Math.PI * 2);
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = isSpeaking
        ? persona === 'girl'
          ? '#f9a8d4'
          : '#7dd3fc'
        : 'rgba(255,255,255,0.88)';
      ctx.stroke();

      // 4. Golden sparkle star when thinking / drawing / excited
      if (state.status === 'thinking' || state.status === 'generating_image' || mood === 'excited') {
        const spX = cx + r - 12;
        const spY = ay - r + 14;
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

      // 5. Status pill cleanly BELOW the avatar
      const rawStatus = state.statusDetail || 'Idle';
      const statusLabel =
        state.status === 'generating_image' || /nano banana|generating image/i.test(rawStatus)
          ? 'Gemini is drawing...'
          : rawStatus;
      ctx.font = '700 24px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      const labelW = ctx.measureText(statusLabel).width;
      const pillW = Math.min(264, Math.max(180, labelW + 56));
      const pillH = 44;
      const pillX = cx - pillW / 2;
      const pillY = cy + r + 12; // 358..402, cleanly above Nest Hub 2 bottom-right PiP

      drawRoundedRect(pillX, pillY, pillW, pillH, 24);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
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
      const dotR = isSpeaking ? 7 + smoothMouth * 2.5 : 7 + Math.sin(t * 3) * 1.2;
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
