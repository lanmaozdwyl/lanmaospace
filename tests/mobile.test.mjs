import {initTheme} from '../lib/theme.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
const code=fs.readFileSync(new URL('../mobile-nav.js',import.meta.url),'utf8').replace(/^import .*;\s*/gm,'');
function fixture(path='/desk.html',hash=''){
 class El{constructor(tag){this.tag=tag;this.children=[];this.attrs={};this.events={};this.dataset={};this.open=false;this.classes=new Set();this.classList={add:k=>this.classes.add(k),toggle:(k,v)=>v?this.classes.add(k):this.classes.delete(k)};}append(...v){this.children.push(...v);}setAttribute(k,v){this.attrs[k]=v;}removeAttribute(k){delete this.attrs[k];}addEventListener(k,fn){this.events[k]=fn;}showModal(){this.open=true;}close(){this.open=false;this.events.close?.();}focus(){this.focused=true;}}
 const body=new El('body'),root=new El('html'),events={},viewport={height:800,addEventListener:(k,fn)=>events[k]=fn},document={body,documentElement:root,querySelector:()=>null,createElement:tag=>new El(tag),addEventListener:(k,fn,options)=>events[options?.capture ? k+'Capture' : k]=fn,activeElement:null,getElementById:()=>null};
 vm.runInNewContext(code,{initTheme,installViewport(){},document,location:{pathname:path,hash},window:{visualViewport:viewport,innerHeight:800},innerHeight:800,matchMedia:()=>({matches:true,addEventListener(){}}),localStorage:{getItem:()=>null,setItem(){}},setTimeout:fn=>fn()});
 return {body,nav:body.children[0],sheet:body.children[1],events,viewport,document};
}
test('手机导航从任何子目录都使用网站根路径，书房别名能正确高亮',()=>{for(const path of ['/desk.html','/desk']){const f=fixture(path);assert.equal(f.nav.children[0].attrs['aria-current'],'page');assert.deepEqual(f.nav.children.slice(0,4).map(a=>a.href),['/desk.html','/reader.html','/study/','/space.html']);}});
test('阅读器、专注锚点和账号页高亮正确入口，暂停模块不占用底栏',()=>{assert.equal(fixture('/reader').nav.children[1].attrs['aria-current'],'page');for(const route of ['/study','/study/','/study/index.html'])assert.equal(fixture(route).nav.children[2].attrs['aria-current'],'page');const f=fixture('/desk','#focus');assert.equal(f.nav.children[2].attrs['aria-current'],'page');assert.equal(f.nav.children[0].attrs['aria-current'],undefined);assert.equal(fixture('/account').nav.children[3].attrs['aria-current'],'page');assert(!fixture('/tools/').nav.children.some(a=>a.attrs['aria-current']));});
test('更多菜单可打开、关闭并恢复按钮焦点',()=>{const f=fixture(),button=f.nav.children[4];button.events.click();assert.equal(f.sheet.open,true);assert.equal(button.attrs['aria-expanded'],'true');f.sheet.children[0].children[1].events.click();assert.equal(f.sheet.open,false);assert.equal(button.focused,true);assert.equal(button.attrs['aria-expanded'],'false');});
test('输入时键盘缩小视窗会隐藏底部栏，退出输入后恢复',()=>{const f=fixture();f.document.activeElement={matches:()=>true};f.viewport.height=450;f.events.resize();assert(f.body.classes.has('mobile-keyboard'));f.document.activeElement=null;f.events.focusout();assert(!f.body.classes.has('mobile-keyboard'));});
test('新缓存策略不会缓存配置、登录回跳地址或私有数据',async()=>{const handlers={},ctx={URL,self:{location:{origin:'https://lanmaospace-app.pages.dev'},addEventListener:(k,fn)=>handlers[k]=fn}};vm.runInNewContext(fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8'),ctx);for(const path of ['/memo-config.js','/login?code=example','/space?user=example','/lib/focus.mjs']){let handled=false;handlers.fetch({request:{url:'https://lanmaospace-app.pages.dev'+path,method:'GET',mode:'cors'},respondWith(){handled=true;}});assert.equal(handled,false,path);}});
test('断网导航只返回离线说明，不取已缓存用户页面',async()=>{const handlers={},calls=[],offline={offline:true},ctx={URL,self:{location:{origin:'https://lanmaospace-app.pages.dev'},addEventListener:(k,fn)=>handlers[k]=fn},fetch:async()=>{throw Error('offline');},caches:{match:async p=>{calls.push(p);return offline;}}};vm.runInNewContext(fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8'),ctx);let response;handlers.fetch({request:{url:'https://lanmaospace-app.pages.dev/memo?user=example',method:'GET',mode:'navigate'},respondWith:p=>response=p});assert.equal(await response,offline);assert.deepEqual(calls,['/offline.html']);});

test('手机底栏支持专注模块滚动视口相交动态同步高亮',()=>{
 const focusCode=fs.readFileSync(new URL('../focus.js',import.meta.url),'utf8');
 assert(focusCode.includes('originalTitle'),'focus.js 必须缓存并保留页面原始 document.title');
 assert(focusCode.includes('(originalTitle||'),'非运行状态下必须优先恢复页面原始标题');
 const navCode=fs.readFileSync(new URL('../mobile-nav.js',import.meta.url),'utf8');
 assert(navCode.includes('IntersectionObserver'),'mobile-nav.js 需支持视口相交监听器');
 assert(navCode.includes("getElementById('focus')"),'需监听专注钟模块节点');
});

test('移动端顶栏桌面导航重影净化：商店/常见问题/头像与备忘录顶栏在手机底栏启用时隐藏冗余链接', () => {
 const mobileCss = fs.readFileSync(new URL('../mobile.css', import.meta.url), 'utf8');
 assert(mobileCss.includes('.mobile-enabled .shop-nav-links'), 'mobile.css 必须在启用手机底栏时隐藏商店与 FAQ 页的冗余桌面顶栏链接');
 assert(mobileCss.includes('.mobile-enabled .memo-topbar-links'), 'mobile.css 必须在启用手机底栏时隐藏头像设置页的冗余桌面顶栏链接');
 assert(mobileCss.includes(':not(.memo-topbar-back)'), '保留其余子页顶栏返回链接（.memo-topbar-back）的移动端显示规则');
});
