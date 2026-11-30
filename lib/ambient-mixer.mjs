import {AMBIENT_SOUNDS, AmbientPlayer} from './ambient.mjs?v=20261130';

export function attachMixer(host, main, playScene) {
    if (!host) return null;
    const drift = host.querySelector('[data-drift]');
    const note = host.querySelector('[role=status]');
    let master = .4;
    let timer;
    let stored = {};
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
        if (playing && drift.checked) timer = setInterval(() => balance(true), 9000);
    }
    for (const t of tracks) {
        t.select.addEventListener('change', () => { note.textContent = ''; sync(); save(); });
        t.level.addEventListener('input', () => { balance(); save(); });
    }
    const scenes = {
        campfire: [['forest', 38], ['stream', 20]],
        'night-train': [['rain-light', 56], ['pink-noise', 14]],
        'soft-fan': [['forest', 22], ['stream', 18]],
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
    drift.addEventListener('change', () => { sync(); save(); });
    return {sync, setVolume(value) { master=value; balance(); },
        dispose() { clearInterval(timer); for (const t of tracks) t.player.dispose(); }};
}
