import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    AMBIENT_BUCKET,
    DEFAULT_AMBIENT_QUOTA,
    OWNER_AMBIENT_QUOTA,
    createAmbientCloudStore,
    createAudioBlobCache,
    quotaForUser,
    sanitizeTrackTitle,
    trackStoragePath,
    validateCloudAudioFile,
} from '../lib/ambient-cloud.mjs';
import {AmbientPlayer, LOCAL_AMBIENT_ID} from '../lib/ambient.mjs';
import {ReaderScene} from '../lib/reader-scene.mjs';

const OWNER_UID = '664f60db-71ad-49b8-9229-744f16b1d19a';
const GUEST_UID = '00000000-0000-4000-8000-000000000002';

function makeMemoryCache() {
    const map = new Map();
    return {
        async get(id, filePath) {
            const row = map.get(id);
            return row && row.filePath === filePath ? row.buffer : null;
        },
        async put(id, filePath, buffer) {
            map.set(id, {filePath, buffer});
        },
        async remove(id) {
            map.delete(id);
        },
        async clear() {
            map.clear();
        },
        map,
    };
}

function makeSupabaseMock({
    userId = GUEST_UID,
    rpcQuota = null,
    initialRows = [],
    initialDeletions = [],
    failInsert = false,
    failInsertAfterWrite = false,
    failCheckAfterLostInsert = false,
    failStorageRemove = false,
    missingTable = false,
    missingAtomicDeleteRpc = false,
} = {}) {
    const rows = [...initialRows];
    const deletions = [...initialDeletions];
    const storageObjects = new Map();
    let downloadCalls = 0;
    let uploadCalls = 0;
    let removeCalls = 0;
    let deletionBatchDeletes = 0;

    const client = {
        auth: {
            async getSession() {
                return {data: {session: userId ? {user: {id: userId}} : null}, error: null};
            },
            onAuthStateChange() {
                return {data: {subscription: {unsubscribe() {}}}};
            },
        },
        async rpc(name, args) {
            if (name === 'ambient_track_quota' && rpcQuota) {
                return {data: [rpcQuota], error: null};
            }
            if (name === 'ambient_delete_track_atomic') {
                if (missingAtomicDeleteRpc) {
                    return {data: null, error: {code: 'PGRST202', message: 'Could not find public.ambient_delete_track_atomic'}};
                }
                const idx = rows.findIndex(r => r.id === args?.p_track_id && (!userId || r.user_id === userId));
                if (idx === -1) return {data: [{deleted: false, file_path: null, size_bytes: 0}], error: null};
                const [removed] = rows.splice(idx, 1);
                deletions.push({
                    id: `del-${deletions.length + 1}`,
                    user_id: removed.user_id,
                    file_path: removed.file_path,
                    size_bytes: removed.size_bytes,
                    created_at: new Date().toISOString(),
                });
                return {data: [{deleted: true, file_path: removed.file_path, size_bytes: removed.size_bytes}], error: null};
            }
            return {data: null, error: {code: '42883', message: 'not mocked'}};
        },
        from(table) {
            assert.ok(table === 'user_ambient_tracks' || table === 'ambient_track_deletions');
            if (table === 'ambient_track_deletions') {
                return {
                    select() {
                        let uid = null;
                        return {
                            eq(col, val) {
                                if (col === 'user_id') uid = val;
                                return this;
                            },
                            async order() {
                                if (missingTable) return {data: null, error: {code: '42P01', message: 'relation "ambient_track_deletions" does not exist'}};
                                return {data: deletions.filter(d => !uid || d.user_id === uid), error: null};
                            },
                        };
                    },
                    delete() {
                        const filters = [];
                        return {
                            in(col, vals) {
                                filters.push({col, vals, op: 'in'});
                                return this;
                            },
                            eq(col, val) {
                                filters.push({col, val, op: 'eq'});
                                return this;
                            },
                            then(resolve) {
                                deletionBatchDeletes += 1;
                                const keep = [];
                                for (const row of deletions) {
                                    const matched = filters.every(f => f.op === 'in' ? f.vals.includes(row[f.col]) : row[f.col] === f.val);
                                    if (!matched) keep.push(row);
                                }
                                deletions.splice(0, deletions.length, ...keep);
                                resolve({error: null});
                            },
                        };
                    },
                };
            }
            return {
                select() {
                    const filters = [];
                    return {
                        eq(col, val) {
                            filters.push([col, val]);
                            return this;
                        },
                        async order() {
                            if (missingTable) return {data: null, error: {code: '42P01', message: 'relation "user_ambient_tracks" does not exist'}};
                            return {data: rows.filter(r => filters.every(([c, v]) => r[c] === v)), error: null};
                        },
                        async maybeSingle() {
                            if (client.__failCheckAfterLostInsert ?? failCheckAfterLostInsert) {
                                return {data: null, error: new Error('network check failed')};
                            }
                            const found = rows.find(r => filters.every(([c, v]) => r[c] === v)) || null;
                            return {data: found, error: null};
                        },
                    };
                },
                insert(payload) {
                    return {
                        select() {
                            return {
                                async single() {
                                    if (client.__insertTimeout) throw new Error('timeout before response');
                                    if (client.__failInsert ?? failInsert) {
                                        return {data: null, status: 400, error: Object.assign(new Error('quota trigger rejected'), {code: 'P0001'})};
                                    }
                                    const row = {
                                        id: payload.id || `track-${rows.length + 1}`,
                                        created_at: new Date().toISOString(),
                                        ...payload,
                                    };
                                    rows.unshift(row);
                                    if (client.__failInsertAfterWrite ?? failInsertAfterWrite) {
                                        return {data: null, error: new Error('gateway timeout after insert')};
                                    }
                                    return {data: row, error: null};
                                },
                            };
                        },
                    };
                },
                delete() {
                    const filters = {};
                    return {
                        eq(col, val) {
                            filters[col] = val;
                            return this;
                        },
                        then(resolve) {
                            const idx = rows.findIndex(r => (!filters.id || r.id === filters.id) && (!filters.user_id || r.user_id === filters.user_id));
                            if (idx >= 0) rows.splice(idx, 1);
                            resolve({error: null});
                        },
                    };
                },
            };
        },
        storage: {
            from(bucket) {
                assert.equal(bucket, AMBIENT_BUCKET);
                return {
                    async upload(path, file) {
                        uploadCalls += 1;
                        storageObjects.set(path, await file.arrayBuffer());
                        return {data: {path}, error: null};
                    },
                    async download(path) {
                        downloadCalls += 1;
                        const buf = storageObjects.get(path);
                        if (!buf) return {data: null, error: new Error('not found')};
                        return {data: {async arrayBuffer() { return buf; }}, error: null};
                    },
                    async remove(paths) {
                        removeCalls += 1;
                        if (client.__throwStorageRemove) throw new Error('offline during removal');
                        if (client.__failStorageRemove ?? failStorageRemove) {
                            return {data: null, error: new Error('storage remove failed')};
                        }
                        for (const p of paths) storageObjects.delete(p);
                        return {data: paths, error: null};
                    },
                };
            },
        },
    };

    return {
        client,
        rows,
        deletions,
        storageObjects,
        get downloadCalls() { return downloadCalls; },
        get uploadCalls() { return uploadCalls; },
        get removeCalls() { return removeCalls; },
        get deletionBatchDeletes() { return deletionBatchDeletes; },
    };
}

