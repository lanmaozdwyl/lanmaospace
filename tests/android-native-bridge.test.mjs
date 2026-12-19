import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {runAppUpdatePolicy} from '../scripts/test-environment.mjs';

const root = new URL('../', import.meta.url);
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8');

function createBridgeFixture({darkAttr = '', mediaDark = false, computedBg = '', initialState = null} = {}) {
    const sent = [];
    const windowListeners = new Map();
    const dispatched = [];
    let observerCallback = null;
    let mediaListener = null;

    const rootEl = {dataset: darkAttr ? {theme: darkAttr} : {}};
    const bodyEl = {tagName: 'BODY'};

    class FakeCustomEvent {
        constructor(type, init = {}) {
            this.type = type;
            this.detail = init.detail;
        }
    }

    class FakeMutationObserver {
        constructor(cb) {
            observerCallback = cb;
        }
        observe() {}
    }

    const bridge = {
        onmessage: null,
        postMessage(raw) {
            sent.push(JSON.parse(raw));
        },
    };

    const windowObj = {
        LanmaoNative: bridge,
        __lanmaoNativeState: initialState,
        addEventListener(type, fn) {
            if (!windowListeners.has(type)) windowListeners.set(type, []);
            windowListeners.get(type).push(fn);
        },
        dispatchEvent(ev) {
            dispatched.push(ev.type);
            for (const fn of windowListeners.get(ev.type) || []) fn(ev);
        },
    };

    const context = {
        window: windowObj,
        document: {documentElement: rootEl, body: bodyEl}, URL,
        CustomEvent: FakeCustomEvent,
        MutationObserver: FakeMutationObserver,
        matchMedia: () => ({
            matches: mediaDark,
            addEventListener: (_k, fn) => { mediaListener = fn; },
        }),
        getComputedStyle: () => ({backgroundColor: computedBg}),
    };

    vm.runInNewContext(read('android/app/src/main/assets/native-bridge.js'), context);

    return {
        sent,
        dispatched,
        rootEl,
        document: context.document,
        bridge,
        windowObj,
        triggerThemeMutation(nextTheme) {
            if (nextTheme) rootEl.dataset.theme = nextTheme;
            else delete rootEl.dataset.theme;
            observerCallback?.();
        },
        triggerMediaChange(nextDark) {
            mediaDark = nextDark;
            mediaListener?.();
        },
        emitWindow(type, detail) {
            windowObj.dispatchEvent(new FakeCustomEvent(type, {detail}));
        },
    };
}

test('native-bridge.js 同步初始主题、MutationObserver 变更与系统配色变更', () => {
    const f = createBridgeFixture({darkAttr: 'dark', computedBg: 'rgb(28, 28, 30)'});
    assert.deepEqual(f.sent[0], {type: 'theme', dark: true, bg: '#1c1c1e'});

    f.triggerThemeMutation('light');
    // computedBg mocked to #1c1c1e above; focus on dark toggle boolean & hex conversion
    assert.equal(f.sent.at(-1).type, 'theme');
    assert.equal(f.sent.at(-1).dark, false);

    const fAuto = createBridgeFixture({darkAttr: '', mediaDark: false, computedBg: ''});
    assert.deepEqual(fAuto.sent[0], {type: 'theme', dark: false, bg: '#fbfbfd'});
    fAuto.triggerMediaChange(true);
    assert.deepEqual(fAuto.sent.at(-1), {type: 'theme', dark: true, bg: '#1d1d1f'});
});

test('native-bridge.js 同步初始 __lanmaoNativeState 与实时专注/伴读事件', () => {
    const f = createBridgeFixture({
        initialState: {
            focus: {running: true, mode: 'focus', endTime: 1700000000000, sound: true, label: '精读论文'},
            ambient: {playing: true, label: '学习区 · 雨落禅院'},
        },
    });
    const focusMsg = f.sent.find(m => m.type === 'focus');
    const ambientMsg = f.sent.find(m => m.type === 'ambient');
    assert.deepEqual(focusMsg, {
        type: 'focus',
        running: true,
        mode: 'focus',
        endTime: 1700000000000,
        sound: true,
        label: '精读论文',
    });
    assert.deepEqual(ambientMsg, {
        type: 'ambient',
        playing: true,
        label: '学习区 · 雨落禅院',
    });

    f.emitWindow('lanmao-native-focus', {running: false, mode: 'short-break', endTime: 0, sound: false, label: '短暂小憩'});
    assert.deepEqual(f.sent.at(-1), {
        type: 'focus',
        running: false,
        mode: 'short-break',
        endTime: 0,
        sound: false,
        label: '短暂小憩',
    });

    f.emitWindow('lanmao-native-ambient', {playing: false, label: ''});
    assert.deepEqual(f.sent.at(-1), {
        type: 'ambient',
        playing: false,
        label: '',
    });
});

