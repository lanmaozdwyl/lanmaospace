import {sceneLayers as scenes} from './ambient-scenes.mjs?v=20261209c';
import {getCachedSession, getSupabase} from './supabase-client.js';
import {AMBIENT_SOUNDS, AmbientPlayer, LOCAL_AMBIENT_ID} from './ambient.mjs?v=20261209c';

import {MODES} from './focus.mjs?v=20261202';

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
    let stage = '';
    const melody = new Set(['warm-guitar','soft-violin','study-piano','temple-bell','wooden-fish']);
    const note = host.querySelector('[role=status]');
    const alpha = host.querySelector('[data-alpha]');
    const transport = host.querySelector('[data-mix-play]');
    let tone;
    function syncTone() {
        if (!alpha.checked || main.state !== 'playing') {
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
        tone.gain.gain.setTargetAtTime(master * .035, tone.ctx.currentTime, .08);
    }
    alpha.addEventListener('change', () => { syncTone(); emitSnapshot(); });
    transport.addEventListener('click', () => document.getElementById('ambient-master-play').click());
    let master = .4;
    let timer;
    let stored = {};
    const panels = new Set();
    const legacyKey = 'lanmao_mix_favorites_v1';
    const claimedKey = legacyKey + ':imported';
    let favoritesKey;
    function favorites(key = favoritesKey) {
        try {
            if (!key) return [];
            const data = JSON.parse(localStorage.getItem(key));
            return Array.isArray(data) ? data.filter(f => typeof f?.name === 'string' &&
                AMBIENT_SOUNDS.some(s => s.id === f.main) && Array.isArray(f.tracks) && f.tracks.length === 2 &&
                f.tracks.every(t => t && (!t.id || AMBIENT_SOUNDS.some(s => s.id === t.id)) && Number.isFinite(t.level))) : [];
        } catch { return []; }
    }
    function renderFavorites() {
        for (const panel of panels) renderPanel(panel);
    }
    function renderPanel(panel) {
        const favoritesBox = panel.querySelector('[data-favorites]');
        const note = panel.querySelector('[role=status]');
        const saveButton = panel.querySelector('[data-save-mix]');
        favoritesBox.replaceChildren();
        saveButton.disabled = !favoritesKey;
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
                        for (const mix of favorites(legacyKey)) {
                            if (!list.some(item => item.name === mix.name)) list.push(mix);
                        }
                        localStorage.setItem(accountKey, JSON.stringify(list));
                        localStorage.setItem(claimedKey, accountKey);
                        note.textContent = '已导入旧收藏，同名收藏保留当前版本。';
                    }
                    try {
                        if (navigator.locks) await navigator.locks.request(claimedKey, migrate);
                        else migrate();
                        renderFavorites();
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
                arc.checked = f.focusArc === true;
                drift.checked=f.drift;
                alpha.checked=Boolean(f.alpha);
                playScene(f.main); save(); emitSnapshot();
            });
            const remove = document.createElement('button');
            remove.type='button'; remove.textContent='移除'; remove.setAttribute('aria-label','移除收藏 '+f.name);
            remove.addEventListener('click', () => {
                if (accountKey !== favoritesKey) return;
                try { localStorage.setItem(favoritesKey, JSON.stringify(favorites().filter(item => item.name !== f.name))); renderFavorites(); }
                catch { note.textContent='收藏未能移除。'; }
            });
            row.append(play,remove); favoritesBox.append(row);
        }
    }
    try { stored = JSON.parse(localStorage.getItem('lanmao_mix_v1')) || {}; } catch {}
    drift.checked = stored.drift !== false;
    arc.checked = stored.focusArc === true;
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
        try { localStorage.setItem('lanmao_mix_v1', JSON.stringify({drift: drift.checked, focusArc: arc.checked,
            tracks: tracks.map(t => ({id:t.select.value, level:Number(t.level.value)}))})); } catch {}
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
    function emitSnapshot() {
        if (typeof main.onMixChange === 'function') main.onMixChange(getSnapshot());
    }
    function getSnapshot() {
        return {
            sceneId: activeSceneId(),
            mainTitle: host.querySelector('[data-main-title]')?.textContent || '',
            tracks: tracks.map(t => ({ id: t.select.value, level: Number(t.level.value) })),
            drift: Boolean(drift.checked),
            alpha: Boolean(alpha.checked), focusArc: arc.checked, stage,
        };
    }
    function applyScene(id, playAfter = true) {
        if (!Object.hasOwn(scenes, id)) return false;
        scenes[id].forEach(([sound, volume], i) => {
            tracks[i].select.value = sound;
            tracks[i].level.value = String(volume);
        });
        note.textContent = '';
        if (playAfter) {
            playScene(id);
        } else {
            main.current = id;
            sync();
        }
        save();
        emitSnapshot();
        return true;
    }
    function balance(vary = false, smooth = false) {
        let envelope;
        if (arc.checked && main.state === 'playing') {
            try { envelope = focusEnvelope(window.top.__lanmaoFocusHost?.getSnapshot()?.state); } catch {}
        }
        const nextStage = envelope?.stage || (arc.checked ? '播放声音并开始专注后生效' : '专注时配乐渐远，结束前慢慢回归');
        const changed = stage !== nextStage;
        if (changed) arcNote.textContent = stage = nextStage;
        for (const t of tracks) t.readout.textContent = t.select.value ? t.level.value + '%' : '—';
        const weights = tracks.map(t => t.select.value ? Number(t.level.value) / 100 : 0);
        const sum = 1 + weights.reduce((a,b) => a+b, 0);
        const apply = (player, weight) => {
            const factor = vary ? .72 + Math.random() * .28 : 1;
            const depth = player === main ? 0 : (envelope?.depth || 0);
            const volume = master * weight / sum * factor * (1 - depth * (melody.has(player.current) ? .72 : .25));
            if ((vary || smooth) && player.gain) {
                const now = player.context.currentTime;
                player.gain.gain.setTargetAtTime(volume, now, 3);
            } else player.setVolume(volume);
        };
        apply(main, 1);
        tracks.forEach((t,i) => apply(t.player, weights[i]));
        if (changed) emitSnapshot();
    }
    function sync() {
        clearInterval(timer);
        const playing = main.state === 'playing';
        transport.textContent = playing ? '暂停' : main.state === 'loading' ? '取消加载' : '播放';
        transport.setAttribute('aria-label', transport.textContent + '声景');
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
        balance();
        updateSceneSelection();
        if (playing && (drift.checked || arc.checked)) timer = setInterval(() => balance(drift.checked, true), 9000);
    }
    for (const t of tracks) {
        t.select.addEventListener('change', () => { note.textContent = ''; sync(); save(); emitSnapshot(); });
        t.level.addEventListener('input', () => { balance(); updateSceneSelection(); save(); emitSnapshot(); });
    }
    for (const button of host.querySelectorAll('[data-scene]')) {
        button.addEventListener('click', () => {
            applyScene(button.dataset.scene, true);
        });
    }
    function bindFavorites(panel) {
        const nameInput = panel.querySelector('[data-mix-name]');
        const saveButton = panel.querySelector('[data-save-mix]');
        const note = panel.querySelector('[role=status]');
        function saveFavorite() {
            if (!favoritesKey) return;
            if (main.current === LOCAL_AMBIENT_ID) {
                note.textContent = '本地和云端音频不能保存为声景收藏。';
                return;
            }
            const name=nameInput.value.trim();
            if (!name) { nameInput.focus(); note.textContent='请输入收藏名称。'; return; }
            const list=favorites();
            if (list.some(f=>f.name===name)) { note.textContent='已有同名收藏，请换一个名字。'; return; }
            const {alpha, drift, focusArc, tracks} = getSnapshot();
            list.push({name, main:main.current, alpha, drift, focusArc, tracks});
            try { localStorage.setItem(favoritesKey,JSON.stringify(list)); renderFavorites(); nameInput.value=''; note.textContent='已保存到当前账号的本机收藏。'; }
            catch { note.textContent='未能保存收藏，请检查本机存储。'; }
        }
        panels.add(panel);
        saveButton.addEventListener('click', saveFavorite);
        renderPanel(panel);
        return () => { panels.delete(panel); saveButton.removeEventListener('click', saveFavorite); };
    }
    if (host.isConnected) bindFavorites(host);
    function setAccount(session) {
        const key = session?.user?.id ? legacyKey + ':user:' + session.user.id : null;
        if (key === favoritesKey) return;
        favoritesKey = key;
        for (const panel of panels) {
            panel.querySelector('[data-mix-name]').value = '';
            panel.querySelector('[role=status]').textContent = '';
        }
        renderFavorites();
    }
    getSupabase().then(async client => {
        let changed = false;
        client.auth.onAuthStateChange((_event, session) => { changed = true; setAccount(session); });
        const {data} = await getCachedSession({client});
        if (!changed) setAccount(data?.session);
    }).catch(() => setAccount(null));
    window.addEventListener('storage', event => {
        if (!event.key || event.key === favoritesKey || event.key === claimedKey) renderFavorites();
    });
    drift.addEventListener('change', () => { sync(); save(); emitSnapshot(); });
    arc.addEventListener('change', () => { sync(); save(); emitSnapshot(); });
    window.addEventListener('lanmao-focus-state', () => {
        if (arc.checked && main.state === 'playing') balance(false, true);
    });
    return {
        bindFavorites,
        sync,
        setVolume(value) { master=value; balance(); syncTone(); },
        applyScene,
        getSnapshot,
        setTrack(index, id, level) {
            const row = tracks[index];
            if (!row) return;
            if (typeof id === 'string') row.select.value = id;
            if (Number.isFinite(level)) row.level.value = String(Math.max(0, Math.min(100, Math.round(level))));
            note.textContent = '';
            sync();
            save();
            emitSnapshot();
        },
        setOptions({drift: nextDrift, alpha: nextAlpha, focusArc} = {}) {
            if (typeof focusArc === 'boolean') arc.checked = focusArc;
            if (typeof nextDrift === 'boolean') drift.checked = nextDrift;
            if (typeof nextAlpha === 'boolean') alpha.checked = nextAlpha;
            sync();
            save();
            emitSnapshot();
        },
        dispose() { clearInterval(timer); for (const t of tracks) t.player.dispose(); },
    };
}