test('普通账号与店主特例配额校验：大小、首数、总容量与安全命名', () => {
    const guestQuota = quotaForUser(GUEST_UID, OWNER_UID);
    const ownerQuota = quotaForUser(OWNER_UID, OWNER_UID);
    assert.deepEqual(guestQuota, DEFAULT_AMBIENT_QUOTA);
    assert.deepEqual(ownerQuota, OWNER_AMBIENT_QUOTA);
    assert.equal(guestQuota.maxTracks, 10);
    assert.equal(guestQuota.maxFileBytes, 20 * 1024 * 1024);
    assert.equal(ownerQuota.maxTracks, 50);
    assert.equal(ownerQuota.maxFileBytes, 50 * 1024 * 1024);

    // 25 MB：普通用户被拒绝，店主特例放行
    const bigFile = {name: '海鸥的夏天-无损.flac', type: 'audio/flac', size: 25 * 1024 * 1024};
    assert.match(validateCloudAudioFile(bigFile, [], guestQuota), /20\.0 MB/);
    assert.equal(validateCloudAudioFile(bigFile, [], ownerQuota), null);

    // 55 MB：店主也被拒绝（超出 50 MB）
    assert.match(validateCloudAudioFile({...bigFile, size: 55 * 1024 * 1024}, [], ownerQuota), /50\.0 MB/);

    // 首数上限：普通用户 10 首满、店主 10 首仍可传到 50 首
    const tenTracks = Array.from({length: 10}, (_, i) => ({id: `t${i}`, size_bytes: 1024}));
    const smallFile = {name: 'track.mp3', type: 'audio/mpeg', size: 1024 * 1024};
    assert.match(validateCloudAudioFile(smallFile, tenTracks, guestQuota), /最多 10 首/);
    assert.equal(validateCloudAudioFile(smallFile, tenTracks, ownerQuota), null);

    // 总容量上限：普通 100 MB、店主 500 MB
    const nearGuestTotal = [{id: 'a', size_bytes: 95 * 1024 * 1024}];
    assert.match(validateCloudAudioFile({...smallFile, size: 6 * 1024 * 1024}, nearGuestTotal, guestQuota), /100\.0 MB/);
    assert.equal(validateCloudAudioFile({...smallFile, size: 6 * 1024 * 1024}, nearGuestTotal, ownerQuota), null);

    // 非音频拒绝
    assert.match(validateCloudAudioFile({name: 'notes.txt', type: 'text/plain', size: 100}, [], ownerQuota), /仅支持/);
    assert.equal(sanitizeTrackTitle('  海鸥的夏天.mp3  '), '海鸥的夏天');
    assert.equal(trackStoragePath(OWNER_UID, '../evil.exe', 'uuid-1'), `${OWNER_UID}/uuid-1.mp3`);
});

test('云端曲库加载、上传回滚、缓存命中与删除同步清理', async () => {
    // 1. 未登录与表未建时的降级提示
    const anonMock = makeSupabaseMock({userId: null});
    const anonStore = createAmbientCloudStore({getClient: async () => anonMock.client, cache: makeMemoryCache()});
    const anonRes = await anonStore.load();
    assert.equal(anonRes.signedIn, false);
    assert.equal(anonRes.tracks.length, 0);

    const setupMock = makeSupabaseMock({userId: OWNER_UID, missingTable: true});
    const setupStore = createAmbientCloudStore({getClient: async () => setupMock.client, ownerUid: OWNER_UID, cache: makeMemoryCache()});
    const setupRes = await setupStore.load();
    assert.equal(setupRes.signedIn, true);
    assert.equal(setupRes.setupNeeded, true);
    assert.equal(setupRes.quota.isOwner, true);

    // 2. 数据库插入失败时自动回滚 Storage 文件
    const rollbackMock = makeSupabaseMock({userId: GUEST_UID, failInsert: true});
    const rollbackStore = createAmbientCloudStore({getClient: async () => rollbackMock.client, ownerUid: OWNER_UID, cache: makeMemoryCache()});
    const sampleFile = {name: '海鸥的夏天.mp3', type: 'audio/mpeg', size: 128, async arrayBuffer() { return new ArrayBuffer(128); }};
    await assert.rejects(() => rollbackStore.upload(sampleFile, [], DEFAULT_AMBIENT_QUOTA), /quota trigger rejected/);
    assert.equal(rollbackMock.uploadCalls, 1);
    assert.equal(rollbackMock.removeCalls, 1);
    assert.equal(rollbackMock.storageObjects.size, 0, '入库失败后存储桶必须回滚清理');

    // 3. 上传成功 -> 跨设备下载命中缓存 -> 删除同步清理
    const mock = makeSupabaseMock({
        userId: OWNER_UID,
        rpcQuota: {is_owner: true, max_tracks: 50, max_file_bytes: 52428800, max_total_bytes: 524288000},
    });
    const cache = makeMemoryCache();
    const store = createAmbientCloudStore({getClient: async () => mock.client, ownerUid: OWNER_UID, cache});
    const loaded = await store.load();
    assert.equal(loaded.quota.isOwner, true);
    assert.equal(loaded.quota.maxTracks, 50);

    const created = await store.upload(sampleFile, loaded.tracks, loaded.quota);
    assert.equal(created.title, '海鸥的夏天');
    assert.equal(mock.storageObjects.size, 1);
    assert.equal(cache.map.size, 1, '上传成功后应预热本地缓存');

    // 第一次下载：直接命中缓存（0 次网络下行）
    const hit1 = await store.download(created);
    assert.equal(hit1.fromCache, true);
    assert.equal(mock.downloadCalls, 0);

    // 清空缓存模拟新设备登录：首次拉取走云端，第二次走本地缓存
    await store.clearCache();
    const miss = await store.download(created);
    assert.equal(miss.fromCache, false);
    assert.equal(mock.downloadCalls, 1);
    const hit2 = await store.download(created);
    assert.equal(hit2.fromCache, true);
    assert.equal(mock.downloadCalls, 1);

    // 删除曲目：同步删表、删桶、删缓存
    await store.remove(created);
    assert.equal(mock.rows.length, 0);
    assert.equal(mock.storageObjects.size, 0);
    assert.equal(cache.map.size, 0);
});

