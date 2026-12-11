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

function uploadAttemptKey(userId, file) {
    return `${userId}:${file?.name || ''}:${Number(file?.size) || 0}:${file?.lastModified ?? ''}`;
}

export function createAmbientCloudStore({
    getClient = getSupabase,
    ownerUid = () => globalThis.window?.LANMAO_MEMO_CONFIG?.ownerUid,
    cache = createAudioBlobCache(),
} = {}) {
    const pendingUploads = new Map();

    async function sessionUser() {
        const client = await getClient();
        const {data, error} = await client.auth.getSession();
        if (error) throw error;
        return {client, user: data?.session?.user || null};
    }

    async function fetchQuota(client, userId) {
        const resolvedOwner = typeof ownerUid === 'function' ? ownerUid() : ownerUid;
        let quota = quotaForUser(userId, resolvedOwner);
        try {
            const {data: rpcData, error: rpcErr} = await client.rpc('ambient_track_quota');
            if (!rpcErr) {
                const first = Array.isArray(rpcData) ? rpcData[0] : rpcData;
                quota = normalizeQuotaRow(first, userId, resolvedOwner);
            }
        } catch {}
        return quota;
    }

    async function lookupTrackById(client, userId, trackId) {
        const query = client
            .from('user_ambient_tracks')
            .select('id, user_id, title, file_path, mime_type, size_bytes, created_at')
            .eq('id', trackId)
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

    async function drainPendingDeletionsForUser(client, userId) {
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
                return {ok: false, remaining: 1, remainingBytes: 0, error};
            }
            rows = Array.isArray(data) ? data : [];
        } catch (error) {
            if (isMissingSchemaError(error, 'ambient_track_deletions')) {
                return {ok: true, remaining: 0, remainingBytes: 0, unavailable: true};
            }
            return {ok: false, remaining: 1, remainingBytes: 0, error};
        }

        if (!rows.length) {
            return {ok: true, remaining: 0, remainingBytes: 0, cleared: 0};
        }

        const totalBytes = rows.reduce((sum, item) => sum + (Number(item?.size_bytes) || 0), 0);
        const paths = rows.map(item => item.file_path).filter(Boolean);
        if (paths.length) {
            try {
                const removed = await client.storage.from(AMBIENT_BUCKET).remove(paths);
                if (removed?.error) {
                    return {ok: false, remaining: rows.length, remainingBytes: totalBytes, error: removed.error};
                }
            } catch (error) {
                return {ok: false, remaining: rows.length, remainingBytes: totalBytes, error};
            }
        }

        const ids = rows.map(item => item.id).filter(Boolean);
        let remaining = 0;
        let remainingBytes = 0;
        let lastError = null;
        for (let i = 0; i < ids.length; i += DELETION_BATCH_SIZE) {
            const chunkRows = rows.slice(i, i + DELETION_BATCH_SIZE);
            const chunkIds = chunkRows.map(item => item.id).filter(Boolean);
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

        return {
            ok: remaining === 0,
            remaining,
            remainingBytes,
            cleared: Math.max(0, rows.length - remaining),
            error: lastError,
        };
    }

    async function warmTrackCache(track, file) {
        if (!track?.id || !track?.file_path) return;
        try {
            const buf = await file.arrayBuffer();
            await cache.put(track.id, track.file_path, buf);
        } catch {}
    }

    return {
        async load() {
            const {client, user} = await sessionUser();
            if (!user?.id) {
                return {
                    signedIn: false,
                    ready: true,
                    userId: null,
                    tracks: [],
                    quota: {...DEFAULT_AMBIENT_QUOTA},
                    pendingDeletions: 0,
                    pendingBytes: 0,
                };
            }

            const drain = await drainPendingDeletionsForUser(client, user.id);
            const quota = await fetchQuota(client, user.id);

            const {data: tracks, error} = await client
                .from('user_ambient_tracks')
                .select('id, user_id, title, file_path, mime_type, size_bytes, created_at')
                .eq('user_id', user.id)
                .order('created_at', {ascending: false});

            if (error) {
                if (isMissingSchemaError(error)) {
                    return {
                        signedIn: true,
                        ready: false,
                        setupNeeded: true,
                        userId: user.id,
                        tracks: [],
                        quota,
                        pendingDeletions: drain.remaining || 0,
                        pendingBytes: drain.remainingBytes || 0,
                    };
                }
                throw error;
            }

            const pendingDeletions = drain.unavailable ? (quota.pendingDeletions || 0) : (drain.remaining || 0);
            const pendingBytes = drain.unavailable ? (quota.pendingBytes || 0) : (drain.remainingBytes || 0);
            return {
                signedIn: true,
                ready: true,
                setupNeeded: false,
                userId: user.id,
                tracks: Array.isArray(tracks) ? tracks : [],
                quota: {...quota, pendingDeletions, pendingBytes},
                pendingDeletions,
                pendingBytes,
            };
        },
        async upload(file, existingTracks = [], quota = DEFAULT_AMBIENT_QUOTA, options = {}) {
            const {client, user} = await sessionUser();
            if (!user?.id) throw new Error('请先登录后再上传到云端。');

            const attemptKey = uploadAttemptKey(user.id, file);
            let attempt = pendingUploads.get(attemptKey) || null;

            if (attempt) {
                try {
                    const {data: recovered, error: lookupErr} = await lookupTrackById(client, user.id, attempt.id);
                    if (!lookupErr && recovered?.id) {
                        pendingUploads.delete(attemptKey);
                        await warmTrackCache(recovered, file);
                        return recovered;
                    }
                } catch {}
            } else {
                const validationError = validateCloudAudioFile(file, existingTracks, quota, options.pending);
                if (validationError) throw new Error(validationError);
                const id = options.attemptId || generateTrackId();
                attempt = {
                    id,
                    filePath: trackStoragePath(user.id, file.name, id),
                    uploaded: false,
                };
                pendingUploads.set(attemptKey, attempt);
            }

            const mimeType = resolveMimeType(file);
            const title = sanitizeTrackTitle(file.name);

            if (!attempt.uploaded) {
                const {error: uploadErr} = await client.storage
                    .from(AMBIENT_BUCKET)
                    .upload(attempt.filePath, file, {contentType: mimeType, upsert: false});
                if (uploadErr) {
                    if (isStorageAlreadyExistsError(uploadErr)) {
                        attempt.uploaded = true;
                    } else {
                        throw uploadErr;
                    }
                } else {
                    attempt.uploaded = true;
                }
            }

            let inserted = null;
            let insertErr = null;
            try {
                const res = await client
                    .from('user_ambient_tracks')
                    .insert({
                        id: attempt.id,
                        user_id: user.id,
                        title,
                        file_path: attempt.filePath,
                        mime_type: mimeType,
                        size_bytes: file.size,
                    })
                    .select('id, user_id, title, file_path, mime_type, size_bytes, created_at')
                    .single();
                inserted = res?.data || null;
                insertErr = res?.error || null;
            } catch (err) {
                insertErr = err;
            }

            if (insertErr || !inserted?.id) {
                let confirmed = null;
                let checkErr = null;
                try {
                    const check = await lookupTrackById(client, user.id, attempt.id);
                    confirmed = check?.data || null;
                    checkErr = check?.error || null;
                } catch (err) {
                    checkErr = err;
                }

                if (!checkErr && confirmed?.id) {
                    pendingUploads.delete(attemptKey);
                    await warmTrackCache(confirmed, file);
                    return confirmed;
                }

                // 只有在确认数据库未登记该曲目时，才安全清理刚刚上传的音频文件；
                // 核对查询本身失败时保留待重试编号与存储文件，避免误删已入库音频。
                if (!checkErr && !confirmed) {
                    await client.storage.from(AMBIENT_BUCKET).remove([attempt.filePath]).catch(() => {});
                    pendingUploads.delete(attemptKey);
                    throw insertErr || new Error('云端曲目登记失败，请稍后重试。');
                }

                const unconfirmedError = new Error('网络中断，上传结果暂未确认；音频文件已保留，请恢复连接后点击重试（不会重复扣减配额）。');
                unconfirmedError.unconfirmed = true;
                unconfirmedError.attemptId = attempt.id;
                throw unconfirmedError;
            }

            pendingUploads.delete(attemptKey);
            await warmTrackCache(inserted, file);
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

            if (usedFallbackDelete) {
                const {error} = await client
                    .from('user_ambient_tracks')
                    .delete()
                    .eq('id', track.id)
                    .eq('user_id', user.id);
                if (error) throw error;

                await cache.remove(track.id).catch(() => {});
                if (track.file_path) {
                    try {
                        const removed = await client.storage.from(AMBIENT_BUCKET).remove([track.file_path]);
                        if (removed?.error) {
                            return {
                                deleted: true,
                                cleanupOk: false,
                                pendingCount: 1,
                                pendingBytes: Number(track.size_bytes) || 0,
                                cleanupError: removed.error,
                            };
                        }
                    } catch (cleanupError) {
                        return {
                            deleted: true,
                            cleanupOk: false,
                            pendingCount: 1,
                            pendingBytes: Number(track.size_bytes) || 0,
                            cleanupError,
                        };
                    }
                }
                return {deleted: true, cleanupOk: true, pendingCount: 0, pendingBytes: 0};
            }

            await cache.remove(track.id).catch(() => {});
            const drain = await drainPendingDeletionsForUser(client, user.id);
            if (drain.unavailable && track.file_path) {
                try {
                    const removed = await client.storage.from(AMBIENT_BUCKET).remove([track.file_path]);
                    if (removed?.error) {
                        return {
                            deleted: true,
                            cleanupOk: false,
                            pendingCount: 1,
                            pendingBytes: Number(track.size_bytes) || 0,
                            cleanupError: removed.error,
                        };
                    }
                } catch (cleanupError) {
                    return {
                        deleted: true,
                        cleanupOk: false,
                        pendingCount: 1,
                        pendingBytes: Number(track.size_bytes) || 0,
                        cleanupError,
                    };
                }
                return {deleted: true, cleanupOk: true, pendingCount: 0, pendingBytes: 0};
            }
            return {
                deleted: true,
                cleanupOk: drain.ok,
                pendingCount: drain.remaining || 0,
                pendingBytes: drain.remainingBytes || 0,
                cleanupError: drain.error || null,
            };
        },
        async drainPendingDeletions() {
            const {client, user} = await sessionUser();
            if (!user?.id) return {ok: false, remaining: 0, remainingBytes: 0};
            return await drainPendingDeletionsForUser(client, user.id);
        },
        async clearCache() {
            pendingUploads.clear();
            await cache.clear().catch(() => {});
        },
        async subscribeAuth(onChange) {
            try {
                const client = await getClient();
                const sub = client.auth.onAuthStateChange((event, session) => {
                    if (event === 'SIGNED_OUT') pendingUploads.clear();
                    onChange(event, session);
                });
                return () => sub?.data?.subscription?.unsubscribe?.();
            } catch {
                return () => {};
            }
        },
    };
}
