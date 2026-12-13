import {sceneLayers, sceneNames} from './lib/ambient-scenes.mjs?v=20261209c';
import {ReaderScene} from './lib/reader-scene.mjs?v=20261213d';
import {attachMixer} from './lib/ambient-mixer.mjs?v=20261213d';
import {connectAmbientSession} from './lib/ambient-session.mjs';
import {installViewport} from './lib/viewport.mjs';
installViewport();
import {createAmbientCloudStore, formatBytes} from './lib/ambient-cloud.mjs?v=20261212f';
import {attachAmbientCloudPanel} from './lib/ambient-cloud-ui.mjs?v=20261212f';
import {AMBIENT_SOUNDS, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume} from './lib/ambient.mjs?v=20261209c';
const byId = id => document.getElementById(id);
const trigger = byId('reader-toggle-noise');
const panel = byId('reader-audio-panel');
if (panel) {
    const select = byId('reader-audio-select');
    const toggle = byId('reader-audio-play');
    const status = byId('reader-audio-status');
    const volInput = byId('reader-audio-volume');
    const volValue = byId('reader-audio-volume-value');
    const localFileInput = byId('reader-audio-local-file');
    const localNameEl = byId('reader-audio-local-name');
    const localClearBtn = byId('reader-audio-local-clear');
    const cloudFileInput = byId('reader-audio-cloud-file');
    const cloudMetaEl = byId('reader-audio-cloud-meta');
    const cloudQuotaEl = byId('reader-audio-cloud-quota');
    const cloudStatusEl = byId('reader-audio-cloud-status');
    const cloudListEl = byId('reader-audio-cloud-list');
    let lastActiveTrigger = trigger;

    function getParentAmbientHost() {
        try {
            const topWin = window.top;
            if (!topWin || topWin === window) return null;
            if (topWin.location?.origin !== window.location?.origin) return null;
            return topWin.__lanmaoAmbientHost || null;
        } catch {
            return null;
        }
    }

    for (const [id, title] of Object.entries(sceneNames)) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = title;
        select.append(option);
    }

    const credit = () => {
        const layerSet = sceneLayers[select.value];
        if (!layerSet) return;
        const layers = [select.value, ...layerSet.map(([id]) => id)]
            .map(id => AMBIENT_SOUNDS.find(s => s.id === id))
            .filter(Boolean);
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

    function setupCloud({getCurrentState, playTrack, clearLocalTrack}) {
        return attachAmbientCloudPanel({
            doc: document,
            win: window,
            createStore: createAmbientCloudStore,
            formatBytes,
            localAmbientId: LOCAL_AMBIENT_ID,
            variant: 'reader',
            elements: {
                panel: cloudMetaEl,
                quotaEl: cloudQuotaEl,
                statusEl: cloudStatusEl,
                listEl: cloudListEl,
                fileInput: cloudFileInput,
            },
            getCurrentState,
            playTrack,
            clearLocalTrack,
        });
    }

    function applyReaderStateUI({state, message, id, title: stateTitle, hasLocal, localName}) {
        const isLocal = id === LOCAL_AMBIENT_ID;
        const sound = isLocal ? null : AMBIENT_SOUNDS.find(s => s.id === id);
        const title = isLocal ? (stateTitle || localName || '本地音频') : (sceneNames[id] || sound?.title || '伴读声音');
        const active = ['loading', 'playing'].includes(state);
        const st = byId('reader-noise-state');
        if (st) st.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '关';
        const shelfBadge = byId('shelf-noise-badge');
        if (shelfBadge) shelfBadge.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '声音';
        toggle.textContent = state === 'loading' ? '取消加载' : state === 'playing' ? '暂停声音' : state === 'error' ? '重试播放' : '播放声音';
        toggle.setAttribute('aria-pressed', String(active));
        const modeDesc = isLocal ? '本地音频循环播放中' : sceneNames[id] ? '三层声景播放中' : '自然伴读播放中';
        status.textContent = message || (state === 'playing'
            ? `${title} · ${modeDesc}`
            : state === 'loading' ? '正在加载声音…' : '已暂停 · 选择喜欢的声音，低音量开始');
        if (localNameEl) {
            localNameEl.textContent = localName ? `自备音频：${localName}` : '自备音频：未选择（支持上传到私人云端）';
        }
        if (localClearBtn) {
            localClearBtn.hidden = !hasLocal && !isLocal;
        }
        return {title, active};
    }

    const parentHost = getParentAmbientHost();

    if (parentHost) {
        let latestSnap = parentHost.getSnapshot();
        const remoteBox = byId('reader-remote');
        if (remoteBox) remoteBox.hidden = true;

        const cloud = setupCloud({
            getCurrentState: () => ({
                state: latestSnap.state,
                id: latestSnap.id,
                cloudId: latestSnap.cloudId,
            }),
            playTrack: (track, cloudStore, forcePlay = false) => {
                const sameActive = latestSnap.id === LOCAL_AMBIENT_ID && latestSnap.cloudId === track.id && ['playing', 'loading'].includes(latestSnap.state);
                if (!forcePlay && sameActive) {
                    parentHost.pause();
                    return;
                }
                parentHost.playCloudTrack?.(track, async t => {
                    const {arrayBuffer} = await cloudStore.download(t);
                    return arrayBuffer;
                });
            },
            clearLocalTrack: () => parentHost.clearLocal?.(),
        });

        function syncFromSnapshot(snap) {
            if (!snap) return;
            latestSnap = snap;
            const preferredScene = snap.mix?.sceneId || (Object.hasOwn(sceneNames, snap.id) ? snap.id : null);
            if (preferredScene && select.value !== preferredScene) {
                select.value = preferredScene;
                credit();
            }
            const volume = normalizeAmbientVolume(snap.volume ?? 40);
            if (volInput && Number(volInput.value) !== volume) volInput.value = String(volume);
            if (volValue) volValue.textContent = `${volume}%`;
            applyReaderStateUI({
                state: snap.state,
                message: snap.message,
                id: snap.mix?.sceneId || snap.id,
                title: snap.title,
                hasLocal: snap.hasLocal,
                localName: snap.localName,
            });
            cloud.syncCloudButtons();
        }

        const unsubscribe = parentHost.subscribe(syncFromSnapshot);
        toggle.addEventListener('click', () => {
            if (['playing', 'loading'].includes(latestSnap.state)) {
                parentHost.pause();
            } else if (latestSnap.id === LOCAL_AMBIENT_ID && latestSnap.hasLocal) {
                parentHost.play(LOCAL_AMBIENT_ID, false);
            } else {
                saveAmbientSound(select.value);
                parentHost.playScene(select.value);
            }
        });
        select.addEventListener('change', () => {
            saveAmbientSound(select.value);
            credit();
            if (['playing', 'loading'].includes(latestSnap.state)) {
                parentHost.playScene(select.value);
            } else {
                parentHost.selectScene?.(select.value);
            }
        });
        localFileInput?.addEventListener('change', event => {
            const file = event.target?.files?.[0];
            if (event.target) event.target.value = '';
            if (file) parentHost.playFile?.(file);
        });
        localClearBtn?.addEventListener('click', () => parentHost.clearLocal?.());
        volInput?.addEventListener('input', event => {
            const volume = normalizeAmbientVolume(event.target.value);
            parentHost.setVolume(volume, true);
        });
        window.addEventListener('pagehide', () => {
            unsubscribe?.();
            cloud.destroy?.();
        });
        try {
            window.__lanmaoOpenAudioPanel = () => openAudioPanel(trigger);
        } catch {}
        credit();
        syncFromSnapshot(latestSnap);
    } else {
        let session;
        let currentVolume = 40;
        let lastNonZeroVol = 40;
        let lastMessage = '';
        let cloudControl = null;
        const subscribers = new Set();

        function publishNativeAmbient(playing, label = '') {
            const detail = {playing: Boolean(playing), label: String(label || '')};
            try {
                (window.__lanmaoNativeState ??= {}).ambient = detail;
                if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('lanmao-native-ambient', {detail}));
            } catch {}
        }

        const player = new ReaderScene({
            createContext: () => new (window.AudioContext || window.webkitAudioContext)(),
            onState: ({state, message, id, title: stateTitle}) => {
                lastMessage = message || '';
                const {title, active} = applyReaderStateUI({
                    state,
                    message,
                    id,
                    title: stateTitle,
                    hasLocal: player.hasLocal,
                    localName: player.localName,
                });
                if (active) session?.active('阅读器 · ' + title);
                else session?.release();
                publishNativeAmbient(state === 'playing', '阅读器 · ' + title);
                cloudControl?.syncCloudButtons?.();
                emitHostSnapshot();
            },
        });

        function getSnapshot() {
            const id = player.current || select.value;
            const isLocal = id === LOCAL_AMBIENT_ID;
            const sound = isLocal ? null : AMBIENT_SOUNDS.find(item => item.id === id);
            const title = isLocal ? (player.localName || '本地音频') : (sceneNames[id] || sound?.title || '伴读声音');
            return {
                state: player.state,
                id,
                title,
                trackTitle: title,
                message: lastMessage,
                volume: currentVolume,
                muted: currentVolume === 0,
                hasLocal: Boolean(player.hasLocal),
                localName: player.localName || '',
                cloudId: player.activeCloudId || null,
                timerSeconds: 0,
                pomodoroSync: false,
                mix: player.mixer?.getSnapshot() ?? (Object.hasOwn(sceneNames, id) ? {
                    sceneId: id,
                    mainTitle: sceneNames[id],
                    tracks: (sceneLayers[id] || []).map(([trackId, level]) => ({id: trackId, level})),
                    drift: true,
                    alpha: false,
                } : null),
            };
        }

        function emitHostSnapshot() {
            if (!subscribers.size) return;
            const snap = getSnapshot();
            for (const fn of subscribers) {
                try { fn(snap); } catch {}
            }
        }

        const remoteBox = byId('reader-remote');
        if (typeof BroadcastChannel === 'function') {
            session = connectAmbientSession(() => { player.dispose(); emitHostSnapshot(); }, peer => {
                remoteBox.hidden = !peer;
                toggle.textContent = peer ? '在阅读器播放所选声音' : player.state === 'playing' ? '暂停声音' : player.state === 'loading' ? '取消加载' : '播放声音';
                remoteBox.querySelector('span').textContent = peer ? peer.label + ' 正在另一页播放' : '';
            });
            remoteBox.querySelector('button').addEventListener('click', () => session.pauseRemote());
        }

        toggle.addEventListener('click', () => {
            if (['playing', 'loading'].includes(player.state)) {
                player.pause();
            } else if (player.current === LOCAL_AMBIENT_ID && player.hasLocal) {
                player.play(LOCAL_AMBIENT_ID);
            } else {
                saveAmbientSound(select.value);
                player.play(select.value);
            }
        });
        select.addEventListener('change', () => {
            saveAmbientSound(select.value);
            credit();
            if (player.mixer) { hostController.selectScene(select.value); return; }
            if (['playing', 'loading'].includes(player.state) || player.current === LOCAL_AMBIENT_ID) {
                if (['playing', 'loading'].includes(player.state)) player.play(select.value);
                else { player.current = select.value; emitHostSnapshot(); }
            } else {
                player.current = select.value;
                emitHostSnapshot();
            }
        });
        localFileInput?.addEventListener('change', event => {
            const file = event.target?.files?.[0];
            if (event.target) event.target.value = '';
            if (!file) return;
            player.playFile?.(file);
        });
        localClearBtn?.addEventListener('click', () => {
            player.clearLocal?.();
        });

        cloudControl = setupCloud({
            getCurrentState: () => ({
                state: player.state,
                id: player.current,
                cloudId: player.activeCloudId,
            }),
            playTrack: (track, cloudStore, forcePlay = false) => {
                if (!forcePlay && player.current === LOCAL_AMBIENT_ID && player.activeCloudId === track.id && ['playing', 'loading'].includes(player.state)) {
                    player.pause();
                    return;
                }
                player.playCloudTrack?.(track, async t => {
                    const {arrayBuffer} = await cloudStore.download(t);
                    return arrayBuffer;
                });
            },
            clearLocalTrack: () => player.clearLocal?.(),
        });

        function applyVolume(volume) {
            currentVolume = volume;
            if (volume > 0) lastNonZeroVol = volume;
            if (volInput) volInput.value = String(volume);
            if (volValue) volValue.textContent = `${volume}%`;
            player.setVolume(volume / 100);
            emitHostSnapshot();
        }

        function restorePreferences() {
            const {sound, volume} = readAmbientPreferences();
            select.value = Object.hasOwn(sceneNames, sound) ? sound : 'stream';
            player.current = select.value;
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
            cloudControl?.destroy?.();
            player.dispose();
        });
        window.addEventListener('lanmao-native-pause-ambient', () => {
            if (['playing', 'loading'].includes(player.state)) player.pause();
        });
        restorePreferences();

        const SCENE_KEYS = Object.keys(sceneNames);
        const hostController = {
            getSnapshot,
            bindMixPanel(view) {
                // Keep a detached control model in the host. Child views may be evicted.
                const mixer = player.mixer || player.connectMixer(document.importNode(view, true), attachMixer, id => {
                    saveAmbientSound(id);
                    if (Object.hasOwn(sceneNames, id)) { select.value = id; credit(); }
                    player.play(id);
                }, emitHostSnapshot);
                return mixer.bindFavorites(view);
            },
            setMixTrack(index, id, level) { player.mixer?.setTrack(index, id, level); },
            setMixOptions(opts) { player.mixer?.setOptions(opts); },
            subscribe(fn) {
                if (typeof fn !== 'function') return () => {};
                subscribers.add(fn);
                try { fn(getSnapshot()); } catch {}
                return () => subscribers.delete(fn);
            },
            toggle() {
                if (['playing', 'loading'].includes(player.state)) player.pause();
                else if (player.current === LOCAL_AMBIENT_ID && player.hasLocal) player.play(LOCAL_AMBIENT_ID);
                else player.play(player.current || select.value);
            },
            play(id, togglePlay = false) {
                saveAmbientSound(id);
                if (Object.hasOwn(sceneNames, id)) {
                    select.value = id;
                    credit();
                }
                if (togglePlay && id === player.current && ['playing', 'loading'].includes(player.state)) player.pause();
                else player.play(id);
            },
            playScene(sceneId) {
                if (player.mixer) return player.mixer.applyScene(sceneId, true);
                saveAmbientSound(sceneId);
                if (Object.hasOwn(sceneNames, sceneId)) {
                    select.value = sceneId;
                    credit();
                }
                player.play(sceneId);
                return true;
            },
            selectScene(sceneId) {
                if (player.mixer && Object.hasOwn(sceneNames, sceneId)) {
                    select.value = sceneId;
                    credit();
                    saveAmbientSound(sceneId);
                    if (['playing', 'loading'].includes(player.state)) player.mixer.applyScene(sceneId, true);
                    else player.select(sceneId);
                    return;
                }
                saveAmbientSound(sceneId);
                if (Object.hasOwn(sceneNames, sceneId)) {
                    select.value = sceneId;
                    credit();
                }
                if (['playing', 'loading'].includes(player.state)) player.play(sceneId);
                else {
                    player.current = sceneId;
                    emitHostSnapshot();
                }
            },
            cycleScene() {
                if (!SCENE_KEYS.length) return null;
                const idx = SCENE_KEYS.indexOf(select.value);
                const nextId = SCENE_KEYS[(idx + 1) % SCENE_KEYS.length];
                this.playScene(nextId);
                return nextId;
            },
            pause() {
                player.pause();
            },
            setVolume(vol, persist = true) {
                const normalized = normalizeAmbientVolume(vol);
                applyVolume(normalized);
                if (persist) saveAmbientVolume(normalized);
            },
            toggleMute() {
                this.setVolume(currentVolume > 0 ? 0 : (lastNonZeroVol || 40), true);
            },
            playFile(file) {
                return player.playFile?.(file);
            },
            playCloudTrack(track, loader) {
                return player.playCloudTrack?.(track, loader);
            },
            clearLocal() {
                player.clearLocal?.();
            },
        };
        try {
            window.__lanmaoAmbientHost = hostController;
            window.__lanmaoOpenAudioPanel = () => openAudioPanel(trigger);
            if (window.top && window.top !== window && window.top.location?.origin === window.location?.origin && !window.top.__lanmaoAmbientHost) {
                window.top.__lanmaoAmbientHost = hostController;
                if (typeof CustomEvent === 'function') {
                    window.top.dispatchEvent?.(new CustomEvent('lanmao-ambient-host-ready'));
                }
            }
        } catch {}
    }
}
