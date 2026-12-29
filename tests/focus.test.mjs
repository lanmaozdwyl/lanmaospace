import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {MODES,freshFocus,readFocus,reconcileFocus,changeFocus,dayAt} from '../lib/focus.mjs';
const now=new Date(2026,10,3,12,0,0).getTime();
test('通知暂停只对原计时生效，重复、迟到和已换阶段的操作都不能启动或中断新一轮',()=>{
    const plan={topic:'读书',mode:'read',minutes:25};
    for(const start of ['toggle',{type:'start-plan',plan}]){
        const running=changeFocus(freshFocus(now),start,now).state;
        const pause={type:'pause',endTime:running.endTime};
        const paused=changeFocus(running,pause,now+1000).state;
        assert.equal(paused.isRunning,false);
        assert.equal(paused.remainingSeconds,running.remainingSeconds-1);
        assert.deepEqual(changeFocus(paused,pause,now+2000).state,paused);
        const resumed=changeFocus(paused,'toggle',now+3000).state;
        assert.equal(changeFocus(resumed,pause,now+4000).state.isRunning,true);
        const ended=changeFocus(running,pause,running.endTime);
        assert.equal(ended.completed,true);
        assert.equal(ended.state.isRunning,false);
        assert.equal(ended.state.remainingSeconds,0);
        assert.deepEqual(changeFocus(ended.state,pause,running.endTime+1000).state,ended.state);
        const next=changeFocus(ended.state,'next',running.endTime+2000).state;
        assert.equal(changeFocus(next,pause,running.endTime+3000).state.endTime,next.endTime);
    }
});
test('通知暂停会先把已专注秒数计入每日统计，随后 reset 不丢失且重复或过期暂停不重复计入',()=>{
    const today=dayAt(now);
    const plan={topic:'读书',mode:'read',minutes:25};
    for(const [start,elapsedSec] of [['toggle',75],[{type:'start-plan',plan},60]]){
        const running=changeFocus(freshFocus(now),start,now).state;
        const pause={type:'pause',endTime:running.endTime};
        const paused=changeFocus(running,pause,now+elapsedSec*1000).state;
        assert.equal(paused.isRunning,false);
        assert.equal(paused.endTime,0);
        assert.equal(paused.daily[today],elapsedSec);
        assert.equal(paused.phaseElapsed,elapsedSec);
        // 重复暂停不重复计入
        const pausedAgain=changeFocus(paused,pause,now+(elapsedSec+10)*1000).state;
        assert.equal(pausedAgain.daily[today],elapsedSec);
        // reset 清零阶段进度，但保留已计入的每日专注时长
        const afterReset=changeFocus(pausedAgain,'reset',now+(elapsedSec+20)*1000).state;
        assert.equal(afterReset.daily[today],elapsedSec);
        assert.equal(afterReset.phaseElapsed,0);
        // 新开一轮后，旧通知的过期 endTime 不得暂停或重复计入
        const restarted=changeFocus(afterReset,'toggle',now+(elapsedSec+30)*1000).state;
        assert.equal(restarted.isRunning,true);
        const stale=changeFocus(restarted,pause,now+(elapsedSec+50)*1000).state;
        assert.equal(stale.isRunning,true);
        assert.equal(stale.daily[today],elapsedSec);
    }
});
test('专注阅读接续已有截止时间和暂停进度，空闲时才开新一轮',()=>{
    const first=changeFocus(freshFocus(now),'read',now).state;
    assert.equal(first.endTime,now+1500000);
    assert.equal(changeFocus(first,'read',now+3000).state.endTime,first.endTime);
    const paused=changeFocus(first,'toggle',now+60000).state;
    const resumed=changeFocus(paused,'read',now+120000).state;
    assert.equal(resumed.remainingSeconds,1440);
    assert.equal(resumed.endTime,now+120000+1440000);
});
test('倒计时按真实经过时间恢复，暂停不丢失后台经过时间',()=>{const s=changeFocus(freshFocus(now),'toggle',now).state;const paused=changeFocus(s,'toggle',now+12500).state;assert.equal(paused.remainingSeconds,1488);assert.equal(paused.isRunning,false);assert.equal(paused.endTime,0);});
test('同一轮完成只累计一次',()=>{const s=changeFocus(freshFocus(now),'toggle',now).state;const first=reconcileFocus(s,now+1500000);assert(first.completed);assert.equal(first.state.completedCount,1);assert.equal(first.state.totalMinutes,25);const again=reconcileFocus(first.state,now+1600000);assert.equal(again.completed,false);assert.equal(again.state.completedCount,1);});
test('跨午夜重置今日次数，保留累计时长',()=>{const before=new Date(2026,10,3,23,59,59).getTime();const s={...freshFocus(before),completedCount:2,totalMinutes:50,isRunning:true,endTime:before+2000};const {state}=reconcileFocus(s,before+3000);assert.equal(state.date,'2026-11-04');assert.equal(state.completedCount,1);assert.equal(state.totalMinutes,75);});
test('隔天打开不会把昨日已结束计时计为今天完成',()=>{const s=changeFocus(freshFocus(now),'toggle',now).state;const {state}=reconcileFocus(s,now+86400000);assert.equal(state.completedCount,0);assert.equal(state.totalMinutes,25);assert.equal(reconcileFocus(state,now+86401000).state.totalMinutes,25);});
test('休息完成不增加专注统计，切换模式停止旧计时',()=>{const s=changeFocus(freshFocus(now),'short-break',now).state;const running=changeFocus(s,'toggle',now).state;assert.equal(reconcileFocus(running,now+300000).state.completedCount,0);const next=changeFocus(running,'long-break',now+1000).state;assert.equal(next.isRunning,false);assert.equal(next.remainingSeconds,900);});
test('损坏或不可信本地数据不能变成 HTML 或无穷计时',()=>{assert.deepEqual(readFocus('{bad',now),freshFocus(now));const s=readFocus(JSON.stringify({mode:'constructor',completedCount:'<img>',totalMinutes:-5,remainingSeconds:1e100,endTime:now+9e12,isRunning:true}),now);assert.equal(s.mode,'focus');assert.equal(s.completedCount,0);assert.equal(s.totalMinutes,0);assert.equal(s.remainingSeconds,1500);assert.equal(s.isRunning,false);});
test('重置和提示音设置不重置已有专注统计',()=>{const s={...freshFocus(now),completedCount:4,totalMinutes:100};const next=changeFocus(changeFocus(s,'reset',now).state,'sound',now).state;assert.equal(next.completedCount,4);assert.equal(next.totalMinutes,100);assert.equal(next.sound,false);});
test('专注完成计入当天每日统计，休息不计入',()=>{const s=changeFocus(freshFocus(now),'toggle',now).state;const {state:done}=reconcileFocus(s,now+1500000);assert.equal(done.daily[dayAt(now+1500000)],1500);const brk=changeFocus(done,'short-break',now+1500001).state;const run=changeFocus(brk,'toggle',now+1500001).state;const end=changeFocus(run,'tick',now+1800001).state;assert.deepEqual(end.daily,{[dayAt(now)]:1500});});
test('暂停与放弃按实际专注秒数累计且不重复计',()=>{const t0=now;let s=changeFocus(freshFocus(t0),'toggle',t0).state;s=changeFocus(s,'toggle',t0+60000).state;assert.equal(s.daily[dayAt(t0)],60);assert.equal(s.phaseElapsed,60);s=changeFocus(s,'read',t0+90000).state;s=changeFocus(s,'toggle',t0+120000).state;assert.equal(s.daily[dayAt(t0)],90);assert.equal(s.phaseElapsed,90);s=changeFocus(s,'reset',t0+130000).state;assert.equal(s.daily[dayAt(t0)],90);assert.equal(s.phaseElapsed,0);s=changeFocus(s,'toggle',t0+140000).state;const done=changeFocus(s,'tick',t0+1640000).state;assert.equal(done.daily[dayAt(t0)],1590);});
test('专注跨午夜时拆分归属到两天',()=>{const night=new Date(2026,11,31,23,58,0).getTime();let s=changeFocus(freshFocus(night),'toggle',night).state;const {state:done}=reconcileFocus(s,night+1500000);const d1=dayAt(night),d2=dayAt(night+1500000);assert.notEqual(d1,d2);assert.equal(done.daily[d1]+done.daily[d2],1500);assert.equal(done.daily[d1],120);assert.equal(done.daily[d2],1380);});
test('取消学习计划时，未完成阶段的已专注时间计入当天',()=>{const t0=now;const plan={topic:'读一章',mode:'read',minutes:30};let s=changeFocus(freshFocus(t0),{type:'start-plan',plan},t0).state;assert.equal(s.isRunning,true);s=changeFocus(s,'cancel-plan',t0+120000).state;assert.equal(s.daily[dayAt(t0)],120);assert.equal(s.isRunning,false);assert.equal(s.phaseElapsed,0);});
test('损坏或超限的每日数据会被清洗',()=>{const s=readFocus(JSON.stringify({daily:{'bad':1,'2026-12-01':3600,'2026-12-02':-5,'2026-12-03':'x'},phaseElapsed:-3,remainingSeconds:1500}),now);assert.deepEqual(s.daily,{'2026-12-01':3600});assert.equal(s.phaseElapsed,0);const many={};for(let i=0;i<1250;i++){const d=new Date(Date.UTC(2020,0,1+i));many[d.toISOString().slice(0,10)]=1;}const sorted=Object.keys(many).sort();const s2=readFocus(JSON.stringify({daily:many}),now);assert.equal(Object.keys(s2.daily).length,1200);assert.equal(s2.daily[sorted[0]],undefined);assert.equal(s2.daily[sorted[50]],1);});

