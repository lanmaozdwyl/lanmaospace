import {createAmbientCloudStore as defaultCreateStore, formatBytes as defaultFormatBytes} from './ambient-cloud.mjs?v=20261212f';

const DEFAULT_LOCAL_AMBIENT_ID = '__local__';

function initialCloudState(ready = true) {
    return {
        signedIn: false,
        ready,
        userId: null,
        tracks: [],
        quota: null,
        pendingDeletions: 0,
        pendingBytes: 0,
        unconfirmedUploads: 0,
        pendingUploadFile: null,
        quotaUnknown: false,
        pendingUnknown: false,
        loadError: false,
        busy: false,
    };
}

export function attachAmbientCloudPanel({
    doc = globalThis.document,
    win = globalThis.window,
    createStore = defaultCreateStore,
    formatBytes = defaultFormatBytes,
    localAmbientId = DEFAULT_LOCAL_AMBIENT_ID,
    elements = {},
    classes = {},
    variant = 'ambient',
    getCurrentState,
    playTrack,
    clearLocalTrack,
}) {
    const {
        panel: cloudPanel,
        quotaEl: cloudQuotaEl,
        statusEl: cloudStatusEl,
        listEl: cloudListEl,
        fileInput: cloudFileInput,
    } = elements;
    const itemClass = classes.item || (variant === 'reader' ? 'reader-audio-cloud-item' : 'ambient-cloud-item');
    const playClass = classes.playBtn || (variant === 'reader' ? 'reader-audio-cloud-play' : 'ambient-cloud-play');
    const delClass = classes.delBtn || (variant === 'reader' ? 'reader-audio-cloud-del' : 'ambient-cloud-del');
    const titleClass = classes.titleSpan || 'ambient-cloud-title';

    const cloudStore = createStore();
    let authEpoch = 0;
    let refreshId = 0;
    const isCurrent = epoch => !destroyed && epoch === authEpoch;
    let cloudState = initialCloudState(true);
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
            const topWin = win?.top || win;
            if (topWin && topWin.location?.origin === win?.location?.origin) {
                return topWin.__lanmaoAuthedUserId || null;
            }
        } catch {}
        return null;
    }

    function syncButtons() {
        if (!cloudListEl) return;
        const cur = getCurrentState();
        for (const btn of cloudListEl.querySelectorAll?.('[data-cloud-play]') || []) {
            const active = cur.id === localAmbientId && cur.cloudId === btn.dataset.cloudPlay && ['playing', 'loading'].includes(cur.state);
            btn.setAttribute('aria-pressed', String(active));
            const icon = btn.querySelector?.('[data-cloud-icon]');
            if (icon) icon.textContent = active && cur.state === 'playing' ? '⏸' : active ? '⏳' : '▶';
        }
    }

    async function runPendingCleanup(silent = false) {
        if (cloudState.busy || !cloudState.signedIn || !cloudStore.drainPendingDeletions) return;
        const epoch = authEpoch;
        cloudState.busy = true;
        if (!silent && cloudStatusEl) cloudStatusEl.textContent = '正在重试清理待删音频文件…';
        try {
            const res = await cloudStore.drainPendingDeletions();
            if (!isCurrent(epoch)) return;
            if (!res?.unknown) {
                cloudState.pendingDeletions = Number(res?.remaining) || 0;
                cloudState.pendingBytes = Number(res?.remainingBytes) || 0;
                cloudState.pendingUnknown = false;
                if (cloudState.quota) {
                    cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                }
            } else {
                cloudState.pendingUnknown = true;
            }
            if (res?.ok) {
                cloudState.busy = false;
                await refresh(silent ? '' : '待清理音频文件已移除并释放空间。', true);
                return;
            }
            if (!silent) render('文件待清理：请恢复网络连接后再试。');
        } catch {
            if (isCurrent(epoch) && !silent) render('文件待清理：请恢复网络连接后再试。');
        } finally {
            if (isCurrent(epoch)) cloudState.busy = false;
        }
    }

    async function uploadCloudFile(file) {
        if (!file || cloudState.busy) return;
        if (!cloudState.signedIn) {
            if (variant === 'reader' && cloudPanel) cloudPanel.hidden = false;
            if (cloudStatusEl) cloudStatusEl.textContent = '请先登录后再上传到云端。';
            return;
        }
        cloudState.busy = true;
        const epoch = authEpoch;
        if (cloudFileInput) cloudFileInput.disabled = true;
        if (cloudPanel) cloudPanel.hidden = false;
        if (cloudStatusEl) cloudStatusEl.textContent = `正在上传「${file.name}」…`;
        try {
            const quotaWithPending = cloudState.quota
                ? {...cloudState.quota, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes}
                : cloudState.quota;
            const created = await cloudStore.upload(file, cloudState.tracks, quotaWithPending);
            if (!isCurrent(epoch)) return;
            cloudState.pendingUploadFile = null;
            cloudState.loadError = false;
            const recovered = created.recovered || cloudState.tracks.some(item => item.id === created.id);
            cloudState.tracks = [created, ...cloudState.tracks.filter(item => item.id !== created.id)];
            const okText = recovered
                ? `已确认云端曲目「${created.title}」`
                : (variant === 'reader' ? `已上传：${created.title}` : `已上传到云端：${created.title}`);
            render(okText);
            playTrack(created, cloudStore, true);
        } catch (err) {
            if (!isCurrent(epoch)) return;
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
            if (isCurrent(epoch)) {
                cloudState.busy = false;
                if (cloudFileInput) cloudFileInput.disabled = false;
            }
        }
    }

    function render(note = '') {
        if (!cloudPanel || destroyed) return;
        if (!cloudState.signedIn) {
            if (cloudStatusEl) cloudStatusEl.textContent = '';
            if (cloudQuotaEl) cloudQuotaEl.textContent = '';
            cloudPanel.hidden = true;
            if (cloudListEl) cloudListEl.replaceChildren();
            return;
        }
        cloudPanel.hidden = false;
        const q = cloudState.quota || {isOwner: false, maxTracks: 10, maxFileBytes: 20 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024};
        const tracksBytes = cloudState.tracks.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
        const usedBytes = Math.max(tracksBytes + (cloudState.pendingBytes || 0), Number(q.usedBytes) || 0);
        if (cloudQuotaEl) {
            const unknownSuffix = cloudState.quotaUnknown || cloudState.pendingUnknown ? ' · 容量待同步' : '';
            if (variant === 'reader') {
                const pendingNote = cloudState.pendingDeletions > 0 ? ` · 待清理 ${cloudState.pendingDeletions} 首` : '';
                cloudQuotaEl.textContent = `云端 ${cloudState.tracks.length}/${q.maxTracks} 首 · ${formatBytes(usedBytes)}/${formatBytes(q.maxTotalBytes)}${q.isOwner ? '（店主扩容）' : ''}${pendingNote}${unknownSuffix}`;
            } else {
                const pendingNote = cloudState.pendingDeletions > 0 ? ` · 含待清理 ${cloudState.pendingDeletions} 个文件` : '';
                cloudQuotaEl.textContent = `已用 ${cloudState.tracks.length}/${q.maxTracks} 首 · ${formatBytes(usedBytes)}/${formatBytes(q.maxTotalBytes)}（单首 ≤ ${formatBytes(q.maxFileBytes)}${q.isOwner ? ' · 店主扩容' : ''}${pendingNote}${unknownSuffix}）`;
            }
        }
        if (cloudStatusEl) {
            const pendingTip = cloudState.pendingDeletions > 0
                ? (variant === 'reader'
                    ? `曲目已移除，${cloudState.pendingDeletions} 个文件待清理。`
                    : `曲目已移除，仍有 ${cloudState.pendingDeletions} 个文件待清理（占用空间）。`)
                : '';
            const unconfirmedTip = cloudState.unconfirmedUploads > 0 && !cloudState.pendingUploadFile
                ? '上次有未确认的上传记录：若曲库中尚无该曲目，重新选择同一文件即可继续完成登记。'
                : '';
            const setupTip = variant === 'reader'
                ? '云端曲库尚未初始化：请店主执行 supabase/ambient-tracks.sql。'
                : '云端曲库尚未初始化：请店主在 Supabase 后台执行 supabase/ambient-tracks.sql。';
            const emptyTip = variant === 'reader'
                ? '暂无云端曲目'
                : '暂无云端曲目 · 可点击上方「上传到云端」跨设备同步收听。';
            cloudStatusEl.textContent = note || pendingTip || unconfirmedTip || (cloudState.setupNeeded
                ? setupTip
                : cloudState.tracks.length === 0 ? emptyTip : '');
        }
        if (!cloudListEl) return;
        cloudListEl.replaceChildren();
        if (cloudState.loadError) {
            const reloadRow = doc.createElement('div');
            reloadRow.className = itemClass;
            const reloadBtn = doc.createElement('button');
            reloadBtn.type = 'button';
            reloadBtn.className = playClass;
            reloadBtn.textContent = '重试加载云端曲库';
            reloadBtn.addEventListener('click', () => refresh('', true));
            reloadRow.append(reloadBtn);
            cloudListEl.append(reloadRow);
        }
        if (cloudState.pendingUploadFile) {
            const retryRow = doc.createElement('div');
            retryRow.className = itemClass;
            const retryBtn = doc.createElement('button');
            retryBtn.type = 'button';
            retryBtn.className = playClass;
            retryBtn.textContent = `重试上传「${cloudState.pendingUploadFile.name}」`;
            retryBtn.addEventListener('click', () => uploadCloudFile(cloudState.pendingUploadFile));
            const dismissBtn = doc.createElement('button');
            dismissBtn.type = 'button';
            dismissBtn.className = delClass;
            dismissBtn.textContent = '忽略';
            dismissBtn.addEventListener('click', () => {
                cloudState.pendingUploadFile = null;
                render();
            });
            retryRow.append(retryBtn, dismissBtn);
            cloudListEl.append(retryRow);
        }
        if (cloudState.pendingDeletions > 0) {
            const cleanRow = doc.createElement('div');
            cleanRow.className = itemClass;
            const cleanBtn = doc.createElement('button');
            cleanBtn.type = 'button';
            cleanBtn.className = delClass;
            cleanBtn.textContent = `重试清理待删文件（${cloudState.pendingDeletions}）`;
            cleanBtn.addEventListener('click', () => runPendingCleanup(false));
            cleanRow.append(cleanBtn);
            cloudListEl.append(cleanRow);
        }
        for (const track of cloudState.tracks) {
            const row = doc.createElement('div');
            row.className = itemClass;
            const playBtn = doc.createElement('button');
            playBtn.type = 'button';
            playBtn.className = playClass;
            playBtn.dataset.cloudPlay = track.id;
            if (variant === 'reader') {
                playBtn.textContent = `${track.title}（${formatBytes(track.size_bytes)}）`;
            } else {
                const icon = doc.createElement('span');
                icon.dataset.cloudIcon = '1';
                icon.setAttribute('aria-hidden', 'true');
                icon.textContent = '▶';
                const nameSpan = doc.createElement('span');
                nameSpan.className = titleClass;
                nameSpan.textContent = track.title;
                const sizeSpan = doc.createElement('small');
                sizeSpan.textContent = formatBytes(track.size_bytes);
                playBtn.append(icon, nameSpan, sizeSpan);
            }
            playBtn.addEventListener('click', () => playTrack(track, cloudStore));

            const delBtn = doc.createElement('button');
            delBtn.type = 'button';
            delBtn.className = delClass;
            delBtn.textContent = '删除';
            delBtn.setAttribute('aria-label', `删除云端曲目 ${track.title}`);
            delBtn.addEventListener('click', async () => {
                if (cloudState.busy) return;
                if (typeof globalThis.confirm === 'function' && !globalThis.confirm(`确定从云端删除「${track.title}」吗？`)) return;
                const epoch = authEpoch;
                cloudState.busy = true;
                if (variant !== 'reader' && cloudStatusEl) cloudStatusEl.textContent = `正在删除「${track.title}」…`;
                try {
                    const res = await cloudStore.remove(track);
                    if (!isCurrent(epoch)) return;
                    if (getCurrentState().cloudId === track.id) clearLocalTrack();
                    cloudState.tracks = cloudState.tracks.filter(item => item.id !== track.id);
                    cloudState.pendingDeletions = Number(res?.pendingCount) || 0;
                    cloudState.pendingBytes = Number(res?.pendingBytes) || 0;
                    if (cloudState.quota) {
                        cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                    }
                    if (res && res.cleanupOk === false) {
                        render('曲目已移除，文件待清理（恢复连接后可重试）');
                    } else {
                        render(variant === 'reader' ? `已删除「${track.title}」` : `已从云端删除「${track.title}」`);
                    }
                } catch (err) {
                    if (isCurrent(epoch)) render(`删除失败：${formatCloudErr(err, '网络异常，请稍后重试')}`);
                } finally {
                    if (isCurrent(epoch)) cloudState.busy = false;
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
        const id = ++refreshId;
        try {
            const result = await cloudStore.load(force ? {force: true} : undefined);
            if (!isCurrent(epoch) || id !== refreshId) return;
            if ((cloudState.userId && cloudState.userId !== result.userId) || !result.signedIn) {
                authEpoch++;
                if (cloudFileInput) cloudFileInput.disabled = false;
                if (getCurrentState().cloudId) clearLocalTrack();
                cloudState = initialCloudState();
            }
            cloudState = {...cloudState, ...result, loadError: false};
            render(note);
        } catch (err) {
            if (!isCurrent(epoch) || id !== refreshId || err?.code === 'STALE_AUDIO_SESSION') return;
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
                cloudState = initialCloudState(false);
                render();
            }
        }
    }

    const handleFileChange = async event => {
        if (destroyed) return;
        const file = event.target?.files?.[0];
        if (event.target) event.target.value = '';
        await uploadCloudFile(file);
    };
    cloudFileInput?.addEventListener('change', handleFileChange);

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
            if (!change.authChange && cloudState.signedIn) refresh('', true);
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
            if (!change.result?.unknown) {
                cloudState.pendingDeletions = Number(change.result?.remaining) || 0;
                cloudState.pendingBytes = Number(change.result?.remainingBytes) || 0;
                cloudState.pendingUnknown = false;
                if (cloudState.quota) {
                    cloudState.quota = {...cloudState.quota, usedBytes: undefined, pendingDeletions: cloudState.pendingDeletions, pendingBytes: cloudState.pendingBytes};
                }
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
            cloudState = initialCloudState(true);
            cloudStore.clearCache?.({authChange: true});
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
        syncCloudButtons: syncButtons,
        refresh,
        refreshCloudLibrary: refresh,
        destroy() {
            destroyed = true;
            cloudFileInput?.removeEventListener?.('change', handleFileChange);
            globalThis.removeEventListener?.('online', handleOnline);
            unsubscribeAuth?.();
            unsubscribeChange?.();
            unsubscribeAuth = null;
            unsubscribeChange = null;
        },
    };
}
