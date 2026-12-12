import {getCachedSession, getSupabase} from './supabase-client.js';

export const AMBIENT_BUCKET = 'ambient-tracks';
export const DEFAULT_AMBIENT_QUOTA = Object.freeze({
    isOwner: false,
    maxTracks: 10,
    maxFileBytes: 20 * 1024 * 1024,
    maxTotalBytes: 100 * 1024 * 1024,
});
export const OWNER_AMBIENT_QUOTA = Object.freeze({
    isOwner: true,
    maxTracks: 50,
    maxFileBytes: 50 * 1024 * 1024,
    maxTotalBytes: 500 * 1024 * 1024,
});

const ALLOWED_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'webm']);
const ALLOWED_MIME_TYPES = new Set([
    'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
    'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg',
    'audio/flac', 'audio/x-flac', 'audio/webm',
]);
const CACHE_DB_NAME = 'lanmao_ambient_cloud_cache_v1';
const CACHE_DB_VERSION = 2;
const CACHE_STORE_NAME = 'tracks';
const CACHE_META_STORE_NAME = 'tracks_meta';
const MAX_CACHE_ENTRIES = 20;
const MAX_CACHE_BYTES = 150 * 1024 * 1024;
const DELETION_BATCH_SIZE = 100;

export function quotaForUser(userId, ownerUid) {
    if (userId && ownerUid && userId === ownerUid) return {...OWNER_AMBIENT_QUOTA};
    return {...DEFAULT_AMBIENT_QUOTA};
}

export function sanitizeTrackTitle(name) {
    const clean = String(name || '').replace(/\.[^.]+$/, '').trim().slice(0, 80);
    return clean || '我的伴读音乐';
}

function fileExtension(filename) {
    const match = /\.([a-z0-9]{2,5})$/i.exec(String(filename || ''));
    const ext = match ? match[1].toLowerCase() : '';
    return ALLOWED_EXTENSIONS.has(ext) ? ext : 'mp3';
}

function resolveMimeType(file) {
    const type = String(file?.type || '').trim().toLowerCase();
    if (ALLOWED_MIME_TYPES.has(type)) return type;
    const ext = fileExtension(file?.name);
    return {
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
        m4a: 'audio/mp4',
        ogg: 'audio/ogg',
        flac: 'audio/flac',
        aac: 'audio/aac',
        webm: 'audio/webm',
    }[ext] || 'audio/mpeg';
}

function generateTrackId() {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
    }
    const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
    const clock = ((Math.floor(Math.random() * 0x4000)) | 0x8000).toString(16).padStart(4, '0');
    const ver = ((Math.floor(Math.random() * 0x1000)) | 0x4000).toString(16).padStart(4, '0');
    return `${hex()}${hex()}-${hex()}-${ver}-${clock}-${hex()}${hex()}${hex()}`;
}

export function trackStoragePath(userId, filename, randomId) {
    if (typeof userId !== 'string' || !userId) throw new Error('缺少用户标识，无法生成存储路径。');
    const id = randomId || generateTrackId();
    return `${userId}/${id}.${fileExtension(filename)}`;
}

export function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
    if (num >= 1024) return `${Math.round(num / 1024)} KB`;
    return `${Math.max(0, Math.round(num))} B`;
}

export function validateCloudAudioFile(file, existingTracks = [], quota = DEFAULT_AMBIENT_QUOTA, pending = null) {
    if (!file || typeof file !== 'object') return '请选择音频文件。';
    if (typeof file.size !== 'number' || file.size <= 0) return '音频文件为空，请换一个文件。';
    const type = String(file.type || '').toLowerCase();
    const extMatch = /\.([a-z0-9]{2,5})$/i.exec(String(file.name || ''));
    const extOk = Boolean(extMatch && ALLOWED_EXTENSIONS.has(extMatch[1].toLowerCase()));
    const mimeOk = !type || type.startsWith('audio/') || type === 'application/octet-stream';
    if (!mimeOk || (!type.startsWith('audio/') && !extOk)) {
        return '仅支持 MP3、WAV、M4A、OGG、FLAC、AAC、WebM 音频文件。';
    }
    const maxFile = quota?.maxFileBytes || DEFAULT_AMBIENT_QUOTA.maxFileBytes;
    if (file.size > maxFile) {
        return `单个音频不能超过 ${formatBytes(maxFile)}。`;
    }
    const pendingCount = Number(pending?.count ?? quota?.pendingDeletions) || 0;
    const pendingBytes = Number(pending?.bytes ?? quota?.pendingBytes) || 0;
    const maxTracks = quota?.maxTracks || DEFAULT_AMBIENT_QUOTA.maxTracks;
    if (existingTracks.length + pendingCount >= maxTracks) {
        return pendingCount > 0
            ? `云端曲库已达上限（最多 ${maxTracks} 首，含 ${pendingCount} 个待清理文件），请先完成清理或删除旧曲目。`
            : `云端曲库已满（最多 ${maxTracks} 首），请先删除旧曲目。`;
    }
    const tracksBytes = existingTracks.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
    const usedBytes = Math.max(tracksBytes + pendingBytes, Number(quota?.usedBytes) || 0);
    const maxTotal = quota?.maxTotalBytes || DEFAULT_AMBIENT_QUOTA.maxTotalBytes;
    if (usedBytes + file.size > maxTotal) {
        return `云端总容量已满（上限 ${formatBytes(maxTotal)}），请先清理待删文件或删除部分曲目。`;
    }
    return null;
}