test('AmbientPlayer 与 ReaderScene 播放云端曲目：内存复用不重复下载', async () => {
    const param = () => ({value: 1, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime(v) { this.value = v; }});
    const context = {
        currentTime: 0,
        state: 'running',
        destination: {},
        resume: () => Promise.resolve(),
        decodeAudioData: () => Promise.resolve({duration: 180}),
        createGain: () => ({gain: param(), connect() {}, disconnect() {}}),
        createBufferSource: () => ({connect() {}, disconnect() {}, start() {}, stop() {}}),
    };
    const states = [];
    let downloads = 0;
    const player = new AmbientPlayer({
        createContext: () => context,
        onState: s => states.push(s),
    });
    const track = {id: 'cloud-1', title: '海鸥的夏天', file_path: `${OWNER_UID}/1.mp3`, size_bytes: 2048};
    await player.playCloudTrack(track, async () => {
        downloads += 1;
        return new ArrayBuffer(16);
    });
    assert.equal(player.state, 'playing');
    assert.equal(player.current, LOCAL_AMBIENT_ID);
    assert.equal(player.activeCloudId, 'cloud-1');
    assert.equal(downloads, 1);

    player.pause();
    await player.playCloudTrack(track, async () => {
        downloads += 1;
        return new ArrayBuffer(16);
    });
    assert.equal(player.state, 'playing');
    assert.equal(downloads, 1, '同首云端曲目暂停重播应直接复用内存解码缓冲');

    // ReaderScene 云端播放与移除
    const readerStates = [];
    const scene = new ReaderScene({createContext: () => context, onState: s => readerStates.push(s)});
    await scene.playCloudTrack(track, async () => new ArrayBuffer(16));
    assert.equal(scene.state, 'playing');
    assert.equal(scene.activeCloudId, 'cloud-1');
    assert.equal(scene.localName, '海鸥的夏天');
    scene.clearLocal();
    assert.equal(scene.hasLocal, false);
    assert.equal(scene.activeCloudId, null);
});

test('supabase/ambient-tracks.sql 安全与店主特例配额边界静态检查', () => {
    const sql = fs.readFileSync(new URL('../supabase/ambient-tracks.sql', import.meta.url), 'utf8');
    assert(sql.includes('enable row level security'), '必须启用 RLS');
    assert(sql.includes('revoke all privileges on public.user_ambient_tracks from anon'), '必须拒绝匿名访问');
    assert(sql.includes(`'664f60db-71ad-49b8-9229-744f16b1d19a'::uuid`), '店主特例 UID 必须在数据库服务端校验');
    assert(sql.includes('ambient_track_quota'), '必须定义服务端配额查询 RPC');
    assert(sql.includes('enforce_ambient_track_quota'), '必须定义服务端 BEFORE INSERT 配额触发器');
    assert(sql.includes('pg_advisory_xact_lock'), '配额触发器必须加事务锁防并发绕过');
    assert(sql.includes(`'ambient-tracks',\n  'ambient-tracks',\n  false,`), '存储桶必须保持私有 public = false');
    assert(sql.includes('ambient_track_deletions'), '必须建立待清理音频队列 ambient_track_deletions');
    assert(sql.includes('grant update (title) on public.user_ambient_tracks to authenticated'), '仅允许修改曲目标题');
    assert(sql.includes('NEW.size_bytes := v_actual_size'), '服务端触发器必须强制覆盖核验后的真实文件大小');
    assert(sql.includes('ambient_delete_track_atomic'), '必须定义原子删除与入队 RPC');
    assert(sql.includes('guard_ambient_track_update'), '必须阻止上传后篡改大小与路径');
    assert(sql.includes('guard_ambient_deletion_clear'), '文件未删前必须阻止清除待清理队列');

    const checkSql = fs.readFileSync(new URL('../supabase/ambient-tracks-check.sql', import.meta.url), 'utf8');
    assert(checkSql.includes('ambient_track_deletions') && checkSql.includes('ambient_delete_track_atomic'), '必须包含云端音轨只读自检脚本');
});

test('弱网上传回执丢失时先按固定 ID 核对，严禁误删已入库音频；核对失败重试仍复用同一 ID', async () => {
    // 1. 写入已落库但 insert 回包超时 -> 核对成功直接恢复，不得删除存储文件
    const lostAckMock = makeSupabaseMock({userId: GUEST_UID, failInsertAfterWrite: true});
    const lostAckStore = createAmbientCloudStore({getClient: async () => lostAckMock.client, ownerUid: OWNER_UID, cache: makeMemoryCache()});
    const fileA = {name: '雨后初霁.mp3', type: 'audio/mpeg', size: 256, lastModified: 1001, async arrayBuffer() { return new ArrayBuffer(256); }};
    const recovered = await lostAckStore.upload(fileA, [], DEFAULT_AMBIENT_QUOTA);
    assert.equal(lostAckMock.rows.length, 1);
    assert.equal(lostAckMock.storageObjects.size, 1);
    assert.equal(lostAckMock.removeCalls, 0, '回执丢失但已入库时绝不能误删刚上传的音频');
    assert.equal(recovered.id, lostAckMock.rows[0].id);

    // 2. 写入已落库，insert 回包超时且首次核对也断网 -> 保留文件并抛 unconfirmed；恢复后重试复用同一 ID 不重复上传
    const retryMock = makeSupabaseMock({userId: GUEST_UID, failInsertAfterWrite: true, failCheckAfterLostInsert: true});
    const retryStore = createAmbientCloudStore({getClient: async () => retryMock.client, ownerUid: OWNER_UID, cache: makeMemoryCache()});
    const fileB = {name: '夏夜虫鸣.mp3', type: 'audio/mpeg', size: 512, lastModified: 2002, async arrayBuffer() { return new ArrayBuffer(512); }};
    await assert.rejects(() => retryStore.upload(fileB, [], DEFAULT_AMBIENT_QUOTA), err => Boolean(err.unconfirmed));
    assert.equal(retryMock.rows.length, 1);
    assert.equal(retryMock.storageObjects.size, 1);
    assert.equal(retryMock.removeCalls, 0, '核对失败时不得清理已上传文件');

    retryMock.client.__failCheckAfterLostInsert = false;
    retryMock.client.__failInsertAfterWrite = false;
    const retried = await retryStore.upload(fileB, [], DEFAULT_AMBIENT_QUOTA);
    assert.equal(retried.id, retryMock.rows[0].id);
    assert.equal(retryMock.uploadCalls, 1, '重试同一文件应直接复用固定 ID，不重复上传');
    assert.equal(retryMock.rows.length, 1);
});

