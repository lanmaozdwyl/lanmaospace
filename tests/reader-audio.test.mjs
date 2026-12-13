import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import {AMBIENT_SOUNDS, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume} from '../lib/ambient.mjs';
import {sceneNames,sceneLayers} from '../lib/ambient-scenes.mjs';
import {attachAmbientCloudPanel} from '../lib/ambient-cloud-ui.mjs';
import {BOOK_SOUNDSCAPE_KEY, getBookSound, saveBookSound, removeBookSound, readBookSoundPrefs, saveBookSoundPrefs, mergeBookSoundMaps} from '../lib/book-soundscape.mjs';
import {recommendSoundscape} from '../lib/ambient-recommend.mjs';
function fixture(preferences = new Map(), opts = {}){const map=new Map(),calls=[],events={},toasts=[];let config;
const storage={getItem:key=>preferences.get(key)??null,setItem:(key,value)=>preferences.set(key,String(value)),removeItem:key=>preferences.delete(key)};
function el(id){if(!map.has(id))map.set(id,{id,value:'',checked:id==='reader-audio-book-remember',textContent:'',open:false,hidden:false,disabled:false,dataset:{},events:{},attrs:{},children:[],append(...x){this.children.push(...x);if(id==='reader-audio-select'&&!this.value)this.value=x[0].value;},replaceChildren(...x){this.children=[...x];},querySelectorAll(){return [];},addEventListener(k,f){this.events[k]=f;},removeEventListener(k,f){if(this.events[k]===f)delete this.events[k];},setAttribute(k,v){this.attrs[k]=v;},showModal(){this.open=true;},close(){this.open=false;this.events.close?.();},focus(){this.focused=true;}});return map.get(id);}
class Player{constructor(c){config=c;this.state='paused';this.localName='';this.hasLocal=false;this.activeCloudId=null;}select(id){calls.push(['select',id]);this.current=id;}play(id){calls.push(['play',id]);this.current=id;this.state='playing';config.onState({id,state:'playing',title:id===LOCAL_AMBIENT_ID?(this.localName||'本地音频'):undefined,cloudId:this.activeCloudId});}playFile(file){calls.push(['playFile',file.name]);this.current=LOCAL_AMBIENT_ID;this.localName=file.name.replace(/\.[^.]+$/,'');this.hasLocal=true;this.activeCloudId=null;this.state='playing';config.onState({id:LOCAL_AMBIENT_ID,state:'playing',title:this.localName,cloudId:null});}clearLocal(){calls.push(['clearLocal']);this.localName='';this.hasLocal=false;this.activeCloudId=null;this.current='stream';this.state='paused';config.onState({id:'stream',state:'paused',message:'已移除本地音频',cloudId:null});}pause(){calls.push(['pause']);this.state='paused';config.onState({id:this.current||'stream',state:'paused',cloudId:this.activeCloudId});}setVolume(v){calls.push(['volume',v]);}dispose(){calls.push(['dispose']);}}
class FakeCustomEvent{constructor(type,init={}){this.type=type;this.detail=init.detail;}}
const win={__lanmaoReaderBook:opts.initialBook||null,addEventListener:(k,f)=>events[k]=f,removeEventListener:(k,f)=>{if(events[k]===f)delete events[k];},dispatchEvent(ev){if(ev?.type==='lanmao-reader-book-changed'){win.__lanmaoReaderBook=ev.detail;events['lanmao-reader-book-changed']?.(ev);}else if(ev?.type==='lanmao-reader-toast'){toasts.push(ev.detail);}}};
const code=fs.readFileSync(new URL('../reader-audio.js',import.meta.url),'utf8').replace(/^import .*;\s*/gm,'');
vm.runInNewContext(code,{installViewport(){},AMBIENT_SOUNDS,LOCAL_AMBIENT_ID,ReaderScene:Player,sceneNames,sceneLayers,document:{getElementById:el,createElement:el},window:win,localStorage:storage,CustomEvent:FakeCustomEvent,
createAmbientCloudStore: () => ({load: async () => ({signedIn: false, ready: true, tracks: [], quota: null}), subscribeAuth: async () => () => {}, clearCache: async () => {}}),
attachAmbientCloudPanel,
getBookSound,saveBookSound,removeBookSound,readBookSoundPrefs,saveBookSoundPrefs,recommendSoundscape,
formatBytes: b => `${b} B`,
readAmbientPreferences: () => readAmbientPreferences(storage), saveAmbientSound: id => saveAmbientSound(id, storage),
saveAmbientVolume: volume => saveAmbientVolume(volume, storage), normalizeAmbientVolume});
return {el,calls,events,toasts,win,storage,preferences,notify:d=>config.onState(d),setBook:detail=>win.dispatchEvent({type:'lanmao-reader-book-changed',detail})};}
test('阅读器耳机按钮只打开面板不自动播放，关闭后焦点回到按钮',()=>{const f=fixture();assert.equal(f.el('reader-audio-select').children.length,Object.keys(sceneNames).length);f.el('reader-toggle-noise').events.click();assert(f.el('reader-audio-panel').open);assert.deepEqual(f.calls,[['volume',0.4]]);f.el('reader-audio-close').events.click();assert(f.el('reader-toggle-noise').focused);assert.equal(f.el('reader-toggle-noise').attrs['aria-expanded'],'false');});
test('阅读器播放当前声音并在播放中换声，音量和清理均传给共用引擎',()=>{const f=fixture();f.el('reader-audio-select').value='rain-medium';f.el('reader-audio-select').events.change();assert.deepEqual(f.calls,[['volume',0.4]]);f.el('reader-audio-play').events.click();assert.deepEqual(f.calls.at(-1),['play','rain-medium']);assert.match(f.el('reader-audio-status').textContent,/雨落禅院/);f.el('reader-audio-select').value='campfire';f.el('reader-audio-select').events.change();assert.deepEqual(f.calls.at(-1),['play','campfire']);f.el('reader-audio-volume').events.input({target:{value:'0'}});assert.deepEqual(f.calls.at(-1),['volume',0]);f.events.pagehide();assert.deepEqual(f.calls.at(-1),['dispose']);});
test('阅读器加载失败不显示开，给出可重试状态',()=>{const f=fixture();f.notify({id:'stream',state:'loading'});assert.equal(f.el('reader-noise-state').textContent,'载入');f.notify({id:'stream',state:'error',message:'请重试'});assert.equal(f.el('reader-noise-state').textContent,'关');assert.equal(f.el('reader-audio-play').textContent,'重试播放');assert.equal(f.el('reader-audio-status').textContent,'请重试');});

