import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {AMBIENT_SOUNDS, AmbientPlayer, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume, sleepFadeFactor} from '../lib/ambient.mjs';
import {WEATHER_PROFILES, WEATHER_NORMAL_CYCLE_SEC, WEATHER_FAST_CYCLE_SEC, weatherProfileFor, weatherEnvelope, nextWeatherStageOffset, driftFactor, createWindGustNode} from '../lib/ambient-weather.mjs';
import {recommendSoundscape, listScenarioRecommendations, timeBucket, STUDY_SCENARIOS} from '../lib/ambient-recommend.mjs';
import {clampPan, clampDepth, spatialFilterFrequency, spatialDistanceGain, spatialDriftPan, defaultSpatialForScene, formatPanLabel, formatDepthLabel} from '../lib/ambient-spatial.mjs';
import {resolveVisualTheme, attachAmbientVisual} from '../lib/ambient-visual.mjs';
import {attachAmbientCloudPanel} from '../lib/ambient-cloud-ui.mjs';
import {resetClient} from '../lib/supabase-client.js';
const tick=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
function fixture(o={}){
 const nodes=[],tasks=new Map();let n=0,fetches=0;
 const param=()=>({value:1,setValueAtTime(v){this.value=v;},linearRampToValueAtTime(){},cancelScheduledValues(){},setTargetAtTime(v){this.value=v;}});
 const context={currentTime:0,state:'running',destination:{},resume:o.resume||(()=>Promise.resolve()),decodeAudioData:o.decode||(()=>Promise.resolve({duration:46})),createGain:()=>({gain:param(),connect(){},disconnect(){}}),createBufferSource(){const x={starts:0,stops:0,connect(){},disconnect(){},start(){this.starts++;},stop(){this.stops++;}};nodes.push(x);return x;}};
 const player=new AmbientPlayer({createContext:()=>context,schedule:fn=>{tasks.set(++n,fn);return n;},cancel:n=>tasks.delete(n),fetchAudio:o.fetch|| (async()=>{fetches++;return {ok:true,arrayBuffer:async()=>new ArrayBuffer(4)};})});
 return {player,nodes,tasks,get fetches(){return fetches;},flush(){for(const [key,fn] of [...tasks]){tasks.delete(key);fn();}}};
}
test('按需加载、循环播放，音量可归零',async()=>{const f=fixture();assert.equal(f.fetches,0);await f.player.play();assert.equal(f.fetches,1);assert.equal(f.nodes[0].loop,true);assert.equal(f.player.state,'playing');f.player.setVolume(0);assert.equal(f.player.gain.gain.value,0);});
test('快速暂停重播，旧淡出不能停止新声音，缓存避免重复下载',async()=>{const f=fixture();await f.player.play();f.player.pause();await f.player.play();f.flush();assert.equal(f.nodes[0].stops,1);assert.equal(f.nodes[1].stops,0);assert.equal(f.fetches,1);});
test('快速换声，旧加载结果不能覆盖新选择',async()=>{let resolve;const f=fixture({fetch:async u=>u.includes('stream')?new Promise(r=>resolve=r):{ok:true,arrayBuffer:async()=>new ArrayBuffer(4)}});const old=f.player.play();await tick();await f.player.play('forest');resolve({ok:true,arrayBuffer:async()=>new ArrayBuffer(4)});await old;assert.equal(f.player.current,'forest');assert.equal(f.nodes.length,1);assert.deepEqual([...f.player.cache.keys()],['forest']);});
test('加载中取消，迟到的解码不能播放',async()=>{let resolve;const f=fixture({decode:()=>new Promise(r=>resolve=r)});const p=f.player.play();await tick();f.player.pause();resolve({});await p;assert.equal(f.nodes.length,0);assert.equal(f.player.state,'paused');});
test('网络错误可显示失败并重试',async()=>{let fail=true;const f=fixture({fetch:async()=>({ok:!fail,arrayBuffer:async()=>new ArrayBuffer(4)})});await f.player.play();assert.equal(f.player.state,'error');fail=false;await f.player.play();assert.equal(f.player.state,'playing');});
test('系统拒绝恢复或坏音频解码时都退出加载',async()=>{for(const o of [{resume:()=>Promise.reject(Error())},{decode:()=>Promise.reject(Error())}]){const f=fixture(o);await f.player.play();assert.equal(f.player.state,'error');assert.equal(f.nodes.length,0);}});
test('恢复一直未完成也能在超时后退出',async()=>{const f=fixture({resume:()=>new Promise(()=>{})});const p=f.player.play();f.flush();await p;assert.equal(f.player.state,'error');});
test('浏览器原生 fetch 和计时器不被播放器重新绑定接收者',async()=>{
 const saved={fetch:globalThis.fetch,setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout};
 const f=fixture();await f.player.play();let requests=0;
 try {
  globalThis.setTimeout=function(){assert.equal(this,undefined);return 1;};
  globalThis.clearTimeout=function(){assert.equal(this,undefined);};
  globalThis.fetch=async function(){assert.equal(this,undefined);requests++;return {ok:true,arrayBuffer:async()=>new ArrayBuffer(4)};};
  const player=new AmbientPlayer({createContext:()=>f.player.context});await player.play();assert.equal(player.state,'playing');assert.equal(requests,1);player.dispose();
 } finally {Object.assign(globalThis,saved);}
});
test('缓存最多两段；离开页面清理节点和缓存',async()=>{const f=fixture();for(const id of ['stream','forest','waves'])await f.player.play(id);assert.deepEqual([...f.player.cache.keys()],['forest','waves']);f.player.dispose();assert.equal(f.player.cache.size,0);assert.equal(f.player.retiring.size,0);assert(f.nodes.every(n=>n.stops===1));});
function uiFixture(o = {}){
 const elements=new Map(),handlers={},tasks=new Map();let now=0,task=0;
 const storage = o.storage || new Map();
 const localStorage = {
  getItem: k => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: k => storage.delete(k)
 };
 const el=id=>{if(!elements.has(id))elements.set(id,{value:'40',checked:true,hidden:false,disabled:false,dataset:{},events:{},textContent:'',attrs:{},children:[],classList:{toggle(){}},setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,fn){this.events[k]=fn;},append(...x){this.children.push(...x);},replaceChildren(...x){this.children=[...x];},querySelector(){return null;},querySelectorAll(){return [];},focus(){this.focused=true;}});return elements.get(id);};
 const cards=AMBIENT_SOUNDS.map(s=>Object.assign(el(s.id),{dataset:{sound:s.id}}));const pills=[0,900,1800,3600].map(n=>Object.assign(el(String(n)),{dataset:{timer:String(n)}}));
 const f=fixture();class Player{constructor({onState}){f.player.onState=onState;return f.player;}}
 const document={getElementById:el,createElement:el,querySelectorAll:s=>s.includes('sound-card')?cards:pills,addEventListener:(k,fn)=>handlers[k]=fn};
 const code=fs.readFileSync(new URL('../ambient.js',import.meta.url),'utf8').replace(/^import .*;\s*/gm,'');
 vm.runInNewContext(code,{attachMixer:()=>null,AMBIENT_SOUNDS,AmbientPlayer:Player,LOCAL_AMBIENT_ID,document,window:{addEventListener:(k,fn)=>handlers[k]=fn},Date:{now:()=>now},setTimeout:fn=>{tasks.set(++task,fn);return task;},clearTimeout:id=>tasks.delete(id),localStorage,
  createAmbientCloudStore: o.cloudStore || (() => ({load: async () => ({signedIn: false, ready: true, tracks: [], quota: null}), subscribeAuth: async () => () => {}, clearCache: async () => {}})),
  attachAmbientCloudPanel,
  recommendSoundscape,
  attachAmbientVisual,
  formatPanLabel,
  formatDepthLabel,
  formatBytes: b => `${b} B`,
  readAmbientPreferences: () => readAmbientPreferences(localStorage),
  saveAmbientSound: id => saveAmbientSound(id, localStorage),
  saveAmbientVolume: volume => saveAmbientVolume(volume, localStorage), normalizeAmbientVolume, sleepFadeFactor});
 return {...f,el,cards,pills,storage,handlers,signal:d=>handlers['lanmao-focus-state']({detail:d}),advance:ms=>{now+=ms;handlers.visibilitychange();}};
}
test('仅本页主动开始专注才播放，跨标签恢复不播放，休息暂停',async()=>{const f=uiFixture();f.signal({running:true,mode:'focus',allowStart:false});await tick();assert.equal(f.nodes.length,0);f.signal({running:true,mode:'focus',allowStart:true});await tick();assert.equal(f.player.state,'playing');f.signal({running:false,mode:'break'});assert.equal(f.player.state,'paused');f.el('ambient-pomodoro-sync').checked=false;f.signal({running:true,mode:'focus',allowStart:true});await tick();assert.equal(f.player.state,'paused');});
test('键盘切换更新焦点和单选状态，点击当前声音暂停',async()=>{const f=uiFixture();f.cards[0].events.keydown({key:'End',preventDefault(){}});await tick();assert.equal(f.player.current,'forest');assert(f.cards.at(-1).focused);assert.equal(f.cards.at(-1).attrs['aria-checked'],'true');f.cards.at(-1).events.click();assert.equal(f.player.state,'paused');});
test('后台恢复时按真实截止时间停止定时播放',async()=>{const f=uiFixture();f.el('ambient-master-play').events.click();await tick();f.pills[1].events.click();f.advance(901000);assert.equal(f.player.state,'paused');assert.match(f.el('ambient-current-status').textContent,/定时已结束/);assert.equal(f.pills[0].attrs['aria-pressed'],'true');});
test('专注钟保留手动选播，自动播放后手动换声也能独立控制', async () => {
    const f = uiFixture();
    f.el('waves').events.click();
    await tick();
    f.signal({running: true, mode: 'focus', allowStart: true});
    f.signal({running: true, mode: 'short-break'});
    assert.equal(f.player.state, 'playing');
    assert.equal(f.player.current, 'waves');
    f.el('ambient-master-play').events.click();
    f.signal({running: true, mode: 'focus', allowStart: true});
    await tick();
    f.el('forest').events.click();
    await tick();
    f.signal({running: false, mode: 'focus'});
    assert.equal(f.player.state, 'playing');
    assert.equal(f.player.current, 'forest');
});

test('首页恢复阅读器偏好和静音，返回页面不会自动播放', () => {
    const f = uiFixture({storage: new Map([['lanmao_ambient_sound_v1', 'waves'], ['lanmao_ambient_vol_v1', '0']])});
    assert.equal(f.player.current, 'waves');
    assert.equal(f.player.volume, 0);
    assert.equal(f.el('waves').attrs['aria-checked'], 'true');
    f.handlers.pagehide();
    f.storage.set('lanmao_ambient_sound_v1', 'forest');
    f.storage.set('lanmao_ambient_vol_v1', '30');
    f.handlers.pageshow({persisted: true});
    assert.equal(f.player.current, 'forest');
    assert.equal(f.player.volume, 0.3);
    assert.equal(f.player.state, 'paused');
    assert.equal(f.nodes.length, 0);
});

