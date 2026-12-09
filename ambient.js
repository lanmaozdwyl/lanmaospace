import {connectAmbientSession} from './lib/ambient-session.mjs';
import {attachMixer} from './lib/ambient-mixer.mjs?v=20261209c';
import {createAmbientCloudStore, formatBytes} from './lib/ambient-cloud.mjs?v=20261209b';
import {AMBIENT_SOUNDS, AmbientPlayer, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume} from './lib/ambient.mjs?v=20261209c';

const play = document.getElementById('ambient-master-play');
if (play) {
    const byId = id => document.getElementById(id);
    const cards = [...document.querySelectorAll('.ambient-sound-card')];
    const timers = [...document.querySelectorAll('.ambient-timer-pill')];
    let deadline = 0, timerId;
    let startedByFocus = false;
    let mixer;
    let session;
    function publishNativeAmbient(playing, label = '') {
        const detail = {playing: Boolean(playing), label: String(label || '')};
        try {
            (window.__lanmaoNativeState ??= {}).ambient = detail;
            if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('lanmao-native-ambient', {detail}));
        } catch {}
    }
    const player = new AmbientPlayer({
        createContext: () => new (window.AudioContext || window.webkitAudioContext)(),
        onState: ({state, id, message, title}) => {
            const isLocal = id === LOCAL_AMBIENT_ID;
            const sound = isLocal ? null : AMBIENT_SOUNDS.find(item => item.id === id);
            const displayTitle = sound ? sound.title : (title || player.localName || '本地音频');
            const displayDesc = sound ? sound.desc : '本地音频 · 仅本机循环播放，不上传服务器';
            mixer?.sync();
            const ambientLabel = (document.getElementById('study-form') ? '学习区' : '首页') + ' · ' + (byId('ambient-mix')?.querySelector?.('[data-main-title]')?.textContent || displayTitle);
            const active = state === 'playing' || state === 'loading';
            if (active) session?.active(ambientLabel);
            else session?.release();
            publishNativeAmbient(state === 'playing', ambientLabel);
            byId('ambient-current-title').textContent = displayTitle;
            byId('ambient-current-status').textContent = message || (state === 'loading' ? '正在加载声音，再点一次可取消…' : state === 'playing' ? displayDesc : '已暂停 · 点击播放，轻声陪伴');
            byId('ambient-play-label').textContent = state === 'loading' ? '取消加载' : state === 'playing' ? '暂停声音' : state === 'error' ? '重试播放' : '开启声音';
            byId('ambient-play-icon').textContent = active ? '⏸' : '▶';
            play.setAttribute('aria-label', byId('ambient-play-label').textContent);
            play.setAttribute('aria-pressed', String(active));
            play.classList.toggle('playing', state === 'playing');
            byId('ambient-wave').classList.toggle('active', state === 'playing');
            for (const card of cards) {
                const selected = !isLocal && card.dataset.sound === id;
                card.classList.toggle('active', selected);
                card.setAttribute('aria-checked', String(selected));
                card.tabIndex = selected || (isLocal && card === cards[0]) ? 0 : -1;
            }
            const localBar = byId('ambient-local-bar');
            const localName = byId('ambient-local-name');
            const localPlay = byId('ambient-local-play');
            const localClear = byId('ambient-local-clear');
            const hasLocal = Boolean(player.localTrack);
            if (localBar) localBar.classList?.toggle?.('active', isLocal);
            if (localName) localName.textContent = player.localName ? `自备音频：${player.localName}` : '自备伴读音乐（本机 / 云端）';
            if (localPlay) {
                localPlay.hidden = !hasLocal;
                localPlay.textContent = isLocal && state === 'playing' ? '暂停本地' : isLocal && state === 'loading' ? '取消加载' : '播放本地';
            }
            if (localClear) localClear.hidden = !hasLocal && !isLocal;
            syncCloudButtons?.();
        },
    });
    const remoteBox = byId('ambient-remote');
    if (typeof BroadcastChannel === 'function') {
        session = connectAmbientSession(() => { player.dispose(); mixer?.dispose(); startedByFocus = false; }, peer => {
            remoteBox.hidden = !peer;
            remoteBox.querySelector('span').textContent = peer ? peer.label + ' 正在另一页播放' : '';
        });
        remoteBox.querySelector('button').addEventListener('click', () => session.pauseRemote());
    }
    mixer = attachMixer(byId('ambient-mix'), player, id => playManually(id, false));
    const isActive = () => ['loading', 'playing'].includes(player.state);
    function playManually(id = player.current, toggle = true) {
        startedByFocus = false;
        saveAmbientSound(id);
        if (toggle && id === player.current && isActive()) player.pause();
        else player.play(id);
    }
    play.addEventListener('click', () => playManually());
    byId('ambient-local-file')?.addEventListener('change', event => {
        const file = event.target?.files?.[0];
        if (event.target) event.target.value = '';
        if (!file) return;
        startedByFocus = false;
        player.playFile(file);
    });
    byId('ambient-local-play')?.addEventListener('click', () => {
        if (!player.localTrack) return;
        startedByFocus = false;
        if (player.current === LOCAL_AMBIENT_ID && isActive()) player.pause();
        else player.play(LOCAL_AMBIENT_ID);
    });
    byId('ambient-local-clear')?.addEventListener('click', () => {
        startedByFocus = false;
        player.clearLocal();
    });

    const cloudPanel = byId('ambient-cloud-panel');
    const cloudQuotaEl = byId('ambient-cloud-quota');
    const cloudStatusEl = byId('ambient-cloud-status');
    const cloudListEl = byId('ambient-cloud-list');
    const cloudFileInput = byId('ambient-cloud-file');
    const cloudStore = createAmbientCloudStore();
    let cloudState = {signedIn: false, ready: true, tracks: [], quota: null, busy: false};

    function syncCloudButtons() {
        if (!cloudListEl) return;
        for (const btn of cloudListEl.querySelectorAll?.('[data-cloud-play]') || []) {
            const active = player.current === LOCAL_AMBIENT_ID && player.activeCloudId === btn.dataset.cloudPlay && ['playing', 'loading'].includes(player.state);
            btn.setAttribute('aria-pressed', String(active));
            const icon = btn.querySelector?.('[data-cloud-icon]');
            if (icon) icon.textContent = active && player.state === 'playing' ? '⏸' : active ? '⏳' : '▶';
        }
    }

    function renderCloudLibrary(note = '') {
        if (!cloudPanel) return;
        if (!cloudState.signedIn) {
            cloudPanel.hidden = true;
            if (cloudListEl) cloudListEl.replaceChildren();
            return;
        }
        cloudPanel.hidden = false;
        const q = cloudState.quota || {isOwner: false, maxTracks: 10, maxFileBytes: 20 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024};
        const usedBytes = cloudState.tracks.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
        if (cloudQuotaEl) {
            cloudQuotaEl.textContent = `已用 ${cloudState.tracks.length}/${q.maxTracks} 首 · ${formatBytes(usedBytes)}/${formatBytes(q.maxTotalBytes)}（单首 ≤ ${formatBytes(q.maxFileBytes)}${q.isOwner ? ' · 店主扩容' : ''}）`;
        }
        if (cloudStatusEl) {
            cloudStatusEl.textContent = note || (cloudState.setupNeeded
                ? '云端曲库尚未初始化：请店主在 Supabase 后台执行 supabase/ambient-tracks.sql。'
                : cloudState.tracks.length === 0 ? '暂无云端曲目 · 可点击上方「上传到云端」跨设备同步收听。' : '');
        }
        if (!cloudListEl) return;
        cloudListEl.replaceChildren();
        for (const track of cloudState.tracks) {
            const row = document.createElement('div');
            row.className = 'ambient-cloud-item';
            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'ambient-cloud-play';
            playBtn.dataset.cloudPlay = track.id;
            const icon = document.createElement('span');
            icon.dataset.cloudIcon = '1';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = '▶';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'ambient-cloud-title';
            nameSpan.textContent = track.title;
            const sizeSpan = document.createElement('small');
            sizeSpan.textContent = formatBytes(track.size_bytes);
            playBtn.append(icon, nameSpan, sizeSpan);
            playBtn.addEventListener('click', () => {
                startedByFocus = false;
                if (player.current === LOCAL_AMBIENT_ID && player.activeCloudId === track.id && isActive()) {
                    player.pause();
                    return;
                }
                player.playCloudTrack(track, async t => {
                    const {arrayBuffer} = await cloudStore.download(t);
                    return arrayBuffer;
                });
            });

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'ambient-cloud-del';
            delBtn.textContent = '删除';
            delBtn.setAttribute('aria-label', `删除云端曲目 ${track.title}`);
            delBtn.addEventListener('click', async () => {
                if (cloudState.busy) return;
                if (typeof globalThis.confirm === 'function' && !globalThis.confirm(`确定从云端删除「${track.title}」吗？`)) return;
                cloudState.busy = true;
                if (cloudStatusEl) cloudStatusEl.textContent = `正在删除「${track.title}」…`;
                try {
                    await cloudStore.remove(track);
                    if (player.activeCloudId === track.id) player.clearLocal();
                    cloudState.tracks = cloudState.tracks.filter(item => item.id !== track.id);
                    renderCloudLibrary(`已从云端删除「${track.title}」`);
                } catch (err) {
                    renderCloudLibrary(`删除失败：${err?.message || '请稍后重试'}`);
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
        if (!cloudPanel) return;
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
            if (cloudStatusEl) cloudStatusEl.textContent = '请先登录后再上传到云端。';
            return;
        }
        cloudState.busy = true;
        cloudFileInput.disabled = true;
        if (cloudPanel) cloudPanel.hidden = false;
        if (cloudStatusEl) cloudStatusEl.textContent = `正在上传「${file.name}」到私人云端…`;
        try {
            const created = await cloudStore.upload(file, cloudState.tracks, cloudState.quota);
            cloudState.tracks = [created, ...cloudState.tracks];
            renderCloudLibrary(`已上传到云端：${created.title}`);
            startedByFocus = false;
            player.playCloudTrack(created, async t => {
                const {arrayBuffer} = await cloudStore.download(t);
                return arrayBuffer;
            });
        } catch (err) {
            renderCloudLibrary(`上传失败：${err?.message || '请检查登录状态或文件大小'}`);
        } finally {
            cloudState.busy = false;
            cloudFileInput.disabled = false;
        }
    });

    cloudStore.subscribeAuth?.(event => {
        if (event === 'SIGNED_OUT') {
            cloudState = {signedIn: false, ready: true, tracks: [], quota: null, busy: false};
            cloudStore.clearCache?.();
            if (player.activeCloudId) player.clearLocal();
            renderCloudLibrary();
        } else if (event === 'SIGNED_IN') {
            refreshCloudLibrary();
        }
    });
    refreshCloudLibrary();
    cards.forEach((card, index) => {
        card.addEventListener('click', () => playManually(card.dataset.sound));
        card.addEventListener('keydown', event => {
            const delta = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[event.key];
            if (!delta && !['Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? cards.length - 1 : (index + delta + cards.length) % cards.length;
            cards[next].focus();
            playManually(cards[next].dataset.sound, false);
        });
    });
    let lastNonZeroVol = 40;

    function syncVolumeDisplay(vol) {
        const volInput = byId('ambient-volume');
        const volVal = byId('ambient-vol-value');
        const volIcon = byId('ambient-vol-icon');
        const muteBtn = byId('ambient-vol-mute');
        if (volInput && Number(volInput.value) !== vol) {
            volInput.value = String(vol);
        }
        if (volVal) {
            volVal.textContent = `${vol}%`;
        }
        if (volIcon) {
            volIcon.textContent = vol === 0 ? '🔇' : vol < 50 ? '🔉' : '🔊';
        }
        if (muteBtn) {
            muteBtn.setAttribute('aria-label', vol === 0 ? '恢复音量' : '静音声音');
            muteBtn.setAttribute('title', vol === 0 ? '恢复音量' : '静音声音');
        }
    }

    function setVol(vol, persist = true) {
        vol = normalizeAmbientVolume(vol);
        if (mixer) mixer.setVolume(vol / 100);
        else player.setVolume(vol / 100);
        syncVolumeDisplay(vol);
        if (vol > 0) lastNonZeroVol = vol;
        if (persist) saveAmbientVolume(vol);
    }

    byId('ambient-volume')?.addEventListener('input', event => setVol(Number(event.target.value)));
    byId('ambient-vol-mute')?.addEventListener('click', () => {
        const currentVal = Number(byId('ambient-volume')?.value ?? 40);
        if (currentVal > 0) {
            lastNonZeroVol = currentVal;
            setVol(0, true);
        } else {
            setVol(lastNonZeroVol || 40, true);
        }
    });

    function restorePreferences() {
        const {sound, volume} = readAmbientPreferences();
        setVol(volume, false);
        player.current = sound;
        player.notify('paused', '就绪 · 选择一种声音，低音量开始');
    }
    const clearTimer = () => {
        clearTimeout(timerId);
        deadline = 0;
        for (const pill of timers) { const active = pill.dataset.timer === '0'; pill.classList.toggle('active', active); pill.setAttribute('aria-pressed', String(active)); }
    };
    const checkTimer = () => {
        if (deadline && Date.now() >= deadline) { clearTimer(); player.pause('定时已结束 · 声音已关闭'); }
        else if (deadline) { clearTimeout(timerId); timerId = setTimeout(checkTimer, Math.min(deadline - Date.now(), 1000)); }
    };
    for (const pill of timers) pill.addEventListener('click', () => {
        clearTimer();
        const seconds = Number(pill.dataset.timer);
        for (const button of timers) { const active = button === pill; button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); }
        if (seconds > 0) { deadline = Date.now() + seconds * 1000; checkTimer(); }
    });
    document.addEventListener('visibilitychange', checkTimer);
    window.addEventListener('pageshow', event => {
        if (event.persisted) { restorePreferences(); session?.refresh(); }
        checkTimer();
    });
    window.addEventListener('pagehide', () => {
        clearTimer();
        startedByFocus = false;
        publishNativeAmbient(false, '');
        player.dispose();
        mixer?.dispose();
    });
    window.addEventListener('lanmao-native-pause-ambient', () => {
        if (isActive()) {
            startedByFocus = false;
            player.pause();
        }
    });

    const STORAGE_KEY_AMBIENT_SYNC = 'lanmao_ambient_sync_v1';

    function getAmbientSyncState() {
        const el = byId('ambient-pomodoro-sync');
        if (el && typeof el.checked === 'boolean') {
            return el.checked;
        }
        try {
            if (typeof localStorage !== 'undefined') {
                const saved = localStorage.getItem(STORAGE_KEY_AMBIENT_SYNC);
                if (saved !== null) return saved === 'true';
            }
        } catch (_) {}
        return true;
    }

    function syncAmbientSyncUI(enabled) {
        if (!enabled) startedByFocus = false;
        const check = byId('ambient-pomodoro-sync');
        if (check && check.checked !== enabled) {
            check.checked = enabled;
        }

        const focusToggle = byId('focus-ambient-toggle');
        if (focusToggle) {
            focusToggle.setAttribute('aria-pressed', String(enabled));
            focusToggle.setAttribute('title', enabled ? '伴读声音联动开关：开 (专注自动播放/休息静音)' : '伴读声音联动开关：关');
            focusToggle.classList.toggle('off', !enabled);
        }

        const pomodoroToggle = byId('pomodoro-ambient-toggle');
        if (pomodoroToggle) {
            pomodoroToggle.setAttribute('aria-pressed', String(enabled));
            pomodoroToggle.textContent = enabled ? '🎧 伴读联动: 开' : '🎧 伴读联动: 关';
            pomodoroToggle.classList.toggle('off', !enabled);
        }
    }

    function setAmbientSyncState(enabled) {
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(STORAGE_KEY_AMBIENT_SYNC, String(enabled));
            }
        } catch (_) {}
        syncAmbientSyncUI(enabled);
    }

    try {
        if (typeof localStorage !== 'undefined') {
            const savedSync = localStorage.getItem(STORAGE_KEY_AMBIENT_SYNC);
            if (savedSync !== null && byId('ambient-pomodoro-sync')) {
                byId('ambient-pomodoro-sync').checked = (savedSync === 'true');
            }
        }
    } catch (_) {}
    syncAmbientSyncUI(getAmbientSyncState());

    byId('ambient-pomodoro-sync')?.addEventListener('change', event => {
        setAmbientSyncState(event.target.checked);
    });

    window.addEventListener('lanmao-ambient-sync-changed', ({detail = {}}) => {
        if (typeof detail.enabled === 'boolean') {
            syncAmbientSyncUI(detail.enabled);
        }
    });

    window.addEventListener('lanmao-focus-state', ({detail = {}}) => {
        if (!getAmbientSyncState()) return;
        if (detail.running && detail.mode === 'focus') {
            if (detail.allowStart && !isActive() && !session?.hasRemote()) {
                startedByFocus = true;
                player.play();
            }
        } else if (startedByFocus) {
            startedByFocus = false;
            if (!isActive()) return;
            if (detail.mode === 'short-break' || detail.mode === 'long-break') {
                player.pause('☕ 专注休息中 · 伴读声音已自动静音淡出');
            } else {
                player.pause('已暂停 · 点击播放，轻声陪伴');
            }
        }
    });
    ['pomodoro-start', 'focus-main-start', 'study-focus-read', 'focus-next-pill-btn', 'pomodoro-next-btn', 'focus-ambient-toggle', 'pomodoro-ambient-toggle'].forEach(btnId => {
        byId(btnId)?.addEventListener('click', () => {
            if (getAmbientSyncState()) player.unlock?.();
        });
    });
    document.addEventListener('keydown', event => {
        if ((event.code === 'Space' || event.key === ' ') && getAmbientSyncState()) {
            player.unlock?.();
        }
    });
    const credits = byId('ambient-credits');
    for (const sound of AMBIENT_SOUNDS) {
        const line = document.createElement('p');
        line.append(`${sound.title}：`);
        sound.credits.forEach((credit, i) => {
            if (i) line.append(' ＋ ');
            const source = document.createElement('a');
            source.textContent = `${credit.title} — ${credit.author}`;
            source.href = credit.url;
            source.target = '_blank';
            source.rel = 'noopener noreferrer';
            const license = document.createElement('a');
            license.textContent = credit.license;
            license.href = credit.licenseUrl;
            license.target = '_blank';
            license.rel = 'noopener noreferrer';
            line.append(source, '（', license, credit.editor ? `；中间编辑：${credit.editor}` : '', '）');
        });
        credits.append(line);
    }
    restorePreferences();
}
