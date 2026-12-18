import {strict as assert} from 'node:assert';
import test from 'node:test';
import {readerAccountStorage} from '../lib/reader-account.mjs';
import {
    HIGHLIGHT_LIMIT, appendAnnotations, changeHighlights, hasTextChapters, parseAnnotations,
    readAnnotations, readerLayout, validPosition, readProgress, saveReadingPosition,
} from '../lib/reader-records.mjs';

const mark = id => ({id,exact:'摘录'+id,chapterIndex:0});
function setup() {
    const disk = new Map();
    const storage = {
        getItem:key=>disk.get(key) ?? null,
        setItem:(key,value)=>disk.set(key, value),
        removeItem:key=>disk.delete(key),
    };
    function options(uid = 'me') {
        return {uid, active:()=>true, key:'notes', storage:readerAccountStorage(storage, uid)};
    }
    return {disk,options};
}

test('阅读进度在两个存储键间选较新的有效记录，不接受错书和非法页码', () => {
    const {options} = setup();
    const {storage} = options();
    storage.setItem('positions', JSON.stringify({a:{page:60,timestamp:6}, b:{page:3,timestamp:3},
        c:{bookId:'a',page:90,timestamp:10}, d:{page:-1,timestamp:11}}));
    storage.setItem('recent', JSON.stringify({bookId:'a',page:80,timestamp:8}));
    let snapshot = readProgress(storage, 'recent', 'positions');
    assert.equal(snapshot.last.page, 80);
    assert.equal(snapshot.byBook.a.page, 80);
    assert.deepEqual(Object.keys(snapshot.byBook), ['a', 'b']);
    storage.setItem('recent', JSON.stringify({bookId:'b',page:5,timestamp:4}));
    snapshot = readProgress(storage, 'recent', 'positions');
    assert.equal(snapshot.last.bookId, 'a');
    assert.equal(snapshot.byBook.b.page, 5);
});

test('换书时分书存储写满，利用最近位置兜底且不挤掉其他书的唯一副本', () => {
    const {options} = setup();
    const {storage} = options();
    const pending = new Map();
    const save = (disk, bookId, page) => saveReadingPosition(disk, 'recent', 'positions', pending, {bookId, page, timestamp:page});
    const full = {...storage, setItem(key, value) {
        if (key === 'positions') throw Error('quota');
        storage.setItem(key, value);
    }};
    assert.equal(save(storage, 'a', 60), true);
    assert.equal(save(full, 'b', 70), false);
    assert.equal(readProgress(storage, 'recent', 'positions').last.bookId, 'b');
    assert.equal(save(full, 'c', 80), false);
    assert.equal(readProgress(storage, 'recent', 'positions').last.bookId, 'b');
    assert.equal(readProgress(storage, 'recent', 'positions', pending).last.bookId, 'c');
    assert.equal(save(storage, 'c', 81), true);
    assert.deepEqual(Object.keys(readProgress(storage, 'recent', 'positions').byBook), ['a','b','c']);
});

test('任一写入失败仍可找回新位置，恢复写入时保留其他书的进度和损坏原文', () => {
    for (const failed of ['recent', 'positions', 'both']) {
        const {options} = setup();
        const {storage} = options();
        const pending = new Map();
        const save = (disk, bookId, page) => saveReadingPosition(disk, 'recent', 'positions', pending, {bookId, page, timestamp:page});
        assert.equal(save(storage, 'a', 60), true);
        const blocked = {...storage, setItem(key, value) {
            if (key === failed || failed === 'both') throw Error('quota');
            storage.setItem(key, value);
        }};
        assert.equal(save(blocked, 'a', 80), false);
        assert.equal(readProgress(storage, 'recent', 'positions', pending).last.page, 80);
        if (failed !== 'both') assert.equal(readProgress(storage, 'recent', 'positions').byBook.a.page, 80);
        assert.equal(save(storage, 'b', 90), true);
        const {byBook, last} = readProgress(storage, 'recent', 'positions');
        assert.equal(byBook.a.page, 80);
        assert.equal(last.bookId, 'b');
        assert.equal(pending.size, 0);
        storage.setItem('positions', '{broken');
        assert.equal(save(storage, 'b', 95), false);
        assert.equal(storage.getItem('positions'), '{broken');
        assert.equal(readProgress(storage, 'recent', 'positions').last.page, 95);
    }
});

test('划线从最新本机记录增删、恢复，保留另一页的操作并隔离账号', async () => {
    const {options} = setup();
    const a = options(), b = options(), other = options('other');
    const add = (scope,id,bookId='prince') => changeHighlights(scope, {kind:'add', bookId,mark:mark(id)});
    await add(a,'first');
    await add(b,'second');
    await add(other,'private');
    await add(b,'third','new');
    await changeHighlights(a,{kind:'remove',bookId:'prince',id:'first'});
    await add(b,'fourth');
    assert.deepEqual(readAnnotations(a.storage,a.key,true),{prince:[mark('fourth'),mark('second')],new:[mark('third')]});
    await changeHighlights(a,{kind:'deleteBook',bookId:'prince'});
    assert.deepEqual(readAnnotations(b.storage,b.key,true),{new:[mark('third')]});
    assert.deepEqual(readAnnotations(other.storage,other.key,true),{prince:[mark('private')]});
});