test('音频解锁失败时立即退出加载并取消尚未结束的请求', async () => {
    let signal;
    const f = fixture({resume: () => Promise.reject(Error()), fetch: (_, options) => {
        signal = options.signal;
        return new Promise(() => {});
    }});
    await f.player.play();
    assert.equal(f.player.state, 'error');
    assert.equal(signal.aborted, true);
});
test('16段音频授权、哈希、体积和雨声强弱顺序正确',()=>{const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8'),studyHtml=fs.readFileSync(new URL('../study/index.html',import.meta.url),'utf8'),manifest=JSON.parse(fs.readFileSync(new URL('../audio/manifest.json',import.meta.url)));assert.equal(AMBIENT_SOUNDS.length,16);assert.equal(manifest.length,16);let bytes=0;for(const s of AMBIENT_SOUNDS){assert(html.includes(`data-sound="${s.id}"`));assert(studyHtml.includes(`data-sound="${s.id}"`));assert(s.credits.every(c=>c.author&&c.url.startsWith('https://')&&c.licenseUrl));const e=manifest.find(m=>m.id===s.id),data=fs.readFileSync(new URL('..'+s.url,import.meta.url));assert.equal(createHash('sha256').update(data).digest('hex'),e.sha256);assert(e.bytes<600000&&e.seconds>=40&&e.peak<.85);bytes+=data.length;}assert(bytes<8600000);const rms=id=>manifest.find(m=>m.id===id).rms;assert(rms('rain-light')<rms('rain-medium'));assert(rms('rain-medium')<rms('rain-heavy'));});

test('伴读声音系统升级：音量数值实时反馈、本地持久化记忆与一键静音/恢复', () => {
    const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');

    // 1. 结构与样式完整性验证
    assert(html.includes('id="ambient-vol-mute"'), '需包含静音/恢复控制按钮');
    assert(html.includes('id="ambient-vol-icon"'), '需包含音量图标标识');
    assert(html.includes('id="ambient-vol-value"'), '需包含音量百分比实时数值标签');
    assert(css.includes('.ambient-vol-btn'), '需定义音量控制按钮样式');
    assert(css.includes('.ambient-vol-value'), '需定义音量数值显示样式');

    // 2. 初始默认渲染（40% 音量）
    const f1 = uiFixture();
    assert.equal(f1.el('ambient-vol-value').textContent, '40%');
    assert.equal(f1.el('ambient-vol-icon').textContent, '🔉');
    assert.equal(f1.el('ambient-vol-mute').attrs['aria-label'], '静音声音');
    assert.equal(f1.player.volume, 0.4);

    // 3. 拖动调节音量与状态持久化
    f1.el('ambient-volume').value = '80';
    f1.el('ambient-volume').events.input({ target: { value: '80' } });
    assert.equal(f1.el('ambient-vol-value').textContent, '80%');
    assert.equal(f1.el('ambient-vol-icon').textContent, '🔊');
    assert.equal(f1.player.volume, 0.8);
    assert.equal(f1.storage.get('lanmao_ambient_vol_v1'), '80');

    // 4. 一键极速静音与恢复
    f1.el('ambient-vol-mute').events.click();
    assert.equal(f1.el('ambient-volume').value, '0');
    assert.equal(f1.el('ambient-vol-value').textContent, '0%');
    assert.equal(f1.el('ambient-vol-icon').textContent, '🔇');
    assert.equal(f1.el('ambient-vol-mute').attrs['aria-label'], '恢复音量');
    assert.equal(f1.player.volume, 0);
    assert.equal(f1.storage.get('lanmao_ambient_vol_v1'), '0');

    // 再次点击：恢复至静音前的 80%
    f1.el('ambient-vol-mute').events.click();
    assert.equal(f1.el('ambient-volume').value, '80');
    assert.equal(f1.el('ambient-vol-value').textContent, '80%');
    assert.equal(f1.el('ambient-vol-icon').textContent, '🔊');
    assert.equal(f1.el('ambient-vol-mute').attrs['aria-label'], '静音声音');
    assert.equal(f1.player.volume, 0.8);
    assert.equal(f1.storage.get('lanmao_ambient_vol_v1'), '80');

    // 5. 跨会话/刷新恢复已有音量记忆
    const customStorage = new Map([['lanmao_ambient_vol_v1', '15']]);
    const f2 = uiFixture({ storage: customStorage });
    assert.equal(f2.el('ambient-vol-value').textContent, '15%');
    assert.equal(f2.el('ambient-vol-icon').textContent, '🔉');
    assert.equal(f2.player.volume, 0.15);
});

test('伴读白噪音触控滑块防误滚与静音/定时人机工程学：44px 靶心与 touch-action 防误滑', () => {
    const styleCss = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    assert(styleCss.includes('.ambient-vol-slider') && styleCss.includes('touch-action: none'), '音量滑块必须配置 touch-action: none 消除水平拖动引发纵向页面晃动');
    assert(/@media\s*\([^)]*max-width:\s*600px[^)]*\)[\s\S]*?\.ambient-vol-btn\s*\{[^}]*min-width:\s*44px/i.test(styleCss), '手机窄屏下静音按钮需配置不低于 44px 靶心');
    assert(/@media\s*\([^)]*max-width:\s*600px[^)]*\)[\s\S]*?\.ambient-vol-slider::-webkit-slider-thumb\s*\{[^}]*width:\s*22px/i.test(styleCss), '手机窄屏下滑块 thumb 需放大至 22px 方便触控');
    assert(/@media\s*\([^)]*max-width:\s*600px[^)]*\)[\s\S]*?\.ambient-timer-pill\s*\{[^}]*min-height:\s*44px/i.test(styleCss), '定时胶囊需具备 44px 人机工程学高度');
});

test('伴读声音防挂死升级：音频拉取并行不被挂起的恢复阻断，且支持非根路径相对回退与预解锁', async () => {
    // 1. 网络拉取不被挂起的 resume 阻塞
    let fetchStarted = false;
    let finishResume;
    const pendingResume = new Promise(r => { finishResume = r; });
    const f = fixture({
        resume: () => pendingResume,
        fetch: async () => {
            fetchStarted = true;
            return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
        }
    });

    const playPromise = f.player.play();
    await tick();
    // 此时 resume 仍在 pending，但 fetch 必须已启动
    assert.equal(fetchStarted, true, '即使 resume 尚未 resolve，fetch 也应立即并发启动');
    assert.equal(f.player.state, 'loading');

    // 恢复完成，播放顺畅开始
    finishResume();
    await playPromise;
    assert.equal(f.player.state, 'playing');

    // 2. 根路径 404 时自动降级为相对路径拉取
    const requestedUrls = [];
    const fFallback = fixture({
        fetch: async url => {
            requestedUrls.push(url);
            if (url.startsWith('/audio/')) {
                return { ok: false, status: 404, headers: new Map() };
            }
            return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8), headers: new Map() };
        }
    });
    await fFallback.player.play('stream');
    assert.deepEqual(requestedUrls, ['/audio/stream.mp3', 'audio/stream.mp3'], '首选 /audio 失败时应尝试相对路径 audio/');
    assert.equal(fFallback.player.state, 'playing');

    // 3. 支持预解锁 unlock()
    assert.equal(typeof f.player.unlock, 'function', '播放器必须导出 unlock 方法用于手势唤醒');
    f.player.unlock();
});

test('学术专注钟与伴读声音全链路双向联动：主卡片与悬浮钟联动开关、状态双向同步、休息自动淡出与持久化', async () => {
    const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    const ambientJs = fs.readFileSync(new URL('../ambient.js', import.meta.url), 'utf8');
    const focusJs = fs.readFileSync(new URL('../focus.js', import.meta.url), 'utf8');

    // 1. HTML 节点结构完整性
    assert(html.includes('id="focus-ambient-toggle"'), '主专注卡片必须包含伴读白噪音联动开关');
    assert(html.includes('id="pomodoro-ambient-toggle"'), '悬浮番茄钟小面板必须包含伴读联动按钮');
    assert(html.includes('id="ambient-pomodoro-sync"'), '声音面板必须包含专注钟联动选项');

    // 2. CSS 样式与深浅模式状态
    assert(css.includes('.pomodoro-act-ambient'), '需定义小面板伴读联动按钮样式');
    assert(css.includes('.focus-btn-icon.off') || css.includes('.pomodoro-act-ambient.off'), '需定义联动关闭时的置灰样式');

    // 3. JavaScript 双向联动状态机与持久化键名
    assert(ambientJs.includes('lanmao_ambient_sync_v1'), 'ambient.js 需使用统一的本地持久化存储键名');
    assert(focusJs.includes('lanmao_ambient_sync_v1'), 'focus.js 需使用统一的本地持久化存储键名');
    assert(focusJs.includes('function syncAmbientButton'), 'focus.js 必须具备联动状态按钮同步函数');
    assert(focusJs.includes('function toggleAmbientSync'), 'focus.js 必须具备联动状态切换函数');
    assert(ambientJs.includes('function syncAmbientSyncUI'), 'ambient.js 必须具备全站联动 UI 同步函数');
    assert(ambientJs.includes('lanmao-ambient-sync-changed'), '需分发或监听全站联动设置变更事件');

    // 4. 模拟运行联动流程：专注开始自动播放、休息自动静音淡出
    const f = uiFixture();
    // 默认开启联动，专注开始自动播放
    f.signal({ running: true, mode: 'focus', allowStart: true });
    await tick();
    assert.equal(f.player.state, 'playing', '开启联动时，开始深度专注必须自动播放伴读声音');

    // 切换至休息模式，伴读声音自动静音暂停
    f.signal({ running: true, mode: 'short-break', allowStart: true });
    await tick();
    assert.equal(f.player.state, 'paused', '进入小憩休息模式时，伴读声音必须自动静音暂停');
    assert(f.el('ambient-current-status').textContent.includes('休息') || f.el('ambient-current-status').textContent.includes('暂停'), '休息暂停时需提供贴心状态反馈');

    // 关闭联动开关后，开始专注不再自动播放
    f.el('ambient-pomodoro-sync').checked = false;
    f.signal({ running: true, mode: 'focus', allowStart: true });
    await tick();
    assert.equal(f.player.state, 'paused', '关闭联动开关后，开始专注不得擅自自动播放声音');
});

