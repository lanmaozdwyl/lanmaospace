(function(){
 if(window.LanmaoNativeBridge||!window.LanmaoNative)return;
 const bridge=window.LanmaoNative;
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
  const dark=root?.dataset?.theme==='dark'||(!root?.dataset?.theme&&Boolean(media?.matches));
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
 function pauseFromNotification(){
  try{
   if(typeof CustomEvent==='function'){
    window.dispatchEvent(new CustomEvent('lanmao-native-pause-ambient'));
    window.dispatchEvent(new CustomEvent('lanmao-native-pause-focus'));
   }
  }catch{}
 }
 bridge.onmessage=function(e){
  let m;
  try{m=JSON.parse(e?.data);}catch{return;}
  if(m&&m.type==='pause_all')pauseFromNotification();
 };
 window.addEventListener('lanmao-native-focus',e=>pushFocus(e?.detail));
 window.addEventListener('lanmao-native-ambient',e=>pushAmbient(e?.detail));
 if(typeof MutationObserver==='function'&&document.documentElement){
  try{
   new MutationObserver(()=>syncTheme()).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  }catch{}
 }
 try{
  const media=typeof matchMedia==='function'?matchMedia('(prefers-color-scheme: dark)'):null;
  media?.addEventListener?.('change',()=>syncTheme());
 }catch{}
 syncTheme();
 const initial=window.__lanmaoNativeState;
 if(initial?.focus)pushFocus(initial.focus);
 if(initial?.ambient)pushAmbient(initial.ambient);
 window.LanmaoNativeBridge={syncTheme,pauseFromNotification};
})();
