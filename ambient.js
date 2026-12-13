import {connectAmbientSession} from './lib/ambient-session.mjs';
import {attachMixer} from './lib/ambient-mixer.mjs?v=20261213i';
import {sceneNames} from './lib/ambient-scenes.mjs?v=20261209c';
import {createAmbientCloudStore, formatBytes} from './lib/ambient-cloud.mjs?v=20261212f';
import {attachAmbientCloudPanel} from './lib/ambient-cloud-ui.mjs?v=20261212f';
import {AMBIENT_SOUNDS, AmbientPlayer, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume, sleepFadeFactor} from './lib/ambient.mjs?v=20261213h';
import {recommendSoundscape} from './lib/ambient-recommend.mjs?v=20261213f';
import {attachAmbientVisual} from './lib/ambient-visual.mjs?v=20261213h';
import {formatPanLabel, formatDepthLabel} from './lib/ambient-spatial.mjs?v=20261213h';

const play = document.getElementById('ambient-master-play');
if (play) {
    const byId = id => document.getElementById(id);
    const cards = [...document.querySelectorAll('.ambient-sound-card')];
    const timers = [...document.querySelectorAll('.ambient-timer-pill')];
    const mixEl = byId('ambient-mix');
    const visualCtrl = typeof attachAmbientVisual === 'function' ? attachAmbientVisual(mixEl?.querySelector?.('[data-visual-canvas]')) : null;
    const SCENE_NAMES = typeof sceneNames !== 'undefined' ? sceneNames : {};
    const SCENE_KEYS = Object.keys(SCENE_NAMES);
    const STORAGE_KEY_AMBIENT_SYNC = 'lanmao_ambient_sync_v1';

    function formatCountdown(sec) {
        const s = Math.max(0, Math.ceil(Number(sec) || 0));
        const mm = String(Math.floor(s / 60)).padStart(2, '0');
        const ss = String(s % 60).padStart(2, '0');
        return `${mm}:${ss}`;
    }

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

    function applyAmbientStateUI({state, id, message, title, hasLocal, localName, mixTitle, cloudId, sleepFading, sleepRemainingSec, mix}) {
        const isLocal = id === LOCAL_AMBIENT_ID;
        const sound = isLocal ? null : AMBIENT_SOUNDS.find(item => item.id === id);
        const displayTitle = sound ? sound.title : (title || localName || '本地音频');
        const displayDesc = sound ? sound.desc : '本地音频 · 仅本机循环播放，不上传服务器';
        const active = state === 'playing' || state === 'loading';
        const mainTitle = mixEl?.querySelector?.('[data-main-title]')?.textContent || mixTitle || displayTitle;
        const ambientLabel = (document.getElementById('study-form') ? '学习区' : '首页') + ' · ' + mainTitle;
        const playingDesc = sleepFading && sleepRemainingSec > 0
            ? `定时渐弱中 · ${formatCountdown(sleepRemainingSec)} 后关闭`
            : (!isLocal && mix?.weather && mix.weatherStage ? `${displayDesc} · ${mix.weatherStage}` : displayDesc);
        byId('ambient-current-title').textContent = displayTitle;
        byId('ambient-current-status').textContent = message || (state === 'loading' ? '正在加载声音，再点一次可取消…' : state === 'playing' ? playingDesc : '已暂停 · 点击播放，轻声陪伴');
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
        return attachAmbientCloudPanel({
            doc: document,
            win: window,
            createStore: createAmbientCloudStore,
            formatBytes,
            localAmbientId: LOCAL_AMBIENT_ID,
            variant: 'ambient',
            elements: {
                panel: byId('ambient-cloud-panel'),
                quotaEl: byId('ambient-cloud-quota'),
                statusEl: byId('ambient-cloud-status'),
                listEl: byId('ambient-cloud-list'),
                fileInput: byId('ambient-cloud-file'),
            },
            getCurrentState,
            playTrack,
            clearLocalTrack,
        });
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
        const unbind = mixEl && parentHost.bindMixPanel?.(mixEl);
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
            const arcEl = mixEl.querySelector('[data-focus-arc]');
            const arcNote = mixEl.querySelector('[data-arc-note]');
            const weatherEl = mixEl.querySelector('[data-weather]');
            const weatherNote = mixEl.querySelector('[data-weather-note]');
            const weatherBar = mixEl.querySelector('[data-weather-bar]');
            const weatherStageEl = mixEl.querySelector('[data-weather-stage]');
            const weatherFillEl = mixEl.querySelector('[data-weather-fill]');
            const weatherFastBtn = mixEl.querySelector('[data-weather-fast]');
            const weatherNextBtn = mixEl.querySelector('[data-weather-next]');
            const landscapeSub = mixEl.querySelector('[data-landscape-sub]');
            const recommendNoteEl = mixEl.querySelector('[data-recommend-note]');
            const recommendBtns = [...(mixEl.querySelectorAll?.('[data-recommend]') || [])];
            const spatialEl = mixEl.querySelector('[data-spatial]');
            const visualEl = mixEl.querySelector('[data-visual]');
            const spatialPanel = mixEl.querySelector('[data-spatial-panel]');
            const spatialResetBtn = mixEl.querySelector('[data-spatial-reset]');
            const spatialRows = [...(mixEl.querySelectorAll?.('[data-spatial-track]') || [])].map(row => ({
                pan: row.querySelector('[data-pan]'),
                panLabel: row.querySelector('[data-pan-label]'),
                depth: row.querySelector('[data-depth]'),
                depthLabel: row.querySelector('[data-depth-label]'),
            }));
            arcEl?.addEventListener('change', () => parentHost.setMixOptions?.({focusArc: arcEl.checked}));
            weatherEl?.addEventListener('change', () => parentHost.setMixOptions?.({weather: weatherEl.checked}));
            spatialEl?.addEventListener('change', () => parentHost.setMixOptions?.({spatial: spatialEl.checked}));
            visualEl?.addEventListener('change', () => parentHost.setMixOptions?.({visual: visualEl.checked}));
            spatialResetBtn?.addEventListener('click', () => parentHost.resetSpatial?.());
            spatialRows.forEach((row, index) => {
                row.pan?.addEventListener('input', () => parentHost.setTrackSpatial?.(index, Number(row.pan.value) / 100, undefined));
                row.depth?.addEventListener('input', () => parentHost.setTrackSpatial?.(index, undefined, Number(row.depth.value) / 100));
            });
            weatherFastBtn?.addEventListener('click', () => parentHost.setMixOptions?.({weatherFast: !(latestSnap.mix?.weatherFast)}));
            weatherNextBtn?.addEventListener('click', () => parentHost.advanceWeatherStage?.());
            for (const btn of recommendBtns) {
                btn.addEventListener('click', () => parentHost.applyRecommendation?.(btn.dataset.recommend, true));
            }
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
                if (arcEl) arcEl.checked = Boolean(mix.focusArc);
                if (arcNote && mix.stage) arcNote.textContent = mix.stage;
                const weatherOn = Boolean(mix.weather);
                if (weatherEl) weatherEl.checked = weatherOn;
                if (weatherNote) {
                    weatherNote.textContent = weatherOn
                        ? (mix.weatherStage ? (mix.weatherFast && snap.state === 'playing' ? `${mix.weatherStage}（缩时试听）` : mix.weatherStage) : '雨势、风声与鸟鸣随时间自然演变')
                        : '雨势、风声与鸟鸣随时间自然演变';
                }
                const showWeatherBar = Boolean(weatherOn && mix.weatherStage && snap.id !== LOCAL_AMBIENT_ID);
                if (weatherBar) weatherBar.hidden = !showWeatherBar;
                if (weatherStageEl) weatherStageEl.textContent = showWeatherBar ? (mix.weatherStage || '') : '';
                if (weatherFillEl?.style) weatherFillEl.style.width = `${Math.round((Number(mix.weatherProgress) || 0) * 100)}%`;
                if (weatherFastBtn) {
                    weatherFastBtn.setAttribute('aria-pressed', String(Boolean(mix.weatherFast)));
                    weatherFastBtn.textContent = mix.weatherFast ? '缩时试听中 (60s)' : '缩时试听 60s';
                }
                if (landscapeSub) {
                    landscapeSub.hidden = !showWeatherBar;
                    landscapeSub.textContent = showWeatherBar ? (mix.weatherStage || '') : '';
                }
                for (const btn of recommendBtns) {
                    btn.setAttribute('aria-pressed', String(btn.dataset.recommend === (mix.recommendMode || '')));
                }
                if (recommendNoteEl) {
                    recommendNoteEl.textContent = mix.recommendNote || '按学习场景与当前时段组合，随时可微调';
                }
                const spatialOn = Boolean(mix.spatial);
                if (spatialEl) spatialEl.checked = spatialOn;
                if (visualEl) visualEl.checked = mix.visual !== false;
                if (spatialPanel) spatialPanel.hidden = !spatialOn;
                if (Array.isArray(mix.spatialTracks)) {
                    spatialRows.forEach((row, idx) => {
                        const slot = mix.spatialTracks[idx];
                        if (!slot) return;
                        const panPct = Math.round((Number(slot.pan) || 0) * 100);
                        const depthPct = Math.round((Number(slot.depth) || 0) * 100);
                        if (row.pan && Number(row.pan.value) !== panPct) row.pan.value = String(panPct);
                        if (row.panLabel) row.panLabel.textContent = typeof formatPanLabel === 'function' ? formatPanLabel(slot.pan) : `${panPct}%`;
                        if (row.depth && Number(row.depth.value) !== depthPct) row.depth.value = String(depthPct);
                        if (row.depthLabel) row.depthLabel.textContent = typeof formatDepthLabel === 'function' ? formatDepthLabel(slot.depth) : `${depthPct}%`;
                    });
                }
                mixEl.dataset.tone = snap.id;
                if (Array.isArray(mix.tracks)) {
                    const used = new Set([snap.id, ...mix.tracks.map(t => t.id)]);
                    mixTracks.forEach((row, idx) => {
                        const info = mix.tracks[idx];
                        if (!info) return;
                        if (row.select) {
                            row.select.value = info.id || '';
                            for (const option of row.select.options) option.disabled = Boolean(option.value && used.has(option.value) && option.value !== info.id);
                        }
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
            visualCtrl?.update?.(snap);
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
            visualCtrl?.destroy?.();
            unbind?.();
            unsubscribe?.();
            cloud.destroy?.();
        });
        renderCreditsList();
        applySnapshot(latestSnap);
    } else {
        // 宿主模式：直接打开页面或作为顶层 App Shell 宿主运行时启动唯一伴读引擎。
        let deadline = 0, timerId;
        let timerSeconds = 0;
        let sleepFactor = 1;
        let sleepFading = false;
        let sleepRemainingSec = 0;
        let startedByFocus = false;
        let mixer;
        let session;
        let currentVolume = 40;
        let lastNonZeroVol = 40;
        let lastEvent = {state: 'paused', id: 'stream', message: '就绪 · 选择一种声音，低音量开始'};
        let cloudControl = null;
        const subscribers = new Set();

        function applySleepFactor(factor) {
            sleepFactor = Math.max(0, Math.min(1, Number(factor) || 0));
            if (mixer?.setSleepFactor) mixer.setSleepFactor(sleepFactor);
            else player.setVolume((currentVolume / 100) * sleepFactor);
        }

        function resetSleepFade() {
            if (!sleepFading && sleepFactor === 1 && sleepRemainingSec === 0) return;
            sleepFading = false;
            sleepRemainingSec = 0;
            applySleepFactor(1);
        }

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
                sleepFading,
                sleepRemainingSec,
                pomodoroSync: getAmbientSyncState(),
                mix,
            };
        }

        function emitHostSnapshot() {
            const snap = getSnapshot();
            visualCtrl?.update?.(snap);
            if (!subscribers.size) return;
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
                    sleepFading,
                    sleepRemainingSec,
                    mix: mixer?.getSnapshot?.() || null,
                });
                if (active) session?.active(ambientLabel);
                else session?.release();
                publishNativeAmbient(state === 'playing', ambientLabel);
                cloudControl?.syncButtons?.();
                emitHostSnapshot();
            },
        });
        player.onMixChange = () => {
            if (player.state === 'playing' && !sleepFading && !lastEvent.message) {
                applyAmbientStateUI({
                    state: player.state,
                    id: player.current,
                    title: lastEvent.title,
                    hasLocal: Boolean(player.localTrack),
                    localName: player.localName,
                    sleepFading,
                    sleepRemainingSec,
                    mix: mixer?.getSnapshot?.() || null,
                });
            }
            emitHostSnapshot();
        };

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
            if (toggle && id === player.current && isActive()) player.pause();
            else {
                resetSleepFade();
                saveAmbientSound(id);
                player.play(id);
            }
        }
        play.addEventListener('click', () => playManually());
        byId('ambient-local-file')?.addEventListener('change', event => {
            const file = event.target?.files?.[0];
            if (event.target) event.target.value = '';
            if (!file) return;
            startedByFocus = false;
            resetSleepFade();
            player.playFile(file);
        });
        byId('ambient-local-play')?.addEventListener('click', () => {
            if (!player.localTrack) return;
            startedByFocus = false;
            if (player.current === LOCAL_AMBIENT_ID && isActive()) player.pause();
            else {
                resetSleepFade();
                player.play(LOCAL_AMBIENT_ID);
            }
        });
        byId('ambient-local-clear')?.addEventListener('click', () => {
            startedByFocus = false;
            resetSleepFade();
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
                resetSleepFade();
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
            if (!deadline) {
                sleepFactor = 1;
                sleepFading = false;
                sleepRemainingSec = 0;
                if (mixer?.setSleepFactor) mixer.setSleepFactor(1);
            }
            if (mixer) mixer.setVolume(vol / 100);
            else player.setVolume((vol / 100) * sleepFactor);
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
            sleepFading = false;
            sleepRemainingSec = 0;
            syncTimerPills(0);
        };
        const checkTimer = () => {
            if (!deadline) return;
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                applySleepFactor(0);
                clearTimer();
                player.pause('定时已结束 · 声音已关闭');
                return;
            }
            const factor = sleepFadeFactor(remaining, timerSeconds);
            if (factor < 1) {
                sleepFading = true;
                sleepRemainingSec = Math.max(1, Math.ceil(remaining / 1000));
                applySleepFactor(factor);
                if (player.state === 'playing') {
                    const statusEl = byId('ambient-current-status');
                    if (statusEl) statusEl.textContent = `定时渐弱中 · ${formatCountdown(sleepRemainingSec)} 后关闭`;
                }
                emitHostSnapshot();
            } else if (sleepFading) {
                resetSleepFade();
                emitHostSnapshot();
            }
            clearTimeout(timerId);
            timerId = setTimeout(checkTimer, Math.min(remaining, 1000));
        };
        function setSleepTimer(seconds) {
            clearTimer();
            resetSleepFade();
            timerSeconds = Number(seconds) || 0;
            syncTimerPills(timerSeconds);
            if (timerSeconds > 0) { deadline = Date.now() + timerSeconds * 1000; checkTimer(); }
            if (player.state === 'playing' && !sleepFading) {
                applyAmbientStateUI({
                    state: player.state,
                    id: player.current,
                    message: lastEvent.message,
                    title: lastEvent.title,
                    hasLocal: Boolean(player.localTrack),
                    localName: player.localName,
                    sleepFading,
                    sleepRemainingSec,
                    mix: mixer?.getSnapshot?.() || null,
                });
            }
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
            visualCtrl?.destroy?.();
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
                    resetSleepFade();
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
                    resetSleepFade();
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
                resetSleepFade();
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
            bindMixPanel(panel) { return mixer?.bindFavorites(panel); },
            setMixTrack(index, id, level) {
                mixer?.setTrack?.(index, id, level);
            },
            setMixOptions(opts) {
                mixer?.setOptions?.(opts);
            },
            setTrackSpatial(index, pan, depth) {
                mixer?.setTrackSpatial?.(index, pan, depth);
            },
            resetSpatial() {
                mixer?.resetSpatial?.();
            },
            syncFavorites() {
                return mixer?.syncFavorites?.() ?? Promise.resolve({status: 'unavailable'});
            },
            applyPreset(preset, playAfter = true) {
                startedByFocus = false;
                if (playAfter) resetSleepFade();
                if (mixer?.applyPreset?.(preset, playAfter)) return true;
                const targetId = typeof preset?.main === 'string'
                    ? preset.main
                    : (typeof preset?.sceneId === 'string' ? preset.sceneId : '');
                if (!targetId || targetId === LOCAL_AMBIENT_ID) return false;
                if (playAfter) {
                    playManually(targetId, false);
                } else {
                    saveAmbientSound(targetId);
                    player.current = targetId;
                    emitHostSnapshot();
                }
                return true;
            },
            applyRecommendation(mode, playAfter = true) {
                if (mixer?.applyRecommendation) return mixer.applyRecommendation(mode, playAfter);
                const rec = recommendSoundscape(mode);
                this.applyPreset(rec, playAfter);
                return rec;
            },
            advanceWeatherStage() {
                return mixer?.advanceWeatherStage?.() ?? null;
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
                resetSleepFade();
                return player.playFile(file);
            },
            playCloudTrack(track, loader) {
                startedByFocus = false;
                resetSleepFade();
                return player.playCloudTrack(track, loader);
            },
            clearLocal() {
                startedByFocus = false;
                resetSleepFade();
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
