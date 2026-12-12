import {connectAmbientSession} from './lib/ambient-session.mjs';
import {attachMixer} from './lib/ambient-mixer.mjs?v=20261209c';
import {sceneNames} from './lib/ambient-scenes.mjs?v=20261209c';
import {createAmbientCloudStore, formatBytes} from './lib/ambient-cloud.mjs?v=20261212b';
import {AMBIENT_SOUNDS, AmbientPlayer, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume} from './lib/ambient.mjs?v=20261209c';

const play = document.getElementById('ambient-master-play');
if (play) {
    const byId = id => document.getElementById(id);
    const cards = [...document.querySelectorAll('.ambient-sound-card')];
    const timers = [...document.querySelectorAll('.ambient-timer-pill')];
    const mixEl = byId('ambient-mix');
    const SCENE_NAMES = typeof sceneNames !== 'undefined' ? sceneNames : {};
    const SCENE_KEYS = Object.keys(SCENE_NAMES);
    const STORAGE_KEY_AMBIENT_SYNC = 'lanmao_ambient_sync_v1';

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

    function syncTimerPills(activeSeconds) {
        for (const pill of timers) {
            const active = Number(pill.dataset.timer) === Number(activeSeconds || 0);
            pill.classList.toggle('active', active);
            pill.setAttribute('aria-pressed', String(active));
        }
    }

    function applyAmbientStateUI({state, id, message, title, hasLocal, localName, mixTitle, cloudId}) {
        const isLocal = id === LOCAL_AMBIENT_ID;
        const sound = isLocal ? null : AMBIENT_SOUNDS.find(item => item.id === id);
        const displayTitle = sound ? sound.title : (title || localName || '本地音频');
        const displayDesc = sound ? sound.desc : '本地音频 · 仅本机循环播放，不上传服务器';
        const active = state === 'playing' || state === 'loading';
        const mainTitle = mixEl?.querySelector?.('[data-main-title]')?.textContent || mixTitle || displayTitle;
        const ambientLabel = (document.getElementById('study-form') ? '学习区' : '首页') + ' · ' + mainTitle;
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
        const localNameEl = byId('ambient-local-name');
        const localPlay = byId('ambient-local-play');
        const localClear = byId('ambient-local-clear');
        if (localBar) localBar.classList?.toggle?.('active', isLocal);
        if (localNameEl) localNameEl.textContent = localName ? `自备音频：${localName}` : '自备伴读音乐（本机 / 云端）';
        if (localPlay) {
            localPlay.hidden = !hasLocal;
            localPlay.textContent = isLocal && state === 'playing' ? '暂停本地' : isLocal && state === 'loading' ? '取消加载' : '播放本地';
        }
        if (localClear) localClear.hidden = !hasLocal && !isLocal;
        return {ambientLabel, active, displayTitle, cloudId};
    }

    function setupCloudPanel({getCurrentState, playTrack, clearLocalTrack}) {
        const cloudPanel = byId('ambient-cloud-panel');
        const cloudQuotaEl = byId('ambient-cloud-quota');
        const cloudStatusEl = byId('ambient-cloud-status');
        const cloudListEl = byId('ambient-cloud-list');
        const cloudFileInput = byId('ambient-cloud-file');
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

        function syncButtons() {
            if (!cloudListEl) return;
            const cur = getCurrentState();
            for (const btn of cloudListEl.querySelectorAll?.('[data-cloud-play]') || []) {
                const active = cur.id === LOCAL_AMBIENT_ID && cur.cloudId === btn.dataset.cloudPlay && ['playing', 'loading'].includes(cur.state);
                btn.setAttribute('aria-pressed', String(active));
                const icon = btn.querySelector?.('[data-cloud-icon]');
                if (icon) icon.textContent = active && cur.state === 'playing' ? '⏸' : active ? '⏳' : '▶';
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
                    await refresh(silent ? '' : '待清理音频文件已移除并释放空间。');
                    return;
                }
                if (!silent) render('文件待清理：请恢复网络连接后再试。');
            } catch {
                if (!silent) render('文件待清理：请恢复网络连接后再试。');
            } finally {
                cloudState.busy = false;
            }
        }

        async function uploadCloudFile(file) {
            if (!file || cloudState.busy) return;
            if (!cloudState.signedIn) {
                if (cloudStatusEl) cloudStatusEl.textContent = '请先登录后再上传到云端。';
                return;
            }
            cloudState.busy = true;
            const epoch = authEpoch;
            if (cloudFileInput) cloudFileInput.disabled = true;
            if (cloudPanel) cloudPanel.hidden = false;
            if (cloudStatusEl) cloudStatusEl.textContent = `正在上传「${file.name}」…`;
            try {
                const quotaWithPending = cloudState.quota ? {...cloudState.quota, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes} : cloudState.quota;
                const created = await cloudStore.upload(file, cloudState.tracks, quotaWithPending);
                if (epoch !== authEpoch) return;
                cloudState.pendingUploadFile = null;
                cloudState.loadError = false;
                const recovered = created.recovered || cloudState.tracks.some(item => item.id === created.id);
                cloudState.tracks = [created, ...cloudState.tracks.filter(item => item.id !== created.id)];
                render(recovered ? `已确认云端曲目「${created.title}」` : `已上传到云端：${created.title}`);
                playTrack(created, cloudStore, true);
            } catch (err) {
                if (epoch !== authEpoch) return;
                cloudState.pendingUploadFile = (err?.unconfirmed || err?.retryableUpload) && !err.cleanupPending ? file : null;
                if (err?.cleanupPending) {
                    const added = err.addedPending ? 1 : 0;
                    cloudState.pendingDeletions = Math.max(cloudState.pendingDeletions + added, Number(err.pendingCount) || 1);
                    cloudState.pendingBytes = Math.max(cloudState.pendingBytes + added * file.size, Number(err.pendingBytes) || file.size);
                    render(err.message || '曲目登记失败，云端文件待清理，可能仍占用空间。');
                } else if (err?.unconfirmed) {
                    render('上传结果待确认。恢复连接后可重试。刷新页面后请先查看曲库，若没有这首，再选择同一文件。');
                } else if (err?.retryableUpload) {
                    render(err.message || '网络连接不稳定，音频上传中断。恢复连接后可点击下方重试。');
                } else {
                    render(`上传失败：${formatCloudErr(err, '请检查网络、登录状态或文件大小')}`);
                }
            } finally {
                if (epoch === authEpoch) {
                    cloudState.busy = false;
                    if (cloudFileInput) cloudFileInput.disabled = false;
                }
            }
        }

        function render(note = '') {
            if (!cloudPanel) return;
            if (!cloudState.signedIn) {
                cloudPanel.hidden = true;
                if (cloudListEl) cloudListEl.replaceChildren();
                return;
            }
            cloudPanel.hidden = false;
            const q = cloudState.quota || {isOwner: false, maxTracks: 10, maxFileBytes: 20 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024};
            const tracksBytes = cloudState.tracks.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
            const usedBytes = Math.max(tracksBytes + (cloudState.pendingBytes || 0), Number(q.usedBytes) || 0);
            if (cloudQuotaEl) {
                const pendingNote = cloudState.pendingDeletions > 0 ? ` · 含待清理 ${cloudState.pendingDeletions} 个文件` : '';
                cloudQuotaEl.textContent = `已用 ${cloudState.tracks.length}/${q.maxTracks} 首 · ${formatBytes(usedBytes)}/${formatBytes(q.maxTotalBytes)}（单首 ≤ ${formatBytes(q.maxFileBytes)}${q.isOwner ? ' · 店主扩容' : ''}${pendingNote}）`;
            }
            if (cloudStatusEl) {
                const pendingTip = cloudState.pendingDeletions > 0 ? `曲目已移除，仍有 ${cloudState.pendingDeletions} 个文件待清理（占用空间）。` : '';
                const unconfirmedTip = cloudState.unconfirmedUploads > 0 && !cloudState.pendingUploadFile
                    ? '上次有未确认的上传记录：若曲库中尚无该曲目，重新选择同一文件即可继续完成登记。'
                    : '';
                cloudStatusEl.textContent = note || pendingTip || unconfirmedTip || (cloudState.setupNeeded
                    ? '云端曲库尚未初始化：请店主在 Supabase 后台执行 supabase/ambient-tracks.sql。'
                    : cloudState.tracks.length === 0 ? '暂无云端曲目 · 可点击上方「上传到云端」跨设备同步收听。' : '');
            }
            if (!cloudListEl) return;
            cloudListEl.replaceChildren();
            if (cloudState.loadError) {
                const reloadRow = document.createElement('div');
                reloadRow.className = 'ambient-cloud-item';
                const reloadBtn = document.createElement('button');
                reloadBtn.type = 'button';
                reloadBtn.className = 'ambient-cloud-play';
                reloadBtn.textContent = '重试加载云端曲库';
                reloadBtn.addEventListener('click', () => refresh('', true));
                reloadRow.append(reloadBtn);
                cloudListEl.append(reloadRow);
            }
            if (cloudState.pendingUploadFile) {
                const retryRow = document.createElement('div');
                retryRow.className = 'ambient-cloud-item';
                const retryBtn = document.createElement('button');
                retryBtn.type = 'button';
                retryBtn.className = 'ambient-cloud-play';
                retryBtn.textContent = `重试上传「${cloudState.pendingUploadFile.name}」`;
                retryBtn.addEventListener('click', () => uploadCloudFile(cloudState.pendingUploadFile));
                const dismissBtn = document.createElement('button');
                dismissBtn.type = 'button';
                dismissBtn.className = 'ambient-cloud-del';
                dismissBtn.textContent = '忽略';
                dismissBtn.addEventListener('click', () => {
                    cloudState.pendingUploadFile = null;
                    render();
                });
                retryRow.append(retryBtn, dismissBtn);
                cloudListEl.append(retryRow);
            }
            if (cloudState.pendingDeletions > 0) {
                const cleanRow = document.createElement('div');
                cleanRow.className = 'ambient-cloud-item';
                const cleanBtn = document.createElement('button');
                cleanBtn.type = 'button';
                cleanBtn.className = 'ambient-cloud-del';
                cleanBtn.textContent = `重试清理待删文件（${cloudState.pendingDeletions}）`;
                cleanBtn.addEventListener('click', () => runPendingCleanup(false));
                cleanRow.append(cleanBtn);
                cloudListEl.append(cleanRow);
            }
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
                playBtn.addEventListener('click', () => playTrack(track, cloudStore));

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
                        const res = await cloudStore.remove(track);
                        if (getCurrentState().cloudId === track.id) clearLocalTrack();
                        cloudState.tracks = cloudState.tracks.filter(item => item.id !== track.id);
                        cloudState.pendingDeletions = Number(res?.pendingCount) || 0;
                        cloudState.pendingBytes = Number(res?.pendingBytes) || 0;
                        if (cloudState.quota) cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                        if (res && res.cleanupOk === false) {
                            render('曲目已移除，文件待清理（恢复连接后可重试）');
                        } else {
                            render(`已从云端删除「${track.title}」`);
                        }
                    } catch (err) {
                        render(`删除失败：${formatCloudErr(err, '网络异常，请稍后重试')}`);
                    } finally {
                        cloudState.busy = false;
                    }
                });
                row.append(playBtn, delBtn);
                cloudListEl.append(row);
            }
            syncButtons();
        }

        async function refresh(note = '', force = false) {
            if (!cloudPanel || destroyed) return;
            const epoch = authEpoch;
            try {
                const result = await cloudStore.load(force ? {force: true} : undefined);
                if (epoch !== authEpoch || destroyed) return;
                cloudState = {...cloudState, ...result, loadError: false};
                render(note);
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
                    render(errNote);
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
                    render();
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
                refresh('', true);
            } else if (cloudState.pendingDeletions > 0) {
                runPendingCleanup(true);
            }
        };
        globalThis.addEventListener?.('online', handleOnline);

        unsubscribeChange = cloudStore.subscribeChange?.(change => {
            if (destroyed || !change) return;
            if (change.type === 'clear') {
                if (cloudState.signedIn) refresh('', true);
                return;
            }
            if (!cloudState.userId || change.userId !== cloudState.userId) return;
            if (change.type === 'upload' && change.track) {
                cloudState.tracks = [change.track, ...cloudState.tracks.filter(item => item.id !== change.track.id)];
                cloudState.loadError = false;
                render();
            } else if (change.type === 'remove') {
                cloudState.tracks = cloudState.tracks.filter(item => item.id !== change.trackId);
                cloudState.pendingDeletions = Number(change.result?.pendingCount) || 0;
                cloudState.pendingBytes = Number(change.result?.pendingBytes) || 0;
                if (cloudState.quota) {
                    cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                }
                render();
            } else if (change.type === 'drain') {
                cloudState.pendingDeletions = Number(change.result?.remaining) || 0;
                cloudState.pendingBytes = Number(change.result?.remainingBytes) || 0;
                if (cloudState.quota) {
                    cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                }
                render();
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
                render();
            }
            if (event === 'SIGNED_IN') {
                if (!switched && cloudState.signedIn && !cloudState.loadError && cloudState.userId && session?.user?.id === cloudState.userId) {
                    return;
                }
                refresh();
            }
        })).then(unsub => {
            if (destroyed) {
                unsub?.();
            } else {
                unsubscribeAuth = unsub || null;
            }
        }).catch(() => {});
        refresh();
        return {
            syncButtons,
            refresh,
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

    function renderCreditsList() {
        const credits = byId('ambient-credits');
        if (!credits) return;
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
    }

    function syncAmbientSyncUI(enabled) {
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

    const parentHost = getParentAmbientHost();

    if (parentHost) {
        // 子框架代理模式：完全复用顶层常驻宿主播放器，切页不断音、不抢占通道。
        let latestSnap = parentHost.getSnapshot();
        const remoteBox = byId('ambient-remote');
        if (remoteBox) remoteBox.hidden = true;
        if (mixEl) {
            const mixTracks = [...(mixEl.querySelectorAll?.('.mix-track') || [])].map(row => ({
                select: row.querySelector('select'),
                level: row.querySelector('input'),
                readout: row.querySelector('[data-level]'),
            }));
            for (const row of mixTracks) {
                if (row.select && row.select.options.length <= 1) {
                    for (const sound of AMBIENT_SOUNDS) row.select.add(new Option(sound.title, sound.id));
                }
            }
            const driftEl = mixEl.querySelector('[data-drift]');
            const alphaEl = mixEl.querySelector('[data-alpha]');
            const mixPlayBtn = mixEl.querySelector('[data-mix-play]');
            const mainTitleEl = mixEl.querySelector('[data-main-title]');
            mixPlayBtn?.addEventListener('click', () => parentHost.toggle());
            for (const btn of mixEl.querySelectorAll?.('[data-scene]') || []) {
                btn.addEventListener('click', () => parentHost.playScene(btn.dataset.scene));
            }
            mixTracks.forEach((row, index) => {
                row.select?.addEventListener('change', () => parentHost.setMixTrack?.(index, row.select.value, Number(row.level?.value ?? 40)));
                row.level?.addEventListener('input', () => parentHost.setMixTrack?.(index, row.select?.value || '', Number(row.level.value)));
            });
            driftEl?.addEventListener('change', () => parentHost.setMixOptions?.({drift: driftEl.checked}));
            alphaEl?.addEventListener('change', () => parentHost.setMixOptions?.({alpha: alphaEl.checked}));
            mixEl._syncFromSnap = snap => {
                const mix = snap.mix;
                if (!mix) return;
                if (mainTitleEl) mainTitleEl.textContent = mix.mainTitle || snap.title;
                if (mixPlayBtn) {
                    const playing = snap.state === 'playing';
                    mixPlayBtn.textContent = playing ? '暂停' : snap.state === 'loading' ? '取消加载' : '播放';
                    mixPlayBtn.setAttribute('aria-label', mixPlayBtn.textContent + '声景');
                }
                if (driftEl && typeof mix.drift === 'boolean') driftEl.checked = mix.drift;
                if (alphaEl && typeof mix.alpha === 'boolean') alphaEl.checked = mix.alpha;
                if (Array.isArray(mix.tracks)) {
                    mixTracks.forEach((row, idx) => {
                        const info = mix.tracks[idx];
                        if (!info) return;
                        if (row.select) row.select.value = info.id || '';
                        if (row.level) {
                            row.level.value = String(info.level ?? 40);
                            row.level.disabled = !info.id;
                        }
                        if (row.readout) row.readout.textContent = info.id ? `${info.level}%` : '—';
                    });
                }
                for (const btn of mixEl.querySelectorAll?.('[data-scene]') || []) {
                    btn.setAttribute('aria-pressed', String(btn.dataset.scene === mix.sceneId));
                }
            };
        }

        const cloud = setupCloudPanel({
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
                parentHost.playCloudTrack(track, async t => {
                    const {arrayBuffer} = await cloudStore.download(t);
                    return arrayBuffer;
                });
            },
            clearLocalTrack: () => parentHost.clearLocal(),
        });

        function applySnapshot(snap) {
            if (!snap) return;
            latestSnap = snap;
            mixEl?._syncFromSnap?.(snap);
            applyAmbientStateUI(snap);
            syncVolumeDisplay(snap.volume ?? 40);
            syncTimerPills(snap.timerSeconds || 0);
            if (typeof snap.pomodoroSync === 'boolean') syncAmbientSyncUI(snap.pomodoroSync);
            cloud.syncButtons();
        }

        const unsubscribe = parentHost.subscribe(applySnapshot);
        play.addEventListener('click', () => parentHost.toggle());
        byId('ambient-local-file')?.addEventListener('change', event => {
            const file = event.target?.files?.[0];
            if (event.target) event.target.value = '';
            if (file) parentHost.playFile(file);
        });
        byId('ambient-local-play')?.addEventListener('click', () => {
            if (!latestSnap.hasLocal) return;
            if (latestSnap.id === LOCAL_AMBIENT_ID && ['loading', 'playing'].includes(latestSnap.state)) parentHost.pause();
            else parentHost.play(LOCAL_AMBIENT_ID, false);
        });
        byId('ambient-local-clear')?.addEventListener('click', () => parentHost.clearLocal());
        cards.forEach((card, index) => {
            card.addEventListener('click', () => parentHost.play(card.dataset.sound, true));
            card.addEventListener('keydown', event => {
                const delta = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[event.key];
                if (!delta && !['Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? cards.length - 1 : (index + delta + cards.length) % cards.length;
                cards[next].focus();
                parentHost.play(cards[next].dataset.sound, false);
            });
        });
        byId('ambient-volume')?.addEventListener('input', event => parentHost.setVolume(Number(event.target.value), true));
        byId('ambient-vol-mute')?.addEventListener('click', () => parentHost.toggleMute());
        for (const pill of timers) {
            pill.addEventListener('click', () => parentHost.setSleepTimer?.(Number(pill.dataset.timer) || 0));
        }
        byId('ambient-pomodoro-sync')?.addEventListener('change', event => parentHost.setPomodoroSync?.(event.target.checked));
        window.addEventListener('lanmao-ambient-sync-changed', ({detail = {}}) => {
            if (typeof detail.enabled === 'boolean') parentHost.setPomodoroSync?.(detail.enabled);
        });
        window.addEventListener('lanmao-focus-state', ({detail = {}}) => parentHost.handleFocusState?.(detail));
        ['pomodoro-start', 'focus-main-start', 'study-focus-read', 'focus-next-pill-btn', 'pomodoro-next-btn', 'focus-ambient-toggle', 'pomodoro-ambient-toggle'].forEach(btnId => {
            byId(btnId)?.addEventListener('click', () => parentHost.unlock?.());
        });
        document.addEventListener('keydown', event => {
            if (event.code === 'Space' || event.key === ' ') parentHost.unlock?.();
        });
        window.addEventListener('pagehide', () => {
            unsubscribe?.();
            cloud.destroy?.();
        });
        renderCreditsList();
        applySnapshot(latestSnap);
    } else {
        // 宿主模式：直接打开页面或作为顶层 App Shell 宿主运行时启动唯一伴读引擎。
        let deadline = 0, timerId;
        let timerSeconds = 0;
        let startedByFocus = false;
        let mixer;
        let session;
        let currentVolume = 40;
        let lastNonZeroVol = 40;
        let lastEvent = {state: 'paused', id: 'stream', message: '就绪 · 选择一种声音，低音量开始'};
        let cloudControl = null;
        const subscribers = new Set();

        function publishNativeAmbient(playing, label = '') {
            const detail = {playing: Boolean(playing), label: String(label || '')};
            try {
                (window.__lanmaoNativeState ??= {}).ambient = detail;
                if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('lanmao-native-ambient', {detail}));
            } catch {}
        }

        function getSnapshot() {
            const mix = mixer?.getSnapshot?.() || null;
            const isLocal = lastEvent.id === LOCAL_AMBIENT_ID;
            const sound = isLocal ? null : AMBIENT_SOUNDS.find(item => item.id === lastEvent.id);
            const displayTitle = sound ? sound.title : (lastEvent.title || player.localName || '本地音频');
            return {
                state: player.state,
                id: player.current,
                title: mix?.sceneId && SCENE_NAMES[mix.sceneId] ? SCENE_NAMES[mix.sceneId] : displayTitle,
                trackTitle: displayTitle,
                message: lastEvent.message,
                volume: currentVolume,
                muted: currentVolume === 0,
                hasLocal: Boolean(player.localTrack),
                localName: player.localName || '',
                cloudId: player.activeCloudId || null,
                timerSeconds,
                pomodoroSync: getAmbientSyncState(),
                mix,
            };
        }

        function emitHostSnapshot() {
            if (!subscribers.size) return;
            const snap = getSnapshot();
            for (const fn of subscribers) {
                try { fn(snap); } catch {}
            }
        }

        const player = new AmbientPlayer({
            createContext: () => new (window.AudioContext || window.webkitAudioContext)(),
            onState: ({state, id, message, title}) => {
                lastEvent = {state, id, message, title};
                mixer?.sync();
                const {ambientLabel, active} = applyAmbientStateUI({
                    state,
                    id,
                    message,
                    title,
                    hasLocal: Boolean(player.localTrack),
                    localName: player.localName,
                });
                if (active) session?.active(ambientLabel);
                else session?.release();
                publishNativeAmbient(state === 'playing', ambientLabel);
                cloudControl?.syncButtons?.();
                emitHostSnapshot();
            },
        });
        player.onMixChange = () => emitHostSnapshot();

        const remoteBox = byId('ambient-remote');
        if (typeof BroadcastChannel === 'function') {
            session = connectAmbientSession(() => { player.dispose(); mixer?.dispose(); startedByFocus = false; emitHostSnapshot(); }, peer => {
                remoteBox.hidden = !peer;
                remoteBox.querySelector('span').textContent = peer ? peer.label + ' 正在另一页播放' : '';
            });
            remoteBox.querySelector('button').addEventListener('click', () => session.pauseRemote());
        }
        mixer = attachMixer(mixEl, player, id => playManually(id, false));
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

        cloudControl = setupCloudPanel({
            getCurrentState: () => ({
                state: player.state,
                id: player.current,
                cloudId: player.activeCloudId,
            }),
            playTrack: (track, cloudStore, forcePlay = false) => {
                startedByFocus = false;
                if (!forcePlay && player.current === LOCAL_AMBIENT_ID && player.activeCloudId === track.id && isActive()) {
                    player.pause();
                    return;
                }
                player.playCloudTrack(track, async t => {
                    const {arrayBuffer} = await cloudStore.download(t);
                    return arrayBuffer;
                });
            },
            clearLocalTrack: () => player.clearLocal(),
        });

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

        function setVol(vol, persist = true) {
            vol = normalizeAmbientVolume(vol);
            currentVolume = vol;
            if (mixer) mixer.setVolume(vol / 100);
            else player.setVolume(vol / 100);
            syncVolumeDisplay(vol);
            if (vol > 0) lastNonZeroVol = vol;
            if (persist) saveAmbientVolume(vol);
            emitHostSnapshot();
        }

        function toggleMute() {
            if (currentVolume > 0) {
                lastNonZeroVol = currentVolume;
                setVol(0, true);
            } else {
                setVol(lastNonZeroVol || 40, true);
            }
        }

        byId('ambient-volume')?.addEventListener('input', event => setVol(Number(event.target.value)));
        byId('ambient-vol-mute')?.addEventListener('click', toggleMute);

        function restorePreferences() {
            const {sound, volume} = readAmbientPreferences();
            setVol(volume, false);
            player.current = sound;
            player.notify('paused', '就绪 · 选择一种声音，低音量开始');
        }
        const clearTimer = () => {
            clearTimeout(timerId);
            deadline = 0;
            timerSeconds = 0;
            syncTimerPills(0);
        };
        const checkTimer = () => {
            if (deadline && Date.now() >= deadline) { clearTimer(); player.pause('定时已结束 · 声音已关闭'); }
            else if (deadline) { clearTimeout(timerId); timerId = setTimeout(checkTimer, Math.min(deadline - Date.now(), 1000)); }
        };
        function setSleepTimer(seconds) {
            clearTimer();
            timerSeconds = Number(seconds) || 0;
            syncTimerPills(timerSeconds);
            if (timerSeconds > 0) { deadline = Date.now() + timerSeconds * 1000; checkTimer(); }
            emitHostSnapshot();
        }
        for (const pill of timers) pill.addEventListener('click', () => setSleepTimer(Number(pill.dataset.timer)));
        document.addEventListener('visibilitychange', checkTimer);
        window.addEventListener('pageshow', event => {
            if (event.persisted) { restorePreferences(); session?.refresh(); }
            checkTimer();
        });
        window.addEventListener('pagehide', () => {
            clearTimer();
            startedByFocus = false;
            publishNativeAmbient(false, '');
            cloudControl?.destroy?.();
            player.dispose();
            mixer?.dispose();
        });
        window.addEventListener('lanmao-native-pause-ambient', () => {
            if (isActive()) {
                startedByFocus = false;
                player.pause();
            }
        });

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

        function setAmbientSyncState(enabled) {
            if (!enabled) startedByFocus = false;
            try {
                if (typeof localStorage !== 'undefined') {
                    localStorage.setItem(STORAGE_KEY_AMBIENT_SYNC, String(enabled));
                }
            } catch (_) {}
            syncAmbientSyncUI(enabled);
            emitHostSnapshot();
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
                if (!detail.enabled) startedByFocus = false;
                syncAmbientSyncUI(detail.enabled);
                emitHostSnapshot();
            }
        });

        function handleFocusState(detail = {}) {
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
        }
        window.addEventListener('lanmao-focus-state', ({detail = {}}) => handleFocusState(detail));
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

        renderCreditsList();
        restorePreferences();

        const hostController = {
            getSnapshot,
            subscribe(fn) {
                if (typeof fn !== 'function') return () => {};
                subscribers.add(fn);
                try { fn(getSnapshot()); } catch {}
                return () => subscribers.delete(fn);
            },
            toggle() {
                if (player.current === LOCAL_AMBIENT_ID && isActive()) {
                    startedByFocus = false;
                    player.pause();
                } else if (player.current === LOCAL_AMBIENT_ID && player.localTrack) {
                    startedByFocus = false;
                    player.play(LOCAL_AMBIENT_ID);
                } else {
                    playManually(player.current, true);
                }
            },
            play(id, toggle = false) {
                playManually(id, toggle);
            },
            playScene(sceneId) {
                startedByFocus = false;
                if (mixer?.applyScene?.(sceneId, true)) return true;
                playManually(sceneId, false);
                return true;
            },
            selectScene(sceneId) {
                if (!Object.hasOwn(SCENE_NAMES, sceneId)) return;
                if (isActive() || player.current === LOCAL_AMBIENT_ID) {
                    if (isActive()) this.playScene(sceneId);
                    else {
                        saveAmbientSound(sceneId);
                        mixer?.applyScene?.(sceneId, false);
                    }
                } else {
                    saveAmbientSound(sceneId);
                    mixer?.applyScene?.(sceneId, false);
                }
            },
            cycleScene() {
                if (!SCENE_KEYS.length) return null;
                const snap = getSnapshot();
                const curScene = snap.mix?.sceneId || (Object.hasOwn(SCENE_NAMES, player.current) ? player.current : '');
                const idx = SCENE_KEYS.indexOf(curScene);
                const nextId = SCENE_KEYS[(idx + 1) % SCENE_KEYS.length];
                this.playScene(nextId);
                return nextId;
            },
            pause(msg) {
                startedByFocus = false;
                player.pause(msg);
            },
            setVolume(vol, persist = true) {
                setVol(vol, persist);
            },
            toggleMute,
            setMixTrack(index, id, level) {
                mixer?.setTrack?.(index, id, level);
            },
            setMixOptions(opts) {
                mixer?.setOptions?.(opts);
            },
            setSleepTimer,
            setPomodoroSync(enabled) {
                setAmbientSyncState(Boolean(enabled));
            },
            handleFocusState,
            unlock() {
                player.unlock?.();
            },
            playFile(file) {
                startedByFocus = false;
                return player.playFile(file);
            },
            playCloudTrack(track, loader) {
                startedByFocus = false;
                return player.playCloudTrack(track, loader);
            },
            clearLocal() {
                startedByFocus = false;
                player.clearLocal();
            },
        };
        try {
            window.__lanmaoAmbientHost = hostController;
            if (window.top && window.top !== window && window.top.location?.origin === window.location?.origin && !window.top.__lanmaoAmbientHost) {
                window.top.__lanmaoAmbientHost = hostController;
                if (typeof CustomEvent === 'function') {
                    window.top.dispatchEvent?.(new CustomEvent('lanmao-ambient-host-ready'));
                }
            }
        } catch {}
    }
}