test('已聚焦的按钮保留原生空格操作，页面空格仍可启停', async () => {
    const handlers = new Map();
    const storage = new Map();
    const key = 'lanmao_focus_v3_test';
    const on = (event, handler) => handlers.set(event, handler);
    const code = readFileSync(new URL('../focus.js', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '');
    vm.runInNewContext(code, {
        MODES, freshFocus, readFocus, reconcileFocus, changeFocus, dayAt,
        document: {getElementById: () => null, querySelectorAll: () => [], addEventListener: on},
        window: {dispatchEvent() {}, addEventListener: on}, CustomEvent: class {},
        localStorage: {getItem: name => storage.get(name) ?? null, setItem: (name, value) => storage.set(name, value)},
        navigator: {}, setInterval() {},
        getSupabase: async () => ({auth: {
            async getSession() { return {data: {session: {user: {id: 'test'}}}}; },
            onAuthStateChange() {},
        }}),
    });
    function space(overrides = {}) {
        const event = {key: ' ', code: 'Space', preventDefault() {this.defaultPrevented = true;}, ...overrides};
        handlers.get('keydown')(event);
        return Boolean(event.defaultPrevented);
    }
    assert.equal(space(), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(space({target: {closest: selectors => selectors.includes('button') ? {} : null}}), false);
    assert.equal(JSON.parse(storage.get(key)).isRunning, false);
    assert.equal(space(), true);
    assert.equal(JSON.parse(storage.get(key)).isRunning, true);
    assert.equal(space({repeat: true}), false);
    assert.equal(JSON.parse(storage.get(key)).isRunning, true);
    assert.equal(space(), true);
    assert.equal(JSON.parse(storage.get(key)).isRunning, false);
});

test('两个页面同时开始下一轮只会启动一次，已开始的计时保持运行', async () => {
    const key = 'lanmao_focus_v3_test';
    const storage = new Map([[key, JSON.stringify({...freshFocus(now), completedCount: 4, remainingSeconds: 0})]]);
    const code = readFileSync(new URL('../focus.js', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '');
    let queue = Promise.resolve();
    const locks = {request(name, work) {
        assert.equal(name, key);
        const task = queue.then(work);
        queue = task.catch(() => {});
        return task;
    }};
    function loadTab() {
        const context = vm.createContext({
            MODES, freshFocus, readFocus, reconcileFocus, changeFocus, dayAt,
            Date: {now: () => now},
            document: {getElementById: () => null, querySelectorAll: () => [], addEventListener() {}},
            window: {dispatchEvent() {}, addEventListener() {}}, CustomEvent: class {},
            localStorage: {getItem: name => storage.get(name), setItem: (name, value) => storage.set(name, value)},
            navigator: {locks}, setInterval() {},
            getSupabase: async () => ({auth: {
                async getSession() { return {data: {session: {user: {id: 'test'}}}}; },
                onAuthStateChange() {},
            }}),
        });
        vm.runInContext(code, context);
        return context;
    }
    const home = loadTab();
    const study = loadTab();
    await new Promise(resolve => setImmediate(resolve));
    await Promise.all([home.advanceToNextPhase(), study.advanceToNextPhase()]);
    const current = JSON.parse(storage.get(key));
    assert.equal(current.mode, 'long-break');
    assert.equal(current.remainingSeconds, 900);
    assert.equal(current.endTime, now + 900000);
    assert.equal(current.isRunning, true);
    assert.equal(current.completedCount, 4);
});

test('学术专注钟：桌面端快捷键（Space启停/R重置/M提示音/Z禅定）与沉浸全屏禅定模式', () => {
    const focusJs = readFileSync(new URL('../focus.js', import.meta.url), 'utf8');
    const indexHtml = readFileSync(new URL('../desk.html', import.meta.url), 'utf8');
    const styleCss = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

    // 1. HTML 节点规范与辅助功能
    assert(indexHtml.includes('id="focus-zen-toggle"'), '首页专注卡片需包含禅定模式开关按钮');
    assert(indexHtml.includes('id="focus-zen-close"'), '首页专注卡片需包含退出禅定模式关闭按钮');
    assert(indexHtml.includes('focus-shortcuts-hint'), '需提供桌面快捷键操作指引提示区');
    assert(indexHtml.includes('<kbd>Space</kbd>'), '快捷键提示需标明 Space 启停');

    // 2. CSS 样式与全屏禅定覆盖
    assert(styleCss.includes('body.focus-zen-active'), '需定义全屏禅定激活类样式');
    assert(styleCss.includes('.focus-zen-close-btn'), '需定义禅定模式退出按钮样式');
    assert(styleCss.includes('.focus-shortcuts-hint'), '需定义快捷键指示区样式');

    // 3. focus.js 状态机与按键分流交互
    assert(focusJs.includes('function setZenMode('), '需包含禅定模式切换与焦点管理函数');
    assert(focusJs.includes('function isInputActive('), '必须包含输入控件防误触探测函数，避免在输入时拦截打字');
    assert(focusJs.includes("'focus-zen-active'"), '需操作 body 的 focus-zen-active 类');
    assert(focusJs.includes('e.code===\'Space\'') || focusJs.includes("e.code === 'Space'"), '需监听 Space 空格键启停');
    assert(focusJs.includes('Escape'), '需支持 Esc 键极速退出禅定模式');
    assert(focusJs.includes('zenOpener'), '退出禅定模式时需安全无损将焦点恢复给触发源');
});

test('学术专注钟：专注与小憩无缝轮转进阶胶囊导引与一键开启心流闭环', () => {
    const focusJs = readFileSync(new URL('../focus.js', import.meta.url), 'utf8');
    const indexHtml = readFileSync(new URL('../desk.html', import.meta.url), 'utf8');
    const styleCss = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

    // 1. HTML 节点结构与无障碍标记
    assert(indexHtml.includes('id="focus-next-action-wrap"'), '主专注卡片需包含轮转进阶胶囊容器');
    assert(indexHtml.includes('id="focus-next-pill-btn"'), '主专注卡片需包含进阶操作按钮');
    assert(indexHtml.includes('id="focus-next-pill-text"'), '需包含动态提示文案载体');
    assert(indexHtml.includes('id="pomodoro-next-wrap"'), '悬浮番茄钟小面板需包含轮转导引容器');
    assert(indexHtml.includes('id="pomodoro-next-btn"'), '悬浮番茄钟小面板需包含进阶按钮');

    // 2. CSS 样式设计与动效
    assert(styleCss.includes('.focus-next-action-wrap'), '需定义主卡片轮转胶囊容器样式');
    assert(styleCss.includes('.focus-next-pill-btn'), '需定义主卡片轮转进阶按钮样式');
    assert(styleCss.includes('.pomodoro-next-wrap'), '需定义悬浮小卡片轮转胶囊容器样式');
    assert(styleCss.includes('.pomodoro-next-btn'), '需定义悬浮小卡片轮转按钮样式');
    assert(styleCss.includes('@keyframes focusPillFadeIn'), '需具备平滑淡入动效');

    // 3. focus.js 轮转计算与交互生命周期
    assert(focusJs.includes('updateNextActionPills'), 'paint 中需包含进阶胶囊渲染与状态更新');
    assert(focusJs.includes('advanceToNextPhase'), '需包含一键启动下一阶段函数');
    assert(focusJs.includes('focus-next-pill-btn'), '需监听主卡片进阶按钮点击');
    assert(focusJs.includes('pomodoro-next-btn'), '需监听悬浮卡片进阶按钮点击');
    assert(focusJs.includes('advanceToNextPhase();'), '当倒计时归零时按空格需无缝进阶下一轮');
});

test('学术专注钟移动端轻量化与触控人机工程：隐藏无意义物理快捷键提示、窄屏数据行防折行与全触控靶心', () => {
    const styleCss = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    const mobileCss = readFileSync(new URL('../mobile.css', import.meta.url), 'utf8');

    // 1. 移动端快捷键提示安全隐藏
    assert(/@media\s*\([^)]*max-width:\s*820px[^)]*\)[\s\S]*?\.focus-shortcuts-hint\s*\{[^}]*display:\s*none\s*!important/i.test(styleCss), 'style.css 必须在 max-width: 820px 媒体查询中隐藏物理快捷键提示');
    assert(mobileCss.includes('.focus-shortcuts-hint{display:none!important}'), 'mobile.css 需在移动端启用状态下隐藏快捷键提示');

    // 2. 窄屏统计行自适应与防折行
    assert(/@media\s*\([^)]*max-width:\s*480px[^)]*\)[\s\S]*?\.focus-stats-row\s*\{[^}]*display:\s*grid/i.test(styleCss), '窄屏下专注数据统计行需采用自适应网格防挤压');
    assert(/@media\s*\([^)]*max-width:\s*480px[^)]*\)[\s\S]*?\.focus-stat-divider\s*\{[^}]*display:\s*none/i.test(styleCss), '窄屏下需隐藏竖向分割线');
    assert(styleCss.includes('.focus-stats-row .focus-stat-item:last-child') && styleCss.includes('grid-column: span 2'), '窄屏下保存范围徽章需跨两列全宽显示以防折行');

    // 3. 触控靶心人机工程学
    assert(/@media\s*\([^)]*max-width:\s*600px[^)]*\)[\s\S]*?\.focus-btn\s*\{[^}]*min-height:\s*44px/i.test(styleCss), '移动端控制按钮需满足最小 44px 触控靶心');
});

