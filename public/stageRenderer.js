/**
 * Shared 1024x600 Canvas Stage Renderer
 * Used both in:
 *  1. Google Meet injected virtual camera (canvas.captureStream)
 *  2. Local preview UI (http://localhost:3456)
 */
(function (globalScope) {
  const WIDTH = 1024;
  const HEIGHT = 600;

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
      title: 'Gemini Live × Nest Hub',
      subtitle: 'Say "draw a circle" or "generate an image"!',
      background: '#0f172a',
      shapes: [],
      svg: null,
      image: null,
      textCard: null,
      avatar: { name: 'Gemini', mood: 'happy' },
    };

    let targetMouth = 0;
    let smoothMouth = 0;
    let micLevel = 0;
    let callerLabel = '';
    let cachedImageUrl = null;
    let cachedImageEl = null;
    let cachedSvgKey = null;
    let cachedSvgEl = null;
    let rafId = null;
    let timerId = null;

    function updateState(nextState) {
      if (!nextState) return;
      state = nextState;

      // Load generated image if changed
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

      // Load SVG if changed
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
    }

    function setMouthLevel(level) {
      targetMouth = Math.max(0, Math.min(1, Number(level) || 0));
    }

    function setMicTelemetry(name, vol0to100) {
      if (typeof name === 'string' && name) callerLabel = name;
      micLevel = Math.max(0, Math.min(100, Number(vol0to100) || 0));
    }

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

        // Subtle animated ambient orb
        const pulse = 0.5 + 0.5 * Math.sin(t * 1.4);
        const orbGrad = ctx.createRadialGradient(
          WIDTH * 0.45,
          HEIGHT * 0.48,
          20,
          WIDTH * 0.45,
          HEIGHT * 0.48,
          360 + pulse * 40,
        );
        const glowColor =
          state.status === 'speaking'
            ? 'rgba(56, 189, 248, 0.16)'
            : state.status === 'generating_image'
              ? 'rgba(251, 191, 36, 0.16)'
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
      for (const s of shapes) {
        ctx.save();
        const fill = s.fill;
        const stroke = s.stroke;
        ctx.lineWidth = s.strokeWidth || 4;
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
          ctx.font = `600 ${s.fontSize || 34}px "PingFang TC", "Noto Sans TC", system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = fill || '#f8fafc';
          ctx.fillText(s.text || '', s.x, s.y);
        }
        ctx.restore();
      }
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
      const x = 56;
      const y = 88;
      const w = 740;
      const h = 420;
      const themes = {
        dark: { bg: 'rgba(15, 23, 42, 0.84)', border: 'rgba(148, 163, 184, 0.28)', accent: '#38bdf8' },
        warm: { bg: 'rgba(41, 24, 15, 0.88)', border: 'rgba(251, 191, 36, 0.35)', accent: '#fbbf24' },
        ocean: { bg: 'rgba(8, 37, 56, 0.88)', border: 'rgba(56, 189, 248, 0.35)', accent: '#22d3ee' },
      };
      const th = themes[card.theme || 'dark'] || themes.dark;

      drawRoundedRect(x, y, w, h, 24);
      ctx.fillStyle = th.bg;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = th.border;
      ctx.stroke();

      ctx.fillStyle = th.accent;
      ctx.font = '700 32px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(card.title || '', x + 32, y + 28, w - 64);

      ctx.fillStyle = '#e2e8f0';
      ctx.font = '400 24px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      const lines = wrapText(card.body || '', w - 64);
      let lineY = y + 84;
      for (const line of lines.slice(0, 9)) {
        ctx.fillText(line, x + 32, lineY);
        lineY += 35;
      }
      ctx.restore();
    }

    function drawImageLayer() {
      if (!cachedImageEl) return;
      ctx.save();
      const padTop = 74;
      const padBottom = 84;
      const padX = 48;
      const maxW = WIDTH - padX * 2 - 140; // keep right space slightly balanced with avatar
      const maxH = HEIGHT - padTop - padBottom;
      const imgRatio = cachedImageEl.width / cachedImageEl.height;
      let drawW = maxW;
      let drawH = drawW / imgRatio;
      if (drawH > maxH) {
        drawH = maxH;
        drawW = drawH * imgRatio;
      }
      const dx = padX + (maxW - drawW) / 2;
      const dy = padTop + (maxH - drawH) / 2;

      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 24;
      drawRoundedRect(dx, dy, drawW, drawH, 20);
      ctx.save();
      ctx.clip();
      ctx.drawImage(cachedImageEl, dx, dy, drawW, drawH);
      ctx.restore();

      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      drawRoundedRect(dx, dy, drawW, drawH, 20);
      ctx.stroke();
      ctx.restore();
    }

    function drawIdleCenter(t) {
      ctx.save();
      const cx = WIDTH * 0.44;
      const cy = HEIGHT * 0.48;

      // Ambient audio wave bars
      const barCount = 19;
      const barWidth = 10;
      const gap = 12;
      const totalW = barCount * barWidth + (barCount - 1) * gap;
      const startX = cx - totalW / 2;

      for (let i = 0; i < barCount; i++) {
        const dist = Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2);
        const wave = Math.sin(t * 4.5 + i * 0.55) * 0.5 + 0.5;
        const amp = state.status === 'speaking' ? 0.25 + smoothMouth * 0.95 : 0.22;
        const h = 16 + (1 - dist * 0.65) * (wave * 95 * amp + 14);
        const bx = startX + i * (barWidth + gap);
        const by = cy - h / 2;
        const grad = ctx.createLinearGradient(bx, by, bx, by + h);
        grad.addColorStop(0, '#38bdf8');
        grad.addColorStop(1, '#a855f7');
        ctx.fillStyle = grad;
        drawRoundedRect(bx, by, barWidth, h, 5);
        ctx.fill();
      }

      if (state.status === 'generating_image') {
        ctx.fillStyle = '#fde68a';
        ctx.font = '600 28px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Generating image with Nano Banana Lite...', cx, cy + 96);
      }
      ctx.restore();
    }

    function drawTopBar(t) {
      ctx.save();
      // Status pill
      const pillX = 28;
      const pillY = 20;
      const pillH = 40;
      ctx.font = '600 18px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      const label = state.statusDetail || 'Idle';
      const textW = ctx.measureText(label).width;
      const pillW = Math.min(340, textW + 52);

      drawRoundedRect(pillX, pillY, pillW, pillH, 20);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.stroke();

      // Status dot
      const dotColor =
        state.status === 'speaking'
          ? '#38bdf8'
          : state.status === 'listening'
            ? '#34d399'
            : state.status === 'generating_image'
              ? '#fbbf24'
              : '#94a3b8';
      ctx.beginPath();
      const dotR = state.status === 'speaking' ? 6 + smoothMouth * 3 : 6 + Math.sin(t * 3) * 1.2;
      ctx.arc(pillX + 22, pillY + pillH / 2, dotR, 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, pillX + 38, pillY + pillH / 2 + 1);

      // Caller Name + Mic Icon + Live Volume Bars right next to status pill (visible on Nest Hub / Meet!)
      const micPillX = pillX + pillW + 12;
      const micName = callerLabel ? callerLabel.slice(0, 14) : 'Caller Mic';
      ctx.font = '600 16px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      const nameW = ctx.measureText(micName).width;
      const micPillW = Math.min(270, nameW + 110);

      drawRoundedRect(micPillX, pillY, micPillW, pillH, 20);
      ctx.fillStyle = micLevel > 4 ? 'rgba(16, 185, 129, 0.25)' : 'rgba(15, 23, 42, 0.72)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = micLevel > 4 ? 'rgba(52, 211, 153, 0.7)' : 'rgba(255, 255, 255, 0.16)';
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.fillText('🎤 ' + micName, micPillX + 14, pillY + pillH / 2 + 1);

      // 5 mini live volume bars
      const barsStartX = micPillX + micPillW - 58;
      for (let i = 0; i < 5; i++) {
        const threshold = (i + 1) * 16;
        const active = micLevel >= threshold - 12;
        const bh = 8 + i * 3;
        const bx = barsStartX + i * 9;
        const by = pillY + pillH / 2 - bh / 2;
        ctx.fillStyle = active ? (i >= 4 ? '#f59e0b' : '#34d399') : 'rgba(148, 163, 184, 0.28)';
        drawRoundedRect(bx, by, 5, bh, 2);
        ctx.fill();
      }

      // Title
      if (state.title) {
        ctx.font = '700 22px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(248, 250, 252, 0.92)';
        ctx.textAlign = 'right';
        ctx.fillText(state.title, WIDTH - 28, pillY + pillH / 2 + 1, 340);
      }
      ctx.restore();
    }

    function drawSubtitleBar() {
      if (!state.subtitle) return;
      ctx.save();
      const x = 28;
      const y = HEIGHT - 68;
      const w = WIDTH - 230; // Leave space for avatar on bottom-right
      const h = 48;

      drawRoundedRect(x, y, w, h, 16);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.stroke();

      ctx.fillStyle = '#f1f5f9';
      ctx.font = '500 20px "PingFang TC", "Noto Sans TC", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let text = state.subtitle;
      if (text.length > 44) text = '...' + text.slice(-43);
      ctx.fillText(text, x + 20, y + h / 2 + 1, w - 40);
      ctx.restore();
    }

    function drawTalkingAvatar(t) {
      ctx.save();
      const cx = WIDTH - 104;
      const cy = HEIGHT - 104;
      const r = 74;
      const mood = (state.avatar && state.avatar.mood) || 'happy';

      // Subtle floating motion
      const bob = Math.sin(t * 2.4) * 3.5;
      const ay = cy + bob;

      // Speaking aura ring
      const auraR = r + 10 + smoothMouth * 18;
      const auraGrad = ctx.createRadialGradient(cx, ay, r * 0.7, cx, ay, auraR);
      auraGrad.addColorStop(0, state.status === 'speaking' ? 'rgba(56,189,248,0.55)' : 'rgba(129,140,248,0.35)');
      auraGrad.addColorStop(1, 'rgba(56,189,248,0)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(cx, ay, auraR, 0, Math.PI * 2);
      ctx.fill();

      // Avatar circular frame
      ctx.beginPath();
      ctx.arc(cx, ay, r, 0, Math.PI * 2);
      const bgGrad = ctx.createLinearGradient(cx - r, ay - r, cx + r, ay + r);
      bgGrad.addColorStop(0, '#38bdf8');
      bgGrad.addColorStop(0.5, '#6366f1');
      bgGrad.addColorStop(1, '#a855f7');
      ctx.fillStyle = bgGrad;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.stroke();

      // Cute character face inside circle
      ctx.beginPath();
      ctx.arc(cx, ay + 4, r * 0.74, 0, Math.PI * 2);
      ctx.fillStyle = '#fff7ed';
      ctx.fill();

      // Hair / cap curve on top
      ctx.beginPath();
      ctx.arc(cx, ay + 2, r * 0.75, Math.PI * 1.08, Math.PI * 1.92);
      ctx.fillStyle = '#312e81';
      ctx.fill();

      // Little sparkle hair clip
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(cx + 24, ay - 36, 6, 0, Math.PI * 2);
      ctx.fill();

      // Blinking eyes every ~3.8s
      const blinkCycle = t % 3.8;
      const isBlinking = blinkCycle > 3.65;
      const eyeY = ay - 4;
      const eyeOffset = 20;

      ctx.strokeStyle = '#1e1b4b';
      ctx.fillStyle = '#1e1b4b';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';

      if (isBlinking || mood === 'excited') {
        // Happy curved eyes
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(cx + side * eyeOffset, eyeY + 2, 7, Math.PI * 1.15, Math.PI * 1.85);
          ctx.stroke();
        }
      } else {
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(cx + side * eyeOffset, eyeY, mood === 'surprised' ? 8 : 6.5, 0, Math.PI * 2);
          ctx.fill();
          // Eye highlight
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(cx + side * eyeOffset - 2, eyeY - 2, 2.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#1e1b4b';
        }
      }

      // Rosy cheeks
      ctx.fillStyle = 'rgba(244, 114, 182, 0.35)';
      ctx.beginPath();
      ctx.ellipse(cx - 28, ay + 12, 9, 5, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 28, ay + 12, 9, 5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Lip-sync animated mouth!
      const mouthY = ay + 20;
      const openness = smoothMouth; // 0..1
      if (openness > 0.06) {
        const mouthW = 11 + openness * 10;
        const mouthH = 5 + openness * 17;
        ctx.beginPath();
        ctx.ellipse(cx, mouthY + 2, mouthW, mouthH, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#9f1239';
        ctx.fill();
        // Cute little tongue
        ctx.beginPath();
        ctx.ellipse(cx, mouthY + mouthH * 0.45, mouthW * 0.62, mouthH * 0.45, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#fb7185';
        ctx.fill();
      } else if (mood === 'thinking') {
        ctx.beginPath();
        ctx.moveTo(cx - 8, mouthY + 2);
        ctx.lineTo(cx + 8, mouthY);
        ctx.strokeStyle = '#1e1b4b';
        ctx.lineWidth = 3.5;
        ctx.stroke();
      } else if (mood === 'surprised') {
        ctx.beginPath();
        ctx.arc(cx, mouthY + 2, 7, 0, Math.PI * 2);
        ctx.fillStyle = '#9f1239';
        ctx.fill();
      } else {
        // Warm smile
        ctx.beginPath();
        ctx.arc(cx, mouthY - 4, 12, Math.PI * 0.2, Math.PI * 0.8);
        ctx.strokeStyle = '#1e1b4b';
        ctx.lineWidth = 3.5;
        ctx.stroke();
      }

      // Small name badge
      drawRoundedRect(cx - 40, ay + r - 14, 80, 22, 11);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((state.avatar && state.avatar.name) || 'Gemini', cx, ay + r - 3);

      ctx.restore();
    }

    function renderFrame() {
      const t = performance.now() / 1000;
      // Smooth mouth interpolation
      smoothMouth += (targetMouth - smoothMouth) * 0.35;
      if (targetMouth < 0.01 && smoothMouth < 0.01) smoothMouth = 0;

      drawBackground(t);

      const hasContent =
        Boolean(cachedImageEl) ||
        Boolean(cachedSvgEl) ||
        Boolean(state.textCard) ||
        (state.shapes && state.shapes.length > 0);

      if (cachedImageEl) {
        drawImageLayer();
      } else if (cachedSvgEl) {
        ctx.drawImage(cachedSvgEl, 0, 0, WIDTH, HEIGHT);
      } else if (state.textCard) {
        drawTextCardLayer();
      } else if (state.shapes && state.shapes.length > 0) {
        drawShapesLayer();
      } else {
        drawIdleCenter(t);
      }

      drawTopBar(t);
      drawSubtitleBar();
      drawTalkingAvatar(t);
    }

    function start(useIntervalForBackgroundTab) {
      stop();
      if (useIntervalForBackgroundTab) {
        // setInterval keeps rendering even if Meet tab is minimized/occluded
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
