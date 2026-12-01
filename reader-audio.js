import {connectAmbientSession} from './lib/ambient-session.mjs';
import {installViewport} from './lib/viewport.mjs';
installViewport();
import {AMBIENT_SOUNDS, AmbientPlayer, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume} from './lib/ambient.mjs?v=20261130';
const byId = id => document.getElementById(id);
const trigger = byId('reader-toggle-noise');
const panel = byId('reader-audio-panel');
if (panel) {
    const select = byId('reader-audio-select');
    const toggle = byId('reader-audio-play');
    const status = byId('reader-audio-status');
    const volInput = byId('reader-audio-volume');
    const volValue = byId('reader-audio-volume-value');
    let lastActiveTrigger = trigger;

    let session;
    const player = new AmbientPlayer({
        createContext: () => new (window.AudioContext || window.webkitAudioContext)(),
        onState: ({state, message, id}) => {
            const sound = AMBIENT_SOUNDS.find(s => s.id === id);
            if (state === 'loading' || state === 'playing') session?.active('阅读器 · ' + sound.title);
            else session?.release();
            const active = ['loading', 'playing'].includes(state);
            const st = byId('reader-noise-state');
            if (st) st.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '关';
            const shelfBadge = byId('shelf-noise-badge');
            if (shelfBadge) shelfBadge.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '声音';
            const fabBadge = byId('fab-noise-badge');
            if (fabBadge) fabBadge.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '声音';
            toggle.textContent = state === 'loading' ? '取消加载' : state === 'playing' ? '暂停声音' : state === 'error' ? '重试播放' : '播放声音';
            toggle.setAttribute('aria-pressed', String(active));
            status.textContent = message || (state === 'playing' ? `${sound.title} · ${sound.desc}` : state === 'loading' ? '正在加载声音…' : '已暂停 · 选择喜欢的声音，低音量开始');
        },
    });
    const remoteBox = byId('reader-remote');
    if (typeof BroadcastChannel === 'function') {
        session = connectAmbientSession(() => { player.dispose();  }, peer => {
            remoteBox.hidden = !peer;
            toggle.textContent = peer ? '在阅读器播放所选声音' : player.state === 'playing' ? '暂停声音' : player.state === 'loading' ? '取消加载' : '播放声音';
            remoteBox.querySelector('span').textContent = peer ? peer.label + ' 正在另一页播放' : '';
        });
        remoteBox.querySelector('button').addEventListener('click', () => session.pauseRemote());
    }
    for (const sound of AMBIENT_SOUNDS) {
        const option = document.createElement('option');
        option.value = sound.id;
        option.textContent = sound.title;
        select.append(option);
    }
    const credit = () => {
        const sound = AMBIENT_SOUNDS.find(s => s.id === select.value);
        const list = byId('reader-audio-credits');
        if (!list || !sound) return;
        list.replaceChildren();
        list.append(`${sound.desc}。录音经选段、柔化及循环处理；三档雨由同一实录制作。来源：`);
        for (const c of sound.credits) {
            const link = document.createElement('a');
            link.textContent = `${c.title} — ${c.author}`;
            link.href = c.url;
            link.target = '_blank'; link.rel = 'noopener noreferrer';
            const license = document.createElement('a');
            license.textContent = c.license;
            license.href = c.licenseUrl;
            license.target = '_blank'; license.rel = 'noopener noreferrer';
            list.append(link, '（', license, c.editor ? `；中间编辑 ${c.editor}` : '', '） ');
        }
    };

    const openAudioPanel = (btn) => {
        lastActiveTrigger = btn || document.activeElement || trigger;
        if (!panel.open) {
            panel.showModal();
            if (lastActiveTrigger && typeof lastActiveTrigger.setAttribute === 'function') {
                lastActiveTrigger.setAttribute('aria-expanded', 'true');
            }
        }
    };

    ['reader-toggle-noise', 'shelf-toggle-noise', 'fab-toggle-noise'].forEach(btnId => {
        const btn = byId(btnId);
        if (btn) {
            btn.addEventListener('click', (e) => {
                if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
                openAudioPanel(btn);
            });
        }
    });

    const closeBtn = byId('reader-audio-close');
    if (closeBtn) closeBtn.addEventListener('click', () => panel.close());

    panel.addEventListener('close', () => {
        if (lastActiveTrigger && typeof lastActiveTrigger.setAttribute === 'function') {
            lastActiveTrigger.setAttribute('aria-expanded', 'false');
            if (typeof lastActiveTrigger.focus === 'function') {
                lastActiveTrigger.focus();
                return;
            }
        }
        if (trigger) {
            trigger.setAttribute('aria-expanded', 'false');
            trigger.focus();
        }
    });

    toggle.addEventListener('click', () => {
        if (['playing', 'loading'].includes(player.state)) {
            player.pause();
        } else {
            saveAmbientSound(select.value);
            player.play(select.value);
        }
    });
    select.addEventListener('change', () => {
        saveAmbientSound(select.value);
        credit();
        if (['playing', 'loading'].includes(player.state)) player.play(select.value);
    });
    function applyVolume(volume) {
        if (volInput) volInput.value = String(volume);
        if (volValue) volValue.textContent = `${volume}%`;
        player.setVolume(volume / 100);
    }

    function restorePreferences() {
        const {sound, volume} = readAmbientPreferences();
        select.value = sound;
        applyVolume(volume);
        credit();
    }

    volInput?.addEventListener('input', event => {
        const volume = normalizeAmbientVolume(event.target.value);
        applyVolume(volume);
        saveAmbientVolume(volume);
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) { restorePreferences(); session?.refresh(); }
    });
    window.addEventListener('pagehide', () => player.dispose());
    restorePreferences();
}
