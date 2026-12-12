// 留言板点赞的前端行为。guestbook.js 是真模块，这里用 vm + 一套最小假 DOM 跑起来，
// 因为字符串断言只能证明"代码里写过这句话"，证不了点一下数字真的会变、失败真的会退回去。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../guestbook.js', import.meta.url), 'utf8')
    .replace(/^import .*from ['"]\.\/lib\/supabase-client\.js['"];?$/m, '')
    .replace(/^import .*from ['"]\.\/lib\/avatar\.mjs['"];?$/m, '');

class El {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.childNodes = this.children;
        this.textContent = '';
        this.style = {};
        this.className = '';
        this.dataset = {};
        this.attrs = {};
        this.listeners = {};
        this.disabled = false;
        this.hidden = false;
        this.value = '';
        this.parent = null;
    }
    get textContent() {
        return this.children.length ? this.children.map(child => child.textContent).join(' ') : this._text ?? '';
    }
    set textContent(value) { this._text = String(value); this.children = []; }
    append(...items) {
        for (const item of items) { item.parent = this; this.children.push(item); }
    }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    remove() { this.removed = true; if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    get classList() {
        const owner = this;
        return {
            toggle: (name, force) => {
                const on = force === undefined ? !owner.matches(`.${name}`) : Boolean(force);
                if (on) owner.className = `${owner.className} ${name}`.trim();
                else owner.className = owner.className.split(/\s+/).filter(c => c && c !== name).join(' ');
            },
            add: name => owner.classList.toggle(name, true),
            contains: name => owner.matches(`.${name}`),
        };
    }
    setAttribute(name, value) { this.attrs[name] = String(value); }
    getAttribute(name) { return this.attrs[name]; }
    closest(selector) {
        let node = this;
        while (node) {
            if (node.className.split(' ').includes(selector.replace('.', ''))) return node;
            node = node.parent;
        }
        return null;
    }
    matches(selector) { return this.className.split(' ').includes(selector.replace('.', '')); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
        const out = [];
        const walk = node => {
            for (const child of node.children) {
                if (child.matches?.(selector)) out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }
    // 真 DOM 的 click 会冒泡，点赞用的是 #messagesList 上的事件委托；假 DOM 不冒泡
    // 就会让"点一下没反应"这类 bug 悄悄过关，所以这里必须一路往上传。
    async fire(name, event = {}) {
        const evt = { target: event.target || this, ...event };
        evt.target = event.target || this;
        let node = this;
        while (node) {
            for (const fn of node.listeners?.[name] || []) await fn(evt);
            node = node.parent;
        }
    }
}

function fixture({ messages, likeState, likeError = null, setLikeError = null, session = { user: { id: 'guest' } }, reduceMotion = false, deferLike = false, submitError = null, submitResult = null, deferSupabase = false, deferList = false, deferSubmit = false, supabaseError = null, seedDraft = null, seedStore = null }) {
    const ids = {};
    const calls = [];
    const animateCount = { value: 0 };
    const authListeners = [];
    let currentSession = session;
    let resolveDeferredLike = null;
    let resolveDeferredSupabase = null;
    let rejectDeferredSupabase = null;
    let resolveDeferredList = null;
    let resolveDeferredSubmit = null;
    const make = tag => { const el = new El(tag); return el; };
    const list = make('div');
    const status = make('p');
    ids.messagesList = list;
    ids.guestbookStatus = status;
    ids.messageForm = make('form');
    ids.messageForm.reset = () => {
        ids.name.value = '';
        ids.email.value = '';
        ids.message.value = '';
    };
    ids.name = make('input');
    ids.email = make('input');
    ids.message = make('textarea');
    ids.guestbookCharCount = make('span');
    ids.guestbookDraftNotice = make('p');
    ids.guestbookRetryBtn = make('button');
    const submitBtn = make('button');
    submitBtn.type = 'submit';
    ids.messageForm.querySelector = sel => sel === 'button[type="submit"]' ? submitBtn : null;

    const client = {
        auth: {
            getSession: async () => ({ data: { session: currentSession } }),
            onAuthStateChange: fn => {
                authListeners.push(fn);
                return { data: { subscription: { unsubscribe() {} } } };
            },
        },
        // 回退查表用的链式 builder：只有 guestbook_public_list 不可用时才会走到这里。
        from: () => {
            const builder = { eq: () => builder, order: () => builder, limit: () => builder };
            builder.select = () => Promise.resolve({ data: messages, error: null });
            builder.insert = (payload) => {
                calls.push({ name: 'insert:guestbook_messages', args: payload });
                return Promise.resolve({ error: null });
            };
            return builder;
        },
        rpc: async (name, args) => {
            // 摊平一份再记：args 是 vm 里造的对象，原型跟本 realm 不同，
            // deepStrictEqual 会因"不是同一个 Object.prototype"判定不等。
            calls.push({ name, args: { ...args } });
            if (name === 'guestbook_public_list') {
                if (deferList) {
                    return await new Promise(resolve => {
                        resolveDeferredList = (data = messages) => resolve({ data });
                    });
                }
                return { data: messages };
            }
            if (name === 'guestbook_like_state') {
                if (deferLike) {
                    return await new Promise(resolve => {
                        resolveDeferredLike = data => resolve({ data });
                    });
                }
                if (likeError) throw new Error('function public.guestbook_like_state() does not exist');
                return { data: likeState };
            }
            if (name === 'guestbook_set_like') {
                if (setLikeError) throw new Error(setLikeError);
                return { data: args.p_liked ? [{ like_count: 1, liked_by_me: true }] : [{ like_count: 0, liked_by_me: false }] };
            }
            if (name === 'guestbook_submit') {
                if (deferSubmit) {
                    await new Promise(resolve => { resolveDeferredSubmit = resolve; });
                }
                const err = typeof submitError === 'function' ? submitError(args) : submitError;
                if (err) return { data: null, error: err };
                const res = typeof submitResult === 'function' ? submitResult(args) : submitResult;
                return { data: res || [{ id: 'sub-1', created_at: '2026-12-08T00:00:00Z', deduplicated: false }], error: null };
            }
            throw new Error(`unexpected rpc ${name}`);
        }
    };
    const store = new Map();
    if (seedStore) {
        for (const [k, v] of Object.entries(seedStore)) {
            store.set(k, typeof v === 'string' ? v : JSON.stringify(v));
        }
    }
    if (seedDraft) {
        const uid = currentSession?.user?.id || 'guest';
        store.set(`lanmao_guestbook_draft_v1:account:${encodeURIComponent(uid)}`, typeof seedDraft === 'string' ? seedDraft : JSON.stringify(seedDraft));
    }
    const logs = [];
    const ctx = vm.createContext({
        document: {
            getElementById: id => ids[id] || null,
            createElement: make,
            addEventListener: () => {},
            querySelectorAll: () => [],
            querySelector: () => null,
        },
        window: { location: { pathname: '/index.html', replace: () => {} } },
        localStorage: {
            getItem: key => (store.has(key) ? store.get(key) : null),
            setItem: (key, value) => store.set(key, String(value)),
            removeItem: key => store.delete(key),
        },
        matchMedia: query => ({ matches: query.includes('reduce') && reduceMotion, addEventListener: () => {} }),
        getCachedSession: ({client}) => client.auth.getSession(),
        getSupabase: async () => {
            if (deferSupabase) {
                return await new Promise((resolve, reject) => {
                    resolveDeferredSupabase = () => resolve(client);
                    rejectDeferredSupabase = err => reject(err);
                });
            }
            const err = typeof supabaseError === 'function' ? supabaseError() : supabaseError;
            if (err) throw err;
            return client;
        },
        isConfigured: () => true,
        avatarDisplay: () => ({ type: 'emoji', emoji: '🐱', color: '#eee' }),
        avatarPublicUrl: () => 'https://example.invalid/a.png',
        fallbackAvatarDisplay: () => ({ type: 'emoji', emoji: '🙂', color: '#ddd' }),
        encodeURIComponent,
        console: { error: (...args) => logs.push(args.map(String).join(' ')), warn: () => {}, log: () => {} },
        setTimeout: fn => fn(),
        setInterval: () => 0,
        clearTimeout: () => {},
        Date,
        Event: class {},
        Set,
        Map,
        Intl,
        animateCounter: animateCount,
    });
    // animate() 只在元素上兜底实现，方便数调用次数、并保证 onfinish 不会自己把环摘掉。
    El.prototype.animate = function () {
        ctx.animateCounter.value += 1;
        return { finish() {} };
    };
    return {
        ids, list, status, calls, animateCount, logs, ctx, store, submitBtn,
        resolveLike: data => resolveDeferredLike?.(data),
        resolveSupabase: () => { deferSupabase = false; resolveDeferredSupabase?.(); },
        rejectSupabase: err => rejectDeferredSupabase?.(err),
        resolveList: data => { deferList = false; resolveDeferredList?.(data); },
        resolveSubmit: () => { deferSubmit = false; resolveDeferredSubmit?.(); },
        triggerAuth: (event, nextSession) => {
            currentSession = nextSession;
            for (const fn of authListeners) fn(event, nextSession);
        },
    };
}

async function boot(options) {
    const f = fixture(options);
    await vm.runInContext(`(async()=>{${source}\n})()`, f.ctx);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    return f;
}

const MESSAGE = [{ id: 'm1', name: '小蓝', message: '第一条留言', created_at: '2026-11-01T00:00:00Z' }];

test('点赞状态可用时，每条留言右下角出现一个按钮，带计数与按下状态', async () => {
    const f = await boot({ messages: MESSAGE, likeState: [{ id: 'm1', like_count: 3, liked_by_me: false }] });
    const button = f.list.querySelector('.guestbook-like');
    assert.ok(button, '没有渲染点赞按钮');
    assert.equal(button.attrs['aria-pressed'], 'false');
    assert.equal(button.querySelector('.guestbook-like-count').textContent, '3');
    assert.equal(button.dataset.id, 'm1');
});

test('guestbook_like_state 不存在时收起按钮，留言照常显示且不报错', async () => {
    const f = await boot({ messages: MESSAGE, likeState: null, likeError: true });
    assert.equal(f.list.querySelector('.guestbook-like'), null, '迁移没跑却还是画了按钮');
    assert.ok(f.list.textContent.includes('第一条留言'), '留言正文应该照常渲染');
});

test('点一下：数字先乐观加一、放动画，服务端回来后按真实计数收尾', async () => {
    const f = await boot({ messages: MESSAGE, likeState: [{ id: 'm1', like_count: 0, liked_by_me: false }] });
    const button = f.list.querySelector('.guestbook-like');
    const before = f.animateCount.value;
    await button.fire('click', { target: button });
    const call = f.calls.find(c => c.name === 'guestbook_set_like');
    assert.deepEqual(call.args, { p_message_id: 'm1', p_liked: true });
    assert.equal(button.querySelector('.guestbook-like-count').textContent, '1');
    assert.equal(button.attrs['aria-pressed'], 'true');
    assert.equal(button.querySelector('.guestbook-like-icon').textContent, '♥');
    assert.ok(f.animateCount.value > before, '点赞没有触发任何动画');
    assert.ok(button.children.some(child => child.className === 'guestbook-like-ring'), '没有加扩散环');
});

test('服务端拒绝时把数字退回去，不能让页面挂着一个不存在的赞', async () => {
    const f = await boot({
        messages: MESSAGE,
        likeState: [{ id: 'm1', like_count: 7, liked_by_me: false }],
        setLikeError: 'new row violates row-level security policy'
    });
    const button = f.list.querySelector('.guestbook-like');
    await button.fire('click', { target: button });
    assert.equal(button.querySelector('.guestbook-like-count').textContent, '7', '乐观加一之后没退回去');
    assert.equal(button.attrs['aria-pressed'], 'false');
    assert.equal(button.querySelector('.guestbook-like-icon').textContent, '♡');
    assert.match(f.status.textContent, /点赞没存上/);
    assert.equal(button.disabled, false, '请求结束后按钮要恢复可用');
});

test('同一条留言连点两次不会并发发两个请求', async () => {
    const f = await boot({ messages: MESSAGE, likeState: [{ id: 'm1', like_count: 0, liked_by_me: false }] });
    const button = f.list.querySelector('.guestbook-like');
    const first = button.fire('click', { target: button });
    await button.fire('click', { target: button });
    await first;
    assert.equal(f.calls.filter(c => c.name === 'guestbook_set_like').length, 1,
        '第一次请求还没回来就放行了第二次，会互相覆盖计数');
});

test('未登录点赞不做请求，只提示去登录，也不把人整页带走', async () => {
    const f = await boot({ messages: MESSAGE, likeState: [{ id: 'm1', like_count: 2, liked_by_me: false }], session: null });
    const button = f.list.querySelector('.guestbook-like');
    await button.fire('click', { target: button });
    assert.equal(f.calls.some(c => c.name === 'guestbook_set_like'), false, '未登录却调了点赞接口');
    assert.match(f.status.textContent, /登录后/);
    assert.equal(button.querySelector('.guestbook-like-count').textContent, '2', '未登录不该改数字');
});

test('prefers-reduced-motion 下不改数字位置、不加扩散环', async () => {
    const f = await boot({ messages: MESSAGE, likeState: [{ id: 'm1', like_count: 0, liked_by_me: false }], reduceMotion: true });
    const button = f.list.querySelector('.guestbook-like');
    await button.fire('click', { target: button });
    assert.equal(f.animateCount.value, 0, '减弱动效偏好下仍然播了动画');
    assert.equal(button.children.some(child => child.className === 'guestbook-like-ring'), false);
    assert.equal(button.querySelector('.guestbook-like-count').textContent, '1', '状态本身还是要更新');
});

test('列表整体刷新用事件委托，不给每张卡片单独绑监听', async () => {
    const f = await boot({ messages: MESSAGE, likeState: [{ id: 'm1', like_count: 1, liked_by_me: false }] });
    assert.ok(f.list.listeners.click?.length === 1, '消息列表上应当只有一个 click 委托');
    assert.equal(f.list.querySelector('.guestbook-like').listeners.click, undefined);
});

test('点赞接口慢时先渲染留言正文，点赞回来后再原位补挂按钮', async () => {
    const f = await boot({ messages: MESSAGE, deferLike: true });
    assert.ok(f.list.textContent.includes('第一条留言'), '点赞尚未返回时留言正文必须先行显示');
    const cardBefore = f.list.children[0];
    assert.equal(cardBefore.querySelector('.guestbook-like'), null, '点赞尚未返回时先不显示点赞按钮');

    f.resolveLike([{ id: 'm1', like_count: 5, liked_by_me: true }]);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(f.list.children[0], cardBefore, '补挂点赞按钮时必须原位更新，不能重建列表节点');
    const btn = cardBefore.querySelector('.guestbook-like');
    assert.ok(btn, '点赞返回后应原位补上按钮');
    assert.equal(btn.querySelector('.guestbook-like-count').textContent, '5');
    assert.equal(btn.attrs['aria-pressed'], 'true');
});

test('留言提交失败后重试复用同一提交编号，成功后清空并启用新编号；缺 RPC 时回退 insert', async () => {
    let attempt = 0;
    const f = await boot({
        messages: MESSAGE,
        likeState: [],
        submitError: () => (++attempt === 1 ? { message: 'network timeout' } : null),
        submitResult: [{ id: 'sub-99', created_at: '2026-12-08T00:00:00Z', deduplicated: true }],
    });
    f.ids.name.value = '小蓝';
    f.ids.message.value = '弱网重试不重复';

    await f.ids.messageForm.fire('submit', { preventDefault() {} });
    const firstCall = f.calls.find(c => c.name === 'guestbook_submit');
    assert.ok(firstCall?.args?.p_client_submission_id, '首次提交必须生成固定提交编号');
    assert.equal(f.ids.guestbookRetryBtn.hidden, false);

    // 点击重试按钮触发再次提交，必须复用完全相同的 p_client_submission_id
    let retrySubmitPromise;
    f.ids.messageForm.requestSubmit = () => {
        retrySubmitPromise = f.ids.messageForm.fire('submit', { preventDefault() {} });
    };
    f.ids.guestbookRetryBtn.onclick();
    await retrySubmitPromise;

    const submitCalls = f.calls.filter(c => c.name === 'guestbook_submit');
    assert.equal(submitCalls.length, 2);
    assert.equal(submitCalls[1].args.p_client_submission_id, firstCall.args.p_client_submission_id, '同一份草稿重试必须沿用同一个提交编号');
    assert.match(f.status.textContent, /留言已提交/);
    assert.equal(f.store.has('lanmao_guestbook_draft_v1:account:guest'), false, '提交成功后必须清除草稿及编号');

    // 下一条新留言必须分配新编号（跳过 10s 节流仅用于测试验证）
    f.ctx.Date = { now: () => 9999999999999 };
    f.ids.name.value = '小蓝';
    f.ids.message.value = '全新留言';
    await f.ids.messageForm.fire('submit', { preventDefault() {} });
    const thirdCall = f.calls.filter(c => c.name === 'guestbook_submit')[2];
    assert.notEqual(thirdCall.args.p_client_submission_id, firstCall.args.p_client_submission_id, '新留言必须生成新编号');

    // 若线上尚未执行 guestbook-idempotent-submit.sql，缺函数时自动回退原有 insert
    const fFallback = await boot({
        messages: MESSAGE,
        likeState: [],
        submitError: { code: 'PGRST202', message: 'Could not find the function public.guestbook_submit' },
    });
    fFallback.ids.name.value = '访客';
    fFallback.ids.message.value = '回退测试';
    await fFallback.ids.messageForm.fire('submit', { preventDefault() {} });
    assert.ok(fFallback.calls.some(c => c.name === 'insert:guestbook_messages'), '缺少 guestbook_submit 时必须平滑回退到 insert');
    assert.match(fFallback.status.textContent, /留言已提交/);
});

test('修改留言后重试分配新提交编号，不沿用旧编号丢掉新编辑（含刷新恢复草稿）', async () => {
    const dbBySubId = new Map();
    let failAttempt = 0;
    const f = await boot({
        messages: MESSAGE,
        likeState: [],
        submitError: args => {
            // 模拟首次已写入数据库但网络回包丢失，第二次修改后再次丢包，第三次原样重试成功
            if (!dbBySubId.has(args.p_client_submission_id)) {
                dbBySubId.set(args.p_client_submission_id, {
                    name: args.p_name,
                    email: args.p_email,
                    message: args.p_message,
                });
            }
            failAttempt += 1;
            return failAttempt <= 2 ? { message: 'network timeout' } : null;
        },
        submitResult: args => [{
            id: `row-${args.p_client_submission_id}`,
            created_at: '2026-12-08T00:00:00Z',
            deduplicated: dbBySubId.has(args.p_client_submission_id),
        }],
    });

    f.ids.name.value = '小蓝';
    f.ids.message.value = '第一版留言';
    await f.ids.messageForm.fire('submit', { preventDefault() {} });
    assert.equal(f.ids.guestbookRetryBtn.hidden, false);

    // 用户修改留言文字并触发 input 后再次发送：必须建新编号，不能误命中旧编号并清空新稿
    f.ids.message.value = '修改后的新版留言';
    await f.ids.message.fire('input');
    const draftAfterEdit = JSON.parse(f.store.get('lanmao_guestbook_draft_v1:account:guest'));
    assert.equal(draftAfterEdit.submissionId, undefined, '编辑后草稿不应继续绑定旧提交编号');

    await f.ids.messageForm.fire('submit', { preventDefault() {} });
    const submitCalls = f.calls.filter(c => c.name === 'guestbook_submit');
    assert.equal(submitCalls.length, 2);
    const id1 = submitCalls[0].args.p_client_submission_id;
    const id2 = submitCalls[1].args.p_client_submission_id;
    assert.notEqual(id2, id1, '修改留言内容后重试必须使用新的提交编号');
    assert.equal(dbBySubId.get(id1).message, '第一版留言');
    assert.equal(dbBySubId.get(id2).message, '修改后的新版留言');

    // 第二版丢包后未改内容直接重试：应沿用第二版编号 id2
    let retryPromise;
    f.ids.messageForm.requestSubmit = () => {
        retryPromise = f.ids.messageForm.fire('submit', { preventDefault() {} });
    };
    f.ids.guestbookRetryBtn.onclick();
    await retryPromise;
    const allCalls = f.calls.filter(c => c.name === 'guestbook_submit');
    assert.equal(allCalls.length, 3);
    assert.equal(allCalls[2].args.p_client_submission_id, id2, '修改后未再变更的重试必须沿用新编号');
    assert.equal(f.store.has('lanmao_guestbook_draft_v1:account:guest'), false);

    // 刷新恢复草稿场景：未修改直接发送沿用原编号，修改昵称/邮箱/正文后即换新编号
    const seededId = '11111111-2222-4333-8444-555555555555';
    const fReloadSame = await boot({
        messages: MESSAGE,
        likeState: [],
        seedDraft: {
            userId: 'guest',
            name: '小蓝',
            email: 'a@example.invalid',
            message: '待恢复草稿',
            submissionId: seededId,
            submissionSnapshot: JSON.stringify({ name: '小蓝', email: 'a@example.invalid', message: '待恢复草稿' }),
        },
    });
    await fReloadSame.ids.messageForm.fire('submit', { preventDefault() {} });
    assert.equal(
        fReloadSame.calls.find(c => c.name === 'guestbook_submit').args.p_client_submission_id,
        seededId,
        '刷新恢复且内容未改时应沿用原提交编号'
    );

    const fReloadEdited = await boot({
        messages: MESSAGE,
        likeState: [],
        seedDraft: {
            userId: 'guest',
            name: '小蓝',
            email: 'a@example.invalid',
            message: '待恢复草稿',
            submissionId: seededId,
            submissionSnapshot: JSON.stringify({ name: '小蓝', email: 'a@example.invalid', message: '待恢复草稿' }),
        },
    });
    fReloadEdited.ids.name.value = '大蓝';
    await fReloadEdited.ids.messageForm.fire('submit', { preventDefault() {} });
    assert.notEqual(
        fReloadEdited.calls.find(c => c.name === 'guestbook_submit').args.p_client_submission_id,
        seededId,
        '恢复草稿后即使未触发 input 直接修改字段值再发，也必须生成新编号'
    );
});

test('弱网下页面刚打开即提交留言不刷新页面，加载期间保留草稿，就绪或重试后可继续发送', async () => {
    // 1) getSupabase() 尚未返回时点发送：阻止默认刷新、保留草稿、提示加载中
    const fEarly = fixture({ messages: MESSAGE, likeState: [], deferSupabase: true });
    await vm.runInContext(`(async()=>{${source}\n})()`, fEarly.ctx);
    fEarly.ids.name.value = '早起访客';
    fEarly.ids.message.value = '刚打开页面就发留言';
    let prevented = false;
    await fEarly.ids.messageForm.fire('submit', { preventDefault() { prevented = true; } });
    assert.equal(prevented, true, 'Supabase 初始化完成前提交也必须阻止原生表单刷新');
    assert.equal(fEarly.calls.length, 0, '初始化未完成前不应发出 RPC 请求');
    assert.equal(fEarly.ids.name.value, '早起访客');
    assert.equal(fEarly.ids.message.value, '刚打开页面就发留言');
    assert.equal(fEarly.store.has('lanmao_guestbook_draft_v1'), false, '未确认登录身份前不得写入无归属草稿键');
    assert.match(fEarly.status.textContent, /加载.*稍候/);

    // 初始化完成后确认身份并把早先输入落盘到本人草稿键，提示已就绪，再次提交成功
    fEarly.resolveSupabase();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.match(fEarly.status.textContent, /已就绪/);
    assert.equal(fEarly.store.has('lanmao_guestbook_draft_v1:account:guest'), true, '身份确认后应保存到本人草稿键');

    await fEarly.ids.messageForm.fire('submit', { preventDefault() {} });
    assert.equal(fEarly.calls.filter(c => c.name === 'guestbook_submit').length, 1);
    assert.match(fEarly.status.textContent, /留言已提交/);
    assert.equal(fEarly.store.has('lanmao_guestbook_draft_v1:account:guest'), false);

    // 2) getSupabase() 已就绪但留言列表仍在加载：提交表单无需等列表加载完成
    const fSlowList = fixture({ messages: MESSAGE, likeState: [], deferList: true });
    await vm.runInContext(`(async()=>{${source}\n})()`, fSlowList.ctx);
    await new Promise(resolve => setImmediate(resolve));
    fSlowList.ids.name.value = '访客乙';
    fSlowList.ids.message.value = '不等列表加载完也能发';
    let listPrevented = false;
    await fSlowList.ids.messageForm.fire('submit', { preventDefault() { listPrevented = true; } });
    assert.equal(listPrevented, true);
    assert.equal(fSlowList.calls.filter(c => c.name === 'guestbook_submit').length, 1);
    assert.match(fSlowList.status.textContent, /留言已提交/);
    fSlowList.resolveList(MESSAGE);
    await new Promise(resolve => setImmediate(resolve));

    // 3) 首次 getSupabase() 失败后网络恢复：点发送阻止刷新、自动重连并完成提交
    let failInit = true;
    const fRecover = await boot({
        messages: MESSAGE,
        likeState: [],
        supabaseError: () => (failInit ? new Error('sdk import failed') : null),
    });
    assert.match(fRecover.status.textContent, /加载失败/);
    fRecover.ids.name.value = '访客丙';
    fRecover.ids.message.value = '断网恢复后提交';
    let recoverPrevented = false;
    await fRecover.ids.messageForm.fire('submit', { preventDefault() { recoverPrevented = true; } });
    assert.equal(recoverPrevented, true, '初始化失败后点击发送仍须阻止页面刷新');
    assert.equal(fRecover.ids.guestbookRetryBtn.hidden, false);
    assert.equal(fRecover.ids.message.value, '断网恢复后提交', '失败后表单草稿正文必须保留');

    failInit = false;
    let retrySubmit;
    fRecover.ids.messageForm.requestSubmit = () => {
        retrySubmit = fRecover.ids.messageForm.fire('submit', { preventDefault() {} });
    };
    fRecover.ids.guestbookRetryBtn.onclick();
    await retrySubmit;
    assert.equal(fRecover.calls.filter(c => c.name === 'guestbook_submit').length, 1);
    assert.match(fRecover.status.textContent, /留言已提交/);
});

test('共用浏览器按账号隔离留言草稿：退出清空、切号不串草稿且不自动恢复无归属旧草稿', async () => {
    // 模拟同一浏览器残留旧版无归属草稿 + A 的草稿，B 登录时绝不能看到任何别人的草稿
    const seedStore = {
        lanmao_guestbook_draft_v1: { name: '无归属旧访客', email: 'old@example.invalid', message: '旧无归属草稿' },
        'lanmao_guestbook_draft_v1:account:user-a': {
            userId: 'user-a',
            name: '用户A',
            email: 'a@example.invalid',
            message: 'A未发送的秘密草稿',
        },
    };

    const fB = await boot({
        messages: MESSAGE,
        likeState: [],
        session: { user: { id: 'user-b' } },
        seedStore,
    });
    assert.equal(fB.ids.name.value, '', 'B 登录后不得填入 A 或旧无归属的昵称');
    assert.equal(fB.ids.email.value, '', 'B 登录后不得填入 A 或旧无归属的邮箱');
    assert.equal(fB.ids.message.value, '', 'B 登录后不得填入 A 或旧无归属的正文');

    // B 写了自己的草稿后触发退出登录：页面可见输入必须立即清零
    fB.ids.name.value = '用户B';
    fB.ids.message.value = 'B自己的草稿';
    await fB.ids.message.fire('input');
    assert.equal(fB.store.has('lanmao_guestbook_draft_v1:account:user-b'), true);

    fB.triggerAuth('SIGNED_OUT', null);
    assert.equal(fB.ids.name.value, '', '退出登录后必须清空表单昵称');
    assert.equal(fB.ids.message.value, '', '退出登录后必须清空表单正文');

    // 同页面切回用户 A 登录：只恢复 A 自己的草稿，且在未登录确认前不会提前恢复
    fB.triggerAuth('SIGNED_IN', { user: { id: 'user-a' } });
    assert.equal(fB.ids.name.value, '用户A');
    assert.equal(fB.ids.email.value, 'a@example.invalid');
    assert.equal(fB.ids.message.value, 'A未发送的秘密草稿');

    // 另一场景：未登录打开页面再登录为 B，只保持空白而不展示 A 或无归属草稿；再切换到 A 则恢复 A 的草稿
    const fAnonThenB = await boot({
        messages: MESSAGE,
        likeState: [],
        session: null,
        seedStore,
    });
    assert.equal(fAnonThenB.ids.message.value, '');
    fAnonThenB.triggerAuth('SIGNED_IN', { user: { id: 'user-b' } });
    assert.equal(fAnonThenB.ids.name.value, '');
    assert.equal(fAnonThenB.ids.message.value, '');
    fAnonThenB.triggerAuth('SIGNED_IN', { user: { id: 'user-a' } });
    assert.equal(fAnonThenB.ids.name.value, '用户A');
    assert.equal(fAnonThenB.ids.message.value, 'A未发送的秘密草稿');
});

test('慢网发送第一条留言期间继续打字，收到成功回执时不误清第二条新草稿并分配新编号', async () => {
    const f = await boot({
        messages: MESSAGE,
        likeState: [],
        session: { user: { id: 'user-slow' } },
        deferSubmit: true,
    });
    f.ids.name.value = '小蓝';
    f.ids.message.value = '第一条慢网留言';
    const firstSubmit = f.ids.messageForm.fire('submit', { preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));

    // 等待第一条响应期间，用户继续在输入框写了第二条内容
    f.ids.message.value = '等待期间新写的第二条留言';
    await f.ids.message.fire('input');

    // 第一条终于返回成功：绝不能清空用户正在写的新文字与对应本地草稿
    f.resolveSubmit();
    await firstSubmit;

    assert.equal(f.ids.name.value, '小蓝', '提交完成后不得把新编辑中的昵称清空');
    assert.equal(f.ids.message.value, '等待期间新写的第二条留言', '等待期间新输入的内容必须保留');
    const saved = JSON.parse(f.store.get('lanmao_guestbook_draft_v1:account:user-slow'));
    assert.equal(saved.message, '等待期间新写的第二条留言', '本地草稿也必须继续保留新内容');
    assert.match(f.status.textContent, /新输入的内容已为你保留/);

    // 紧接着发送第二条（跳过 10s 节流），必须用全新 submissionId 发送第二条文字
    f.ctx.Date = { now: () => 9999999999999 };
    const secondSubmit = f.ids.messageForm.fire('submit', { preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));
    f.resolveSubmit();
    await secondSubmit;

    const calls = f.calls.filter(c => c.name === 'guestbook_submit');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].args.p_message, '第一条慢网留言');
    assert.equal(calls[1].args.p_message, '等待期间新写的第二条留言');
    assert.notEqual(calls[1].args.p_client_submission_id, calls[0].args.p_client_submission_id);
    assert.equal(f.ids.message.value, '', '第二条期间未再改动，成功后应正常清空表单');
    assert.equal(f.store.has('lanmao_guestbook_draft_v1:account:user-slow'), false);
});