test('本地伴读音频：本地解码循环、错误兜底、清除恢复与不写入偏好存储', async () => {
    // 1. 正常导入、去扩展名、循环播放与音量/暂停/清理
    const f = fixture();
    await f.player.playFile({
        name: '海鸥的夏天.mp3',
        size: 1024,
        arrayBuffer: async () => new ArrayBuffer(16),
    });
    assert.equal(f.fetches, 0, '本地音频不得触发网络请求');
    assert.equal(f.player.state, 'playing');
    assert.equal(f.player.current, LOCAL_AMBIENT_ID);
    assert.equal(f.player.localName, '海鸥的夏天');
    assert.equal(f.nodes.at(-1).loop, true);
    f.player.setVolume(0.25);
    assert.equal(f.player.gain.gain.value, 0.25);

    f.player.pause();
    assert.equal(f.player.state, 'paused');
    await f.player.play(LOCAL_AMBIENT_ID);
    assert.equal(f.player.state, 'playing');

    f.player.clearLocal();
    assert.equal(f.player.state, 'paused');
    assert.equal(f.player.localTrack, null);
    assert.equal(f.player.localName, '');

    // 2. 空文件、超大文件(>50MB)与损坏音频均友好报错退出加载
    await f.player.playFile({ name: 'empty.mp3', size: 0, arrayBuffer: async () => new ArrayBuffer(0) });
    assert.equal(f.player.state, 'error');

    await f.player.playFile({ name: 'huge.wav', size: 51 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(8) });
    assert.equal(f.player.state, 'error');

    const bad = fixture({ decode: () => Promise.reject(Error('bad audio')) });
    await bad.player.playFile({ name: 'broken.mp3', size: 128, arrayBuffer: async () => new ArrayBuffer(8) });
    assert.equal(bad.player.state, 'error');

    // 3. UI 联动：选择本地文件、播放切换、移除，且不写入 localStorage 持久化键值
    const ui = uiFixture();
    const input = ui.el('ambient-local-file');
    input.value = 'C:\\fakepath\\海鸥的夏天.mp3';
    input.files = [{ name: '海鸥的夏天.mp3', size: 2048, arrayBuffer: async () => new ArrayBuffer(16) }];
    input.events.change({ target: input });
    await tick();
    assert.equal(input.value, '');
    assert.equal(ui.player.state, 'playing');
    assert.equal(ui.el('ambient-current-title').textContent, '海鸥的夏天');
    assert.equal(ui.el('ambient-local-name').textContent, '自备音频：海鸥的夏天');
    assert.equal(ui.el('ambient-local-play').hidden, false);
    assert.equal(ui.el('ambient-local-clear').hidden, false);
    assert.equal(ui.storage.get('lanmao_ambient_sound_v1'), undefined, '本地音频不得写入偏好持久化');

    ui.el('ambient-local-play').events.click();
    assert.equal(ui.player.state, 'paused');
    ui.el('ambient-local-play').events.click();
    await tick();
    assert.equal(ui.player.state, 'playing');

    ui.el('ambient-local-clear').events.click();
    assert.equal(ui.player.state, 'paused');
    assert.equal(ui.el('ambient-local-play').hidden, true);
    assert.equal(ui.el('ambient-local-clear').hidden, true);
});

test('弱网刷新云端曲库报错时不误判为退出登录，保留已加载曲目并提供重试入口', async () => {
    let shouldFail = false;
    let loadCount = 0;
    const tracks = [{id: 'track-1', title: '山谷清风', size_bytes: 2048, file_path: 'u1/1.mp3'}];
    const ui = uiFixture({
        cloudStore: () => ({
            async load() {
                loadCount += 1;
                if (shouldFail) throw new TypeError('Failed to fetch');
                return {
                    signedIn: true,
                    ready: true,
                    userId: 'u1',
                    tracks,
                    quota: {isOwner: false, maxTracks: 10, maxFileBytes: 20971520, maxTotalBytes: 104857600, usedBytes: 2048},
                    pendingDeletions: 0,
                    pendingBytes: 0,
                    unconfirmedUploads: 0,
                };
            },
            subscribeAuth: async () => () => {},
            clearCache: async () => {},
        }),
    });
    await tick();
    assert.equal(ui.el('ambient-cloud-panel').hidden, false);
    assert.equal(ui.el('ambient-cloud-list').children.length, 1);

    // 初次即弱网失败但已知登录态，仍保留云端面板并展示重试加载按钮
    shouldFail = true;
    const uiOfflineFirst = uiFixture({
        cloudStore: () => ({
            async load() {
                loadCount += 1;
                if (shouldFail) {
                    throw Object.assign(new TypeError('Failed to fetch'), {signedIn: true, userId: 'u1'});
                }
                return {
                    signedIn: true,
                    ready: true,
                    userId: 'u1',
                    tracks,
                    quota: {isOwner: false, maxTracks: 10, maxFileBytes: 20971520, maxTotalBytes: 104857600, usedBytes: 2048},
                    pendingDeletions: 0,
                    pendingBytes: 0,
                    unconfirmedUploads: 0,
                };
            },
            subscribeAuth: async () => () => {},
            clearCache: async () => {},
        }),
    });
    await tick();
    assert.equal(uiOfflineFirst.el('ambient-cloud-panel').hidden, false, '弱网失败绝不能把已登录用户误判为未登录并隐藏云曲库面板');
    assert.match(uiOfflineFirst.el('ambient-cloud-status').textContent, /无法连接|网络/);
    const retryBtn = uiOfflineFirst.el('ambient-cloud-list').children[0]?.children?.[0];
    assert.match(retryBtn?.textContent || '', /重试加载/);

    shouldFail = false;
    await retryBtn.events.click();
    await tick();
    assert.equal(uiOfflineFirst.el('ambient-cloud-list').children.length, 1);
    assert.ok(loadCount >= 3);
});


import {focusEnvelope, attachMixer} from '../lib/ambient-mixer.mjs';
test('专注渐变仅对运行中的专注阶段生效，开场和收尾平滑衔接', () => {
    const state = {isRunning:true, mode:'focus', endTime:1500000};
    const at = t => focusEnvelope(state, t * state.endTime);
    assert.equal(at(0).depth, 0);
    assert.ok(Math.abs(at(.08).depth - .5) < 1e-8);
    assert.equal(at(.16).depth, 1);
    assert.equal(at(.5).depth, 1);
    assert.equal(at(.88).depth, 1);
    assert.ok(Math.abs(at(.94).depth - .5) < 1e-8);
    assert.equal(at(1), null);
    for (let i=0; i<1000; i++) {
        const {depth} = at(i/1000);
        assert.ok(depth >= 0 && depth <= 1);
    }
    assert.equal(focusEnvelope({...state, mode:'short-break'}, 1), null);
    assert.equal(focusEnvelope({...state, isRunning:false}, 1), null);
    assert.equal(focusEnvelope(null), null);
});
test('专注渐变按学习计划的当前步骤计算时长', () => {
    const plan = {steps:[{minutes:30}, {minutes:5}], index:1};
    const state = {isRunning:true,mode:'focus',endTime:300000,plan};
    assert.equal(focusEnvelope(state, 0).depth, 0);
    assert.match(focusEnvelope(state, 150000).stage, /沉浸/);
    assert.match(focusEnvelope(state, 290000).stage, /收尾/);
    assert.equal(focusEnvelope({...state,plan:{}}, 0), null);
});

test('动态天气模型：音轨映射、4 套曲线平滑无缝闭环、最多两轨雨声且多轮有微扰', () => {
    assert.equal(weatherProfileFor('__local__'), null);
    assert.equal(weatherProfileFor(''), null);
    assert.equal(weatherProfileFor('forest'), 'woods-rain');
    assert.equal(weatherProfileFor('stream'), 'woods-rain');
    assert.equal(weatherProfileFor('night-train'), 'passing-rain');
    assert.equal(weatherProfileFor('soft-violin'), 'passing-rain');
    assert.equal(weatherProfileFor('rain-medium'), 'rain-surge');
    assert.equal(weatherProfileFor('wooden-fish'), 'rain-surge');
    assert.equal(weatherProfileFor('waves'), 'coast-breeze');
    assert.equal(weatherProfileFor('summer-coast'), 'coast-breeze');

    const rainIds = ['rain-light', 'rain-medium', 'rain-heavy'];
    for (const profileId of Object.keys(WEATHER_PROFILES)) {
        let prev = weatherEnvelope(profileId, 0, {fast: true});
        const end = weatherEnvelope(profileId, WEATHER_FAST_CYCLE_SEC, {fast: true});
        assert.equal(prev.stage, end.stage);
        assert.ok(Math.abs(prev.wind - end.wind) < 1e-6);
        for (const id of Object.keys(prev.stems)) {
            assert.ok(Math.abs((prev.stems[id] ?? 0) - (end.stems[id] ?? 0)) < 1e-6, `${profileId} ${id} 首尾应无缝闭合`);
        }

        const steps = 600;
        for (let i = 1; i <= steps; i++) {
            const t = (i / steps) * WEATHER_FAST_CYCLE_SEC;
            const cur = weatherEnvelope(profileId, t, {fast: true});
            assert.ok(cur.wind >= 0 && cur.wind <= 1);
            const activeRain = rainIds.filter(id => (cur.stems[id] ?? 0) > 0.005);
            assert.ok(activeRain.length <= 2, `${profileId} 在 t=${t} 同时活跃雨声超过 2 轨: ${activeRain.join(',')}`);
            for (const id of new Set([...Object.keys(prev.stems), ...Object.keys(cur.stems)])) {
                const v = cur.stems[id] ?? 0;
                const pv = prev.stems[id] ?? 0;
                assert.ok(v >= 0 && v <= 1);
                if (i < steps) {
                    assert.ok(Math.abs(v - pv) < 0.08, `${profileId} ${id} 存在跳变: ${pv} -> ${v}`);
                }
            }
            prev = cur;
        }
    }

    // 正常长周期跨轮微扰：同一相对进度的峰值权重有细微变化，不机械重复
    const c0 = weatherEnvelope('woods-rain', WEATHER_NORMAL_CYCLE_SEC * 0.55, {fast: false, seed: 3});
    const c1 = weatherEnvelope('woods-rain', WEATHER_NORMAL_CYCLE_SEC * 1.55, {fast: false, seed: 3});
    assert.notEqual(c0.cycleIndex, c1.cycleIndex);
    assert.ok(c0.stems['rain-heavy'] !== c1.stems['rain-heavy'] || c0.wind !== c1.wind);

    // 阶段步进遍历林间过雨全阶段
    const visited = [];
    let offset = 0;
    for (let i = 0; i < 6; i++) {
        visited.push(weatherEnvelope('woods-rain', offset, {fast: true}).stage);
        offset = nextWeatherStageOffset('woods-rain', offset, {fast: true});
    }
    assert.deepEqual(visited, ['林间晴风', '起风零星', '林间细雨', '过云骤雨', '雨歇滴沥', '雨后初霁']);
    assert.equal(weatherEnvelope('woods-rain', offset, {fast: true}).stage, '林间晴风');
});

