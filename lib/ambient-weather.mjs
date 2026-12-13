// 动态天气演进模型、连续自然起伏波形与轻量合成阵风节点（零额外网络音频资源）。

export const WEATHER_NORMAL_CYCLE_SEC = 2700;
export const WEATHER_FAST_CYCLE_SEC = 60;

export const WEATHER_PROFILES = Object.freeze({
    'woods-rain': {
        id: 'woods-rain',
        title: '林间过雨',
        frames: [
            {p: 0.00, stage: '林间晴风', wind: 0.15, stems: {forest: 1.00, 'rain-light': 0.00, 'rain-medium': 0.00, 'rain-heavy': 0.00}},
            {p: 0.18, stage: '起风零星', wind: 0.42, stems: {forest: 0.90, 'rain-light': 0.02, 'rain-medium': 0.00, 'rain-heavy': 0.00}},
            {p: 0.32, stage: '林间细雨', wind: 0.62, stems: {forest: 0.52, 'rain-light': 0.72, 'rain-medium': 0.05, 'rain-heavy': 0.00}},
            {p: 0.45, stage: '过云骤雨', wind: 0.70, stems: {forest: 0.28, 'rain-light': 0.00, 'rain-medium': 0.78, 'rain-heavy': 0.00}},
            {p: 0.50, stage: '过云骤雨', wind: 0.72, stems: {forest: 0.20, 'rain-light': 0.00, 'rain-medium': 0.78, 'rain-heavy': 0.30}},
            {p: 0.62, stage: '过云骤雨', wind: 0.55, stems: {forest: 0.12, 'rain-light': 0.00, 'rain-medium': 0.48, 'rain-heavy': 0.90}},
            {p: 0.68, stage: '雨歇滴沥', wind: 0.42, stems: {forest: 0.22, 'rain-light': 0.00, 'rain-medium': 0.52, 'rain-heavy': 0.00}},
            {p: 0.74, stage: '雨歇滴沥', wind: 0.34, stems: {forest: 0.30, 'rain-light': 0.48, 'rain-medium': 0.42, 'rain-heavy': 0.00}},
            {p: 0.86, stage: '雨后初霁', wind: 0.20, stems: {forest: 0.76, 'rain-light': 0.22, 'rain-medium': 0.00, 'rain-heavy': 0.00}},
            {p: 1.00, stage: '林间晴风', wind: 0.15, stems: {forest: 1.00, 'rain-light': 0.00, 'rain-medium': 0.00, 'rain-heavy': 0.00}},
        ],
    },
    'passing-rain': {
        id: 'passing-rain',
        title: '过云雨势',
        frames: [
            {p: 0.00, stage: '零星小雨', wind: 0.18, stems: {'rain-light': 0.42, 'rain-medium': 0.00, 'rain-heavy': 0.00}},
            {p: 0.20, stage: '细雨绵绵', wind: 0.35, stems: {'rain-light': 0.74, 'rain-medium': 0.22, 'rain-heavy': 0.00}},
            {p: 0.36, stage: '窗外阵雨', wind: 0.56, stems: {'rain-light': 0.00, 'rain-medium': 0.80, 'rain-heavy': 0.00}},
            {p: 0.50, stage: '大雨如注', wind: 0.72, stems: {'rain-light': 0.00, 'rain-medium': 0.48, 'rain-heavy': 0.86}},
            {p: 0.66, stage: '雨势渐歇', wind: 0.40, stems: {'rain-light': 0.00, 'rain-medium': 0.55, 'rain-heavy': 0.00}},
            {p: 0.80, stage: '雨势渐歇', wind: 0.25, stems: {'rain-light': 0.52, 'rain-medium': 0.16, 'rain-heavy': 0.00}},
            {p: 1.00, stage: '零星小雨', wind: 0.18, stems: {'rain-light': 0.42, 'rain-medium': 0.00, 'rain-heavy': 0.00}},
        ],
    },
    'rain-surge': {
        id: 'rain-surge',
        title: '雨势起伏',
        frames: [
            {p: 0.00, stage: '檐下轻雨', wind: 0.18, stems: {'rain-light': 0.58, 'rain-medium': 0.12, 'rain-heavy': 0.00, forest: 0.08}},
            {p: 0.22, stage: '细雨转密', wind: 0.46, stems: {'rain-light': 0.00, 'rain-medium': 0.78, 'rain-heavy': 0.00, forest: 0.00}},
            {p: 0.45, stage: '绵密雨幕', wind: 0.68, stems: {'rain-light': 0.00, 'rain-medium': 0.46, 'rain-heavy': 0.88, forest: 0.00}},
            {p: 0.66, stage: '雨势转轻', wind: 0.36, stems: {'rain-light': 0.00, 'rain-medium': 0.52, 'rain-heavy': 0.00, forest: 0.06}},
            {p: 0.80, stage: '雨隙微风', wind: 0.28, stems: {'rain-light': 0.34, 'rain-medium': 0.00, 'rain-heavy': 0.00, forest: 0.26}},
            {p: 1.00, stage: '檐下轻雨', wind: 0.18, stems: {'rain-light': 0.58, 'rain-medium': 0.12, 'rain-heavy': 0.00, forest: 0.08}},
        ],
    },
    'coast-breeze': {
        id: 'coast-breeze',
        title: '海风阵雨',
        frames: [
            {p: 0.00, stage: '清朗海风', wind: 0.22, stems: {waves: 0.90, forest: 0.24, 'rain-light': 0.00, 'rain-medium': 0.00}},
            {p: 0.20, stage: '风起云涌', wind: 0.62, stems: {waves: 0.95, forest: 0.18, 'rain-light': 0.12, 'rain-medium': 0.00}},
            {p: 0.42, stage: '海面阵雨', wind: 0.74, stems: {waves: 0.82, forest: 0.06, 'rain-light': 0.45, 'rain-medium': 0.64}},
            {p: 0.65, stage: '雨散风轻', wind: 0.38, stems: {waves: 0.88, forest: 0.16, 'rain-light': 0.38, 'rain-medium': 0.00}},
            {p: 0.82, stage: '潮岸晚晴', wind: 0.20, stems: {waves: 0.92, forest: 0.32, 'rain-light': 0.00, 'rain-medium': 0.00}},
            {p: 1.00, stage: '清朗海风', wind: 0.22, stems: {waves: 0.90, forest: 0.24, 'rain-light': 0.00, 'rain-medium': 0.00}},
        ],
    },
});