function retryFixture(options = {}) {
    const mock = makeSupabaseMock(options);
    const entries = new Map();
    const storage = {
        get length() { return entries.size; },
        key(i) { return [...entries.keys()][i]; },
        getItem(key) { return entries.get(key) ?? null; },
        setItem(key, value) { entries.set(key, value); },
        removeItem(key) { entries.delete(key); },
    };
    const open = (client = mock.client) => createAmbientCloudStore({getClient: async () => client, cache: makeMemoryCache(), storage});
    const file = (byte = 1) => ({
        name: '私人录音.mp3', type: 'audio/mpeg', lastModified: 100, size: 32,
        async arrayBuffer() { return new Uint8Array(this.size).fill(byte).buffer; },
    });
    return {mock, entries, storage, open, file};
}

test('刷新后重新选取相同音频，先核对丢失的回执，满额也不重复上传', async () => {
    const {mock, open, entries, file} = retryFixture({failInsertAfterWrite: true, failCheckAfterLostInsert: true});
    await assert.rejects(open().upload(file()), {unconfirmed: true});
    assert.equal(entries.size, 1);
    assert.doesNotMatch(JSON.stringify([...entries]), /私人录音/);
    await assert.rejects(open().upload(file()), {unconfirmed: true});
    assert.equal(mock.rows.length, 1, '二次核对也断网时不得再插入');
    mock.client.__failCheckAfterLostInsert = false;
    const page = open();
    const {tracks} = await page.load();
    const track = await page.upload({...file(), lastModified: 200}, tracks, {maxTracks: 1, maxTotalBytes: 32});
    assert.equal(track.recovered, true);
    assert.equal(track.id, mock.rows[0].id);
    assert.equal(mock.uploadCalls, 1);
    assert.equal(mock.storageObjects.size, 1);
    assert.equal(mock.removeCalls, 0);
    assert.equal(entries.size, 0);
});

test('同名同大小的不同音频与不同账号互不影响，同页并发只上传一次', async () => {
    const {mock, open, entries, file} = retryFixture({failInsertAfterWrite: true, failCheckAfterLostInsert: true});
    await assert.rejects(open().upload(file()), {unconfirmed: true});
    const other = makeSupabaseMock({userId: OWNER_UID});
    const second = await open(other.client).upload(file());
    assert.notEqual(second.id, mock.rows[0].id);
    mock.client.__failInsertAfterWrite = false;
    mock.client.__failCheckAfterLostInsert = false;
    const [a,b] = await Promise.all([open().upload(file(2)), open().upload(file(2))]);
    assert.equal(a.id, b.id);
    assert.equal(mock.storageObjects.size, 2);
    assert.equal(mock.rows.length, 2);
    assert.equal(entries.size, 1);
});

test('登记超时且当时没有查到记录，也不能删除可能仍在提交的文件', async () => {
    const {mock, open, file} = retryFixture();
    mock.client.__insertTimeout = true;
    await assert.rejects(open().upload(file()), {unconfirmed: true});
    await open().load();
    assert.equal(mock.removeCalls, 0);
    mock.client.__insertTimeout = false;
    const track = await open().upload(file());
    assert.ok(mock.storageObjects.has(track.file_path));
    assert.equal(mock.uploadCalls, 1);
});

test('登记明确失败且删除返回错误或抛异常，刷新及手动清理均保留任务，成功后释放', async () => {
    const {open, mock, entries, file} = retryFixture({failInsert: true, failStorageRemove: true});
    await assert.rejects(open().upload(file()), {cleanupPending: true, addedPending: true, pendingCount: 1, pendingBytes: 32});
    assert.equal(mock.storageObjects.size, 1);
    const other = makeSupabaseMock({userId: OWNER_UID});
    assert.equal((await open(other.client).load()).pendingDeletions, 0);
    assert.equal(other.removeCalls, 0);
    mock.client.__throwStorageRemove = true;
    const snapshot = await open().load();
    assert.equal(snapshot.pendingDeletions, 1);
    assert.equal(snapshot.pendingBytes, 32);
    assert.equal(entries.size, 1);
    await assert.rejects(open().upload(file()), {cleanupPending: true, addedPending: false});
    assert.equal(mock.uploadCalls, 1);
    mock.client.__throwStorageRemove = false;
    mock.client.__failStorageRemove = false;
    const drained = await open().drainPendingDeletions();
    assert.equal(drained.ok, true);
    assert.equal(drained.remaining, 0);
    assert.equal(mock.storageObjects.size, 0);
    assert.equal(entries.size, 0);
    mock.client.__failInsert = false;
    await open().upload(file());
    await open().load();
    assert.equal(mock.storageObjects.size, 1, '新上传不受旧的待清理任务影响');
});

test('自动清理遇到查询失败或路径已有曲目引用时保护文件，忽略异常本地记录', async () => {
    const {mock, open, file, entries} = retryFixture({failInsert: true, failStorageRemove: true});
    await assert.rejects(open().upload(file()), {cleanupPending: true});
    mock.client.__failStorageRemove = false;
    mock.client.__failCheckAfterLostInsert = true;
    assert.equal((await open().load()).pendingDeletions, 1);
    assert.equal(mock.removeCalls, 1);
    mock.client.__failCheckAfterLostInsert = false;
    mock.rows.push({id: 'another-id', file_path: [...mock.storageObjects.keys()][0], user_id: GUEST_UID, size_bytes: 32});
    const [[key,value]] = entries;
    entries.set(key.slice(0,-4)+'ffff', JSON.stringify({...JSON.parse(value), id: '../outside'}));
    assert.equal((await open().load()).pendingDeletions, 0);
    assert.equal(mock.removeCalls, 1);
    assert.equal(mock.storageObjects.size, 1);
});

test('明确拒绝后连路径都查不到时，恢复连接自动补清理', async () => {
    const {mock, open, file} = retryFixture({failInsert: true, failCheckAfterLostInsert: true});
    await assert.rejects(open().upload(file()), {cleanupPending: true});
    assert.equal(mock.removeCalls, 0);
    mock.client.__failCheckAfterLostInsert = false;
    assert.equal((await open().load()).pendingDeletions, 0);
    assert.equal(mock.storageObjects.size, 0);
});

test('未收到回执的曲目在曲库被主动删除后，再次上传会使用新编号', async () => {
    const {mock, open, file, entries} = retryFixture({failInsertAfterWrite: true, failCheckAfterLostInsert: true});
    await assert.rejects(open().upload(file()), {unconfirmed: true});
    mock.client.__failCheckAfterLostInsert = false;
    mock.client.__failInsertAfterWrite = false;
    const [track] = (await open().load()).tracks;
    await open().remove(track);
    assert.equal(entries.size, 0);
    const newTrack = await open().upload(file());
    assert.notEqual(newTrack.id, track.id);
    assert.ok(mock.storageObjects.has(newTrack.file_path));
});