test('等候锁期间退出登录，或本机读写失败，不能继续覆盖划线', async () => {
    const {options,disk} = setup();
    const scope = options();
    await changeHighlights(scope,{kind:'add',bookId:'first',mark:mark('a')});
    const before = new Map(disk);
    const remove = {kind:'deleteBook',bookId:'first'};
    let running = true;
    const locks = {async request(name,fn) {
        assert.equal(name,'notes:account:me');
        running = false;
        return fn();
    }};
    assert.equal(await changeHighlights({...scope,locks,active:()=>running},remove), null);
    for (const method of ['getItem','setItem']) {
        const storage = {...scope.storage,[method](){ throw Error('blocked'); }};
        await assert.rejects(changeHighlights({...scope,storage},remove),/blocked/);
    }
    assert.deepEqual(disk, before);
});

test('重复划线保留原文，明确计数超限、重复和不合格条目，不截短已有列表', async () => {
    const {options} = setup();
    const scope = options();
    const existing = Array.from({length:HIGHLIGHT_LIMIT-1},(_,i)=>mark(String(i)));
    scope.storage.setItem(scope.key, JSON.stringify({one:existing}));
    const incoming = {one:[{...mark('1'),exact:'不能替换'},null,mark('last'),mark('extra'),mark('extra')],two:[mark('b')]};
    const {stats,map} = await changeHighlights(scope,{kind:'restore',records:incoming});
    assert.deepEqual(stats,{added:2,invalid:1,excess:1,duplicate:2});
    assert.equal(map.one.length,500);
    assert.equal(map.one[1].exact,'摘录1');
    assert.equal(map.one.at(-1).id,'last');
    const res = await changeHighlights(scope,{kind:'add',bookId:'one',mark:mark('more')});
    assert.equal(res.full,true);
    const older = {prince:[...existing,mark('more'),mark('last')]};
    assert.equal(appendAnnotations(older,{prince:[mark('over')]},true).excess,1);
    assert.equal(older.prince.length,501);
});

test('本机标注部分异常时仍能读取其余记录，禁止写回不完整的副本', async () => {
    const {options} = setup();
    const scope = options();
    const raw = JSON.stringify({a:[mark('good'), {id:'bad',exact:4},null],b:'bad'});
    scope.storage.setItem(scope.key,raw);
    let skipped;
    assert.deepEqual(parseAnnotations(raw,true,n=>{skipped=n;}),{a:[mark('good')]});
    assert.equal(skipped,3);
    await assert.rejects(changeHighlights(scope,{kind:'add',bookId:'a',mark:mark('new')}));
    assert.equal(scope.storage.getItem(scope.key),raw);
    assert.throws(()=>readAnnotations({getItem:()=>'{broken'},'key',true));
});

test('书架恢复只接受有效排版，保留本机硬件开关，兼容单独的老版滚动设置', () => {
    const {layout,invalid} = readerLayout({
        fontSize:500, lineHeight:-1,theme:'dark',mode:'flip',animMode:'scroll',
        soundEnabled:false,volumeKeyEnabled:true,unknown:'ignored',
    });
    assert.deepEqual(layout,{theme:'dark',mode:'scroll',animMode:'scroll'});
    assert.deepEqual(invalid,['fontSize','lineHeight']);
    assert.deepEqual(readerLayout({mode:'flip'}).layout,{mode:'flip',animMode:'slide'});
    assert.deepEqual(readerLayout({fontSize:28,lineHeight:1.4,paraSpacing:'1.4em'}).layout,{fontSize:28,lineHeight:1.4,paraSpacing:'1.4em'});
    for (const item of [[],null,'broken']) assert.deepEqual(readerLayout(item).layout,{});
});

test('阅读位置拒绝无效页码和超出范围的比例，正文不能全空或缺章', () => {
    assert.ok(validPosition({chapterIndex:0,scrollRatio:1}));
    assert.ok(validPosition({page:1}));
    for (const item of [null,{}, {page:0}, {chapterIndex:-1},{page:2,scrollRatio:1.2}, {page:1,timestamp:'now'}]) {
        assert.equal(validPosition(item),false);
    }
    assert.ok(hasTextChapters([{content:'旧版正文'},{content:['正文二']}]));
    for (const items of [[],[{}],[{content:['']}],[{content:'已读'},{_lazy:true,content:[]}],[{content:[null]}]]) {
        assert.equal(hasTextChapters(items),false);
    }
});
