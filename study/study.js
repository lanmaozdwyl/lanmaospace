import {getCachedSession, getSupabase} from '../lib/supabase-client.js';
import {dayAt} from '../lib/focus.mjs?v=20261229a';
import {readerAccountKey, READER_PROGRESS_KEY, READER_BOOK_PROGRESS_KEY} from '../lib/reader-account.mjs?v=20261217a';
import {readProgress} from '../lib/reader-records.mjs?v=20261217a';

const form = document.getElementById('study-form');
const fields = document.getElementById('study-fields');
const status = document.getElementById('study-status');
const previousNext = document.getElementById('study-previous-next');
const continueReading = document.getElementById('study-continue-reading');
const conflict = document.getElementById('study-conflict');
const useSaved = document.getElementById('study-use-saved');
const history = document.getElementById('study-history');
const historyDay = document.getElementById('study-history-day');
const limits = {goal: 120, review: 600, next: 120};
const names = Object.keys(limits);
const labels = {goal: '今日目标', review: '复盘', next: '下次起点'};

async function initStudyNotes(loadHelper) {
    let client;
    let userId;
    try {
        client = await getSupabase();
        const {data, error} = await getCachedSession({client});
        if (error || !data?.session?.user?.id) throw error || new Error('No session');
        userId = data.session.user.id;
    } catch {
        status.textContent = '登录后可填写和保存学习记录。';
        return;
    }

    let day = dayAt(Date.now());
    let dirty = false;
    let busy = false;
    let baseline;
    let unreadable = null;
    let conflictingNames = [];
    const prefix = `lanmao_study_notes_v1_${userId}_`;
    const readerProgress = readerAccountKey(READER_PROGRESS_KEY, userId);
    const bookProgress = readerAccountKey(READER_BOOK_PROGRESS_KEY, userId);
    const draftPrefix = 'lanmao_study_draft_v1_' + userId + ':';
    const draftBox = document.getElementById('study-draft');
    let activeDraft = draftPrefix + crypto.randomUUID();
    let candidate;
    function findDraft() {
        candidate = null;
        draftBox.hidden = true;
        if (dirty) return;
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key?.startsWith(draftPrefix)) continue;
            try {
                const raw = localStorage.getItem(key);
                const data = JSON.parse(raw);
                if (!/^\d{4}-\d{2}-\d{2}$/.test(data.day) ||
                    !names.every(n => typeof data.values?.[n] === 'string' && typeof data.base?.[n] === 'string')) continue;
                if (!candidate || data.time > candidate.data.time) candidate = {key, raw, data};
            } catch {}
        }
        if (candidate) {
            document.getElementById('study-draft-date').textContent = candidate.data.day + ' 有未保存的草稿。';
            draftBox.hidden = false;
        }
    }
    function persistDraft() {
        const values = Object.fromEntries(names.map(n => [n, form.elements[n].value]));
        localStorage.setItem(activeDraft, JSON.stringify({day, base: baseline, values, time: Date.now()}));
        draftBox.hidden = true;
    }
    for (const action of ['restore', 'discard']) {
        document.getElementById('study-' + action).addEventListener('click', () => {
            if (!candidate || fields.disabled || dirty) return;
            try {
                if (localStorage.getItem(candidate.key) !== candidate.raw) return findDraft();
                if (action === 'restore') {
                    const raw = localStorage.getItem(prefix + candidate.data.day);
                    day = candidate.data.day;
                    unreadable = null;
                    try { decode(raw); } catch { unreadable = raw; }
                    baseline = candidate.data.base;
                    for (const n of names) form.elements[n].value = candidate.data.values[n];
                    dirty = true;
                    persistDraft();
                    status.textContent = '已恢复 ' + day + ' 的草稿，可继续编辑后保存。';
                }
                if (action === 'discard' || activeDraft !== candidate.key) localStorage.removeItem(candidate.key);
                findDraft();
            } catch { status.textContent = '暂时无法更新本机草稿。'; }
        });
    }
    function updateReadingLink() {
        let bookId;
        try {
            bookId = readProgress(localStorage, readerProgress, bookProgress).last?.bookId;
        } catch (_) {}
        const canResume = !fields.disabled && typeof bookId === 'string' && bookId.length > 0;
        continueReading.href = canResume ? '/reader.html?book=' + encodeURIComponent(bookId) : '/reader.html';
        document.getElementById('study-focus-read').href = continueReading.href;
        continueReading.textContent = canResume ? '继续阅读 ↗' : '打开书架 ↗';
    }
    function decode(raw) {
        const value = raw === null ? {} : JSON.parse(raw);
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            names.some(name => name in value && typeof value[name] !== 'string')) throw Error('Invalid study record');
        return Object.fromEntries(names.map(name => [name, (value[name] || '').slice(0, limits[name])]));
    }
    function read(date) { return decode(localStorage.getItem(prefix + date)); }
    function fill(record) {
        for (const name of names) form.elements[name].value = record[name];
        baseline = record;
        dirty = false;
        conflictingNames = [];
        conflict.hidden = useSaved.hidden = true;
        conflict.textContent = '';
    }
    function showHistory() {
        try {
            const record = read(historyDay.value);
            for (const name of names) document.getElementById('study-history-' + name).textContent = record[name] || '未填写';
        } catch {
            for (const name of names) document.getElementById('study-history-' + name).textContent = '无法读取';
        }
    }
    function refreshHistory() {
        const dates = [];
        previousNext.hidden = true;
        history.hidden = true;
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key?.startsWith(prefix)) continue;
            const date = key.slice(prefix.length);
            if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date < day) dates.push(date);
        }
        dates.sort((a, b) => b.localeCompare(a));
        const selected = historyDay.value;
        historyDay.replaceChildren();
        for (const date of dates) {
            const option = document.createElement('option');
            option.value = option.textContent = date;
            historyDay.append(option);
        }
        if (!dates.length) return;
        historyDay.value = dates.includes(selected) ? selected : dates[0];
        history.hidden = false;
        showHistory();
        for (const date of dates) {
            let next;
            try { next = read(date).next; } catch { continue; }
            if (next) {
                previousNext.textContent = `${date} 留下的下一步\n${next}`;
                previousNext.hidden = false;
            }
            break;
        }
    }
    function load() {
        unreadable = null;
        try {
            const raw = localStorage.getItem(prefix + day);
            try {
                fill(decode(raw));
                status.textContent = `${day} · 记录仅在此浏览器保存`;
            } catch {
                unreadable = raw;
                fill(decode(null));
                status.textContent = '当天记录无法读取。重新填写并保存时会先在本机保留原始内容。';
            }
        } catch {
            fill(decode(null));
            baseline = null;
            status.textContent = '暂时无法读取本机记录。请检查浏览器存储权限。';
        }
        // A damaged history item must not prevent recovery of an unrelated draft.
        try { refreshHistory(); } catch { history.hidden = previousNext.hidden = true; }
        try { findDraft(); } catch { draftBox.hidden = true; }
    }
    function syncStudyDay() {
        const today = dayAt(Date.now());
        if (today === day || dirty || busy || fields.disabled) return false;
        day = today;
        load();
        return true;
    }
    load();
    let clearHelper = null;
    historyDay.addEventListener('change', showHistory);
    useSaved.addEventListener('click', () => {
        try {
            const latest = read(day);
            for (const name of conflictingNames) {
                form.elements[name].value = latest[name];
                baseline[name] = latest[name];
            }
            conflictingNames = [];
            conflict.hidden = useSaved.hidden = true;
            dirty = names.some(name => form.elements[name].value.trim() !== baseline[name]);
            if (dirty) persistDraft();
            else { localStorage.removeItem(activeDraft); findDraft(); }
            status.textContent = dirty ? '已采用冲突项的保存版本，其余修改可以继续保存。' : '已采用保存版本。';
        } catch {
            status.textContent = '无法读取已保存内容，本页草稿仍在。';
        }
    });

    form.addEventListener('beforeinput', syncStudyDay);
    form.addEventListener('input', event => {
        // Some input methods send only input. Keep the new field value if a day changes here.
        const target = event.target;
        const value = target?.value;
        if (syncStudyDay() && names.includes(target?.name)) target.value = value;
        dirty = true;
        status.textContent = day === dayAt(Date.now()) ? '有未保存的修改。' : `正在编辑 ${day} 的草稿，保存后将切换到今天。`;
        try { persistDraft(); } catch { status.textContent = '草稿暂时无法写入本机，请在离开前保存。'; }
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (fields.disabled || busy) return;
        syncStudyDay();
        busy = true;
        const key = prefix + day;
        let savedDay = '';
        function save() {
            if (fields.disabled) return;
            const raw = localStorage.getItem(key);
            const recovering = raw !== null && raw === unreadable;
            const latest = recovering ? decode(null) : decode(raw);
            if (!baseline) baseline = decode(null);
            const changes = names.filter(name => form.elements[name].value.trim() !== baseline[name]);
            const collisions = changes.filter(name => latest[name] !== baseline[name] &&
                latest[name] !== form.elements[name].value.trim());
            if (collisions.length) {
                dirty = true;
                conflictingNames = collisions;
                status.textContent = '同一项已在其他标签页更新。本页草稿仍在。';
                conflict.textContent = collisions.map(name => `${labels[name]}已保存的内容：${latest[name] || '（空）'}`).join('\n');
                conflict.hidden = useSaved.hidden = false;
                return;
            }
            for (const name of changes) latest[name] = form.elements[name].value.trim().slice(0, limits[name]);
            if (recovering) {
                if (!changes.length) {
                    status.textContent = '没有新内容，未改动无法读取的原记录。';
                    return;
                }
                // Never overwrite the only copy. Keep the recovery record out of normal history.
                const backupKey = 'lanmao_study_recovery_v1_' + userId + ':' + day + ':' + activeDraft.slice(draftPrefix.length);
                localStorage.setItem(backupKey, raw);
            }
            localStorage.setItem(key, JSON.stringify(latest));
            unreadable = null;
            fill(latest);
            savedDay = day;
            status.textContent = recovering ? '已保存新记录，原始内容已单独保留在本机。' : `已保存 ${day} 的学习记录。`;
            try {
                localStorage.removeItem(activeDraft);
                findDraft();
            } catch {
                status.textContent += ' 草稿暂未清理。';
            }
        }
        try {
            if (navigator.locks) await navigator.locks.request(key, save);
            else save();
        } catch {
            status.textContent = '保存失败，当前输入仍在，请稍后重试。';
        } finally {
            busy = false;
            if (savedDay && syncStudyDay()) status.textContent = `已保存 ${savedDay} 的学习记录，已切换至 ${day}。`;
        }
    });
    window.addEventListener('focus', () => {
        updateReadingLink();
        if (dirty || busy || fields.disabled) return;
        if (!syncStudyDay()) load();
    });
    window.addEventListener('storage', event => {
        if (event.key === readerProgress || event.key === bookProgress || event.key === null) updateReadingLink();
        if (dirty || busy || fields.disabled) return;
        if (event.key === null || event.key?.startsWith(prefix)) load();
    });

    // 先绑定本机保存，再开放输入。学习助手延迟或未加载时，复盘也可独立使用。
    fields.disabled = false;
    updateReadingLink();
    client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (session?.user?.id && session.user.id !== userId)) {
            fields.disabled = true;
            clearHelper?.();
            document.getElementById('study-helper-unavailable').hidden = true;
            draftBox.hidden = true;
            candidate = baseline = unreadable = null;
            updateReadingLink();
            form.reset();
            previousNext.hidden = conflict.hidden = history.hidden = useSaved.hidden = true;
            previousNext.textContent = conflict.textContent = '';
            historyDay.replaceChildren();
            for (const name of names) document.getElementById('study-history-' + name).textContent = '';
            status.textContent = '登录状态已变化，请重新打开学习页。';
        }
    });
    try {
        const {attachStudyHelper} = await loadHelper();
        if (!fields.disabled) clearHelper = attachStudyHelper(form.elements.goal, userId);
    } catch {
        if (fields.disabled) return;
        document.getElementById('helper-fields').disabled = true;
        document.getElementById('study-helper-unavailable').hidden = false;
    }
}

initStudyNotes(() => import('./helper.mjs?v=20261229a'));