test('连续自然起伏波形与轻量合成阵风节点安全降级和释放', () => {
    let prev0 = driftFactor(0, 0);
    let diffFound = false;
    for (let t = 1; t <= 400; t++) {
        const d0 = driftFactor(0, t);
        const d1 = driftFactor(1, t);
        const d2 = driftFactor(2, t);
        for (const d of [d0, d1, d2]) assert.ok(d >= 0.74 && d <= 1.0);
        assert.ok(Math.abs(d0 - prev0) < 0.04, '自然起伏相邻秒数不得生硬跳变');
        if (Math.abs(d0 - d1) > 0.01) diffFound = true;
        prev0 = d0;
    }
    assert.equal(diffFound, true);

    assert.equal(createWindGustNode(null), null);
    assert.equal(createWindGustNode({createBuffer: () => ({})}), null);

    let stopped = 0, disconnected = 0, freqVal = 0, gainVal = 0;
    const mockCtx = {
        currentTime: 10,
        sampleRate: 32000,
        destination: {},
        createBuffer: (ch, len) => ({getChannelData: () => new Float32Array(len)}),
        createBiquadFilter: () => ({type: '', Q: {value: 0}, frequency: {value: 0, setTargetAtTime(v) { freqVal = v; }}, connect() {}, disconnect() { disconnected++; }}),
        createGain: () => ({gain: {value: 0, setTargetAtTime(v) { gainVal = v; }, cancelScheduledValues() {}}, connect() {}, disconnect() { disconnected++; }}),
        createBufferSource: () => ({buffer: null, loop: false, connect() {}, disconnect() { disconnected++; }, start() {}, stop() { stopped++; }}),
    };
    const wind = createWindGustNode(mockCtx);
    assert.ok(wind);
    wind.update(0.8, 0.5, 1.0);
    assert.ok(freqVal > 450 && gainVal > 0);
    wind.stop();
    assert.equal(stopped, 1);
    assert.equal(disconnected, 3);
});

test('睡眠渐弱函数与定时关闭最后 60 秒平滑渐弱且不改写本机保存音量', async () => {
    assert.equal(sleepFadeFactor(60000, 900), 1);
    assert.ok(Math.abs(sleepFadeFactor(30000, 900) - 0.5) < 1e-9);
    assert.equal(sleepFadeFactor(0, 900), 0);
    assert.equal(sleepFadeFactor(-50, 900), 0);
    assert.equal(sleepFadeFactor(12000, 60), 1);
    assert.ok(Math.abs(sleepFadeFactor(6000, 60) - 0.5) < 1e-9);

    const ui = uiFixture({storage: new Map([['lanmao_ambient_vol_v1', '80']])});
    ui.el('ambient-master-play').events.click();
    await tick();
    assert.equal(ui.player.state, 'playing');
    assert.equal(ui.player.volume, 0.8);

    // 启动 15 分钟定时并推进到最后 60s 之前
    ui.pills[1].events.click();
    ui.advance(840000);
    assert.equal(ui.player.volume, 0.8);

    // 推进到最后 30s：余弦渐弱至一半，状态栏显示倒计时，持久音量仍为 80
    ui.advance(30000);
    assert.ok(Math.abs(ui.player.volume - 0.4) < 1e-6);
    assert.match(ui.el('ambient-current-status').textContent, /定时渐弱中.*00:30/);
    assert.equal(ui.storage.get('lanmao_ambient_vol_v1'), '80');

    // 取消定时切回常开，音量立即恢复 80%
    ui.pills[0].events.click();
    assert.equal(ui.player.volume, 0.8);

    // 重新定时 15m 并直接跨过截止时间停止，重播后恢复完整 80% 音量
    ui.pills[1].events.click();
    ui.advance(901000);
    assert.equal(ui.player.state, 'paused');
    assert.equal(ui.player.volume, 0);
    assert.match(ui.el('ambient-current-status').textContent, /定时已结束/);
    assert.equal(ui.storage.get('lanmao_ambient_vol_v1'), '80');

    ui.el('ambient-master-play').events.click();
    await tick();
    assert.equal(ui.player.state, 'playing');
    assert.equal(ui.player.volume, 0.8);
});

test('混音器集成动态天气：懒加载不重轨、缩时与切阶段、收藏保留开关及睡眠渐弱缩放全层', async () => {
    const savedGlobals = {
        window: globalThis.window,
        document: globalThis.document,
        localStorage: globalThis.localStorage,
        fetch: globalThis.fetch,
    };
    const weatherFetches = [];
    const storage = new Map();
    const localStore = {
        getItem: k => storage.has(k) ? storage.get(k) : null,
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: k => storage.delete(k),
    };
    const makeNode = (extras = {}) => ({
        value: '', checked: false, hidden: false, disabled: false, textContent: '',
        dataset: {}, attrs: {}, events: {}, children: [], style: {}, options: [],
        add(opt) { this.options.push(opt); },
        addEventListener(k, fn) { this.events[k] = fn; },
        setAttribute(k, v) { this.attrs[k] = v; },
        append(...x) { this.children.push(...x); },
        replaceChildren(...x) { this.children = [...x]; },
        focus() {},
        ...extras,
    });
    const hostEls = new Map([
        ['[data-drift]', makeNode({checked: true})],
        ['[data-alpha]', makeNode({checked: false})],
        ['[data-focus-arc]', makeNode({checked: false})],
        ['[data-arc-note]', makeNode()],
        ['[data-weather]', makeNode({checked: false})],
        ['[data-weather-note]', makeNode()],
        ['[data-weather-bar]', makeNode({hidden: true})],
        ['[data-weather-stage]', makeNode()],
        ['[data-weather-fill]', makeNode()],
        ['[data-weather-fast]', makeNode()],
        ['[data-weather-next]', makeNode()],
        ['[data-landscape-sub]', makeNode({hidden: true})],
        ['[role=status]', makeNode()],
        ['[data-mix-play]', makeNode()],
        ['[data-main-title]', makeNode()],
        ['[data-favorites]', makeNode()],
        ['[data-mix-name]', makeNode()],
        ['[data-save-mix]', makeNode()],
    ]);
    const trackRows = [0, 1].map(() => {
        const select = makeNode();
        const level = makeNode({value: '40'});
        const readout = makeNode();
        return {
            querySelector(sel) {
                if (sel === 'select') return select;
                if (sel === 'input') return level;
                if (sel === '[data-level]') return readout;
                return null;
            },
        };
    });
    const host = {
        isConnected: true,
        dataset: {},
        querySelector: sel => hostEls.get(sel) || null,
        querySelectorAll: sel => sel === '.mix-track' ? trackRows : [],
    };

    const param = () => ({value: 0, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime(v) { this.value = v; }});
    let oscGain = null;
    const ctx = {
        currentTime: 0,
        state: 'running',
        sampleRate: 32000,
        destination: {},
        resume: () => Promise.resolve(),
        decodeAudioData: () => Promise.resolve({duration: 46}),
        createBuffer: (ch, len) => ({getChannelData: () => new Float32Array(len)}),
        createBiquadFilter: () => ({type: '', Q: {value: 0}, frequency: param(), connect() {}, disconnect() {}}),
        createOscillator: () => ({frequency: {value: 0}, connect() {}, disconnect() {}, start() {}, stop() {}}),
        createChannelMerger: () => ({connect() {}, disconnect() {}}),
        createGain: () => {
            const g = {gain: param(), connect() {}, disconnect() {}};
            oscGain = g.gain;
            return g;
        },
        createBufferSource: () => ({buffer: null, loop: false, connect() {}, disconnect() {}, start() {}, stop() {}}),
    };
    const fakeClient = {
        auth: {
            onAuthStateChange: () => ({data: {subscription: {unsubscribe() {}}}}),
            getSession: async () => ({data: {session: {user: {id: 'u-weather'}}}}),
        },
    };
    const mockAnon = 'test-anon-key-0123456789abcdef';
    const fakeWindow = {
        location: {origin: 'https://test.local'},
        addEventListener() {},
        LANMAO_MEMO_CONFIG: {url: 'https://test.supabase.co', anonKey: mockAnon},
        __lanmaoSupabaseHost: {url: 'https://test.supabase.co', anonKey: mockAnon, client: fakeClient},
    };
    fakeWindow.top = fakeWindow;

    let mixer;
    try {
        resetClient();
        globalThis.Option = function(text, value) { return {text, value, disabled: false}; };
        globalThis.window = fakeWindow;
        globalThis.document = {
            getElementById: () => null,
            createElement: tag => makeNode({tag}),
        };
        globalThis.localStorage = localStore;
        globalThis.fetch = async url => {
            weatherFetches.push(String(url));
            return {ok: true, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(8)};
        };

        const main = new AmbientPlayer({createContext: () => ctx, onState: () => mixer?.sync()});
        const c1 = new AmbientPlayer({createContext: () => ctx});
        const c2 = new AmbientPlayer({createContext: () => ctx});
        mixer = attachMixer(host, main, id => main.play(id), [c1, c2]);
        await tick();

        // 1. 播放山涧清晨（主声 stream，伴奏 forest + warm-guitar）时，weather 默认关闭，只拉取这 3 轨
        await main.play('stream');
        mixer.applyScene('stream', true);
        await tick();
        assert.equal(mixer.getSnapshot().weather, false);
        assert.deepEqual(weatherFetches.sort(), ['/audio/forest.mp3', '/audio/stream.mp3', '/audio/warm-guitar.mp3']);

        // 2. 开启随机动态天气并开启缩时试听：林间晴风阶段 forest 不重复拉取，步进到林间细雨才按需拉取 rain-light
        weatherFetches.length = 0;
        mixer.setOptions({weather: true, weatherFast: true});
        await tick();
        assert.equal(hostEls.get('[data-weather-bar]').hidden, false);
        assert.match(mixer.getSnapshot().weatherStage, /林间过雨/);
        assert.equal(weatherFetches.includes('/audio/forest.mp3'), false, '已有伴奏 forest 不得重复创建天气轨');

        mixer.advanceWeatherStage(); // -> 起风零星
        mixer.advanceWeatherStage(); // -> 林间细雨
        await tick();
        assert.match(mixer.getSnapshot().weatherStage, /林间细雨/);
        assert.equal(weatherFetches.includes('/audio/rain-light.mp3'), true, '进入林间细雨后应懒加载小雨轨');

        // 3. 收藏声景保留 weather 开关，关闭天气后点击收藏可恢复
        hostEls.get('[data-mix-name]').value = '雨林试听';
        hostEls.get('[data-save-mix]').events.click();
        const savedFavs = JSON.parse(storage.get('lanmao_mix_favorites_v1:user:u-weather'));
        assert.equal(savedFavs[0].weather, true);

        mixer.setOptions({weather: false, alpha: true});
        await tick();
        assert.equal(hostEls.get('[data-weather-bar]').hidden, true);

        // 点击收藏行中的播放按钮恢复 weather: true
        const favRow = hostEls.get('[data-favorites]').children[0];
        favRow.children[0].events.click();
        await tick();
        assert.equal(mixer.getSnapshot().weather, true);

        // 4. 睡眠渐弱缩放全层与 α 节拍至 0，并在恢复后复原
        mixer.setOptions({alpha: true});
        await tick();
        const fullOsc = oscGain.value;
        assert.ok(fullOsc > 0);
        mixer.setSleepFactor(0);
        assert.equal(main.gain.gain.value, 0);
        assert.equal(oscGain.value, 0);
        mixer.setSleepFactor(1);
        assert.ok(main.gain.gain.value > 0);
        assert.ok(Math.abs(oscGain.value - fullOsc) < 1e-6);
    } finally {
        mixer?.dispose();
        resetClient();
        Object.assign(globalThis, savedGlobals);
        delete globalThis.Option;
    }
});

