(function(){
 if(window.LanmaoExport||!window.LanmaoFiles)return;
 const bridge=window.LanmaoFiles,names=new Map(),maxBytes=64*1024*1024;
 let transfer=null;

 function send(type,body){
  bridge.postMessage(JSON.stringify({type,id:transfer.id,...body}));
 }
 function request(type,body,expected){
  return new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>finish('timeout'),120000);
   function finish(result){
    clearTimeout(timeout);
    transfer.finish=null;
    if(result===expected)resolve();
    else reject(new Error(result));
   }
   transfer.finish=finish;
   try{send(type,body);}catch{finish('error');}
  });
 }
 bridge.onmessage=function(e){
  let message;
  try{message=JSON.parse(e.data);}catch{return;}
  if(transfer&&message?.id===transfer.id)transfer.finish?.(message.type);
 };
 document.addEventListener('click',function(e){
  const a=e.target.closest?.('a[download]');
  if(a&&a.href.startsWith('blob:'))names.set(a.href,a.download);
 },true);

 // 书架直接传 Blob，其他下载仍从 WebView 的同源 blob URL 进入。两种入口共用传输锁。
 async function save(source,name){
  if(transfer)return 'busy';
  transfer={id:String(Date.now())+'-'+Math.random().toString(36).slice(2)};
  try{
   const blob=typeof source==='string'?await(await fetch(source)).blob():source;
   if(blob.size>maxBytes)return 'too-large';
   await request('begin',{size:blob.size,name,mime:blob.type||'application/octet-stream'},'ready');
   for(let offset=0;offset<blob.size;offset+=65536){
    const bytes=new Uint8Array(await blob.slice(offset,offset+65536).arrayBuffer());
    let raw='';
    for(let i=0;i<bytes.length;i++)raw+=String.fromCharCode(bytes[i]);
    await request('chunk',{offset,data:btoa(raw)},'ack');
   }
   await request('end',{},'done');
   return 'done';
  }catch(e){
   if(e.message==='cancel'||e.message==='busy')return e.message;
   try{send('abort');}catch{}
   return e.message==='timeout'?'timeout':'error';
  }finally{transfer=null;}
 }
 window.LanmaoExport={
  maxBytes,
  saveBlob(blob,name){return blob instanceof Blob?save(blob,name):Promise.resolve('error');},
  remember(url,name){if(url&&name&&String(url).startsWith('blob:'))names.set(url,name);},
  async start(url){
   if(!url.startsWith('blob:https://lanmaospace-app.pages.dev/'))return;
   const result=await save(url,names.get(url)||'lanmao-export.bin');
   names.delete(url);
   if(result==='too-large')alert('单个导出文件不能超过 64 MiB。');
   else if(result==='busy')alert('另一个文件正在保存，请稍后再试。');
   else if(result!=='done'&&result!=='cancel')alert('导出没有完成，请检查保存位置后重试。');
   return result;
  }
 };
})();
