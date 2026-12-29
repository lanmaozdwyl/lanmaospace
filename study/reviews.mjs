import {hasFocusProgress} from '../lib/focus.mjs?v=20261229a';
import {pendingFocus} from '../lib/core/focus-store.mjs';
import {attachCardManager} from './card-manager.mjs?v=20261229a';
import {cardPrefix,dueCards,dueAfter,listCards,openCardEditor,practiceFor,recordPractice} from '../lib/review-cards.mjs?v=20261229a';

export function attachReviews(uid, getContext) {
    const el = id => document.getElementById(id);
    const panel = el('review-session'), entry = el('review-today'), answer = el('review-answer');
    const result = el('review-result'), message = el('review-message');
    let live = true, current = null, pending = false, midnight;
    const notice = text => { if (live) message.textContent = text; };
    const manager=attachCardManager(uid,notice,refresh);
    const drafts=new Map();
    const draftStatus=el('answer-draft-status');
    function signature(c){const p=practiceFor(c);return JSON.stringify([c.question,p.question,p.kind,c.due]);}
    function draftKey(row){return 'lanmao_answer_draft:'+row.key;}
    function restoreAnswer(row){
        if(!row)return '';
        let draft=drafts.get(row.key);
        if(!draft){
            try{draft=JSON.parse(sessionStorage.getItem(draftKey(row)));}catch{}
        }
        return draft?.question===row.card.question && draft.due===row.card.due && (draft.signature===signature(row.card) || (!draft.signature && !row.card.followUp && practiceFor(row.card).kind==="explain")) && typeof draft.text==='string' ? draft.text : '';
    }
    function forgetAnswer(row){
        drafts.delete(row.key);
        try{sessionStorage.removeItem(draftKey(row));}catch{}
    }
    answer.oninput=()=>{
        if(!current || !live)return;
        let hint='';
        if(answer.value){
            const draft={signature:signature(current.card),question:current.card.question,due:current.card.due,text:answer.value};
            drafts.set(current.key,draft);
            try{
                sessionStorage.setItem(draftKey(current),JSON.stringify(draft));
                hint='本标签页已暂存答案。';
            }catch{hint='本页暂存中，刷新前请先完成复习。';}
        }else{forgetAnswer(current);}
        if(draftStatus.textContent!==hint)draftStatus.textContent=hint;
    };
    const guide = el('review-guide');
    function due() {
        guide.hidden = true;
        try {
            const cards = dueCards(localStorage,uid);
            if (!cards.length && location.hash === '#review') {
                guide.textContent = listCards(localStorage,uid).length
                    ? '今天没有到期的复习卡。可以在下方「我的复习卡」查看或调整复习日期。'
                    : '本机还没有可用的复习卡。打开书架，在阅读器的划线列表里点「提问」即可创建。';
                guide.hidden = false;
            }
            return cards;
        } catch { notice('本机复习卡暂时无法读取。'); return []; }
    }
    function refresh() {
        if (!live) return;
        manager.render();
        const cards = due();
        let clock;
        const key = 'lanmao_focus_v3_'+uid;
        try { clock=pendingFocus(key) || JSON.parse(localStorage.getItem(key)); } catch {}
        el('study-actions').dataset.primary = hasFocusProgress(clock) ? 'clock' : cards.length ? 'review' : 'reader';
        entry.hidden = !cards.length;
        entry.textContent = '复习今天的 ' + cards.length + ' 个问题';
        if (current) {
            const latest=cards.find(row=>row.key===current.key);
            if (!latest) show(cards[0]);
            else if(signature(latest.card)!==signature(current.card)) show(latest);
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
        const practice=current && practiceFor(current.card);
        el('review-question').textContent=practice?.question || '';
        el('review-instruction').textContent=practice ? practice.label+' · '+practice.hint : '';
        el('review-original').textContent=current?.card.followUp ? '原问题：'+current.card.question : '';
        el('review-original').hidden=!current?.card.followUp;
        el('review-trouble').hidden=true;
        el('review-again').setAttribute('aria-expanded','false');
        el('review-reason').value='';
        el('review-followup').value='';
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
        const row=current, response=answer.value.trim(), reason=el('review-reason').value, followUp=el('review-followup').value.trim();
        pending=true;
        try {
            const save=()=>{
                if (!live || row!==current) return;
                const before=localStorage.getItem(row.key);
                const c=JSON.parse(before);
                if (!c || c.archived || signature(c)!==signature(row.card)) return;
                recordPractice(c,good,response,reason,followUp);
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
    el('review-again').onclick=()=>{
        const options=el('review-trouble');
        options.hidden=!options.hidden;
        el('review-again').setAttribute('aria-expanded',String(!options.hidden));
        if(!options.hidden)el('review-reason').focus();
    };
    el('review-schedule').onclick=()=>grade(false);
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
    const onHash = event => {
        if (event.detail?.key && event.detail.key !== 'study') return;
        if (location.hash !== '#review') { guide.hidden = true; return; }
        // 返回正在练习的题目时保留输入、已展开的答案和追问。
        if (current) refresh();
        else show(due()[0]);
    };
    const handlers=[['storage',onStorage],['focus',refresh],['pageshow',refresh],['hashchange',onHash],['lanmao-route-change',onHash],['lanmao-plan-updated',refresh],['lanmao-cards-changed',refresh]];
    for(const [name,fn] of handlers)window.addEventListener(name,fn);
    refresh();schedule();
    if(location.hash==='#review')show(due()[0]);
    return ()=>{
        live=false;drafts.clear();manager.clear();guide.hidden=true;guide.textContent='';clearTimeout(midnight);for(const [name,fn] of handlers)window.removeEventListener(name,fn);
        document.querySelector('dialog.review-editor')?.close();show(null);entry.hidden=true;entry.textContent='';
        delete el('study-actions').dataset.primary;message.textContent='';exportBtn.disabled=true;
    };
}
