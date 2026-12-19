import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../login.js',import.meta.url),'utf8');
const fn=source.slice(source.indexOf('function safeNext()'),source.indexOf('function goNext()'));
function next(raw){const ctx=vm.createContext({window:{location:{origin:'https://lanmaospace-app.pages.dev',search:'?next='+encodeURIComponent(raw)}},URL,URLSearchParams});vm.runInContext(fn,ctx);return vm.runInContext('safeNext()',ctx);}
test('头像页两种正式地址在登录后正确返回',()=>{assert.equal(next('/profile'),'/profile');assert.equal(next('/profile.html'),'/profile.html');});
test('工具分类、搜索参数及锚点在登录后保留',()=>{assert.equal(next('/tools/?category=academic#tools-search'),'/tools/?category=academic#tools-search');});
test('学习空间登录后回到计划或声音位置',()=>{for(const route of ['/study','/study/','/study/index.html'])assert.equal(next(route+'#ambient'),route+'#ambient');});
test('外部网址和协议相对网址不能作为回跳目标',()=>{for(const raw of ['https://evil.invalid/profile','//evil.invalid/profile','javascript:alert(1)'])assert.equal(next(raw),'index.html');});
test('未知路径返回个人主页，默认登录进入书房',()=>{assert.equal(next('/unknown'),'index.html');assert.equal(next(''),'desk.html');});

test('已拆分独立的商店与 FAQ 路径不再作为主站回跳目标',()=>{for(const raw of ['/store','/store.html','/faq','/faq.html'])assert.equal(next(raw),'index.html');});

test('个人空间链接登录后保留目标成员',()=>{assert.equal(next('/space.html?user=00000000-0000-4000-8000-000000000001'),'/space.html?user=00000000-0000-4000-8000-000000000001');assert.equal(next('/space'),'/space');});

test('账号安全页登录后返回原位置',()=>{assert.equal(next('/account'),'/account');assert.equal(next('/account.html'),'/account.html');});

test('阅读器登录后回到书架，不丢锚点',()=>{assert.equal(next('/reader.html'),'/reader.html');assert.equal(next('/reader'),'/reader');assert.equal(next('/reader.html#shelf'),'/reader.html#shelf');});

test('阅读器页加载登录守卫与配置，且守卫在阅读器脚本之前',()=>{
  const html=readFileSync(new URL('../reader.html',import.meta.url),'utf8');
  assert.ok(html.includes('memo-config.js'),'reader.html 必须加载 memo-config.js，否则守卫拿不到 Supabase 配置');
  assert.ok(html.includes('auth-guard.js'),'reader.html 必须加载 auth-guard.js');
  const sources = [...html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)(?:\?[^"]*)?"/g)].map(match => match[1]);
  assert.ok(sources.includes('reader.js') && sources.includes('auth-guard.js') && sources.indexOf('auth-guard.js')<sources.indexOf('reader.js'),'登录守卫需在 reader.js 之前执行');
});

test('书房在本地和干净地址都能带留言锚点回跳', () => {
    for (const path of ['/desk', '/desk.html']) {
        assert.equal(next(path + '#contact'), path + '#contact');
    }
});
