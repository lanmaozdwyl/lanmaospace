import {getCachedSession, getSupabase} from './supabase-client.js';
import {dueCards} from './review-cards.mjs?v=20261202d';
import {readerAccountKey, READER_PROGRESS_KEY} from './reader-account.mjs';
import {readFocus,reconcileFocus,hasFocusProgress} from './focus.mjs?v=20261213e';
import {pendingFocus} from './core/focus-store.mjs';
import {phaseAt} from './study-plan.mjs';
const button=document.querySelector('.home-primary-action');
let uid=null, wake;
function refresh(){
    clearTimeout(wake);
    let wait=0;
    let href='/reader.html', label='打开阅读器';
    if(uid){
        try{
            const now=Date.now();
            const clockKey='lanmao_focus_v3_'+uid;
            const clock=reconcileFocus(pendingFocus(clockKey) || readFocus(localStorage.getItem(clockKey),now),now).state;
            let due, last;
            try { last=JSON.parse(localStorage.getItem(readerAccountKey(READER_PROGRESS_KEY,uid))); } catch {}
            if(hasFocusProgress(clock)){
                const phase=clock.plan?phaseAt(clock.plan).label:clock.mode==='focus'?'专注':'休息';
                label=clock.remainingSeconds ? '继续'+phase+' · '+Math.ceil(clock.remainingSeconds/60)+' 分钟' : phase+'已完成 · 开始下一步';
                href='/study/#focus';
                if(clock.isRunning)wait=((clock.endTime-now-1)%60000)+1;
            }else if((due=dueCards(localStorage,uid).length)){label='复习今天的 '+due+' 个问题';href='/study/#review';}
            else if(last?.bookId){label='继续上次阅读';href='/reader.html?book='+encodeURIComponent(last.bookId);}
            else{label='试读一段，做第一张卡';href='/reader.html?book=prince&chapter=0&sample=1';}
        }catch{}
    }
    if(button.getAttribute('href')!==href)button.setAttribute('href',href);
    if(button.textContent!==label+' ↗')button.textContent=label+' ↗';
    if(uid && !document.hidden){
        const tomorrow=new Date();tomorrow.setHours(24,0,0,0);
        wake=setTimeout(refresh,Math.max(30,Math.min(wait||Infinity,tomorrow-Date.now())+20));
    }
}
if(button)getSupabase().then(async client=>{
    let updated=false;
    client.auth.onAuthStateChange((_event,session)=>{updated=true;uid=session?.user?.id;refresh();});
    const {data}=await getCachedSession({client});
    if(!updated){uid=data.session?.user?.id;refresh();}
    document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(wake);else refresh();});
    window.addEventListener('storage',event=>{
        if(uid && (!event.key || event.key==='lanmao_focus_v3_'+uid || event.key===readerAccountKey(READER_PROGRESS_KEY,uid) || event.key.startsWith('lanmao_review_card:'+encodeURIComponent(uid)+':')))refresh();
    });
    for(const type of ['focus','pageshow','lanmao-plan-updated','lanmao-pane-visibility'])window.addEventListener(type,refresh);
}).catch(()=>{});