test('阅读器读取首页偏好并保存新的声音和音量，页面返回时仍保持暂停', () => {
    const preferences = new Map([['lanmao_ambient_sound_v1', 'waves'], ['lanmao_ambient_vol_v1', '0']]);
    const f = fixture(preferences);
    const select = f.el('reader-audio-select');
    assert.equal(select.value, 'waves');
    assert.equal(f.el('reader-audio-volume-value').textContent, '0%');
    select.value = 'night-train';
    select.events.change();
    f.el('reader-audio-volume').events.input({target: {value: '25'}});
    assert.equal(preferences.get('lanmao_ambient_sound_v1'), 'night-train');
    assert.equal(preferences.get('lanmao_ambient_vol_v1'), '25');
    preferences.set('lanmao_ambient_sound_v1', 'missing-track');
    preferences.set('lanmao_ambient_vol_v1', 'Infinity');
    f.events.pageshow({persisted: true});
    assert.equal(select.value, 'stream');
    assert.equal(f.el('reader-audio-volume-value').textContent, '40%');
    assert.deepEqual(f.calls, [['volume', 0], ['volume', .25], ['volume', .4]]);
});

test('九组声景使用不同的三条已授权音轨，并与学习区预设一致', () => {
    const html = fs.readFileSync(new URL('../study/index.html', import.meta.url), 'utf8');
    const buttons = [...html.matchAll(/data-scene="([^"]+)"><strong>([^<]+)/g)];
    assert.deepEqual(Object.fromEntries(buttons.map(m => [m[1],m[2]])),sceneNames);
    assert.equal(buttons.length,9);
    for (const id of Object.keys(sceneNames)) {
        const layers = sceneLayers[id];
        assert.equal(new Set([id,...layers.map(([sound]) => sound)]).size,3);
        for (const [sound,weight] of [[id,100],...layers]) {
            assert.ok(AMBIENT_SOUNDS.find(s => s.id === sound)?.credits.length);
            assert.ok(weight > 0 && weight <= 100);
        }
    }
});

