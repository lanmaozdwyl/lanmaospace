import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {pathToFileURL,fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const core=await import(pathToFileURL(root+'/memo-core.mjs'));
const salt=new Uint8Array(16).fill(7), password='local-fixture-only';
const testKey=await core.deriveKey(password,salt);
const sample={title:'测试标题',body:'私密正文 <script>',tags:['实验','实验','计划'],pinned:true,trashedAt:null};
const id='12345678-1234-4234-8234-123456789abc';
async function archive(records) {
    const chunks=[];const writer=await core.backupWriter({async write(b){chunks.push(b);}},testKey,core.b64(salt),id);
    for(const r of records)await writer.record(r);
    return new Blob(chunks);
}
const records=[{kind:'manifest',notes:[{id:'n1',note:sample}],files:[{id:'f1',note_id:'n1',name:'测试.png',size:4,type:'image/png'}]},
    {kind:'file',id:'f1',data:core.b64(new Uint8Array([0,1,2,255]))},{kind:'end',notes:1,files:1}];
test('旧格式兼容，标签去重，完整加密字段往返',async()=>{
    const row=await core.seal(testKey,sample);assert(!row.ciphertext.includes('私密'));
    assert.deepEqual(core.normalizeNote(await core.open(testKey,row)),{...sample,tags:['实验','计划']});
    assert.deepEqual(core.normalizeNote({title:'old',body:'body'}),{title:'old',body:'body',tags:[],pinned:false,trashedAt:null});
});
test('错误口令不能解密',async()=>{const row=await core.seal(testKey,sample);await assert.rejects(core.open(await core.deriveKey('wrong',salt),row));});
test('完整备份逐段校验并包含正文和附件',async()=>{
    const f=await archive(records),h=await core.backupHeader(f);const manifest=await core.inspectBackup(f,testKey,h);
    assert.equal(manifest.notes[0].note.body,sample.body);assert.equal(manifest.files[0].name,'测试.png');
    assert(!(await f.text()).includes('测试标题'));
});
test('备份截断、损坏、错口令均拒绝',async()=>{
    const f=await archive(records),h=await core.backupHeader(f);
    await assert.rejects(core.inspectBackup(f.slice(0,f.size-1),testKey,h));
    const bad=new Uint8Array(await f.arrayBuffer());bad[bad.length-20]^=1;
    await assert.rejects(core.inspectBackup(new Blob([bad]),testKey,h));
    await assert.rejects(core.inspectBackup(f,await core.deriveKey('wrong',salt),h));
});
test('缺失结束段、重复附件、缺附件、无效关联均拒绝',async()=>{
    for(const list of [records.slice(0,2),[records[0],records[1],records[1],records[2]],[records[0],records[2]],
        [{...records[0],files:[{...records[0].files[0],note_id:'missing'}]},records[1],records[2]]]) {
        const f=await archive(list);await assert.rejects(core.inspectBackup(f,testKey,await core.backupHeader(f)));
    }
});
test('重复恢复 ID 稳定，按用户与备份隔离',async()=>{
    const a=await core.restoreId(id,'owner','note','n1');assert.equal(a,await core.restoreId(id,'owner','note','n1'));
    assert.notEqual(a,await core.restoreId(id,'other','note','n1'));assert.notEqual(a,await core.restoreId(id,'owner','file','n1'));
});

class Element {
    constructor(id=''){this.id=id;this.value='';this.hidden=false;this.checked=false;this.disabled=false;this.children=[];this.files=[];this.listeners={};this.attrs={};this.textContent='';this.className='';this.dataset={};}
    append(...nodes){this.children.push(...nodes);} replaceChildren(...nodes){this.children=nodes;}
    addEventListener(name,fn){this.listeners[name]=fn;} querySelectorAll(){return [];}
    setAttribute(k,v){this.attrs[k]=v;}hasAttribute(k){return Object.hasOwn(this.attrs,k);}removeAttribute(k){delete this.attrs[k];}
    getAttribute(k){return this.attrs[k];}
    get classList(){
        return {
            add:(...c)=>{const s=new Set((this.className||'').split(/\s+/).filter(Boolean));c.forEach(x=>s.add(x));this.className=Array.from(s).join(' ');},
            remove:(...c)=>{const s=new Set((this.className||'').split(/\s+/).filter(Boolean));c.forEach(x=>s.delete(x));this.className=Array.from(s).join(' ');},
            toggle:(c,force)=>{const s=new Set((this.className||'').split(/\s+/).filter(Boolean));const add=force!==undefined?force:!s.has(c);if(add)s.add(c);else s.delete(c);this.className=Array.from(s).join(' ');return add;},
            contains:c=>(this.className||'').split(/\s+/).includes(c)
        };
    }
    reset(){}focus(){}close(){this.open=false;}showModal(){this.open=true;}click(){this.clicked=true;}remove(){}
}
function context(options={}) {
    const elements=new Map(),calls=[],events={},storageRemoveCalls=[];
    const get=id=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);};
    const document={getElementById:get,createElement:()=>new Element(),body:new Element(),addEventListener:(e,fn)=>events[e]=fn};
    const tables={memos:[],memo_files:[],memo_file_deletions:[]};
    const client={from(table){
        let action='select',body,filters=[];
        const q={select(){return q;},eq(k,v){filters.push([k,v]);return q;},in(k,vals){filters.push([k,vals,'in']);return q;},order(){return q;},range(){return q;},maybeSingle(){q.single=true;return q;},
            update(v){action='update';body=v;return q;},insert(v){action='insert';body=v;return q;},upsert(v){action='upsert';body=v;return q;},delete(){action='delete';return q;},
            then(resolve,reject){
                calls.push({table,action,filters,body});let data=[];
                if(options.failTable===table)return Promise.resolve({data:null,error:Error('offline')}).then(resolve,reject);
                if(action==='insert'||action==='upsert') {
                    if(!tables[table].some(x=>x.id===body.id))tables[table].push({...body,created_at:'2026-01-01',updated_at:'2026-01-01'});
                    data=tables[table].filter(x=>x.id===body.id);
                } else {
                    data=tables[table].filter(x=>filters.every(([k,v,op])=>op==='in'?v.includes(x[k]):x[k]===v));
                    if(action==='update')data.forEach(x=>Object.assign(x,body));
                    if(action==='delete')tables[table]=tables[table].filter(x=>!data.includes(x));
                }
                if(q.single)data=data[0]||null;
                return Promise.resolve({data,error:null}).then(resolve,reject);
            }
        };return q;
    },rpc:async(fn,args)=>{
        calls.push({table:'rpc',action:fn,filters:[],body:args});
        if(options.missingRpc===fn||options.missingRpc===true){
            return {data:null,error:{code:'PGRST202',message:`Could not find the function public.${fn}`}};
        }
        if(fn==='memo_delete_note_atomic'){
            const idx=tables.memos.findIndex(m=>m.id===args.p_note_id&&m.user_id==='owner'&&m.ciphertext===args.p_expected_ciphertext&&m.iv===args.p_expected_iv);
            if(idx===-1)return {data:[{deleted:false,file_paths:[]}],error:null};
            const matched=tables.memo_files.filter(f=>f.note_id===args.p_note_id&&f.user_id==='owner');
            const paths=matched.map(f=>f.file_path);
            for(const p of paths){
                if(!tables.memo_file_deletions.some(d=>d.file_path===p)){
                    tables.memo_file_deletions.push({id:'del-'+(tables.memo_file_deletions.length+1),user_id:'owner',file_path:p,created_at:'2026-01-01'});
                }
            }
            tables.memos.splice(idx,1);
            tables.memo_files=tables.memo_files.filter(f=>!(f.note_id===args.p_note_id&&f.user_id==='owner'));
            return {data:[{deleted:true,file_paths:paths}],error:null};
        }
        if(fn==='memo_delete_file_atomic'){
            const idx=tables.memo_files.findIndex(f=>f.id===args.p_file_id&&f.user_id==='owner');
            if(idx===-1)return {data:[{deleted:false,removed_path:null}],error:null};
            const [removed]=tables.memo_files.splice(idx,1);
            if(!tables.memo_file_deletions.some(d=>d.file_path===removed.file_path)){
                tables.memo_file_deletions.push({id:'del-'+(tables.memo_file_deletions.length+1),user_id:'owner',file_path:removed.file_path,created_at:'2026-01-01'});
            }
            return {data:[{deleted:true,removed_path:removed.file_path}],error:null};
        }
        return {data:null,error:Error('unexpected rpc: '+fn)};
    },storage:{from(){return{remove:async paths=>{storageRemoveCalls.push([...paths]);if(options.failStorageRemove)return {error:Error('storage offline')};return {error:null};}};}}};
    const ctx=vm.createContext({...core,crypto,TextEncoder,TextDecoder,Uint8Array,Blob,File,URL,Map,Set,WeakMap,Date,Error,Number,JSON,Math,console:{error(){}},document,
        window:{LANMAO_MEMO_CONFIG:{ownerUid:'owner'},confirm:()=>options.confirm!==false,addEventListener:(e,fn)=>events[e]=fn},
        setTimeout:()=>0,setInterval:()=>0,clearTimeout:()=>0,clearInterval:()=>0,XMLHttpRequest:class{},fixtureKey:testKey,fixtureClient:client,fixtureSalt:core.b64(salt)});
    let source=readFileSync(root+'/memo.js','utf8').replace(/^import[\s\S]*?from '\.\/memo-core.mjs';/,'').replace(/^import .*from '\.\/lib\/supabase-client\.js';\r?\n/m,'').replace(/\ninit\(\);\s*$/,'');
    vm.runInContext(source,ctx);vm.runInContext("client=fixtureClient;user={id:'owner'};key=fixtureKey;vault={salt:fixtureSalt};operationEpoch=generation;show('app-panel');clearEditor();",ctx);
    return {ctx,get,calls,events,tables,storageRemoveCalls,run:code=>vm.runInContext(code,ctx)};
}
test('未保存提醒：编辑、新增附件、取消和离开保护',()=>{
    const h=context({confirm:false});h.run('openEditor(null)');assert.equal(h.run('dirty()'),false);
    h.get('note-body').value='draft';assert.equal(h.run('dirty()'),true);assert.equal(h.run('canLeave()'),false);
    let blocked=false;h.events.beforeunload({preventDefault(){blocked=true;}});assert(blocked);
    h.get('note-body').value='';h.run("pending=[new File(['x'],'x.txt')]");assert.equal(h.run('dirty()'),true);
});
test('下载链接不会被未保存提醒拦截，普通离站链接仍被阻止',()=>{
    const h=context({confirm:false});h.run('busy=true');let prevented=false;
    const a=new Element();a.attrs.download='file';
    h.events.click({target:{closest:()=>a},preventDefault(){prevented=true;}});assert.equal(prevented,false);
    delete a.attrs.download;h.events.click({target:{closest:()=>a},preventDefault(){prevented=true;}});assert(prevented);
});
test('跨设备更新必须匹配短版本号，过期更新拒绝且不覆盖',async()=>{
    const h=context();const cipher=await core.seal(testKey,sample);const row={id:'n',user_id:'owner',...cipher,created_at:'2026',updated_at:'2026'};h.tables.memos.push(row);
    h.ctx.row={...row,note:sample};h.ctx.changed={...sample,body:'latest'};
    const updated=await h.run('writeNote(row,changed)');assert.notEqual(updated.ciphertext,cipher.ciphertext);
    await assert.rejects(h.run('writeNote(row,changed)'),/另一台设备/);
    assert(h.calls.some(c=>c.action==='update'&&c.filters.some(([k])=>k==='iv')&&!c.filters.some(([k])=>k==='ciphertext')));
    assert.equal((await core.open(testKey,h.tables.memos[0])).body,'latest');
});
test('回收站和置顶状态都在加密载荷中',async()=>{
    const h=context();h.ctx.value={...sample,pinned:true,trashedAt:'2026-11-01T00:00:00Z'};
    const row=await h.run('writeNote(null,value)');const stored=h.tables.memos[0];
    assert.equal(stored.pinned,undefined);assert.equal(stored.trashedAt,undefined);
    assert.equal((await core.open(testKey,stored)).trashedAt,'2026-11-01T00:00:00Z');assert(row.note.pinned);
});
test('自动锁定保留加密草稿和待上传文件，清除 DOM 与密钥',async()=>{
    const h=context();h.run("openEditor(null);pending=[new File(['draft-file'],'note.txt')]");h.get('note-body').value='unsaved-secret';
    h.run("prepareUnlock=async()=>{};");await h.run('lockVault(true)');
    assert.equal(h.run('key'),null);assert.equal(h.run('notes.length'),0);assert.equal(h.run('pending.length'),0);
    const draft=await core.open(testKey,h.run('sealedDraft'));assert.equal(draft.note.body,'unsaved-secret');assert.equal(draft.files[0].name,'note.txt');
    assert(!JSON.stringify(h.run('sealedDraft')).includes('unsaved-secret'));assert(h.get('editor-form').hidden);
});
test('锁定后阻止迟到下载和更新',async()=>{
    const h=context();h.run('wipe()');assert.throws(()=>h.run("downloadBlob(new Blob(['x']),'file')"),/已锁定/);
});
test('一次恢复创建副本，再恢复同一备份不会重复创建或覆盖已有副本',async()=>{
    const h=context(), f=await archive([{kind:'manifest',notes:[{id:'n1',note:sample}],files:[]},{kind:'end',notes:1,files:0}]);
    const info=await core.backupHeader(f),manifest=await core.inspectBackup(f,testKey,info);
    h.ctx.fixtureBackup=f;h.ctx.fixtureInfo=info;h.ctx.fixtureManifest=manifest;
    const setup="backupFile=fixtureBackup;backupKey=fixtureKey;backupInfo=fixtureInfo;backupManifest=fixtureManifest;";
    h.run(setup);await h.run('restoreBackup()');assert.equal(h.tables.memos.length,1);
    const first=h.tables.memos[0].ciphertext;
    h.run(setup);await h.run('restoreBackup()');assert.equal(h.tables.memos.length,1);assert.equal(h.tables.memos[0].ciphertext,first);
});
test('正文保存成功但附件失败时保留待上传文件，重试不重复创建正文',async()=>{
    const h=context();h.run("openEditor(null);pending=[new File(['payload'],'retry.txt')];uploadFile=async()=>{throw Error('offline')};");
    h.get('note-body').value='saved body';await h.run('save()');
    assert.equal(h.tables.memos.length,1);assert.equal(h.run('pending.length'),1);assert.equal(h.get('editor-form').hidden,false);
    h.run('uploadFile=async()=>{};');await h.run('save()');assert.equal(h.tables.memos.length,1);assert.equal(h.run('pending.length'),0);
});
test('上传网络响应丢失但密文已到达时确认内容，不重复创建附件',async()=>{
    const h=context();h.ctx.uploadStore=new Map();
    h.run("uploadBytes=async(path,blob)=>{uploadStore.set(path,blob);throw Error('timeout')};client.storage.from=()=>({download:async path=>({data:uploadStore.get(path),error:null})});fixtureFile=new File(['file-body'],'retry.txt');");
    await h.run("uploadFile('note',fixtureFile)");assert.equal(h.tables.memo_files.length,1);
    const meta=h.tables.memo_files[0];h.ctx.fixtureMeta=meta;
    const bytes=await h.run('fileBytes(fixtureMeta)');assert.equal(new TextDecoder().decode(bytes),'file-body');
});
test('附件元数据写入失败后重试复用已上传密文',async()=>{
    const h=context();h.ctx.uploadCount=0;h.ctx.failInsert=true;
    h.run("uploadBytes=async()=>{uploadCount++};const originalFrom=client.from.bind(client);client.from=table=>{const q=originalFrom(table);if(table==='memo_files'){const oldInsert=q.insert;q.insert=value=>failInsert?{then(resolve){return Promise.resolve({error:Error('offline')}).then(resolve)}}:oldInsert(value);}return q;};fixtureFile=new File(['payload'],'retry.txt');");
    await assert.rejects(h.run("uploadFile('note',fixtureFile)"),/登记未确认/);assert.equal(h.ctx.uploadCount,1);
    h.ctx.failInsert=false;await h.run("uploadFile('note',fixtureFile)");assert.equal(h.ctx.uploadCount,1);assert.equal(h.tables.memo_files.length,1);
});
test('错误备份校验不写入数据库',async()=>{
    const h=context();const f=await archive(records);h.get('backup-file').files=[f];h.get('backup-password').value='wrong';
    await h.run('checkBackup()');assert.equal(h.calls.length,0);assert.equal(h.run('backupManifest'),null);assert(h.get('restore-button').hidden);
});
test('实际导出与恢复流程：附件字节完整且可换口令恢复到新库',async()=>{
    const source=context(), encrypted=await core.seal(testKey,sample);
    source.tables.memos.push({id:'original-note',user_id:'owner',...encrypted,created_at:'2026',updated_at:'2026'});
    const name=await core.seal(testKey,{body:'complete.bin'}),iv=crypto.getRandomValues(new Uint8Array(12));
    const plain=new Uint8Array([0,128,255,42]);
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},testKey,plain);
    source.tables.memo_files.push({id:'original-file',user_id:'owner',note_id:'original-note',file_path:'owner/a.bin',name_ciphertext:name.ciphertext,name_iv:name.iv,file_iv:core.b64(iv),size_bytes:4,mime_type:'application/octet-stream'});
    source.ctx.storageBlob=new Blob([cipher]);source.ctx.exportChunks=[];
    source.run("client.storage.from=()=>({download:async()=>({data:storageBlob,error:null})});window.showSaveFilePicker=async()=>({createWritable:async()=>({write:async b=>exportChunks.push(b),close:async()=>{},abort:async()=>{throw Error('unexpected abort')}})});");
    await source.run('exportBackup()');const file=new Blob(source.ctx.exportChunks),header=await core.backupHeader(file);
    const manifest=await core.inspectBackup(file,testKey,header);assert.equal(manifest.files.length,1);
    const target=context(),targetKey=await core.deriveKey('different-target-password',new Uint8Array(16).fill(9));
    target.ctx.targetKey=targetKey;target.ctx.fixtureArchive=file;target.ctx.fixtureHeader=header;target.ctx.fixtureManifest=manifest;target.ctx.uploaded=new Map();
    target.run("key=targetKey;backupFile=fixtureArchive;backupKey=fixtureKey;backupInfo=fixtureHeader;backupManifest=fixtureManifest;uploadBytes=async(path,blob)=>uploaded.set(path,blob);client.storage.from=()=>({download:async path=>({data:uploaded.get(path),error:null})});");
    await target.run('restoreBackup()');assert.equal(target.tables.memos.length,1);assert.equal(target.tables.memo_files.length,1);
    assert.equal((await core.open(targetKey,target.tables.memos[0])).body,sample.body);
    target.ctx.restoredMeta=target.tables.memo_files[0];assert.deepEqual([...await target.run('fileBytes(restoredMeta)')],[...plain]);
});

