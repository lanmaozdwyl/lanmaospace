import {getCachedSession, getSupabase} from './supabase-client.js';
import {dueCards} from './review-cards.mjs?v=20261203a';
import {readerAccountKey, READER_PROGRESS_KEY, READER_BOOK_PROGRESS_KEY} from './reader-account.mjs?v=20261217a';
import {readProgress} from './reader-records.mjs?v=20261217a';
import {readFocus,reconcileFocus,hasFocusProgress} from './focus.mjs?v=20261217a';
import {pendingFocus} from './core/focus-store.mjs';
import {phaseAt} from './study-plan.mjs';
const button = document.querySelector('.home-primary-action');
const secondary = document.querySelector('.home-secondary-action');
let uid = null, wake;
function showAction(link, href, label, description = '') {
    if (!link) return;
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
    const name = link.querySelector('[data-action-name]');
    if (name && name.textContent !== label) name.textContent = label;
    if (description) link.setAttribute('aria-label', description);
    else link.removeAttribute('aria-label');
}

function refresh() {
    clearTimeout(wake);
    if (document.hidden || document.documentElement.dataset.shellPaneActive === '0') return;
    let wait = 0;
    let href = '/reader.html', label = '打开阅读器', description = '';
    let readingHref = '/reader.html';
    if (uid) {
        try {
            const now = Date.now();
            const clockKey = 'lanmao_focus_v3_' + uid;
            const clock = reconcileFocus(pendingFocus(clockKey) || readFocus(localStorage.getItem(clockKey), now), now).state;
            try {
                const {last} = readProgress(localStorage, readerAccountKey(READER_PROGRESS_KEY, uid), readerAccountKey(READER_BOOK_PROGRESS_KEY, uid));
                if (typeof last?.bookId === 'string' && last.bookId) readingHref += '?book=' + encodeURIComponent(last.bookId);
            } catch {}
            if (hasFocusProgress(clock)) {
                const phase = clock.plan ? phaseAt(clock.plan).label : clock.mode === 'focus' ? '专注' : '休息';
                label = clock.remainingSeconds ? '继续' + phase : '开始下一步';
                description = clock.remainingSeconds ? label + '，还剩约 ' + Math.ceil(clock.remainingSeconds / 60) + ' 分钟'
                    : phase + '已完成，' + label;
                href = '/study/#focus';
                if (clock.isRunning) wait = ((clock.endTime - now - 1) % 60000) + 1;
            } else {
                const due = dueCards(localStorage, uid).length;
                if (due) {
                    label = '复习 ' + due + ' 题';
                    href = '/study/#review';
                } else if (readingHref !== '/reader.html') {
                    label = '继续上次阅读';
                    href = readingHref;
                } else {
                    label = '开始试读';
                    href = '/reader.html?book=prince&chapter=0&sample=1';
                }
            }
        } catch {}
    }
    // 主操作随计时和复习任务变化，另一入口始终通往不同页面。
    showAction(button, href, label, description);
    if (href.startsWith('/study/')) {
        showAction(secondary, readingHref, readingHref === '/reader.html' ? '打开书架' : '继续阅读');
    } else {
        showAction(secondary, '/study/', '学习空间');
    }
    if (uid) {
        const tomorrow = new Date();
        tomorrow.setHours(24, 0, 0, 0);
        wake = setTimeout(refresh, Math.max(30, Math.min(wait || Infinity, tomorrow - Date.now()) + 20));
    }
}
if(button)getSupabase().then(async client=>{
    let updated=false;
    client.auth.onAuthStateChange((_event,session)=>{updated=true;uid=session?.user?.id;refresh();});
    const {data}=await getCachedSession({client});
    if(!updated){uid=data.session?.user?.id;refresh();}
    document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(wake);else refresh();});
    window.addEventListener('storage',event=>{
        if(uid && (!event.key || event.key==='lanmao_focus_v3_'+uid || event.key===readerAccountKey(READER_PROGRESS_KEY,uid) ||
            event.key===readerAccountKey(READER_BOOK_PROGRESS_KEY,uid) || event.key.startsWith('lanmao_review_card:'+encodeURIComponent(uid)+':')))refresh();
    });
    for(const type of ['focus','pageshow','lanmao-plan-updated','lanmao-cards-changed','lanmao-pane-visibility'])window.addEventListener(type,refresh);
}).catch(()=>{});