test('阅读器支持导入本地伴读音频与移除恢复', () => {
    const f = fixture();
    const input = f.el('reader-audio-local-file');
    input.value = 'C:\\fakepath\\海鸥的夏天.mp3';
    input.files = [{ name: '海鸥的夏天.mp3', size: 1024 }];
    input.events.change({ target: input });
    assert.equal(input.value, '');
    assert.deepEqual(f.calls.at(-1), ['playFile', '海鸥的夏天.mp3']);
    assert.equal(f.el('reader-audio-local-name').textContent, '自备音频：海鸥的夏天');
    assert.match(f.el('reader-audio-status').textContent, /海鸥的夏天 · 本地音频循环播放中/);
    assert.equal(f.el('reader-audio-local-clear').hidden, false);

    f.el('reader-audio-play').events.click();
    assert.deepEqual(f.calls.at(-1), ['pause']);
    f.el('reader-audio-play').events.click();
    assert.deepEqual(f.calls.at(-1), ['play', LOCAL_AMBIENT_ID]);

    f.el('reader-audio-local-clear').events.click();
    assert.deepEqual(f.calls.at(-1), ['clearLocal']);
    assert.equal(f.el('reader-audio-local-clear').hidden, true);
});

test('阅读器云端曲库遇到网络异常时保留登录态并展示重试按钮，不误清空列表', async () => {
    const map = new Map(), events = {}, cloudLocal = new Map();
    let shouldFail = false;
    const tracks = [{id: 'r-1', title: '夜雨声', size_bytes: 4096, file_path: 'u1/r1.mp3'}];
    function makeNode(id = '') {
        return {
            id, value: '', checked: id === 'reader-audio-book-remember', textContent: '', open: false, hidden: false, disabled: false,
            dataset: {}, events: {}, attrs: {}, children: [],
            append(...x) { this.children.push(...x); if (id === 'reader-audio-select' && !this.value) this.value = x[0].value; },
            replaceChildren(...x) { this.children = [...x]; },
            querySelectorAll() { return []; },
            addEventListener(k, f) { this.events[k] = f; },
            removeEventListener(k, f) { if (this.events[k] === f) delete this.events[k]; },
            setAttribute(k, v) { this.attrs[k] = v; },
            showModal() { this.open = true; },
            close() { this.open = false; this.events.close?.(); },
            focus() { this.focused = true; },
        };
    }
    function el(id) {
        if (!map.has(id)) map.set(id, makeNode(id));
        return map.get(id);
    }
    class Player {
        constructor(c) { this.c = c; this.state = 'paused'; this.localName = ''; this.hasLocal = false; this.activeCloudId = null; }
        setVolume() {} dispose() {} pause() {}
    }
    const localStorage = {getItem: k => cloudLocal.get(k) ?? null, setItem: (k, v) => cloudLocal.set(k, String(v)), removeItem: k => cloudLocal.delete(k)};
    const code = fs.readFileSync(new URL('../reader-audio.js', import.meta.url), 'utf8').replace(/^import .*;\s*/gm, '');
    shouldFail = true;
    vm.runInNewContext(code, {
        installViewport() {},
        AMBIENT_SOUNDS,
        LOCAL_AMBIENT_ID,
        ReaderScene: Player,
        sceneNames,
        sceneLayers,
        document: {getElementById: el, createElement: tag => makeNode(tag)},
        window: {addEventListener: (k, f) => events[k] = f, removeEventListener() {}},
        localStorage,
        createAmbientCloudStore: () => ({
            async load() {
                if (shouldFail) throw Object.assign(new TypeError('Failed to fetch'), {signedIn: true, userId: 'u1'});
                return {signedIn: true, ready: true, userId: 'u1', tracks, quota: {isOwner: false, maxTracks: 10, maxFileBytes: 20971520, maxTotalBytes: 104857600, usedBytes: 4096}, pendingDeletions: 0, pendingBytes: 0};
            },
            subscribeAuth: async () => () => {},
            clearCache: async () => {},
        }),
        attachAmbientCloudPanel,
        getBookSound,
        saveBookSound,
        removeBookSound,
        readBookSoundPrefs,
        saveBookSoundPrefs,
        recommendSoundscape,
        formatBytes: b => `${b} B`,
        readAmbientPreferences: () => ({sound: 'stream', volume: 40}),
        saveAmbientSound() {},
        saveAmbientVolume() {},
        normalizeAmbientVolume,
    });
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    assert.equal(el('reader-audio-cloud-meta').hidden, false);
    assert.match(el('reader-audio-cloud-status').textContent, /无法连接|网络/);
    const retryBtn = el('reader-audio-cloud-list').children[0]?.children?.[0];
    assert.match(retryBtn?.textContent || '', /重试加载/);
    shouldFail = false;
    await retryBtn.events.click();
    await new Promise(r => setImmediate(r));
    assert.match(el('reader-audio-cloud-list').children[0]?.children?.[0]?.textContent || '', /夜雨声/);
});