test('智能场景推荐覆盖 3 种模式 × 4 个时段，背诵模式不含旋律与敲击音轨', () => {
    const validIds = new Set(AMBIENT_SOUNDS.map(s => s.id));
    const forbiddenReview = new Set(['warm-guitar', 'soft-violin', 'study-piano', 'summer-coast', 'temple-bell', 'wooden-fish']);
    const bucketHours = [
        [5, 'morning'],
        [11, 'morning'],
        [12, 'afternoon'],
        [17, 'afternoon'],
        [18, 'evening'],
        [21, 'evening'],
        [22, 'night'],
        [0, 'night'],
        [4, 'night'],
    ];
    for (const [hour, expected] of bucketHours) {
        assert.equal(timeBucket(new Date(2026, 11, 13, hour, 0, 0)), expected);
    }
    const sampleHours = {morning: 8, afternoon: 14, evening: 19, night: 23};
    for (const mode of STUDY_SCENARIOS) {
        for (const [bucket, hour] of Object.entries(sampleHours)) {
            const rec = recommendSoundscape(mode, new Date(2026, 11, 13, hour, 30, 0));
            assert.equal(rec.mode, mode);
            assert.equal(rec.bucket, bucket);
            assert.ok(validIds.has(rec.main), `${mode}/${bucket} main ${rec.main} invalid`);
            assert.equal(rec.tracks.length, 2);
            const activeIds = [rec.main, ...rec.tracks.map(t => t.id).filter(Boolean)];
            assert.equal(new Set(activeIds).size, activeIds.length, `${mode}/${bucket} has duplicate tracks`);
            for (const id of activeIds) {
                assert.ok(validIds.has(id), `${mode}/${bucket} track ${id} invalid`);
                if (mode === 'review') {
                    assert.equal(forbiddenReview.has(id), false, `背诵模式(${bucket})不能含旋律/敲击轨 ${id}`);
                }
            }
        }
    }
    assert.deepEqual(listScenarioRecommendations(new Date(2026, 11, 13, 9, 0, 0)).map(r => r.mode), ['read', 'review', 'practice']);
});

test('attachMixer applyPreset 与 applyRecommendation 原子应用声景、同步提示并在手动修改后清除推荐态', async () => {
    const {attachMixer} = await import('../lib/ambient-mixer.mjs');
    const savedGlobals = {
        Option: globalThis.Option,
        window: globalThis.window,
        document: globalThis.document,
        localStorage: globalThis.localStorage,
        fetch: globalThis.fetch,
    };
    const storage = new Map();
    const localStore = {
        getItem: k => storage.has(k) ? storage.get(k) : null,
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: k => storage.delete(k),
    };
    const makeNode = (extras = {}) => ({
        value: '', checked: false, hidden: false, disabled: false, textContent: '',
        dataset: {}, attrs: {}, events: {}, children: [], style: {}, options: [],
        add(opt) { this.options.push(opt); },
        addEventListener(k, fn) { this.events[k] = fn; },
        setAttribute(k, v) { this.attrs[k] = v; },
        append(...x) { this.children.push(...x); },
        replaceChildren(...x) { this.children = [...x]; },
        focus() {},
        ...extras,
    });
    const hostEls = new Map([
        ['[data-drift]', makeNode({checked: false})],
        ['[data-alpha]', makeNode({checked: false})],
        ['[data-focus-arc]', makeNode({checked: false})],
        ['[data-arc-note]', makeNode()],
        ['[data-weather]', makeNode({checked: false})],
        ['[data-weather-note]', makeNode()],
        ['[data-weather-bar]', makeNode({hidden: true})],
        ['[data-weather-stage]', makeNode()],
        ['[data-weather-fill]', makeNode()],
        ['[data-weather-fast]', makeNode()],
        ['[data-weather-next]', makeNode()],
        ['[data-landscape-sub]', makeNode({hidden: true})],
        ['[data-recommend-note]', makeNode()],
        ['[role=status]', makeNode()],
        ['[data-mix-play]', makeNode()],
        ['[data-main-title]', makeNode()],
        ['[data-favorites]', makeNode()],
        ['[data-mix-name]', makeNode()],
        ['[data-save-mix]', makeNode()],
    ]);
    const recBtns = ['read', 'review', 'practice'].map(mode => makeNode({dataset: {recommend: mode}}));
    const trackRows = [0, 1].map(() => {
        const select = makeNode();
        const level = makeNode({value: '40'});
        const readout = makeNode();
        return {
            select,
            level,
            querySelector(sel) {
                if (sel === 'select') return select;
                if (sel === 'input') return level;
                if (sel === '[data-level]') return readout;
                return null;
            },
        };
    });
    const host = {
        isConnected: true,
        dataset: {},
        querySelector: sel => hostEls.get(sel) || null,
        querySelectorAll(sel) {
            if (sel === '.mix-track') return trackRows;
            if (sel === '[data-recommend]') return recBtns;
            return [];
        },
    };
    const param = () => ({value: 0, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime(v) { this.value = v; }});
    const ctx = {
        currentTime: 0,
        state: 'running',
        sampleRate: 32000,
        destination: {},
        resume: () => Promise.resolve(),
        decodeAudioData: () => Promise.resolve({duration: 46}),
        createBuffer: (ch, len) => ({getChannelData: () => new Float32Array(len)}),
        createBiquadFilter: () => ({type: '', Q: {value: 0}, frequency: param(), connect() {}, disconnect() {}}),
        createOscillator: () => ({frequency: {value: 0}, connect() {}, disconnect() {}, start() {}, stop() {}}),
        createChannelMerger: () => ({connect() {}, disconnect() {}}),
        createGain: () => ({gain: param(), connect() {}, disconnect() {}}),
        createBufferSource: () => ({buffer: null, loop: false, connect() {}, disconnect() {}, start() {}, stop() {}}),
    };
    const fakeClient = {
        auth: {
            onAuthStateChange: () => ({data: {subscription: {unsubscribe() {}}}}),
            getSession: async () => ({data: {session: null}}),
        },
    };
    const mockAnon = 'test-anon-key-0123456789abcdef';
    const fakeWindow = {
        location: {origin: 'https://test.local'},
        addEventListener() {},
        LANMAO_MEMO_CONFIG: {url: 'https://test.supabase.co', anonKey: mockAnon},
        __lanmaoSupabaseHost: {url: 'https://test.supabase.co', anonKey: mockAnon, client: fakeClient},
    };
    fakeWindow.top = fakeWindow;

    let mixer;
    try {
        resetClient();
        globalThis.Option = function(text, value) { return {text, value, disabled: false}; };
        globalThis.window = fakeWindow;
        globalThis.document = {getElementById: () => null, createElement: tag => makeNode({tag})};
        globalThis.localStorage = localStore;
        globalThis.fetch = async () => ({ok: true, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(8)});

        const main = new AmbientPlayer({createContext: () => ctx, onState: () => mixer?.sync()});
        const c1 = new AmbientPlayer({createContext: () => ctx});
        const c2 = new AmbientPlayer({createContext: () => ctx});
        mixer = attachMixer(host, main, id => main.play(id), [c1, c2]);
        await tick();

        const expectedReview = recommendSoundscape('review');
        mixer.applyRecommendation('review', true);
        await tick();
        const snapReview = mixer.getSnapshot();
        assert.equal(snapReview.recommendMode, 'review');
        assert.equal(main.current, expectedReview.main);
        assert.equal(recBtns.find(b => b.dataset.recommend === 'review').attrs['aria-pressed'], 'true');
        assert.equal(recBtns.find(b => b.dataset.recommend === 'read').attrs['aria-pressed'], 'false');
        assert.ok(hostEls.get('[data-recommend-note]').textContent.includes(expectedReview.title));

        // 人工微调混音滑块后，推荐高亮与状态自动解除
        trackRows[0].level.value = '88';
        trackRows[0].level.events.input();
        assert.equal(mixer.getSnapshot().recommendMode, '');
        assert.equal(recBtns.find(b => b.dataset.recommend === 'review').attrs['aria-pressed'], 'false');

        // applyPreset 可原子恢复预设但不强制开启播放（playAfter=false）
        mixer.pause?.();
        main.pause();
        const ok = mixer.applyPreset({
            main: 'campfire',
            tracks: [{id: 'rain-light', level: 35}, {id: 'forest', level: 25}],
            weather: false,
            focusArc: true,
            drift: true,
        }, false);
        assert.equal(ok, true);
        assert.equal(main.current, 'campfire');
        assert.equal(main.state, 'paused');
        assert.equal(hostEls.get('[data-focus-arc]').checked, true);
        assert.equal(hostEls.get('[data-weather]').checked, false);
        assert.deepEqual(mixer.getSnapshot().tracks, [{id: 'rain-light', level: 35}, {id: 'forest', level: 25}]);
    } finally {
        mixer?.dispose();
        resetClient();
        Object.assign(globalThis, savedGlobals);
        delete globalThis.Option;
    }
});

