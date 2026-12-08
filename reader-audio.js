import {sceneLayers, sceneNames} from './lib/ambient-scenes.mjs';
import {ReaderScene} from './lib/reader-scene.mjs';
import {connectAmbientSession} from './lib/ambient-session.mjs';
import {installViewport} from './lib/viewport.mjs';
installViewport();
import {AMBIENT_SOUNDS, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume} from './lib/ambient.mjs?v=20261130';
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
    function publishNativeAmbient(playing, label = '') {
        const detail = {playing: Boolean(playing), label: String(label || '')};
        try {
            (window.__lanmaoNativeState ??= {}).ambient = detail;
            if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('lanmao-native-ambient', {detail}));
        } catch {}
    }
    const player = new ReaderScene({
        createContext: () => new (window.AudioContext || window.webkitAudioContext)(),
        onState: ({state, message, id}) => {
            const title = sceneNames[id];
            const active = ['loading', 'playing'].includes(state);
            if (active) session?.active('阅读器 · ' + title);
            else session?.release();
            publishNativeAmbient(active, '阅读器 · ' + title);
            const st = byId('reader-noise-state');
            if (st) st.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '关';
            const shelfBadge = byId('shelf-noise-badge');
            if (shelfBadge) shelfBadge.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '声音';
            toggle.textContent = state === 'loading' ? '取消加载' : state === 'playing' ? '暂停声音' : state === 'error' ? '重试播放' : '播放声音';
            toggle.setAttribute('aria-pressed', String(active));
            status.textContent = message || (state === 'playing' ? `${title} · 三层声景播放中` : state === 'loading' ? '正在加载声音…' : '已暂停 · 选择喜欢的声音，低音量开始');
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
    for (const [id, title] of Object.entries(sceneNames)) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = title;
        select.append(option);
    }
    const credit = () => {
        const layers = [select.value, ...sceneLayers[select.value].map(([id]) => id)].map(id => AMBIENT_SOUNDS.find(s => s.id === id));
        const list = byId('reader-audio-credits');
        if (!list) return;
        list.replaceChildren();
        list.append(layers.map(s => s.title).join(" · ") + "。录音经选段、柔化及循环处理。来源：");
        for (const c of new Set(layers.flatMap(s => s.credits))) {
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

    ['reader-toggle-noise', 'shelf-toggle-noise'].forEach(btnId => {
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
        select.value = Object.hasOwn(sceneNames, sound) ? sound : 'stream';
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
    window.addEventListener('pagehide', () => {
        publishNativeAmbient(false, '');
        player.dispose();
    });
    window.addEventListener('lanmao-native-pause-ambient', () => {
        if (['playing', 'loading'].includes(player.state)) player.pause();
    });
    restorePreferences();
}