test('lib/book-soundscape.mjs 支持按账号隔离、过滤非法音轨与按时间戳合并', () => {
    const store = new Map();
    const storage = {
        getItem: k => store.get(k) ?? null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: k => store.delete(k),
    };
    assert.equal(saveBookSound(storage, 'u1', 'book-a', {sceneId: LOCAL_AMBIENT_ID}), null);
    assert.equal(saveBookSound(storage, 'u1', 'book-a', {sceneId: 'unknown-track'}), null);
    assert.equal(saveBookSound(storage, 'u1', '__proto__', {sceneId: 'stream'}), null);
    const saved = saveBookSound(storage, 'u1', 'book-a', {
        sceneId: 'campfire',
        tracks: [{id: 'forest', level: 30}, {id: 'campfire', level: 20}],
        weather: true,
        focusArc: false,
        drift: true,
    }, 100);
    assert.equal(saved.sceneId, 'campfire');
    assert.deepEqual(saved.tracks, [{id: 'forest', level: 30}, {id: '', level: 20}]);
    assert.equal(getBookSound(storage, 'u1', 'book-a').weather, true);
    assert.equal(getBookSound(storage, 'u2', 'book-a'), null);

    const merged = mergeBookSoundMaps(
        {
            'book-a': {sceneId: 'campfire', updatedAt: 200},
            'book-b': {sceneId: 'waves', updatedAt: 50},
        },
        {
            'book-a': {sceneId: 'stream', updatedAt: 100},
            'book-b': {sceneId: 'night-train', updatedAt: 300},
            'book-bad': {sceneId: '__local__', updatedAt: 999},
        },
    );
    assert.equal(merged['book-a'].sceneId, 'campfire');
    assert.equal(merged['book-b'].sceneId, 'night-train');
    assert.equal(Object.hasOwn(merged, 'book-bad'), false);

    assert.equal(removeBookSound(storage, 'u1', 'book-a'), true);
    assert.equal(getBookSound(storage, 'u1', 'book-a'), null);
    assert.deepEqual(readBookSoundPrefs(storage, 'u1'), {remember: true, autoSwitch: true});
    saveBookSoundPrefs(storage, 'u1', {remember: false, autoSwitch: false});
    assert.deepEqual(readBookSoundPrefs(storage, 'u1'), {remember: false, autoSwitch: false});
});