test('lib/ambient-spatial.mjs 映射声像、距离截止频率与增益并在 AmbientPlayer 中安全接入/降级', async () => {
    assert.equal(clampPan(-1.6), -1);
    assert.equal(clampPan(1.8), 1);
    assert.equal(clampDepth(-0.5), 0);
    assert.equal(clampDepth(2), 1);
    assert.equal(spatialFilterFrequency(0), 20000);
    assert.equal(spatialFilterFrequency(1), 1400);
    assert.ok(spatialFilterFrequency(0.5) > 1400 && spatialFilterFrequency(0.5) < 20000);
    assert.equal(spatialDistanceGain(0), 1);
    assert.ok(Math.abs(spatialDistanceGain(1) - 0.62) < 1e-6);
    assert.notEqual(spatialDriftPan(-0.4, 0, 17), -0.4);
    assert.equal(formatPanLabel(0.02), '正中');
    assert.equal(formatPanLabel(-0.45), '偏左 45%');
    assert.equal(formatPanLabel(0.6), '偏右 60%');
    assert.equal(formatDepthLabel(0.1), '近处');
    assert.equal(formatDepthLabel(0.45), '适中');
    assert.equal(formatDepthLabel(0.85), '远处');
    for (const id of ['campfire', 'night-train', 'soft-fan', 'stream', 'waves', 'summer-coast', 'rain-medium', 'rain-heavy', 'pink-noise']) {
        const slots = defaultSpatialForScene(id);
        assert.equal(slots.length, 2);
        assert.ok(slots[0].pan >= -1 && slots[0].pan <= 1 && slots[1].depth >= 0 && slots[1].depth <= 1);
    }

    // 完整 Web Audio 节点（含 BiquadFilter 与 StereoPanner）与无空间节点精简上下文双兼容
    const param = (v = 0) => ({value: v, setValueAtTime(x) { this.value = x; }, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime(x) { this.value = x; }});
    let filterNode = null;
    let pannerNode = null;
    const richCtx = {
        currentTime: 0,
        state: 'running',
        destination: {},
        resume: () => Promise.resolve(),
        decodeAudioData: () => Promise.resolve({duration: 40}),
        createGain: () => ({gain: param(1), connect() {}, disconnect() {}}),
        createBiquadFilter: () => (filterNode = {type: '', Q: param(0), frequency: param(20000), connect() {}, disconnect() {}}),
        createStereoPanner: () => (pannerNode = {pan: param(0), connect() {}, disconnect() {}}),
        createBufferSource: () => ({buffer: null, loop: false, connect() {}, disconnect() {}, start() {}, stop() {}}),
    };
    const richPlayer = new AmbientPlayer({
        createContext: () => richCtx,
        fetchAudio: async () => ({ok: true, arrayBuffer: async () => new ArrayBuffer(4)}),
    });
    await richPlayer.play('stream');
    richPlayer.setSpatial(-0.65, 1, 0.1);
    assert.equal(pannerNode.pan.value, -0.65);
    assert.equal(filterNode.type, 'lowpass');
    assert.equal(filterNode.frequency.value, 1400);
    richPlayer.dispose();

    // 无 createBiquadFilter/createStereoPanner 时（如精简 mock）仍不抛错
    const basic = fixture();
    await basic.player.play('stream');
    basic.player.setSpatial(0.4, 0.5);
    assert.equal(basic.player.pan, 0.4);
    assert.equal(basic.player.depth, 0.5);
    basic.player.dispose();
});

test('attachMixer 空间音效开关、声像滑块、重置与可视化状态持久化及收藏恢复', async () => {
    const {attachMixer} = await import('../lib/ambient-mixer.mjs');
    const savedGlobals = {
        Option: globalThis.Option,
        window: globalThis.window,
        document: globalThis.document,
        localStorage: globalThis.localStorage,
        fetch: globalThis.fetch,
    };
    const storage = new Map();
    const localStore = {
        getItem: k => storage.has(k) ? storage.get(k) : null,
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: k => storage.delete(k),
    };
    const makeNode = (extras = {}) => ({
        value: '', checked: false, hidden: false, disabled: false, textContent: '',
        dataset: {}, attrs: {}, events: {}, children: [], style: {}, options: [],
        add(opt) { this.options.push(opt); },
        addEventListener(k, fn) { this.events[k] = fn; },
        setAttribute(k, v) { this.attrs[k] = v; },
        append(...x) { this.children.push(...x); },
        replaceChildren(...x) { this.children = [...x]; },
        focus() {},
        ...extras,
    });
    const hostEls = new Map([
        ['[data-drift]', makeNode({checked: false})],
        ['[data-alpha]', makeNode({checked: false})],
        ['[data-focus-arc]', makeNode({checked: false})],
        ['[data-arc-note]', makeNode()],
        ['[data-weather]', makeNode({checked: false})],
        ['[data-weather-note]', makeNode()],
        ['[data-weather-bar]', makeNode({hidden: true})],
        ['[data-weather-stage]', makeNode()],
        ['[data-weather-fill]', makeNode()],
        ['[data-weather-fast]', makeNode()],
        ['[data-weather-next]', makeNode()],
        ['[data-landscape-sub]', makeNode({hidden: true})],
        ['[data-recommend-note]', makeNode()],
        ['[data-spatial]', makeNode({checked: false})],
        ['[data-visual]', makeNode({checked: true})],
        ['[data-spatial-panel]', makeNode({hidden: true})],
        ['[data-spatial-reset]', makeNode()],
        ['[role=status]', makeNode()],
        ['[data-mix-play]', makeNode()],
        ['[data-main-title]', makeNode()],
        ['[data-favorites]', makeNode()],
        ['[data-mix-name]', makeNode()],
        ['[data-save-mix]', makeNode()],
    ]);
    const trackRows = [0, 1].map(() => {
        const select = makeNode();
        const level = makeNode({value: '40'});
        const readout = makeNode();
        return {
            querySelector(sel) {
                if (sel === 'select') return select;
                if (sel === 'input') return level;
                if (sel === '[data-level]') return readout;
                return null;
            },
        };
    });
    const spatialRows = [0, 1].map(() => {
        const pan = makeNode({value: '0'});
        const panLabel = makeNode();
        const depth = makeNode({value: '35'});
        const depthLabel = makeNode();
        return {
            pan, panLabel, depth, depthLabel,
            querySelector(sel) {
                if (sel === '[data-pan]') return pan;
                if (sel === '[data-pan-label]') return panLabel;
                if (sel === '[data-depth]') return depth;
                if (sel === '[data-depth-label]') return depthLabel;
                return null;
            },
        };
    });
    const host = {
        isConnected: true,
        dataset: {},
        querySelector: sel => hostEls.get(sel) || null,
        querySelectorAll(sel) {
            if (sel === '.mix-track') return trackRows;
            if (sel === '[data-spatial-track]') return spatialRows;
            return [];
        },
    };
    const param = (v = 0) => ({value: v, setValueAtTime(x) { this.value = x; }, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime(x) { this.value = x; }});
    const ctx = {
        currentTime: 0, state: 'running', sampleRate: 32000, destination: {},
        resume: () => Promise.resolve(),
        decodeAudioData: () => Promise.resolve({duration: 46}),
        createBiquadFilter: () => ({type: '', Q: param(0), frequency: param(20000), connect() {}, disconnect() {}}),
        createStereoPanner: () => ({pan: param(0), connect() {}, disconnect() {}}),
        createGain: () => ({gain: param(1), connect() {}, disconnect() {}}),
        createBufferSource: () => ({buffer: null, loop: false, connect() {}, disconnect() {}, start() {}, stop() {}}),
    };
    const fakeClient = {
        auth: {
            onAuthStateChange: () => ({data: {subscription: {unsubscribe() {}}}}),
            getSession: async () => ({data: {session: {user: {id: 'u-spatial'}}}}),
        },
    };
    const mockAnon = 'test-anon-key-0123456789abcdef';
    const fakeWindow = {
        location: {origin: 'https://test.local'},
        addEventListener() {},
        matchMedia: () => ({matches: false}),
        LANMAO_MEMO_CONFIG: {url: 'https://test.supabase.co', anonKey: mockAnon},
        __lanmaoSupabaseHost: {url: 'https://test.supabase.co', anonKey: mockAnon, client: fakeClient},
    };
    fakeWindow.top = fakeWindow;

    let mixer;
    try {
        resetClient();
        globalThis.Option = function(text, value) { return {text, value, disabled: false}; };
        globalThis.window = fakeWindow;
        globalThis.document = {getElementById: () => null, createElement: tag => makeNode({tag})};
        globalThis.localStorage = localStore;
        globalThis.fetch = async () => ({ok: true, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(8)});

        const main = new AmbientPlayer({createContext: () => ctx, onState: () => mixer?.sync()});
        const c1 = new AmbientPlayer({createContext: () => ctx});
        const c2 = new AmbientPlayer({createContext: () => ctx});
        mixer = attachMixer(host, main, id => main.play(id), [c1, c2]);
        await tick();

        mixer.applyScene('campfire', true);
        await tick();
        assert.equal(mixer.getSnapshot().spatial, false);
        assert.equal(hostEls.get('[data-spatial-panel]').hidden, true);
        assert.equal(c1.pan, 0);

        // 开启空间音效后，套用场景默认方位，主音保持中心偏近，伴奏产生声像与远近过滤
        mixer.setOptions({spatial: true, visual: false});
        await tick();
        assert.equal(hostEls.get('[data-spatial-panel]').hidden, false);
        assert.equal(mixer.getSnapshot().spatial, true);
        assert.equal(mixer.getSnapshot().visual, false);
        assert.equal(main.pan, 0);
        const campfireDefault = defaultSpatialForScene('campfire');
        assert.equal(c1.pan, campfireDefault[0].pan);
        assert.equal(c2.pan, campfireDefault[1].pan);
        assert.equal(spatialRows[0].panLabel.textContent, formatPanLabel(campfireDefault[0].pan));

        // 拖动声像滑块，随后点击恢复默认方位
        spatialRows[0].pan.value = '-80';
        spatialRows[0].pan.events.input();
        assert.equal(c1.pan, -0.8);
        assert.equal(spatialRows[0].panLabel.textContent, '偏左 80%');

        hostEls.get('[data-spatial-reset]').events.click();
        assert.equal(c1.pan, campfireDefault[0].pan);

        // 收藏保留 spatial/visual/spatialTracks，关闭后点击收藏可恢复
        hostEls.get('[data-mix-name]').value = '立体篝火';
        hostEls.get('[data-save-mix]').events.click();
        const saved = JSON.parse(storage.get('lanmao_mix_favorites_v1:user:u-spatial'));
        assert.equal(saved[0].spatial, true);
        assert.equal(saved[0].visual, false);

        mixer.setOptions({spatial: false, visual: true});
        assert.equal(c1.pan, 0);
        hostEls.get('[data-favorites]').children[0].children[0].events.click();
        await tick();
        assert.equal(mixer.getSnapshot().spatial, true);
        assert.equal(mixer.getSnapshot().visual, false);
    } finally {
        mixer?.dispose();
        resetClient();
        Object.assign(globalThis, savedGlobals);
        delete globalThis.Option;
    }
});

