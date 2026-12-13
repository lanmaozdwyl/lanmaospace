// 纯空间音效数学与声景方位预设：零网络、零 DOM，负责立体声像与距离衰减映射。

const DRIFT_PAN_PERIODS = [67, 83, 101, 113];

export const DEFAULT_SPATIAL_TRACKS = Object.freeze([
    Object.freeze({pan: -0.45, depth: 0.35}),
    Object.freeze({pan: 0.45, depth: 0.45}),
]);

export const WEATHER_SPATIAL_SLOTS = Object.freeze([
    Object.freeze({pan: -0.58, depth: 0.45}),
    Object.freeze({pan: 0.58, depth: 0.5}),
    Object.freeze({pan: -0.35, depth: 0.55}),
    Object.freeze({pan: 0.35, depth: 0.42}),
]);

export const SCENE_SPATIAL_LAYOUT = Object.freeze({
    campfire: Object.freeze({tracks: Object.freeze([Object.freeze({pan: -0.42, depth: 0.25}), Object.freeze({pan: 0.48, depth: 0.55})])}),
    'night-train': Object.freeze({tracks: Object.freeze([Object.freeze({pan: -0.52, depth: 0.3}), Object.freeze({pan: 0.44, depth: 0.42})])}),
    'soft-fan': Object.freeze({tracks: Object.freeze([Object.freeze({pan: 0.36, depth: 0.32}), Object.freeze({pan: -0.5, depth: 0.62})])}),
    stream: Object.freeze({tracks: Object.freeze([Object.freeze({pan: -0.56, depth: 0.48}), Object.freeze({pan: 0.4, depth: 0.28})])}),
    waves: Object.freeze({tracks: Object.freeze([Object.freeze({pan: 0.42, depth: 0.34}), Object.freeze({pan: -0.62, depth: 0.85})])}),
    'summer-coast': Object.freeze({tracks: Object.freeze([Object.freeze({pan: -0.45, depth: 0.3}), Object.freeze({pan: 0.54, depth: 0.52})])}),
    'rain-medium': Object.freeze({tracks: Object.freeze([Object.freeze({pan: -0.32, depth: 0.38}), Object.freeze({pan: 0.58, depth: 0.82})])}),
    'rain-heavy': Object.freeze({tracks: Object.freeze([Object.freeze({pan: -0.4, depth: 0.24}), Object.freeze({pan: 0.46, depth: 0.45})])}),
    'pink-noise': Object.freeze({tracks: Object.freeze([Object.freeze({pan: 0.34, depth: 0.36}), Object.freeze({pan: -0.48, depth: 0.46})])}),
});

export function clampPan(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    const rounded = Math.round(Math.max(-1, Math.min(1, num)) * 1000) / 1000;
    return rounded === 0 ? 0 : rounded;
}

export function clampDepth(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    const rounded = Math.round(Math.max(0, Math.min(1, num)) * 1000) / 1000;
    return rounded === 0 ? 0 : rounded;
}

export function spatialFilterFrequency(depth) {
    const d = clampDepth(depth);
    return Math.round(20000 * Math.pow(1400 / 20000, d));
}

export function spatialDistanceGain(depth) {
    return 1 - 0.38 * clampDepth(depth);
}

export function spatialDriftPan(basePan, index, elapsedSec) {
    const idx = Math.max(0, Math.floor(Number(index) || 0));
    const t = Math.max(0, Number(elapsedSec) || 0);
    const period = DRIFT_PAN_PERIODS[idx % DRIFT_PAN_PERIODS.length];
    return clampPan(clampPan(basePan) + 0.08 * Math.sin((t * 2 * Math.PI) / period + idx * 1.4));
}

export function defaultSpatialForScene(sceneId) {
    const layout = typeof sceneId === 'string' && Object.hasOwn(SCENE_SPATIAL_LAYOUT, sceneId)
        ? SCENE_SPATIAL_LAYOUT[sceneId].tracks
        : DEFAULT_SPATIAL_TRACKS;
    return layout.map(slot => ({pan: slot.pan, depth: slot.depth}));
}

export function normalizeSpatialTracks(raw, fallback = DEFAULT_SPATIAL_TRACKS) {
    const base = Array.isArray(fallback) && fallback.length === 2 ? fallback : DEFAULT_SPATIAL_TRACKS;
    return [0, 1].map(idx => {
        const fb = base[idx] || DEFAULT_SPATIAL_TRACKS[idx];
        const item = Array.isArray(raw) ? raw[idx] : null;
        return {
            pan: item && Number.isFinite(Number(item.pan)) ? clampPan(item.pan) : clampPan(fb.pan),
            depth: item && Number.isFinite(Number(item.depth)) ? clampDepth(item.depth) : clampDepth(fb.depth),
        };
    });
}

export function formatPanLabel(pan) {
    const p = clampPan(pan);
    if (Math.abs(p) < 0.08) return '正中';
    return p < 0 ? `偏左 ${Math.round(Math.abs(p) * 100)}%` : `偏右 ${Math.round(p * 100)}%`;
}

export function formatDepthLabel(depth) {
    const d = clampDepth(depth);
    if (d < 0.25) return '近处';
    if (d < 0.65) return '适中';
    return '远处';
}