const RAIN_STEMS = new Set(['rain-light', 'rain-medium', 'rain-heavy']);

function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

function hashUnit(cycleIndex, seed, salt) {
    let x = ((cycleIndex + 1) * 374761393 + (Math.trunc(Number(seed) || 0) + 17) * 668265263 + salt * 1274126177) | 0;
    x = Math.imul(x ^ (x >>> 13), 1274126177);
    x = x ^ (x >>> 16);
    return (x >>> 0) / 4294967296;
}

function cycleParams(cycleIndex, fast, seed) {
    if (fast) {
        return {duration: WEATHER_FAST_CYCLE_SEC, rainMod: 1, windMod: 1};
    }
    const u1 = hashUnit(cycleIndex, seed, 1);
    const u2 = hashUnit(cycleIndex, seed, 2);
    const u3 = hashUnit(cycleIndex, seed, 3);
    return {
        duration: WEATHER_NORMAL_CYCLE_SEC * (0.92 + 0.16 * u1),
        rainMod: 0.78 + 0.22 * u2,
        windMod: 0.75 + 0.30 * u3,
    };
}

function resolveCycle(elapsedSec, fast, seed) {
    const t = Math.max(0, Number(elapsedSec) || 0);
    if (fast) {
        const cycleIndex = Math.floor(t / WEATHER_FAST_CYCLE_SEC);
        const startSec = cycleIndex * WEATHER_FAST_CYCLE_SEC;
        return {
            cycleIndex,
            startSec,
            duration: WEATHER_FAST_CYCLE_SEC,
            progress: clamp01((t - startSec) / WEATHER_FAST_CYCLE_SEC),
            rainMod: 1,
            windMod: 1,
        };
    }
    const maxStep = 256;
    let startSec = 0;
    let cycleIndex = 0;
    while (cycleIndex < maxStep) {
        const params = cycleParams(cycleIndex, false, seed);
        if (t < startSec + params.duration) {
            return {
                cycleIndex,
                startSec,
                duration: params.duration,
                progress: clamp01((t - startSec) / params.duration),
                rainMod: params.rainMod,
                windMod: params.windMod,
            };
        }
        startSec += params.duration;
        cycleIndex++;
    }
    const fallback = cycleParams(cycleIndex, false, seed);
    const rem = (t - startSec) % fallback.duration;
    const extraCycles = Math.floor((t - startSec) / fallback.duration);
    const finalIndex = cycleIndex + extraCycles;
    return {
        cycleIndex: finalIndex,
        startSec: t - rem,
        duration: fallback.duration,
        progress: clamp01(rem / fallback.duration),
        rainMod: fallback.rainMod,
        windMod: fallback.windMod,
    };
}