test('native-bridge.js 响应 pause_all 指令派发双暂停事件并安全忽略坏 JSON', () => {
    const f = createBridgeFixture();
    assert.doesNotThrow(() => f.bridge.onmessage({data: '{invalid-json'}));
    assert.doesNotThrow(() => f.bridge.onmessage(null));
    assert.equal(f.dispatched.length, 0);

    let expected;
    f.windowObj.addEventListener('lanmao-native-pause-focus', event => {expected = event.detail.endTime;});
    f.bridge.onmessage({data: JSON.stringify({type: 'pause_all', endTime: 12345})});
    assert.deepEqual(f.dispatched, ['lanmao-native-pause-ambient', 'lanmao-native-pause-focus']);
    assert.equal(expected, 12345);
});

test('已有学习标签重复进入复习时同步地址并重新唤起问题，不增加返回层级', () => {
    const {document, windowObj: win} = createBridgeFixture();
    win.location = new URL('https://lanmaospace-app.pages.dev/study/#focus');
    const original = {section:'study'};
    let writes = 0, opened = 0, scrolled = 0;
    win.history = {state:original, replaceState(state, _, href) {
        writes++;
        assert.equal(state, original);
        win.location.href = href;
    }};
    const session = {hidden:true, scrollIntoView() {scrolled++;}};
    document.getElementById = id => id === 'review' ? {} : id === 'review-session' ? session : null;
    win.addEventListener('lanmao-route-change', () => {
        if (win.location.hash === '#review') {opened++;session.hidden = false;}
    });
    assert.equal(win.LanmaoNativeBridge.openSection('review'), true);
    session.hidden = true;
    assert.equal(win.LanmaoNativeBridge.openSection('review'), true);
    assert.equal(writes, 1);
    assert.equal(opened, 2);
    assert.equal(scrolled, 2);
    assert.equal(win.LanmaoNativeBridge.openSection('missing'), false);
});

test('sync-android-web.mjs 打包运行时与音频资源并排除服务端专属文件及重复 worker', () => {
    const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'lanmao-android-web-'));
    const outDir = path.join(tempBase, 'web');
    try {
        const res = spawnSync(process.execPath, ['scripts/sync-android-web.mjs', '--out', outDir], {
            cwd: new URL('../', import.meta.url),
            encoding: 'utf8',
        });
        assert.equal(res.status, 0, res.stderr || res.stdout);

        for (const expected of [
            'index.html',
            'desk.html',
            path.join('journal', 'back-home', 'index.html'),
            'reader.html',
            path.join('study', 'index.html'),
            path.join('audio', 'stream.mp3'),
            'pdf.worker.mjs',
            path.join('lib', 'vendor', 'supabase-js-2.39.0.mjs'),
        ]) {
            assert.ok(fs.existsSync(path.join(outDir, expected)), `缺少预期打包文件: ${expected}`);
        }

        for (const excluded of ['_worker.js', '_headers', '_redirects', '_routes.json', 'robots.txt', 'sitemap.xml']) {
            assert.equal(fs.existsSync(path.join(outDir, excluded)), false, `不应打包服务端文件: ${excluded}`);
        }

        // 确保 lib/ 下没有重复的 pdf.worker.mjs
        const libDir = path.join(outDir, 'lib');
        const walk = dir => {
            for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full);
                else assert.notEqual(entry.name, 'pdf.worker.mjs', `lib/ 下不应存在重复 pdf.worker.mjs: ${full}`);
            }
        };
        walk(libDir);
    } finally {
        fs.rmSync(tempBase, {recursive: true, force: true});
    }
});

