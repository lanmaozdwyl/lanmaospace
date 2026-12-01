import {AMBIENT_SOUNDS, AmbientPlayer} from './ambient.mjs?v=20261130';

export function attachMixer(host, main, playScene) {
    if (!host) return null;
    const drift = host.querySelector('[data-drift]');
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
    alpha.addEventListener('change', syncTone);
    transport.addEventListener('click', () => document.getElementById('ambient-master-play').click());
    let master = .4;
    let timer;
    let stored = {};
    const favoritesBox = host.querySelector('[data-favorites]');
    const nameInput = host.querySelector('[data-mix-name]');
    const favoritesKey = 'lanmao_mix_favorites_v1';
    function favorites() {
        try {
            const data = JSON.parse(localStorage.getItem(favoritesKey));
            return Array.isArray(data) ? data.filter(f => typeof f?.name === 'string' &&
                AMBIENT_SOUNDS.some(s => s.id === f.main) && Array.isArray(f.tracks) && f.tracks.length === 2 &&
                f.tracks.every(t => t && (!t.id || AMBIENT_SOUNDS.some(s => s.id === t.id)) && Number.isFinite(t.level))) : [];
        } catch { return []; }
    }
    function renderFavorites() {
        favoritesBox.replaceChildren();
        for (const f of favorites()) {
            const row = document.createElement('div');
            const play = document.createElement('button');
            play.type = 'button'; play.textContent = '▷ ' + f.name;
            play.addEventListener('click', () => {
                tracks.forEach((t,i) => { t.select.value=f.tracks[i].id; t.level.value=f.tracks[i].level; });
                drift.checked=f.drift;
                playScene(f.main); save();
            });
            const remove = document.createElement('button');
            remove.type='button'; remove.textContent='移除'; remove.setAttribute('aria-label','移除收藏 '+f.name);
            remove.addEventListener('click', () => {
                try { localStorage.setItem(favoritesKey, JSON.stringify(favorites().filter(item => item.name !== f.name))); renderFavorites(); }
                catch { note.textContent='收藏未能移除。'; }
            });
            row.append(play,remove); favoritesBox.append(row);
        }
    }
    try { stored = JSON.parse(localStorage.getItem('lanmao_mix_v1')) || {}; } catch {}
    drift.checked = stored.drift !== false;
    const tracks = [...host.querySelectorAll('.mix-track')].map((row, index) => {
        const select = row.querySelector('select');
        const level = row.querySelector('input');
        for (const sound of AMBIENT_SOUNDS) select.add(new Option(sound.title, sound.id));
        select.value = stored.tracks?.[index]?.id || '';
        if (!select.value) select.value = '';
        const saved = stored.tracks?.[index]?.level;
        if (Number.isFinite(saved)) level.value = String(saved);
        const player = new AmbientPlayer({createContext: () => main.ensureContext(), onState: ({state}) => {
            if (state === 'error') note.textContent = select.selectedOptions[0].text + '未能加载，请重新选择。';
        }});
        return {select, level, player, readout: row.querySelector('[data-level]')};
    });
    function save() {
        try { localStorage.setItem('lanmao_mix_v1', JSON.stringify({drift: drift.checked,
            tracks: tracks.map(t => ({id:t.select.value, level:Number(t.level.value)}))})); } catch {}
    }
    function updateSceneSelection() {
        host.querySelector('[data-main-title]').textContent = AMBIENT_SOUNDS.find(s=>s.id===main.current)?.title || '自定义声景';
        for (const button of host.querySelectorAll('[data-scene]')) {
            const id = button.dataset.scene;
            const matches = id === main.current && scenes[id].every(([sound, volume], i) =>
                tracks[i].select.value === sound && Number(tracks[i].level.value) === volume);
            button.setAttribute('aria-pressed', String(matches));
            if (matches) host.querySelector('[data-main-title]').textContent = button.querySelector('strong').textContent;
        }
    }
    function balance(vary = false) {
        for (const t of tracks) t.readout.textContent = t.select.value ? t.level.value + '%' : '—';
        const weights = tracks.map(t => t.select.value ? Number(t.level.value) / 100 : 0);
        const sum = 1 + weights.reduce((a,b) => a+b, 0);
        const apply = (player, weight) => {
            const factor = vary ? .72 + Math.random() * .28 : 1;
            const volume = master * weight / sum * factor;
            if (vary && player.gain) {
                const now = player.context.currentTime;
                player.gain.gain.setTargetAtTime(volume, now, 3);
            } else player.setVolume(volume);
        };
        apply(main, 1);
        tracks.forEach((t,i) => apply(t.player, weights[i]));
    }
    function sync() {
        clearInterval(timer);
        const playing = main.state === 'playing';
        transport.textContent = playing ? '暂停' : main.state === 'loading' ? '取消加载' : '播放';
        transport.setAttribute('aria-label', transport.textContent + '声景');
        syncTone();
        host.querySelector('[data-main-title]').textContent = AMBIENT_SOUNDS.find(sound => sound.id === main.current)?.title || '';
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
        if (playing && drift.checked) timer = setInterval(() => balance(true), 9000);
    }
    for (const t of tracks) {
        t.select.addEventListener('change', () => { note.textContent = ''; sync(); save(); });
        t.level.addEventListener('input', () => { balance(); updateSceneSelection(); save(); });
    }
    const scenes = {
        campfire: [['forest', 38], ['stream', 20]],
        'night-train': [['rain-light', 56], ['pink-noise', 14]],
        'soft-fan': [['forest', 22], ['stream', 18]],
        stream: [['forest', 45], ['rain-light', 16]],
        waves: [['soft-fan', 20], ['temple-bell', 12]],
        'rain-medium': [['wooden-fish', 34], ['temple-bell', 15]],
        'rain-heavy': [['campfire', 58], ['pink-noise', 12]],
        'pink-noise': [['rain-light', 36], ['soft-fan', 24]],
    };
    for (const button of host.querySelectorAll('[data-scene]')) {
        button.addEventListener('click', () => {
            const id = button.dataset.scene;
            scenes[id].forEach(([sound, volume], i) => {
                tracks[i].select.value = sound;
                tracks[i].level.value = String(volume);
            });
            note.textContent = '';
            playScene(id);
            save();
        });
    }
    host.querySelector('[data-save-mix]').addEventListener('click', () => {
        const name=nameInput.value.trim();
        if (!name) { nameInput.focus(); note.textContent='请输入收藏名称。'; return; }
        const list=favorites();
        if (list.some(f=>f.name===name)) { note.textContent='已有同名收藏，请换一个名字。'; return; }
        list.push({name,main:main.current,drift:drift.checked,tracks:tracks.map(t=>({id:t.select.value,level:Number(t.level.value)}))});
        try { localStorage.setItem(favoritesKey,JSON.stringify(list)); renderFavorites(); nameInput.value=''; note.textContent='已收藏到此浏览器。'; }
        catch { note.textContent='未能保存收藏，请检查本机存储。'; }
    });
    renderFavorites();
    drift.addEventListener('change', () => { sync(); save(); });
    return {sync, setVolume(value) { master=value; balance(); syncTone(); },
        dispose() { clearInterval(timer); for (const t of tracks) t.player.dispose(); }};
}