test('新建已落库但响应丢失时先核对固定 ID，不重复创建',async()=>{
    const h=context();h.run("const originalFrom=client.from.bind(client);client.from=table=>{const q=originalFrom(table),insert=q.insert;q.insert=value=>{const query=insert(value);return{select(){return{then(resolve){return Promise.resolve(query).then(()=>resolve({data:null,error:Error('lost response')}));}}}};};return q;};");
    h.ctx.value=sample;const result=await h.run('writeNote(null,value)');
    assert.equal(h.tables.memos.length,1);assert.equal(result.id,h.tables.memos[0].id);assert.equal(h.run('creationAttempt'),null);
});
test('落库后核对也断网，恢复网络重试仍只保留一条且保存最新草稿',async()=>{
    const h=context();h.ctx.networkDown=false;
    h.run("const originalFrom=client.from.bind(client);client.from=table=>{if(networkDown)return{select(){return this;},eq(){return this;},maybeSingle(){return this;},then(resolve){return Promise.resolve({data:null,error:Error('offline')}).then(resolve)}};const q=originalFrom(table),insert=q.insert;q.insert=value=>{const query=insert(value);return{select(){return{then(resolve){return Promise.resolve(query).then(()=>{networkDown=true;return resolve({data:null,error:Error('lost response')});});}}}};};return q;};");
    h.ctx.value=sample;await assert.rejects(h.run('writeNote(null,value)'),/结果暂未确认/);
    assert.equal(h.tables.memos.length,1);h.ctx.networkDown=false;h.ctx.value={...sample,body:'retry edits'};
    await h.run('writeNote(null,value)');assert.equal(h.tables.memos.length,1);
    assert.equal((await core.open(testKey,h.tables.memos[0])).body,'retry edits');
});
test('云端列表同步失败仍能解密恢复草稿及其未确认的新建编号',async()=>{
    const h=context(),check=await core.seal(testKey,{body:'lanmao-memo-check-v1'});
    h.ctx.fixtureVault={salt:core.b64(salt),check_ciphertext:check.ciphertext,check_iv:check.iv};
    h.ctx.fixtureDraft=await core.seal(testKey,{note:sample,editing:null,baseline:core.noteSnapshot({}),files:[],creationAttempt:{id:'keep-this-id',userId:'owner'}});
    h.run("key=null;vault=fixtureVault;sealedDraft=fixtureDraft;reload=async()=>{throw Error('offline')};");
    await h.run("unlock('local-fixture-only')");assert.equal(h.get('note-body').value,sample.body);
    assert.equal(h.run('creationAttempt.id'),'keep-this-id');assert.equal(h.run('sealedDraft'),null);
    assert.match(h.get('memo-status').textContent,/列表同步失败/);
});
test('没有新编辑时再次自动锁定不会清除尚未恢复的加密草稿',async()=>{
    const h=context();h.ctx.savedDraft=await core.seal(testKey,{note:sample,files:[]});
    h.run("sealedDraft=savedDraft;prepareUnlock=async()=>{};");await h.run('lockVault(true)');
    assert.equal(h.run('sealedDraft'),h.ctx.savedDraft);assert.equal(h.run('key'),null);
});


