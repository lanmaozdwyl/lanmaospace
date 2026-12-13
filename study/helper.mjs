import {pendingFocus} from '../lib/core/focus-store.mjs';
import {attachReviews} from './reviews.mjs?v=20261213f';
import {studyPlan} from '../lib/study-plan.mjs';
import {readerAccountKey} from '../lib/reader-account.mjs';
import {recommendSoundscape, STUDY_SCENARIO_META} from '../lib/ambient-recommend.mjs?v=20261213f';
export {planStudy} from '../lib/study-plan.mjs';

export function attachStudyHelper(goal, uid) {
    const byId = id => document.getElementById(id);
    const form = byId('helper-form'), fields = byId('helper-fields');
    const summary = byId('helper-summary'), list = byId('helper-steps');
    const start = byId('helper-start'), end = byId('helper-end');
    const quote = byId('helper-quote'), recall = byId('helper-recall');
    const draftKey = 'lanmao_study_schedule:' + uid;
    const clockKey = 'lanmao_focus_v3_' + uid;
    const marksKey = readerAccountKey('lanmao_reader_highlights_v1', uid);
    let draft, marks = [], previousList = '';
    function read(key) {
        if (key === clockKey) {
            const pending = pendingFocus(key);
            if (pending) return pending;
        }
        try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
    }
    function selectQuote() {
        byId('helper-reveal').open = false;
        byId('helper-original').textContent = marks[quote.selectedIndex]?.exact || '';
    }
    function refresh() {
        if (fields.disabled) return;
        const clock = read(clockKey) || {};
        const active = studyPlan(clock.plan);
        const plan = active || draft;
        start.hidden = !draft || Boolean(active);
        start.disabled = Boolean(clock.isRunning || (!active && clock.remainingSeconds > 0 &&
            clock.remainingSeconds < ({focus:1500,'short-break':300,'long-break':900}[clock.mode] || 0)));
        end.hidden = !active;
        end.textContent = clock.reviewWindow ? '收起已完成计划' : '结束计划';
        const status = active ? (clock.reviewWindow ? '已完成' : '第 ' + (clock.plan.index+1) + ' 步') : start.disabled ? '请先结束或重置当前计时' : '待开始';
        summary.textContent = plan ? plan.topic + ' · ' + plan.minutes + ' 分钟 · ' + status : '';
        const signature = JSON.stringify([plan,clock.plan?.index,Boolean(clock.reviewWindow)]);
        if (signature !== previousList) {
            previousList = signature;
            list.replaceChildren();
            plan?.steps.forEach((step,index) => {
                const item = document.createElement('li');
                item.textContent = step.minutes + ' 分钟 · ' + step.text +
                    (index === plan.steps.length-1 && plan.outcome ? '。自测：' + plan.outcome : '');
                if (active && index === clock.plan.index && !clock.reviewWindow) item.setAttribute('aria-current','step');
                list.append(item);
            });
        }
        const ambientTip = document.getElementById('helper-ambient-tip');
        // 未制定计划也要完成复盘、草稿和复习卡的初始化。
        if (ambientTip) ambientTip.hidden = !plan;
        if (ambientTip && plan) {
            const rec = recommendSoundscape(plan.mode);
            const meta = STUDY_SCENARIO_META[rec.mode] || STUDY_SCENARIO_META.read;
            const tipText = document.getElementById('helper-ambient-text');
            const tipBtn = document.getElementById('helper-ambient-apply');
            if (tipText) tipText.textContent = `${meta.icon} ${rec.bucketLabel}${meta.label}建议：${rec.title}（${rec.reason}）`;
            if (tipBtn) {
                tipBtn.dataset.recommendMode = rec.mode;
                tipBtn.textContent = `启用${meta.label}推荐`;
            }
        }
        const since = clock.reviewWindow?.start || clock.plan?.start;
        const until = clock.reviewWindow?.end ?? Date.now();
        const selected = marks[quote.selectedIndex]?.id;
        marks = since ? Object.entries(read(marksKey) || {}).flatMap(([bookId,rows]) => Array.isArray(rows) ? rows.map(h => ({...h, bookId})) : [])
            .filter(h => typeof h?.exact === 'string' && Date.parse(h.createdAt) >= since && Date.parse(h.createdAt) <= until)
            .sort((a,b) => Date.parse(a.createdAt)-Date.parse(b.createdAt)) : [];
        quote.replaceChildren();
        marks.forEach((mark,i) => {
            const option = document.createElement('option');
            option.textContent = '划线 ' + (i+1) + ' · ' + mark.exact.slice(0,10) + '…';
            option.value = mark.id;
            quote.append(option);
        });
        if (marks.some(mark => mark.id === selected)) quote.value = selected;
        recall.hidden = !marks.length;
        if (selected !== marks[quote.selectedIndex]?.id) selectQuote();
        form.hidden = Boolean(active);
    }
    fields.disabled = false;
    draft = studyPlan(read(draftKey));
    if (draft) {
        byId('helper-outcome').value = draft.outcome;
        byId('helper-minutes').value = draft.minutes;
        byId('helper-mode').value = draft.mode;
    }
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (fields.disabled) return;
        if (!goal.value.trim()) {
            summary.textContent = '先在上方写下今日目标，再生成安排。'; goal.focus(); return;
        }
        draft = studyPlan({topic:goal.value, outcome:byId('helper-outcome').value,
            mode:byId('helper-mode').value, minutes:byId('helper-minutes').valueAsNumber});
        if (!draft) return;
        refresh();
        try { localStorage.setItem(draftKey,JSON.stringify(draft)); }
        catch { summary.textContent += ' · 本机未能保存计划'; }
    });
    start.addEventListener('click', () => {
        if (!fields.disabled && draft) window.dispatchEvent(new CustomEvent('lanmao-start-study',{detail:{uid,plan:draft}}));
    });
    quote.addEventListener('change',selectQuote);
    byId('helper-write').addEventListener('click', () => byId('study-review').focus());
    const onStorage = event => {
        if (event.key === clockKey || event.key === marksKey) refresh();
        if (!event.key || event.key === draftKey) { draft=studyPlan(read(draftKey)); refresh(); }
    };
    window.addEventListener('lanmao-plan-updated',refresh);
    window.addEventListener('focus',refresh);
    const tipBtn = document.getElementById('helper-ambient-apply');
    const onAmbientTip = () => {
        const plan = studyPlan(read(clockKey)?.plan) || draft;
        if (!plan || fields.disabled) return;
        const mode = plan.mode;
        const host = window.top?.__lanmaoAmbientHost || window.__lanmaoAmbientHost;
        host?.applyRecommendation?.(mode, true);
    };
    tipBtn?.addEventListener('click', onAmbientTip);
    window.addEventListener('storage',onStorage);
    refresh();
    const clearReviews = attachReviews(uid, () => ({mark:marks[quote.selectedIndex],plan:studyPlan(read(clockKey)?.plan)||draft}));
    return () => {
        tipBtn?.removeEventListener?.('click', onAmbientTip);
        const tipBox = document.getElementById('helper-ambient-tip');
        if (tipBox) tipBox.hidden = true;
        clearReviews();
        fields.disabled = true;
        for (const [event,fn] of [['lanmao-plan-updated',refresh],['focus',refresh],['storage',onStorage]]) window.removeEventListener(event,fn);
        marks=[];draft=null;list.replaceChildren();quote.replaceChildren();selectQuote();
        start.hidden=end.hidden=recall.hidden=true;summary.textContent='';
        form.reset();byId('study-helper').open=false;
    };
}
