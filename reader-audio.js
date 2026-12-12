import {sceneLayers, sceneNames} from './lib/ambient-scenes.mjs?v=20261209c';
import {ReaderScene} from './lib/reader-scene.mjs?v=20261209c';
import {connectAmbientSession} from './lib/ambient-session.mjs';
import {installViewport} from './lib/viewport.mjs';
installViewport();
import {createAmbientCloudStore, formatBytes} from './lib/ambient-cloud.mjs?v=20261212b';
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
        const cloudStore = createAmbientCloudStore();
        let authEpoch = 0;
        let cloudState = {
            signedIn: false,
            ready: true,
            userId: null,
            tracks: [],
            quota: null,
            pendingDeletions: 0,
            pendingBytes: 0,
            unconfirmedUploads: 0,
            pendingUploadFile: null,
            loadError: false,
            busy: false,
        };
        let unsubscribeAuth = null;
        let unsubscribeChange = null;
        let destroyed = false;

        function formatCloudErr(err, fallback = '网络连接不稳定，请检查网络后重试') {
            if (typeof cloudStore.formatError === 'function') {
                return cloudStore.formatError(err, fallback);
            }
            const msg = String(err?.message || '').trim();
            if (/failed to fetch|networkerror|load failed|fetch failed|timeout|offline|abort/i.test(msg) && !/[\u4e00-\u9fff]/.test(msg)) {
                return fallback;
            }
            return msg || fallback;
        }

        function getKnownAuthedUserId() {
            try {
                const topWin = globalThis.window?.top || globalThis.window;
                if (topWin && topWin.location?.origin === globalThis.window?.location?.origin) {
                    return topWin.__lanmaoAuthedUserId || null;
                }
            } catch {}
            return null;
        }

        function syncCloudButtons() {
            if (!cloudListEl) return;
            const cur = getCurrentState();
            for (const btn of cloudListEl.querySelectorAll?.('[data-cloud-play]') || []) {
                const active = cur.id === LOCAL_AMBIENT_ID && cur.cloudId === btn.dataset.cloudPlay && ['playing', 'loading'].includes(cur.state);
                btn.setAttribute('aria-pressed', String(active));
            }
        }

        async function runPendingCleanup(silent = false) {
            if (cloudState.busy || !cloudState.signedIn || !cloudStore.drainPendingDeletions) return;
            cloudState.busy = true;
            if (!silent && cloudStatusEl) cloudStatusEl.textContent = '正在重试清理待删音频文件…';
            try {
                const res = await cloudStore.drainPendingDeletions();
                cloudState.pendingDeletions = Number(res?.remaining) || 0;
                cloudState.pendingBytes = Number(res?.remainingBytes) || 0;
                if (cloudState.quota) cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                if (res?.ok) {
                    cloudState.busy = false;
                    await refreshCloudLibrary(silent ? '' : '待清理音频文件已移除并释放空间。');
                    return;
                }
                if (!silent) renderCloudLibrary('文件待清理：请恢复网络连接后再试。');
            } catch {
                if (!silent) renderCloudLibrary('文件待清理：请恢复网络连接后再试。');
            } finally {
                cloudState.busy = false;
            }
        }

        async function uploadCloudFile(file) {
            if (!file || cloudState.busy) return;
            if (!cloudState.signedIn) {
                if (cloudMetaEl) cloudMetaEl.hidden = false;
                if (cloudStatusEl) cloudStatusEl.textContent = '请先登录后再上传到云端。';
                return;
            }
            cloudState.busy = true;
            const epoch = authEpoch;
            if (cloudFileInput) cloudFileInput.disabled = true;
            if (cloudMetaEl) cloudMetaEl.hidden = false;
            if (cloudStatusEl) cloudStatusEl.textContent = `正在上传「${file.name}」…`;
            try {
                const quotaWithPending = cloudState.quota ? {...cloudState.quota, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes} : cloudState.quota;
                const created = await cloudStore.upload(file, cloudState.tracks, quotaWithPending);
                if (epoch !== authEpoch) return;
                cloudState.pendingUploadFile = null;
                cloudState.loadError = false;
                const recovered = created.recovered || cloudState.tracks.some(item => item.id === created.id);
                cloudState.tracks = [created, ...cloudState.tracks.filter(item => item.id !== created.id)];
                renderCloudLibrary(recovered ? `已确认云端曲目「${created.title}」` : `已上传：${created.title}`);
                playTrack(created, cloudStore, true);
            } catch (err) {
                if (epoch !== authEpoch) return;
                cloudState.pendingUploadFile = (err?.unconfirmed || err?.retryableUpload) && !err.cleanupPending ? file : null;
                if (err?.cleanupPending) {
                    const added = err.addedPending ? 1 : 0;
                    cloudState.pendingDeletions = Math.max(cloudState.pendingDeletions + added, Number(err.pendingCount) || 1);
                    cloudState.pendingBytes = Math.max(cloudState.pendingBytes + added * file.size, Number(err.pendingBytes) || file.size);
                    renderCloudLibrary(err.message || '曲目登记失败，云端文件待清理，可能仍占用空间。');
                } else if (err?.unconfirmed) {
                    renderCloudLibrary('上传结果待确认。恢复连接后可重试。刷新页面后请先查看曲库，若没有这首，再选择同一文件。');
                } else if (err?.retryableUpload) {
                    renderCloudLibrary(err.message || '网络连接不稳定，音频上传中断。恢复连接后可点击下方重试。');
                } else {
                    renderCloudLibrary(`上传失败：${formatCloudErr(err, '请检查网络、登录状态或文件大小')}`);
                }
            } finally {
                if (epoch === authEpoch) {
                    cloudState.busy = false;
                    if (cloudFileInput) cloudFileInput.disabled = false;
                }
            }
        }

        function renderCloudLibrary(note = '') {
            if (!cloudMetaEl) return;
            if (!cloudState.signedIn) {
                cloudMetaEl.hidden = true;
                if (cloudListEl) cloudListEl.replaceChildren();
                return;
            }
            cloudMetaEl.hidden = false;
            const q = cloudState.quota || {isOwner: false, maxTracks: 10, maxFileBytes: 20 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024};
            const tracksBytes = cloudState.tracks.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
            const usedBytes = Math.max(tracksBytes + (cloudState.pendingBytes || 0), Number(q.usedBytes) || 0);
            if (cloudQuotaEl) {
                const pendingNote = cloudState.pendingDeletions > 0 ? ` · 待清理 ${cloudState.pendingDeletions} 首` : '';
                cloudQuotaEl.textContent = `云端 ${cloudState.tracks.length}/${q.maxTracks} 首 · ${formatBytes(usedBytes)}/${formatBytes(q.maxTotalBytes)}${q.isOwner ? '（店主扩容）' : ''}${pendingNote}`;
            }
            if (cloudStatusEl) {
                const pendingTip = cloudState.pendingDeletions > 0 ? `曲目已移除，${cloudState.pendingDeletions} 个文件待清理。` : '';
                const unconfirmedTip = cloudState.unconfirmedUploads > 0 && !cloudState.pendingUploadFile
                    ? '上次有未确认的上传记录：若曲库中尚无该曲目，重新选择同一文件即可继续完成登记。'
                    : '';
                cloudStatusEl.textContent = note || pendingTip || unconfirmedTip || (cloudState.setupNeeded
                    ? '云端曲库尚未初始化：请店主执行 supabase/ambient-tracks.sql。'
                    : cloudState.tracks.length === 0 ? '暂无云端曲目' : '');
            }
            if (!cloudListEl) return;
            cloudListEl.replaceChildren();
            if (cloudState.loadError) {
                const reloadRow = document.createElement('div');
                reloadRow.className = 'reader-audio-cloud-item';
                const reloadBtn = document.createElement('button');
                reloadBtn.type = 'button';
                reloadBtn.className = 'reader-audio-cloud-play';
                reloadBtn.textContent = '重试加载云端曲库';
                reloadBtn.addEventListener('click', () => refreshCloudLibrary('', true));
                reloadRow.append(reloadBtn);
                cloudListEl.append(reloadRow);
            }
            if (cloudState.pendingUploadFile) {
                const retryRow = document.createElement('div');
                retryRow.className = 'reader-audio-cloud-item';
                const retryBtn = document.createElement('button');
                retryBtn.type = 'button';
                retryBtn.className = 'reader-audio-cloud-play';
                retryBtn.textContent = `重试上传「${cloudState.pendingUploadFile.name}」`;
                retryBtn.addEventListener('click', () => uploadCloudFile(cloudState.pendingUploadFile));
                const dismissBtn = document.createElement('button');
                dismissBtn.type = 'button';
                dismissBtn.className = 'reader-audio-cloud-del';
                dismissBtn.textContent = '忽略';
                dismissBtn.addEventListener('click', () => {
                    cloudState.pendingUploadFile = null;
                    renderCloudLibrary();
                });
                retryRow.append(retryBtn, dismissBtn);
                cloudListEl.append(retryRow);
            }
            if (cloudState.pendingDeletions > 0) {
                const cleanRow = document.createElement('div');
                cleanRow.className = 'reader-audio-cloud-item';
                const cleanBtn = document.createElement('button');
                cleanBtn.type = 'button';
                cleanBtn.className = 'reader-audio-cloud-del';
                cleanBtn.textContent = `重试清理待删文件（${cloudState.pendingDeletions}）`;
                cleanBtn.addEventListener('click', () => runPendingCleanup(false));
                cleanRow.append(cleanBtn);
                cloudListEl.append(cleanRow);
            }
            for (const track of cloudState.tracks) {
                const row = document.createElement('div');
                row.className = 'reader-audio-cloud-item';
                const playBtn = document.createElement('button');
                playBtn.type = 'button';
                playBtn.className = 'reader-audio-cloud-play';
                playBtn.dataset.cloudPlay = track.id;
                playBtn.textContent = `${track.title}（${formatBytes(track.size_bytes)}）`;
                playBtn.addEventListener('click', () => playTrack(track, cloudStore));
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'reader-audio-cloud-del';
                delBtn.textContent = '删除';
                delBtn.setAttribute('aria-label', `删除云端曲目 ${track.title}`);
                delBtn.addEventListener('click', async () => {
                    if (cloudState.busy) return;
                    if (typeof globalThis.confirm === 'function' && !globalThis.confirm(`确定从云端删除「${track.title}」吗？`)) return;
                    cloudState.busy = true;
                    try {
                        const res = await cloudStore.remove(track);
                        if (getCurrentState().cloudId === track.id) clearLocalTrack();
                        cloudState.tracks = cloudState.tracks.filter(item => item.id !== track.id);
                        cloudState.pendingDeletions = Number(res?.pendingCount) || 0;
                        cloudState.pendingBytes = Number(res?.pendingBytes) || 0;
                        if (cloudState.quota) cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                        if (res && res.cleanupOk === false) {
                            renderCloudLibrary('曲目已移除，文件待清理（恢复连接后可重试）');
                        } else {
                            renderCloudLibrary(`已删除「${track.title}」`);
                        }
                    } catch (err) {
                        renderCloudLibrary(`删除失败：${formatCloudErr(err, '网络异常，请稍后重试')}`);
                    } finally {
                        cloudState.busy = false;
                    }
                });
                row.append(playBtn, delBtn);
                cloudListEl.append(row);
            }
            syncCloudButtons();
        }

        async function refreshCloudLibrary(note = '', force = false) {
            if (!cloudMetaEl || destroyed) return;
            const epoch = authEpoch;
            try {
                const result = await cloudStore.load(force ? {force: true} : undefined);
                if (epoch !== authEpoch || destroyed) return;
                cloudState = {...cloudState, ...result, loadError: false};
                renderCloudLibrary(note);
            } catch (err) {
                if (epoch !== authEpoch || destroyed) return;
                const knownSignedIn = Boolean(cloudState.signedIn || err?.signedIn || getKnownAuthedUserId());
                if (knownSignedIn) {
                    cloudState = {
                        ...cloudState,
                        signedIn: true,
                        ready: cloudState.tracks.length > 0,
                        userId: cloudState.userId || err?.userId || getKnownAuthedUserId(),
                        quota: cloudState.quota || err?.quota || null,
                        loadError: true,
                    };
                    const errNote = note || (cloudState.tracks.length > 0
                        ? '网络暂时异常，当前显示已加载的曲目，恢复连接后可重试同步。'
                        : `云端曲库暂时无法连接：${formatCloudErr(err, '请检查网络后点击重试')}`);
                    renderCloudLibrary(errNote);
                } else {
                    cloudState = {
                        signedIn: false,
                        ready: false,
                        userId: null,
                        tracks: [],
                        quota: null,
                        pendingDeletions: 0,
                        pendingBytes: 0,
                        unconfirmedUploads: 0,
                        pendingUploadFile: null,
                        loadError: false,
                        busy: false,
                    };
                    renderCloudLibrary();
                }
            }
        }

        cloudFileInput?.addEventListener('change', async event => {
            const file = event.target?.files?.[0];
            if (event.target) event.target.value = '';
            await uploadCloudFile(file);
        });

        const handleOnline = () => {
            if (!cloudState.signedIn || cloudState.busy) return;
            if (cloudState.loadError) {
                refreshCloudLibrary('', true);
            } else if (cloudState.pendingDeletions > 0) {
                runPendingCleanup(true);
            }
        };
        globalThis.addEventListener?.('online', handleOnline);

        unsubscribeChange = cloudStore.subscribeChange?.(change => {
            if (destroyed || !change) return;
            if (change.type === 'clear') {
                if (cloudState.signedIn) refreshCloudLibrary('', true);
                return;
            }
            if (!cloudState.userId || change.userId !== cloudState.userId) return;
            if (change.type === 'upload' && change.track) {
                cloudState.tracks = [change.track, ...cloudState.tracks.filter(item => item.id !== change.track.id)];
                cloudState.loadError = false;
                renderCloudLibrary();
            } else if (change.type === 'remove') {
                cloudState.tracks = cloudState.tracks.filter(item => item.id !== change.trackId);
                cloudState.pendingDeletions = Number(change.result?.pendingCount) || 0;
                cloudState.pendingBytes = Number(change.result?.pendingBytes) || 0;
                if (cloudState.quota) {
                    cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                }
                renderCloudLibrary();
            } else if (change.type === 'drain') {
                cloudState.pendingDeletions = Number(change.result?.remaining) || 0;
                cloudState.pendingBytes = Number(change.result?.remainingBytes) || 0;
                if (cloudState.quota) {
                    cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                }
                renderCloudLibrary();
            }
        });

        Promise.resolve(cloudStore.subscribeAuth?.((event, session) => {
            if (destroyed) return;
            const switched = event === 'SIGNED_IN' && cloudState.userId && session?.user?.id && cloudState.userId !== session.user.id;
            if (event === 'SIGNED_OUT' || switched) {
                authEpoch++;
                if (cloudFileInput) cloudFileInput.disabled = false;
                cloudState = {
                    signedIn: false,
                    ready: true,
                    userId: null,
                    tracks: [],
                    quota: null,
                    pendingDeletions: 0,
                    pendingBytes: 0,
                    unconfirmedUploads: 0,
                    pendingUploadFile: null,
                    loadError: false,
                    busy: false,
                };
                cloudStore.clearCache?.();
                if (getCurrentState().cloudId) clearLocalTrack();
                renderCloudLibrary();
            }
            if (event === 'SIGNED_IN') {
                if (!switched && cloudState.signedIn && !cloudState.loadError && cloudState.userId && session?.user?.id === cloudState.userId) {
                    return;
                }
                refreshCloudLibrary();
            }
        })).then(unsub => {
            if (destroyed) {
                unsub?.();
            } else {
                unsubscribeAuth = unsub || null;
            }
        }).catch(() => {});
        refreshCloudLibrary();
        return {
            syncCloudButtons,
            refreshCloudLibrary,
            destroy() {
                destroyed = true;
                globalThis.removeEventListener?.('online', handleOnline);
                unsubscribeAuth?.();
                unsubscribeChange?.();
                unsubscribeAuth = null;
                unsubscribeChange = null;
            },
        };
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
                mix: Object.hasOwn(sceneNames, id) ? {
                    sceneId: id,
                    mainTitle: sceneNames[id],
                    tracks: (sceneLayers[id] || []).map(([trackId, level]) => ({id: trackId, level})),
                    drift: true,
                    alpha: false,
                } : null,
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
                saveAmbientSound(sceneId);
                if (Object.hasOwn(sceneNames, sceneId)) {
                    select.value = sceneId;
                    credit();
                }
                player.play(sceneId);
                return true;
            },
            selectScene(sceneId) {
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