test('一条损坏密文不会隐藏其他正常备忘录，且不改写云端',async()=>{
 const h=context();const good=await core.seal(testKey,{title:'legacy',body:'old body'});
 h.tables.memos.push({id:'valid',user_id:'owner',...good,created_at:'2026-11-01',updated_at:'2026-11-01'},{id:'broken',user_id:'owner',ciphertext:'AA==',iv:core.b64(new Uint8Array(12)),updated_at:'2026-11-01'});
 await h.run('reload()');assert.equal(h.get('memo-list').children.length,1);assert.match(h.get('memo-sync-status').textContent,/读取到 2 条/);assert.match(h.get('memo-sync-status').textContent,/1 条暂未能解密/);assert(h.calls.every(c=>c.action==='select'));assert.equal(h.tables.memos.length,2);
});
test('附件名称解不开时正文仍显示，完整备份严格解码继续拒绝',async()=>{
 const h=context();const good=await core.seal(testKey,{title:'note',body:'body'});
 h.tables.memos.push({id:'n1',user_id:'owner',...good,updated_at:'2026-11-01'});
 h.tables.memo_files.push({id:'f1',user_id:'owner',note_id:'n1',name_ciphertext:'AA==',name_iv:core.b64(new Uint8Array(12)),size_bytes:5});
 await h.run('reload()');assert.equal(h.get('memo-list').children.length,1);assert.match(h.get('memo-sync-status').textContent,/1 个附件名称暂未能解密/);
 h.ctx.rawFiles=h.tables.memo_files;h.ctx.rawNotes=h.tables.memos;await assert.rejects(h.run('decodeRows(rawNotes,rawFiles)'));assert(h.calls.every(c=>c.action==='select'));
});
test('列表容错不改变完整备份对损坏正文的拒绝规则',async()=>{
 const h=context();h.ctx.raw=[{id:'broken',ciphertext:'AA==',iv:core.b64(new Uint8Array(12))}];
 await assert.rejects(h.run('decodeRows(raw,[])'));const result=await h.run('decodeListing(raw,[])');assert.equal(result.unreadableNotes,1);
});
test('云端空列表、回收站与搜索过滤有不同的数量提示',async()=>{
 const h=context();await h.run('reload()');assert.match(h.get('memo-sync-status').textContent,/云端读取到 0 条/);
 const active=await core.seal(testKey,{title:'keep',body:'body'}),trash=await core.seal(testKey,{title:'trash',body:'body',trashedAt:'2026-11-01'});
 h.tables.memos.push({id:'n1',user_id:'owner',...active,updated_at:'2026'},{id:'n2',user_id:'owner',...trash,updated_at:'2026'});await h.run('reload()');
 assert.match(h.get('memo-sync-status').textContent,/正常 1 条，回收站 1 条/);
 h.get('memo-search').value='not found';h.run('render()');assert.match(h.get('memo-sync-status').textContent,/当前显示 0 条/);
 h.get('clear-search-button').onclick();assert.equal(h.get('memo-list').children.length,1);h.run('viewTrash=true;render()');assert.equal(h.get('memo-list').children.length,1);
});
test('读取失败保留已有列表，并明确显示失败而不是云端零条',async()=>{
 const h=context(),good=await core.seal(testKey,{title:'keep',body:'body'});h.tables.memos.push({id:'n1',user_id:'owner',...good,updated_at:'2026'});await h.run('reload()');
 h.run("allRows=async()=>{throw Error('offline')};");await assert.rejects(h.run('reload()'));
 assert.equal(h.get('memo-list').children.length,1);assert.match(h.get('memo-sync-status').textContent,/读取失败/);assert.match(h.get('memo-sync-status').textContent,/读取到 1 条/);
});
test('旧Netlify校验串和仅标题正文的密文可在新版解锁读取',async()=>{
 const h=context();h.ctx.check=await core.seal(testKey,{title:'',body:'lanmao-memo-check-v1'});const good=await core.seal(testKey,{title:'legacy',body:'legacy body'});
 h.tables.memos.push({id:'old',user_id:'owner',...good,updated_at:'2026'});h.run('vault={salt:fixtureSalt,check_ciphertext:check.ciphertext,check_iv:check.iv};key=null;');
 await h.run("unlock('local-fixture-only')");assert.equal(h.get('memo-list').children.length,1);assert.equal(h.run('notes[0].note.body'),'legacy body');
});
test('清除搜索不会清除未保存草稿；取消刷新也不读取或丢弃草稿',()=>{
 const h=context({confirm:false});h.run('openEditor(null)');h.get('note-body').value='keep draft';h.get('memo-search').value='filter';h.get('clear-search-button').onclick();
 assert.equal(h.get('note-body').value,'keep draft');const n=h.calls.length;h.get('refresh-button').onclick();assert.equal(h.calls.length,n);assert.equal(h.get('note-body').value,'keep draft');
});