test('浏览器禁用持久化时，仍支持当前页面重试和清理', async () => {
    const {mock, open, storage, file} = retryFixture({failInsert: true, failStorageRemove: true});
    storage.setItem = storage.getItem = () => { throw new Error('denied'); };
    const store = open();
    await assert.rejects(store.upload(file()), {cleanupPending: true});
    mock.client.__failStorageRemove = false;
    assert.equal((await store.load()).pendingDeletions, 0);
    assert.equal(mock.storageObjects.size, 0);
});

test('删除时存储清理失败保留待清理队列与配额占用，恢复后批量排空', async () => {
    const mock = makeSupabaseMock({userId: GUEST_UID, failStorageRemove: true});
    const store = createAmbientCloudStore({getClient: async () => mock.client, ownerUid: OWNER_UID, cache: makeMemoryCache()});
    const sample = {name: '林间微风.mp3', type: 'audio/mpeg', size: 1024, lastModified: 3003, async arrayBuffer() { return new ArrayBuffer(1024); }};
    const created = await store.upload(sample, [], DEFAULT_AMBIENT_QUOTA);

    const remRes = await store.remove(created);
    assert.equal(remRes.deleted, true);
    assert.equal(remRes.cleanupOk, false);
    assert.equal(remRes.pendingCount, 1);
    assert.equal(remRes.pendingBytes, 1024);
    assert.equal(mock.rows.length, 0);
    assert.equal(mock.deletions.length, 1);
    assert.equal(mock.storageObjects.size, 1, '存储删除失败时文件仍在桶中并受队列追踪');

    // 待清理占用计入前端配额校验（已有 99 MB + 待清理 1 KB + 新上传 2 MB > 100 MB；不触发单首 20 MB 上限）
    const quotaCheck = validateCloudAudioFile(
        {name: 'extra.mp3', type: 'audio/mpeg', size: 2 * 1024 * 1024},
        [{id: 'existing-99m', size_bytes: 99 * 1024 * 1024}],
        DEFAULT_AMBIENT_QUOTA,
        {count: remRes.pendingCount, bytes: 1.5 * 1024 * 1024}
    );
    assert.match(quotaCheck, /100\.0 MB/);

    // 存储恢复后调用 drainPendingDeletions 排空队列
    mock.client.__failStorageRemove = false;
    const drain = await store.drainPendingDeletions();
    assert.equal(drain.ok, true);
    assert.equal(drain.remaining, 0);
    assert.equal(mock.storageObjects.size, 0);
    assert.equal(mock.deletions.length, 0);
    assert.equal(mock.deletionBatchDeletes, 1);
});

test('待清理队列与有效曲目路径冲突时，绝不删除存储音频文件，仅清除冲突队列记录', async () => {
    const activePath = `${GUEST_UID}/shared-track.mp3`;
    const orphanPath = `${GUEST_UID}/orphan-track.mp3`;
    const mock = makeSupabaseMock({
        userId: GUEST_UID,
        initialRows: [{id: 'track-active', user_id: GUEST_UID, title: '有效曲目', file_path: activePath, size_bytes: 2048}],
        initialDeletions: [
            {id: 'del-conflict', user_id: GUEST_UID, file_path: activePath, size_bytes: 2048},
            {id: 'del-orphan', user_id: GUEST_UID, file_path: orphanPath, size_bytes: 512},
        ],
    });
    mock.storageObjects.set(activePath, new ArrayBuffer(2048));
    mock.storageObjects.set(orphanPath, new ArrayBuffer(512));

    const store = createAmbientCloudStore({getClient: async () => mock.client, ownerUid: OWNER_UID, cache: makeMemoryCache()});
    const drain = await store.drainPendingDeletions();
    assert.equal(drain.ok, true);
    assert.equal(drain.remaining, 0);
    assert.equal(mock.deletions.length, 0);
    assert.equal(mock.storageObjects.has(activePath), true, '有效曲目引用的存储文件绝对不能被删队列误删');
    assert.equal(mock.storageObjects.has(orphanPath), false, '真正的孤儿文件应正常移除');
});

test('Storage 上传阶段遭遇弱网中断保留重试日志并给出友好中文提示，恢复后直接续传', async () => {
    const {mock, open, entries, file} = retryFixture();
    let failUpload = true;
    const origStorageFrom = mock.client.storage.from.bind(mock.client.storage);
    mock.client.storage.from = bucket => {
        const api = origStorageFrom(bucket);
        return {
            ...api,
            async upload(path, f, opts) {
                if (failUpload) throw new TypeError('Failed to fetch');
                return api.upload(path, f, opts);
            },
        };
    };

    await assert.rejects(() => open().upload(file()), err => Boolean(err.retryableUpload) && /网络/.test(err.message));
    assert.equal(entries.size, 1, 'Storage 断网应保留 started 上传日志以供重试');
    failUpload = false;
    const uploaded = await open().upload(file());
    assert.ok(uploaded.id);
    assert.equal(entries.size, 0, '重试成功后应清理日志');
    assert.equal(mock.rows.length, 1);
});

test('同源保活外壳共享云曲库加载请求与变更同步，避免首页与预热框架重复查库', async () => {
    const savedWindow = globalThis.window;
    let listCalls = 0;
    let quotaCalls = 0;
    const tracks = [{id: 't1', user_id: GUEST_UID, title: '山谷晨风', file_path: `${GUEST_UID}/t1.mp3`, size_bytes: 1024}];
    const mock = makeSupabaseMock({
        userId: GUEST_UID,
        initialRows: tracks,
        rpcQuota: {is_owner: false, max_tracks: 10, max_file_bytes: 20971520, max_total_bytes: 104857600, used_tracks: 1, used_bytes: 1024, pending_deletions: 0, pending_bytes: 0},
    });
    const origRpc = mock.client.rpc;
    mock.client.rpc = async (name, args) => {
        if (name === 'ambient_track_quota') quotaCalls += 1;
        return origRpc(name, args);
    };
    const origFrom = mock.client.from;
    mock.client.from = table => {
        const api = origFrom(table);
        if (table === 'user_ambient_tracks') {
            const origSelect = api.select;
            api.select = (...sArgs) => {
                listCalls += 1;
                return origSelect(...sArgs);
            };
        }
        return api;
    };

    try {
        const fakeTop = {
            location: {origin: 'https://lanmaospace-app.pages.dev'},
            LANMAO_MEMO_CONFIG: {ownerUid: OWNER_UID},
        };
        fakeTop.top = fakeTop;
        globalThis.window = fakeTop;

        const homeStore = createAmbientCloudStore({getClient: async () => mock.client, cache: makeMemoryCache(), storage: null, sharedHub: true});
        const readerStore = createAmbientCloudStore({getClient: async () => mock.client, cache: makeMemoryCache(), storage: null, sharedHub: true});
        const events = [];
        const unsub = readerStore.subscribeChange(ev => events.push(ev));

        // 1. 宿主与预热阅读器同时 load，合并为 1 次查询
        const [a, b] = await Promise.all([homeStore.load(), readerStore.load()]);
        assert.equal(a.tracks.length, 1);
        assert.equal(b.tracks.length, 1);
        assert.equal(listCalls, 1, '同源保活外壳跨页面并发 load 应合并为 1 次查询');
        assert.equal(quotaCalls, 1, '正常无待清理时只查 1 次配额 RPC');

        // 2. 近期再次 load 直接命中共享缓存（0 新增查询）
        const cached = await readerStore.load();
        assert.equal(cached.tracks.length, 1);
        assert.equal(listCalls, 1);

        // 3. 宿主上传新曲目后，预热子页收到变更通知并保持同步
        const f = {name: '跨页同步.mp3', type: 'audio/mpeg', size: 128, async arrayBuffer() { return new ArrayBuffer(128); }};
        const created = await homeStore.upload(f, a.tracks, a.quota);
        assert.ok(events.some(ev => ev.type === 'upload' && ev.track?.id === created.id));
        const synced = await readerStore.load();
        assert.equal(synced.tracks.length, 2);
        unsub();
    } finally {
        globalThis.window = savedWindow;
    }
});

