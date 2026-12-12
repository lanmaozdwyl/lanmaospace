// 云端音频只在本机保留可丢弃的副本。任一缓存故障都应允许转向云端读取。
const CACHE_DB_NAME = 'lanmao_ambient_cloud_cache_v1';
const CACHE_DB_VERSION = 2;
const CACHE_STORE_NAME = 'tracks';
const CACHE_META_STORE_NAME = 'tracks_meta';
const MAX_CACHE_ENTRIES = 20;
const MAX_CACHE_BYTES = 150 * 1024 * 1024;

function browserIndexedDB() {
    try { return globalThis.indexedDB; } catch { return null; }
}

export function createAudioBlobCache({
    indexedDB: idb = browserIndexedDB(),
    maxEntries = MAX_CACHE_ENTRIES,
    maxBytes = MAX_CACHE_BYTES,
    now = Date.now,
    timeoutMs = 2000,
} = {}) {
    let connection = null;
    let opening = null;
    function close(db) {
        if (connection === db) connection = null;
        try { db.close(); } catch {}
    }

    function openDb() {
        if (!idb) return Promise.resolve(null);
        if (connection) return Promise.resolve(connection);
        if (opening) return opening;
        opening = new Promise(resolve => {
            let settled = false;
            const timer = setTimeout(() => finish(null), timeoutMs);
            function finish(db) {
                if (settled) {
                    if (db) close(db);
                    return;
                }
                settled = true;
                clearTimeout(timer);
                if (db) {
                    connection = db;
                    db.onversionchange = () => close(db);
                    db.onclose = () => { if (connection === db) connection = null; };
                }
                resolve(db);
            }
            try {
                const req = idb.open(CACHE_DB_NAME, CACHE_DB_VERSION);
                req.onsuccess = () => finish(req.result);
                req.onblocked = req.onerror = () => finish(null);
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
            } catch {
                finish(null);
            }
        }).finally(() => { opening = null; });
        return opening;
    }

    async function runTx(mode, fn) {
        const db = await openDb();
        if (!db) return null;
        return new Promise(resolve => {
            let tx;
            let result;
            function finish(value = null) {
                clearTimeout(timer);
                resolve(value);
            }
            function abort() {
                try { tx?.abort(); } catch {}
                finish();
            }
            const timer = setTimeout(abort, timeoutMs);
            try {
                tx = db.transaction([CACHE_STORE_NAME, CACHE_META_STORE_NAME], mode);
                tx.oncomplete = () => finish(result?.value ?? null);
                tx.onerror = tx.onabort = () => finish();
                result = fn(tx.objectStore(CACHE_STORE_NAME), tx.objectStore(CACHE_META_STORE_NAME));
            } catch {
                if (!tx) close(db);
                abort();
            }
        });
    }

    // 同一毫秒内，甚至不同页面的读写也按事务顺序排序；只扫描最多 20 条轻量元数据。
    function touch(metaStore, tracksStore, id, filePath, bytes, evict) {
        const req = metaStore.getAll();
        req.onsuccess = () => {
            const rows = req.result || [];
            const lastAccess = rows.reduce((next, row) =>
                Number.isSafeInteger(row.lastAccess) ? Math.max(next, row.lastAccess + 1) : next, now());
            metaStore.put({id, filePath, bytes, lastAccess});
            if (!evict) return;
            const others = rows.filter(row => row.id !== id)
                .sort((a, b) => (a.lastAccess || 0) - (b.lastAccess || 0));
            let totalBytes = others.reduce((sum, row) => sum + (Number(row.bytes) || 0), bytes);
            let count = others.length + 1;
            for (const row of others) {
                if (count <= maxEntries && totalBytes <= maxBytes) break;
                metaStore.delete(row.id);
                tracksStore.delete(row.id);
                count--;
                totalBytes -= Number(row.bytes) || 0;
            }
        };
    }

    return {
        async get(id, filePath) {
            if (!id) return null;
            const entry = await runTx('readwrite', (tracksStore, metaStore) => {
                const state = {value: null};
                const req = tracksStore.get(id);
                req.onsuccess = () => {
                    const row = req.result;
                    if (row && (!filePath || row.filePath === filePath) && row.buffer) {
                        touch(metaStore, tracksStore, row.id, row.filePath, row.buffer.byteLength, false);
                        state.value = row.buffer;
                    }
                };
                return state;
            });
            return entry || null;
        },
        async put(id, filePath, arrayBuffer) {
            if (!id || !arrayBuffer?.byteLength || arrayBuffer.byteLength > maxBytes || maxEntries < 1) return;
            await runTx('readwrite', (tracksStore, metaStore) => {
                tracksStore.put({id, filePath, buffer: arrayBuffer});
                touch(metaStore, tracksStore, id, filePath, arrayBuffer.byteLength, true);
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