test('lib/ambient-visual.mjs 解析全场景可视化主题并尊重减弱动画与隐藏标签页节能停绘', () => {
    assert.equal(resolveVisualTheme({state: 'paused', id: 'campfire', mix: {visual: true}}).active, false);
    assert.equal(resolveVisualTheme({state: 'playing', id: 'campfire', mix: {visual: false}}).active, false);
    assert.equal(resolveVisualTheme({state: 'playing', id: 'campfire', mix: {visual: true}}).kind, 'fire');
    assert.equal(resolveVisualTheme({state: 'playing', id: 'rain-heavy', mix: {tracks: [{id: 'campfire', level: 50}]}}).embers, true);
    assert.equal(resolveVisualTheme({state: 'playing', id: 'waves', mix: {}}).kind, 'waves');
    assert.equal(resolveVisualTheme({state: 'playing', id: 'forest', mix: {}}).kind, 'forest');
    assert.equal(resolveVisualTheme({state: 'playing', id: 'wooden-fish', mix: {}}).kind, 'zen');
    assert.equal(resolveVisualTheme({state: 'playing', id: 'pink-noise', mix: {}}).kind, 'calm');
    const lightStage = resolveVisualTheme({state: 'playing', id: 'stream', mix: {weatherStage: '林间过雨 · 林间细雨'}});
    const heavyTrain = resolveVisualTheme({state: 'playing', id: 'night-train', mix: {weatherStage: '过云雨势 · 大雨如注'}});
    assert.equal(lightStage.kind, 'rain');
    assert.equal(lightStage.intensity, 0.36);
    assert.equal(heavyTrain.kind, 'train-rain');
    assert.equal(heavyTrain.intensity, 0.92);

    // attachAmbientVisual：正常标签页激活 rAF，隐藏标签页/非活跃原生标签自动停绘，恢复可见后重开，稳态不重复测尺寸，减弱动画只画一帧
    let draws = 0;
    let clears = 0;
    let widthReads = 0;
    const rafQueue = new Map();
    let rafSeq = 0;
    const docListeners = {};
    const winListeners = {};
    const fakeDoc = {
        hidden: false,
        documentElement: {dataset: {shellPaneActive: '1'}},
        addEventListener(k, fn) { docListeners[k] = fn; },
        removeEventListener(k) { delete docListeners[k]; },
    };
    let reduced = false;
    const fakeWin = {
        devicePixelRatio: 1,
        matchMedia: () => ({matches: reduced}),
        addEventListener(k, fn) { winListeners[k] = fn; },
        removeEventListener(k) { delete winListeners[k]; },
        requestAnimationFrame(fn) { const id = ++rafSeq; rafQueue.set(id, fn); return id; },
        cancelAnimationFrame(id) { rafQueue.delete(id); },
    };
    const fakeCtx = {
        clearRect() { clears++; },
        beginPath() {}, moveTo() {}, lineTo() {}, stroke() { draws++; },
        arc() {}, fill() { draws++; }, ellipse() {}, setTransform() {},
    };
    const fakeCanvas = {
        width: 300,
        height: 110,
        get clientWidth() { widthReads++; return 300; },
        get clientHeight() { return 110; },
        getContext: () => fakeCtx,
    };
    const ctrl = attachAmbientVisual(fakeCanvas, {win: fakeWin, doc: fakeDoc});
    ctrl.update({state: 'playing', id: 'rain-medium', mix: {visual: true}});
    assert.equal(ctrl.isRunning(), true);
    assert.ok(draws > 0);
    const readsAfterInit = widthReads;
    const [firstRafFn] = rafQueue.values();
    firstRafFn(1000);
    assert.equal(widthReads, readsAfterInit, '稳态逐帧重绘不得重复读取 canvas.clientWidth 触发回流');

    fakeDoc.documentElement.dataset.shellPaneActive = '0';
    winListeners['lanmao-pane-visibility']();
    assert.equal(ctrl.isRunning(), false);

    fakeDoc.documentElement.dataset.shellPaneActive = '1';
    winListeners['lanmao-pane-visibility']();
    assert.equal(ctrl.isRunning(), true);

    fakeDoc.hidden = true;
    docListeners.visibilitychange();
    assert.equal(ctrl.isRunning(), false);

    fakeDoc.hidden = false;
    docListeners.visibilitychange();
    assert.equal(ctrl.isRunning(), true);

    reduced = true;
    ctrl.update({state: 'playing', id: 'campfire', mix: {visual: true}});
    assert.equal(ctrl.isRunning(), false);
    const readsBeforeResize = widthReads;
    winListeners.resize();
    assert.ok(widthReads > readsBeforeResize, '窗口尺寸变化后应重测画布尺寸');

    ctrl.update({state: 'paused', id: 'campfire', mix: {visual: true}});
    assert.ok(clears > 0);
    ctrl.destroy();
    assert.equal(docListeners.visibilitychange, undefined);
    assert.equal(winListeners['lanmao-pane-visibility'], undefined);
    assert.equal(winListeners.resize, undefined);
});

test('ambient-favorites-sync 合并规则：时间戳优先、90 天墓碑传播删除、50 条上限与缺表/离线回退', async () => {
    const syncMod = await import('../lib/ambient-favorites-sync.mjs');
    const DAY = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;

    const merged = syncMod.mergeFavoriteRecords(
        [
            {
                name: '晨读雨',
                main: 'rain-light',
                tracks: [{id: 'campfire', level: 20}, {id: '', level: 0}],
                updatedAt: now - 5000,
            },
            {
                name: '旧书架已删',
                main: 'rain-light',
                tracks: [{id: '', level: 0}, {id: '', level: 0}],
                updatedAt: now - 1000,
                deletedAt: now - 1000,
            },
            {
                name: '过期墓碑',
                main: 'rain-light',
                tracks: [{id: '', level: 0}, {id: '', level: 0}],
                updatedAt: now - 95 * DAY,
                deletedAt: now - 95 * DAY,
            },
            {
                name: '仅本地收藏',
                main: 'waves',
                weather: true,
                tracks: [{id: 'forest', level: 30}, {id: '', level: 0}],
                updatedAt: 0,
            },
        ],
        [
            {
                name: '晨读雨',
                main: 'rain-heavy',
                weather: true,
                tracks: [{id: 'campfire', level: 45}, {id: 'forest', level: 15}],
                updatedAt: now - 2000,
            },
            {
                name: '旧书架已删',
                main: 'soft-fan',
                tracks: [{id: 'study-piano', level: 35}, {id: '', level: 0}],
                updatedAt: now - 4000,
            },
            {
                name: '远端新增',
                main: 'campfire',
                spatial: true,
                spatialTracks: [{pan: -0.4, depth: 0.2}, {pan: 0.5, depth: 0.6}],
                tracks: [{id: 'warm-guitar', level: 40}, {id: '', level: 0}],
                updatedAt: now - 3000,
            },
        ],
        {now}
    );

    assert.deepEqual(merged.active.map((x) => x.name), ['晨读雨', '仅本地收藏', '远端新增']);
    assert.equal(merged.active[0].main, 'rain-heavy');
    assert.equal(merged.active[0].weather, true);
    assert.equal(merged.active[2].spatial, true);
    assert.equal(merged.records.some((x) => x.name === '过期墓碑'), false);
    assert.deepEqual(merged.toPush.map((x) => x.name), ['仅本地收藏', '旧书架已删']);

    // 同一毫秒冲突时删除墓碑优先；保存同名更新时间可复活
    const tie = syncMod.mergeFavoriteRecords(
        [{name: '同刻冲突', main: 'rain-light', tracks: [{id: '', level: 0}, {id: '', level: 0}], updatedAt: 5000}],
        [{name: '同刻冲突', main: 'rain-light', tracks: [{id: '', level: 0}, {id: '', level: 0}], updatedAt: 5000, deletedAt: 5000}],
        {now}
    );
    assert.equal(tie.active.length, 0);
    const resurrected = syncMod.mergeFavoriteRecords(
        tie.records,
        [{name: '同刻冲突', main: 'stream', tracks: [{id: 'forest', level: 40}, {id: '', level: 0}], updatedAt: 6000}],
        {now}
    );
    assert.equal(resurrected.active.length, 1);
    assert.equal(resurrected.active[0].main, 'stream');

    // 超出 50 个活跃收藏按更新时间保留最新 50 个
    const many = Array.from({length: 55}, (_, i) => ({
        name: `mix-${i}`,
        main: 'rain-light',
        tracks: [{id: '', level: 0}, {id: '', level: 0}],
        updatedAt: 1000 + i,
    }));
    const capped = syncMod.mergeFavoriteRecords(many, [], {now});
    assert.equal(capped.active.length, 50);
    assert.equal(capped.active.some((x) => x.name === 'mix-0'), false);
    assert.equal(capped.active.some((x) => x.name === 'mix-54'), true);

    // 缺表（PGRST205 / 42P01）与离线错误回退
    let mode = 'schema-missing';
    const upsertedBatches = [];
    const syncSvc = syncMod.createAmbientFavoritesSync({
        now: () => now,
        getClient: () => ({
            from(table) {
                assert.equal(table, 'user_ambient_favorites');
                return {
                    select() {
                        return {
                            async eq() {
                                if (mode === 'schema-missing') return {data: null, error: {code: 'PGRST205', message: 'Could not find table user_ambient_favorites'}};
                                if (mode === 'offline') throw new Error('network down');
                                return {
                                    data: [{
                                        name: '云端方案',
                                        config: {main: 'night-train', weather: true, tracks: [{id: 'rain-light', level: 30}, {id: '', level: 0}]},
                                        updated_at: new Date(now - 500).toISOString(),
                                        deleted_at: null,
                                    }],
                                    error: null,
                                };
                            },
                        };
                    },
                    async upsert(rows) {
                        upsertedBatches.push(rows);
                        return {error: null};
                    },
                };
            },
        }),
    });

    const resMissing = await syncSvc.sync({
        userId: 'u-1',
        localRecords: [{name: '本机保留', main: 'rain-light', tracks: [{id: '', level: 0}, {id: '', level: 0}], updatedAt: 1000}],
    });
    assert.equal(resMissing.status, 'schema-missing');
    assert.deepEqual(resMissing.active.map((x) => x.name), ['本机保留']);

    mode = 'offline';
    const resOffline = await syncSvc.sync({userId: 'u-1', localRecords: resMissing.records});
    assert.equal(resOffline.status, 'offline');
    assert.deepEqual(resOffline.active.map((x) => x.name), ['本机保留']);

    mode = 'ok';
    const resOk = await syncSvc.sync({userId: 'u-1', localRecords: resOffline.records});
    assert.equal(resOk.status, 'synced');
    assert.equal(resOk.pushed, 1);
    assert.equal(resOk.pulled, 1);
    assert.deepEqual(resOk.active.map((x) => x.name), ['本机保留', '云端方案']);
    assert.equal(upsertedBatches[0][0].user_id, 'u-1');
});

