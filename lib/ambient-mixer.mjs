import {sceneLayers as scenes} from './ambient-scenes.mjs?v=20261209c';
import {getCachedSession, getSupabase} from './supabase-client.js';
import {AMBIENT_SOUNDS, AmbientPlayer, LOCAL_AMBIENT_ID} from './ambient.mjs?v=20261218a';
import {WEATHER_PROFILES, WEATHER_NORMAL_CYCLE_SEC, WEATHER_FAST_CYCLE_SEC, weatherProfileFor, weatherEnvelope, nextWeatherStageOffset, driftFactor, createWindGustNode} from './ambient-weather.mjs?v=20261213e';
import {recommendSoundscape, recommendationMatchesSnapshot} from './ambient-recommend.mjs?v=20261213f';
import {clampPan, clampDepth, spatialDistanceGain, spatialDriftPan, defaultSpatialForScene, WEATHER_SPATIAL_SLOTS, formatPanLabel, formatDepthLabel, normalizeSpatialTracks} from './ambient-spatial.mjs?v=20261213h';
import {MAX_AMBIENT_FAVORITES, normalizeFavoriteRecord, mergeFavoriteRecords, createAmbientFavoritesSync} from './ambient-favorites-sync.mjs?v=20261213i';

import {MODES} from './focus.mjs?v=20261229a';

// Only attenuate the accompanying layers. A quiet middle, smooth joins and no gain boost.
export function focusEnvelope(state, now = Date.now()) {
    const duration = state?.plan ? state.plan.steps?.[state.plan.index]?.minutes * 60 : MODES.focus;
    const remaining = (state?.endTime - now) / 1000;
    if (!state?.isRunning || state.mode !== 'focus' || !(duration > 0) || !(remaining > 0)) return null;
    const progress = Math.max(0, 1 - remaining / duration);
    const x = Math.min(1, progress / .16, (1 - progress) / .12);
    const depth = x * x * (3 - 2 * x);
    return {depth, stage: progress < .16 ? '入静 · 配乐渐远' : progress < .88 ? '沉浸 · 环境声为主' : '收尾 · 配乐渐近'};
}