test('跨账号切换隔离共享缓存，过期在途请求不会污染新账号数据', async () => {
    const savedWindow = globalThis.window;
    let activeUser = GUEST_UID;
    let releaseGuestLoad;
    const guestTracks = [{id: 'guest-t1', user_id: GUEST_UID, title: '访客曲目', file_path: `${GUEST_UID}/g1.mp3`, size_bytes: 512}];
    const ownerTracks = [{id: 'owner-t1', user_id: OWNER_UID, title: '店主曲目', file_path: `${OWNER_UID}/o1.mp3`, size_bytes: 1024}];

    const client = {
        auth: {
            async getSession() { return {data: {session: activeUser ? {user: {id: activeUser}} : null}, error: null}; },
            onAuthStateChange() { return {data: {subscription: {unsubscribe() {}}}}; },
        },
        async rpc(name) {
            if (name === 'ambient_track_quota') {
                return {data: [{is_owner: activeUser === OWNER_UID, max_tracks: activeUser === OWNER_UID ? 50 : 10, max_file_bytes: 20971520, max_total_bytes: 104857600, used_tracks: 1, used_bytes: 512, pending_deletions: 0, pending_bytes: 0}], error: null};
            }
            return {data: null, error: {code: '42883'}};
        },
        from(table) {
            if (table === 'user_ambient_tracks') {
                let uid = null;
                return {
                    select() { return this; },
                    eq(c, v) { if (c === 'user_id') uid = v; return this; },
                    async order() {
                        if (uid === GUEST_UID && !releaseGuestLoad) {
                            await new Promise(resolve => { releaseGuestLoad = resolve; });
                        }
                        return {data: uid === OWNER_UID ? ownerTracks : guestTracks, error: null};
                    },
                };
            }
            return {
                select() { return {eq() { return this; }, async order() { return {data: [], error: null}; }}; },
            };
        },
    };

    try {
        const fakeTop = {location: {origin: 'https://lanmaospace-app.pages.dev'}, LANMAO_MEMO_CONFIG: {ownerUid: OWNER_UID}};
        fakeTop.top = fakeTop;
        globalThis.window = fakeTop;

        const storeA = createAmbientCloudStore({getClient: async () => client, cache: makeMemoryCache(), storage: null, sharedHub: true});
        const storeB = createAmbientCloudStore({getClient: async () => client, cache: makeMemoryCache(), storage: null, sharedHub: true});

        // 访客 A 发起在途请求期间，账号切换为店主 B
        const guestPending = storeA.load();
        await new Promise(r => setImmediate(r));
        activeUser = OWNER_UID;
        const ownerRes = await storeB.load();
        assert.equal(ownerRes.userId, OWNER_UID);
        assert.equal(ownerRes.tracks[0].id, 'owner-t1', '切号后绝不能复用上一账号的在途请求或缓存');

        // 访客 A 过期请求此刻才返回，绝不能覆盖店主 B 的共享缓存
        releaseGuestLoad();
        await assert.rejects(guestPending, {code: 'STALE_AUDIO_SESSION'}, '旧账号数据不能返回给当前页面');
        const ownerAgain = await storeB.load();
        assert.equal(ownerAgain.userId, OWNER_UID);
        assert.equal(ownerAgain.tracks[0].id, 'owner-t1', '过期请求不得污染新账号的缓存');
    } finally {
        globalThis.window = savedWindow;
    }
});

test('无法确认曲目引用状态时严禁删除存储文件，且弱网删队查询失败不虚报待清理数量', async () => {
    const activePath = `${GUEST_UID}/precious.mp3`;
    const mock = makeSupabaseMock({
        userId: GUEST_UID,
        initialRows: [{id: 't-keep', user_id: GUEST_UID, title: '重要音频', file_path: activePath, size_bytes: 2048}],
        initialDeletions: [{id: 'd-1', user_id: GUEST_UID, file_path: activePath, size_bytes: 2048}],
    });
    mock.storageObjects.set(activePath, new ArrayBuffer(2048));

    // 1. 模拟查询 user_ambient_tracks 返回 schema/缓存异常 -> 必须禁止删除 Storage 文件
    const origFrom = mock.client.from;
    let failTrackCheck = true;
    let failDeletionSelect = false;
    mock.client.from = table => {
        if (table === 'user_ambient_tracks' && failTrackCheck) {
            return {
                select() { return {eq() { return this; }, async order() { return {data: null, error: {code: 'PGRST205', message: 'table temporarily unavailable'}}; }}; },
            };
        }
        if (table === 'ambient_track_deletions' && failDeletionSelect) {
            return {
                select() { return {eq() { return this; }, async order() { return {data: null, error: new TypeError('Failed to fetch')}; }}; },
            };
        }
        return origFrom(table);
    };

    const store = createAmbientCloudStore({getClient: async () => mock.client, ownerUid: OWNER_UID, cache: makeMemoryCache()});
    const blocked = await store.drainPendingDeletions();
    assert.equal(blocked.ok, false);
    assert.equal(mock.removeCalls, 0, '无法确认引用状态时绝不能调用 storage.remove');
    assert.equal(mock.storageObjects.has(activePath), true);

    // 2. 弱网无法查询 ambient_track_deletions 时标记 unknown 且不虚构 remaining=1
    failTrackCheck = false;
    failDeletionSelect = true;
    const unknownRes = await store.drainPendingDeletions();
    assert.equal(unknownRes.ok, false);
    assert.equal(unknownRes.unknown, true);
    assert.equal(unknownRes.remaining, 0, '弱网未知态下不能把待清理数量虚构为 1');
});

