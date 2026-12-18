// 音频只在用户主动播放时下载；原始录音及修改说明见 AUDIO-SOURCES.md。
const cc0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
const credit = (author, title, url, license = 'CC0', licenseUrl = cc0, editor = '') => ({author, title, url, license, licenseUrl, editor});
const rain = credit('alex36917', 'rain ambience', 'https://freesound.org/people/alex36917/sounds/524605/', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/', 'Porrumentzio / Blanket');
const original = credit('Lanmao Space', '原创合成环境声', 'https://github.com/lanmaozdwyl/lanmaospace/blob/main/scripts/make-soundscapes.mjs');
export const LOCAL_AMBIENT_ID = '__local__';
export const MAX_LOCAL_AUDIO_BYTES = 50 * 1024 * 1024;
export const AMBIENT_SOUNDS = [
    {id: 'stream', title: '山间溪流', desc: '细碎水流，轻轻绕过石头', credits: [credit('gluckose', 'stream2.wav', 'https://freesound.org/people/gluckose/sounds/333987/')]},
    {id: 'rain-light', title: '檐下小雨', desc: '稀疏柔雨，轻一点的陪伴', credits: [rain]},
    {id: 'rain-medium', title: '窗外中雨', desc: '均匀雨声，保留自然起伏', credits: [rain]},
    {id: 'rain-heavy', title: '绵密大雨', desc: '两段实录叠成雨幕，不加雷声', credits: [rain]},
    {id: 'wooden-fish', title: '慢敲木鱼', desc: '柔和合成木鱼，每 2.4 秒轻敲一次', credits: [credit('Lanmao Space', '自制木鱼合成音（非现场录音）', 'https://github.com/lanmaozdwyl/lanmaospace/blob/main/scripts/generate-ambient.py')]},
    {id: 'temple-bell', title: '寺院远钟', desc: '钟声渐散，每 24 秒响一次', credits: [credit('Mike Koenig', 'Zen Buddhist Temple Bell', 'https://soundbible.com/1491-Zen-Buddhist-Temple-Bell.html', 'CC BY 3.0', 'https://creativecommons.org/licenses/by/3.0/')]},
    {id: 'waves', title: '缓缓海浪', desc: '海浪推近又退去，保留呼吸感', credits: [credit('florianreichelt', 'Waves Of Hawaii', 'https://freesound.org/people/florianreichelt/sounds/450755/')]},
    {id: 'summer-coast', title: '海风轻琴', desc: '柔和海风与原创轻钢琴和弦，舒缓留白', credits: [credit('Lanmao Space', '原创海风轻琴合成循环', 'https://github.com/lanmaozdwyl/lanmaospace/blob/main/scripts/make-soundscapes.mjs')]},
    {id: 'warm-guitar', title: '林间木吉他', desc: '温暖指弹原声吉他分解和弦，清澈舒缓', credits: [credit('Lanmao Space', '原创木吉他指弹合成循环', 'https://github.com/lanmaozdwyl/lanmaospace/blob/main/scripts/make-soundscapes.mjs')]},
    {id: 'soft-violin', title: '雨夜轻弦乐', desc: '柔和慢弓小提琴与大提琴低音铺底，温润悠长', credits: [credit('Lanmao Space', '原创轻弦乐二重奏合成循环', 'https://github.com/lanmaozdwyl/lanmaospace/blob/main/scripts/make-soundscapes.mjs')]},
    {id: 'study-piano', title: '午后柔钢琴', desc: '安静柔和的毛毡立式钢琴独奏，留白专注', credits: [credit('Lanmao Space', '原创午后柔钢琴合成循环', 'https://github.com/lanmaozdwyl/lanmaospace/blob/main/scripts/make-soundscapes.mjs')]},
    {id: 'campfire', title: '营地篝火', desc: '低沉火苗中偶尔响起木柴爆裂声', credits: [original]},
    {id: 'night-train', title: '夜行列车', desc: '低频车厢轰鸣，车轮轻轻越过轨缝', credits: [original]},
    {id: 'soft-fan', title: '夏夜风扇', desc: '柔和送风声中带一点扇叶的低鸣', credits: [original]},
    {id: 'pink-noise', title: '柔粉噪声', desc: '低频偏暖的宽带底噪', credits: [original]},
    {id: 'forest', title: '林间鸟鸣', desc: '轻鸟鸣与柔风混合，树叶轻响', credits: [credit('kvgarlic', 'Birds', 'https://freesound.org/people/kvgarlic/sounds/156826/', 'CC0', cc0, 'Porrumentzio / Blanket'), credit('felix.blume', 'Wind', 'https://freesound.org/people/felix.blume/sounds/217506/', 'CC0', cc0, 'Porrumentzio / Blanket')]},
].map(sound => ({...sound, url: `/audio/${sound.id}.mp3`}));

const VOLUME_KEY = 'lanmao_ambient_vol_v1';
const SOUND_KEY = 'lanmao_ambient_sound_v1';

function readPreference(key, storage) {
    try { return (storage ?? localStorage).getItem(key); } catch { return null; }
}

function writePreference(key, value, storage) {
    try { (storage ?? localStorage).setItem(key, String(value)); } catch {}
}

export function normalizeAmbientVolume(value) {
    if (value == null || String(value).trim() === '') return 40;
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 40;
}

export function readAmbientPreferences(storage) {
    const id = readPreference(SOUND_KEY, storage);
    return {
        sound: AMBIENT_SOUNDS.some(sound => sound.id === id) ? id : 'stream',
        volume: normalizeAmbientVolume(readPreference(VOLUME_KEY, storage)),
    };
}

export function saveAmbientSound(id, storage) {
    if (AMBIENT_SOUNDS.some(sound => sound.id === id)) writePreference(SOUND_KEY, id, storage);
}

export function saveAmbientVolume(value, storage) {
    writePreference(VOLUME_KEY, normalizeAmbientVolume(value), storage);
}

export function sleepFadeFactor(remainingMs, totalSeconds) {
    const totalMs = Math.max(0, Number(totalSeconds) || 0) * 1000;
    const fadeMs = Math.min(60000, totalMs * 0.2);
    if (!(fadeMs > 0)) return 1;
    const rem = Number(remainingMs);
    if (!Number.isFinite(rem) || rem >= fadeMs) return 1;
    if (rem <= 0) return 0;
    const u = rem / fadeMs;
    return 0.5 * (1 - Math.cos(Math.PI * u));
}

function decodeAudio(context, arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
        return Promise.reject(Error('音频数据为空'));
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        try {
            const res = context.decodeAudioData(
                arrayBuffer,
                buffer => {
                    if (!settled) { settled = true; resolve(buffer); }
                },
                error => {
                    if (!settled) { settled = true; reject(error || Error('音频解码失败')); }
                }
            );
            if (res && typeof res.then === 'function') {
                res.then(
                    buffer => { if (!settled) { settled = true; resolve(buffer); } },
                    error => { if (!settled) { settled = true; reject(error || Error('音频解码失败')); } }
                );
            }
        } catch (err) {
            reject(err);
        }
    });
}

