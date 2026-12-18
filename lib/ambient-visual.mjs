// 极简声景可视化：零外部依赖，根据当前声景与天气阶段绘制低功耗 Canvas 背景，切后台与减弱动画自动休眠。

const PALETTES = Object.freeze({
    rain: Object.freeze({primary: 'rgba(218, 236, 248, 0.34)', secondary: 'rgba(182, 214, 236, 0.2)', accent: 'rgba(255, 224, 178, 0.28)'}),
    'train-rain': Object.freeze({primary: 'rgba(220, 235, 248, 0.34)', secondary: 'rgba(255, 210, 148, 0.22)', accent: 'rgba(255, 232, 190, 0.26)'}),
    fire: Object.freeze({primary: 'rgba(255, 196, 128, 0.42)', secondary: 'rgba(248, 146, 86, 0.22)', accent: 'rgba(255, 230, 178, 0.26)'}),
    waves: Object.freeze({primary: 'rgba(210, 240, 246, 0.28)', secondary: 'rgba(162, 218, 230, 0.18)', accent: 'rgba(255, 244, 214, 0.22)'}),
    forest: Object.freeze({primary: 'rgba(224, 244, 196, 0.34)', secondary: 'rgba(168, 220, 176, 0.18)', accent: 'rgba(255, 236, 172, 0.24)'}),
    zen: Object.freeze({primary: 'rgba(244, 226, 192, 0.26)', secondary: 'rgba(212, 224, 206, 0.16)', accent: 'rgba(255, 224, 166, 0.2)'}),
    calm: Object.freeze({primary: 'rgba(242, 236, 222, 0.22)', secondary: 'rgba(196, 218, 212, 0.15)', accent: 'rgba(255, 232, 192, 0.18)'}),
});

export function resolveVisualTheme(snap) {
    const id = typeof snap?.id === 'string' ? snap.id : '';
    const tracks = Array.isArray(snap?.mix?.tracks) ? snap.mix.tracks : [];
    const weatherStage = typeof snap?.mix?.weatherStage === 'string' ? snap.mix.weatherStage : '';
    const active = Boolean(snap?.state === 'playing' && snap?.mix?.visual !== false);
    const embers = id === 'campfire' || tracks.some(t => t?.id === 'campfire');

    let kind = 'calm';
    let intensity = 0.42;
    let wind = 0.1;

    if (/大雨|滂沱|暴雨/.test(weatherStage)) {
        kind = id === 'night-train' ? 'train-rain' : 'rain';
        intensity = 0.92;
        wind = 0.55;
    } else if (/中雨|阵雨/.test(weatherStage)) {
        kind = id === 'night-train' ? 'train-rain' : 'rain';
        intensity = 0.64;
        wind = 0.32;
    } else if (/细雨|零星/.test(weatherStage)) {
        kind = id === 'night-train' ? 'train-rain' : 'rain';
        intensity = 0.36;
        wind = 0.22;
    } else if (id === 'rain-heavy') {
        kind = 'rain';
        intensity = 0.9;
        wind = 0.4;
    } else if (id === 'rain-medium') {
        kind = 'rain';
        intensity = 0.62;
        wind = 0.2;
    } else if (id === 'rain-light') {
        kind = 'rain';
        intensity = 0.36;
        wind = 0.12;
    } else if (id === 'night-train') {
        kind = 'train-rain';
        intensity = 0.55;
        wind = 0.45;
    } else if (id === 'campfire') {
        kind = 'fire';
        intensity = 0.72;
        wind = 0.15;
    } else if (id === 'waves' || id === 'summer-coast' || id === 'stream') {
        kind = 'waves';
        intensity = id === 'waves' ? 0.7 : 0.5;
        wind = 0.2;
    } else if (id === 'forest') {
        kind = 'forest';
        intensity = 0.55;
        wind = 0.25;
    } else if (id === 'wooden-fish' || id === 'temple-bell') {
        kind = 'zen';
        intensity = 0.5;
        wind = 0;
    }

    return {
        kind,
        intensity,
        speed: Number((0.6 + intensity * 0.7).toFixed(3)),
        wind,
        embers,
        palette: PALETTES[kind] || PALETTES.calm,
        active,
    };
}

function createParticlePool(count = 44) {
    let seed = 1337;
    const next = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    return Array.from({length: count}, (_, idx) => ({
        x: next(),
        y: next(),
        r: 0.6 + next() * 1.4,
        v: 0.6 + next() * 0.85,
        phase: next() * Math.PI * 2,
        life: (idx / count) + next() * 0.05,
    }));
}

