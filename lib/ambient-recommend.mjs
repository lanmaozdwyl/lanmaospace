// 智能声景推荐纯规则引擎：零网络、零埋点，结合学习场景与本地时段提供可一键套用的组合。

export const STUDY_SCENARIOS = Object.freeze(['read', 'review', 'practice']);

export const STUDY_SCENARIO_META = Object.freeze({
    read: {
        id: 'read',
        label: '阅读',
        icon: '📖',
        desc: '温和沉浸 · 专注时自动退远旋律',
    },
    review: {
        id: 'review',
        label: '背诵',
        icon: '🧠',
        desc: '无旋律底噪 · 避免干扰记忆提取',
    },
    practice: {
        id: 'practice',
        label: '刷题',
        icon: '✏️',
        desc: '清晰节律 · 保持演算与清醒感',
    },
});

export const TIME_BUCKET_LABELS = Object.freeze({
    morning: '清晨',
    afternoon: '午后',
    evening: '傍晚',
    night: '深夜',
});

export function timeBucket(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    const hour = Number.isFinite(d?.getHours?.()) ? d.getHours() : 12;
    if (hour >= 5 && hour <= 11) return 'morning';
    if (hour >= 12 && hour <= 17) return 'afternoon';
    if (hour >= 18 && hour <= 21) return 'evening';
    return 'night';
}

const RECOMMENDATIONS = {
    read: {
        morning: {
            title: '山涧清晨 · 林间过雨',
            main: 'stream',
            tracks: [{id: 'forest', level: 40}, {id: 'warm-guitar', level: 32}],
            drift: true,
            focusArc: true,
            weather: true,
            reason: '清晨精读 · 溪流与林间过雨自然起伏，中段自动柔化吉他旋律',
        },
        afternoon: {
            title: '静读时分',
            main: 'pink-noise',
            tracks: [{id: 'study-piano', level: 40}, {id: 'rain-light', level: 28}],
            drift: true,
            focusArc: true,
            weather: false,
            reason: '午后精读 · 暖粉噪隔绝环境杂音，轻钢琴随专注进度柔和退远',
        },
        evening: {
            title: '潮岸晚风',
            main: 'waves',
            tracks: [{id: 'summer-coast', level: 38}, {id: 'temple-bell', level: 12}],
            drift: true,
            focusArc: true,
            weather: false,
            reason: '傍晚精读 · 舒缓海浪稳住阅读节奏，留白不抢注意力',
        },
        night: {
            title: '雨夜车窗 · 过云雨势',
            main: 'night-train',
            tracks: [{id: 'rain-light', level: 50}, {id: 'soft-violin', level: 30}],
            drift: true,
            focusArc: true,
            weather: true,
            suggestSleepTimer: 1800,
            reason: '深夜精读 · 暖低频车厢与窗外过云雨，可搭配 30 分钟定时渐弱',
        },
    },
    review: {
        morning: {
            title: '林间过雨 · 纯自然',
            main: 'forest',
            tracks: [{id: 'stream', level: 28}, {id: '', level: 0}],
            drift: true,
            focusArc: false,
            weather: true,
            reason: '背诵记忆 · 去掉器乐旋律，避免与默念和回忆提取竞争注意力',
        },
        afternoon: {
            title: '柔粉细雨 · 纯自然',
            main: 'pink-noise',
            tracks: [{id: 'rain-light', level: 34}, {id: '', level: 0}],
            drift: true,
            focusArc: false,
            weather: false,
            reason: '背诵记忆 · 零旋律暖底噪配轻雨，帮助稳定默背与复述',
        },
        evening: {
            title: '窗外中雨 · 纯自然',
            main: 'rain-medium',
            tracks: [{id: 'pink-noise', level: 22}, {id: '', level: 0}],
            drift: true,
            focusArc: false,
            weather: true,
            reason: '背诵记忆 · 均匀雨幕隔绝干扰，无旋律打断回忆线索',
        },
        night: {
            title: '夜雨壁炉 · 纯自然',
            main: 'rain-light',
            tracks: [{id: 'campfire', level: 30}, {id: '', level: 0}],
            drift: true,
            focusArc: false,
            weather: true,
            suggestSleepTimer: 1800,
            reason: '深夜背诵 · 纯自然暖声无旋律干扰，睡前可搭配 30 分钟渐弱',
        },
    },
    practice: {
        morning: {
            title: '山涧木鱼 · 清醒节律',
            main: 'stream',
            tracks: [{id: 'wooden-fish', level: 26}, {id: 'forest', level: 28}],
            drift: true,
            focusArc: true,
            weather: false,
            reason: '清晨刷题 · 轻快水流配稳定木鱼节拍，维持连续解题节奏',
        },
        afternoon: {
            title: '午后书房',
            main: 'soft-fan',
            tracks: [{id: 'study-piano', level: 42}, {id: 'forest', level: 16}],
            drift: true,
            focusArc: true,
            weather: false,
            reason: '午后刷题 · 轻风扇保持清醒，专注中段自动压低钢琴存在感',
        },
        evening: {
            title: '雨落禅院 · 雨势起伏',
            main: 'rain-medium',
            tracks: [{id: 'wooden-fish', level: 32}, {id: 'temple-bell', level: 14}],
            drift: true,
            focusArc: true,
            weather: true,
            reason: '傍晚刷题 · 均匀雨声与轻节拍，适合连续演算与题组训练',
        },
        night: {
            title: '雨夜列车 · 刷题稳态',
            main: 'night-train',
            tracks: [{id: 'rain-medium', level: 44}, {id: 'pink-noise', level: 20}],
            drift: true,
            focusArc: false,
            weather: true,
            suggestSleepTimer: 3600,
            reason: '夜间刷题 · 稳定列车律动与过云雨势，减少困意且无旋律分心',
        },
    },
};

export function recommendSoundscape(mode = 'read', date = new Date()) {
    const safeMode = Object.hasOwn(RECOMMENDATIONS, mode) ? mode : 'read';
    const bucket = timeBucket(date);
    const preset = RECOMMENDATIONS[safeMode][bucket];
    return {
        mode: safeMode,
        bucket,
        bucketLabel: TIME_BUCKET_LABELS[bucket],
        title: preset.title,
        main: preset.main,
        tracks: preset.tracks.map(t => ({...t})),
        drift: Boolean(preset.drift),
        focusArc: Boolean(preset.focusArc),
        weather: Boolean(preset.weather),
        suggestSleepTimer: preset.suggestSleepTimer || 0,
        reason: preset.reason,
    };
}

export function listScenarioRecommendations(date = new Date()) {
    return STUDY_SCENARIOS.map(mode => recommendSoundscape(mode, date));
}

export function recommendationMatchesSnapshot(rec, snap) {
    if (!rec || !snap || snap.id !== rec.main) return false;
    const mix = snap.mix;
    if (!mix) return false;
    if (Boolean(mix.weather) !== Boolean(rec.weather)) return false;
    if (Boolean(mix.focusArc) !== Boolean(rec.focusArc)) return false;
    if (!Array.isArray(mix.tracks) || mix.tracks.length !== 2) return false;
    return rec.tracks.every((expected, idx) => {
        const actual = mix.tracks[idx];
        if (!actual) return false;
        const expectedId = expected.id || '';
        const actualId = actual.id || '';
        if (actualId !== expectedId) return false;
        return !expectedId || Number(actual.level) === Number(expected.level);
    });
}