test('搜索后的同步失败仍报告实际显示条数，不用全部条数冒充',async()=>{
 const h=context(),good=await core.seal(testKey,{title:'keep',body:'body'});h.tables.memos.push({id:'n1',user_id:'owner',...good,updated_at:'2026'});await h.run('reload()');
 h.get('memo-search').value='no match';h.run('render()');h.run("allRows=async()=>{throw Error('offline')};");await assert.rejects(h.run('reload()'));assert.match(h.get('memo-sync-status').textContent,/读取到 1 条/);assert.match(h.get('memo-sync-status').textContent,/当前显示 0 条/);
});
test('备忘录普通退出仅本会话，失败时先锁定并明确告知未确认退出',async()=>{
 const h=context();h.run("client.auth={signOut:async options=>{globalThis.scope=options.scope;return {error:Error('offline')}}};");await h.run('signout()');assert.equal(h.run('scope'),'local');assert.equal(h.run('key'),null);assert.match(h.get('login-status').textContent,/已锁定.*退出登录未确认/);
 const n=context();n.run("client.auth={signOut:async()=>{throw Error('offline')}};");await n.run('signout()');assert.equal(n.run('key'),null);assert.match(n.get('login-status').textContent,/退出登录未确认/);
});
test('重新选择备份会撤销上次校验，不能误恢复之前文件',async()=>{
 const h=context(),file=await archive(records);h.get('backup-file').files=[file];h.get('backup-password').value=password;await h.run('checkBackup()');assert.equal(h.get('restore-button').hidden,false);
 h.get('backup-file').files=[new Blob(['invalid replacement'])];h.get('backup-file').onchange();assert.equal(h.run('backupManifest'),null);assert.equal(h.run('backupKey'),null);assert.equal(h.get('restore-button').hidden,true);const before=h.calls.length;await h.run('restoreBackup()');assert.equal(h.calls.length,before);
});
test('离线暂存模式视觉指示与弱网自动重连同步提示',async()=>{
 const h=context();
 assert.equal(typeof h.events.offline,'function');
 assert.equal(typeof h.events.online,'function');

 // 1. 触发断网：出现离线指示且标明暂存安全
 h.events.offline();
 assert.equal(h.get('memo-network-badge').hidden,false);
 assert.match(h.get('memo-network-badge').className,/offline/);
 assert.match(h.get('memo-network-text').textContent,/离线暂存/);
 assert.match(h.get('memo-status').textContent,/离线暂存/);

 // 2. 无草稿时触发重连：自动静默执行 reload 并更新指示
 let reloaded=false;
 h.ctx.markReloaded=()=>{reloaded=true;};
 h.run("reload=async()=>{markReloaded();};");
 await h.events.online();
 assert.equal(reloaded,true);
 assert.match(h.get('memo-network-badge').className,/online-restored/);
 assert.match(h.get('memo-network-text').textContent,/已同步/);

 // 3. 有未保存草稿时重连：不覆盖草稿，提示用户保存并同步
 h.run('openEditor(null)');
 h.get('note-body').value='offline draft content';
 assert.equal(h.run('dirty()'),true);
 reloaded=false;
 await h.events.online();
 assert.equal(reloaded,false);
 assert.match(h.get('memo-network-text').textContent,/保存并同步/);
 assert.match(h.get('memo-status').textContent,/未保存草稿/);
});