export function attachMixer(host, main, playScene, companions = []) {
    if (!host) return null;
    const drift = host.querySelector('[data-drift]');
    const arc = host.querySelector('[data-focus-arc]');
    const arcNote = host.querySelector('[data-arc-note]');
    const weatherEl = host.querySelector('[data-weather]');
    const weatherNote = host.querySelector('[data-weather-note]');
    const weatherBar = host.querySelector('[data-weather-bar]');
    const weatherStageEl = host.querySelector('[data-weather-stage]');
    const weatherFillEl = host.querySelector('[data-weather-fill]');
    const weatherFastBtn = host.querySelector('[data-weather-fast]');
    const weatherNextBtn = host.querySelector('[data-weather-next]');
    const landscapeSub = host.querySelector('[data-landscape-sub]');
    const recommendNoteEl = host.querySelector('[data-recommend-note]');
    const recommendBtns = [...(host.querySelectorAll?.('[data-recommend]') || [])];
    const spatialEl = host.querySelector('[data-spatial]');
    const visualEl = host.querySelector('[data-visual]');
    const spatialPanel = host.querySelector('[data-spatial-panel]');
    const spatialResetBtn = host.querySelector('[data-spatial-reset]');
    const spatialRows = [...(host.querySelectorAll?.('[data-spatial-track]') || [])].map(row => ({
        pan: row.querySelector('[data-pan]'),
        panLabel: row.querySelector('[data-pan-label]'),
        depth: row.querySelector('[data-depth]'),
        depthLabel: row.querySelector('[data-depth-label]'),
    }));
    let stage = '';
    let weatherStage = '';
    let weatherProgress = 0;
    let weatherFast = false;
    let weatherOffsetSec = 0;
    let weatherStartMs = 0;
    let weatherProfileId = null;
    let sleepFactor = 1;
    let recommendedMode = '';
    let recommendNote = '';
    let spatialTracks = defaultSpatialForScene(main.current);
    const driftStartMs = Date.now();
    const weatherPlayers = new Map();
    let windNode = null;
    const melody = new Set(['warm-guitar','soft-violin','study-piano','temple-bell','wooden-fish']);
    const note = host.querySelector('[role=status]');
    const alpha = host.querySelector('[data-alpha]');
    const transport = host.querySelector('[data-mix-play]');
    let tone;
    function syncTone() {
        if (!alpha?.checked || main.state !== 'playing') {
            if (!tone) return;
            const {left, right, sum, gain, ctx} = tone;
            const now = ctx.currentTime;
            gain.gain.cancelScheduledValues(now);
            gain.gain.setTargetAtTime(0, now, .015);
            right.onended = () => {
                left.disconnect(); right.disconnect(); sum.disconnect(); gain.disconnect();
            };
            left.stop(now + .1); right.stop(now + .1);
            tone = null;
            return;
        }
        if (!tone) {
            const ctx = main.ensureContext();
            const left = ctx.createOscillator(), right = ctx.createOscillator();
            const sum = ctx.createChannelMerger(2), gain = ctx.createGain();
            left.frequency.value = 220;
            right.frequency.value = 230;
            left.connect(sum, 0, 0); right.connect(sum, 0, 1);
            sum.connect(gain); gain.connect(ctx.destination);
            gain.gain.value = 0;
            left.start(); right.start();
            tone = {left, right, sum, gain, ctx};
        }
        tone.gain.gain.setTargetAtTime(master * sleepFactor * .035, tone.ctx.currentTime, .08);
    }
    alpha?.addEventListener('change', () => { syncTone(); emitSnapshot(); });
    transport?.addEventListener('click', () => document.getElementById('ambient-master-play')?.click());
    let master = .4;
    let timer;
    let stored = {};
    const panels = new Set();
    const legacyKey = 'lanmao_mix_favorites_v1';
    const tombstoneSuffix = ':tombstones';
    const claimedKey = legacyKey + ':imported';
    let favoritesKey;
    let activeUserId = null;
    let accountEpoch = 0;
    let favoritesMutation = 0;
    let supabaseClient = null;
    let favoritesSyncStatus = 'signed-out';
    let activeSyncPromise = null;
    const favSync = createAmbientFavoritesSync({ getClient: () => supabaseClient });
    function tombstoneKeyFor(key = favoritesKey) {
        return key ? key + tombstoneSuffix : null;
    }
    function isValidFavoriteItem(f) {
        return typeof f?.name === 'string' &&
            AMBIENT_SOUNDS.some(s => s.id === f.main) && Array.isArray(f.tracks) && f.tracks.length === 2 &&
            f.tracks.every(t => t && (!t.id || AMBIENT_SOUNDS.some(s => s.id === t.id)) && Number.isFinite(t.level));
    }
    function favorites(key = favoritesKey) {
        try {
            if (!key) return [];
            const data = JSON.parse(localStorage.getItem(key));
            return Array.isArray(data) ? data.filter(f => !f?.deletedAt && isValidFavoriteItem(f)) : [];
        } catch { return []; }
    }
    function readTombstones(key = favoritesKey) {
        try {
            const tKey = tombstoneKeyFor(key);
            if (!tKey) return [];
            const data = JSON.parse(localStorage.getItem(tKey));
            return Array.isArray(data) ? data.map(item => normalizeFavoriteRecord(item)).filter(item => item && item.deletedAt != null) : [];
        } catch { return []; }
    }
    function writeFavoriteStores(key, activeList, tombstonesList) {
        if (!key) return;
        localStorage.setItem(key, JSON.stringify(activeList));
        const tKey = tombstoneKeyFor(key);
        if (tKey) {
            if (Array.isArray(tombstonesList) && tombstonesList.length > 0) {
                localStorage.setItem(tKey, JSON.stringify(tombstonesList));
            } else {
                localStorage.removeItem(tKey);
            }
        }
    }
    function favoritesSyncText() {
        if (!favoritesKey || !activeUserId) return '';
        if (favoritesSyncStatus === 'syncing') return '正在同步云端收藏…';
        if (favoritesSyncStatus === 'synced') return '云端收藏已同步';
        if (favoritesSyncStatus === 'schema-missing') return '仅保存本机（尚未执行收藏云同步数据库迁移）';
        if (favoritesSyncStatus === 'offline' || favoritesSyncStatus === 'partial') return '离线模式（已存本机，联网后自动合并）';
        if (favoritesSyncStatus === 'unavailable') return '当前仅启用本机收藏';
        return '已登录账号 · 支持多端云同步';
    }
    async function syncFavorites() {
        const key = favoritesKey;
        const userId = activeUserId;
        const epoch = accountEpoch;
        if (!key || !userId) {
            favoritesSyncStatus = 'signed-out';
            renderFavorites();
            return { status: 'signed-out', active: [], records: [], pushed: 0, pulled: 0 };
        }
        if (!supabaseClient || typeof supabaseClient.from !== 'function') {
            favoritesSyncStatus = 'unavailable';
            renderFavorites();
            return { status: 'unavailable', active: favorites(key), records: favorites(key), pushed: 0, pulled: 0 };
        }
        if (activeSyncPromise) return activeSyncPromise;
        favoritesSyncStatus = 'syncing';
        renderFavorites();
        const run = (async () => {
            const startMutation = favoritesMutation;
            const localRecords = [...favorites(key), ...readTombstones(key)];
            const res = await favSync.sync({ userId, localRecords });
            if (epoch !== accountEpoch || key !== favoritesKey) {
                return { status: 'stale', active: [], records: [], pushed: 0, pulled: 0 };
            }
            if (res.status === 'synced' || res.status === 'partial') {
                let nextActive = res.active;
                let nextTombstones = res.records.filter(r => r.deletedAt != null);
                if (favoritesMutation !== startMutation) {
                    const remerged = mergeFavoriteRecords(
                        [...favorites(key), ...readTombstones(key)],
                        res.records
                    );
                    nextActive = remerged.active;
                    nextTombstones = remerged.records.filter(r => r.deletedAt != null);
                }
                const validActive = nextActive.filter(isValidFavoriteItem);
                try { writeFavoriteStores(key, validActive, nextTombstones); } catch {}
            }
            favoritesSyncStatus = res.status === 'partial' ? 'offline' : res.status;
            renderFavorites();
            emitSnapshot();
            return res;
        })();
        activeSyncPromise = run;
        try {
            return await run;
        } finally {
            if (activeSyncPromise === run) activeSyncPromise = null;
        }
    }
    function renderFavorites() {
        for (const panel of panels) renderPanel(panel);
    }
    function renderPanel(panel) {
        const favoritesBox = panel.querySelector('[data-favorites]');
        const note = panel.querySelector('[role=status]');
        const saveButton = panel.querySelector('[data-save-mix]');
        const syncBar = panel.querySelector('[data-favorites-sync-bar]');
        const syncStatusEl = panel.querySelector('[data-favorites-sync-status]');
        const syncBtn = panel.querySelector('[data-favorites-sync]');
        favoritesBox.replaceChildren();
        saveButton.disabled = !favoritesKey;
        if (syncBar) syncBar.hidden = !favoritesKey || favoritesSyncStatus === 'unavailable';
        if (syncStatusEl) syncStatusEl.textContent = favoritesSyncText();
        if (syncBtn) syncBtn.disabled = !favoritesKey || favoritesSyncStatus === 'syncing' || favoritesSyncStatus === 'unavailable';
        if (!favoritesKey) return;
        const accountKey = favoritesKey;
        try {
            if (localStorage.getItem(legacyKey) && !localStorage.getItem(claimedKey)) {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = '将本机旧收藏导入当前账号';
                button.addEventListener('click', async () => {
                    function migrate() {
                        if (favoritesKey !== accountKey || localStorage.getItem(claimedKey)) return;
                        const list = favorites();
                        const stamp = Date.now();
                        for (const mix of favorites(legacyKey)) {
                            if (!list.some(item => item.name === mix.name)) {
                                list.push({ ...mix, updatedAt: mix.updatedAt || stamp });
                            }
                        }
                        favoritesMutation++;
                        localStorage.setItem(accountKey, JSON.stringify(list));
                        localStorage.setItem(claimedKey, accountKey);
                        note.textContent = '已导入旧收藏，同名收藏保留当前版本。';
                    }
                    try {
                        if (navigator.locks) await navigator.locks.request(claimedKey, migrate);
                        else migrate();
                        renderFavorites();
                        void syncFavorites();
                    } catch { note.textContent = '导入未完成，请重试。'; }
                });
                favoritesBox.append(button);
            }
        } catch {}
        for (const f of favorites()) {
            const row = document.createElement('div');
            const play = document.createElement('button');
            play.type = 'button'; play.textContent = '▷ ' + f.name;
            play.addEventListener('click', () => {
                if (accountKey !== favoritesKey) return;
                tracks.forEach((t,i) => { t.select.value=f.tracks[i].id; t.level.value=f.tracks[i].level; });
                if (arc) arc.checked = f.focusArc === true;
                if (drift) drift.checked = f.drift !== false;
                if (alpha) alpha.checked = Boolean(f.alpha);
                if (weatherEl) weatherEl.checked = f.weather === true;
                if (spatialEl) spatialEl.checked = f.spatial === true;
                if (visualEl && typeof f.visual === 'boolean') visualEl.checked = f.visual;
                if (Array.isArray(f.spatialTracks) && f.spatialTracks.length === 2) {
                    spatialTracks = normalizeSpatialTracks(f.spatialTracks, defaultSpatialForScene(f.main));
                } else {
                    spatialTracks = defaultSpatialForScene(f.main);
                }
                playScene(f.main); save(); emitSnapshot();
            });
            const remove = document.createElement('button');
            remove.type='button'; remove.textContent='移除'; remove.setAttribute('aria-label','移除收藏 '+f.name);
            remove.addEventListener('click', () => {
                if (accountKey !== favoritesKey) return;
                const uid = activeUserId;
                const epoch = accountEpoch;
                const hasCloud = Boolean(uid && supabaseClient && typeof supabaseClient.from === 'function');
                const stamp = Date.now();
                const tombstone = {
                    name: f.name,
                    main: f.main,
                    tracks: f.tracks,
                    updatedAt: stamp,
                    deletedAt: stamp
                };
                try {
                    favoritesMutation++;
                    const nextActive = favorites(accountKey).filter(item => item.name !== f.name);
                    const nextTombstones = hasCloud
                        ? [...readTombstones(accountKey).filter(item => item.name !== f.name), tombstone]
                        : readTombstones(accountKey).filter(item => item.name !== f.name);
                    writeFavoriteStores(accountKey, nextActive, nextTombstones);
                    renderFavorites();
                    if (hasCloud) {
                        void favSync.pushRecord({ userId: uid, record: tombstone }).then(res => {
                            if (accountEpoch !== epoch || favoritesKey !== accountKey) return;
                            if (res.status === 'synced') favoritesSyncStatus = 'synced';
                            else if (res.status === 'schema-missing') favoritesSyncStatus = 'schema-missing';
                            else if (res.status === 'offline' || res.status === 'error') favoritesSyncStatus = 'offline';
                            renderFavorites();
                            emitSnapshot();
                        });
                    }
                } catch { note.textContent='收藏未能移除。'; }
            });
            row.append(play,remove); favoritesBox.append(row);
        }
    }
    try { stored = JSON.parse(localStorage.getItem('lanmao_mix_v1')) || {}; } catch {}
    if (drift) drift.checked = stored.drift !== false;
    if (arc) arc.checked = stored.focusArc === true;
    if (weatherEl) weatherEl.checked = stored.weather === true;
    if (spatialEl) spatialEl.checked = stored.spatial === true;
    if (visualEl) {
        let reduced = false;
        try { reduced = Boolean(window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches); } catch {}
        visualEl.checked = typeof stored.visual === 'boolean' ? stored.visual : !reduced;
    }
    spatialTracks = normalizeSpatialTracks(stored.spatialTracks, defaultSpatialForScene(main.current));
    const tracks = [...host.querySelectorAll('.mix-track')].map((row, index) => {
        const select = row.querySelector('select');
        const level = row.querySelector('input');
        for (const sound of AMBIENT_SOUNDS) select.add(new Option(sound.title, sound.id));
        select.value = companions.length ? '' : stored.tracks?.[index]?.id || '';
        if (!select.value) select.value = '';
        const saved = stored.tracks?.[index]?.level;
        if (Number.isFinite(saved)) level.value = String(saved);
        const player = companions[index] || new AmbientPlayer({createContext: () => main.ensureContext()});
        player.onState = ({state}) => {
            if (state === 'error') {
                for (const panel of panels) panel.querySelector('[role=status]').textContent =
                    (select.selectedOptions[0]?.text || '伴奏') + '未能加载，请重新选择。';
            }
        };
        return {select, level, player, readout: row.querySelector('[data-level]')};
    });
    function save() {
        try {
            localStorage.setItem('lanmao_mix_v1', JSON.stringify({
                drift: Boolean(drift?.checked),
                focusArc: Boolean(arc?.checked),
                weather: Boolean(weatherEl?.checked),
                spatial: Boolean(spatialEl?.checked),
                visual: visualEl ? Boolean(visualEl.checked) : true,
                spatialTracks: spatialTracks.map(s => ({pan: clampPan(s.pan), depth: clampDepth(s.depth)})),
                tracks: tracks.map(t => ({id:t.select.value, level:Number(t.level.value)})),
            }));
        } catch {}
    }
    function weatherElapsedSec() {
        return weatherStartMs > 0
            ? weatherOffsetSec + Math.max(0, (Date.now() - weatherStartMs) / 1000)
            : weatherOffsetSec;
    }
    function freezeWeatherClock() {
        if (weatherStartMs > 0) {
            weatherOffsetSec = weatherElapsedSec();
            weatherStartMs = 0;
        }
    }
    function stopWeatherExtras(dispose = false) {
        for (const [, wp] of weatherPlayers) {
            try {
                if (dispose) wp.dispose();
                else wp.pause();
            } catch {}
        }
        if (dispose) weatherPlayers.clear();
        if (windNode) {
            windNode.stop();
            windNode = null;
        }
    }
    function trimWeatherPlayers(activeIds) {
        if (weatherPlayers.size <= 3) return;
        for (const [id, wp] of [...weatherPlayers]) {
            if (weatherPlayers.size <= 3) break;
            if (!activeIds.has(id) && wp.state === 'paused') {
                try { wp.dispose(); } catch {}
                weatherPlayers.delete(id);
            }
        }
    }
    function activeSceneId() {
        for (const [id, layers] of Object.entries(scenes)) {
            if (id === main.current && layers.every(([sound, volume], i) =>
                tracks[i].select.value === sound && Number(tracks[i].level.value) === volume)) {
                return id;
            }
        }
        return null;
    }
    function updateSceneSelection() {
        host.querySelector('[data-main-title]').textContent = main.current === LOCAL_AMBIENT_ID
            ? (main.localName || '本地音频')
            : (AMBIENT_SOUNDS.find(s=>s.id===main.current)?.title || '自定义声景');
        const matched = activeSceneId();
        for (const button of host.querySelectorAll('[data-scene]')) {
            const id = button.dataset.scene;
            const matches = id === matched;
            button.setAttribute('aria-pressed', String(matches));
            if (matches) host.querySelector('[data-main-title]').textContent = button.querySelector('strong').textContent;
        }
    }
    function currentRecommendMode() {
        if (!recommendedMode) return '';
        const rec = recommendSoundscape(recommendedMode);
        const cur = {
            id: main.current,
            mix: {
                weather: Boolean(weatherEl?.checked),
                focusArc: Boolean(arc?.checked),
                tracks: tracks.map(t => ({id: t.select.value, level: Number(t.level.value)})),
            },
        };
        return recommendationMatchesSnapshot(rec, cur) ? recommendedMode : '';
    }
    function syncRecommendUI() {
        const matched = currentRecommendMode();
        if (!matched && recommendedMode) {
            recommendedMode = '';
            recommendNote = '';
        }
        for (const btn of recommendBtns) {
            btn.setAttribute('aria-pressed', String(btn.dataset.recommend === matched));
        }
        if (recommendNoteEl) {
            recommendNoteEl.textContent = recommendNote || '按学习场景与当前时段组合，随时可微调';
        }
    }
    function syncSpatialUI() {
        const spatialOn = Boolean(spatialEl?.checked);
        if (spatialPanel) spatialPanel.hidden = !spatialOn;
        spatialRows.forEach((row, idx) => {
            const slot = spatialTracks[idx] || {pan: 0, depth: 0.35};
            const panPct = Math.round(clampPan(slot.pan) * 100);
            const depthPct = Math.round(clampDepth(slot.depth) * 100);
            if (row.pan && Number(row.pan.value) !== panPct) row.pan.value = String(panPct);
            if (row.panLabel) row.panLabel.textContent = formatPanLabel(slot.pan);
            if (row.depth && Number(row.depth.value) !== depthPct) row.depth.value = String(depthPct);
            if (row.depthLabel) row.depthLabel.textContent = formatDepthLabel(slot.depth);
        });
    }
    function applySpatialPositions(vary = false, smooth = false, elapsedDrift = 0, tc = .18) {
        const spatialOn = Boolean(spatialEl?.checked);
        const effTc = smooth ? tc : .08;
        if (!spatialOn) {
            main.setSpatial?.(0, 0, effTc);
            for (const t of tracks) t.player.setSpatial?.(0, 0, effTc);
            for (const [, wp] of weatherPlayers) wp.setSpatial?.(0, 0, effTc);
            return;
        }
        main.setSpatial?.(0, .08, effTc);
        tracks.forEach((t, idx) => {
            const slot = spatialTracks[idx] || {pan: 0, depth: .35};
            const pan = vary ? spatialDriftPan(slot.pan, idx, elapsedDrift) : clampPan(slot.pan);
            t.player.setSpatial?.(pan, clampDepth(slot.depth), effTc);
        });
        let wIdx = 0;
        for (const [, wp] of weatherPlayers) {
            const slot = WEATHER_SPATIAL_SLOTS[wIdx % WEATHER_SPATIAL_SLOTS.length];
            const pan = vary ? spatialDriftPan(slot.pan, tracks.length + wIdx, elapsedDrift) : slot.pan;
            wp.setSpatial?.(pan, slot.depth, effTc);
            wIdx++;
        }
    }
    function emitSnapshot() {
        if (typeof main.onMixChange === 'function') main.onMixChange(getSnapshot());
    }
    function getSnapshot() {
        return {
            sceneId: activeSceneId(),
            mainTitle: host.querySelector('[data-main-title]')?.textContent || '',
            tracks: tracks.map(t => ({ id: t.select.value, level: Number(t.level.value) })),
            drift: Boolean(drift?.checked),
            alpha: Boolean(alpha?.checked),
            focusArc: Boolean(arc?.checked),
            stage,
            weather: Boolean(weatherEl?.checked),
            weatherFast: Boolean(weatherFast),
            weatherStage,
            weatherProgress,
            spatial: Boolean(spatialEl?.checked),
            visual: visualEl ? Boolean(visualEl.checked) : true,
            spatialTracks: spatialTracks.map(s => ({pan: clampPan(s.pan), depth: clampDepth(s.depth)})),
            recommendMode: currentRecommendMode(),
            recommendNote,
            favoritesSyncStatus,
        };
    }
    function applyPreset(preset, playAfter = true) {
        const mainId = typeof preset?.main === 'string'
            ? preset.main
            : (typeof preset?.sceneId === 'string' ? preset.sceneId : '');
        if (!mainId || mainId === LOCAL_AMBIENT_ID || !AMBIENT_SOUNDS.some(s => s.id === mainId)) {
            return false;
        }
        if (Array.isArray(preset.tracks) && preset.tracks.length === 2) {
            const seen = new Set([mainId]);
            preset.tracks.forEach((item, i) => {
                const row = tracks[i];
                if (!row) return;
                const id = typeof item?.id === 'string' && !seen.has(item.id) && AMBIENT_SOUNDS.some(s => s.id === item.id) ? item.id : '';
                if (id) seen.add(id);
                row.select.value = id;
                const lvl = Number(item?.level);
                if (Number.isFinite(lvl)) row.level.value = String(Math.max(0, Math.min(100, Math.round(lvl))));
                else if (!id) row.level.value = '0';
            });
        } else if (Object.hasOwn(scenes, mainId)) {
            scenes[mainId].forEach(([sound, volume], i) => {
                tracks[i].select.value = sound;
                tracks[i].level.value = String(volume);
            });
        } else {
            tracks.forEach(row => {
                row.select.value = '';
            });
        }
        if (typeof preset.drift === 'boolean' && drift) drift.checked = preset.drift;
        if (typeof preset.focusArc === 'boolean' && arc) arc.checked = preset.focusArc;
        if (typeof preset.weather === 'boolean' && weatherEl) weatherEl.checked = preset.weather;
        if (typeof preset.alpha === 'boolean' && alpha) alpha.checked = preset.alpha;
        if (typeof preset.spatial === 'boolean' && spatialEl) spatialEl.checked = preset.spatial;
        if (typeof preset.visual === 'boolean' && visualEl) visualEl.checked = preset.visual;
        if (Array.isArray(preset.spatialTracks) && preset.spatialTracks.length === 2) {
            spatialTracks = normalizeSpatialTracks(preset.spatialTracks, defaultSpatialForScene(mainId));
        } else {
            spatialTracks = defaultSpatialForScene(mainId);
        }
        if (note) note.textContent = '';
        if (playAfter) {
            playScene(mainId);
        } else {
            main.current = mainId;
            sync();
        }
        syncSpatialUI();
        save();
        emitSnapshot();
        return true;
    }
    function applyRecommendation(mode, playAfter = true) {
        const rec = recommendSoundscape(mode);
        recommendedMode = rec.mode;
        recommendNote = `${rec.title} · ${rec.reason}`;
        applyPreset(rec, playAfter);
        syncRecommendUI();
        emitSnapshot();
        return rec;
    }
    function applyScene(id, playAfter = true) {
        if (!Object.hasOwn(scenes, id)) return false;
        scenes[id].forEach(([sound, volume], i) => {
            tracks[i].select.value = sound;
            tracks[i].level.value = String(volume);
        });
        spatialTracks = defaultSpatialForScene(id);
        if (note) note.textContent = '';
        if (playAfter) {
            playScene(id);
        } else {
            main.current = id;
            sync();
        }
        syncSpatialUI();
        save();
        emitSnapshot();
        return true;
    }
    function applyPlayerGain(player, volume, vary, smooth, tc = 3) {
        if ((vary || smooth) && player.gain) {
            const now = player.context.currentTime;
            player.gain.gain.setTargetAtTime(volume, now, tc);
            player.volume = volume;
        } else {
            player.setVolume(volume);
        }
    }
    function syncWeatherUI(weatherEnabled, profileId) {
        if (weatherNote) {
            weatherNote.textContent = weatherEnabled
                ? (profileId ? (weatherFast && main.state === 'playing' ? `${weatherStage}（缩时试听）` : weatherStage) : '仅对内置声景生效')
                : '雨势、风声与鸟鸣随时间自然演变';
        }
        const showBar = Boolean(weatherEnabled && profileId);
        if (weatherBar) weatherBar.hidden = !showBar;
        if (weatherStageEl) weatherStageEl.textContent = showBar ? weatherStage : '';
        if (weatherFillEl?.style) weatherFillEl.style.width = `${Math.round(weatherProgress * 100)}%`;
        if (weatherFastBtn) {
            weatherFastBtn.setAttribute('aria-pressed', String(weatherFast));
            weatherFastBtn.textContent = weatherFast ? '缩时试听中 (60s)' : '缩时试听 60s';
        }
        if (landscapeSub) {
            landscapeSub.hidden = !showBar;
            landscapeSub.textContent = showBar ? weatherStage : '';
        }
    }
    function balance(vary = false, smooth = false, tcOverride = null) {
        let envelope;
        if (arc?.checked && main.state === 'playing') {
            try { envelope = focusEnvelope(window.top.__lanmaoFocusHost?.getSnapshot()?.state); } catch {}
        }
        const nextStage = envelope?.stage || (arc?.checked ? '播放声音并开始专注后生效' : '专注时配乐渐远，结束前慢慢回归');
        const arcChanged = stage !== nextStage;
        if (arcChanged && arcNote) arcNote.textContent = stage = nextStage;
        else if (arcChanged) stage = nextStage;

        for (const t of tracks) t.readout.textContent = t.select.value ? t.level.value + '%' : '—';

        const weatherEnabled = Boolean(weatherEl?.checked);
        const profileId = weatherEnabled ? weatherProfileFor(main.current) : null;
        if (profileId !== weatherProfileId) {
            weatherProfileId = profileId;
            weatherOffsetSec = 0;
            weatherStartMs = main.state === 'playing' && profileId ? Date.now() : 0;
        }

        const prevWeatherStage = weatherStage;
        const prevWeatherProgress = weatherProgress;
        const elapsedDrift = (Date.now() - driftStartMs) / 1000;

        if (profileId && main.state === 'playing') {
            if (weatherStartMs === 0) weatherStartMs = Date.now();
            const w = weatherEnvelope(profileId, weatherElapsedSec(), {fast: weatherFast});
            weatherStage = w.label;
            weatherProgress = w.progress;

            const usedByUser = new Set([main.current, ...tracks.map(t => t.select.value).filter(Boolean)]);
            const mainWeight = Object.hasOwn(w.stems, main.current) ? Math.max(0.08, w.stems[main.current]) : 1;
            const trackWeights = tracks.map(t => {
                const id = t.select.value;
                if (!id) return 0;
                const base = Number(t.level.value) / 100;
                return Object.hasOwn(w.stems, id) ? base * Math.max(0.06, w.stems[id]) : base;
            });

            const activeWeatherIds = new Set();
            const extraEntries = [];
            for (const [id, stemWeight] of Object.entries(w.stems)) {
                if (usedByUser.has(id)) continue;
                if (stemWeight > 0.005) {
                    activeWeatherIds.add(id);
                    let wp = weatherPlayers.get(id);
                    if (!wp) {
                        wp = new AmbientPlayer({createContext: () => main.ensureContext()});
                        wp.setVolume(0);
                        weatherPlayers.set(id, wp);
                    }
                    if (wp.state === 'paused') {
                        wp.setVolume(0);
                        wp.play(id);
                    }
                    extraEntries.push([id, wp, stemWeight]);
                } else if (weatherPlayers.has(id)) {
                    const wp = weatherPlayers.get(id);
                    if (wp.gain) applyPlayerGain(wp, 0, false, true, tcOverride ?? (weatherFast ? 0.5 : 1.5));
                    if (['playing', 'loading'].includes(wp.state)) wp.pause();
                }
            }
            for (const [id, wp] of weatherPlayers) {
                if (!Object.hasOwn(w.stems, id) || usedByUser.has(id)) {
                    if (['playing', 'loading'].includes(wp.state)) wp.pause();
                }
            }
            trimWeatherPlayers(activeWeatherIds);

            const extraSum = extraEntries.reduce((acc, [, , wVal]) => acc + wVal, 0);
            const trackSum = trackWeights.reduce((a, b) => a + b, 0);
            const sum = Math.max(1, mainWeight + trackSum + extraSum);
            const tc = tcOverride ?? (weatherFast ? 0.7 : 2.5);

            const spatialOn = Boolean(spatialEl?.checked);
            const applyWeatherLayer = (player, weight, isMain, idx, distGain = 1) => {
                const factor = vary ? driftFactor(idx, elapsedDrift) : 1;
                const depth = isMain ? 0 : (envelope?.depth || 0);
                const volume = master * weight / sum * distGain * factor * sleepFactor * (1 - depth * (melody.has(player.current) ? .72 : .25));
                applyPlayerGain(player, volume, vary, smooth, tc);
            };

            applyWeatherLayer(main, mainWeight, true, 0, 1);
            tracks.forEach((t, i) => applyWeatherLayer(t.player, trackWeights[i], false, i + 1, spatialOn ? spatialDistanceGain(spatialTracks[i]?.depth ?? .35) : 1));
            extraEntries.forEach(([, wp, stemWeight], idx) => applyWeatherLayer(wp, stemWeight, false, tracks.length + 1 + idx, spatialOn ? spatialDistanceGain(WEATHER_SPATIAL_SLOTS[idx % WEATHER_SPATIAL_SLOTS.length].depth) : 1));
            applySpatialPositions(vary, smooth, elapsedDrift, tcOverride ?? (weatherFast ? .5 : 1.5));

            if (w.wind > 0.02) {
                if (!windNode) windNode = createWindGustNode(main.ensureContext());
                windNode?.update(w.wind, master * sleepFactor, tcOverride ?? (weatherFast ? 0.6 : 1.8));
            } else {
                windNode?.update(0, master * sleepFactor, tcOverride ?? (weatherFast ? 0.5 : 1.5));
            }
        } else {
            freezeWeatherClock();
            stopWeatherExtras(false);
            if (weatherEnabled && main.current === LOCAL_AMBIENT_ID) {
                weatherStage = '仅对内置声景生效';
                weatherProgress = 0;
            } else if (weatherEnabled && profileId) {
                const preview = weatherEnvelope(profileId, weatherElapsedSec(), {fast: weatherFast});
                weatherStage = weatherElapsedSec() > 0
                    ? `${preview.label} · 已暂停`
                    : `${WEATHER_PROFILES[profileId]?.title || '动态天气'} · 播放后开始演变`;
                weatherProgress = preview?.progress || 0;
            } else {
                weatherStage = '';
                weatherProgress = 0;
            }

            const spatialOn = Boolean(spatialEl?.checked);
            const weights = tracks.map(t => t.select.value ? Number(t.level.value) / 100 : 0);
            const sum = 1 + weights.reduce((a,b) => a+b, 0);
            const apply = (player, weight, idx, distGain = 1) => {
                const factor = vary ? driftFactor(idx, elapsedDrift) : 1;
                const depth = player === main ? 0 : (envelope?.depth || 0);
                const volume = master * weight / sum * distGain * factor * sleepFactor * (1 - depth * (melody.has(player.current) ? .72 : .25));
                applyPlayerGain(player, volume, vary, smooth, tcOverride ?? 3);
            };
            apply(main, 1, 0, 1);
            tracks.forEach((t,i) => apply(t.player, weights[i], i + 1, spatialOn ? spatialDistanceGain(spatialTracks[i]?.depth ?? .35) : 1));
            applySpatialPositions(vary, smooth, elapsedDrift, tcOverride ?? 1.2);
        }

        syncWeatherUI(weatherEnabled, profileId);
        syncSpatialUI();
        const weatherChanged = weatherStage !== prevWeatherStage || Math.abs(weatherProgress - prevWeatherProgress) >= 0.005;
        if (arcChanged || weatherChanged) emitSnapshot();
    }
    function sync() {
        clearInterval(timer);
        const playing = main.state === 'playing';
        if (transport) {
            transport.textContent = playing ? '暂停' : main.state === 'loading' ? '取消加载' : '播放';
            transport.setAttribute('aria-label', transport.textContent + '声景');
        }
        syncTone();
        host.querySelector('[data-main-title]').textContent = main.current === LOCAL_AMBIENT_ID
            ? (main.localName || '本地音频')
            : (AMBIENT_SOUNDS.find(sound => sound.id === main.current)?.title || '');
        host.dataset.tone = main.current;
        const used = new Set([main.current]);
        for (const {select, player, level} of tracks) {
            if (used.has(select.value)) select.value = '';
            if (select.value) used.add(select.value);
            level.disabled = !select.value;
            if (playing && select.value) {
                if (player.current !== select.value || !['playing','loading'].includes(player.state)) player.play(select.value);
            } else player.pause();
        }
        for (const t of tracks) for (const option of t.select.options)
            option.disabled = Boolean(option.value && used.has(option.value) && option.value !== t.select.value);
        if (playing && weatherEl?.checked) {
            for (const [id, wp] of [...weatherPlayers]) {
                if (wp.state === 'error') {
                    try { wp.dispose(); } catch {}
                    weatherPlayers.delete(id);
                }
            }
        }
        balance();
        updateSceneSelection();
        syncRecommendUI();
        syncSpatialUI();
        if (playing && (drift?.checked || arc?.checked || weatherEl?.checked || spatialEl?.checked)) {
            const intervalMs = weatherEl?.checked ? (weatherFast ? 1000 : 3000) : 4000;
            timer = setInterval(() => balance(Boolean(drift?.checked), true), intervalMs);
        }
    }
    for (const t of tracks) {
        t.select.addEventListener('change', () => { if (note) note.textContent = ''; sync(); save(); emitSnapshot(); });
        t.level.addEventListener('input', () => { balance(); updateSceneSelection(); syncRecommendUI(); save(); emitSnapshot(); });
    }
    for (const button of host.querySelectorAll('[data-scene]')) {
        button.addEventListener('click', () => {
            applyScene(button.dataset.scene, true);
        });
    }
    for (const button of recommendBtns) {
        button.addEventListener('click', () => {
            applyRecommendation(button.dataset.recommend, true);
        });
    }
    function bindFavorites(panel) {
        const nameInput = panel.querySelector('[data-mix-name]');
        const saveButton = panel.querySelector('[data-save-mix]');
        const syncBtn = panel.querySelector('[data-favorites-sync]');
        const note = panel.querySelector('[role=status]');
        const triggerSync = () => { void syncFavorites(); };
        function saveFavorite() {
            if (!favoritesKey) return;
            if (main.current === LOCAL_AMBIENT_ID) {
                note.textContent = '本地和云端音频不能保存为声景收藏。';
                return;
            }
            const name=nameInput.value.trim();
            if (!name) { nameInput.focus(); note.textContent='请输入收藏名称。'; return; }
            if (name.length > 32) { nameInput.focus(); note.textContent='收藏名称请控制在 32 个字符以内。'; return; }
            const list=favorites();
            if (list.some(f=>f.name===name)) { note.textContent='已有同名收藏，请换一个名字。'; return; }
            if (list.length >= MAX_AMBIENT_FAVORITES) { note.textContent='收藏数量已达上限（50 个）。'; return; }
            const {alpha, drift, focusArc, weather, spatial, visual, spatialTracks: snapSpatialTracks, tracks} = getSnapshot();
            const record = normalizeFavoriteRecord({
                name, main:main.current, alpha, drift, focusArc, weather, spatial, visual,
                spatialTracks: snapSpatialTracks, tracks, updatedAt: Date.now()
            });
            if (!record) { note.textContent='收藏配置无效，请重试。'; return; }
            list.push(record);
            const accountKey = favoritesKey;
            const uid = activeUserId;
            const epoch = accountEpoch;
            const hasCloud = Boolean(uid && supabaseClient && typeof supabaseClient.from === 'function');
            try {
                favoritesMutation++;
                const nextTombstones = readTombstones(accountKey).filter(item => item.name !== name);
                writeFavoriteStores(accountKey, list, nextTombstones);
                renderFavorites();
                nameInput.value='';
                const pendingText = hasCloud ? '已保存到收藏，正在同步云端。' : '已保存到当前账号的本机收藏。';
                note.textContent = pendingText;
                if (hasCloud) {
                    void favSync.pushRecord({ userId: uid, record }).then(res => {
                        if (accountEpoch !== epoch || favoritesKey !== accountKey) return;
                        if (res.status === 'synced') {
                            favoritesSyncStatus = 'synced';
                            if (note.textContent === pendingText) note.textContent = '已保存并同步到云端收藏。';
                        } else if (res.status === 'schema-missing') {
                            favoritesSyncStatus = 'schema-missing';
                            if (note.textContent === pendingText) note.textContent = '已保存到本机收藏（尚未执行云同步数据库迁移）。';
                        } else if (res.status === 'offline' || res.status === 'error') {
                            favoritesSyncStatus = 'offline';
                            if (note.textContent === pendingText) note.textContent = '已保存到本机，联网后自动同步。';
                        }
                        renderFavorites();
                        emitSnapshot();
                    });
                }
            }
            catch { note.textContent='未能保存收藏，请检查本机存储。'; }
        }
        panels.add(panel);
        saveButton.addEventListener('click', saveFavorite);
        syncBtn?.addEventListener('click', triggerSync);
        renderPanel(panel);
        return () => {
            panels.delete(panel);
            saveButton.removeEventListener('click', saveFavorite);
            syncBtn?.removeEventListener('click', triggerSync);
        };
    }
    if (host.isConnected) bindFavorites(host);
    function setAccount(session) {
        const uid = session?.user?.id || null;
        const key = uid ? legacyKey + ':user:' + uid : null;
        if (key === favoritesKey) return;
        accountEpoch++;
        activeUserId = uid;
        favoritesKey = key;
        activeSyncPromise = null;
        favoritesSyncStatus = uid
            ? (supabaseClient && typeof supabaseClient.from === 'function' ? 'syncing' : 'unavailable')
            : 'signed-out';
        for (const panel of panels) {
            panel.querySelector('[data-mix-name]').value = '';
            panel.querySelector('[role=status]').textContent = '';
        }
        renderFavorites();
        emitSnapshot();
        if (uid && supabaseClient && typeof supabaseClient.from === 'function') {
            void syncFavorites();
        }
    }
    getSupabase().then(async client => {
        supabaseClient = client || null;
        let changed = false;
        client.auth.onAuthStateChange((_event, session) => { changed = true; setAccount(session); });
        const {data} = await getCachedSession({client});
        if (!changed) setAccount(data?.session);
    }).catch(() => { supabaseClient = null; setAccount(null); });
    window.addEventListener('storage', event => {
        if (!event.key || event.key === favoritesKey || event.key === tombstoneKeyFor(favoritesKey) || event.key === claimedKey) renderFavorites();
    });
    window.addEventListener('online', () => {
        if (activeUserId && supabaseClient && typeof supabaseClient.from === 'function') {
            void syncFavorites();
        }
    });
    function advanceWeatherStage() {
        const pid = weatherProfileFor(main.current);
        if (!pid) return null;
        weatherOffsetSec = nextWeatherStageOffset(pid, weatherElapsedSec(), {fast: weatherFast});
        weatherStartMs = main.state === 'playing' ? Date.now() : 0;
        if (weatherEl && !weatherEl.checked) {
            weatherEl.checked = true;
            save();
        }
        if (main.state === 'playing') {
            sync();
        } else {
            balance(false, false);
        }
        emitSnapshot();
        return weatherStage;
    }
    function setWeatherFastMode(nextFast) {
        const target = Boolean(nextFast);
        if (target === weatherFast) return;
        const curProg = weatherProfileId
            ? (weatherEnvelope(weatherProfileId, weatherElapsedSec(), {fast: weatherFast})?.progress ?? weatherProgress)
            : 0;
        weatherFast = target;
        weatherOffsetSec = curProg * (weatherFast ? WEATHER_FAST_CYCLE_SEC : WEATHER_NORMAL_CYCLE_SEC);
        weatherStartMs = main.state === 'playing' && weatherProfileId ? Date.now() : 0;
    }
    function setTrackSpatial(index, pan, depth) {
        if (!spatialTracks[index]) return;
        spatialTracks[index] = {
            pan: pan === undefined ? spatialTracks[index].pan : clampPan(pan),
            depth: depth === undefined ? spatialTracks[index].depth : clampDepth(depth),
        };
        balance(Boolean(drift?.checked), false, .12);
        syncSpatialUI();
        save();
        emitSnapshot();
    }
    function resetSpatial() {
        spatialTracks = defaultSpatialForScene(main.current);
        balance(Boolean(drift?.checked), false, .18);
        syncSpatialUI();
        save();
        emitSnapshot();
    }
    drift?.addEventListener('change', () => { sync(); save(); emitSnapshot(); });
    arc?.addEventListener('change', () => { sync(); save(); emitSnapshot(); });
    weatherEl?.addEventListener('change', () => { sync(); save(); emitSnapshot(); });
    spatialEl?.addEventListener('change', () => { sync(); save(); emitSnapshot(); });
    visualEl?.addEventListener('change', () => { save(); emitSnapshot(); });
    spatialResetBtn?.addEventListener('click', () => resetSpatial());
    spatialRows.forEach((row, index) => {
        row.pan?.addEventListener('input', () => setTrackSpatial(index, Number(row.pan.value) / 100, undefined));
        row.depth?.addEventListener('input', () => setTrackSpatial(index, undefined, Number(row.depth.value) / 100));
    });
    weatherFastBtn?.addEventListener('click', () => {
        setWeatherFastMode(!weatherFast);
        sync();
        emitSnapshot();
    });
    weatherNextBtn?.addEventListener('click', () => advanceWeatherStage());
    window.addEventListener('lanmao-focus-state', () => {
        if (arc?.checked && main.state === 'playing') balance(false, true);
    });
    return {
        bindFavorites,
        sync,
        setVolume(value) { master=value; balance(); syncTone(); },
        applyScene,
        applyPreset,
        applyRecommendation,
        getSnapshot,
        setTrack(index, id, level) {
            const row = tracks[index];
            if (!row) return;
            if (typeof id === 'string') row.select.value = id;
            if (Number.isFinite(level)) row.level.value = String(Math.max(0, Math.min(100, Math.round(level))));
            if (note) note.textContent = '';
            sync();
            save();
            emitSnapshot();
        },
        setOptions({drift: nextDrift, alpha: nextAlpha, focusArc, weather, weatherFast: nextFast, spatial, visual} = {}) {
            if (typeof focusArc === 'boolean' && arc) arc.checked = focusArc;
            if (typeof nextDrift === 'boolean' && drift) drift.checked = nextDrift;
            if (typeof nextAlpha === 'boolean' && alpha) alpha.checked = nextAlpha;
            if (typeof weather === 'boolean' && weatherEl) weatherEl.checked = weather;
            if (typeof nextFast === 'boolean') setWeatherFastMode(nextFast);
            if (typeof spatial === 'boolean' && spatialEl) spatialEl.checked = spatial;
            if (typeof visual === 'boolean' && visualEl) visualEl.checked = visual;
            sync();
            save();
            emitSnapshot();
        },
        setTrackSpatial,
        resetSpatial,
        syncFavorites,
        advanceWeatherStage,
        setSleepFactor(factor) {
            sleepFactor = Math.max(0, Math.min(1, Number(factor) || 0));
            balance(false, true, 0.45);
            syncTone();
        },
        dispose() {
            clearInterval(timer);
            for (const t of tracks) t.player.dispose();
            stopWeatherExtras(true);
            if (tone) {
                try { tone.left.stop(); tone.right.stop(); } catch {}
                try { tone.left.disconnect(); tone.right.disconnect(); tone.sum.disconnect(); tone.gain.disconnect(); } catch {}
                tone = null;
            }
        },
    };
}
