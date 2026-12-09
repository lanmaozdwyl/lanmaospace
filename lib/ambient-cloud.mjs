import {getSupabase} from './supabase-client.js';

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
const CACHE_STORE_NAME = 'tracks';
const MAX_CACHE_ENTRIES = 20;
const MAX_CACHE_BYTES = 150 * 1024 * 1024;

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

export function trackStoragePath(userId, filename, randomId) {
    if (typeof userId !== 'string' || !userId) throw new Error('缺少用户标识，无法生成存储路径。');
    const id = randomId || globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    return `${userId}/${id}.${fileExtension(filename)}`;
}

export function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
    if (num >= 1024) return `${Math.round(num / 1024)} KB`;
    return `${Math.max(0, Math.round(num))} B`;
}

export function validateCloudAudioFile(file, existingTracks = [], quota = DEFAULT_AMBIENT_QUOTA) {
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
    const maxTracks = quota?.maxTracks || DEFAULT_AMBIENT_QUOTA.maxTracks;
    if (existingTracks.length >= maxTracks) {
        return `云端曲库已满（最多 ${maxTracks} 首），请先删除旧曲目。`;
    }
    const usedBytes = existingTracks.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
    const maxTotal = quota?.maxTotalBytes || DEFAULT_AMBIENT_QUOTA.maxTotalBytes;
    if (usedBytes + file.size > maxTotal) {
        return `云端总容量已满（上限 ${formatBytes(maxTotal)}），请先删除部分曲目。`;
    }
    return null;
}