export function weatherProfileFor(mainId) {
    if (!mainId || mainId === '__local__') return null;
    if (mainId === 'night-train' || mainId === 'soft-violin') return 'passing-rain';
    if (mainId === 'rain-light' || mainId === 'rain-medium' || mainId === 'rain-heavy' || mainId === 'wooden-fish' || mainId === 'temple-bell') {
        return 'rain-surge';
    }
    if (mainId === 'waves' || mainId === 'summer-coast') return 'coast-breeze';
    return 'woods-rain';
}

export function weatherEnvelope(profileId, elapsedSec, {fast = false, seed = 0} = {}) {
    if (!profileId || !Object.hasOwn(WEATHER_PROFILES, profileId)) return null;
    const profile = WEATHER_PROFILES[profileId];
    const frames = profile.frames;
    const {cycleIndex, progress, rainMod, windMod} = resolveCycle(elapsedSec, Boolean(fast), seed);

    let idx = 0;
    while (idx < frames.length - 2 && progress >= frames[idx + 1].p) idx++;
    const a = frames[idx];
    const b = frames[idx + 1] || frames[frames.length - 1];
    const span = Math.max(1e-6, b.p - a.p);
    const u = clamp01((progress - a.p) / span);
    const s = u * u * (3 - 2 * u);

    const midEnv = Math.sin(Math.PI * progress);
    const rainFactor = 1 + (rainMod - 1) * midEnv;
    const windFactor = 1 + (windMod - 1) * midEnv;

    const stems = {};
    const stemIds = new Set([...Object.keys(a.stems), ...Object.keys(b.stems)]);
    for (const id of stemIds) {
        const va = a.stems[id] ?? 0;
        const vb = b.stems[id] ?? 0;
        let val = va + (vb - va) * s;
        if (RAIN_STEMS.has(id)) val *= rainFactor;
        stems[id] = clamp01(val);
    }
    const wind = clamp01((a.wind + (b.wind - a.wind) * s) * windFactor);
    const stage = a.stage;

    return {
        profileId: profile.id,
        profileTitle: profile.title,
        stage,
        label: `${profile.title} · ${stage}`,
        progress,
        cycleIndex,
        wind,
        stems,
    };
}

export function nextWeatherStageOffset(profileId, elapsedSec, {fast = false, seed = 0} = {}) {
    if (!profileId || !Object.hasOwn(WEATHER_PROFILES, profileId)) return 0;
    const profile = WEATHER_PROFILES[profileId];
    const frames = profile.frames;
    const {startSec, duration, progress} = resolveCycle(elapsedSec, Boolean(fast), seed);

    let idx = 0;
    while (idx < frames.length - 2 && progress >= frames[idx + 1].p) idx++;
    const currentStage = frames[idx].stage;

    for (let j = idx + 1; j < frames.length; j++) {
        if (frames[j].stage !== currentStage) {
            return startSec + (frames[j].p + 0.005) * duration;
        }
    }
    return startSec + 1.005 * duration;
}

