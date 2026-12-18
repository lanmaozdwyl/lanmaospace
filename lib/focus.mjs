// 只保存当前账号在当前浏览器的数据；不提供跨设备同步。
import {studyPlan,phaseAt} from './study-plan.mjs';
export const MODES = Object.freeze({focus:1500,'short-break':300,'long-break':900});
export function dayAt(ms){const d=new Date(ms);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}
export function freshFocus(now){return {mode:'focus',remainingSeconds:1500,isRunning:false,endTime:0,sound:true,date:dayAt(now),completedCount:0,totalMinutes:0};}
export function readFocus(raw,now){
 const s=freshFocus(now);let p;try{p=JSON.parse(raw);}catch{return s;}if(!p||typeof p!=='object')return s;
 s.mode=Object.hasOwn(MODES,p.mode)?p.mode:'focus';let max=MODES[s.mode];
 const plan=studyPlan(p.plan);
 if(plan && Number.isInteger(p.plan.index) && plan.steps[p.plan.index] && Number.isFinite(p.plan.start)){
  s.plan={...plan,index:p.plan.index,start:p.plan.start};
  const phase=phaseAt(s.plan);max=phase.seconds;s.mode=phase.mode;
 }
 if(Number.isFinite(p.reviewWindow?.start)&&Number.isFinite(p.reviewWindow?.end))s.reviewWindow={start:p.reviewWindow.start,end:p.reviewWindow.end};
 s.remainingSeconds=Number.isFinite(p.remainingSeconds)?Math.max(0,Math.min(max,Math.ceil(p.remainingSeconds))):max;
 s.sound=p.sound!==false;s.date=typeof p.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(p.date)?p.date:s.date;
 for(const k of ['completedCount','totalMinutes'])s[k]=Number.isSafeInteger(p[k])&&p[k]>=0?Math.min(p[k],100000000):0;
 s.endTime=Number.isFinite(p.endTime)&&p.endTime>0&&p.endTime<=now+max*1000?p.endTime:0;s.isRunning=p.isRunning===true&&s.endTime>0;
 if(s.plan && !s.isRunning && !s.remainingSeconds && !s.reviewWindow && phaseAt(s.plan).last){
  s.reviewWindow={start:s.plan.start,end:now};
 }
 return s;
}
export function reconcileFocus(input,now){
 const s={...input};const today=dayAt(now);let completed=false;
 if(s.date!==today){s.date=today;s.completedCount=0;}
 if(s.isRunning){
  s.remainingSeconds=Math.max(0,Math.ceil((s.endTime-now)/1000));
  if(s.remainingSeconds===0){completed=true;s.isRunning=false;
   const phase=s.plan && phaseAt(s.plan);
   if(s.mode==='focus'){if((!phase || phase.last) && dayAt(s.endTime)===today)s.completedCount++;s.totalMinutes+=(phase?.seconds ?? MODES[s.mode])/60;}
   if(phase?.last)s.reviewWindow={start:s.plan.start,end:s.endTime};
   s.endTime=0;
  }
 }
 return {state:s,completed};
}
export function changeFocus(input,action,now){
 let {state:s,completed}=reconcileFocus(input,now);
 if(action?.type==='pause'){
  // 暂停只属于通知发出时的这一轮。到期结算、已暂停、已换阶段都不能启动计时。
  if(s.isRunning&&s.endTime===action.endTime){
   s.isRunning=false;
   s.endTime=0;
  }
  return {state:s,completed};
 }
 if(action?.type==='start-plan'){
  const plan=studyPlan(action.plan);
  if(!plan || s.isRunning || (!s.plan && s.remainingSeconds>0 && s.remainingSeconds<MODES[s.mode]) || (s.plan && !s.reviewWindow))return {state:s,completed};
  s.plan={...plan,index:0,start:now};delete s.reviewWindow;
  s.mode='focus';s.remainingSeconds=phaseAt(s.plan).seconds;s.endTime=now+s.remainingSeconds*1000;s.isRunning=true;
  return {state:s,completed};
 }
 if(s.plan){
  const phase=phaseAt(s.plan);
  if(action==='cancel-plan' || Object.hasOwn(MODES,action)){
   s.reviewWindow??={start:s.plan.start,end:now};delete s.plan;
   s.mode=Object.hasOwn(MODES,action)?action:'focus';s.remainingSeconds=MODES[s.mode];s.isRunning=false;s.endTime=0;
   return {state:s,completed};
  }
  if(['read','toggle','next','reset'].includes(action)){
   if(s.reviewWindow){
    if(action==='read')return {state:s,completed};
    // Leave the finished plan while retaining its review period for the helper.
    delete s.plan;
    s.mode='focus';s.remainingSeconds=MODES.focus;
    s.isRunning=action!=='reset';s.endTime=s.isRunning?now+MODES.focus*1000:0;
    return {state:s,completed};
   }
   if(action==='reset'){s.remainingSeconds=phase.seconds;s.isRunning=false;s.endTime=0;}
   else if(action==='toggle'&&s.isRunning){s.isRunning=false;s.endTime=0;}
   else if(!s.isRunning && (action!=='next'||s.remainingSeconds===0)){
    if(!s.remainingSeconds){s.plan={...s.plan,index:s.plan.index+1};const next=phaseAt(s.plan);s.mode=next.mode;s.remainingSeconds=next.seconds;}
    s.endTime=now+s.remainingSeconds*1000;s.isRunning=true;
   }
   return {state:s,completed};
  }
 }
 if(action==='read'&&!s.isRunning){
  if(s.mode!=='focus'||s.remainingSeconds===0)s.remainingSeconds=MODES.focus;
  s.mode='focus';s.endTime=now+s.remainingSeconds*1000;s.isRunning=true;
 }
 else if(action==='toggle'){if(s.isRunning){s.isRunning=false;s.endTime=0;}else{s.remainingSeconds=s.remainingSeconds||MODES[s.mode];s.endTime=now+s.remainingSeconds*1000;s.isRunning=true;}}
 else if(action==='next'&&!s.isRunning&&s.remainingSeconds===0){
  const longBreak=s.completedCount>0&&s.completedCount%4===0;
  s.mode=s.mode==='focus'?(longBreak?'long-break':'short-break'):'focus';
  s.remainingSeconds=MODES[s.mode];
  s.endTime=now+s.remainingSeconds*1000;
  s.isRunning=true;
 }
 else if(action==='reset'){s.remainingSeconds=MODES[s.mode];s.isRunning=false;s.endTime=0;}
 else if(action==='sound')s.sound=!s.sound;
 else if(Object.hasOwn(MODES,action)){s.mode=action;s.remainingSeconds=MODES[action];s.isRunning=false;s.endTime=0;}
 return {state:s,completed};
}

export function hasFocusProgress(state) {
 return Boolean(state && (state.isRunning || (state.plan ? !state.reviewWindow :
  state.remainingSeconds>0 && state.remainingSeconds<MODES[state.mode])));
}
