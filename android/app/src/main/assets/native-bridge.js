(function(){
 if(window.LanmaoNativeBridge||!window.LanmaoNative)return;
 const bridge=window.LanmaoNative;
 try{
  document.documentElement?.classList?.add('lanmao-native-tabs');
  document.body?.classList?.add('lanmao-native-tabs');
 }catch{}
 function send(msg){try{bridge.postMessage(JSON.stringify(msg));}catch{}}
 function rgbToHex(raw){
  const m=typeof raw==='string'&&raw.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if(!m)return '';
  const hex=n=>Math.max(0,Math.min(255,Number(n))).toString(16).padStart(2,'0');
  return '#'+hex(m[1])+hex(m[2])+hex(m[3]);
 }
 function syncTheme(){
  const root=document.documentElement;
  const media=typeof matchMedia==='function'?matchMedia('(prefers-color-scheme: dark)'):null;
  const readerTheme=root?.dataset?.readerTheme;
  const dark=readerTheme
   ?readerTheme==='dark'
   :(root?.dataset?.theme==='dark'||(!root?.dataset?.theme&&Boolean(media?.matches)));
  let bg='';
  try{
   const target=document.body||root;
   if(typeof getComputedStyle==='function'&&target){
    bg=rgbToHex(getComputedStyle(target).backgroundColor);
   }
  }catch{}
  if(!bg)bg=dark?'#1d1d1f':'#fbfbfd';
  send({type:'theme',dark:Boolean(dark),bg});
 }
 let lastHideTabBar=false;
 function syncChrome(){
  let hideTabBar=false;
  try{
   const readerView=document.getElementById?.('view-reader');
   const inReader=Boolean(readerView&&!readerView.hidden);
   const inZen=Boolean(document.body?.classList?.contains?.('focus-zen-active'));
   const inKb=Boolean(document.body?.classList?.contains?.('mobile-keyboard'));
   hideTabBar=inReader||inZen||inKb;
  }catch{}
  if(hideTabBar!==lastHideTabBar){
   lastHideTabBar=hideTabBar;
   send({type:'chrome',hideTabBar});
  }
 }
 function setTabVisible(active){
  const next=active?'1':'0';
  try{
   const root=document.documentElement;
   if(root?.dataset){
    if(root.dataset.shellPaneActive===next)return;
    root.dataset.shellPaneActive=next;
   }
   if(typeof CustomEvent==='function'){
    window.dispatchEvent(new CustomEvent('lanmao-pane-visibility',{detail:{active:Boolean(active)}}));
   }
  }catch{}
 }
 function pushFocus(detail){
  if(!detail||typeof detail!=='object')return;
  send({
   type:'focus',
   running:Boolean(detail.running),
   mode:String(detail.mode||'focus'),
   endTime:Number(detail.endTime)||0,
   sound:detail.sound!==false,
   label:String(detail.label||'')
  });
 }
 function pushAmbient(detail){
  if(!detail||typeof detail!=='object')return;
  send({
   type:'ambient',
   playing:Boolean(detail.playing),
   label:String(detail.label||'')
  });
 }
 function pauseAmbientFromNotification(){
  try{
   if(typeof CustomEvent==='function'){
    window.dispatchEvent(new CustomEvent('lanmao-native-pause-ambient'));
   }
  }catch{}
 }
 function pauseFromNotification(endTime){
  try{
   if(typeof CustomEvent==='function'){
    window.dispatchEvent(new CustomEvent('lanmao-native-pause-ambient'));
    window.dispatchEvent(new CustomEvent('lanmao-native-pause-focus',{detail:{endTime}}));
   }
  }catch{}
 }
 function applySiteTheme(choice){
  const valid=choice==='light'||choice==='dark'?choice:undefined;
  try{
   if(typeof localStorage!=='undefined'){
    if(valid)localStorage.setItem('lanmao_theme',valid);
    else localStorage.removeItem('lanmao_theme');
   }
  }catch{}
  try{
   const root=document.documentElement;
   const body=document.body;
   for(const el of [root,body]){
    if(!el?.dataset)continue;
    if(valid)el.dataset.theme=valid;
    else delete el.dataset.theme;
   }
   const btn=document.getElementById?.('theme-toggle');
   if(btn){
    const media=typeof matchMedia==='function'?matchMedia('(prefers-color-scheme: dark)'):null;
    const dark=valid==='dark'||(!valid&&Boolean(media?.matches));
    const label=dark?'切换至亮色模式':'切换至暗色模式';
    btn.setAttribute?.('aria-label',label);
    btn.title=label;
    btn.innerHTML=dark?'<span aria-hidden="true">☀️</span>':'<span aria-hidden="true">🌙</span>';
   }
  }catch{}
  syncTheme();
 }
 function triggerSignOut(){
  try{
   const existing=document.querySelector?.('[data-signout]');
   if(existing&&typeof existing.click==='function'){
    existing.click();
    return true;
   }
   if(typeof document.createElement==='function'&&document.body?.appendChild){
    const tmp=document.createElement('button');
    tmp.type='button';
    tmp.setAttribute('data-signout','');
    if(tmp.style)tmp.style.display='none';
    document.body.appendChild(tmp);
    tmp.click();
    tmp.remove?.();
    return true;
   }
  }catch{}
  return false;
 }
 function scrollToTarget(id){
  try{
   if(!id)return false;
   const session=id==='review'&&document.getElementById?.('review-session');
   const el=session&&!session.hidden?session:document.getElementById?.(id);
   if(el){
    el.scrollIntoView?.({behavior:'smooth',block:'start'});
    return true;
   }
  }catch{}
  return false;
 }
 // 复用已打开的标签时没有页面加载事件。同步地址后通知页面，即使再次进入同一小节。
 function openSection(id){
  try{
   if(!id||!document.getElementById(id))return false;
   const url=new URL(window.location.href);
   url.hash=id;
   if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url.href);
   window.dispatchEvent(new CustomEvent('lanmao-route-change',{detail:{hash:url.hash}}));
   return scrollToTarget(id);
  }catch{return false;}
 }
 function openSpotlight(){
  try{
   const btn=document.getElementById?.('spotlight-trigger');
   if(btn&&typeof btn.click==='function'){
    btn.click();
    return true;
   }
  }catch{}
  return false;
 }
 bridge.onmessage=function(e){
  let m;
  try{m=JSON.parse(e?.data);}catch{return;}
  if(m&&m.type==='pause_all')pauseFromNotification(m.endTime);
  else if(m&&m.type==='pause_ambient')pauseAmbientFromNotification();
 };
 window.addEventListener('lanmao-native-focus',e=>pushFocus(e?.detail));
 window.addEventListener('lanmao-native-ambient',e=>pushAmbient(e?.detail));
 if(typeof MutationObserver==='function'){
  try{
   const observer=new MutationObserver(()=>{syncTheme();syncChrome();});
   if(document.documentElement){
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-reader-theme']});
   }
   if(document.body){
    try{observer.observe(document.body,{attributes:true,attributeFilter:['class']});}catch{}
   }
   const readerView=document.getElementById?.('view-reader');
   if(readerView){
    try{observer.observe(readerView,{attributes:true,attributeFilter:['hidden','class']});}catch{}
   }
  }catch{}
 }
 try{
  const media=typeof matchMedia==='function'?matchMedia('(prefers-color-scheme: dark)'):null;
  media?.addEventListener?.('change',()=>syncTheme());
 }catch{}
 syncTheme();
 syncChrome();
 const initial=window.__lanmaoNativeState;
 if(initial?.focus)pushFocus(initial.focus);
 if(initial?.ambient)pushAmbient(initial.ambient);
 window.LanmaoNativeBridge={
  syncTheme,
  syncChrome,
  setTabVisible,
  pauseFromNotification,
  pauseAmbientFromNotification,
  applySiteTheme,
  triggerSignOut,
  openSection,
  scrollToTarget,
  openSpotlight
 };
})();