test('满容量下重试已开始(started)的上传，保留未确认日志并交由服务端裁决不误删记录', async () => {
    const {mock, open, entries, file} = retryFixture();
    let firstAttempt = true;
    const origStorageFrom = mock.client.storage.from.bind(mock.client.storage);
    mock.client.storage.from = bucket => {
        const api = origStorageFrom(bucket);
        return {
            ...api,
            async upload(path, f, opts) {
                if (firstAttempt) {
                    firstAttempt = false;
                    // 模拟文件其实已落盘到 Storage，但网络回包丢失
                    mock.storageObjects.set(path, await f.arrayBuffer());
                    throw new TypeError('Failed to fetch');
                }
                if (mock.storageObjects.has(path)) {
                    return {data: null, error: {statusCode: '409', message: 'The resource already exists'}};
                }
                return api.upload(path, f, opts);
            },
        };
    };

    const f = file();
    await assert.rejects(() => open().upload(f, [], {maxTracks: 1, maxFileBytes: 1024, maxTotalBytes: 32}), err => Boolean(err.retryableUpload));
    assert.equal(entries.size, 1);

    // 刷新后，由于 Storage 已计入这 32 B，服务端配额显示 usedBytes=32/32（已满额），此时重试必须成功且不清除日志导致孤儿文件
    const fullQuota = {maxTracks: 1, maxFileBytes: 1024, maxTotalBytes: 32, usedBytes: 32};
    const recovered = await open().upload(f, [], fullQuota);
    assert.ok(recovered.id);
    assert.equal(entries.size, 0);
    assert.equal(mock.rows.length, 1);
});

function createMockAudioIdb({initialVersion = 0, seedV1Tracks = []} = {}) {
    let dbVersion = initialVersion;
    const stores = new Map();
    if (seedV1Tracks.length) {
        const map = new Map();
        for (const row of seedV1Tracks) map.set(row.id, {...row});
        stores.set('tracks', {keyPath: 'id', data: map});
    }
    const calls = {tracksGetAll: 0, tracksPut: 0, metaGetAll: 0, metaPut: 0};

    function makeStoreApi(name) {
        const map = stores.get(name).data;
        return {
            get(id) {
                const req = {};
                queueMicrotask(() => { req.result = map.get(id); req.onsuccess?.(); });
                return req;
            },
            put(obj) {
                if (name === 'tracks') calls.tracksPut += 1;
                if (name === 'tracks_meta') calls.metaPut += 1;
                const req = {};
                map.set(obj.id, {...obj});
                queueMicrotask(() => { req.result = obj.id; req.onsuccess?.(); });
                return req;
            },
            delete(id) {
                const req = {};
                map.delete(id);
                queueMicrotask(() => req.onsuccess?.());
                return req;
            },
            clear() {
                const req = {};
                map.clear();
                queueMicrotask(() => req.onsuccess?.());
                return req;
            },
            getAll() {
                if (name === 'tracks') calls.tracksGetAll += 1;
                if (name === 'tracks_meta') calls.metaGetAll += 1;
                const req = {};
                const list = [...map.values()].map(item => ({...item}));
                queueMicrotask(() => { req.result = list; req.onsuccess?.(); });
                return req;
            },
            openCursor() {
                const req = {};
                const entries = [...map.entries()];
                let idx = 0;
                const emitNext = () => {
                    if (idx >= entries.length) {
                        req.result = null;
                        req.onsuccess?.();
                        return;
                    }
                    const [key, val] = entries[idx++];
                    req.result = {
                        value: {...val},
                        update(nextVal) { map.set(key, {...nextVal}); },
                        continue() { queueMicrotask(emitNext); },
                    };
                    req.onsuccess?.();
                };
                queueMicrotask(emitNext);
                return req;
            },
        };
    }

    const dbApi = {
        objectStoreNames: {contains: name => stores.has(name)},
        createObjectStore(name, {keyPath = 'id'} = {}) {
            if (!stores.has(name)) stores.set(name, {keyPath, data: new Map()});
            return makeStoreApi(name);
        },
        transaction(storeNames) {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const tx = {
                objectStore: name => {
                    if (!names.includes(name)) throw new Error(`Store ${name} not in tx`);
                    return makeStoreApi(name);
                },
            };
            setTimeout(() => tx.oncomplete?.(), 0);
            return tx;
        },
    };

    return {
        stores,
        calls,
        indexedDB: {
            open(_name, version) {
                const req = {result: dbApi};
                queueMicrotask(() => {
                    if (version > dbVersion) {
                        const oldVersion = dbVersion;
                        dbVersion = version;
                        req.transaction = {objectStore: name => makeStoreApi(name)};
                        req.onupgradeneeded?.({oldVersion, newVersion: version});
                    }
                    setTimeout(() => req.onsuccess?.(), 0);
                });
                return req;
            },
        },
    };
}

test('createAudioBlobCache 将二进制与元数据拆分存储：淘汰绝不调用 tracks.getAll()，命中只更新 tracks_meta', async () => {
    const idb = createMockAudioIdb();
    // 模拟同一毫秒的多次访问，不能依靠计时器延迟决定淘汰顺序。
    const cache = createAudioBlobCache({indexedDB: idb.indexedDB, maxEntries: 2, maxBytes: 20, now: () => 100});

    await cache.put('t1', 'u1/1.mp3', new Uint8Array(8).buffer);
    await cache.put('t2', 'u1/2.mp3', new Uint8Array(8).buffer);
    assert.equal(idb.calls.tracksGetAll, 0, '严禁对存储音频二进制的 tracks 调用 getAll()');
    assert.equal(idb.calls.metaGetAll, 2);

    // 命中 t1，使其 lastAccess 更新；不应重写 tracks.put
    const putsBeforeGet = idb.calls.tracksPut;
    const hit = await cache.get('t1', 'u1/1.mp3');
    assert.equal(hit.byteLength, 8);
    assert.equal(idb.calls.tracksPut, putsBeforeGet, '缓存命中只更新 tracks_meta，不能重写 ArrayBuffer');

    // 写入 t3 触发条数/容量淘汰，应淘汰最久未用的 t2 而保留 t1 和 t3
    await cache.put('t3', 'u1/3.mp3', new Uint8Array(8).buffer);
    assert.equal(idb.calls.tracksGetAll, 0);
    assert.equal(idb.stores.get('tracks').data.has('t2'), false);
    assert.equal(idb.stores.get('tracks_meta').data.has('t2'), false);
    assert.equal(idb.stores.get('tracks').data.has('t1'), true);
    assert.equal(idb.stores.get('tracks').data.has('t3'), true);

    await cache.remove('t1');
    assert.equal(idb.stores.get('tracks').data.has('t1'), false);
    assert.equal(idb.stores.get('tracks_meta').data.has('t1'), false);
});

