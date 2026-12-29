import {getSupabase, getCachedSession} from './lib/supabase-client.js';
import {MODES,freshFocus,readFocus,reconcileFocus,changeFocus,dayAt} from './lib/focus.mjs?v=20261229a';
import {phaseAt} from './lib/study-plan.mjs';
import {isPaneActive, sameOriginTopWindow} from './lib/core/lifecycle.mjs';
import {attachTopFocusHost, registerFocusHost} from './lib/core/focus-store.mjs';
const $=id=>document.getElementById(id);
const originalTitle=typeof document!=='undefined'?document.title:'';
let state=freshFocus(Date.now()),key=null,ended=false,working=false,audio=null,audioSuspendTimer=null,timer=null,bgTimeout=null,lastSignal=null,remoteHost=null,unsubRemote=null,paneVisible=true;
let unsaved=false, readable=false, lastRead, queuedPause=null;
const hostSubscribers=new Set();
function safeClearInterval(id){if(id&&typeof clearInterval==='function')clearInterval(id);}
function safeClearTimeout(id){if(id&&typeof clearTimeout==='function')clearTimeout(id);}
function isPaneVisible(){
 if(typeof isPaneActive==='function')return isPaneActive(document);
 try{return document.documentElement?.dataset?.shellPaneActive!=='0';}catch{return true;}
}
function sameOriginTopWin(){
 if(typeof sameOriginTopWindow==='function'){
  const topWin=sameOriginTopWindow(window);
  return topWin&&topWin!==window?topWin:null;
 }
 try{
  const topWin=window.top;
  if(!topWin||topWin===window)return null;
  if(topWin.location?.origin!==window.location?.origin)return null;
  return topWin;
 }catch{return null;}
}
function emitHostState(clockOnly=false){
 if(!hostSubscribers.size)return;
 const snap={state:{...state},key,ended,clockOnly,unsaved};
 for(const fn of hostSubscribers){try{fn(snap);}catch{}}
}
function syncScheduler(){
 safeClearInterval(timer);timer=null;
 safeClearTimeout(bgTimeout);bgTimeout=null;
 if(remoteHost||!key||ended||!state.isRunning)return;
 const hidden=typeof document.hidden==='boolean'?document.hidden:false;
 const needsSecondTicks=!hidden&&(isPaneVisible()||hostSubscribers.size>0);
 if(!needsSecondTicks&&typeof setTimeout==='function'&&state.endTime>0){
  bgTimeout=setTimeout(()=>pulse(true),Math.max(0,state.endTime-Date.now())+50);
  bgTimeout?.unref?.();
 }else if(typeof setInterval==='function'){
  timer=setInterval(pulse,1000);
 }
}
function scheduleAudioSuspend(delayMs){
 safeClearTimeout(audioSuspendTimer);audioSuspendTimer=null;
 if(!audio||typeof audio.suspend!=='function'||typeof setTimeout!=='function')return;
 const ctx=audio;
 audioSuspendTimer=setTimeout(()=>{
  audioSuspendTimer=null;
  if(audio===ctx&&ctx.state==='running'){
   try{ctx.suspend()?.catch?.(()=>{});}catch{}
  }
 },delayMs);
 audioSuspendTimer?.unref?.();
}
const status=$('focus-storage-status');
function notify(text){if(status)status.textContent=text;}
function sendDesktopNotification(mode){
 try{
  if(typeof Notification!=='undefined'&&Notification.permission==='granted'&&document.hidden){
   const isBreak=mode==='short-break'||mode==='long-break';
   const title=isBreak?'☕ 休息时间到！':'🎯 深度专注达成！';
   const body=isBreak?'精力已充分蓄满，准备好开启下一轮专注了吗？':'太棒了，本次专注目标已达成！开始一段轻松小憩吧 ↗';
   new Notification(title,{body,icon:'/images/icon-192.png',tag:'lanmao-focus-notify'});
  }
 }catch(_){}
}
function requestNotificationPermission(){
 try{
  if(typeof Notification!=='undefined'&&Notification.permission==='default'){
   Notification.requestPermission().catch(()=>{});
  }
 }catch(_){}
}
async function sound(mode='focus'){
 if(!state.sound)return;
 try{sendDesktopNotification(mode);}catch(_){}
 try{
  safeClearTimeout(audioSuspendTimer);audioSuspendTimer=null;
  audio??=new(window.AudioContext||window.webkitAudioContext)();
  if(audio.state==='suspended')await audio.resume().catch(()=>{});
  const t=audio.currentTime;
  const isBreak=mode==='short-break'||mode==='long-break';
  const notes=isBreak
   ?[[783.99,0,0.4],[659.25,0.22,0.4],[523.25,0.44,0.85]]
   :[[523.25,0,0.3],[659.25,0.16,0.3],[783.99,0.32,0.3],[1046.50,0.48,0.95]];
  for(const [f,delay,dur] of notes){
   const o1=audio.createOscillator(),g1=audio.createGain();
   o1.type='sine';
   o1.frequency.setValueAtTime(f,t+delay);
   g1.gain.setValueAtTime(0.001,t+delay);
   g1.gain.linearRampToValueAtTime(0.24,t+delay+0.03);
   g1.gain.exponentialRampToValueAtTime(0.001,t+delay+dur);
   o1.connect(g1);g1.connect(audio.destination);
   o1.start(t+delay);o1.stop(t+delay+dur);

   const o2=audio.createOscillator(),g2=audio.createGain();
   o2.type='triangle';
   o2.frequency.setValueAtTime(f*2,t+delay);
   g2.gain.setValueAtTime(0.001,t+delay);
   g2.gain.linearRampToValueAtTime(0.08,t+delay+0.02);
   g2.gain.exponentialRampToValueAtTime(0.001,t+delay+dur*0.7);
   o2.connect(g2);g2.connect(audio.destination);
   o2.start(t+delay);o2.stop(t+delay+dur*0.7);
  }
  scheduleAudioSuspend(1800);
 }catch(_){}
 try{
  const pattern=(mode==='short-break'||mode==='long-break')?[150,100,150]:[200,100,200,100,350];
  navigator.vibrate?.(pattern);
 }catch(_){}
}
function previewChime(){
 if(!state.sound)return;
 try{
  safeClearTimeout(audioSuspendTimer);audioSuspendTimer=null;
  audio??=new(window.AudioContext||window.webkitAudioContext)();
  if(audio.state==='suspended')audio.resume().catch(()=>{});
  const t=audio.currentTime;
  const o=audio.createOscillator(),g=audio.createGain();
  o.type='sine';o.frequency.setValueAtTime(880,t);
  g.gain.setValueAtTime(0.001,t);
  g.gain.linearRampToValueAtTime(0.18,t+0.02);
  g.gain.exponentialRampToValueAtTime(0.001,t+0.3);
  o.connect(g);g.connect(audio.destination);
  o.start(t);o.stop(t+0.3);
  scheduleAudioSuspend(600);
 }catch(_){}
}
function unlockAudio(){
 try{
  safeClearTimeout(audioSuspendTimer);audioSuspendTimer=null;
  audio??=new(window.AudioContext||window.webkitAudioContext)();
  if(audio.state==='suspended'){
   const res=audio.resume?.();
   if(res&&typeof res.then==='function')res.then(()=>scheduleAudioSuspend(300),()=>{});
   else scheduleAudioSuspend(300);
  }else if(audio.state==='running'){
   scheduleAudioSuspend(300);
  }
 }catch{}
}
function text(id,value){const el=$(id);if(el && el.textContent!==value)el.textContent=value;}
function syncAmbientButton(){
 let enabled=true;
 try{
  const saved=localStorage.getItem('lanmao_ambient_sync_v1');
  if(saved!==null)enabled=(saved==='true');
 }catch{}
 const chk=$('ambient-pomodoro-sync');
 if(chk&&typeof chk.checked==='boolean')enabled=chk.checked;
 const btn=$('focus-ambient-toggle');
 if(btn){
  btn.setAttribute('aria-pressed',String(enabled));
  btn.setAttribute('title',enabled?'伴读声音联动开关：开 (专注自动播放/休息静音)':'伴读声音联动开关：关');
  btn.classList.toggle('off',!enabled);
 }
 const pBtn=$('pomodoro-ambient-toggle');
 if(pBtn){
  pBtn.setAttribute('aria-pressed',String(enabled));
  pBtn.textContent=enabled?'🎧 伴读联动: 开':'🎧 伴读联动: 关';
  pBtn.classList.toggle('off',!enabled);
 }
}
function toggleAmbientSync(){
 let enabled=true;
 try{
  const saved=localStorage.getItem('lanmao_ambient_sync_v1');
  if(saved!==null)enabled=(saved==='true');
 }catch{}
 const chk=$('ambient-pomodoro-sync');
 if(chk&&typeof chk.checked==='boolean')enabled=chk.checked;
 enabled=!enabled;
 try{localStorage.setItem('lanmao_ambient_sync_v1',String(enabled));}catch{}
 if(chk)chk.checked=enabled;
 syncAmbientButton();
 window.dispatchEvent(new CustomEvent('lanmao-ambient-sync-changed',{detail:{enabled}}));
}
function paint(allowStart=false,clockOnly=false){
 if(window.__lanmaoBackgroundFocus)return;
 if(!isPaneVisible()&&!remoteHost&&!clockOnly){
  // 宿主隐藏时仍允许在到点通知时刷新 title，其余视图跳过高频 DOM 重绘。
 }else if(!isPaneVisible()){
  return;
 }
 const sec=state.remainingSeconds,str=String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');
 for(const id of ['pomodoro-timer','pomodoro-mini-time','focus-main-timer','reader-pomodoro-time','shelf-pomodoro-badge'])text(id,str);
 const phase=state.plan && phaseAt(state.plan);
 const done=Boolean(phase && state.reviewWindow);
 const msg=phase?(done?'计划已完成':phase.label+(state.isRunning?'中':sec?' · 已暂停':' · 已完成')):state.isRunning?(state.mode==='focus'?'深度专注中':'正在休息'):sec===0?'本轮已完成':sec<MODES[state.mode]?'已暂停':'准备开始';
 const readingClock=$('reader-focus-clock');
 if(readingClock){
  if(!clockOnly)readingClock.hidden=!key||ended||(!phase&&!state.isRunning&&sec===MODES[state.mode]);
  readingClock.textContent=(phase?msg:state.isRunning?(state.mode==='focus'?'专注':'休息'):msg)+' '+str;
 }
 for(const id of ['reader-toggle-pomodoro','shelf-toggle-pomodoro']){
  const button=$(id);
  if(button){if(!clockOnly)button.disabled=!key||ended;button.setAttribute('aria-label',msg+' '+str+'，'+(state.isRunning?'暂停':'启动计时'));}
 }
 const circle=$('focus-progress-circle');if(circle){circle.style.strokeDashoffset=String(653.45*(1-sec/(phase?.seconds ?? MODES[state.mode])));circle.style.stroke=state.mode==='focus'?'#0071e3':state.mode==='short-break'?'#34c759':'#af52de';}
 const isDone=sec===0&&!state.isRunning;
 if(isDone){
  document.title=(state.mode==='focus'?'🔔 【专注达成！】':'☕ 【休息结束！】')+(originalTitle||'Lanmao Space | 蓝昴空间');
 }else if(state.isRunning){
  document.title='('+str+') 蓝昴空间 · '+(state.mode==='focus'?'专注中':'休息中');
 }else{
  document.title=originalTitle||'Lanmao Space | 蓝昴空间';
 }
 renderDaily();

 if(clockOnly)return;
 const label=phase?(done?'开始新一轮':state.isRunning?'暂停':sec===0?'开始下一步':'继续'):state.isRunning?'暂停':sec>0&&sec<MODES[state.mode]?'继续':'开始';
 text('pomodoro-start',label);text('focus-start-label',label);text('focus-start-icon',state.isRunning?'⏸':'▶');
 const readLink=$('study-focus-read');
 if(readLink){
  readLink.hidden=!key||ended;
  readLink.textContent=phase?(done?'打开阅读器 ↗':'带着学习计划阅读 ↗'):state.isRunning?'带着当前计时阅读 ↗':state.mode==='focus'&&sec>0&&sec<MODES.focus?'继续专注阅读 ↗':'专注读 25 分钟 ↗';
 }
 text('pomodoro-status',msg);text('focus-main-status',msg);text('focus-sound-icon',state.sound?'🔔':'🔕');
 $('focus-sound-toggle')?.setAttribute('aria-pressed',String(state.sound));
 $('focus-sound-toggle')?.setAttribute('aria-label',state.sound?'关闭提示音':'开启提示音');
 const pSound=$('pomodoro-sound-toggle');
 if(pSound){
  pSound.textContent=state.sound?'🔔':'🔕';
  pSound.setAttribute('aria-pressed',String(state.sound));
  pSound.setAttribute('aria-label',state.sound?'关闭提示音':'开启提示音');
  pSound.classList.toggle('off',!state.sound);
 }
 for(const [id,value,unit] of [['focus-completed-count',state.completedCount,'个番茄'],['focus-total-minutes',state.totalMinutes,'分钟']]){const el=$(id);if(el){const small=document.createElement('small');small.textContent=unit;el.replaceChildren(document.createTextNode(value+' '),small);}}
 for(const btn of document.querySelectorAll('.pomodoro-mode-btn,.focus-mode-btn')){const active=Number(btn.dataset.time)===MODES[state.mode];btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',String(active));}
 syncAmbientButton();
 const signal=state.isRunning+':'+state.mode;if(signal!==lastSignal){lastSignal=signal;window.dispatchEvent(new CustomEvent('lanmao-focus-state',{detail:{running:state.isRunning,mode:state.mode,allowStart}}));}
 function updateNextActionPills(){
  const mainWrap=$('focus-next-action-wrap');
  const miniWrap=$('pomodoro-next-wrap');
  const mainText=$('focus-next-pill-text');
  const mainIcon=$('focus-next-pill-icon');
  const miniBtn=$('pomodoro-next-btn');
  const isFinished=sec===0&&!state.isRunning&&!done;

  if(!isFinished){
   if(mainWrap)mainWrap.hidden=true;
   if(miniWrap)miniWrap.hidden=true;
  }else{
   let nextMode,icon,labelMain,labelMini;
   if(state.mode==='focus'){
    const isLong=state.completedCount>0&&state.completedCount%4===0;
    nextMode=isLong?'long-break':'short-break';
    icon=isLong?'🌿':'☕';
    labelMain=isLong?'太棒了！已达成 4 个番茄，开始 15 分钟长休 ↗':'太棒了！专注达成，开始 5 分钟小憩 ↗';
    labelMini=isLong?'🌿 开始 15m 长休 ↗':'☕ 开始 5m 小憩 ↗';
   }else{
    nextMode='focus';
    icon='🍅';
    labelMain='小憩结束，精力充沛！开启新一轮深度专注 ↗';
    labelMini='🍅 开始 25m 专注 ↗';
   }
   if(phase){labelMain=labelMini='开始下一步 · '+phaseAt({...state.plan,index:state.plan.index+1}).label;}
   if(mainWrap&&mainText){
    mainWrap.hidden=false;
    mainText.textContent=labelMain;
    if(mainIcon)mainIcon.textContent=icon;
    $('focus-next-pill-btn')?.setAttribute('data-target-mode',nextMode);
   }
   if(miniWrap&&miniBtn){
    miniWrap.hidden=false;
    miniBtn.textContent=labelMini;
    miniBtn.setAttribute('data-target-mode',nextMode);
   }
  }
 }
 updateNextActionPills();
}
// ===== 每日专注时长统计（仅学习页有节点；缺节点时为零开销） =====
let dailyViewMonth=null,dailySig='';
function dailyFmt(sec){const m=Math.round(sec/60);if(m<1)return'不足 1 分钟';const h=Math.floor(m/60),r=m%60;return h?`${h} 小时${r?' '+r+' 分':''}`:`${r} 分钟`;}
function dailyShiftYm(ym,dir){const y=Number(ym.slice(0,4)),m=Number(ym.slice(5,7));let n=m+dir,y2=y;if(n<1){n=12;y2--;}if(n>12){n=1;y2++;}return y2+'-'+String(n).padStart(2,'0');}
function renderDaily(){
 const chart=$('study-daily-chart');if(!chart)return;
 const daily=(state.daily&&typeof state.daily==='object')?state.daily:{};
 const now=Date.now(),today=dayAt(now),curYm=today.slice(0,7);
 const ym=dailyViewMonth??curYm;
 const pending=Math.max(0,state.isRunning&&state.mode==='focus'?(state.plan?phaseAt(state.plan).seconds:MODES.focus)-state.remainingSeconds-(state.phaseElapsed||0):0);
 const dim=new Date(Number(ym.slice(0,4)),Number(ym.slice(5,7)),0).getDate();
 const secs=[];let max=1,total=0,activeDays=0;
 for(let d=1;d<=dim;d++){const k=ym+'-'+String(d).padStart(2,'0');let v=Number(daily[k])||0;if(k===today)v+=pending;secs.push(v);total+=v;if(v>0)activeDays++;if(v>max)max=v;}
 const sig=ym+'|'+secs.map(v=>Math.round(v/60)).join(',');
 if(sig===dailySig)return;dailySig=sig;
 const bars=document.createDocumentFragment(),axis=document.createDocumentFragment();
 for(let i=0;i<dim;i++){
  const bar=document.createElement('span');const v=secs[i];
  if(v>0)bar.style.height=Math.max(6,Math.round(v/max*100))+'%';
  else{bar.style.height='2px';bar.classList.add('zero');}
  if(i+1===Number(today.slice(8))&&ym===curYm)bar.classList.add('today');
  bars.appendChild(bar);
  const lab=document.createElement('span');const d=i+1;
  lab.textContent=d===Number(today.slice(8))&&ym===curYm||d%5===0&&d!==dim||d===dim?String(d):'';
  axis.appendChild(lab);
 }
 chart.replaceChildren(bars);
 const axisEl=$('study-daily-axis');if(axisEl)axisEl.replaceChildren(axis);
 text('study-daily-month',ym.slice(0,4)+' 年 '+Number(ym.slice(5,7))+' 月');
 const avg=activeDays?Math.round(total/activeDays):0;
 let streak=0,best=0;for(const v of secs){if(v>0){streak++;if(streak>best)best=streak;}else streak=0;}
 if(total>0){
  const parts=[`合计 ${dailyFmt(total)}`];if(activeDays>1)parts.push(`日均 ${dailyFmt(avg)}`);if(best>1)parts.push(`最长连续 ${best} 天`);
  text('study-daily-summary',(ym===curYm&&pending>0?`进行中 ${dailyFmt(pending)} · `:'')+parts.join(' · '));
 }else text('study-daily-summary','这个月还没有专注记录，开始一个 25 分钟番茄吧。');
 const prev=$('study-daily-prev'),next=$('study-daily-next'),nowBtn=$('study-daily-now');
 const earliest=(Object.keys(daily).sort()[0]||'').slice(0,7);
 if(prev)prev.disabled=Boolean(earliest)&&ym<=earliest;
 if(next)next.disabled=ym>=curYm;
 if(nowBtn)nowBtn.hidden=ym===curYm;
 const list=$('study-daily-list');
 if(list){
  const frag=document.createDocumentFragment();
  for(let d=dim;d>=1;d--){const v=secs[d-1];if(v<=0)continue;const li=document.createElement('li');
   li.textContent=`${Number(ym.slice(5,7))} 月 ${d} 日 · ${dailyFmt(v)}${ym===curYm&&d===Number(today.slice(8))&&pending>0?'（含进行中）':''}`;frag.appendChild(li);}
  if(!frag.childNodes.length){const li=document.createElement('li');li.textContent='这个月还没有专注记录';frag.appendChild(li);}
  list.replaceChildren(frag);
 }
}
$('study-daily-prev')?.addEventListener('click',()=>{if(dailyViewMonth===null)dailyViewMonth=dayAt(Date.now()).slice(0,7);dailyViewMonth=dailyShiftYm(dailyViewMonth,-1);renderDaily();});
$('study-daily-next')?.addEventListener('click',()=>{if(dailyViewMonth===null)dailyViewMonth=dayAt(Date.now()).slice(0,7);dailyViewMonth=dailyShiftYm(dailyViewMonth,1);renderDaily();});
$('study-daily-now')?.addEventListener('click',()=>{dailyViewMonth=null;renderDaily();});
// A failed write leaves the previous clock readable. Keep this tab's newer clock
// until a write succeeds or another tab actually changes the stored value.
const storageHint='仅保存于此账号的当前浏览器；手机 App 与其他设备分别计时。锁屏提示受系统限制。';
function showStorageState(){
 notify(unsaved?'本机暂时无法保存。计时仍可使用，离开页面前请检查存储空间。':storageHint);
}
function load(){
 try{
  const raw=localStorage.getItem(key);
  readable=true;
  if(unsaved && (raw===lastRead || (lastRead===undefined && raw==null)))return state;
  lastRead=raw;
  if(unsaved){unsaved=false;showStorageState();}
  return readFocus(raw,Date.now());
 }catch{
  readable=false;unsaved=true;showStorageState();
  return state;
 }
}
function publishNativeFocus(){
 try{
  const label=state.plan&&typeof phaseAt==='function'?phaseAt(state.plan).label:state.mode==='short-break'?'短暂小憩':state.mode==='long-break'?'深度长休':'深度专注';
  const detail={running:Boolean(state.isRunning),mode:state.mode,endTime:state.isRunning?state.endTime:0,sound:Boolean(state.sound),label};
  (window.__lanmaoNativeState??={}).focus=detail;
  if(typeof CustomEvent==='function')window.dispatchEvent?.(new CustomEvent('lanmao-native-focus',{detail}));
 }catch{}
}
function persist(){
 const before=unsaved;
 if(readable){
  try{
   const raw=JSON.stringify(state);
   localStorage.setItem(key,raw);
   lastRead=raw;
   unsaved=false;
  }catch{unsaved=true;}
 }
 if(unsaved!==before)showStorageState();
 publishNativeFocus();
}
async function mutate(action){
 if(remoteHost&&typeof remoteHost.mutate==='function')return remoteHost.mutate(action);
 if(!key||ended)return;
 if(working){
  if(action?.type==='pause')queuedPause=action;
  return;
 }
 working=true;
 const work=()=>{
  if(ended)return;
  const previous=load();
  const result=changeFocus(previous,action,Date.now());
  state=result.state;
  const ignoredPause=action?.type==='pause'&&(!previous.isRunning||previous.endTime!==action.endTime);
  if(!ignoredPause||result.completed){
   persist();
   if(action!=='tick'||result.completed)window.dispatchEvent(new CustomEvent('lanmao-plan-updated'));
  }else publishNativeFocus();
  syncScheduler();emitHostState();
  paint(action?.type==='start-plan'||action==='read'||action==='toggle'||(action==='next'&&state.mode!==previous.mode));
  if(action==='sound'&&state.sound)previewChime();
  if(result.completed)sound(previous.mode);
 };
 try{if(navigator.locks)await navigator.locks.request(key,work);else work();}
 finally{
  working=false;
  if(queuedPause){
   const pause=queuedPause;
   queuedPause=null;
   await mutate(pause);
  }
 }
}
window.addEventListener('lanmao-start-study', async event=>{
 if(key!=='lanmao_focus_v3_'+event.detail.uid || ended)return;
 await mutate({type:'start-plan',plan:event.detail.plan});
 window.dispatchEvent(new CustomEvent('lanmao-plan-updated'));
});
$('helper-end')?.addEventListener('click',async()=>{await mutate('cancel-plan');window.dispatchEvent(new CustomEvent('lanmao-plan-updated'));});
function pulse(forcePaint=false){
 if(remoteHost)return;
 if(!key||ended)return;
 const result=reconcileFocus(state,Date.now());
 if(result.completed||state.date!==result.state.date){mutate('tick');return;}
 const secondsChanged=state.remainingSeconds!==result.state.remainingSeconds;
 state=result.state;
 if(forcePaint || secondsChanged){emitHostState(!forcePaint);paint(false,!forcePaint);}
}
$('study-focus-read')?.addEventListener('click',event=>{
 if(!key||ended){event.preventDefault();return;}
 unlockAudio();
 mutate('read');
});
for(const id of ['reader-toggle-pomodoro','shelf-toggle-pomodoro'])$(id)?.addEventListener('click',()=>{
 unlockAudio();mutate(!state.isRunning&&state.remainingSeconds===0?'next':'toggle');
});
for(const id of ['pomodoro-start','focus-main-start'])$(id)?.addEventListener('click',()=>{unlockAudio();requestNotificationPermission();mutate('toggle');});
for(const id of ['pomodoro-reset','focus-main-reset'])$(id)?.addEventListener('click',()=>mutate('reset'));
$('focus-sound-toggle')?.addEventListener('click',()=>{unlockAudio();requestNotificationPermission();mutate('sound');});
$('pomodoro-sound-toggle')?.addEventListener('click',()=>{unlockAudio();requestNotificationPermission();mutate('sound');});
$('focus-ambient-toggle')?.addEventListener('click',()=>{unlockAudio();toggleAmbientSync();});
$('pomodoro-ambient-toggle')?.addEventListener('click',()=>{unlockAudio();toggleAmbientSync();});
for(const btn of document.querySelectorAll('.pomodoro-mode-btn,.focus-mode-btn'))btn.addEventListener('click',()=>mutate(Object.keys(MODES).find(k=>MODES[k]===Number(btn.dataset.time))));
function advanceToNextPhase(){
 unlockAudio();
 return mutate('next');
}
$('focus-next-pill-btn')?.addEventListener('click',advanceToNextPhase);
$('pomodoro-next-btn')?.addEventListener('click',advanceToNextPhase);
function panel(open){if($('pomodoro-panel'))$('pomodoro-panel').hidden=!open;$('pomodoro-toggle')?.setAttribute('aria-expanded',String(open));}
$('pomodoro-toggle')?.addEventListener('click',()=>panel($('pomodoro-panel').hidden));$('pomodoro-close')?.addEventListener('click',()=>panel(false));

let zenOpener=null;
function setZenMode(active){
 const isZen=document.body?.classList.contains('focus-zen-active');
 if(active===isZen)return;
 if(active){
  zenOpener=document.activeElement;
  document.body?.classList.add('focus-zen-active');
  $('focus-zen-toggle')?.setAttribute('aria-pressed','true');
  $('focus-zen-close')?.focus();
 }else{
  document.body?.classList.remove('focus-zen-active');
  $('focus-zen-toggle')?.setAttribute('aria-pressed','false');
  if(zenOpener&&typeof zenOpener.focus==='function')zenOpener.focus();
  else $('focus-zen-toggle')?.focus();
 }
}
function toggleZenMode(){setZenMode(!document.body?.classList.contains('focus-zen-active'));}
$('focus-zen-toggle')?.addEventListener('click',toggleZenMode);
$('focus-zen-close')?.addEventListener('click',()=>setZenMode(false));

function isInputActive(target){
 return Boolean(target?.isContentEditable || target?.closest?.(
  'input, textarea, select, button, a[href], summary, [role="button"], [role="link"], [role="radio"], [role="checkbox"], [role="switch"], [role="tab"]'
 ));
}

window.addEventListener('lanmao-native-pause-focus',event=>{
 const endTime=event.detail?.endTime??state.endTime;
 if(Number.isFinite(endTime)&&endTime>0)mutate({type:'pause',endTime});
});
window.addEventListener('storage',e=>{
 if(remoteHost||!key||ended||(e.key!==key&&e.key!==null))return;
 if(e.key===null){lastRead=undefined;unsaved=false;showStorageState();}
 state=load();
 if(state.isRunning&&state.endTime<=Date.now()){mutate('tick');return;}
 state=reconcileFocus(state,Date.now()).state;
 syncScheduler();emitHostState();paint();
});
window.addEventListener('pageshow',()=>{if(!remoteHost&&key&&!ended){state=load();pulse(true);syncScheduler();}else if(remoteHost){const snap=remoteHost.getSnapshot?.();if(snap){state=snap.state;key=snap.key;ended=snap.ended;paint();}}});
document.addEventListener('visibilitychange',()=>{if(!remoteHost&&!document.hidden&&key){state=load();pulse(true);syncScheduler();}else if(!remoteHost&&document.hidden&&key){syncScheduler();}else if(remoteHost&&!document.hidden){const snap=remoteHost.getSnapshot?.();if(snap){state=snap.state;key=snap.key;ended=snap.ended;paint();}}});
window.addEventListener('lanmao-pane-visibility',event=>{
 paneVisible=event?.detail?.active!==false;
 if(paneVisible){
  if(remoteHost){const snap=remoteHost.getSnapshot?.();if(snap){state=snap.state;key=snap.key;ended=snap.ended;}}
  else if(key&&!ended){pulse(true);syncScheduler();}
  paint();
 }else if(!remoteHost&&key&&!ended){
  syncScheduler();
 }
});
window.addEventListener('pagehide',event=>{
 if(!event.persisted){unsubRemote?.();unsubRemote=null;}
});
document.addEventListener('keydown',e=>{
 if(window.__lanmaoBackgroundFocus||!isPaneVisible()||$('view-reader')||e.defaultPrevented||e.isComposing)return;
 if(e.key==='Escape'){
  if(document.body?.classList.contains('focus-zen-active')){setZenMode(false);e.preventDefault();return;}
  panel(false);
  return;
 }
 if(!key||ended||e.repeat||isInputActive(e.target)||e.metaKey||e.ctrlKey||e.altKey)return;
 const k=e.key?e.key.toLowerCase():'';
 if(e.code==='Space'||e.key===' '){
  e.preventDefault();
  if(state.remainingSeconds===0&&!state.isRunning){
   advanceToNextPhase();
  }else{
   unlockAudio();requestNotificationPermission();mutate('toggle');
  }
 }else if(k==='r'){
  e.preventDefault();mutate('reset');
 }else if(k==='m'){
  e.preventDefault();unlockAudio();requestNotificationPermission();mutate('sound');
 }else if(k==='z'){
  e.preventDefault();toggleZenMode();
 }
});
function attachRemoteFocusHost(host){
 if(!host||remoteHost===host)return true;
 safeClearInterval(timer);timer=null;
 safeClearTimeout(bgTimeout);bgTimeout=null;
 unsubRemote?.();
 remoteHost=host;
 unsubRemote=host.subscribe(snap=>{
  if(!snap)return;
  state=snap.state;key=snap.key;ended=snap.ended;
  if(unsaved!==Boolean(snap.unsaved)){unsaved=Boolean(snap.unsaved);showStorageState();}
  if(isPaneVisible())paint(false,Boolean(snap.clockOnly));
 });
 showStorageState();
 return true;
}
async function init(){try{
 const topWin=sameOriginTopWin();
 if(topWin){
  if(typeof topWin.__lanmaoEnsureFocusHost==='function'){
   try{
    const host=await topWin.__lanmaoEnsureFocusHost();
    if(host&&attachRemoteFocusHost(host))return;
   }catch{/* 顶层模块不可用时继续走单页兼容路径。 */}
  }
  if(typeof attachTopFocusHost==='function'){
   if(attachTopFocusHost(window,host=>attachRemoteFocusHost(host)))return;
  }else{
   if(topWin.__lanmaoFocusHost&&attachRemoteFocusHost(topWin.__lanmaoFocusHost))return;
   topWin.addEventListener?.('lanmao-focus-host-ready',()=>{
    if(topWin.__lanmaoFocusHost)attachRemoteFocusHost(topWin.__lanmaoFocusHost);
   },{once:true});
  }
 }
 const client=await getSupabase(),{data,error}=typeof getCachedSession==='function'?await getCachedSession({client}):await client.auth.getSession();if(error||!data.session)return;
 if(remoteHost)return;
 const uid=data.session.user.id;key='lanmao_focus_v3_'+uid;await mutate('tick');publishNativeFocus();
 client.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_OUT'||(session?.user?.id&&session.user.id!==uid)){ended=true;unsaved=false;lastRead=undefined;readable=false;safeClearInterval(timer);timer=null;safeClearTimeout(bgTimeout);bgTimeout=null;safeClearTimeout(audioSuspendTimer);audioSuspendTimer=null;setZenMode(false);state=freshFocus(Date.now());publishNativeFocus();document.title=originalTitle||'Lanmao Space | 蓝昴空间';emitHostState();paint();panel(false);audio?.close().catch(()=>{});}});
 if(!topWin){
  const hostApi={
   getSnapshot:()=>({state:{...state},key,ended,unsaved}),
   subscribe(fn){if(typeof fn!=='function')return()=>{};hostSubscribers.add(fn);fn({state:{...state},key,ended,unsaved});return()=>hostSubscribers.delete(fn);},
   mutate:action=>mutate(action),
   getActiveTimerCount:()=>Number(Boolean(timer))+Number(Boolean(bgTimeout)),
  };
  if(typeof registerFocusHost==='function'){
   registerFocusHost(window,hostApi);
  }else{
   window.__lanmaoFocusHost=hostApi;
   if(typeof CustomEvent==='function')window.dispatchEvent?.(new CustomEvent('lanmao-focus-host-ready'));
  }
 }
 showStorageState();
 paint();syncScheduler();
}catch{notify('专注钟暂不可用，请联网并登录后重试。');}}
paint();
const focusReady=init();
if(!sameOriginTopWin())window.__lanmaoFocusReady=focusReady;
