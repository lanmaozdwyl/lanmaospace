import {attachCardManager} from './card-manager.mjs?v=20261202e';
import {cardPrefix,dueCards,dueAfter,openCardEditor} from '../lib/review-cards.mjs?v=20261202d';

export function attachReviews(uid, getContext) {
    const el = id => document.getElementById(id);
    const panel = el('review-session'), entry = el('review-today'), answer = el('review-answer');
    const result = el('review-result'), message = el('review-message');
    let live = true, current = null, pending = false, midnight;
    const notice = text => { if (live) message.textContent = text; };
    const manager=attachCardManager(uid,notice,refresh);
    const drafts=new Map();
    const draftStatus=el('answer-draft-status');
    function draftKey(row){return 'lanmao_answer_draft:'+row.key;}
    function restoreAnswer(row){
        if(!row)return '';
        let draft=drafts.get(row.key);
        if(!draft){
            try{draft=JSON.parse(sessionStorage.getItem(draftKey(row)));}catch{}
        }
        return draft?.question===row.card.question && draft.due===row.card.due && typeof draft.text==='string' ? draft.text : '';
    }
    function forgetAnswer(row){
        drafts.delete(row.key);
        try{sessionStorage.removeItem(draftKey(row));}catch{}
    }
    answer.oninput=()=>{
        if(!current || !live)return;
        let hint='';
        if(answer.value){
            const draft={question:current.card.question,due:current.card.due,text:answer.value};
            drafts.set(current.key,draft);
            try{
                sessionStorage.setItem(draftKey(current),JSON.stringify(draft));
                hint='本标签页已暂存答案。';
            }catch{hint='本页暂存中，刷新前请先完成复习。';}
        }else{forgetAnswer(current);}
        if(draftStatus.textContent!==hint)draftStatus.textContent=hint;
    };
    function due() {
        try { return dueCards(localStorage,uid); } catch { notice('本机复习卡暂时无法读取。'); return []; }
    }
    function refresh() {
        if (!live) return;
        manager.render();
        const cards = due();
        let clock;
        try { clock=JSON.parse(localStorage.getItem('lanmao_focus_v3_'+uid)); } catch {}
        el('study-actions').dataset.primary = clock?.isRunning || (clock?.plan && !clock.reviewWindow) ? 'clock' : cards.length ? 'review' : 'reader';
        entry.hidden = !cards.length;
        entry.textContent = '复习今天的 ' + cards.length + ' 个问题';
        if (current) {
            const latest=cards.find(row=>row.key===current.key);
            if (!latest) show(cards[0]);
            else if(latest.card.question!==current.card.question || latest.card.due!==current.card.due) show(latest);
        }
    }
    function show(row) {
        current = row || null;
        answer.value = restoreAnswer(current);
        draftStatus.textContent=answer.value?'已找回这道题未提交的答案。':'';
        el('review-previous').hidden=true;
        el('review-previous').textContent='';
        panel.hidden = !current;
        result.hidden = true;
        el('review-reveal').hidden = false;
        el('review-question').textContent = current?.card.question || '';
        el('review-excerpt').textContent = '';
        el('review-source').removeAttribute('href');
        if (current) el('review-question').focus();
    }
    entry.onclick = () => show(due()[0]);
    el('review-close').onclick = () => { show(null); entry.focus(); };
    el('review-reveal').onclick = () => {
        if (!live || !current) return;
        const c = current.card;
        el('review-excerpt').textContent = c.quote;
        const previous=el('review-previous');
        if(typeof c.response==='string' && c.response.trim()){
            previous.textContent='上次写下的答案：'+c.response;
            previous.hidden=false;
        }
        el('review-source').href = '/reader.html?' + new URLSearchParams({book:c.book,chapter:c.chapter||0,highlight:c.mark});
        result.hidden = false;
        el('review-reveal').hidden = true;
        el('review-again').focus();
    };
    async function grade(good) {
        if (!current || !live || pending || result.hidden) return;
        const row=current, response=answer.value.trim();
        pending=true;
        try {
            const save=()=>{
                if (!live || row!==current) return;
                const before=localStorage.getItem(row.key);
                const c=JSON.parse(before);
                if (!c || c.archived || c.question!==row.card.question || c.due!==row.card.due) return;
                c.interval=good ? Math.min(60,Math.max(3,(c.interval||0)*2)) : 1;
                c.due=dueAfter(c.interval);
                if(response)c.response=response;
                const after=JSON.stringify(c);localStorage.setItem(row.key,after);
                forgetAnswer(row);
                manager.remember(row.key,before,after);
                notice('下次复习：'+c.due);
            };
            if(navigator.locks)await navigator.locks.request(row.key,save);else save();
            if(live){show(due()[0]);refresh();if(!current)message.focus();}
        } catch {notice('未能保存复习结果，当前答案仍在。');}
        finally {pending=false;}
    }
    el('review-good').onclick=()=>grade(true);
    el('review-again').onclick=()=>grade(false);
    el('helper-card').onclick=()=>{
        const {mark}=getContext();
        if(mark)openCardEditor(uid,mark,mark.bookTitle,()=>live,notice);
    };
    const exportBtn=el('study-export');
    exportBtn.disabled=false;
    exportBtn.onclick=()=>{
        if(!live)return;
        const {mark,plan}=getContext();
        const lines=['# 学习记录 · '+dueAfter(0)];
        const section=(title,body)=>{if(body?.trim())lines.push('','## '+title,'',body.trim());};
        section('目标',el('study-goal').value || plan?.topic);
        section('自测问题',plan?.outcome);
        if(mark)section('所选划线',mark.exact);
        section('我的解释',el('study-review').value);
        section('下次从哪里开始',el('study-next').value);
        if(lines.length===1){notice('填写目标、复盘或选一条划线后即可导出。');return;}
        const url=URL.createObjectURL(new Blob([lines.join('\n')+'\n'],{type:'text/markdown;charset=utf-8'}));
        const a=document.createElement('a');a.href=url;a.download='学习记录-'+dueAfter(0)+'.md';
        document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
    };
    const onStorage=e=>{if(!e.key || e.key.startsWith(cardPrefix(uid)) || e.key==='lanmao_focus_v3_'+uid)refresh();};
    function schedule(){const next=new Date();next.setHours(24,0,0,0);midnight=setTimeout(()=>{refresh();schedule();},next-Date.now()+50);}
    const handlers=[['storage',onStorage],['focus',refresh],['pageshow',refresh],['lanmao-plan-updated',refresh],['lanmao-cards-changed',refresh]];
    for(const [name,fn] of handlers)window.addEventListener(name,fn);
    refresh();schedule();
    if(location.hash==='#review')show(due()[0]);
    return ()=>{
        live=false;drafts.clear();manager.clear();clearTimeout(midnight);for(const [name,fn] of handlers)window.removeEventListener(name,fn);
        document.querySelector('dialog.review-editor')?.close();show(null);entry.hidden=true;entry.textContent='';
        delete el('study-actions').dataset.primary;message.textContent='';exportBtn.disabled=true;
    };
}