test('Android 清单、原生类、构建脚本与 CI 工作流具备全部 v1.2 能力与安全边界', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    assert.ok(manifest.includes('android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK'));
    assert.ok(manifest.includes('android.permission.POST_NOTIFICATIONS'));
    assert.ok(manifest.includes('android.permission.WAKE_LOCK'));
    assert.ok(manifest.includes('android:launchMode="singleTop"'));
    assert.ok(manifest.includes('android:foregroundServiceType="mediaPlayback"'));
    assert.ok(manifest.includes('.LanmaoForegroundService'));
    assert.ok(manifest.includes('.FocusAlarmReceiver'));

    const mainActivity = read('android/app/src/main/java/space/lanmao/app/MainActivity.java');
    assert.ok(mainActivity.includes('LanmaoFiles'), '必须保留 LanmaoFiles 导出桥');
    assert.ok(mainActivity.includes('LanmaoNative'), '必须注册 LanmaoNative 桥接');
    assert.ok(mainActivity.includes('ServiceWorkerControllerCompat'), '必须接管 ServiceWorker 离线请求');
    assert.ok(mainActivity.includes('RECEIVER_NOT_EXPORTED'), 'Android 14 动态广播必须显式声明 RECEIVER_NOT_EXPORTED');
    assert.ok(mainActivity.includes('native-bridge.js'));
    assert.ok(mainActivity.includes('download.js'));
    assert.ok(mainActivity.includes('__lanmaoHandleBack'));
    assert.ok(mainActivity.includes('btn-back-to-shelf') && read('reader.html').includes('id="btn-back-to-shelf"'));
    assert.ok(mainActivity.includes('LanmaoNativeBridge.openSection('));
    const onCreateBody = mainActivity.slice(mainActivity.indexOf('protected void onCreate('));
    assert.ok(onCreateBody.indexOf('setContentView(rootLayout)') !== -1);
    assert.ok(onCreateBody.indexOf('applySystemBars(') > onCreateBody.indexOf('setContentView(rootLayout)'), 'onCreate 必须先 setContentView(rootLayout) 再调用 applySystemBars，防止 Android 11-14 OEM 空指针闪退');
    assert.ok(mainActivity.includes('class Api30'), 'WindowInsetsController 必须隔离在 Api30 内部类以兼容旧 ART 验证器');
    assert.ok(mainActivity.includes('installCrashRecorder') && mainActivity.includes('showLastCrashIfAny'), '必须包含本地异常日志采集与查看弹窗');
    assert.match(mainActivity, /ServiceWorkerControllerCompat[\s\S]*catch\s*\(Throwable/, 'ServiceWorkerControllerCompat 初始化必须捕获 Throwable 兜底');
    assert.match(mainActivity, /syncForegroundService\(\)[\s\S]*catch\s*\(Throwable/, 'syncForegroundService 必须捕获 Throwable 兜底');

    const resolver = read('android/app/src/main/java/space/lanmao/app/OfflineAssetResolver.java');
    for (const route of ['/login', '/memo', '/account', '/profile', '/sbproxy']) {
        assert.ok(resolver.includes(`"${route}"`), `离线解析器必须显式隔离在线路由: ${route}`);
    }
    assert.ok(resolver.includes('application/javascript'), '.js/.mjs 必须返回 application/javascript 以确保 ES Module 离线执行');
    assert.ok(resolver.includes('range'), '必须跳过 Range 请求以避免音频分片异常');
    assert.match(resolver, /isOnline\(\)\s*\{[\s\S]*catch\s*\(Throwable/, 'isOnline 必须捕获 Android 11-13 ConnectivityManager 异常');
    assert.match(resolver, /shouldInterceptRequest\([^)]*\)\s*\{[\s\S]*catch\s*\(Throwable/, 'shouldInterceptRequest 必须捕获 Throwable 防止 IO 线程崩溃');
    const intercept = resolver.slice(resolver.indexOf('public WebResourceResponse shouldInterceptRequest'), resolver.indexOf('private String mapBundledAsset'));
    assert.match(intercept, /requiresNetwork && !isOnline\(\)[\s\S]*openAsset\(assetPath\)[\s\S]*request.isForMainFrame\(\) && !isOnline\(\)/);
    assert.equal(intercept.match(/isOnline\(\)/g)?.length, 2, '内置资源命中不应查询网络');
    assert.match(mainActivity, /static ServiceWorkerClientCompat bundledWorkerClient\(final OfflineAssetResolver resolver\)/, '进程级回调不能持有 Activity');
    assert.match(mainActivity, /onTrimMemory\(int level\)[\s\S]*?trimReaderMemory\(\)/);
    assert.ok(mainActivity.includes('lanmao-trim-memory') && read('reader.js').includes('lanmao-trim-memory'));

    const service = read('android/app/src/main/java/space/lanmao/app/LanmaoForegroundService.java');
    assert.ok(service.includes('FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK'));
    assert.ok(service.includes('setChronometerCountDown(true)'));
    assert.ok(service.includes('PARTIAL_WAKE_LOCK'));

    const receiver = read('android/app/src/main/java/space/lanmao/app/FocusAlarmReceiver.java');
    assert.ok(receiver.includes('canScheduleExactAlarms'));
    assert.ok(receiver.includes('last_fired_end_time'));

    const gradle = read('android/app/build.gradle');
    assert.ok(gradle.includes('generated/webAssets'));

    const workflow = read('.github/workflows/build-apk.yml');
    assert.ok(workflow.includes('scripts/sync-android-web.mjs'));
    assert.ok(workflow.includes('v1.3.'));
});

test('网站专注钟与伴读引擎暴露原生桥接事件并监听通知栏暂停指令', () => {
    const focusJs = read('focus.js');
    assert.ok(focusJs.includes('publishNativeFocus'));
    assert.ok(focusJs.includes('lanmao-native-focus'));
    assert.ok(focusJs.includes('lanmao-native-pause-focus'));

    const ambientJs = read('ambient.js');
    assert.ok(ambientJs.includes('publishNativeAmbient'));
    assert.ok(ambientJs.includes('lanmao-native-ambient'));
    assert.ok(ambientJs.includes('lanmao-native-pause-ambient'));

    const readerAudioJs = read('reader-audio.js');
    assert.ok(readerAudioJs.includes('publishNativeAmbient'));
    assert.ok(readerAudioJs.includes('lanmao-native-ambient'));
    assert.ok(readerAudioJs.includes('lanmao-native-pause-ambient'));

    assert.ok(ambientJs.includes("publishNativeAmbient(state === 'playing'"), 'ambient.js 仅在 playing 态拉起原生保活，避免 loading 瞬态竞态');
    assert.ok(readerAudioJs.includes("publishNativeAmbient(state === 'playing'"), 'reader-audio.js 仅在 playing 态拉起原生保活');

    const service = read('android/app/src/main/java/space/lanmao/app/LanmaoForegroundService.java');
    assert.ok(service.includes('public void onCreate()'), 'LanmaoForegroundService 必须在 onCreate 中第一时间提升前台');
    assert.ok(service.includes('ACTION_STOP'), '必须定义 ACTION_STOP 以安全停止服务');
    assert.ok(service.includes('PendingIntent.getBroadcast'), '通知栏暂停按钮必须走广播而非冷启动前台服务');
    assert.equal(service.includes('PendingIntent.getForegroundService'), false, '禁止用 getForegroundService 触发暂停动作');

    const receiver = read('android/app/src/main/java/space/lanmao/app/FocusAlarmReceiver.java');
    assert.ok(receiver.includes('ACTION_PAUSE_FROM_NOTIFICATION'), 'FocusAlarmReceiver 必须处理通知栏暂停广播');

    const mainActivity = read('android/app/src/main/java/space/lanmao/app/MainActivity.java');
    assert.ok(mainActivity.includes('if(foreground){') && mainActivity.includes('startForegroundService(service)'), 'MainActivity 仅在前台时才调用 startForegroundService');
    assert.ok(mainActivity.includes('LanmaoForegroundService.ACTION_STOP'), 'MainActivity 停止服务应发送 ACTION_STOP，避免与 startForegroundService 竞态');
});

test('native-bridge.js 支持阅读器主题、底栏自动隐显、单标签暂停、设置主题与原生退出桥接', () => {
    const sent = [];
    const dispatched = [];
    const listeners = new Map();
    const storageMap = new Map();
    const rootClasses = new Set();
    const bodyClasses = new Set();
    let clickedSignout = false;
    let observerCb = null;

    const rootEl = {
        dataset: {theme: 'light', readerTheme: 'parchment'},
        classList: {add: c => rootClasses.add(c)},
    };
    const readerView = {id: 'view-reader', hidden: true};
    const bodyEl = {
        tagName: 'BODY',
        dataset: {theme: 'light'},
        classList: {
            add: c => bodyClasses.add(c),
            contains: c => bodyClasses.has(c),
        },
        appendChild() {},
    };
    const signoutBtn = {click() { clickedSignout = true; }};

    class FakeCustomEvent {
        constructor(type, init = {}) {
            this.type = type;
            this.detail = init.detail;
        }
    }
    class FakeMutationObserver {
        constructor(cb) { observerCb = cb; }
        observe() {}
    }
    const bridge = {
        onmessage: null,
        postMessage(raw) { sent.push(JSON.parse(raw)); },
    };
    const windowObj = {
        LanmaoNative: bridge,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        dispatchEvent(ev) {
            dispatched.push(ev.type);
            for (const fn of listeners.get(ev.type) || []) fn(ev);
        },
    };
    const context = {
        window: windowObj,
        document: {
            documentElement: rootEl,
            body: bodyEl,
            getElementById: id => (id === 'view-reader' ? readerView : null),
            querySelector: sel => (sel === '[data-signout]' ? signoutBtn : null),
        },
        localStorage: {
            setItem: (k, v) => storageMap.set(k, v),
            removeItem: k => storageMap.delete(k),
        },
        CustomEvent: FakeCustomEvent,
        MutationObserver: FakeMutationObserver,
        matchMedia: () => ({matches: false, addEventListener() {}}),
        getComputedStyle: () => ({backgroundColor: 'rgb(247, 241, 229)'}),
    };
    vm.runInNewContext(read('android/app/src/main/assets/native-bridge.js'), context);

    assert.ok(rootClasses.has('lanmao-native-tabs'));
    assert.ok(bodyClasses.has('lanmao-native-tabs'));
    assert.deepEqual(sent[0], {type: 'theme', dark: false, bg: '#f7f1e5'});

    rootEl.dataset.readerTheme = 'dark';
    readerView.hidden = false;
    observerCb();
    assert.deepEqual(sent.at(-2), {type: 'theme', dark: true, bg: '#f7f1e5'});
    assert.deepEqual(sent.at(-1), {type: 'chrome', hideTabBar: true});

    readerView.hidden = true;
    bodyClasses.add('focus-zen-active');
    observerCb();
    assert.equal(sent.some(m => m.type === 'chrome' && m.hideTabBar === false), false);

    bodyClasses.delete('focus-zen-active');
    observerCb();
    assert.deepEqual(sent.at(-1), {type: 'chrome', hideTabBar: false});

    bridge.onmessage({data: JSON.stringify({type: 'pause_ambient'})});
    assert.deepEqual(dispatched, ['lanmao-native-pause-ambient']);

    windowObj.LanmaoNativeBridge.applySiteTheme('dark');
    assert.equal(storageMap.get('lanmao_theme'), 'dark');
    assert.equal(rootEl.dataset.theme, 'dark');
    assert.equal(bodyEl.dataset.theme, 'dark');

    assert.equal(windowObj.LanmaoNativeBridge.triggerSignOut(), true);
    assert.equal(clickedSignout, true);
});

test('Android v1.3 原生底栏、多 WebView 保活与本地优先资源解析结构完整', () => {
    const resolver = read('android/app/src/main/java/space/lanmao/app/OfflineAssetResolver.java');
    assert.equal(/if\s*\(\s*isOnline\(\)\s*\)\s*return\s+null\s*;/.test(resolver), false, 'Local-First 不可再在线时整站跳过本地资源');
    for (const route of ['/reader', '/space', '/study/', '/login', '/memo', '/account', '/profile']) {
        assert.ok(resolver.includes(`"${route}"`), `OfflineAssetResolver 必须映射路径: ${route}`);
    }

    const mainActivity = read('android/app/src/main/java/space/lanmao/app/MainActivity.java');
    assert.ok(mainActivity.includes('TAB_COUNT=4') && mainActivity.includes('tabViews=new WebView[TAB_COUNT]'));
    assert.ok(mainActivity.includes('View.INVISIBLE'), '切标签必须使用 INVISIBLE 保活而非销毁');
    assert.equal(/\bprev\.onPause\(\)/.test(mainActivity), false, '切离标签时禁止调用 WebView.onPause() 以保持伴读音频和计时');
    assert.ok(mainActivity.includes('LanmaoAndroidApp/'), 'WebView UA 必须注入 LanmaoAndroidApp 标识');
    assert.ok(mainActivity.includes('tabAmbientPlaying'), '必须分标签追踪伴读播放状态');
    assert.ok(mainActivity.includes('pauseAmbientFromNotification'), '通知栏暂停必须避免多标签双击 focus 竞态');
    assert.ok(mainActivity.includes('showMoreMenu'), '必须提供原生“更多”菜单');
    assert.ok(mainActivity.includes('activeTab!=TAB_HOME)selectTab(TAB_HOME)'), '非首页根页按返回键应回到首页标签');

    for (const icon of ['ic_nav_home.xml', 'ic_nav_reader.xml', 'ic_nav_focus.xml', 'ic_nav_space.xml', 'ic_nav_more.xml']) {
        const xml = read(`android/app/src/main/res/drawable/${icon}`);
        assert.ok(xml.includes('<vector') && !xml.includes('evenOdd'), `${icon} 必须使用 API 21+ 兼容的 vector 语法`);
    }

    const mobileCss = read('mobile.css');
    assert.ok(mobileCss.includes('.lanmao-native-tabs .mobile-dock'), 'App 内必须隐藏重复网页底部栏');
    const mobileNavJs = read('mobile-nav.js');
    assert.ok(mobileNavJs.includes('LanmaoAndroidApp\\/') && mobileNavJs.includes('lanmao-native-tabs'), 'mobile-nav.js 必须识别原生 App UA');
});

test('Android v1.3 支持远端版本更新检测、系统更新通知推送与更多菜单手动检查入口', () => {
    const updater = read('android/app/src/main/java/space/lanmao/app/AppUpdateChecker.java');
    assert.ok(updater.includes('compareVersion'), '必须提供语义化版本号对比逻辑');
    assert.ok(updater.includes('LIVE_VERSION_URL') && updater.includes('https://lanmaospace-app.pages.dev/config/version.json'), '必须检测线上 version.json');
    assert.ok(updater.includes('GITHUB_LATEST_RELEASE_URL') && updater.includes('releases/latest'), '必须检测 GitHub 最新 Release');
    assert.ok(updater.includes('CHANNEL_UPDATE') && updater.includes('NotificationChannel'), '必须创建应用更新系统通知渠道');
    assert.ok(updater.includes('checkForUpdates'), '必须提供 checkForUpdates 检查入口');
    assert.ok(updater.includes('showUpdateDialog'), '必须提供应用内更新提示弹窗');
    assert.ok(updater.includes('postUpdateNotification'), '必须提供系统通知栏更新推送');
    assert.ok(updater.includes('ACTION_VIEW') && updater.includes('DEFAULT_APK_DOWNLOAD_URL'), '必须支持一键跳转下载最新签名 APK');
    assert.match(updater, /checkForUpdates[\s\S]*catch\s*\(Throwable/, 'checkForUpdates 必须捕获 Throwable 兜底');
    assert.match(updater, /postUpdateNotification[\s\S]*catch\s*\(Throwable/, 'postUpdateNotification 必须捕获 Throwable 兜底');

    const mainActivity = read('android/app/src/main/java/space/lanmao/app/MainActivity.java');
    assert.ok(mainActivity.includes('检查版本更新'), '更多菜单必须提供“检查版本更新”入口');
    assert.ok(mainActivity.includes('AppUpdateChecker.checkForUpdates(this,false)'), 'MainActivity 启动与恢复时应触发节流自动更新检测');
    assert.ok(mainActivity.includes('AppUpdateChecker.checkForUpdates(this,true)'), '点击“检查版本更新”应触发立即检测');
    assert.ok(mainActivity.includes('AppUpdateChecker.dismissDialog()'), 'onDestroy 必须安全关闭更新弹窗避免窗口泄漏');
});


test('安卓更新按可用安装包判断，网页先发布、附件未就绪和查询失败不会误报', t => {
    const result = runAppUpdatePolicy();
    if (result.skip) return t.skip(result.skip);
    assert.match(result.stdout, /AppUpdatePolicy OK/);
});

test('Android 省电控制：纯专注计时释放 WakeLock、隐藏标签页通知显隐、后台仅暂停空闲 WebView', () => {
    const f = createBridgeFixture();
    f.windowObj.LanmaoNativeBridge.setTabVisible(false);
    assert.equal(f.rootEl.dataset.shellPaneActive, '0');
    assert.deepEqual(f.dispatched.filter(t => t === 'lanmao-pane-visibility'), ['lanmao-pane-visibility']);
    // 重复设置同一状态不重复派发事件
    f.windowObj.LanmaoNativeBridge.setTabVisible(false);
    assert.equal(f.dispatched.filter(t => t === 'lanmao-pane-visibility').length, 1);

    let lastActive = null;
    f.windowObj.addEventListener('lanmao-pane-visibility', ev => { lastActive = ev.detail?.active; });
    f.windowObj.LanmaoNativeBridge.setTabVisible(true);
    assert.equal(f.rootEl.dataset.shellPaneActive, '1');
    assert.equal(lastActive, true);

    const service = read('android/app/src/main/java/space/lanmao/app/LanmaoForegroundService.java');
    assert.match(service, /if\s*\(\s*ambientPlaying\s*\)\s*\{\s*acquireWakeLock\(\);\s*\}\s*else\s*\{\s*releaseWakeLock\(\);\s*\}/);

    const mainActivity = read('android/app/src/main/java/space/lanmao/app/MainActivity.java');
    assert.ok(mainActivity.includes('notifyTabVisibility(prev,false)'), '切离标签页时必须通知网页进入隐藏态');
    assert.ok(mainActivity.includes('notifyTabVisibility(next,foreground)'), '切入标签页时必须同步真实前后台显隐');
    assert.ok(mainActivity.includes('notifyTabVisibility(current,true)'), 'onResume 时必须恢复激活标签页可见态');
    assert.match(mainActivity, /protected void onStop\(\)[\s\S]*notifyTabVisibility\(activeWebView\(\),false\)[\s\S]*!isTabBusyInBackground\(i\)[\s\S]*tabViews\[i\]\.onPause\(\)/, 'onStop 时仅暂停非忙闲置 WebView');
});

test('Android 更新优先国内直连发行元数据并兜底切换站点 APK 下载，CI 生成元数据并自适应 apksigner', () => {
    const updater = read('android/app/src/main/java/space/lanmao/app/AppUpdateChecker.java');
    assert.ok(updater.includes('SITE_RELEASE_URL') && updater.includes('https://lanmaospace-app.pages.dev/lanmaospace-release.json'));
    const fetchIdx = updater.indexOf('private static AppUpdatePolicy fetchUpdateStatus(');
    const siteCallIdx = updater.indexOf('fetchJson(SITE_RELEASE_URL', fetchIdx);
    const ghCallIdx = updater.indexOf('fetchJson(GITHUB_LATEST_RELEASE_URL', fetchIdx);
    assert.ok(siteCallIdx > fetchIdx && ghCallIdx > siteCallIdx, '更新检查必须先查询国内站点 release.json 再兜底 GitHub');
    assert.ok(updater.includes('url = DEFAULT_APK_DOWNLOAD_URL;'), '即使回退 GitHub Release 元数据也应走站点代理下载 APK');

    const policy = read('android/app/src/main/java/space/lanmao/app/AppUpdatePolicy.java');
    assert.ok(policy.includes('isTrustedReleaseDownload'));

    const workflow = read('.github/workflows/build-apk.yml');
    assert.ok(workflow.includes('node --test tests/android-native-bridge.test.mjs tests/android-sync.test.mjs'));
    assert.ok(workflow.includes('lanmaospace-release.json'));
    assert.ok(workflow.includes('find "$ANDROID_HOME/build-tools"'), 'build-apk.yml 必须支持动态查找 apksigner');
});