test('attachMixer 集成云同步：登录后拉取、保存推送、删除墓碑分离存储与跨端生效', async () => {
    const savedGlobals = {
        window: globalThis.window,
        document: globalThis.document,
        localStorage: globalThis.localStorage,
        fetch: globalThis.fetch,
    };
    const storage = new Map();
    const localStore = {
        getItem: k => storage.has(k) ? storage.get(k) : null,
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: k => storage.delete(k),
    };
    const makeNode = (extras = {}) => ({
        value: '', checked: false, hidden: false, disabled: false, textContent: '',
        dataset: {}, attrs: {}, events: {}, children: [], style: {}, options: [],
        add(opt) { this.options.push(opt); },
        addEventListener(k, fn) { this.events[k] = fn; },
        removeEventListener(k) { delete this.events[k]; },
        setAttribute(k, v) { this.attrs[k] = v; },
        append(...x) { this.children.push(...x); },
        replaceChildren(...x) { this.children = [...x]; },
        focus() {},
        ...extras,
    });
    const hostEls = new Map([
        ['[data-drift]', makeNode({checked: true})],
        ['[data-alpha]', makeNode({checked: false})],
        ['[data-focus-arc]', makeNode({checked: false})],
        ['[data-arc-note]', makeNode()],
        ['[data-weather]', makeNode({checked: false})],
        ['[data-weather-note]', makeNode()],
        ['[data-weather-bar]', makeNode({hidden: true})],
        ['[data-weather-stage]', makeNode()],
        ['[data-weather-fill]', makeNode()],
        ['[data-weather-fast]', makeNode()],
        ['[data-weather-next]', makeNode()],
        ['[data-landscape-sub]', makeNode({hidden: true})],
        ['[role=status]', makeNode()],
        ['[data-mix-play]', makeNode()],
        ['[data-main-title]', makeNode()],
        ['[data-favorites]', makeNode()],
        ['[data-favorites-sync-bar]', makeNode({hidden: true})],
        ['[data-favorites-sync-status]', makeNode()],
        ['[data-favorites-sync]', makeNode()],
        ['[data-mix-name]', makeNode()],
        ['[data-save-mix]', makeNode()],
    ]);
    const trackRows = [0, 1].map(() => {
        const select = makeNode();
        const level = makeNode({value: '40'});
        const readout = makeNode();
        return {
            querySelector(sel) {
                if (sel === 'select') return select;
                if (sel === 'input') return level;
                if (sel === '[data-level]') return readout;
                return null;
            },
        };
    });
    const host = {
        isConnected: true,
        dataset: {},
        querySelector: sel => hostEls.get(sel) || null,
        querySelectorAll: sel => sel === '.mix-track' ? trackRows : [],
    };
    const param = () => ({value: 0, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime(v) { this.value = v; }});
    const ctx = {
        currentTime: 0, state: 'running', sampleRate: 32000, destination: {},
        resume: () => Promise.resolve(),
        decodeAudioData: () => Promise.resolve({duration: 46}),
        createBuffer: (_ch, len) => ({getChannelData: () => new Float32Array(len)}),
        createBiquadFilter: () => ({type: '', Q: {value: 0}, frequency: param(), connect() {}, disconnect() {}}),
        createOscillator: () => ({frequency: {value: 0}, connect() {}, disconnect() {}, start() {}, stop() {}}),
        createChannelMerger: () => ({connect() {}, disconnect() {}}),
        createGain: () => ({gain: param(), connect() {}, disconnect() {}}),
        createBufferSource: () => ({buffer: null, loop: false, connect() {}, disconnect() {}, start() {}, stop() {}}),
    };

    const cloudRows = new Map([
        ['u-sync:云端方案', {
            user_id: 'u-sync',
            name: '云端方案',
            config: {
                main: 'night-train',
                alpha: false,
                drift: true,
                focusArc: true,
                weather: true,
                spatial: false,
                tracks: [{id: 'rain-light', level: 40}, {id: 'soft-violin', level: 25}],
            },
            updated_at: new Date(Date.now() - 10000).toISOString(),
            deleted_at: null,
        }],
    ]);
    let selectDelayResolve = null;
    const fakeClient = {
        auth: {
            onAuthStateChange: () => ({data: {subscription: {unsubscribe() {}}}}),
            getSession: async () => ({data: {session: {user: {id: 'u-sync'}}}}),
        },
        from(table) {
            assert.equal(table, 'user_ambient_favorites');
            return {
                select() {
                    return {
                        async eq(_col, uid) {
                            const snapshot = [...cloudRows.values()].filter((r) => r.user_id === uid);
                            if (selectDelayResolve) {
                                await new Promise((r) => { selectDelayResolve(r); });
                            }
                            return {
                                data: snapshot,
                                error: null,
                            };
                        },
                    };
                },
                async upsert(rows) {
                    const list = Array.isArray(rows) ? rows : [rows];
                    for (const r of list) {
                        cloudRows.set(`${r.user_id}:${r.name}`, r);
                    }
                    return {error: null};
                },
            };
        },
    };
    const mockAnon = 'test-anon-key-0123456789abcdef';
    const fakeWindow = {
        location: {origin: 'https://test.local'},
        addEventListener() {},
        LANMAO_MEMO_CONFIG: {url: 'https://test.supabase.co', anonKey: mockAnon},
        __lanmaoSupabaseHost: {url: 'https://test.supabase.co', anonKey: mockAnon, client: fakeClient},
    };
    fakeWindow.top = fakeWindow;

    let mixer;
    try {
        resetClient();
        globalThis.Option = function(text, value) { return {text, value, disabled: false}; };
        globalThis.window = fakeWindow;
        globalThis.document = {
            getElementById: () => null,
            createElement: tag => makeNode({tag}),
        };
        globalThis.localStorage = localStore;
        globalThis.fetch = async () => ({ok: true, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(8)});

        const main = new AmbientPlayer({createContext: () => ctx, onState: () => mixer?.sync()});
        const c1 = new AmbientPlayer({createContext: () => ctx});
        const c2 = new AmbientPlayer({createContext: () => ctx});
        mixer = attachMixer(host, main, id => main.play(id), [c1, c2]);
        await tick();
        await tick();

        const activeKey = 'lanmao_mix_favorites_v1:user:u-sync';
        const storedAfterPull = JSON.parse(storage.get(activeKey));
        assert.deepEqual(storedAfterPull.map((x) => x.name), ['云端方案']);
        assert.equal(hostEls.get('[data-favorites-sync-bar]').hidden, false);
        assert.equal(hostEls.get('[data-favorites-sync-status]').textContent, '云端收藏已同步');

        // 本机保存新收藏：同时写入 activeKey 并推上云端
        hostEls.get('[data-mix-name]').value = '夜航';
        hostEls.get('[data-save-mix]').events.click();
        await tick();
        const storedAfterSave = JSON.parse(storage.get(activeKey));
        assert.deepEqual(storedAfterSave.map((x) => x.name), ['云端方案', '夜航']);
        assert.ok(cloudRows.has('u-sync:夜航'));
        assert.equal(cloudRows.get('u-sync:夜航').deleted_at, null);

        // 点击移除：从活跃收藏键清除，墓碑独立存放在 :tombstones 键，并向云端写入 deleted_at
        const firstRow = hostEls.get('[data-favorites]').children[0];
        firstRow.children[1].events.click();
        await tick();
        const storedAfterDelete = JSON.parse(storage.get(activeKey));
        assert.deepEqual(storedAfterDelete.map((x) => x.name), ['夜航']);
        const tombstones = JSON.parse(storage.get(activeKey + ':tombstones'));
        assert.equal(tombstones.length, 1);
        assert.equal(tombstones[0].name, '云端方案');
        assert.ok(tombstones[0].deletedAt > 0);
        assert.ok(cloudRows.get('u-sync:云端方案').deleted_at, '云端记录应写入 deleted_at 墓碑');

        // 并发写入保护：异步拉取在途时本机新建「晚风」，拉取回落不能覆盖掉「晚风」
        let finishSlowSelect;
        selectDelayResolve = (r) => { finishSlowSelect = r; };
        const slowSync = mixer.syncFavorites();
        await new Promise((r) => setTimeout(r, 5));
        hostEls.get('[data-mix-name]').value = '晚风';
        hostEls.get('[data-save-mix]').events.click();
        finishSlowSelect();
        await slowSync;
        await tick();
        const afterRace = JSON.parse(storage.get(activeKey));
        assert.ok(afterRace.some((x) => x.name === '晚风'), '异步同步回落不得丢失在途新保存的收藏');

        // 第二设备清空本机缓存后调用 syncFavorites，只保留有效收藏，不复活已删除的「云端方案」
        selectDelayResolve = null;
        storage.delete(activeKey);
        storage.delete(activeKey + ':tombstones');
        const resynced = await mixer.syncFavorites();
        assert.equal(resynced.status, 'synced');
        assert.deepEqual(JSON.parse(storage.get(activeKey)).map((x) => x.name), ['夜航', '晚风']);
    } finally {
        mixer?.dispose();
        resetClient();
        Object.assign(globalThis, savedGlobals);
        delete globalThis.Option;
    }
});

test('AmbientPlayer 在全部共享轨暂停淡出完成后自动挂起 idle AudioContext', async () => {
    const param = () => ({value: 1, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime(v) { this.value = v; }});
    const tasks = new Map();
    let taskSeq = 0;
    let suspends = 0;
    const sharedCtx = {
        currentTime: 0,
        state: 'running',
        destination: {},
        resume() { this.state = 'running'; return Promise.resolve(); },
        suspend() { suspends++; this.state = 'suspended'; return Promise.resolve(); },
        decodeAudioData: () => Promise.resolve({duration: 46}),
        createGain: () => ({gain: param(), connect() {}, disconnect() {}}),
        createBufferSource: () => ({connect() {}, disconnect() {}, start() {}, stop() {}}),
    };
    const mkPlayer = () => new AmbientPlayer({
        createContext: () => sharedCtx,
        schedule: fn => { const id = ++taskSeq; tasks.set(id, fn); return id; },
        cancel: id => tasks.delete(id),
        fetchAudio: async () => ({ok: true, arrayBuffer: async () => new ArrayBuffer(4)}),
    });

    const p1 = mkPlayer();
    const p2 = mkPlayer();
    await p1.play('stream');
    await p2.play('forest');

    p1.pause();
    assert.equal(suspends, 0, 'p1 淡出未结束时不得挂起共享 AudioContext');
    for (const [id, fn] of [...tasks]) { tasks.delete(id); fn(); }
    assert.equal(suspends, 0, 'p2 仍在播放时不得因 p1 暂停而挂起共享 AudioContext');

    p2.pause();
    for (const [id, fn] of [...tasks]) { tasks.delete(id); fn(); }
    assert.equal(suspends, 1, '全部声轨暂停且淡出结束后应挂起 AudioContext 释放音频硬件功耗');
    assert.equal(sharedCtx.state, 'suspended');
});
