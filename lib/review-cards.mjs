import {dayAt} from './focus.mjs';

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
export function openCardEditor(uid, mark, bookTitle, active, notify) {
    if (!active() || !mark?.id || !mark.exact) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'review-editor';
    dialog.setAttribute('aria-label','从划线创建复习卡');
    dialog.innerHTML = '<form><h2>以后再考我</h2><blockquote></blockquote><label>想考自己什么？<textarea required maxlength="350" rows="3" autofocus></textarea></label><label>哪天再问？<input type="date" required></label><p role="status"></p><button type="submit">保存问题</button> <button type="button">取消</button></form>';
    const question = dialog.querySelector('textarea'), date = dialog.querySelector('input');
    dialog.querySelector('blockquote').textContent = mark.exact;
    date.value = dueAfter(1);
    dialog.querySelector('button[type=button]').onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    dialog.querySelector('form').onsubmit = event => {
        event.preventDefault();
        if (!active()) { dialog.close(); return; }
        if (!question.value.trim()) { question.focus(); return; }
        try {
            const card = {question:question.value.trim(), quote:mark.exact, book:mark.bookId,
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