test('阅读器每本书专属声景支持静默预选、播放平滑切换与撤销、不打断本地音频及推荐记忆', () => {
    const f = fixture();
    // 1. 打开 book-a 选择林边营火并保存
    f.setBook({view: 'reader', bookId: 'book-a', title: '小王子', userId: 'u1'});
    f.el('reader-audio-select').value = 'campfire';
    f.el('reader-audio-select').events.change();
    assert.equal(getBookSound(f.storage, 'u1', 'book-a')?.sceneId, 'campfire');
    assert.match(f.el('reader-audio-book-label').textContent, /小王子.*林边营火/);

    // 2. 打开未保存声景的 book-b：选择潮岸晚风并播放
    f.setBook({view: 'reader', bookId: 'book-b', title: '百年孤独', userId: 'u1'});
    assert.equal(getBookSound(f.storage, 'u1', 'book-b'), null);
    f.el('reader-audio-select').value = 'waves';
    f.el('reader-audio-select').events.change();
    f.el('reader-audio-play').events.click();
    assert.deepEqual(f.calls.at(-1), ['play', 'waves']);
    assert.equal(getBookSound(f.storage, 'u1', 'book-b')?.sceneId, 'waves');

    // 3. 播放中切换回 book-a：平滑切换并发出可撤销提示；点击撤销恢复 waves 且不破坏 book-a 记忆
    f.setBook({view: 'reader', bookId: 'book-a', title: '小王子', userId: 'u1'});
    assert.deepEqual(f.calls.at(-1), ['play', 'campfire']);
    assert.equal(f.el('reader-audio-book-undo').hidden, false);
    assert.equal(f.toasts.length, 1);
    f.toasts[0].onAction();
    assert.deepEqual(f.calls.at(-1), ['play', 'waves']);
    assert.equal(f.el('reader-audio-book-undo').hidden, true);
    assert.equal(getBookSound(f.storage, 'u1', 'book-a')?.sceneId, 'campfire');

    // 4. 暂停状态打开 book-b：静默预选但不自动播放
    f.el('reader-audio-play').events.click();
    assert.deepEqual(f.calls.at(-1), ['pause']);
    const playCountBeforePausedSwitch = f.calls.filter(c => c[0] === 'play').length;
    f.setBook({view: 'reader', bookId: 'book-b', title: '百年孤独', userId: 'u1'});
    assert.equal(f.calls.filter(c => c[0] === 'play').length, playCountBeforePausedSwitch);
    assert.equal(f.el('reader-audio-select').value, 'waves');

    // 5. 正在播放本地音频时切换书籍，绝不打断
    const localInput = f.el('reader-audio-local-file');
    localInput.files = [{name: '白板草稿.mp3', size: 128}];
    localInput.events.change({target: localInput});
    const callsBeforeLocalSwitch = f.calls.length;
    f.setBook({view: 'reader', bookId: 'book-a', title: '小王子', userId: 'u1'});
    assert.equal(f.calls.length, callsBeforeLocalSwitch);

    // 6. 关闭记忆后不再写入，点击清除移除当前书记忆，重新开启后推荐可记忆
    f.el('reader-audio-local-clear').events.click();
    f.el('reader-audio-book-remember').checked = false;
    f.el('reader-audio-book-remember').events.change();
    f.el('reader-audio-select').value = 'stream';
    f.el('reader-audio-select').events.change();
    assert.equal(getBookSound(f.storage, 'u1', 'book-a')?.sceneId, 'campfire');

    f.el('reader-audio-book-clear').events.click();
    assert.equal(getBookSound(f.storage, 'u1', 'book-a'), null);

    f.el('reader-audio-book-remember').checked = true;
    f.el('reader-audio-book-remember').events.change();
    f.el('reader-audio-recommend').events.click();
    const rec = recommendSoundscape('read');
    assert.equal(getBookSound(f.storage, 'u1', 'book-a')?.sceneId, rec.main);
    assert.equal(f.calls.at(-1)[0], 'play');
});