const contextUsers = new WeakMap();

function registerContextUser(ctx, player) {
    if (!ctx || typeof ctx !== 'object') return;
    let users = contextUsers.get(ctx);
    if (!users) {
        users = new Set();
        contextUsers.set(ctx, users);
    }
    users.add(player);
}

function maybeSuspendIdleContext(ctx) {
    if (!ctx || ctx.state !== 'running' || typeof ctx.suspend !== 'function') return;
    const users = contextUsers.get(ctx);
    if (!users || users.size === 0) return;
    for (const p of users) {
        if (p.state === 'playing' || p.state === 'loading' || p.active || p.retiring.size > 0) {
            return;
        }
    }
    try {
        ctx.suspend()?.catch?.(() => {});
    } catch {}
}

export class AmbientPlayer {
    constructor({createContext, fetchAudio = (...args) => fetch(...args), onState = () => {}, schedule = (...args) => setTimeout(...args), cancel = id => clearTimeout(id)} = {}) {
        this.createContext = createContext;
        this.fetchAudio = fetchAudio;
        this.onState = onState;
        this.schedule = schedule;
        this.cancel = cancel;
        this.cache = new Map();
        this.retiring = new Map();
        this.volume = .4;
        this.sequence = 0;
        this.state = 'paused';
        this.current = 'stream';
        this.localTrack = null;
        this.localName = '';
        this.activeCloudId = null;
        this.pan = 0;
        this.depth = 0;
        this.spatialFilter = null;
        this.panner = null;
    }
    notify(state, message = '') {
        this.state = state;
        this.onState({
            state,
            id: this.current,
            message,
            title: this.current === LOCAL_AMBIENT_ID ? (this.localName || '本地音频') : undefined,
            cloudId: this.current === LOCAL_AMBIENT_ID ? this.activeCloudId : null,
        });
    }
    setVolume(value) {
        this.volume = Math.max(0, Math.min(1, Number(value) || 0));
        if (this.gain) {
            this.gain.gain.cancelScheduledValues(this.context.currentTime);
            this.gain.gain.setTargetAtTime(this.volume, this.context.currentTime, .06);
        }
    }
    setSpatial(pan = 0, depth = 0, tc = .12) {
        const nextPan = Number.isFinite(Number(pan)) ? Math.max(-1, Math.min(1, Number(pan))) : 0;
        const nextDepth = Number.isFinite(Number(depth)) ? Math.max(0, Math.min(1, Number(depth))) : 0;
        this.pan = nextPan === 0 ? 0 : Math.round(nextPan * 1000) / 1000;
        this.depth = nextDepth === 0 ? 0 : Math.round(nextDepth * 1000) / 1000;
        const freq = Math.round(20000 * Math.pow(1400 / 20000, this.depth));
        const now = this.context?.currentTime || 0;
        if (this.panner?.pan) {
            if (tc > 0 && typeof this.panner.pan.setTargetAtTime === 'function') {
                this.panner.pan.setTargetAtTime(this.pan, now, tc);
            } else {
                this.panner.pan.value = this.pan;
            }
        }
        if (this.spatialFilter?.frequency) {
            if (tc > 0 && typeof this.spatialFilter.frequency.setTargetAtTime === 'function') {
                this.spatialFilter.frequency.setTargetAtTime(freq, now, tc);
            } else {
                this.spatialFilter.frequency.value = freq;
            }
        }
    }
    finish(node) {
        if (!node) return;
        try { node.source.stop(); } catch { /* 已经停止 */ }
        node.source.disconnect();
        node.gain.disconnect();
    }
    retire(immediate = false) {
        const node = this.active;
        this.active = null;
        if (!node) return;
        if (immediate) {
            this.finish(node);
            maybeSuspendIdleContext(this.context);
            return;
        }
        const now = this.context.currentTime;
        node.gain.gain.cancelScheduledValues(now);
        node.gain.gain.setValueAtTime(node.gain.gain.value, now);
        node.gain.gain.linearRampToValueAtTime(0, now + .45);
        const timer = this.schedule(() => {
            this.retiring.delete(node);
            this.finish(node);
            maybeSuspendIdleContext(this.context);
        }, 500);
        this.retiring.set(node, timer);
    }
    ensureContext() {
        if (!this.context || this.context.state === 'closed') {
            this.context = this.createContext();
            this.gain = this.context.createGain();
            this.gain.gain.value = this.volume;
            let tail = this.gain;
            this.spatialFilter = typeof this.context.createBiquadFilter === 'function' ? this.context.createBiquadFilter() : null;
            if (this.spatialFilter) {
                this.spatialFilter.type = 'lowpass';
                if (this.spatialFilter.Q) this.spatialFilter.Q.value = .7;
                tail.connect(this.spatialFilter);
                tail = this.spatialFilter;
            }
            this.panner = typeof this.context.createStereoPanner === 'function' ? this.context.createStereoPanner() : null;
            if (this.panner) {
                tail.connect(this.panner);
                tail = this.panner;
            }
            tail.connect(this.context.destination);
            this.setSpatial(this.pan, this.depth, 0);
            this.context.addEventListener?.('statechange', () => {
                if (this.state === 'playing' && this.context.state !== 'running') this.pause('播放被系统暂停，点击继续');
            });
        }
        registerContextUser(this.context, this);
        return this.context;
    }
    unlock() {
        try {
            const ctx = this.ensureContext();
            if (ctx.state === 'suspended') {
                ctx.resume?.().catch(() => {});
            }
        } catch {}
    }
    _startBuffer(buffer) {
        const source = this.context.createBufferSource();
        const gain = this.context.createGain();
        source.buffer = buffer;
        source.loop = true;
        gain.gain.setValueAtTime(0, this.context.currentTime);
        gain.gain.linearRampToValueAtTime(1, this.context.currentTime + .65);
        source.connect(gain);
        gain.connect(this.gain);
        this.active = {source, gain};
        source.start();
        this.notify('playing');
    }
    async play(id = this.current) {
        const isLocal = id === LOCAL_AMBIENT_ID;
        const sound = isLocal ? null : AMBIENT_SOUNDS.find(item => item.id === id);
        if (!isLocal && !sound) return;
        const token = ++this.sequence;
        this.controller?.abort();
        this.retire();
        this.current = id;
        if (isLocal && !this.localTrack?.buffer) {
            this.notify('paused', '请先选择本地音频文件');
            return;
        }
        this.notify('loading');
        const controller = new AbortController();
        this.controller = controller;
        const timeout = this.schedule(() => controller.abort(), 25000);
        try {
            this.ensureContext();
            // 必须在点击回调内先调用 resume，兼容 Android 的音频手势限制。
            const resumed = this.context.resume?.() || Promise.resolve();
            const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(Error('播放已取消或超时')), {once: true}));
            const load = async () => {
                if (token !== this.sequence || controller.signal.aborted) throw Error('播放已取消');
                if (isLocal) return this.localTrack.buffer;
                let buffer;
                if (this.cache.has(id)) {
                    buffer = this.cache.get(id);
                } else {
                    let response = await this.fetchAudio(sound.url, {signal: controller.signal});
                    const contentType = response.headers?.get?.('content-type') || '';
                    if ((!response.ok || contentType.includes('text/html')) && sound.url.startsWith('/')) {
                        // 兼容子目录/非根路径或 SPA 404 回退：降级尝试相对路径
                        const fallbackUrl = sound.url.slice(1);
                        try {
                            const altResponse = await this.fetchAudio(fallbackUrl, {signal: controller.signal});
                            const altType = altResponse.headers?.get?.('content-type') || '';
                            if (altResponse.ok && !altType.includes('text/html')) response = altResponse;
                        } catch {}
                    }
                    if (!response.ok) throw Error('音频暂时无法加载');
                    const arrayBuffer = await response.arrayBuffer();
                    if (token !== this.sequence || controller.signal.aborted) throw Error('播放已取消');
                    buffer = await decodeAudio(this.context, arrayBuffer);
                }
                if (token !== this.sequence || controller.signal.aborted) throw Error('播放已取消');
                return buffer;
            };
            const [buffer] = await Promise.race([Promise.all([load(), resumed]), aborted]);
            if (token !== this.sequence) return;
            if (!isLocal) {
                this.cache.delete(id);
                this.cache.set(id, buffer);
                while (this.cache.size > 2) this.cache.delete(this.cache.keys().next().value);
            }
            this._startBuffer(buffer);
        } catch {
            if (token === this.sequence) {
                controller.abort();
                this.retire(true);
                this.notify('error', isLocal ? '无法播放该本地音频，请重新选择' : '声音未能播放，请检查网络后点击重试');
                maybeSuspendIdleContext(this.context);
            }
        } finally {
            this.cancel(timeout);
            if (this.controller === controller) this.controller = null;
        }
    }
    async playFile(file) {
        if (!file) return;
        const name = String(file.name || '本地音频').replace(/\.[^.]+$/, '').slice(0, 60) || '本地音频';
        const token = ++this.sequence;
        this.controller?.abort();
        this.retire();
        this.current = LOCAL_AMBIENT_ID;
        this.localName = name;
        this.activeCloudId = null;
        if (!file.size) {
            this.localTrack = null;
            this.notify('error', '音频文件为空');
            return;
        }
        if (file.size > MAX_LOCAL_AUDIO_BYTES) {
            this.localTrack = null;
            this.notify('error', '音频文件超过 50 MB 上限，请换小一点的文件');
            return;
        }
        this.notify('loading', '正在读取本地音频…');
        const controller = new AbortController();
        this.controller = controller;
        const timeout = this.schedule(() => controller.abort(), 25000);
        try {
            this.ensureContext();
            const resumed = this.context.resume?.() || Promise.resolve();
            const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(Error('播放已取消或超时')), {once: true}));
            const loadLocal = async () => {
                if (token !== this.sequence || controller.signal.aborted) throw Error('播放已取消');
                const arrayBuffer = await file.arrayBuffer();
                if (token !== this.sequence || controller.signal.aborted) throw Error('播放已取消');
                return decodeAudio(this.context, arrayBuffer);
            };
            const [buffer] = await Promise.race([Promise.all([loadLocal(), resumed]), aborted]);
            if (token !== this.sequence) return;
            this.localTrack = {name, buffer};
            this._startBuffer(buffer);
        } catch {
            if (token === this.sequence) {
                controller.abort();
                this.retire(true);
                this.localTrack = null;
                this.notify('error', '无法解码该音频文件，请尝试 MP3、WAV、M4A、OGG 或 FLAC');
                maybeSuspendIdleContext(this.context);
            }
        } finally {
            this.cancel(timeout);
            if (this.controller === controller) this.controller = null;
        }
    }
    async playCloudTrack(track, loadArrayBuffer) {
        if (!track || typeof loadArrayBuffer !== 'function') return;
        if (this.current === LOCAL_AMBIENT_ID && this.activeCloudId === track.id && this.localTrack?.buffer) {
            return this.play(LOCAL_AMBIENT_ID);
        }
        const token = ++this.sequence;
        this.controller?.abort();
        this.retire();
        this.current = LOCAL_AMBIENT_ID;
        this.localName = track.title || '云端音频';
        this.activeCloudId = track.id;
        this.notify('loading', '正在加载云端音频…');
        const controller = new AbortController();
        this.controller = controller;
        const timeout = this.schedule(() => controller.abort(), 35000);
        try {
            this.ensureContext();
            const resumed = this.context.resume?.() || Promise.resolve();
            const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(Error('播放已取消或超时')), {once: true}));
            const loadCloud = async () => {
                if (token !== this.sequence || controller.signal.aborted) throw Error('播放已取消');
                if (this.localTrack?.cloudId === track.id && this.localTrack.buffer) return this.localTrack.buffer;
                const arrayBuffer = await loadArrayBuffer(track);
                if (token !== this.sequence || controller.signal.aborted) throw Error('播放已取消');
                return decodeAudio(this.context, arrayBuffer);
            };
            const [buffer] = await Promise.race([Promise.all([loadCloud(), resumed]), aborted]);
            if (token !== this.sequence) return;
            this.localTrack = {name: this.localName, buffer, cloudId: track.id};
            this._startBuffer(buffer);
        } catch {
            if (token === this.sequence) {
                controller.abort();
                this.retire(true);
                this.localTrack = null;
                this.notify('error', '云端音频加载失败，请检查网络或重试');
                maybeSuspendIdleContext(this.context);
            }
        } finally {
            this.cancel(timeout);
            if (this.controller === controller) this.controller = null;
        }
    }
    clearLocal() {
        const wasLocal = this.current === LOCAL_AMBIENT_ID;
        this.localTrack = null;
        this.localName = '';
        this.activeCloudId = null;
        if (wasLocal) {
            ++this.sequence;
            this.controller?.abort();
            this.retire();
            this.current = readAmbientPreferences().sound;
            this.notify('paused', '已移除本地音频 · 可选择内置声音或重新导入');
        }
    }
    pause(message = '') {
        ++this.sequence;
        this.controller?.abort();
        this.retire();
        this.notify('paused', message);
        maybeSuspendIdleContext(this.context);
    }
    dispose() {
        this.pause();
        for (const [node, timer] of this.retiring) { this.cancel(timer); this.finish(node); }
        this.retiring.clear();
        const ctx = this.context;
        maybeSuspendIdleContext(ctx);
        if (ctx) contextUsers.get(ctx)?.delete(this);
        this.cache.clear();
        this.localTrack = null;
        this.localName = '';
        this.activeCloudId = null;
    }
}
