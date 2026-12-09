import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    AMBIENT_BUCKET,
    DEFAULT_AMBIENT_QUOTA,
    OWNER_AMBIENT_QUOTA,
    createAmbientCloudStore,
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

function makeSupabaseMock({userId = GUEST_UID, rpcQuota = null, initialRows = [], failInsert = false, missingTable = false} = {}) {
    const rows = [...initialRows];
    const storageObjects = new Map();
    let downloadCalls = 0;
    let uploadCalls = 0;
    let removeCalls = 0;

    const client = {
        auth: {
            async getSession() {
                return {data: {session: userId ? {user: {id: userId}} : null}, error: null};
            },
            onAuthStateChange() {
                return {data: {subscription: {unsubscribe() {}}}};
            },
        },
        async rpc(name) {
            if (name === 'ambient_track_quota' && rpcQuota) {
                return {data: [rpcQuota], error: null};
            }
            return {data: null, error: {code: '42883', message: 'not mocked'}};
        },
        from(table) {
            assert.equal(table, 'user_ambient_tracks');
            return {
                select() {
                    let uid = null;
                    return {
                        eq(col, val) {
                            if (col === 'user_id') uid = val;
                            return this;
                        },
                        async order() {
                            if (missingTable) return {data: null, error: {code: '42P01', message: 'relation "user_ambient_tracks" does not exist'}};
                            return {data: rows.filter(r => !uid || r.user_id === uid), error: null};
                        },
                    };
                },
                insert(payload) {
                    return {
                        select() {
                            return {
                                async single() {
                                    if (failInsert) return {data: null, error: new Error('quota trigger rejected')};
                                    const row = {
                                        id: `track-${rows.length + 1}`,
                                        created_at: new Date().toISOString(),
                                        ...payload,
                                    };
                                    rows.unshift(row);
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
        storageObjects,
        get downloadCalls() { return downloadCalls; },
        get uploadCalls() { return uploadCalls; },
        get removeCalls() { return removeCalls; },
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
});