export function attachAmbientVisual(canvas, {
    win = typeof window !== 'undefined' ? window : null,
    doc = typeof document !== 'undefined' ? document : null,
} = {}) {
    const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!canvas || !ctx) {
        return {
            update() {},
            destroy() {},
            isRunning: () => false,
        };
    }

    const particles = createParticlePool(44);
    const rafFn = typeof win?.requestAnimationFrame === 'function'
        ? win.requestAnimationFrame.bind(win)
        : null;
    const cancelRafFn = typeof win?.cancelAnimationFrame === 'function'
        ? win.cancelAnimationFrame.bind(win)
        : null;

    let theme = resolveVisualTheme(null);
    let rafId = 0;
    let destroyed = false;
    let lastDrawMs = 0;
    let logicalW = 320;
    let logicalH = 120;
    let sizeDirty = true;

    function isReducedMotion() {
        try {
            return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
        } catch {
            return false;
        }
    }

    function isHidden() {
        if (doc?.hidden) return true;
        try {
            return doc?.documentElement?.dataset?.shellPaneActive === '0';
        } catch {
            return false;
        }
    }

    function syncSize() {
        const w = Math.max(120, Number(canvas.clientWidth) || Number(canvas.width) || 320);
        const h = Math.max(60, Number(canvas.clientHeight) || Number(canvas.height) || 120);
        const dpr = Math.min(2, Math.max(1, Number(win?.devicePixelRatio) || 1));
        const targetW = Math.round(w * dpr);
        const targetH = Math.round(h * dpr);
        logicalW = w;
        logicalH = h;
        if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
        }
        ctx.setTransform?.(dpr, 0, 0, dpr, 0, 0);
    }

    function ensureSize() {
        if (!sizeDirty) return;
        syncSize();
        sizeDirty = false;
    }

    function clearCanvas() {
        ensureSize();
        ctx.clearRect(0, 0, logicalW, logicalH);
    }

    function drawFrame(dtSec, nowSec) {
        ensureSize();
        ctx.clearRect(0, 0, logicalW, logicalH);
        const w = logicalW;
        const h = logicalH;
        const {kind, intensity, speed, wind, embers, palette} = theme;
        const activeCount = Math.max(8, Math.round(particles.length * (0.28 + intensity * 0.72)));

        if (kind === 'rain' || kind === 'train-rain') {
            const slopeX = kind === 'train-rain' ? -22 - wind * 28 : -5 - wind * 14;
            ctx.strokeStyle = palette.primary;
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            for (let i = 0; i < activeCount; i++) {
                const p = particles[i];
                if (dtSec > 0) {
                    p.y = (p.y + dtSec * speed * p.v * 0.95) % 1;
                    p.x = (p.x + (slopeX / w) * dtSec * speed * p.v + 1) % 1;
                }
                const px = p.x * w;
                const py = p.y * h;
                const len = 7 + intensity * 10 * p.r;
                ctx.moveTo(px, py);
                ctx.lineTo(px + slopeX * 0.18, py + len);
            }
            ctx.stroke();

            if (kind === 'train-rain') {
                ctx.fillStyle = palette.secondary;
                for (let i = 0; i < 6; i++) {
                    const p = particles[i];
                    const bx = ((p.x + nowSec * 0.22 * (i % 2 ? 1 : 0.7)) % 1) * w;
                    const by = h * (0.24 + (i % 3) * 0.22);
                    ctx.beginPath();
                    ctx.arc(bx, by, 4 + (i % 3) * 3, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            if (embers) {
                ctx.fillStyle = palette.accent;
                for (let i = 0; i < 10; i++) {
                    const p = particles[particles.length - 1 - i];
                    const ex = p.x * w + Math.sin(nowSec + p.phase) * 6;
                    const ey = h * (1 - ((p.y + nowSec * 0.12) % 0.65));
                    ctx.beginPath();
                    ctx.arc(ex, ey, p.r * 1.3, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            return;
        }

        if (kind === 'fire') {
            ctx.fillStyle = palette.secondary;
            ctx.beginPath();
            ctx.ellipse(w * 0.5, h * 0.96, w * 0.34, h * (0.24 + 0.04 * Math.sin(nowSec * 1.8)), 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = palette.primary;
            for (let i = 0; i < activeCount; i++) {
                const p = particles[i];
                if (dtSec > 0) {
                    p.y = (p.y + dtSec * speed * p.v * 0.26) % 1;
                }
                const ex = (0.18 + p.x * 0.64) * w + Math.sin(nowSec * 1.4 + p.phase) * (4 + wind * 14);
                const ey = h * (1 - p.y * 0.92);
                ctx.beginPath();
                ctx.arc(ex, ey, p.r * 1.45, 0, Math.PI * 2);
                ctx.fill();
            }
            return;
        }

        if (kind === 'waves') {
            ctx.strokeStyle = palette.primary;
            ctx.lineWidth = 1.4;
            for (let layer = 0; layer < 3; layer++) {
                const baseY = h * (0.58 + layer * 0.13);
                const amp = (4 + intensity * 6) * (1 - layer * 0.15);
                const freq = 0.018 + layer * 0.006;
                const shift = nowSec * (0.65 + layer * 0.25) + layer * 1.7;
                ctx.beginPath();
                for (let x = 0; x <= w; x += 12) {
                    const y = baseY + Math.sin(x * freq + shift) * amp;
                    if (x === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                ctx.stroke();
            }
            return;
        }

        if (kind === 'zen') {
            ctx.strokeStyle = palette.primary;
            ctx.lineWidth = 1.1;
            const cx = w * 0.77;
            const cy = h * 0.34;
            for (let i = 0; i < 4; i++) {
                const phase = (nowSec * 0.16 + i * 0.25) % 1;
                const radius = 10 + phase * Math.min(w, h) * 0.55;
                ctx.beginPath();
                ctx.arc(cx, cy, radius, 0, Math.PI * 2);
                ctx.stroke();
            }
            return;
        }

        // 'forest' & 'calm': slow drifting fireflies / soft bokeh motes
        ctx.fillStyle = palette.primary;
        const count = Math.min(activeCount, kind === 'forest' ? 24 : 18);
        for (let i = 0; i < count; i++) {
            const p = particles[i];
            if (dtSec > 0) {
                p.y = (p.y + dtSec * 0.04 * p.v) % 1;
                p.x = (p.x + dtSec * (0.015 + wind * 0.03) * Math.sin(nowSec + p.phase) + 1) % 1;
            }
            const mx = p.x * w;
            const my = (0.15 + p.y * 0.75) * h;
            ctx.beginPath();
            ctx.arc(mx, my, (kind === 'forest' ? 1.5 : 2.1) * p.r, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    function stopLoop() {
        if (rafId && cancelRafFn) {
            cancelRafFn(rafId);
        }
        rafId = 0;
    }

    function scheduleNext() {
        if (destroyed || !theme.active || isHidden() || isReducedMotion() || !rafFn) {
            rafId = 0;
            return;
        }
        rafId = rafFn(step);
    }

    function step(timestampMs) {
        if (destroyed || !theme.active || isHidden() || isReducedMotion()) {
            rafId = 0;
            return;
        }
        const nowMs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
        if (!lastDrawMs || nowMs - lastDrawMs >= 32) {
            const dtSec = lastDrawMs ? Math.min(0.1, Math.max(0, (nowMs - lastDrawMs) / 1000)) : 0;
            lastDrawMs = nowMs;
            drawFrame(dtSec, nowMs / 1000);
        }
        scheduleNext();
    }

    function update(snap) {
        if (destroyed) return;
        theme = resolveVisualTheme(snap);
        if (!theme.active) {
            stopLoop();
            clearCanvas();
            return;
        }
        if (isHidden()) {
            stopLoop();
            return;
        }
        if (isReducedMotion() || !rafFn) {
            stopLoop();
            sizeDirty = true;
            drawFrame(0, 0);
            return;
        }
        if (!rafId) {
            lastDrawMs = 0;
            sizeDirty = true;
            drawFrame(0, 0);
            scheduleNext();
        }
    }

    // Keep cached snapshot fields on visibility resume without clobbering theme.
    let lastSnap = null;
    function publicUpdate(snap) {
        lastSnap = snap;
        update(snap);
    }
    function handleVisibility() {
        if (destroyed) return;
        if (isHidden()) {
            stopLoop();
        } else {
            sizeDirty = true;
            if (lastSnap) {
                update(lastSnap);
            } else if (theme.active && !isReducedMotion() && rafFn && !rafId) {
                lastDrawMs = 0;
                scheduleNext();
            }
        }
    }
    function handleResize() {
        if (destroyed) return;
        sizeDirty = true;
        if (theme.active && !isHidden() && (isReducedMotion() || !rafFn)) {
            drawFrame(0, 0);
        }
    }

    doc?.addEventListener?.('visibilitychange', handleVisibility);
    win?.addEventListener?.('lanmao-pane-visibility', handleVisibility);
    win?.addEventListener?.('resize', handleResize);

    return {
        update: publicUpdate,
        destroy() {
            destroyed = true;
            stopLoop();
            doc?.removeEventListener?.('visibilitychange', handleVisibility);
            win?.removeEventListener?.('lanmao-pane-visibility', handleVisibility);
            win?.removeEventListener?.('resize', handleResize);
            clearCanvas();
        },
        isRunning: () => Boolean(rafId),
    };
}
