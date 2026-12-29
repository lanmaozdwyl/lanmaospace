import {dayAt} from './focus.mjs?v=20261229a';

export function dueAfter(days, now = new Date()) {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    return dayAt(date.getTime());
}
export const cardPrefix = uid => 'lanmao_review_card:' + encodeURIComponent(uid) + ':';
export function listCards(storage, uid) {
    const cards = [];
    const prefix = cardPrefix(uid);
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(prefix)) continue;
        try {
            const card = JSON.parse(storage.getItem(key));
            if (card?.question && card.quote && typeof card.due === "string") cards.push({key,card});
        } catch {}
    }
    return cards.sort((a,b) => a.card.due.localeCompare(b.card.due) || a.key.localeCompare(b.key));
}
export function dueCards(storage,uid,today=dueAfter(0)) {
    return listCards(storage,uid).filter(({card})=>!card.archived && card.due<=today);
}
const practices = {
    explain: ['解释', '用自己的话说清楚这个意思。'],
    example: ['举例', '举一个具体例子，再说说它为什么符合。'],
    compare: ['比较', '选一个容易混淆的概念，说出两者的关键区别。']
};
export function practiceFor(card) {
    const mode = card.nextPractice || card.practice;
    const kind = Object.hasOwn(practices,mode) ? mode : 'explain';
    const [label,hint] = practices[kind];
    return {kind,label,hint,question:card.followUp || card.question};
}
export function recordPractice(card, good, answer, reason, followUp, now = new Date()) {
    const {kind,question} = practiceFor(card);
    const history = Array.isArray(card.history) ? card.history : [];
    if (!history.length && card.response) history.push({answer:card.response});
    history.push({at:now.toISOString(), practice:kind, question, answer, good, reason:good ? '' : reason});
    card.history = history.slice(-5);
    if (answer) card.response = answer;
    card.followUp = good ? '' : followUp;
    card.nextPractice = good ? '' : reason==='apply' ? 'example' : reason==='recall' ? 'explain' : kind;
    card.interval = good ? Math.min(60,Math.max(3,(card.interval||0)*2)) : 1;
    card.due = dueAfter(card.interval,now);
}
export function openCardEditor(uid, mark, bookTitle, active, notify) {
    if (!active() || !mark?.id || !mark.exact) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'review-editor';
    dialog.setAttribute('aria-label','从划线创建复习卡');
    dialog.innerHTML = '<form><h2>以后再考我</h2><blockquote></blockquote><label>练习方式<select></select></label><small class="practice-hint"></small><label>想考自己什么？<textarea required maxlength="350" rows="3" autofocus></textarea></label><label>哪天再问？<input type="date" required></label><p role="status"></p><button type="submit">保存问题</button> <button type="button">取消</button></form>';
    const question = dialog.querySelector('textarea'), date = dialog.querySelector('input');
    const mode=dialog.querySelector('select');
    for(const [value,[label]] of Object.entries(practices)) mode.add(new Option(label,value));
    mode.onchange=()=>{dialog.querySelector('.practice-hint').textContent=practices[mode.value][1];};
    mode.onchange();
    dialog.querySelector('blockquote').textContent = mark.exact;
    date.value = dueAfter(1);
    dialog.querySelector('button[type=button]').onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    dialog.querySelector('form').onsubmit = event => {
        event.preventDefault();
        if (!active()) { dialog.close(); return; }
        if (!question.value.trim()) { question.focus(); return; }
        try {
            const card = {practice:mode.value, question:question.value.trim(), quote:mark.exact, book:mark.bookId,
                chapter:mark.chapterIndex, mark:mark.id, bookTitle, due:date.value, interval:0};
            localStorage.setItem(cardPrefix(uid)+crypto.randomUUID(), JSON.stringify(card));
            dialog.close();
            notify('已加入 ' + card.due + ' 的复习。');
            window.dispatchEvent(new Event('lanmao-cards-changed'));
        } catch { dialog.querySelector('[role=status]').textContent = '本机保存失败，请重试。'; }
    };
    document.body.append(dialog);
    dialog.showModal();
}