test('学术专注钟：专注与休息双场景提示音（Web Audio双振荡器晶莹钟声）、挂起自唤醒、后台桌面通知与标签页状态标语', () => {
    const focusJs = readFileSync(new URL('../focus.js', import.meta.url), 'utf8');
    const indexHtml = readFileSync(new URL('../desk.html', import.meta.url), 'utf8');
    const styleCss = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

    // 1. 结构与按钮声明
    assert(indexHtml.includes('id="focus-sound-toggle"'), '主专注卡片需包含提示音切换按钮');
    assert(indexHtml.includes('id="pomodoro-sound-toggle"'), '悬浮番茄钟小面板需包含快捷提示音切换按钮');
    assert(styleCss.includes('.pomodoro-sound-btn'), 'style.css 需定义小面板提示音按钮样式');
    assert(styleCss.includes('.pomodoro-sound-btn.off'), '需定义提示音静音状态置灰样式');

    // 2. 双场景钟声与泛音振荡器合成算法
    assert(focusJs.includes('async function sound('), '需声明异步 sound 函数支持挂起自恢复');
    assert(focusJs.includes("mode==='short-break'||mode==='long-break'"), '需精准区分专注完成与休息完成双场景');
    assert(focusJs.includes("o1.type='sine'") && focusJs.includes("o2.type='triangle'"), '需采用正弦基频+三角波八度泛音双振荡器实现通透晶莹钟声');
    assert(focusJs.includes("audio.state==='suspended'") && focusJs.includes('audio.resume()'), '当音频上下文处于 suspended 挂起态时必须主动 resume 唤醒以防后台哑火');
    assert(focusJs.includes('previewChime'), '开启提示音时需具备即时试听反馈短音');

    // 3. 后台可见性与桌面通知、标签页动态标语
    assert(focusJs.includes('sendDesktopNotification'), '需支持页面挂在后台时发送系统桌面级通知');
    assert(focusJs.includes('requestNotificationPermission'), '需在用户交互时申请桌面通知权限');
    assert(focusJs.includes('🔔 【专注达成！】') && focusJs.includes('☕ 【休息结束！】'), '计时结束时需更新 document.title 给予标签页明确通知');
});

