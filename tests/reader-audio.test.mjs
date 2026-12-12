import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import {AMBIENT_SOUNDS, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume} from '../lib/ambient.mjs';
import {sceneNames,sceneLayers} from '../lib/ambient-scenes.mjs';
import {attachAmbientCloudPanel} from '../lib/ambient-cloud-ui.mjs';
function fixture(preferences = new Map()){const map=new Map(),calls=[],events={};let config;
function el(id){if(!map.has(id))map.set(id,{id,value:'',textContent:'',open:false,hidden:false,disabled:false,dataset:{},events:{},attrs:{},children:[],append(...x){this.children.push(...x);if(id==='reader-audio-select'&&!this.value)this.value=x[0].value;},replaceChildren(...x){this.children=[...x];},querySelectorAll(){return [];},addEventListener(k,f){this.events[k]=f;},setAttribute(k,v){this.attrs[k]=v;},showModal(){this.open=true;},close(){this.open=false;this.events.close?.();},focus(){this.focused=true;}});return map.get(id);}
class Player{constructor(c){config=c;this.state='paused';this.localName='';this.hasLocal=false;this.activeCloudId=null;}play(id){calls.push(['play',id]);this.current=id;this.state='playing';config.onState({id,state:'playing',title:id===LOCAL_AMBIENT_ID?(this.localName||'本地音频'):undefined,cloudId:this.activeCloudId});}playFile(file){calls.push(['playFile',file.name]);this.current=LOCAL_AMBIENT_ID;this.localName=file.name.replace(/\.[^.]+$/,'');this.hasLocal=true;this.activeCloudId=null;this.state='playing';config.onState({id:LOCAL_AMBIENT_ID,state:'playing',title:this.localName,cloudId:null});}clearLocal(){calls.push(['clearLocal']);this.localName='';this.hasLocal=false;this.activeCloudId=null;this.current='stream';this.state='paused';config.onState({id:'stream',state:'paused',message:'已移除本地音频',cloudId:null});}pause(){calls.push(['pause']);this.state='paused';config.onState({id:this.current||'stream',state:'paused',cloudId:this.activeCloudId});}setVolume(v){calls.push(['volume',v]);}dispose(){calls.push(['dispose']);}}
const storage = {getItem: key => preferences.get(key) ?? null, setItem: (key, value) => preferences.set(key, value)};
const code=fs.readFileSync(new URL('../reader-audio.js',import.meta.url),'utf8').replace(/^import .*;\s*/gm,'');
vm.runInNewContext(code,{installViewport(){},AMBIENT_SOUNDS,LOCAL_AMBIENT_ID,ReaderScene:Player,sceneNames,sceneLayers,document:{getElementById:el,createElement:el},window:{addEventListener:(k,f)=>events[k]=f},
createAmbientCloudStore: () => ({load: async () => ({signedIn: false, ready: true, tracks: [], quota: null}), subscribeAuth: async () => () => {}, clearCache: async () => {}}),
attachAmbientCloudPanel,
formatBytes: b => `${b} B`,
readAmbientPreferences: () => readAmbientPreferences(storage), saveAmbientSound: id => saveAmbientSound(id, storage),
saveAmbientVolume: volume => saveAmbientVolume(volume, storage), normalizeAmbientVolume});
return {el,calls,events,notify:d=>config.onState(d)};}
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
    const map = new Map(), events = {};
    let shouldFail = false;
    const tracks = [{id: 'r-1', title: '夜雨声', size_bytes: 4096, file_path: 'u1/r1.mp3'}];
    function makeNode(id = '') {
        return {
            id, value: '', textContent: '', open: false, hidden: false, disabled: false,
            dataset: {}, events: {}, attrs: {}, children: [],
            append(...x) { this.children.push(...x); if (id === 'reader-audio-select' && !this.value) this.value = x[0].value; },
            replaceChildren(...x) { this.children = [...x]; },
            querySelectorAll() { return []; },
            addEventListener(k, f) { this.events[k] = f; },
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
        window: {addEventListener: (k, f) => events[k] = f},
        createAmbientCloudStore: () => ({
            async load() {
                if (shouldFail) throw Object.assign(new TypeError('Failed to fetch'), {signedIn: true, userId: 'u1'});
                return {signedIn: true, ready: true, userId: 'u1', tracks, quota: {isOwner: false, maxTracks: 10, maxFileBytes: 20971520, maxTotalBytes: 104857600, usedBytes: 4096}, pendingDeletions: 0, pendingBytes: 0};
            },
            subscribeAuth: async () => () => {},
            clearCache: async () => {},
        }),
        attachAmbientCloudPanel,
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