test('备忘录：正文实时字数/字符统计条与清空草稿二次确认安全防误触', () => {
    const memoHtml = readFileSync(root + '/memo.html', 'utf8');
    const memoCss = readFileSync(root + '/memo.css', 'utf8');
    const memoJs = readFileSync(root + '/memo.js', 'utf8');

    // 1. HTML 与 CSS 规范
    assert(memoHtml.includes('id="memo-body-count"'), '需包含正文字数与字符统计徽章');
    assert(memoHtml.includes('id="clear-draft-button"'), '需包含清空草稿按钮');
    assert(memoCss.includes('.memo-form-header'), '需包含编辑表单标题弹性排列样式');
    assert(memoCss.includes('.memo-counter-badge'), '需包含字数统计微徽章样式');
    assert(memoCss.includes('#clear-draft-button.confirming'), '需包含清空二次确认警示高亮动效');

    // 2. JS 字数统计与指标算法测试
    const h = context();
    const metrics1 = h.run("countMetrics('测试中文内容')");
    assert.equal(metrics1.words, 6);
    assert.equal(metrics1.chars, 6);

    const metrics2 = h.run("countMetrics('蓝昴空间 Lanmao Space 2026')");
    assert.equal(metrics2.words, 7); // 4 中文字 + 2 英文词 + 1 数字 = 7
    assert.equal(metrics2.chars, 22);

    // 3. 打开编辑器与动态计数
    h.run('openEditor(null)');
    assert.equal(h.get('memo-body-count').textContent, '0 字 · 0 字符');

    h.get('note-body').value = '你好 Antigravity';
    h.run('updateBodyCount()');
    assert.equal(h.get('memo-body-count').textContent, '3 字 · 14 字符');

    // 4. 清空草稿防误触与二次确认
    const clearBtn = h.get('clear-draft-button');
    // 4.1 空表单点击提示
    h.get('note-title').value = '';
    h.get('note-body').value = '';
    h.get('note-tags').value = '';
    clearBtn.onclick();
    assert.equal(h.get('memo-status').textContent, '当前编辑框已经是空的');

    // 4.2 有内容点击进入 confirming 状态
    h.get('note-title').value = '测试标题';
    h.get('note-body').value = '测试内容';
    clearBtn.onclick();
    assert.equal(clearBtn.textContent, '确认清空？');
    assert.match(clearBtn.className, /confirming/);

    // 4.3 再次点击执行清空
    clearBtn.onclick();
    assert.equal(clearBtn.textContent, '清空草稿');
    assert(!clearBtn.className.includes('confirming'));
    assert.equal(h.get('note-title').value, '');
    assert.equal(h.get('note-body').value, '');
    assert.equal(h.get('memo-status').textContent, '草稿内容已清空');
    assert.equal(h.get('memo-body-count').textContent, '0 字 · 0 字符');
});

