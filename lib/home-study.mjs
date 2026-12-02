import {getSupabase} from './supabase-client.js';
import {dueCards} from './review-cards.mjs?v=20261202d';
import {readerAccountKey, READER_PROGRESS_KEY} from './reader-account.mjs';
import {readFocus,reconcileFocus} from './focus.mjs';
import {phaseAt} from './study-plan.mjs';
const button=document.querySelector('.home-primary-action');
let uid=null;
function refresh(){
    let href='/reader.html', label='打开阅读器';
    if(uid){
        try{
            const now=Date.now();
            const clock=reconcileFocus(readFocus(localStorage.getItem('lanmao_focus_v3_'+uid),now),now).state;
            const due=dueCards(localStorage,uid).length;
            const last=JSON.parse(localStorage.getItem(readerAccountKey(READER_PROGRESS_KEY,uid)));
            if(clock.isRunning || (clock.plan&&!clock.reviewWindow)){
                label='继续'+(clock.plan?phaseAt(clock.plan).label:'专注')+' · '+Math.ceil(clock.remainingSeconds/60)+' 分钟';href='/study/#focus';
            }else if(due){label='复习今天的 '+due+' 个问题';href='/study/#review';}
            else if(last?.bookId){label='继续上次阅读';href='/reader.html?book='+encodeURIComponent(last.bookId);}
            else{label='试读一段，做第一张卡';href='/reader.html?book=prince&chapter=0&sample=1';}
        }catch{}
    }
    button.href=href;button.textContent=label+' ↗';
}
if(button)getSupabase().then(async client=>{
    let updated=false;
    client.auth.onAuthStateChange((_event,session)=>{updated=true;uid=session?.user?.id;refresh();});
    const {data}=await client.auth.getSession();
    if(!updated){uid=data.session?.user?.id;refresh();}
    for(const type of ['storage','focus','pageshow','lanmao-plan-updated'])window.addEventListener(type,refresh);
}).catch(()=>{});
