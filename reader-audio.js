import {sceneLayers, sceneNames} from './lib/ambient-scenes.mjs?v=20261209c';
import {ReaderScene} from './lib/reader-scene.mjs?v=20261209c';
import {connectAmbientSession} from './lib/ambient-session.mjs';
import {installViewport} from './lib/viewport.mjs';
installViewport();
import {createAmbientCloudStore, formatBytes} from './lib/ambient-cloud.mjs?v=20261209b';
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
        onState: ({state, message, id, title: stateTitle}) => {
            const isLocal = id === LOCAL_AMBIENT_ID;
            const title = isLocal ? (stateTitle || player.localName || '本地音频') : sceneNames[id];
            const active = ['loading', 'playing'].includes(state);
            if (active) session?.active('阅读器 · ' + title);
            else session?.release();
            publishNativeAmbient(state === 'playing', '阅读器 · ' + title);
            const st = byId('reader-noise-state');
            if (st) st.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '关';
            const shelfBadge = byId('shelf-noise-badge');
            if (shelfBadge) shelfBadge.textContent = state === 'playing' ? '开' : state === 'loading' ? '载入' : '声音';
            toggle.textContent = state === 'loading' ? '取消加载' : state === 'playing' ? '暂停声音' : state === 'error' ? '重试播放' : '播放声音';
            toggle.setAttribute('aria-pressed', String(active));
            status.textContent = message || (state === 'playing'
                ? `${title} · ${isLocal ? '本地音频循环播放中' : '三层声景播放中'}`
                : state === 'loading' ? '正在加载声音…' : '已暂停 · 选择喜欢的声音，低音量开始');
            if (localNameEl) {
                localNameEl.textContent = player.localName ? `自备音频：${player.localName}` : '自备音频：未选择（支持上传到私人云端）';
            }
            if (localClearBtn) {
                localClearBtn.hidden = !player.hasLocal && !isLocal;
            }
            syncCloudButtons?.();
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
            else player.current = select.value;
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

    const cloudStore = createAmbientCloudStore();
    let cloudState = {signedIn: false, ready: true, tracks: [], quota: null, busy: false};

    function syncCloudButtons() {
        if (!cloudListEl) return;
        for (const btn of cloudListEl.querySelectorAll?.('[data-cloud-play]') || []) {
            const active = player.current === LOCAL_AMBIENT_ID && player.activeCloudId === btn.dataset.cloudPlay && ['playing', 'loading'].includes(player.state);
            btn.setAttribute('aria-pressed', String(active));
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
        const usedBytes = cloudState.tracks.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
        if (cloudQuotaEl) {
            cloudQuotaEl.textContent = `云端 ${cloudState.tracks.length}/${q.maxTracks} 首 · ${formatBytes(usedBytes)}/${formatBytes(q.maxTotalBytes)}${q.isOwner ? '（店主扩容）' : ''}`;
        }
        if (cloudStatusEl) {
            cloudStatusEl.textContent = note || (cloudState.setupNeeded
                ? '云端曲库尚未初始化：请店主执行 supabase/ambient-tracks.sql。'
                : cloudState.tracks.length === 0 ? '暂无云端曲目' : '');
        }
        if (!cloudListEl) return;
        cloudListEl.replaceChildren();
        for (const track of cloudState.tracks) {
            const row = document.createElement('div');
            row.className = 'reader-audio-cloud-item';
            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'reader-audio-cloud-play';
            playBtn.dataset.cloudPlay = track.id;
            playBtn.textContent = `${track.title}（${formatBytes(track.size_bytes)}）`;
            playBtn.addEventListener('click', () => {
                if (player.current === LOCAL_AMBIENT_ID && player.activeCloudId === track.id && ['playing', 'loading'].includes(player.state)) {
                    player.pause();
                    return;
                }
                player.playCloudTrack?.(track, async t => {
                    const {arrayBuffer} = await cloudStore.download(t);
                    return arrayBuffer;
                });
            });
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
                    await cloudStore.remove(track);
                    if (player.activeCloudId === track.id) player.clearLocal?.();
                    cloudState.tracks = cloudState.tracks.filter(item => item.id !== track.id);
                    renderCloudLibrary(`已删除「${track.title}」`);
                } catch (err) {
                    renderCloudLibrary(`删除失败：${err?.message || '请重试'}`);
                } finally {
                    cloudState.busy = false;
                }
            });
            row.append(playBtn, delBtn);
            cloudListEl.append(row);
        }
        syncCloudButtons();
    }

    async function refreshCloudLibrary() {
        if (!cloudMetaEl) return;
        try {
            const result = await cloudStore.load();
            cloudState = {...cloudState, ...result};
            renderCloudLibrary();
        } catch {
            cloudState = {signedIn: false, ready: false, tracks: [], quota: null, busy: false};
            renderCloudLibrary();
        }
    }

    cloudFileInput?.addEventListener('change', async event => {
        const file = event.target?.files?.[0];
        if (event.target) event.target.value = '';
        if (!file || cloudState.busy) return;
        if (!cloudState.signedIn) {
            if (cloudMetaEl) cloudMetaEl.hidden = false;
            if (cloudStatusEl) cloudStatusEl.textContent = '请先登录后再上传到云端。';
            return;
        }
        cloudState.busy = true;
        cloudFileInput.disabled = true;
        if (cloudMetaEl) cloudMetaEl.hidden = false;
        if (cloudStatusEl) cloudStatusEl.textContent = `正在上传「${file.name}」…`;
        try {
            const created = await cloudStore.upload(file, cloudState.tracks, cloudState.quota);
            cloudState.tracks = [created, ...cloudState.tracks];
            renderCloudLibrary(`已上传：${created.title}`);
            player.playCloudTrack?.(created, async t => {
                const {arrayBuffer} = await cloudStore.download(t);
                return arrayBuffer;
            });
        } catch (err) {
            renderCloudLibrary(`上传失败：${err?.message || '请稍后重试'}`);
        } finally {
            cloudState.busy = false;
            cloudFileInput.disabled = false;
        }
    });

    cloudStore.subscribeAuth?.(event => {
        if (event === 'SIGNED_OUT') {
            cloudState = {signedIn: false, ready: true, tracks: [], quota: null, busy: false};
            cloudStore.clearCache?.();
            if (player.activeCloudId) player.clearLocal?.();
            renderCloudLibrary();
        } else if (event === 'SIGNED_IN') {
            refreshCloudLibrary();
        }
    });
    refreshCloudLibrary();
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