test('加密备忘录：可点击筛选标签胶囊与活跃标签云体系', async () => {
    const html = readFileSync(new URL('../memo.html', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../memo.css', import.meta.url), 'utf8');

    // 1. 结构与样式完整性
    assert(html.includes('id="memo-tag-cloud"'), 'HTML 需包含备忘录快捷标签云容器');
    assert(html.includes('class="memo-tag-cloud"'), 'HTML 需包含标签云类名');
    assert(css.includes('.memo-tag-cloud'), 'CSS 需包含标签云布局样式');
    assert(css.includes('.memo-card-tags'), 'CSS 需包含卡片内标签容器样式');
    assert(css.includes('.memo-tag-pill'), 'CSS 需包含标签胶囊微按钮样式');
    assert(css.includes('.memo-tag-pill.active'), 'CSS 需包含激活状态胶囊高亮');

    // 2. 模拟环境加载
    const h = context();
    h.run('key = {};');

    // 注入多条带标签的备忘录
    const n1 = { id: 'm1', note: { title: '工作计划', body: '周报撰写', tags: ['工作', '待办'], pinned: false, trashedAt: null }, updated_at: '2026-11-04T10:00:00Z' };
    const n2 = { id: 'm2', note: { title: '灵感创意', body: '新算法构想', tags: ['工作', '灵感'], pinned: false, trashedAt: null }, updated_at: '2026-11-04T11:00:00Z' };
    const n3 = { id: 'm3', note: { title: '生活琐事', body: '采购清单', tags: ['生活'], pinned: false, trashedAt: null }, updated_at: '2026-11-04T12:00:00Z' };

    h.ctx.testNotes = [n1, n2, n3];
    h.run('notes = testNotes; render();');

    // 3. 标签云聚合验证
    const cloud = h.get('memo-tag-cloud');
    assert.equal(cloud.hidden, false, '有标签时标签云应可见');
    // 全部 (3), #工作 (2), #待办 (1), #灵感 (1), #生活 (1) 共 5 个胶囊
    assert.equal(cloud.children.length, 5);
    assert.equal(cloud.children[0].textContent, '全部 (3)');
    assert.match(cloud.children[0].className, /active/);

    const workTagBtn = cloud.children.find(c => c.dataset?.tag === '工作');
    assert(workTagBtn, '标签云需包含工作标签');
    assert.equal(workTagBtn.textContent, '#工作 (2)');

    // 4. 点击标签云胶囊进行即时筛选
    workTagBtn.onclick();
    assert.equal(h.get('memo-search').value, '工作');
    assert.equal(h.get('memo-list').children.length, 2);
    
    // render() 重建了 DOM，检查标签云中当前激活的工作标签按钮
    const activeWorkBtn = cloud.children.find(c => c.dataset?.tag === '工作');
    assert.match(activeWorkBtn.className, /active/);
    assert.equal(activeWorkBtn.attrs['aria-pressed'], 'true');

    // 再次点击反选还原
    activeWorkBtn.onclick();
    assert.equal(h.get('memo-search').value, '');
    assert.equal(h.get('memo-list').children.length, 3);
    const restoredWorkBtn = cloud.children.find(c => c.dataset?.tag === '工作');
    assert(!restoredWorkBtn.className.includes('active'));

    // 5. 卡片内标签胶囊点击交互验证
    const firstCard = h.get('memo-list').children[0];
    const cardTagsContainer = firstCard.children.find(c => c.className === 'memo-card-tags');
    assert(cardTagsContainer, '卡片应渲染 memo-card-tags 容器');
    const lifePill = cardTagsContainer.children.find(c => c.dataset?.tag === '生活');
    assert(lifePill, '卡片应包含 #生活 胶囊');
    
    // 点击卡片上的标签进行快速筛选
    lifePill.onclick({ stopPropagation() {} });
    assert.equal(h.get('memo-search').value, '生活');
    assert.equal(h.get('memo-list').children.length, 1);

    // 6. 清除搜索按钮重置
    h.get('clear-search-button').onclick();
    assert.equal(h.get('memo-search').value, '');
    assert.equal(h.get('memo-list').children.length, 3);

    // 7. 回收站模式自动隐藏标签云
    h.run('viewTrash = true; render();');
    assert.equal(cloud.hidden, true, '回收站模式下标签云应隐藏');
});

test('永久删除遇到跨设备更新冲突时绝不触碰 Storage，原文与附件完整保留', async () => {
    const h = context();
    const cipherOld = await core.seal(testKey, { ...sample, trashedAt: '2026-12-01T00:00:00Z' });
    const cipherNew = await core.seal(testKey, { ...sample, body: '另一台设备已更新', trashedAt: '2026-12-02T00:00:00Z' });
    h.tables.memos.push({ id: 'n-conflict', user_id: 'owner', ...cipherNew, created_at: '2026-12-01', updated_at: '2026-12-02' });
    h.tables.memo_files.push({ id: 'f-keep', user_id: 'owner', note_id: 'n-conflict', file_path: 'owner/keep.bin', name_ciphertext: cipherOld.ciphertext, name_iv: cipherOld.iv, file_iv: cipherOld.iv, mime_type: 'application/octet-stream', size_bytes: 10 });
    h.ctx.staleRow = { id: 'n-conflict', user_id: 'owner', ...cipherOld, note: { ...sample, trashedAt: '2026-12-01T00:00:00Z' } };
    h.run('editing = staleRow;');

    await h.run('permanentDelete(staleRow)');
    assert.equal(h.storageRemoveCalls.length, 0, '冲突时绝不能删除 Storage 文件');
    assert.equal(h.tables.memos.length, 1, '冲突时正文记录必须保留');
    assert.equal(h.tables.memo_files.length, 1, '冲突时附件记录必须保留');
    assert.equal(h.tables.memo_file_deletions.length, 0);
    assert.equal(h.get('conflict-panel').hidden, false);
    assert.match(h.get('memo-status').textContent, /附件均未受影响/);
});

test('永久删除先事务删库登记队列，再清理 Storage；清理失败可在下次同步重试', async () => {
    const h = context({ failStorageRemove: true });
    const trashed = { ...sample, trashedAt: '2026-12-01T00:00:00Z' };
    const cipher = await core.seal(testKey, trashed);
    const nameCipher = await core.seal(testKey, { body: 'attach.bin' });
    h.tables.memos.push({ id: 'n-del', user_id: 'owner', ...cipher, created_at: '2026-12-01', updated_at: '2026-12-01' });
    h.tables.memo_files.push({ id: 'f-del', user_id: 'owner', note_id: 'n-del', file_path: 'owner/del.bin', name_ciphertext: nameCipher.ciphertext, name_iv: nameCipher.iv, file_iv: cipher.iv, mime_type: 'application/octet-stream', size_bytes: 12 });
    await h.run('reload()');

    await h.run('permanentDelete(notes[0])');
    assert.equal(h.tables.memos.length, 0, '数据库备忘录应已原子删除');
    assert.equal(h.tables.memo_files.length, 0, '数据库附件记录应已级联删除');
    assert.equal(h.tables.memo_file_deletions.length, 1, 'Storage 清理失败后队列记录必须保留以便重试');
    assert.equal(h.tables.memo_file_deletions[0].file_path, 'owner/del.bin');
    assert.match(h.get('memo-status').textContent, /待清理/);

    // 模拟下次同步时 Storage 恢复正常：reload 会自动排空残留删除队列
    h.run("client.storage.from = () => ({ remove: async paths => { if (paths.includes('owner/del.bin')) return { error: null }; return { error: Error('bad') }; } });");
    await h.run('reload()');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.tables.memo_file_deletions.length, 0, '同步后残留队列应被自动清理');
});

test('缺少 memo_delete_note_atomic RPC 时拒绝走旧版先删文件逻辑', async () => {
    const h = context({ missingRpc: 'memo_delete_note_atomic' });
    const cipher = await core.seal(testKey, sample);
    h.tables.memos.push({ id: 'n-old-db', user_id: 'owner', ...cipher, created_at: '2026-12-01', updated_at: '2026-12-01' });
    h.tables.memo_files.push({ id: 'f-old-db', user_id: 'owner', note_id: 'n-old-db', file_path: 'owner/safe.bin', name_ciphertext: cipher.ciphertext, name_iv: cipher.iv, file_iv: cipher.iv, mime_type: 'application/octet-stream', size_bytes: 8 });
    h.ctx.targetRow = { id: 'n-old-db', user_id: 'owner', ...cipher, note: sample };

    await h.run('permanentDelete(targetRow)');
    assert.equal(h.storageRemoveCalls.length, 0);
    assert.equal(h.tables.memos.length, 1);
    assert.match(h.get('memo-status').textContent, /memo-safe-delete\.sql/);
});

test('置顶与单条保存只做增量更新：点置顶只写 1 条记录，不重新拉取两张表', async () => {
    const h = context();
    const cipher = await core.seal(testKey, { ...sample, pinned: false });
    const fileName = await core.seal(testKey, { body: 'doc.pdf' });
    h.tables.memos.push({ id: 'n-pin', user_id: 'owner', ...cipher, created_at: '2026-12-01', updated_at: '2026-12-01' });
    h.tables.memo_files.push({ id: 'f-pin', user_id: 'owner', note_id: 'n-pin', file_path: 'owner/doc.pdf.bin', name_ciphertext: fileName.ciphertext, name_iv: fileName.iv, file_iv: cipher.iv, mime_type: 'application/pdf', size_bytes: 2048 });
    await h.run('reload()');

    h.calls.length = 0;
    await h.run('changeNote(notes[0], { pinned: true })');
    assert.deepEqual(h.calls.map(c => `${c.action}:${c.table}`), ['update:memos'], '置顶只能发出 1 次 memos UPDATE，不能重查 memos/memo_files');
    assert.equal(h.run('notes[0].note.pinned'), true);
    assert.match(h.get('memo-list').children[0].children[0].textContent, /^📌 /);

    // 验证 save() 新增与带附件保存同样不做全表重查
    h.calls.length = 0;
    h.run("openEditor(null); uploadBytes = async () => {};");
    h.get('note-title').value = '增量新建';
    h.get('note-body').value = '无需全表刷新';
    h.run("pending = [new File(['abc'], 'inc.txt', { type: 'text/plain' })];");
    await h.run('save()');
    assert.equal(h.calls.some(c => c.table === 'memos' && c.action === 'select' && !c.filters.some(([k]) => k === 'id')), false, 'save() 不得触发全表 SELECT memos');
    assert.equal(h.calls.some(c => c.table === 'memo_files' && c.action === 'select' && !c.filters.some(([k]) => k === 'id')), false, 'save() 不得触发全表 SELECT memo_files');
    assert.equal(h.run('notes.length'), 2);
    assert.equal(h.run('files.length'), 2);
});

test('读取待清理队列失败时明确提示记录已删除、文件待清理，并在保存或重连时自动重试', async () => {
    const h = context();
    const cipher = await core.seal(testKey, { ...sample, trashedAt: '2026-12-01T00:00:00Z' });
    const n1 = await core.seal(testKey, { body: 'q1.bin' });
    const n2 = await core.seal(testKey, { body: 'q2.bin' });
    h.tables.memos.push({ id: 'n-q1', user_id: 'owner', ...cipher, created_at: '2026-12-01', updated_at: '2026-12-01' });
    h.tables.memo_files.push(
        { id: 'f-q1', user_id: 'owner', note_id: 'n-q1', file_path: 'owner/q1.bin', name_ciphertext: n1.ciphertext, name_iv: n1.iv, file_iv: cipher.iv, mime_type: 'application/octet-stream', size_bytes: 10 },
        { id: 'f-q2', user_id: 'owner', note_id: 'n-q1', file_path: 'owner/q2.bin', name_ciphertext: n2.ciphertext, name_iv: n2.iv, file_iv: cipher.iv, mime_type: 'application/octet-stream', size_bytes: 12 },
    );
    await h.run('reload()');

    h.ctx.failQueue = true;
    h.run(`
        const origFrom = client.from.bind(client);
        client.from = table => {
            if (table === 'memo_file_deletions' && failQueue) {
                const failQ = {
                    select() { return failQ; },
                    eq() { return failQ; },
                    order() { return failQ; },
                    range() { return failQ; },
                    then(resolve) { return Promise.resolve({ data: null, error: Error('queue read failed') }).then(resolve); },
                };
                return failQ;
            }
            return origFrom(table);
        };
    `);

    // 1. 删除单个附件时：数据库已删除并入队，但读队列失败 -> 严禁报"附件已删除。"
    await h.run('deleteFile(files[0])');
    assert.equal(h.tables.memo_files.length, 1);
    assert.equal(h.tables.memo_file_deletions.length, 1);
    assert.equal(h.storageRemoveCalls.length, 0);
    assert.match(h.get('memo-status').textContent, /记录已删除，文件待清理/);
    assert.doesNotMatch(h.get('memo-status').textContent, /^附件已删除。$/);
    assert.equal(h.run('pendingDeletionRetry'), true);

    // 队列恢复后，即便只做增量 save()（不触发 reload()）也应顺带排空残留清理队列
    h.ctx.failQueue = false;
    h.run('openEditor(notes[0])');
    h.get('note-body').value = '更新正文并顺带重试清理';
    await h.run('save()');
    assert.equal(h.tables.memo_file_deletions.length, 0, 'save() 后应自动排空此前未确认的清理队列');
    assert.deepEqual(h.storageRemoveCalls, [['owner/q1.bin']]);
    assert.equal(h.run('pendingDeletionRetry'), false);
    assert.equal(h.get('memo-status').textContent, '已保存并同步。');

    // 2. 永久删除备忘录时：读队列失败 -> 明确报"记录已删除，文件待清理"
    h.ctx.failQueue = true;
    await h.run('permanentDelete(notes[0])');
    assert.equal(h.tables.memos.length, 0);
    assert.equal(h.tables.memo_files.length, 0);
    assert.equal(h.tables.memo_file_deletions.length, 1);
    assert.equal(h.tables.memo_file_deletions[0].file_path, 'owner/q2.bin');
    assert.match(h.get('memo-status').textContent, /记录已删除，文件待清理/);
    assert.doesNotMatch(h.get('memo-status').textContent, /^已永久删除。$/);

    // 即使当前编辑框有未保存草稿（dirty() 为 true），断网恢复 online 事件也要自动重试清理且不覆盖草稿
    h.run('openEditor(null)');
    h.get('note-body').value = '保持未保存草稿';
    assert.equal(h.run('dirty()'), true);
    h.ctx.failQueue = false;
    await h.events.online();
    assert.equal(h.get('note-body').value, '保持未保存草稿', 'online 重试清理不得覆盖未保存草稿');
    assert.equal(h.tables.memo_file_deletions.length, 0, 'online 事件应自动排空待清理队列');
    assert.deepEqual(h.storageRemoveCalls, [['owner/q1.bin'], ['owner/q2.bin']]);
});

test('长备忘录编辑、置顶与移入回收站时更新过滤条件不携带长密文，避免超过 16 KB URL 限制', async () => {
    const h = context();
    const longBody = '觉'.repeat(5000);
    h.run('openEditor(null)');
    h.get('note-title').value = '长文测试';
    h.get('note-body').value = longBody;
    await h.run('save()');

    assert.equal(h.tables.memos.length, 1);
    assert.ok(h.tables.memos[0].ciphertext.length > 18000, '5000 字备忘录密文应显著超过 16 KB');

    // 1. 再次编辑长备忘录并保存
    h.run('openEditor(notes[0])');
    h.get('note-body').value = longBody + '（第二次修改）';
    await h.run('save()');

    // 2. 置顶与移入回收站同样走 writeNote 更新路径
    await h.run('changeNote(notes[0], { pinned: true })');
    await h.run('changeNote(notes[0], { trashedAt: "2026-12-09T00:00:00Z" })');

    const updates = h.calls.filter(c => c.table === 'memos' && c.action === 'update');
    assert.equal(updates.length, 3);
    for (const call of updates) {
        assert.equal(call.filters.some(([k]) => k === 'iv'), true, '更新条件必须校验短版本号 iv');
        assert.equal(call.filters.some(([k]) => k === 'ciphertext'), false, '更新过滤条件不得携带整篇 ciphertext');
        const queryLen = new URLSearchParams(call.filters.map(([k, v]) => [k, 'eq.' + v])).toString().length;
        assert.ok(queryLen < 256, `更新查询串应短于 256 字节，实际 ${queryLen}`);
    }

    // 3. 过期旧快照依然会被版本号 CAS 拒绝
    h.ctx.staleRow = { ...h.tables.memos[0], iv: 'stale-iv-version', note: h.run('notes[0].note') };
    await assert.rejects(h.run('writeNote(staleRow, { ...staleRow.note, body: "覆盖" })'), /另一台设备/);
});

test('断网恢复时保存前发出的旧自动刷新晚返回，不得覆盖刚保存的新备忘录', async () => {
    const h = context();
    assert.equal(h.tables.memos.length, 0);

    let releaseStaleSelect;
    h.ctx.interceptFirstMemosSelect = new Promise(resolve => {
        releaseStaleSelect = resolve;
    });
    h.run(`
        const origFrom = client.from.bind(client);
        let intercepted = false;
        client.from = table => {
            if (table === 'memos' && !intercepted) {
                const q = origFrom(table);
                const origThen = q.then.bind(q);
                const origSelect = q.select.bind(q);
                q.select = (...args) => {
                    intercepted = true;
                    const res = origSelect(...args);
                    q.then = resolve => interceptFirstMemosSelect.then(() => resolve({ data: [], error: null }));
                    return res;
                };
                return q;
            }
            return origFrom(table);
        };
    `);

    // 1. 断网恢复触发自动 reload()，此时云端返回 0 条且卡在途中
    const pendingOnline = h.events.online();

    // 2. 在旧 reload() 返回之前，用户新建并保存 1 条备忘录
    h.run('openEditor(null)');
    h.get('note-title').value = '刚保存的备忘录';
    h.get('note-body').value = '断网恢复期间新建内容';
    await h.run('save()');
    assert.equal(h.run('notes.length'), 1);
    assert.equal(h.get('memo-list').children.length, 1);
    assert.equal(h.get('memo-status').textContent, '已保存并同步。');

    // 3. 保存前发出的旧 reload() 此时晚返回空数组：必须被忽略，不能清零列表或误报“最新内容已同步”
    releaseStaleSelect();
    await pendingOnline;
    assert.equal(h.run('notes.length'), 1, '旧刷新返回后本地刚保存的备忘录不得消失');
    assert.equal(h.run('notes[0].note.title'), '刚保存的备忘录');
    assert.equal(h.get('memo-list').children.length, 1);
    assert.equal(h.get('memo-status').textContent, '已保存并同步。');
});

test('清理 100 条备忘录待删附件时按批次一次清除队列记录，不发出 100 次单条删除', async () => {
    const h = context();
    for (let i = 0; i < 100; i++) {
        h.tables.memo_file_deletions.push({
            id: `del-batch-${i}`,
            user_id: 'owner',
            file_path: `owner/batch-${i}.bin`,
            created_at: '2026-12-11T00:00:00Z',
        });
    }

    const res = await h.run('drainPendingFileDeletions()');
    assert.equal(res.ok, true);
    assert.equal(res.remaining, 0);
    assert.equal(h.tables.memo_file_deletions.length, 0);
    assert.equal(h.storageRemoveCalls.length, 1);
    assert.equal(h.storageRemoveCalls[0].length, 100);

    const queueSelects = h.calls.filter(c => c.table === 'memo_file_deletions' && c.action === 'select');
    const queueDeletes = h.calls.filter(c => c.table === 'memo_file_deletions' && c.action === 'delete');
    assert.equal(queueSelects.length, 1, '100 条队列只需 1 次查询');
    assert.equal(queueDeletes.length, 1, '100 条队列记录必须合并为 1 次批量 IN 删除，而不是 100 次顺序请求');
    assert.equal(queueDeletes[0].filters.find(([k]) => k === 'id')?.[1]?.length, 100);
});