export function driftFactor(layerIndex, elapsedSec) {
    const t = Math.max(0, Number(elapsedSec) || 0);
    const i = Math.max(0, Number(layerIndex) || 0);
    const p1 = 41 + i * 17;
    const p2 = 97 + i * 29;
    const phase = i * 2.0943951;
    const wave = 0.62 * Math.sin((2 * Math.PI * t) / p1 + phase)
        + 0.38 * Math.sin((2 * Math.PI * t) / p2 + phase * 1.7);
    return 0.87 + 0.13 * wave;
}

export function createWindGustNode(ctx) {
    if (
        !ctx
        || typeof ctx.createBuffer !== 'function'
        || typeof ctx.createBiquadFilter !== 'function'
        || typeof ctx.createBufferSource !== 'function'
        || typeof ctx.createGain !== 'function'
        || !ctx.destination
    ) {
        return null;
    }
    try {
        const sampleRate = Number(ctx.sampleRate) > 0 ? Number(ctx.sampleRate) : 32000;
        const length = Math.max(1024, Math.floor(sampleRate * 4));
        const channels = 2;
        const buffer = ctx.createBuffer(channels, length, sampleRate);
        const fadeSamples = Math.min(Math.floor(sampleRate * 0.25), Math.floor(length / 4));

        for (let ch = 0; ch < channels; ch++) {
            const data = buffer.getChannelData(ch);
            let rng = (0x9e3779b9 ^ ((ch + 1) * 0x85ebca6b)) >>> 0;
            let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
            for (let i = 0; i < length; i++) {
                rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
                const white = (rng / 4294967296) * 2 - 1;
                b0 = 0.99886 * b0 + white * 0.0555179;
                b1 = 0.99332 * b1 + white * 0.0750759;
                b2 = 0.96900 * b2 + white * 0.1538520;
                b3 = 0.86650 * b3 + white * 0.3104856;
                b4 = 0.55000 * b4 + white * 0.5329522;
                b5 = -0.7616 * b5 - white * 0.0168980;
                const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.08;
                b6 = white * 0.115926;
                data[i] = Math.max(-0.9, Math.min(0.9, pink));
            }
            // 首尾 0.25s 交叉淡化消除循环接缝
            for (let i = 0; i < fadeSamples; i++) {
                const t = i / fadeSamples;
                const headGain = Math.sin(t * Math.PI * 0.5);
                const tailGain = Math.cos(t * Math.PI * 0.5);
                const tailIdx = length - fadeSamples + i;
                const blended = data[i] * headGain + data[tailIdx] * tailGain;
                data[i] = blended;
                data[tailIdx] = blended;
            }
        }

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;

        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.value = 1.1;
        filter.frequency.value = 320;

        const gain = ctx.createGain();
        gain.gain.value = 0;

        source.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        source.start();

        let stopped = false;
        return {
            update(intensity, masterGain, timeConstant = 1.5) {
                if (stopped) return;
                try {
                    const now = ctx.currentTime || 0;
                    const level = clamp01(intensity);
                    const master = Math.max(0, Number(masterGain) || 0);
                    const tc = Math.max(0.02, Number(timeConstant) || 1.5);
                    filter.frequency.setTargetAtTime(220 + level * 380, now, tc);
                    gain.gain.setTargetAtTime(master * level * 0.14, now, tc);
                } catch {}
            },
            stop() {
                if (stopped) return;
                stopped = true;
                try {
                    const now = ctx.currentTime || 0;
                    gain.gain.cancelScheduledValues?.(now);
                    gain.gain.setTargetAtTime?.(0, now, 0.04);
                } catch {}
                try { source.stop(); } catch {}
                try { source.disconnect(); } catch {}
                try { filter.disconnect(); } catch {}
                try { gain.disconnect(); } catch {}
            },
        };
    } catch {
        return null;
    }
}
