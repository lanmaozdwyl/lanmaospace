import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {planStudy} from '../study/helper.mjs';
import {dayAt} from '../lib/focus.mjs';
import {readerAccountKey, READER_PROGRESS_KEY, READER_BOOK_PROGRESS_KEY} from '../lib/reader-account.mjs';
import {readProgress} from '../lib/reader-records.mjs';

const source = readFileSync(new URL('../study/study.js', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '')
    .replace(/^initStudyNotes\(\(\) => import\(.+$/m, 'initStudyNotes(async () => ({attachStudyHelper}));');
const now = new Date(2026, 10, 26, 15).getTime();

async function fixture(user, storage, at = now) {
    const listeners = {};
    let authChanged;
    let clock = at;
    const fields = {disabled: true};
    const status = {};
    const elements = Object.fromEntries(['goal', 'review', 'next'].map(name => [name, {name, value: ''}]));
    const form = {elements, addEventListener: (type, handler) => { listeners[type] = handler; },
        reset() { for (const input of Object.values(elements)) input.value = ''; }};
    const nodes = {'study-form': form, 'study-fields': fields, 'study-status': status};
    const node = id => nodes[id] ??= {
        hidden: true, value: '', textContent: '', children: [],
        addEventListener(type, handler) { listeners[id + type] = handler; },
        replaceChildren() { this.children = []; },
        append(item) { this.children.push(item); },
    };
    await vm.runInNewContext(source, {
        attachStudyHelper: () => () => {}, crypto: globalThis.crypto, dayAt, readerAccountKey, READER_PROGRESS_KEY, READER_BOOK_PROGRESS_KEY, readProgress, Date: {now: () => clock},
        document: {getElementById: node, createElement: () => ({})},
        window: {addEventListener(type, handler) { listeners[type] = handler; }}, navigator: {},
        localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
            removeItem: key => storage.delete(key), get length() { return storage.size; }, key: index => [...storage.keys()][index] ?? null},
        getCachedSession: ({client}) => client.auth.getSession(),
        getSupabase: async () => ({auth: {
            getSession: async () => ({data: {session: user ? {user: {id: user}} : null}}),
            onAuthStateChange(callback) { authChanged = callback; },
        }}),
    });
    return {click: id => listeners[id + "click"](), fields, status, elements, node, save: () => listeners.submit({preventDefault() {}}),
        setClock: time => { clock = time; },
        changeStorage: key => listeners.storage({key}),
        input(name, value, hasBeforeInput = true) {
            const target = elements[name];
            if (hasBeforeInput) listeners.beforeinput({target});
            target.value = value;
            listeners.input({target});
        },
        useSaved: () => listeners['study-use-savedclick'](), signOut: () => authChanged('SIGNED_OUT')};
}

test('学习页只接续当前账号的阅读进度，切换账号和退出时清除旧入口', async () => {
    const storage = new Map();
    const key = readerAccountKey(READER_PROGRESS_KEY, 'a');
    storage.set(key, JSON.stringify({bookId: 'private&reader'}));
    const owner = await fixture('a', storage);
    const other = await fixture('b', storage);
    const link = 'study-continue-reading';
    assert.equal(owner.node(link).href, '/reader.html?book=private%26reader');
    assert.equal(other.node(link).href, '/reader.html');
    storage.set(key, JSON.stringify({bookId: 'another'}));
    owner.changeStorage(key);
    assert.equal(owner.node(link).href, '/reader.html?book=another');
    const positions = readerAccountKey(READER_BOOK_PROGRESS_KEY, 'a');
    storage.set(positions, JSON.stringify({latest: {page: 80, timestamp: 95}}));
    owner.changeStorage(positions);
    assert.equal(owner.node(link).href, '/reader.html?book=latest');
    owner.signOut();
    assert.equal(owner.node(link).href, '/reader.html');
});
test('页面一直打开时，午夜后新输入写入新一天，旧草稿可留在原日期', async () => {
    const storage = new Map();
    const before = new Date(2026, 10, 26, 23, 59).getTime();
    const after = before + 120000;
    const newDraft = await fixture('a', storage, before);
    newDraft.setClock(after);
    newDraft.input('goal', '今天的目标', false);
    await newDraft.save();
    const prefix = 'lanmao_study_notes_v1_a_';
    assert.equal(storage.has(prefix + dayAt(before)), false);
    assert.equal(JSON.parse(storage.get(prefix + dayAt(after))).goal, '今天的目标');

    const oldDraft = await fixture('a', storage, before);
    oldDraft.input('review', '昨天的复盘');
    oldDraft.setClock(after);
    oldDraft.input('next', '下次复习');
    assert.match(oldDraft.status.textContent, new RegExp(dayAt(before)));
    await oldDraft.save();
    assert.equal(JSON.parse(storage.get(prefix + dayAt(before))).review, '昨天的复盘');
    assert.equal(JSON.parse(storage.get(prefix + dayAt(before))).next, '下次复习');
    assert.match(oldDraft.status.textContent, /已切换至/);
    assert.equal(oldDraft.elements.goal.value, '今天的目标');
    assert.equal(oldDraft.elements.review.value, '');
    assert.match(oldDraft.node('study-previous-next').textContent, /下次复习/);
});

test('学习页按账号和日期保存记录，退出清空可见值，访客无编辑入口', async () => {
    const storage = new Map();
    const owner = await fixture('account-a', storage);
    owner.elements.goal.value = '读完方法部分';
    owner.elements.review.value = '能复述采样流程';
    owner.save();
    assert.match(owner.status.textContent, /已保存/);
    assert.equal(JSON.parse(storage.get('lanmao_study_notes_v1_account-a_' + dayAt(now))).goal, '读完方法部分');
    assert.equal((await fixture('account-a', storage)).elements.review.value, '能复述采样流程');
    assert.equal((await fixture('account-b', storage)).elements.goal.value, '');
    assert.equal((await fixture(null, storage)).fields.disabled, true);
    owner.signOut();
    assert.equal(owner.fields.disabled, true);
    assert.equal(owner.elements.goal.value, '');
});

test('学习页本地存储写入失败时保留表单内容并提示', async () => {
    const storage = new Map();
    storage.set = () => { throw new Error('Quota'); };
    const f = await fixture('test', storage);
    f.elements.review.value = '复盘测试';
    f.save();
    assert.equal(f.elements.review.value, '复盘测试');
    assert.match(f.status.textContent, /保存失败/);
});

test('次日显示上次起点及复盘历史，今天字段独立，其他账号看不到记录', async () => {
    const storage = new Map();
    const yesterday = await fixture('a', storage);
    yesterday.elements.next.value = '继续看结果部分';
    yesterday.elements.review.value = '能说明对照组';
    await yesterday.save();
    const tomorrow = now + 86400000;
    const page = await fixture('a', storage, tomorrow);
    assert.equal(page.elements.next.value, '');
    assert.equal(page.node('study-history-day').value, dayAt(now));
    assert.equal(page.node('study-history-review').textContent, '能说明对照组');
    assert.match(page.node('study-previous-next').textContent, /继续看结果部分/);
    const other = await fixture('b', storage, tomorrow);
    assert.equal(other.node('study-history').hidden, true);
    page.signOut();
    assert.equal(page.node('study-history-review').textContent, '');
});

test('不同标签页的独立字段合并，同一字段冲突保留本机已保存值和本页草稿', async () => {
    const storage = new Map();
    const first = await fixture('a', storage);
    const second = await fixture('a', storage);
    first.elements.goal.value = '阅读方法';
    await first.save();
    second.elements.review.value = '写形成性反思';
    await second.save();
    assert.equal(second.elements.goal.value, '阅读方法');
    const key = 'lanmao_study_notes_v1_a_' + dayAt(now);
    assert.equal(JSON.parse(storage.get(key)).review, '写形成性反思');
    first.elements.goal.value = '新的阅读计划';
    await first.save();
    second.elements.goal.value = '另一份草稿';
    second.elements.next.value = '看附录';
    await second.save();
    assert.match(second.status.textContent, /其他标签页/);
    assert.equal(second.elements.goal.value, '另一份草稿');
    assert.equal(JSON.parse(storage.get(key)).goal, '新的阅读计划');
    second.useSaved();
    await second.save();
    assert.equal(JSON.parse(storage.get(key)).next, '看附录');
    assert.equal(JSON.parse(storage.get(key)).goal, '新的阅读计划');
});

test('前一日草稿刷新后可恢复或丢弃，另一个账号看不到', async () => {
    const storage = new Map();
    const first = await fixture('a', storage);
    first.input('review','待复习');
    assert.equal((await fixture('b',storage)).node('study-draft').hidden,true);
    const next = await fixture('a',storage,now+86400000);
    assert.equal(next.elements.review.value,'');
    next.click('study-restore');
    assert.equal(next.elements.review.value,'待复习');
    await next.save();
    assert.equal(JSON.parse(storage.get('lanmao_study_notes_v1_a_'+dayAt(now))).review,'待复习');
    first.input('next','明天');
    const last = await fixture('a',storage);
    last.click('study-discard');
    assert.equal(last.node('study-draft').hidden,true);
});

test('学习安排含休息且总时长精确，拒绝无效输入', () => {
    for (const mode of ['read','practice','review']) {
        for (let minutes = 5; minutes <= 180; minutes++) {
            const plan = planStudy(mode, minutes);
            assert.equal(plan.reduce((total, step) => total + step.minutes, 0), minutes);
            assert.ok(plan.every(step => step.minutes > 0 && step.minutes <= 30));
        }
    }
    for (const invalid of [0,4,181,NaN,20.5]) assert.deepEqual(planStudy('read',invalid),[]);
    assert.deepEqual(planStudy('other',30),[]);
});

test('复习卡按账号和本地日期排序，只取到期的题目', async () => {
    const {dueAfter,dueCards,cardPrefix}=await import('../lib/review-cards.mjs');
    assert.equal(dueAfter(1,new Date(2026,11,31,23,55)),'2027-01-01');
    const map=new Map();
    for(const [user,id,due] of [['a','1','2026-12-03'],['a','2','2026-12-01'],['b','3','2026-11-01'],['a','4','2026-12-02']]){
        map.set(cardPrefix(user)+id,JSON.stringify({question:id,quote:'摘录',due}));
    }
    const storage={length:map.size,key:i=>[...map.keys()][i],getItem:k=>map.get(k)};
    assert.deepEqual(dueCards(storage,'a','2026-12-02').map(r=>r.card.question),['2','4']);
});

test('学习备份只含当前账号，恢复保留本机修改且重复导入不会增加卡片',async()=>{
    const {exportLearning,restoreLearning}=await import('../lib/study-backup.mjs');
    const memory=()=>{const m=new Map();return {get length(){return m.size;},key:i=>[...m.keys()][i],getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)};};
    const a=memory(),b=memory(),id=crypto.randomUUID();
    a.setItem('lanmao_review_card:a:'+id,JSON.stringify({question:'问题',quote:'原句',book:'prince',due:'2026-12-04',archived:true}));
    a.setItem('lanmao_study_notes_v1_a_2026-12-02',JSON.stringify({goal:'旧',review:'复盘',next:'读完'}));
    a.setItem('lanmao_study_notes_v1_b_2026-12-02',JSON.stringify({goal:'他人',review:'',next:''}));
    const rows=exportLearning(a,'a');
    assert.equal(rows.length,2);
    b.setItem('lanmao_study_notes_v1_new_2026-12-02',JSON.stringify({goal:'本机',review:'',next:''}));
    assert.deepEqual(restoreLearning(b,'new',rows),{added:1,kept:1,failed:0});
    assert.deepEqual(restoreLearning(b,'new',rows),{added:0,kept:2,failed:0});
    assert.equal(JSON.parse(b.getItem('lanmao_review_card:new:'+id)).archived,true);
    assert.equal(JSON.parse(b.getItem('lanmao_study_notes_v1_new_2026-12-02')).goal,'本机');
});

test('学习备份只扫描本机键一次，仍能导出跨分组资料',async()=>{
    const {exportLearning}=await import('../lib/study-backup.mjs');
    const keys=['other','lanmao_study_schedule:u','lanmao_study_notes_v1_u_2026-12-02'];
    let scans=0;
    const storage={length:keys.length,key:i=>{scans++;return keys[i];},getItem:()=>'{}'};
    assert.deepEqual(exportLearning(storage,'u').map(row=>row.type),['schedule','note']);
    assert.equal(scans,keys.length);
});

test('review practice keeps original questions, undated legacy answers and five recent attempts',async()=>{
    const {practiceFor,recordPractice,dueAfter}=await import('../lib/review-cards.mjs');
    const card={question:'原问题',response:'旧回答'};
    const now=new Date(2026,11,3,12);
    assert.equal(practiceFor(card).kind,'explain');
    card.practice='compare';
    recordPractice(card,false,'新回答','apply','请举例',now);
    assert.equal(card.due,dueAfter(1,now));
    assert.deepEqual(card.history[0],{answer:'旧回答'});
    assert.equal(card.history[1].practice,'compare');
    assert.equal(practiceFor(card).kind,'example');
    assert.equal(practiceFor(card).question,'请举例');
    recordPractice(card,true,'','','',now);
    assert.equal(card.history[2].question,'请举例');
    assert.equal(card.history[2].answer,'');
    assert.equal(card.response,'新回答');
    assert.equal(practiceFor(card).question,'原问题');
    assert.equal(practiceFor(card).kind,'compare');
    for(let i=0;i<6;i++)recordPractice(card,false,String(i),'recall','',now);
    assert.equal(practiceFor(card).kind,'explain');
    assert.deepEqual(card.history.map(row=>row.answer),['1','2','3','4','5']);
});

test('旧记录损坏不阻止找回当前账号的有效草稿或查看更早的起点',async()=>{
    const prefix='lanmao_study_notes_v1_a_';
    const storage=new Map([[prefix+'2026-11-25','bad'],[prefix+'2026-11-24',JSON.stringify({goal:'',review:'',next:'阅读第二章'})]]);
    const original=await fixture('a',storage);
    original.input('review','待整理');
    const next=await fixture('a',storage);
    assert.equal(next.node('study-draft').hidden,false);
    assert.match(next.node('study-previous-next').textContent,/阅读第二章/);
    assert.equal(next.node('study-history-next').textContent,'无法读取');
    next.click('study-restore');
    await next.save();
    assert.equal(JSON.parse(storage.get(prefix+dayAt(now))).review,'待整理');
    assert.equal(storage.get(prefix+'2026-11-25'),'bad');
});
test('当天损坏时空白提交不会覆盖原记录，重新填写后保留原文并按账号导出',async()=>{
    const {exportLearning}=await import('../lib/study-backup.mjs');
    const key='lanmao_study_notes_v1_a_'+dayAt(now);
    const damaged='{"goal":"未完成';
    const storage=new Map([[key,damaged]]);
    const page=await fixture('a',storage);
    assert.match(page.status.textContent,/无法读取/);
    await page.save();
    assert.equal(storage.get(key),damaged);
    page.input('goal','新计划');
    await page.save();
    assert.equal(JSON.parse(storage.get(key)).goal,'新计划');
    assert.match(page.status.textContent,/单独保留/);
    const wrapper={get length(){return storage.size;},key:i=>[...storage.keys()][i],getItem:k=>storage.get(k)??null};
    const rows=exportLearning(wrapper,'a');
    assert.deepEqual(rows.filter(row=>row.raw),[{type:'note',id:dayAt(now),raw:damaged}]);
    assert.equal(rows.find(row=>row.value).value.goal,'新计划');
    assert.equal(exportLearning(wrapper,'b').length,0);
});
test('不能保留原始记录或读取存储时，停止替换和备份，不误报成功',async()=>{
    const {exportLearning}=await import('../lib/study-backup.mjs');
    const key='lanmao_study_notes_v1_a_'+dayAt(now);
    const storage=new Map([[key,'{old']]);
    const set=storage.set.bind(storage);
    storage.set=(k,v)=>{if(k.startsWith('lanmao_study_recovery_v1_'))throw Error('full');return set(k,v);};
    const page=await fixture('a',storage);
    page.input('review','先保留');
    await page.save();
    assert.equal(storage.get(key),'{old');
    assert.match(page.status.textContent,/保存失败/);
    assert.equal(page.elements.review.value,'先保留');
    assert.throws(()=>exportLearning({length:1,key:()=>key,getItem:()=>{throw Error('blocked');}},'a'),/blocked/);
});