export function createAudioBlobCache({
    indexedDB: idb = globalThis.indexedDB,
    maxEntries = MAX_CACHE_ENTRIES,
    maxBytes = MAX_CACHE_BYTES,
} = {}) {
    let dbPromise = null;
    function openDb() {
        if (!idb || typeof idb.open !== 'function') return Promise.resolve(null);
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(resolve => {
            try {
                const req = idb.open(CACHE_DB_NAME, CACHE_DB_VERSION);
                req.onupgradeneeded = event => {
                    const db = req.result;
                    const upgradeTx = req.transaction;
                    if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
                        db.createObjectStore(CACHE_STORE_NAME, {keyPath: 'id'});
                    }
                    if (!db.objectStoreNames.contains(CACHE_META_STORE_NAME)) {
                        db.createObjectStore(CACHE_META_STORE_NAME, {keyPath: 'id'});
                    }
                    const oldVersion = Number(event?.oldVersion) || 0;
                    if (oldVersion >= 1 && oldVersion < 2 && upgradeTx && db.objectStoreNames.contains(CACHE_STORE_NAME)) {
                        try {
                            const tracksStore = upgradeTx.objectStore(CACHE_STORE_NAME);
                            const metaStore = upgradeTx.objectStore(CACHE_META_STORE_NAME);
                            if (typeof tracksStore.openCursor === 'function') {
                                const curReq = tracksStore.openCursor();
                                curReq.onsuccess = () => {
                                    const cursor = curReq.result;
                                    if (!cursor) return;
                                    const row = cursor.value;
                                    if (row?.id) {
                                        metaStore.put({
                                            id: row.id,
                                            filePath: row.filePath || '',
                                            bytes: Number(row.bytes ?? row.buffer?.byteLength) || 0,
                                            lastAccess: Number(row.lastAccess) || Date.now(),
                                        });
                                        if (row.buffer && (Object.hasOwn(row, 'lastAccess') || Object.hasOwn(row, 'bytes'))) {
                                            try {
                                                cursor.update({id: row.id, filePath: row.filePath, buffer: row.buffer});
                                            } catch {}
                                        }
                                    }
                                    cursor.continue();
                                };
                            }
                        } catch {}
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch {
                resolve(null);
            }
        });
        return dbPromise;
    }

    async function runTx(mode, fn) {
        const db = await openDb();
        if (!db) return null;
        return new Promise(resolve => {
            try {
                const tx = db.transaction([CACHE_STORE_NAME, CACHE_META_STORE_NAME], mode);
                const tracksStore = tx.objectStore(CACHE_STORE_NAME);
                const metaStore = tx.objectStore(CACHE_META_STORE_NAME);
                const result = fn(tracksStore, metaStore, tx);
                tx.oncomplete = () => resolve(result?.__hasResult ? result.value : null);
                tx.onerror = () => resolve(null);
                tx.onabort = () => resolve(null);
            } catch {
                resolve(null);
            }
        });
    }

    return {
        async get(id, filePath) {
            if (!id) return null;
            const entry = await runTx('readwrite', (tracksStore, metaStore) => {
                const state = {__hasResult: true, value: null};
                const req = tracksStore.get(id);
                req.onsuccess = () => {
                    const row = req.result;
                    if (row && (!filePath || row.filePath === filePath) && row.buffer) {
                        // 命中只更新轻量元数据，不重写包含大段 ArrayBuffer 的 tracks 记录。
                        try {
                            metaStore.put({
                                id: row.id,
                                filePath: row.filePath,
                                bytes: row.buffer.byteLength,
                                lastAccess: Date.now(),
                            });
                        } catch {}
                        state.value = row.buffer;
                    }
                };
                return state;
            });
            return entry || null;
        },
        async put(id, filePath, arrayBuffer) {
            if (!id || !arrayBuffer || arrayBuffer.byteLength > maxBytes) return;
            await runTx('readwrite', (tracksStore, metaStore) => {
                const now = Date.now();
                tracksStore.put({
                    id,
                    filePath,
                    buffer: arrayBuffer,
                });
                metaStore.put({
                    id,
                    filePath,
                    bytes: arrayBuffer.byteLength,
                    lastAccess: now,
                });
                // 淘汰仅扫描几 KB 的 tracks_meta，绝不对存储二进制音频的 tracks 调用 getAll()。
                const allReq = metaStore.getAll();
                allReq.onsuccess = () => {
                    const rows = (allReq.result || []).sort((a, b) => (a.lastAccess || 0) - (b.lastAccess || 0));
                    let totalBytes = rows.reduce((sum, r) => sum + (Number(r.bytes) || 0), 0);
                    let count = rows.length;
                    for (const row of rows) {
                        if (row.id === id) continue;
                        if (count <= maxEntries && totalBytes <= maxBytes) break;
                        metaStore.delete(row.id);
                        tracksStore.delete(row.id);
                        count -= 1;
                        totalBytes -= Number(row.bytes) || 0;
                    }
                };
            });
        },
        async remove(id) {
            if (!id) return;
            await runTx('readwrite', (tracksStore, metaStore) => {
                tracksStore.delete(id);
                metaStore.delete(id);
            });
        },
        async clear() {
            await runTx('readwrite', (tracksStore, metaStore) => {
                tracksStore.clear();
                metaStore.clear();
            });
        },
    };
}

function isMissingSchemaError(error, table = 'user_ambient_tracks') {
    const code = String(error?.code || '');
    const msg = String(error?.message || '');
    return code === '42P01' || code === 'PGRST205' || (msg.includes(table) && msg.includes('does not exist'));
}

function isMissingRpcError(error, fnName) {
    const code = String(error?.code || '');
    const msg = String(error?.message || '');
    return code === 'PGRST202' || code === '42883' || (fnName && msg.includes(fnName));
}

function isStorageAlreadyExistsError(error) {
    const status = String(error?.statusCode || error?.status || '');
    const msg = String(error?.message || '');
    return status === '409' || /already exists|duplicate/i.test(msg);
}

export function isTransientCloudError(error) {
    if (!error) return false;
    const status = Number(error?.statusCode ?? error?.status);
    if (status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599)) return true;
    const name = String(error?.name || '');
    if (name === 'AbortError' || name === 'TimeoutError') return true;
    const msg = String(error?.message || (typeof error === 'string' ? error : ''));
    return /failed to fetch|networkerror|load failed|fetch failed|network request failed|network check failed|timeout|timed out|gateway timeout|offline|econnreset|enotfound|etimedout|socket hang up/i.test(msg);
}

export function formatCloudError(error, fallback = '网络连接不稳定，请检查网络后重试。') {
    if (!error) return fallback;
    if (error?.cleanupPending || error?.unconfirmed || error?.retryableUpload) {
        return String(error.message || fallback);
    }
    const msg = String(error?.message || '').trim();
    if (isTransientCloudError(error) && !/[\u4e00-\u9fff]/.test(msg)) {
        return fallback;
    }
    return msg || fallback;
}

function normalizeQuotaRow(row, userId, ownerUid) {
    if (!row || typeof row !== 'object') return quotaForUser(userId, ownerUid);
    return {
        isOwner: Boolean(row.is_owner),
        maxTracks: Number(row.max_tracks) || DEFAULT_AMBIENT_QUOTA.maxTracks,
        maxFileBytes: Number(row.max_file_bytes) || DEFAULT_AMBIENT_QUOTA.maxFileBytes,
        maxTotalBytes: Number(row.max_total_bytes) || DEFAULT_AMBIENT_QUOTA.maxTotalBytes,
        usedTracks: row.used_tracks != null ? Number(row.used_tracks) || 0 : undefined,
        usedBytes: row.used_bytes != null ? Number(row.used_bytes) || 0 : undefined,
        pendingDeletions: row.pending_deletions != null ? Number(row.pending_deletions) || 0 : 0,
        pendingBytes: row.pending_bytes != null ? Number(row.pending_bytes) || 0 : 0,
    };
}

const UPLOAD_PREFIX = 'lanmao_ambient_pending_v1:';
const TRACK_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const activeUploads = new Set();
const memoryIds = new WeakMap();

function browserStorage() {
    try { return globalThis.localStorage; } catch { return null; }
}

// Only the account, digest and random object ID survive a reload. Never persist
// the filename, audio or a caller-supplied storage path in the retry journal.
async function uploadIdentity(userId, file) {
    const prefix = UPLOAD_PREFIX + userId + ':';
    let buffer;
    try {
        if (globalThis.crypto?.subtle) {
            buffer = await file.arrayBuffer();
            const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
            const hex = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
            return {key: prefix + hex, buffer};
        }
    } catch {}
    if (!memoryIds.has(file)) memoryIds.set(file, generateTrackId());
    return {key: prefix + 'memory:' + memoryIds.get(file), buffer};
}

function createUploadJournal(storage) {
    const memory = new Map();
    function read(key) {
        if (memory.has(key)) return memory.get(key);
        try {
            const raw = storage?.getItem(key);
            if (raw) {
                const row = JSON.parse(raw);
                if (TRACK_ID.test(row?.id) && ALLOWED_EXTENSIONS.has(row.ext)
                    && Number.isSafeInteger(row.size) && row.size > 0 && row.size <= OWNER_AMBIENT_QUOTA.maxFileBytes
                    && ['started', 'uploaded', 'cleanup'].includes(row.stage)) return row;
            }
        } catch {}
    }
    function write(key, row) {
        if (row) memory.set(key, row);
        else memory.delete(key);
        if (!storage || key.includes(':memory:')) return;
        try {
            if (row) storage.setItem(key, JSON.stringify(row));
            else storage.removeItem(key);
            memory.delete(key);
        } catch {}
    }
    function keysFor(userId) {
        const prefix = UPLOAD_PREFIX + userId + ':';
        const keys = new Set(memory.keys());
        try {
            for (let i = 0; i < storage?.length; i++) {
                const key = storage.key(i);
                if (key?.startsWith(prefix) && /^[a-f0-9]{64}$/.test(key.slice(prefix.length))) keys.add(key);
            }
        } catch {}
        return [...keys].filter(key => key.startsWith(prefix));
    }
    function forgetTrack(userId, id) {
        for (const key of keysFor(userId)) {
            if (read(key)?.id === id) write(key, null);
        }
    }
    const cleanups = userId => keysFor(userId).filter(key => read(key)?.stage === 'cleanup');
    const unconfirmed = userId => keysFor(userId).filter(key => {
        const stage = read(key)?.stage;
        return stage === 'started' || stage === 'uploaded';
    });
    return {read, write, keysFor, cleanups, unconfirmed, forgetTrack, clearMemory: () => memory.clear()};
}

function retryLater(attempt) {
    return Object.assign(new Error('上传结果暂未确认，请恢复连接后重试同一文件。'), {
        unconfirmed: true, attemptId: attempt.id,
    });
}

function getSharedCloudHub() {
    try {
        const topWin = globalThis.window?.top || globalThis.window;
        if (!topWin || topWin.location?.origin !== globalThis.window?.location?.origin) return null;
        const hub = (topWin.__lanmaoAmbientCloudHub ??= {
            epoch: 0,
            inFlightByUser: new Map(),
            snapshot: null,
            userId: null,
            updatedAt: 0,
            listeners: new Set(),
        });
        if (!hub.inFlightByUser) hub.inFlightByUser = new Map();
        if (typeof hub.epoch !== 'number') hub.epoch = 0;
        return hub;
    } catch {
        return null;
    }
}

export function createAmbientCloudStore(options = {}) {
    const {
        getClient = getSupabase,
        ownerUid = () => globalThis.window?.LANMAO_MEMO_CONFIG?.ownerUid,
        cache = createAudioBlobCache(),
        storage = browserStorage(),
    } = options;
    const useSharedHub = options.sharedHub === true || (!Object.hasOwn(options, 'getClient')
        && !Object.hasOwn(options, 'cache')
        && !Object.hasOwn(options, 'storage'));
    const journal = createUploadJournal(storage);
    const localListeners = new Set();
    const localInFlightByUser = new Map();
    let localEpoch = 0;

    function activeHub() {
        return useSharedHub ? getSharedCloudHub() : null;
    }

    function invalidateHub(hub, nextUserId = null) {
        if (!hub) return;
        hub.epoch += 1;
        hub.snapshot = null;
        hub.userId = nextUserId;
        hub.updatedAt = 0;
        hub.inFlightByUser.clear();
    }

    function notifyChange(event) {
        const hub = activeHub();
        if (hub) {
            if (event?.type === 'clear') {
                invalidateHub(hub, null);
            } else if (hub.snapshot && hub.userId === event?.userId && hub.snapshot.userId === event?.userId) {
                if (event.type === 'upload' && event.track) {
                    const nextTracks = [event.track, ...hub.snapshot.tracks.filter(item => item.id !== event.track.id)];
                    hub.snapshot = {
                        ...hub.snapshot,
                        tracks: nextTracks,
                        unconfirmedUploads: journal.unconfirmed(event.userId).length,
                    };
                    hub.updatedAt = Date.now();
                } else if (event.type === 'remove') {
                    const nextTracks = hub.snapshot.tracks.filter(item => item.id !== event.trackId);
                    const pendingDeletions = Number(event.result?.pendingCount) || 0;
                    const pendingBytes = Number(event.result?.pendingBytes) || 0;
                    hub.snapshot = {
                        ...hub.snapshot,
                        tracks: nextTracks,
                        pendingDeletions,
                        pendingBytes,
                        quota: hub.snapshot.quota
                            ? {...hub.snapshot.quota, usedBytes: undefined, pendingDeletions, pendingBytes}
                            : hub.snapshot.quota,
                    };
                    hub.updatedAt = Date.now();
                } else if (event.type === 'drain') {
                    if (!event.result?.unknown) {
                        const pendingDeletions = Number(event.result?.remaining) || 0;
                        const pendingBytes = Number(event.result?.remainingBytes) || 0;
                        hub.snapshot = {
                            ...hub.snapshot,
                            pendingDeletions,
                            pendingBytes,
                            quota: hub.snapshot.quota
                                ? {...hub.snapshot.quota, usedBytes: undefined, pendingDeletions, pendingBytes}
                                : hub.snapshot.quota,
                        };
                        hub.updatedAt = Date.now();
                    }
                }
            }
            for (const fn of hub.listeners) {
                try { fn(event); } catch {}
            }
        }
        if (event?.type === 'clear') {
            localEpoch += 1;
            localInFlightByUser.clear();
        }
        for (const fn of localListeners) {
            if (!hub || !hub.listeners.has(fn)) {
                try { fn(event); } catch {}
            }
        }
    }

    async function sessionUser() {
        const client = await getClient();
        const {data, error} = getClient === getSupabase
            ? await getCachedSession({client})
            : await client.auth.getSession();
        if (error) throw error;
        return {client, user: data?.session?.user || null};
    }

    async function fetchQuota(client, userId) {
        const resolvedOwner = typeof ownerUid === 'function' ? ownerUid() : ownerUid;
        let quota = quotaForUser(userId, resolvedOwner);
        let fromRpc = false;
        try {
            const {data: rpcData, error: rpcErr} = await client.rpc('ambient_track_quota');
            if (!rpcErr) {
                const first = Array.isArray(rpcData) ? rpcData[0] : rpcData;
                if (first && typeof first === 'object') {
                    quota = normalizeQuotaRow(first, userId, resolvedOwner);
                    fromRpc = true;
                }
            }
        } catch {}
        return {quota, fromRpc};
    }

    async function lookupTrack(client, userId, field, value) {
        const query = client
            .from('user_ambient_tracks')
            .select('id, user_id, title, file_path, mime_type, size_bytes, created_at')
            .eq(field, value)
            .eq('user_id', userId);
        if (typeof query.maybeSingle === 'function') {
            return await query.maybeSingle();
        }
        const res = await query.single();
        if (res?.error && String(res.error?.code || '') === 'PGRST116') {
            return {data: null, error: null};
        }
        return res;
    }

    async function drainRegisteredDeletions(client, userId, knownActivePaths = null) {
        let rows = [];
        try {
            const {data, error} = await client
                .from('ambient_track_deletions')
                .select('id, file_path, size_bytes')
                .eq('user_id', userId)
                .order('created_at', {ascending: true});
            if (error) {
                if (isMissingSchemaError(error, 'ambient_track_deletions')) {
                    return {ok: true, remaining: 0, remainingBytes: 0, unavailable: true};
                }
                return {ok: false, unknown: true, remaining: null, remainingBytes: null, error};
            }
            if (!Array.isArray(data)) {
                return {ok: false, unknown: true, remaining: null, remainingBytes: null, error: new Error('待清理队列返回格式异常')};
            }
            rows = data;
        } catch (error) {
            if (isMissingSchemaError(error, 'ambient_track_deletions')) {
                return {ok: true, remaining: 0, remainingBytes: 0, unavailable: true};
            }
            return {ok: false, unknown: true, remaining: null, remainingBytes: null, error};
        }

        if (!rows.length) {
            return {ok: true, remaining: 0, remainingBytes: 0, cleared: 0};
        }

        const totalBytes = rows.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
        let activePaths = knownActivePaths instanceof Set ? knownActivePaths : null;
        if (!activePaths) {
            try {
                const {data: activeData, error: activeError} = await client
                    .from('user_ambient_tracks')
                    .select('id, file_path')
                    .eq('user_id', userId)
                    .order('created_at', {ascending: false});
                if (activeError || !Array.isArray(activeData)) {
                    return {
                        ok: false,
                        remaining: rows.length,
                        remainingBytes: totalBytes,
                        error: activeError || new Error('无法核验有效曲目引用状态，已取消存储删除'),
                    };
                }
                activePaths = new Set(activeData.map(item => item.file_path).filter(Boolean));
            } catch (activeError) {
                return {ok: false, remaining: rows.length, remainingBytes: totalBytes, error: activeError};
            }
        }

        const conflictRows = [];
        const orphanRows = [];
        for (const item of rows) {
            if (item?.file_path && activePaths.has(item.file_path)) conflictRows.push(item);
            else orphanRows.push(item);
        }

        async function deleteQueueRows(targetRows) {
            let remaining = 0;
            let remainingBytes = 0;
            let lastError = null;
            for (let i = 0; i < targetRows.length; i += DELETION_BATCH_SIZE) {
                const chunkRows = targetRows.slice(i, i + DELETION_BATCH_SIZE);
                const chunkIds = chunkRows.map(item => item.id).filter(Boolean);
                if (!chunkIds.length) continue;
                try {
                    const {error} = await client
                        .from('ambient_track_deletions')
                        .delete()
                        .in('id', chunkIds)
                        .eq('user_id', userId);
                    if (error) {
                        remaining += chunkRows.length;
                        remainingBytes += chunkRows.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
                        lastError = error;
                    }
                } catch (error) {
                    remaining += chunkRows.length;
                    remainingBytes += chunkRows.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
                    lastError = error;
                }
            }
            return {remaining, remainingBytes, lastError};
        }

        const orphanPaths = orphanRows.map(item => item.file_path).filter(Boolean);
        let storageError = null;
        if (orphanPaths.length) {
            try {
                const removed = await client.storage.from(AMBIENT_BUCKET).remove(orphanPaths);
                if (removed?.error) storageError = removed.error;
            } catch (error) {
                storageError = error;
            }
        }

        if (storageError) {
            let conflictRes = {remaining: 0, remainingBytes: 0, lastError: null};
            if (conflictRows.length) {
                conflictRes = await deleteQueueRows(conflictRows);
            }
            const orphanBytes = orphanRows.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
            const remaining = orphanRows.length + conflictRes.remaining;
            const remainingBytes = orphanBytes + conflictRes.remainingBytes;
            return {
                ok: false,
                remaining,
                remainingBytes,
                cleared: Math.max(0, rows.length - remaining),
                error: storageError,
            };
        }

        const {remaining, remainingBytes, lastError} = await deleteQueueRows(rows);
        return {
            ok: remaining === 0,
            remaining,
            remainingBytes,
            cleared: Math.max(0, rows.length - remaining),
            error: lastError,
        };
    }

    function storagePath(userId, row) {
        return trackStoragePath(userId, '.' + row.ext, row.id);
    }

    // Avoid a cleanup racing a retry in the reader, study pane or another tab.
    function exclusive(key, work) {
        const locks = globalThis.navigator?.locks;
        if (!locks?.request) return work();
        return locks.request(key, {ifAvailable: true}, lock => {
            if (!lock) throw new Error('另一个页面正在处理这首音频，请稍后再试。');
            return work();
        });
    }

    async function confirmedTrack(client, userId, row) {
        let result;
        try { result = await lookupTrack(client, userId, 'id', row.id); } catch {}
        if (!result || result.error || result.data === undefined) throw retryLater(row);
        const track = result.data;
        if (track && (track.file_path !== storagePath(userId, row) || Number(track.size_bytes) !== row.size)) {
            throw retryLater(row);
        }
        return track;
    }

    function pendingError(userId, addedPending = false) {
        const keys = journal.cleanups(userId);
        return Object.assign(new Error('曲目登记未完成，文件仍可能占用空间。请恢复连接后重试清理。'), {
            cleanupPending: true, addedPending, pendingCount: keys.length,
            pendingBytes: keys.reduce((sum, key) => sum + (journal.read(key)?.size || 0), 0),
        });
    }

    // This queue only covers rejected registrations. A timed-out insert may still
    // commit, so its object must never be swept just because it isn't listed yet.
    async function rollback(client, userId, key, row, addedPending = false) {
        const path = storagePath(userId, row);
        try {
            // A different record could reference the same path. Protect that too.
            const check = await lookupTrack(client, userId, 'file_path', path);
            if (!check || check.error || check.data === undefined) throw new Error();
            if (check.data === null) {
                const removed = await client.storage.from(AMBIENT_BUCKET).remove([path]);
                if (!removed || removed.error) throw new Error();
            }
            journal.write(key, null);
            return check.data;
        } catch {
            throw pendingError(userId, addedPending);
        }
    }

    async function drainPendingDeletionsForUser(client, userId, knownActivePaths = null) {
        const drain = await drainRegisteredDeletions(client, userId, knownActivePaths);
        for (const key of journal.cleanups(userId)) {
            if ([...activeUploads].some(upload => upload.key === key)) continue;
            try {
                await exclusive(key, async () => {
                    const row = journal.read(key);
                    if (row?.stage === 'cleanup') await rollback(client, userId, key, row);
                });
            } catch (error) { drain.error = error; }
        }
        const local = journal.cleanups(userId);
        drain.localCount = local.length;
        drain.localBytes = local.reduce((sum, key) => sum + (journal.read(key)?.size || 0), 0);
        if (drain.unknown) {
            drain.remaining = drain.localCount;
            drain.remainingBytes = drain.localBytes;
            drain.ok = false;
        } else {
            drain.remaining = (Number(drain.remaining) || 0) + drain.localCount;
            drain.remainingBytes = (Number(drain.remainingBytes) || 0) + drain.localBytes;
            if (local.length) drain.ok = false;
        }
        return drain;
    }

    async function uploadFile(client, userId, file, existingTracks, quota, options, {key, buffer}) {
        async function complete(track, recovered = false) {
            journal.write(key, null);
            try { await cache.put(track.id, track.file_path, buffer || await file.arrayBuffer()); } catch {}
            return recovered ? {...track, recovered: true} : track;
        }

        let row = journal.read(key);
        if (row) {
            if (row.stage === 'uploaded' || row.stage === 'cleanup') {
                const confirmed = await confirmedTrack(client, userId, row);
                if (confirmed) return complete(confirmed, true);
                if (row.stage === 'cleanup') {
                    await rollback(client, userId, key, row);
                    row = null;
                }
            }
            // stage === 'started' 可能是上次上传已落盘但回包丢失，服务端配额已计入该文件，
            // 不做本地满额预拒也不删除重试记录，直接交由 Storage 幂等上传与服务端触发器裁决。
        }
        if (!row) {
            const error = validateCloudAudioFile(file, existingTracks, quota, options.pending);
            if (error) throw new Error(error);
            const id = options.attemptId || generateTrackId();
            if (!TRACK_ID.test(id)) throw new Error('无效的上传编号。');
            row = {id, ext: fileExtension(file.name), size: file.size, stage: 'started'};
            journal.write(key, row);
        }

        const path = storagePath(userId, row);
        const mimeType = resolveMimeType(file);
        if (row.stage === 'started') {
            let uploadError = null;
            try {
                const res = await client.storage.from(AMBIENT_BUCKET)
                    .upload(path, file, {contentType: mimeType, upsert: false});
                uploadError = res?.error || null;
            } catch (err) {
                uploadError = err;
            }
            if (uploadError && !isStorageAlreadyExistsError(uploadError)) {
                const status = Number(uploadError?.statusCode ?? uploadError?.status);
                const deterministicReject = status >= 400 && status < 500 && status !== 408 && status !== 429;
                if (deterministicReject && !isTransientCloudError(uploadError)) {
                    journal.write(key, null);
                    throw new Error(formatCloudError(uploadError, '音频上传被云端拒绝，请检查文件格式或大小。'));
                }
                if (isTransientCloudError(uploadError)) {
                    throw Object.assign(new Error('网络连接不稳定，音频上传中断。恢复连接后可点击重试。'), {
                        retryableUpload: true,
                        cause: uploadError,
                    });
                }
                journal.write(key, null);
                throw uploadError;
            }
            row.stage = 'uploaded';
            journal.write(key, row);
        }

        let result;
        try {
            result = await client.from('user_ambient_tracks').insert({
                id: row.id, user_id: userId, title: sanitizeTrackTitle(file.name),
                file_path: path, mime_type: mimeType, size_bytes: file.size,
            }).select('id, user_id, title, file_path, mime_type, size_bytes, created_at').single();
        } catch { /* Lost response. Check before attempting any further writes. */ }
        if (result?.data?.id && !result.error) return complete(result.data);
        const error = result?.error;
        const rejected = /^(22|23|42|P0)[0-9A-Z]{3}$/.test(error?.code || '') ||
            (result?.status >= 400 && result.status < 500 && result.status !== 408);
        if (!error || !rejected) {
            const confirmed = await confirmedTrack(client, userId, row);
            if (confirmed) return complete(confirmed, true);
            throw retryLater(row);
        }

        // Record the cleanup before the path check, which can also go offline.
        row.stage = 'cleanup';
        journal.write(key, row);
        const referenced = await rollback(client, userId, key, row, true);
        if (referenced?.id === row.id) return complete(referenced, true);
        throw error;
    }

    function cloneSnapshot(snap) {
        if (!snap) return snap;
        return {
            ...snap,
            tracks: Array.isArray(snap.tracks) ? [...snap.tracks] : [],
            quota: snap.quota ? {...snap.quota} : snap.quota,
        };
    }

    async function doLoad(client, user, reqEpoch) {
        const [quotaResult, tracksResult] = await Promise.all([
            fetchQuota(client, user.id),
            client
                .from('user_ambient_tracks')
                .select('id, user_id, title, file_path, mime_type, size_bytes, created_at')
                .eq('user_id', user.id)
                .order('created_at', {ascending: false}),
        ]);
        let quota = quotaResult.quota;
        const fromRpc = quotaResult.fromRpc;
        const {data: tracks, error} = tracksResult;

        if (error) {
            if (isMissingSchemaError(error)) {
                return {
                    signedIn: true,
                    ready: false,
                    setupNeeded: true,
                    userId: user.id,
                    tracks: [],
                    quota,
                    pendingDeletions: 0,
                    pendingBytes: 0,
                    unconfirmedUploads: 0,
                    unconfirmedBytes: 0,
                    quotaUnknown: !fromRpc,
                    pendingUnknown: false,
                    loadError: false,
                };
            }
            throw Object.assign(error, {
                signedIn: true,
                userId: user.id,
                quota,
                transient: isTransientCloudError(error),
            });
        }

        const safeTracks = Array.isArray(tracks) ? tracks : [];
        const trackById = new Map(safeTracks.map(item => [item.id, item]));
        const activePaths = new Set(safeTracks.map(item => item.file_path).filter(Boolean));

        const needDrain = journal.cleanups(user.id).length > 0
            || !fromRpc
            || (quota.pendingDeletions || 0) > 0;
        let drain = {
            ok: true,
            remaining: quota.pendingDeletions || 0,
            remainingBytes: quota.pendingBytes || 0,
            localCount: 0,
            localBytes: 0,
            unavailable: false,
            unknown: false,
            cleared: 0,
        };
        if (needDrain) {
            drain = await drainPendingDeletionsForUser(client, user.id, activePaths);
            if (drain.cleared > 0 && fromRpc) {
                quota = (await fetchQuota(client, user.id)).quota;
            }
        }

        const pendingUploadKeys = journal.unconfirmed(user.id).filter(key => {
            const entry = journal.read(key);
            return entry && trackById.get(entry.id)?.file_path !== storagePath(user.id, entry);
        });
        const unconfirmedUploads = pendingUploadKeys.length;
        const unconfirmedBytes = pendingUploadKeys.reduce((sum, key) => sum + (journal.read(key)?.size || 0), 0);
        const useFallbackPending = Boolean(drain.unavailable || drain.unknown);
        const pendingDeletions = useFallbackPending ? (quota.pendingDeletions || 0) + drain.localCount : (drain.remaining || 0);
        const pendingBytes = useFallbackPending ? (quota.pendingBytes || 0) + drain.localBytes : (drain.remainingBytes || 0);

        const loaded = {
            signedIn: true,
            ready: true,
            setupNeeded: false,
            userId: user.id,
            tracks: safeTracks,
            quota: {...quota, pendingDeletions, pendingBytes},
            pendingDeletions,
            pendingBytes,
            unconfirmedUploads,
            unconfirmedBytes,
            quotaUnknown: !fromRpc,
            pendingUnknown: Boolean(drain.unknown),
            loadError: false,
        };
        const hub = activeHub();
        if (hub && hub.epoch === reqEpoch && hub.userId === user.id) {
            hub.snapshot = cloneSnapshot(loaded);
            hub.updatedAt = Date.now();
        }
        return loaded;
    }

    async function safeRemoveFallbackFile(client, userId, filePath, sizeBytes) {
        if (!filePath) return {deleted: true, cleanupOk: true, pendingCount: 0, pendingBytes: 0};
        try {
            const check = await lookupTrack(client, userId, 'file_path', filePath);
            if (!check || check.error || check.data === undefined) {
                return {
                    deleted: true,
                    cleanupOk: false,
                    pendingCount: 1,
                    pendingBytes: Number(sizeBytes) || 0,
                    cleanupError: check?.error || new Error('无法核验文件引用状态，已暂停删除'),
                };
            }
            if (check.data !== null) {
                return {deleted: true, cleanupOk: true, pendingCount: 0, pendingBytes: 0};
            }
            const removed = await client.storage.from(AMBIENT_BUCKET).remove([filePath]);
            if (removed?.error) {
                return {
                    deleted: true,
                    cleanupOk: false,
                    pendingCount: 1,
                    pendingBytes: Number(sizeBytes) || 0,
                    cleanupError: removed.error,
                };
            }
        } catch (cleanupError) {
            return {
                deleted: true,
                cleanupOk: false,
                pendingCount: 1,
                pendingBytes: Number(sizeBytes) || 0,
                cleanupError,
            };
        }
        return {deleted: true, cleanupOk: true, pendingCount: 0, pendingBytes: 0};
    }

    return {
        formatError: formatCloudError,
        async load({force = false} = {}) {
            const {client, user} = await sessionUser();
            const hub = activeHub();
            if (!user?.id) {
                if (hub) invalidateHub(hub, null);
                localEpoch += 1;
                localInFlightByUser.clear();
                return {
                    signedIn: false,
                    ready: true,
                    userId: null,
                    tracks: [],
                    quota: {...DEFAULT_AMBIENT_QUOTA},
                    pendingDeletions: 0,
                    pendingBytes: 0,
                    unconfirmedUploads: 0,
                    unconfirmedBytes: 0,
                    quotaUnknown: false,
                    pendingUnknown: false,
                    loadError: false,
                };
            }

            if (hub && hub.userId && hub.userId !== user.id) {
                invalidateHub(hub, user.id);
            } else if (hub && !hub.userId) {
                hub.userId = user.id;
            }

            const inFlightMap = hub ? hub.inFlightByUser : localInFlightByUser;
            const currentEpoch = hub ? hub.epoch : localEpoch;
            if (!force) {
                const existingInFlight = inFlightMap.get(user.id);
                if (existingInFlight && existingInFlight.epoch === currentEpoch) {
                    return cloneSnapshot(await existingInFlight.promise);
                }
                if (hub?.snapshot
                    && hub.userId === user.id
                    && hub.snapshot.userId === user.id
                    && !hub.snapshot.loadError
                    && (Date.now() - hub.updatedAt) < 30000) {
                    return cloneSnapshot(hub.snapshot);
                }
            }

            const promise = doLoad(client, user, currentEpoch);
            const entry = {promise, epoch: currentEpoch};
            inFlightMap.set(user.id, entry);
            try {
                return cloneSnapshot(await promise);
            } finally {
                if (inFlightMap.get(user.id) === entry) inFlightMap.delete(user.id);
            }
        },
        async upload(file, existingTracks = [], quota = DEFAULT_AMBIENT_QUOTA, options = {}) {
            const {client, user} = await sessionUser();
            if (!user?.id) throw new Error('请先登录后再上传到云端。');
            // Reject invalid or oversized files before allocating a digest buffer.
            // Full quota checks must wait until an earlier insert has been reconciled.
            const error = validateCloudAudioFile(file, [], {maxFileBytes: quota?.maxFileBytes});
            if (error) throw new Error(error);
            // Start tracking before hashing. Two fast uploads may otherwise finish
            // their hashes on opposite sides of a successful insert.
            const prior = [...activeUploads].filter(item => item.userId === user.id && item.size === file.size);
            const upload = {userId: user.id, size: file.size, identity: uploadIdentity(user.id, file)};
            activeUploads.add(upload);
            upload.task = upload.identity.then(async identity => {
                upload.key = identity.key;
                for (const item of prior) {
                    if ((await item.identity).key === identity.key) return item.task;
                }
                return exclusive(identity.key, async () => {
                    const created = await uploadFile(client, user.id, file, existingTracks, quota, options, identity);
                    notifyChange({type: 'upload', userId: user.id, track: created});
                    return created;
                });
            });
            try { return await upload.task; } finally { activeUploads.delete(upload); }
        },
        async download(track) {
            if (!track?.id || !track?.file_path) throw new Error('无效的云端曲目记录。');
            const cached = await cache.get(track.id, track.file_path);
            if (cached) return {arrayBuffer: cached, fromCache: true};

            const {client, user} = await sessionUser();
            if (!user?.id) throw new Error('请先登录后再播放云端音频。');

            const {data, error} = await client.storage
                .from(AMBIENT_BUCKET)
                .download(track.file_path);
            if (error) throw error;
            if (!data) throw new Error('云端音频文件不存在或已失效。');

            const arrayBuffer = typeof data.arrayBuffer === 'function' ? await data.arrayBuffer() : data;
            await cache.put(track.id, track.file_path, arrayBuffer).catch(() => {});
            return {arrayBuffer, fromCache: false};
        },
        async remove(track) {
            if (!track?.id) return {deleted: false, cleanupOk: true, pendingCount: 0, pendingBytes: 0};
            const {client, user} = await sessionUser();
            if (!user?.id) throw new Error('请先登录后再操作云端曲库。');

            let usedFallbackDelete = false;
            try {
                const {error: rpcErr} = await client.rpc('ambient_delete_track_atomic', {p_track_id: track.id});
                if (rpcErr) {
                    if (isMissingRpcError(rpcErr, 'ambient_delete_track_atomic')) {
                        usedFallbackDelete = true;
                    } else {
                        throw rpcErr;
                    }
                }
            } catch (err) {
                if (isMissingRpcError(err, 'ambient_delete_track_atomic')) {
                    usedFallbackDelete = true;
                } else {
                    throw err;
                }
            }

            let finalResult;
            if (usedFallbackDelete) {
                const {error} = await client
                    .from('user_ambient_tracks')
                    .delete()
                    .eq('id', track.id)
                    .eq('user_id', user.id);
                if (error) throw error;

                journal.forgetTrack(user.id, track.id);
                await cache.remove(track.id).catch(() => {});
                finalResult = await safeRemoveFallbackFile(client, user.id, track.file_path, track.size_bytes);
                notifyChange({type: 'remove', userId: user.id, trackId: track.id, result: finalResult});
                return finalResult;
            }

            journal.forgetTrack(user.id, track.id);
            await cache.remove(track.id).catch(() => {});
            const drain = await drainPendingDeletionsForUser(client, user.id);
            if (drain.unavailable && track.file_path) {
                finalResult = await safeRemoveFallbackFile(client, user.id, track.file_path, track.size_bytes);
                notifyChange({type: 'remove', userId: user.id, trackId: track.id, result: finalResult});
                return finalResult;
            }
            finalResult = {
                deleted: true,
                cleanupOk: drain.ok,
                pendingCount: drain.remaining || 0,
                pendingBytes: drain.remainingBytes || 0,
                cleanupError: drain.error || null,
            };
            notifyChange({type: 'remove', userId: user.id, trackId: track.id, result: finalResult});
            return finalResult;
        },
        async drainPendingDeletions() {
            const {client, user} = await sessionUser();
            if (!user?.id) return {ok: false, remaining: 0, remainingBytes: 0};
            const res = await drainPendingDeletionsForUser(client, user.id);
            notifyChange({type: 'drain', userId: user.id, result: res});
            return res;
        },
        async clearCache() {
            journal.clearMemory();
            notifyChange({type: 'clear'});
            await cache.clear().catch(() => {});
        },
        subscribeChange(fn) {
            if (typeof fn !== 'function') return () => {};
            const hub = activeHub();
            if (hub) {
                hub.listeners.add(fn);
                return () => hub.listeners.delete(fn);
            }
            localListeners.add(fn);
            return () => localListeners.delete(fn);
        },
        async subscribeAuth(onChange) {
            try {
                const client = await getClient();
                const sub = client.auth.onAuthStateChange((event, session) => {
                    if (event === 'SIGNED_OUT') {
                        journal.clearMemory();
                        notifyChange({type: 'clear'});
                    }
                    onChange(event, session);
                });
                return () => sub?.data?.subscription?.unsubscribe?.();
            } catch {
                return () => {};
            }
        },
    };
}