test('学习计划可跨页暂停与恢复，只在确认下一步后开始，最终保留本次复盘区间',()=>{
 const plan={topic:'图 2',outcome:'解释组间差异',minutes:30,mode:'read'};
 let s=changeFocus(freshFocus(now),{type:'start-plan',plan},now).state;
 assert.equal(s.remainingSeconds,180);
 s=readFocus(JSON.stringify(s),now+10000);
 s=changeFocus(s,'toggle',now+10000).state;
 assert.equal(s.remainingSeconds,170);
 s=changeFocus(s,'read',now+20000).state;
 const firstEnd=s.endTime;
 s=changeFocus(s,'next',firstEnd).state;
 assert.equal(s.remainingSeconds,1320);
 assert.equal(s.plan.index,1);
 s=changeFocus(s,'next',s.endTime).state;
 assert.equal(s.remainingSeconds,300);
 const end=s.endTime;
 s=changeFocus(s,'tick',end).state;
 assert.deepEqual(s.reviewWindow,{start:now,end});
 assert.equal(s.totalMinutes,30);assert.equal(s.completedCount,1);
 s=changeFocus(s,'cancel-plan',end).state;
 assert.equal(s.plan,undefined);assert.equal(s.reviewWindow.end,end);
});

test('番茄钟按需启动单一定时器：空闲不空转，同源子框架直接代理顶层宿主且隐藏态暂停重绘', async () => {
 const code = readFileSync(new URL('../focus.js', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '');
 let nextTimerId = 1;
 const hostIntervals = new Set();
 const hostTimeouts = new Set();
 const childIntervals = new Set();
 const hostWinListeners = new Map();
 const childWinListeners = new Map();
 const storage = new Map();
 const hostTimerEls = { 'pomodoro-timer': { textContent: '' } };
 const childTimerEls = { 'pomodoro-timer': { textContent: '' } };

 const hostDoc = {
  hidden: false,
  documentElement: { dataset: { shellPaneActive: '1' } },
  getElementById: id => hostTimerEls[id] || null,
  querySelectorAll: () => [],
  addEventListener() {},
 };
 const hostWin = {
  location: { origin: 'https://lanmaospace-app.pages.dev' },
  dispatchEvent(ev) {
   for (const fn of hostWinListeners.get(ev.type) || []) fn(ev);
  },
  addEventListener(k, fn) {
   if (!hostWinListeners.has(k)) hostWinListeners.set(k, []);
   hostWinListeners.get(k).push(fn);
  },
 };
 hostWin.top = hostWin;

 const hostCtx = vm.createContext({
  MODES, freshFocus, readFocus, reconcileFocus, changeFocus, dayAt,
  document: hostDoc,
  window: hostWin,
  CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
  localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
  navigator: {},
  setInterval: () => { const id = nextTimerId++; hostIntervals.add(id); return id; },
  clearInterval: id => { hostIntervals.delete(id); },
  setTimeout: () => { const id = nextTimerId++; hostTimeouts.add(id); return id; },
  clearTimeout: id => { hostTimeouts.delete(id); },
  getSupabase: async () => ({
   auth: {
    async getSession() { return { data: { session: { user: { id: 'u1' } } }, error: null }; },
    onAuthStateChange() {},
   },
  }),
 });
 vm.runInContext(code, hostCtx);
 await new Promise(resolve => setImmediate(resolve));

 // 1. 停止/未开始时 0 个运行中定时器
 assert.equal(hostIntervals.size, 0);
 assert.equal(hostTimeouts.size, 0);
 assert.ok(hostWin.__lanmaoFocusHost, '顶层窗口必须注册唯一 __lanmaoFocusHost');

 // 2. 接入同源保活子框架，绝不重复 getSession 或启动子定时器
 let childGetSessionCalls = 0;
 const childDoc = {
  hidden: false,
  documentElement: { dataset: { shellPaneActive: '1' } },
  getElementById: id => childTimerEls[id] || null,
  querySelectorAll: () => [],
  addEventListener() {},
 };
 const childWin = {
  top: hostWin,
  location: { origin: 'https://lanmaospace-app.pages.dev' },
  dispatchEvent() {},
  addEventListener(k, fn) {
   if (!childWinListeners.has(k)) childWinListeners.set(k, []);
   childWinListeners.get(k).push(fn);
  },
 };
 const childCtx = vm.createContext({
  MODES, freshFocus, readFocus, reconcileFocus, changeFocus, dayAt,
  document: childDoc,
  window: childWin,
  CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
  localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
  navigator: {},
  setInterval: () => { const id = nextTimerId++; childIntervals.add(id); return id; },
  clearInterval: id => { childIntervals.delete(id); },
  setTimeout: () => 0,
  clearTimeout() {},
  getSupabase: async () => {
   childGetSessionCalls += 1;
   return { auth: { async getSession() { return { data: { session: null } }; }, onAuthStateChange() {} } };
  },
 });
 vm.runInContext(code, childCtx);
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(childGetSessionCalls, 0, '子框架复用顶层 __lanmaoFocusHost 时不应重复查会话');
 assert.equal(childIntervals.size, 0, '子框架禁止启动自己的 setInterval');

 // 3. 在子框架点击启动，实际由宿主启动唯一 1 个定时器，并同步双方显示；暂停即清除定时器
 await childCtx.mutate('toggle');
 assert.equal(hostIntervals.size, 1);
 assert.equal(childIntervals.size, 0);
 assert.equal(JSON.parse(storage.get('lanmao_focus_v3_u1')).isRunning, true);

 // 4. 子框架隐藏时跳过重绘，切回可见时同步刷新
 childDoc.documentElement.dataset.shellPaneActive = '0';
 for (const fn of childWinListeners.get('lanmao-pane-visibility') || []) fn({ detail: { active: false } });
 childTimerEls['pomodoro-timer'].textContent = 'stale';
 await hostCtx.mutate('toggle');
 assert.equal(hostIntervals.size, 0, '暂停后宿主必须清除定时器');
 assert.equal(childTimerEls['pomodoro-timer'].textContent, 'stale', '隐藏态跳过 DOM 重绘');
 childDoc.documentElement.dataset.shellPaneActive = '1';
 for (const fn of childWinListeners.get('lanmao-pane-visibility') || []) fn({ detail: { active: true } });
 assert.notEqual(childTimerEls['pomodoro-timer'].textContent, 'stale', '恢复可见后立即同步最新倒计时');
});

test('完整计划结束后可直接开始普通番茄钟或重置，保留复习窗口和统计',()=>{
    const plan={topic:'复习',mode:'review',minutes:5};
    let s=changeFocus(freshFocus(now),{type:'start-plan',plan},now).state;
    while(s.plan.index<s.plan.steps.length-1) s=changeFocus(s,'next',s.endTime).state;
    const end=s.endTime;
    const done=changeFocus(s,'tick',end).state;
    const resumed=readFocus(JSON.stringify(done),end);
    for(const action of ['toggle','next','reset']){
        const result=changeFocus(resumed,action,end+1000).state;
        assert.equal(result.remainingSeconds,MODES.focus);
        assert.equal(result.plan,undefined);
        assert.equal(result.isRunning,action!=='reset');
        assert.equal(result.completedCount,1);
        assert.equal(result.totalMinutes,5);
        assert.equal(result.reviewWindow.end,end);
    }
    const partial={...done,reviewWindow:undefined};
    assert.ok(readFocus(JSON.stringify(partial),end).reviewWindow);
});

test('专注中途出现只读存储，保留暂停进度，写入恢复后不覆盖其他标签页的新计时',async()=>{
    const storage=new Map(), listeners={};
    const key='lanmao_focus_v3_test';
    let clock=now, failRead=false, failWrite=false;
    const doc={getElementById:()=>null,querySelectorAll:()=>[],addEventListener(){}};
    const win={dispatchEvent(){},addEventListener(k,f){listeners[k]=f;}};
    const code=readFileSync(new URL('../focus.js',import.meta.url),'utf8').replace(/^import .*;\s*$/gm,'');
    vm.runInNewContext(code,{window:win,document:doc,MODES,freshFocus,readFocus,reconcileFocus,changeFocus,dayAt,CustomEvent:class{},
        Date:{now:()=>clock},navigator:{},setInterval(){},localStorage:{
            getItem(k){if(failRead)throw Error('unavailable');return storage.get(k)??null;},
            setItem(k,v){if(failWrite)throw Error('quota');storage.set(k,v);}},
        getSupabase:async()=>({auth:{getSession:async()=>({data:{session:{user:{id:'test'}}}}),onAuthStateChange(){}}})});
    await win.__lanmaoFocusReady;
    const host=win.__lanmaoFocusHost;
    failWrite=true;
    await host.mutate('toggle');
    clock+=30000;
    await host.mutate('toggle');
    assert.equal(host.getSnapshot().state.remainingSeconds,1470);
    assert.equal(host.getSnapshot().state.isRunning,false);
    assert.equal(host.getSnapshot().unsaved,true);
    failRead=true;failWrite=false;
    await host.mutate('toggle');
    assert.equal(JSON.parse(storage.get(key)).isRunning,false);
    failRead=false;
    clock+=30000;
    await host.mutate('toggle');
    assert.equal(JSON.parse(storage.get(key)).remainingSeconds,1440);
    assert.equal(host.getSnapshot().unsaved,false);
    failWrite=true;
    await host.mutate('toggle');
    storage.set(key,JSON.stringify({...freshFocus(clock),remainingSeconds:600}));
    listeners.storage({key});
    assert.equal(host.getSnapshot().state.remainingSeconds,600);
    assert.equal(host.getSnapshot().unsaved,false);
});

test('独立专注宿主切入隐藏原生标签页时撤掉每秒定时器，且提示音结束后自动挂起 AudioContext', async () => {
    const code = readFileSync(new URL('../focus.js', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '');
    const storage = new Map();
    const intervals = new Map();
    const timeouts = new Map();
    const winListeners = new Map();
    let seq = 0;
    let suspends = 0;
    const mockAudio = {
        currentTime: 0,
        state: 'running',
        destination: {},
        resume() { this.state = 'running'; return Promise.resolve(); },
        suspend() { suspends++; this.state = 'suspended'; return Promise.resolve(); },
        createOscillator: () => ({type: 'sine', frequency: {setValueAtTime() {}}, connect() {}, start() {}, stop() {}}),
        createGain: () => ({gain: {setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}}, connect() {}}),
    };
    const doc = {
        hidden: false,
        documentElement: {dataset: {shellPaneActive: '1'}},
        getElementById: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
    };
    const win = {
        AudioContext: function() { return mockAudio; },
        addEventListener(k, fn) {
            if (!winListeners.has(k)) winListeners.set(k, []);
            winListeners.get(k).push(fn);
        },
        dispatchEvent(ev) {
            for (const fn of winListeners.get(ev.type) || []) fn(ev);
        },
    };
    const ctx = vm.createContext({
        MODES, freshFocus, readFocus, reconcileFocus, changeFocus, dayAt,
        document: doc,
        window: win,
        CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        localStorage: {getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v)},
        navigator: {},
        setInterval: fn => { const id = ++seq; intervals.set(id, fn); return id; },
        clearInterval: id => { intervals.delete(id); },
        setTimeout: fn => { const id = ++seq; timeouts.set(id, fn); return id; },
        clearTimeout: id => { timeouts.delete(id); },
        getSupabase: async () => ({
            auth: {
                async getSession() { return {data: {session: {user: {id: 'battery'}}}, error: null}; },
                onAuthStateChange() {},
            },
        }),
    });
    vm.runInContext(code, ctx);
    await win.__lanmaoFocusReady;

    await ctx.mutate('toggle');
    assert.equal(intervals.size, 1, '可见独立标签页运行中应启动 1Hz 定时器');
    assert.equal(timeouts.size, 0);

    doc.documentElement.dataset.shellPaneActive = '0';
    win.dispatchEvent(new ctx.CustomEvent('lanmao-pane-visibility', {detail: {active: false}}));
    assert.equal(intervals.size, 0, '切入后台原生标签且无子框架订阅时必须撤销每秒定时器');
    assert.equal(timeouts.size, 1, '后台仅保留单次到期唤醒定时器');

    doc.documentElement.dataset.shellPaneActive = '1';
    win.dispatchEvent(new ctx.CustomEvent('lanmao-pane-visibility', {detail: {active: true}}));
    assert.equal(intervals.size, 1, '切回前台后恢复每秒定时器');

    // 关闭再开启提示音触发 previewChime，待延时定时到期后自动 suspend AudioContext
    timeouts.clear();
    await ctx.mutate('sound');
    await ctx.mutate('sound');
    assert.equal(suspends, 0);
    for (const [id, fn] of [...timeouts]) { timeouts.delete(id); fn(); }
    assert.equal(suspends, 1);
    assert.equal(mockAudio.state, 'suspended');
});