test('createAudioBlobCache 支持 v1 -> v2 无损迁移并补齐 tracks_meta', async () => {
    const legacyBuf = new Uint8Array([1, 2, 3, 4]).buffer;
    const idb = createMockAudioIdb({
        initialVersion: 1,
        seedV1Tracks: [{id: 'old-1', filePath: 'u1/old.mp3', buffer: legacyBuf, bytes: 4, lastAccess: 12345}],
    });
    const cache = createAudioBlobCache({indexedDB: idb.indexedDB});
    const got = await cache.get('old-1', 'u1/old.mp3');
    assert.equal(got.byteLength, 4);
    assert.equal(idb.stores.get('tracks_meta').data.get('old-1').bytes, 4);
    assert.equal(Object.hasOwn(idb.stores.get('tracks').data.get('old-1'), 'lastAccess'), false);
});

test('旧页阻塞、存储被禁或暂时打不开时直接回退；下一次可重试，迟到连接及时关闭', async () => {
    let openCount = 0;
    let late;
    let closeCount = 0;
    const mock = createMockAudioIdb();
    const idb = {open(...args) {
        openCount++;
        if (openCount === 1) throw new Error('暂时禁用');
        if (openCount === 2) {
            late = {result: {close() { closeCount++; }}};
            queueMicrotask(() => late.onblocked());
            return late;
        }
        return mock.indexedDB.open(...args);
    }};
    const cache = createAudioBlobCache({indexedDB: idb});
    assert.equal(await cache.get('a', 'a.mp3'), null);
    assert.equal(await cache.get('a', 'a.mp3'), null);
    await cache.put('a', 'a.mp3', new ArrayBuffer(3));
    late.onsuccess();
    assert.equal(closeCount, 1);
    assert.equal((await cache.get('a', 'a.mp3')).byteLength, 3);
    assert.equal(openCount, 3);
});

test('云音频缓存不阻塞其他页面升级，连接被系统关闭后也可重新打开', async () => {
    const mock = createMockAudioIdb();
    let db, opens = 0, closes = 0;
    const cache = createAudioBlobCache({indexedDB: {open(...args) {
        const req = mock.indexedDB.open(...args);
        opens++;
        db = req.result;
        db.close = () => closes++;
        return req;
    }}});
    await cache.put('t', 'u/a.mp3', new ArrayBuffer(4));
    db.onversionchange();
    assert.equal(closes, 1);
    assert.equal((await cache.get('t', 'u/a.mp3')).byteLength, 4);
    db.onclose();
    assert.equal((await cache.get('t', 'u/a.mp3')).byteLength, 4);
    assert.equal(opens, 3);
});

test('打开或读写音频缓存无响应时有明确上限，卡住的事务会中止', async () => {
    const stuck = createAudioBlobCache({indexedDB: {open: () => ({})}, timeoutMs: 8});
    assert.equal(await stuck.get('t', 'u/a.mp3'), null);
    let aborted = 0;
    const db = {transaction: () => ({
        objectStore: () => ({get: () => ({})}), abort() { aborted++; },
    })};
    const stuckTx = createAudioBlobCache({timeoutMs: 8, indexedDB: {open() {
        const req = {result: db};
        queueMicrotask(() => req.onsuccess());
        return req;
    }}});
    assert.equal(await stuckTx.get('t', 'u/a.mp3'), null);
    assert.equal(aborted, 1);
});

test('两个页面在相同时间访问缓存，替换同一文件不重复计算容量', async () => {
    const idb = createMockAudioIdb();
    const opts = {indexedDB: idb.indexedDB, maxBytes: 8, now: () => 100};
    const a = createAudioBlobCache(opts);
    const b = createAudioBlobCache(opts);
    await a.put('t1', 'u/1', new ArrayBuffer(4));
    await b.put('t2', 'u/2', new ArrayBuffer(4));
    await a.put('t1', 'u/1', new ArrayBuffer(3));
    assert.equal(idb.stores.get('tracks').data.size, 2);
    await b.put('t3', 'u/3', new ArrayBuffer(5));
    assert.equal(await b.get('t2', 'u/2'), null);
    assert.equal((await a.get('t1', 'u/1')).byteLength, 3);
    assert.equal((await a.get('t3', 'u/3')).byteLength, 5);
    assert.equal(idb.calls.tracksGetAll, 0);
});

test('先核对登录人再查音频缓存；切号、退出、路径不一致均不读取旧副本', async () => {
    const cache = makeMemoryCache();
    const mock = makeSupabaseMock();
    let reads = 0;
    cache.get = async () => { reads++; return new ArrayBuffer(2); };
    const store = createAmbientCloudStore({getClient: async () => mock.client, cache, storage: null});
    const mine = {id: 't1', file_path: GUEST_UID + '/rain.mp3', user_id: GUEST_UID};
    await assert.rejects(store.download({...mine, user_id: OWNER_UID}), /当前账号/);
    await assert.rejects(store.download({...mine, file_path: OWNER_UID + '/rain.mp3'}), /当前账号/);
    mock.client.auth.getSession = async () => ({data: {session: null}});
    await assert.rejects(store.download(mine), /先登录/);
    assert.equal(reads, 0);
    assert.equal(mock.downloadCalls, 0);
});

test('账号退出或切换后，迟到的缓存和下载结果不能交给播放器或写回缓存', async () => {
    for (const mode of ['cache', 'network']) {
        const cache = makeMemoryCache();
        const mock = makeSupabaseMock();
        const track = {id: 't1', user_id: GUEST_UID, file_path: GUEST_UID + '/rain.mp3'};
        let release;
        const delayed = new Promise(resolve => { release = resolve; });
        if (mode === 'cache') cache.get = () => delayed;
        else mock.client.storage.from = () => ({download: async () => ({data: await delayed})});
        const store = createAmbientCloudStore({getClient: async () => mock.client, cache, storage: null});
        const pending = store.download(track);
        await new Promise(resolve => setImmediate(resolve));
        await store.clearCache();
        release(new ArrayBuffer(8));
        await assert.rejects(pending, {code: 'STALE_AUDIO_SESSION'});
        assert.equal(cache.map.size, 0);
    }
});

test('强制刷新先返回时，更早的慢请求沿用新曲库，不能覆盖刷新结果', async () => {
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    const mock = makeSupabaseMock({rpcQuota: {pending_deletions: 0}});
    let lists = 0;
    mock.client.from = () => ({
        select() { return this; }, eq() { return this; },
        async order() {
            if (++lists === 1) {
                await delayed;
                return {data: [{id: 'old'}]};
            }
            return {data: [{id: 'new'}]};
        },
    });
    const store = createAmbientCloudStore({getClient: async () => mock.client, cache: makeMemoryCache(), storage: null});
    const first = store.load();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await store.load({force: true})).tracks[0].id, 'new');
    release();
    assert.equal((await first).tracks[0].id, 'new');
    assert.equal((await store.load()).tracks[0].id, 'new');
    assert.equal(lists, 2);
});
