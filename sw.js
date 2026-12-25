// 只缓存离线提示与静态装饰资源，不缓存页面、配置、登录链接或用户数据。
// ASSETS 里带 ?v= 的地址是精确匹配（fetch 里用 pathname+search 比对）。
// 每次提升 lib/ui/*.css 的 ?v= 版本号，必须同步改这里的 ASSETS 并换一个 CACHE_NAME，
// 否则已安装的旧 SW 会一直把缓存里的旧样式发给新页面。
// 发布前跑 scripts/verify-space-release-gate.mjs --strict-cache，它会核对各页 ?v=。
const CACHE_NAME='lanmaospace-shell-v3';
const ASSETS=['/offline.html','/style.css','/lib/ui/tokens.css?v=20261215a','/lib/ui/components.css?v=20261215a','/lib/ui/fallback-start.css?v=20261215a','/images/icon-192.png','/images/icon-512.png'];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE_NAME).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('lanmaospace-')&&k!==CACHE_NAME).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
 const u=new URL(event.request.url);
 if(event.request.method!=='GET'||u.origin!==self.location.origin)return;
 if(event.request.mode==='navigate'){event.respondWith(fetch(event.request).catch(()=>caches.match('/offline.html')));return;}
 if(!ASSETS.includes(u.pathname+u.search))return;
 event.respondWith(fetch(event.request).then(response=>{
  if(response.ok&&!response.headers.get('Cache-Control')?.includes('no-store'))event.waitUntil(caches.open(CACHE_NAME).then(c=>c.put(event.request,response.clone())));
  return response;
 }).catch(()=>caches.match(event.request)));
});