test('style.css 深色模式下保留番茄钟开始主按钮蓝底白字与伴读联动高对比样式', () => {
    const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    const autoActIdx = css.indexOf('body:not([data-theme="light"]) .pomodoro-act-btn');
    const autoPriIdx = css.indexOf('body:not([data-theme="light"]) .pomodoro-act-primary');
    const autoAmbIdx = css.indexOf('body:not([data-theme="light"]) .pomodoro-act-ambient');
    assert.ok(autoActIdx >= 0 && autoPriIdx > autoActIdx && autoAmbIdx > autoPriIdx);
    const autoPriBlock = css.slice(autoPriIdx, css.indexOf('}', autoPriIdx) + 1);
    assert.match(autoPriBlock, /background:\s*#0071e3/);
    assert.match(autoPriBlock, /color:\s*#ffffff/);

    const darkActIdx = css.indexOf('body[data-theme="dark"] .pomodoro-act-btn');
    const darkPriIdx = css.indexOf('body[data-theme="dark"] .pomodoro-act-primary');
    const darkAmbIdx = css.indexOf('body[data-theme="dark"] .pomodoro-act-ambient');
    assert.ok(darkActIdx >= 0 && darkPriIdx > darkActIdx && darkAmbIdx > darkPriIdx);
    const darkPriBlock = css.slice(darkPriIdx, css.indexOf('}', darkPriIdx) + 1);
    assert.match(darkPriBlock, /background:\s*#0071e3/);
    assert.match(darkPriBlock, /color:\s*#ffffff/);
});