export function createAudioBlobCache({indexedDB: idb = globalThis.indexedDB} = {}) {
    let dbPromise = null;
    function openDb() {
        if (!idb || typeof idb.open !== 'function') return Promise.resolve(null);
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(resolve => {
            try {
                const req = idb.open(CACHE_DB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
                        db.createObjectStore(CACHE_STORE_NAME, {keyPath: 'id'});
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
                const tx = db.transaction(CACHE_STORE_NAME, mode);
                const store = tx.objectStore(CACHE_STORE_NAME);
                const result = fn(store, tx);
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
            const entry = await runTx('readwrite', store => {
                const state = {__hasResult: true, value: null};
                const req = store.get(id);
                req.onsuccess = () => {
                    const row = req.result;
                    if (row && (!filePath || row.filePath === filePath) && row.buffer) {
                        row.lastAccess = Date.now();
                        try { store.put(row); } catch {}
                        state.value = row.buffer;
                    }
                };
                return state;
            });
            return entry || null;
        },
        async put(id, filePath, arrayBuffer) {
            if (!id || !arrayBuffer || arrayBuffer.byteLength > MAX_CACHE_BYTES) return;
            await runTx('readwrite', store => {
                const now = Date.now();
                store.put({
                    id,
                    filePath,
                    buffer: arrayBuffer,
                    bytes: arrayBuffer.byteLength,
                    lastAccess: now,
                });
                const allReq = store.getAll();
                allReq.onsuccess = () => {
                    const rows = (allReq.result || []).sort((a, b) => (a.lastAccess || 0) - (b.lastAccess || 0));
                    let totalBytes = rows.reduce((sum, r) => sum + (Number(r.bytes) || 0), 0);
                    let count = rows.length;
                    for (const row of rows) {
                        if (row.id === id) continue;
                        if (count <= MAX_CACHE_ENTRIES && totalBytes <= MAX_CACHE_BYTES) break;
                        store.delete(row.id);
                        count -= 1;
                        totalBytes -= Number(row.bytes) || 0;
                    }
                };
            });
        },
        async remove(id) {
            if (!id) return;
            await runTx('readwrite', store => { store.delete(id); });
        },
        async clear() {
            await runTx('readwrite', store => { store.clear(); });
        },
    };
}

function isMissingSchemaError(error) {
    const code = String(error?.code || '');
    const msg = String(error?.message || '');
    return code === '42P01' || code === 'PGRST205' || msg.includes('user_ambient_tracks') && msg.includes('does not exist');
}

function normalizeQuotaRow(row, userId, ownerUid) {
    if (!row || typeof row !== 'object') return quotaForUser(userId, ownerUid);
    return {
        isOwner: Boolean(row.is_owner),
        maxTracks: Number(row.max_tracks) || DEFAULT_AMBIENT_QUOTA.maxTracks,
        maxFileBytes: Number(row.max_file_bytes) || DEFAULT_AMBIENT_QUOTA.maxFileBytes,
        maxTotalBytes: Number(row.max_total_bytes) || DEFAULT_AMBIENT_QUOTA.maxTotalBytes,
    };
}

export function createAmbientCloudStore({
    getClient = getSupabase,
    ownerUid = () => globalThis.window?.LANMAO_MEMO_CONFIG?.ownerUid,
    cache = createAudioBlobCache(),
} = {}) {
    async function sessionUser() {
        const client = await getClient();
        const {data, error} = await client.auth.getSession();
        if (error) throw error;
        return {client, user: data?.session?.user || null};
    }

    return {
        async load() {
            const {client, user} = await sessionUser();
            if (!user?.id) {
                return {signedIn: false, ready: true, userId: null, tracks: [], quota: {...DEFAULT_AMBIENT_QUOTA}};
            }
            const resolvedOwner = typeof ownerUid === 'function' ? ownerUid() : ownerUid;
            let quota = quotaForUser(user.id, resolvedOwner);
            try {
                const {data: rpcData, error: rpcErr} = await client.rpc('ambient_track_quota');
                if (!rpcErr) {
                    const first = Array.isArray(rpcData) ? rpcData[0] : rpcData;
                    quota = normalizeQuotaRow(first, user.id, resolvedOwner);
                }
            } catch {}

            const {data: tracks, error} = await client
                .from('user_ambient_tracks')
                .select('id, user_id, title, file_path, mime_type, size_bytes, created_at')
                .eq('user_id', user.id)
                .order('created_at', {ascending: false});

            if (error) {
                if (isMissingSchemaError(error)) {
                    return {signedIn: true, ready: false, setupNeeded: true, userId: user.id, tracks: [], quota};
                }
                throw error;
            }
            return {
                signedIn: true,
                ready: true,
                setupNeeded: false,
                userId: user.id,
                tracks: Array.isArray(tracks) ? tracks : [],
                quota,
            };
        },
        async upload(file, existingTracks = [], quota = DEFAULT_AMBIENT_QUOTA) {
            const {client, user} = await sessionUser();
            if (!user?.id) throw new Error('请先登录后再上传到云端。');
            const validationError = validateCloudAudioFile(file, existingTracks, quota);
            if (validationError) throw new Error(validationError);

            const filePath = trackStoragePath(user.id, file.name);
            const mimeType = resolveMimeType(file);
            const title = sanitizeTrackTitle(file.name);

            const {error: uploadErr} = await client.storage
                .from(AMBIENT_BUCKET)
                .upload(filePath, file, {contentType: mimeType, upsert: false});
            if (uploadErr) throw uploadErr;

            const {data: inserted, error: insertErr} = await client
                .from('user_ambient_tracks')
                .insert({
                    user_id: user.id,
                    title,
                    file_path: filePath,
                    mime_type: mimeType,
                    size_bytes: file.size,
                })
                .select('id, user_id, title, file_path, mime_type, size_bytes, created_at')
                .single();

            if (insertErr) {
                await client.storage.from(AMBIENT_BUCKET).remove([filePath]).catch(() => {});
                throw insertErr;
            }

            try {
                const buf = await file.arrayBuffer();
                await cache.put(inserted.id, inserted.file_path, buf);
            } catch {}

            return inserted;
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
            if (!track?.id) return;
            const {client, user} = await sessionUser();
            if (!user?.id) throw new Error('请先登录后再操作云端曲库。');

            const {error} = await client
                .from('user_ambient_tracks')
                .delete()
                .eq('id', track.id)
                .eq('user_id', user.id);
            if (error) throw error;

            if (track.file_path) {
                await client.storage.from(AMBIENT_BUCKET).remove([track.file_path]).catch(() => {});
            }
            await cache.remove(track.id).catch(() => {});
        },
        async clearCache() {
            await cache.clear().catch(() => {});
        },
        async subscribeAuth(onChange) {
            try {
                const client = await getClient();
                const sub = client.auth.onAuthStateChange((event, session) => {
                    onChange(event, session);
                });
                return () => sub?.data?.subscription?.unsubscribe?.();
            } catch {
                return () => {};
            }
        },
    };
}
