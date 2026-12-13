import {sceneLayers, sceneNames} from './lib/ambient-scenes.mjs?v=20261209c';
import {ReaderScene} from './lib/reader-scene.mjs?v=20261213h';
import {attachMixer} from './lib/ambient-mixer.mjs?v=20261213i';
import {connectAmbientSession} from './lib/ambient-session.mjs';
import {installViewport} from './lib/viewport.mjs';
installViewport();
import {createAmbientCloudStore, formatBytes} from './lib/ambient-cloud.mjs?v=20261212f';
import {attachAmbientCloudPanel} from './lib/ambient-cloud-ui.mjs?v=20261212f';
import {AMBIENT_SOUNDS, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume} from './lib/ambient.mjs?v=20261213h';
import {getBookSound, saveBookSound, removeBookSound, readBookSoundPrefs, saveBookSoundPrefs} from './lib/book-soundscape.mjs?v=20261213h';
import {recommendSoundscape} from './lib/ambient-recommend.mjs?v=20261213f';
const byId = id => document.getElementById(id);
const trigger = byId('reader-toggle-noise');
const panel = byId('reader-audio-panel');

function initBookSoundscapeController(adapter) {
    const getStorage = () => (typeof localStorage !== 'undefined' ? localStorage : null);
    const normalizeCtx = detail => {
        if (!detail || typeof detail !== 'object' || detail.view !== 'reader' || !detail.bookId) {
            return {view: 'bookshelf', bookId: '', title: '', userId: detail?.userId || ''};
        }
        return {
            view: 'reader',
            bookId: String(detail.bookId),
            title: typeof detail.title === 'string' ? detail.title : '',
            userId: typeof detail.userId === 'string' ? detail.userId : '',
        };
    };
    const isPlayingState = state => state === 'playing' || state === 'loading';
    const snapshotTracksEqual = (a, b) => {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        return a.every((item, idx) => {
            const other = b[idx];
            return (item?.id || '') === (other?.id || '') && (!item?.id || Number(item?.level) === Number(other?.level));
        });
    };
    const matchesEntry = (snap, entry) => {
        if (!snap || !entry || snap.id !== entry.sceneId) return false;
        const mix = snap.mix;
        if (entry.tracks && (!mix || !snapshotTracksEqual(mix.tracks, entry.tracks))) return false;
        if (typeof entry.weather === 'boolean' && Boolean(mix?.weather) !== entry.weather) return false;
        if (typeof entry.focusArc === 'boolean' && Boolean(mix?.focusArc) !== entry.focusArc) return false;
        if (typeof entry.drift === 'boolean' && Boolean(mix?.drift) !== entry.drift) return false;
        return true;
    };
    const clonePresetFromSnap = snap => ({
        main: snap?.id || 'stream',
        tracks: Array.isArray(snap?.mix?.tracks) ? snap.mix.tracks.map(t => ({id: t?.id || '', level: Number(t?.level) || 0})) : undefined,
        weather: typeof snap?.mix?.weather === 'boolean' ? snap.mix.weather : undefined,
        focusArc: typeof snap?.mix?.focusArc === 'boolean' ? snap.mix.focusArc : undefined,
        drift: typeof snap?.mix?.drift === 'boolean' ? snap.mix.drift : undefined,
    });
    const entryFingerprint = snap => {
        if (!snap?.id || snap.id === LOCAL_AMBIENT_ID) return '';
        const mix = snap.mix;
        const tracks = Array.isArray(mix?.tracks) ? mix.tracks.map(t => `${t?.id || ''}:${Number(t?.level) || 0}`).join(',') : '';
        return `${snap.id}|${tracks}|${mix?.weather ? 1 : 0}|${mix?.focusArc ? 1 : 0}|${mix?.drift ? 1 : 0}`;
    };
    const safeGetBookSound = (storage, userId, bookId) => (typeof getBookSound === 'function' ? getBookSound(storage, userId, bookId) : null);
    const safeSaveBookSound = (storage, userId, bookId, entry) => (typeof saveBookSound === 'function' ? saveBookSound(storage, userId, bookId, entry) : null);
    const safeRemoveBookSound = (storage, userId, bookId) => (typeof removeBookSound === 'function' ? removeBookSound(storage, userId, bookId) : false);
    const safeReadPrefs = (storage, userId) => (typeof readBookSoundPrefs === 'function' ? readBookSoundPrefs(storage, userId) : {remember: true, autoSwitch: true});
    const safeSavePrefs = (storage, userId, prefs) => (typeof saveBookSoundPrefs === 'function' ? saveBookSoundPrefs(storage, userId, prefs) : false);

    let currentCtx = normalizeCtx(typeof window !== 'undefined' ? window.__lanmaoReaderBook : null);
    let lastAppliedKey = '';
    let suppressSave = false;
    let userTouchedAudio = false;
    let lastSavedFingerprint = '';
    let undoState = null;

    const bookBox = byId('reader-audio-book');
    const bookLabel = byId('reader-audio-book-label');
    const rememberChk = byId('reader-audio-book-remember');
    const clearBtn = byId('reader-audio-book-clear');
    const undoBtn = byId('reader-audio-book-undo');
    const recommendBtn = byId('reader-audio-recommend');

    function syncBookUI() {
        const storage = getStorage();
        const active = currentCtx.view === 'reader' && Boolean(currentCtx.bookId);
        const prefs = safeReadPrefs(storage, currentCtx.userId);
        if (rememberChk) rememberChk.checked = prefs.remember;
        if (bookBox) bookBox.hidden = !active;
        if (!active) {
            if (undoBtn) undoBtn.hidden = true;
            return;
        }
        const saved = safeGetBookSound(storage, currentCtx.userId, currentCtx.bookId);
        const title = currentCtx.title || '当前书籍';
        if (bookLabel) {
            if (saved) {
                const sceneTitle = sceneNames[saved.sceneId] || saved.sceneId;
                bookLabel.textContent = `本书声景：《${title}》 · ${sceneTitle}`;
            } else {
                bookLabel.textContent = `本书声景：《${title}》 · 暂未单独设置`;
            }
        }
        if (clearBtn) clearBtn.disabled = !saved;
        if (undoBtn) undoBtn.hidden = !undoState;
    }

    function undoBookSwitch() {
        if (!undoState) return;
        const {prevPreset, prevPlaying} = undoState;
        undoState = null;
        suppressSave = true;
        try {
            adapter.applyPreset(prevPreset, prevPlaying);
            if (prevPreset?.main) adapter.syncSelect?.(prevPreset.main);
        } finally {
            suppressSave = false;
        }
        syncBookUI();
    }

    function rememberForCurrentBook(overrideSnap) {
        userTouchedAudio = true;
        if (suppressSave) return;
        if (currentCtx.view !== 'reader' || !currentCtx.bookId) return;
        const storage = getStorage();
        const prefs = safeReadPrefs(storage, currentCtx.userId);
        if (!prefs.remember) return;
        const snap = overrideSnap || adapter.getState();
        if (!snap?.id || snap.id === LOCAL_AMBIENT_ID) return;
        const entry = {
            sceneId: snap.id,
            tracks: Array.isArray(snap.mix?.tracks) ? snap.mix.tracks : undefined,
            weather: typeof snap.mix?.weather === 'boolean' ? snap.mix.weather : undefined,
            focusArc: typeof snap.mix?.focusArc === 'boolean' ? snap.mix.focusArc : undefined,
            drift: typeof snap.mix?.drift === 'boolean' ? snap.mix.drift : undefined,
        };
        if (safeSaveBookSound(storage, currentCtx.userId, currentCtx.bookId, entry)) {
            lastSavedFingerprint = entryFingerprint(snap);
            undoState = null;
        }
        syncBookUI();
    }

    function applyBookContext(detail) {
        currentCtx = normalizeCtx(detail);
        if (currentCtx.view !== 'reader' || !currentCtx.bookId) {
            lastAppliedKey = '';
            undoState = null;
            syncBookUI();
            return;
        }
        const ctxKey = `${currentCtx.userId}::${currentCtx.bookId}`;
        if (ctxKey === lastAppliedKey) {
            syncBookUI();
            return;
        }
        lastAppliedKey = ctxKey;
        undoState = null;
        userTouchedAudio = false;
        const storage = getStorage();
        const prefs = safeReadPrefs(storage, currentCtx.userId);
        const saved = safeGetBookSound(storage, currentCtx.userId, currentCtx.bookId);
        syncBookUI();
        if (!saved || prefs.autoSwitch === false) return;

        const snap = adapter.getState();
        // Playing local/cloud audio must never be interrupted when switching books.
        if (snap?.id === LOCAL_AMBIENT_ID && isPlayingState(snap.state)) return;
        if (matchesEntry(snap, saved)) {
            lastSavedFingerprint = entryFingerprint(snap);
            return;
        }

        const wasPlaying = isPlayingState(snap?.state);
        const prevPreset = clonePresetFromSnap(snap);
        const targetPreset = {
            main: saved.sceneId,
            tracks: saved.tracks,
            weather: saved.weather,
            focusArc: saved.focusArc,
            drift: saved.drift,
        };
        suppressSave = true;
        try {
            adapter.applyPreset(targetPreset, wasPlaying);
            adapter.syncSelect?.(saved.sceneId);
        } finally {
            suppressSave = false;
        }
        lastSavedFingerprint = entryFingerprint(adapter.getState());
        if (wasPlaying) {
            undoState = {prevPreset, prevPlaying: true};
            syncBookUI();
            if (typeof CustomEvent === 'function') {
                try {
                    window.dispatchEvent?.(new CustomEvent('lanmao-reader-toast', {
                        detail: {
                            message: `已切换到《${currentCtx.title || '当前书籍'}》的伴读声景`,
                            actionLabel: '撤回',
                            duration: 4500,
                            onAction: undoBookSwitch,
                        },
                    }));
                } catch {}
            }
        }
    }

    function onSnapshot(snap) {
        if (suppressSave || !userTouchedAudio) return;
        if (currentCtx.view !== 'reader' || !currentCtx.bookId) return;
        if (!snap?.id || snap.id === LOCAL_AMBIENT_ID) return;
        const fp = entryFingerprint(snap);
        if (!fp || fp === lastSavedFingerprint) return;
        rememberForCurrentBook(snap);
    }

    const onBookChanged = event => applyBookContext(event?.detail);
    const onRememberChange = () => {
        const storage = getStorage();
        const remember = Boolean(rememberChk?.checked);
        safeSavePrefs(storage, currentCtx.userId, {remember, autoSwitch: true});
        syncBookUI();
    };
    const onClearClick = () => {
        if (currentCtx.view !== 'reader' || !currentCtx.bookId) return;
        safeRemoveBookSound(getStorage(), currentCtx.userId, currentCtx.bookId);
        undoState = null;
        lastSavedFingerprint = '';
        syncBookUI();
    };
    const onUndoClick = () => undoBookSwitch();
    const onRecommendClick = () => {
        userTouchedAudio = true;
        const res = adapter.applyRecommendation('read', true);
        const afterSnap = adapter.getState();
        if (afterSnap?.id && afterSnap.id !== LOCAL_AMBIENT_ID) {
            rememberForCurrentBook(afterSnap);
        } else if (res && (res.id || res.main)) {
            const id = res.id || res.main;
            adapter.syncSelect?.(id);
            rememberForCurrentBook({
                id,
                mix: res.mix || {tracks: res.tracks, weather: res.weather, focusArc: res.focusArc, drift: res.drift},
            });
        } else {
            rememberForCurrentBook();
        }
    };

    if (typeof window !== 'undefined') window.addEventListener?.('lanmao-reader-book-changed', onBookChanged);
    rememberChk?.addEventListener('change', onRememberChange);
    clearBtn?.addEventListener('click', onClearClick);
    undoBtn?.addEventListener('click', onUndoClick);
    recommendBtn?.addEventListener('click', onRecommendClick);

    applyBookContext(typeof window !== 'undefined' ? window.__lanmaoReaderBook : null);

    return {
        onSnapshot,
        rememberForCurrentBook,
        undoBookSwitch,
        destroy() {
            if (typeof window !== 'undefined') window.removeEventListener?.('lanmao-reader-book-changed', onBookChanged);
            rememberChk?.removeEventListener?.('change', onRememberChange);
            clearBtn?.removeEventListener?.('click', onClearClick);
            undoBtn?.removeEventListener?.('click', onUndoClick);
            recommendBtn?.removeEventListener?.('click', onRecommendClick);
        },
    };
}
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

    function applyReaderStateUI({state, message, id, title: stateTitle, hasLocal, localName, mix, sleepFading, sleepRemainingSec}) {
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
        let playingText = `${title} · ${modeDesc}`;
        if (state === 'playing') {
            if (sleepFading && sleepRemainingSec > 0) {
                const s = Math.max(0, Math.ceil(Number(sleepRemainingSec) || 0));
                const mm = String(Math.floor(s / 60)).padStart(2, '0');
                const ss = String(s % 60).padStart(2, '0');
                playingText = `${title} · 定时渐弱中 (${mm}:${ss})`;
            } else if (!isLocal && mix?.weather && mix.weatherStage) {
                playingText = `${title} · ${mix.weatherStage}`;
            }
        }
        status.textContent = message || (state === 'playing'
            ? playingText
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

        let bookCtrl = null;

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
                mix: snap.mix,
                sleepFading: snap.sleepFading,
                sleepRemainingSec: snap.sleepRemainingSec,
            });
            cloud.syncCloudButtons();
            bookCtrl?.onSnapshot?.(latestSnap);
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
                bookCtrl?.rememberForCurrentBook(latestSnap.id === select.value ? undefined : {id: select.value});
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
            bookCtrl?.rememberForCurrentBook(latestSnap.id === select.value ? undefined : {id: select.value});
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
            bookCtrl?.destroy?.();
            unsubscribe?.();
            cloud.destroy?.();
        });
        try {
            window.__lanmaoOpenAudioPanel = () => openAudioPanel(trigger);
        } catch {}
        credit();
        syncFromSnapshot(latestSnap);
        bookCtrl = initBookSoundscapeController({
            getState: () => latestSnap,
            syncSelect(sceneId) {
                if (Object.hasOwn(sceneNames, sceneId)) {
                    select.value = sceneId;
                    credit();
                }
            },
            applyPreset(preset, playAfter) {
                if (parentHost.applyPreset) return parentHost.applyPreset(preset, playAfter);
                const id = preset?.main || preset?.sceneId;
                if (!id) return false;
                if (playAfter) return parentHost.playScene ? parentHost.playScene(id) : parentHost.play(id, false);
                return parentHost.selectScene?.(id);
            },
            applyRecommendation(mode, playAfter) {
                if (parentHost.applyRecommendation) return parentHost.applyRecommendation(mode, playAfter);
                const rec = typeof recommendSoundscape === 'function' ? recommendSoundscape(mode) : null;
                if (!rec) return null;
                this.applyPreset(rec, playAfter);
                return rec;
            },
        });
    } else {
        let session;
        let currentVolume = 40;
        let lastNonZeroVol = 40;
        let lastMessage = '';
        let cloudControl = null;
        let bookCtrl = null;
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
                    mix: player.mixer?.getSnapshot?.() || null,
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
            const snap = getSnapshot();
            bookCtrl?.onSnapshot?.(snap);
            if (!subscribers.size) return;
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
                bookCtrl?.rememberForCurrentBook();
            }
        });
        select.addEventListener('change', () => {
            saveAmbientSound(select.value);
            credit();
            if (player.mixer) {
                hostController.selectScene(select.value);
                bookCtrl?.rememberForCurrentBook();
                return;
            }
            if (['playing', 'loading'].includes(player.state) || player.current === LOCAL_AMBIENT_ID) {
                if (['playing', 'loading'].includes(player.state)) player.play(select.value);
                else { player.current = select.value; emitHostSnapshot(); }
            } else {
                player.current = select.value;
                emitHostSnapshot();
            }
            bookCtrl?.rememberForCurrentBook();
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
            bookCtrl?.destroy?.();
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
            setTrackSpatial(index, pan, depth) { player.mixer?.setTrackSpatial?.(index, pan, depth); },
            resetSpatial() { player.mixer?.resetSpatial?.(); },
            syncFavorites() { return player.mixer?.syncFavorites?.() ?? Promise.resolve({status: 'unavailable'}); },
            advanceWeatherStage() { return player.mixer?.advanceWeatherStage?.() ?? null; },
            applyPreset(preset, playAfter = true) {
                if (!preset || typeof preset !== 'object') return null;
                const targetId = typeof preset.main === 'string'
                    ? preset.main
                    : (typeof preset.sceneId === 'string' ? preset.sceneId : '');
                const validSound = Boolean(targetId && targetId !== LOCAL_AMBIENT_ID && AMBIENT_SOUNDS.some(s => s.id === targetId));
                if (validSound) {
                    saveAmbientSound(targetId);
                    if (Object.hasOwn(sceneNames, targetId)) {
                        select.value = targetId;
                        credit();
                    }
                }
                const applied = player.mixer?.applyPreset?.(preset, playAfter) ?? false;
                if (!applied && validSound) {
                    if (playAfter) player.play(targetId);
                    else if (typeof player.select === 'function') player.select(targetId);
                    else player.current = targetId;
                }
                emitHostSnapshot();
                return applied || preset;
            },
            applyRecommendation(mode = 'read', playAfter = true) {
                if (player.mixer?.applyRecommendation) {
                    const res = player.mixer.applyRecommendation(mode, playAfter);
                    const rec = typeof recommendSoundscape === 'function' ? recommendSoundscape(mode) : null;
                    if (rec && Object.hasOwn(sceneNames, rec.main)) {
                        saveAmbientSound(rec.main);
                        select.value = rec.main;
                        credit();
                    }
                    emitHostSnapshot();
                    return res;
                }
                const rec = typeof recommendSoundscape === 'function' ? recommendSoundscape(mode) : null;
                if (!rec) return null;
                return this.applyPreset(rec, playAfter);
            },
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
        bookCtrl = initBookSoundscapeController({
            getState: () => getSnapshot(),
            syncSelect(sceneId) {
                if (Object.hasOwn(sceneNames, sceneId)) {
                    select.value = sceneId;
                    credit();
                }
            },
            applyPreset: (preset, playAfter) => hostController.applyPreset(preset, playAfter),
            applyRecommendation: (mode, playAfter) => hostController.applyRecommendation(mode, playAfter),
        });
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
