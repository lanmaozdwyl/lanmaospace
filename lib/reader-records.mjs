// 阅读器的本机记录。storage 已按账号隔离，所有写入都以本次读取的内容为准。
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeId = id => typeof id === 'string' && id.trim().length > 0 && !Object.hasOwn(Object.prototype, id);
const hasText = value => typeof value === 'string' && value.trim().length > 0;
export const HIGHLIGHT_LIMIT = 500;

export function readMap(storage, key) {
    const raw = storage.getItem(key);
    if (raw === null) return {};
    const map = JSON.parse(raw);
    if (!record(map)) throw new Error('本机记录格式异常');
    return map;
}

function validAnnotation(item, highlights) {
    return record(item) && hasText(item.id) && (!highlights || hasText(item.exact)) &&
        (item.chapterIndex == null || (Number.isSafeInteger(item.chapterIndex) && item.chapterIndex >= 0));
}

// 显示和备份可以读出完好的行。写入不接收降级结果，避免覆盖损坏的原文。
export function readAnnotations(storage, key, highlights = false, onInvalid) {
    return parseAnnotations(storage.getItem(key), highlights, onInvalid);
}

export function parseAnnotations(raw, highlights = false, onInvalid) {
    if (raw === null) return {};
    const map = JSON.parse(raw);
    if (!record(map)) throw new Error('本机标注格式异常');
    let invalid = 0;
    for (const [book, rows] of Object.entries(map)) {
        if (!safeId(book) || !Array.isArray(rows)) {
            delete map[book];
            invalid++;
            continue;
        }
        const valid = rows.filter(item => validAnnotation(item, highlights));
        invalid += rows.length - valid.length;
        if (valid.length !== rows.length) map[book] = valid;
    }
    if (invalid) {
        if (!onInvalid) throw new Error('本机标注格式异常，已停止覆盖');
        onInvalid(invalid);
    }
    return map;
}

// 同 ID 时本机版本优先。上限只限制新增，不会截断原有数据。
export function appendAnnotations(map, incoming, highlights = false) {
    const stats = {added: 0, duplicate: 0, invalid: 0, excess: 0};
    if (!record(incoming)) return {...stats, invalid: 1};
    for (const [id, rows] of Object.entries(incoming)) {
        if (!safeId(id) || !Array.isArray(rows)) {
            stats.invalid += Array.isArray(rows) ? rows.length || 1 : 1;
            continue;
        }
        const current = map[id] || [];
        const seen = new Set(current.map(item => item.id));
        for (const item of rows) {
            if (!validAnnotation(item, highlights)) { stats.invalid++; continue; }
            if (seen.has(item.id)) { stats.duplicate++; continue; }
            seen.add(item.id);
            if (highlights && current.length >= HIGHLIGHT_LIMIT) { stats.excess++; continue; }
            current.push(item);
            stats.added++;
        }
        if (current.length) map[id] = current;
    }
    return stats;
}

// 在锁内重新读取，避免两个标签页把各自打开时的整份旧列表写回。
export async function changeHighlights({storage, key, uid, active, locks}, change) {
    function write() {
        if (!active()) return null;
        const map = readAnnotations(storage, key, true);
        const {kind, bookId} = change;
        let changed = false, stats;
        if (kind === 'restore') {
            stats = appendAnnotations(map, change.records, true);
            changed = stats.added > 0;
        } else {
            if (!safeId(bookId)) throw new Error('无效书籍编号');
            const list = map[bookId] || [];
            if (kind === 'add') {
                const mark = change.mark;
                if (!validAnnotation(mark, true)) throw new Error('无效划线');
                if (!list.some(item => item.id === mark.id)) {
                    if (list.length >= HIGHLIGHT_LIMIT) return {map, full:true};
                    map[bookId] = [mark, ...list];
                    changed = true;
                }
            } else if (kind === 'remove') {
                const retained = list.filter(item => item.id !== change.id);
                changed = retained.length !== list.length;
                if (changed) map[bookId] = retained;
            } else if (kind === 'deleteBook') {
                changed = Object.hasOwn(map, bookId);
                delete map[bookId];
            } else throw new Error('未知划线操作');
        }
        if (changed) storage.setItem(key, JSON.stringify(map));
        return {map, stats};
    }
    if (locks?.request) return locks.request(key + ':account:' + encodeURIComponent(uid), write);
    return write();
}

const choices = {
    theme: ['parchment', 'green', 'white', 'dark'],
    paraSpacing: ['0.6em', '1.0em', '1.4em'],
    pageWidth: ['680px', '840px', '1020px'],
    fontFamily: ['system', 'serif', 'kaiti'],
    mode: ['flip', 'scroll'],
    animMode: ['curl', 'slide', 'cover', 'scroll'],
};

// 只导入排版。翻页音和音量键属于当前设备，不能被其他设备的备份打开。
export function readerLayout(input) {
    const layout = {};
    const invalid = [];
    if (!record(input)) return {layout, invalid:['settings']};
    for (const [key, options] of Object.entries(choices)) {
        if (!Object.hasOwn(input, key)) continue;
        if (options.includes(input[key])) layout[key] = input[key];
        else invalid.push(key);
    }
    for (const [key, min, max] of [['fontSize', 14, 28], ['lineHeight', 1.4, 2.2]]) {
        if (!Object.hasOwn(input, key)) continue;
        if (Number.isFinite(input[key]) && input[key] >= min && input[key] <= max) layout[key] = input[key];
        else invalid.push(key);
    }
    if (layout.animMode) layout.mode = layout.animMode === 'scroll' ? 'scroll' : 'flip';
    else if (layout.mode) layout.animMode = layout.mode === 'scroll' ? 'scroll' : 'slide';
    return {layout, invalid};
}

export function validPosition(position) {
    if (!record(position)) return false;
    const chapter = position.chapterIndex;
    const page = position.page;
    if (chapter == null && page == null) return false;
    if (chapter != null && (!Number.isSafeInteger(chapter) || chapter < 0)) return false;
    if (page != null && (!Number.isSafeInteger(page) || page < 1)) return false;
    if (position.totalPages != null && (!Number.isSafeInteger(position.totalPages) || position.totalPages < 1)) return false;
    if (position.scrollRatio != null &&
        (!Number.isFinite(position.scrollRatio) || position.scrollRatio < 0 || position.scrollRatio > 1)) return false;
    return position.timestamp == null || (Number.isFinite(position.timestamp) && position.timestamp >= 0);
}

// 同一位置只按时间比较。旧版无日期记录可兜底，但不覆盖有日期的位置。
export function resolveProgress(positions, recent, pending) {
    const byBook = Object.create(null);
    let last = null;
    function consider(id, position) {
        if (!safeId(id) || !validPosition(position) || (position.bookId != null && position.bookId !== id)) return;
        const timestamp = position.timestamp ?? -1;
        if (byBook[id] && (byBook[id].timestamp ?? -1) > timestamp) return;
        byBook[id] = position;
        if (timestamp >= (last?.timestamp ?? -1)) last = {...position, bookId: id};
    }
    for (const [id, position] of Object.entries(positions || {})) consider(id, position);
    consider(recent?.bookId, recent);
    if (pending) for (const [id, position] of pending) consider(id, position);
    // 最早的记录可能只有书籍编号，仍可用于「继续阅读」入口。
    if (!last && safeId(recent?.bookId) && recent.page == null && recent.chapterIndex == null) last = {bookId: recent.bookId};
    return {byBook, last};
}

function tryReadMap(storage, key) {
    try { return readMap(storage, key); }
    catch { return null; } // 读取失败和空记录必须区分，不能用空对象覆盖原文。
}

export function readProgress(storage, recentKey, positionsKey, pending) {
    return resolveProgress(tryReadMap(storage, positionsKey), tryReadMap(storage, recentKey), pending);
}

export function saveReadingPosition(storage, recentKey, positionsKey, pending, data) {
    if (!safeId(data.bookId) || !validPosition(data)) return false;
    pending.set(data.bookId, data);
    const positions = tryReadMap(storage, positionsKey);
    const recent = tryReadMap(storage, recentKey);
    const {byBook, last} = resolveProgress(positions, recent, pending);
    const previous = safeId(recent?.bookId) ? positions?.[recent.bookId] : null;
    const recentBackedUp = validPosition(previous) && (previous.bookId == null || previous.bookId === recent.bookId) &&
        Number.isFinite(previous.timestamp) && previous.timestamp >= (recent.timestamp ?? -1);
    // 先将上一次仅在「最近在读」或内存里的进度补入分书记录，再更新快捷入口。
    let savedBooks = false, savedRecent = false;
    if (positions) {
        try {
            for (const [id, value] of Object.entries(byBook)) {
                if (value === positions[id]) continue;
                const {bookId, ...position} = value;
                positions[id] = position;
            }
            storage.setItem(positionsKey, JSON.stringify(positions));
            savedBooks = true;
            pending.clear();
        } catch {}
    }
    // 容量不足时仍可单独保存最近位置，但不能挤掉另一本书唯一的最新记录。
    if (recent && (savedBooks || recentBackedUp || !recent.bookId || recent.bookId === last.bookId)) {
        try {
            storage.setItem(recentKey, JSON.stringify(last));
            savedRecent = true;
        } catch {}
    }
    return savedBooks && savedRecent;
}

export function hasTextChapters(chapters) {
    if (!Array.isArray(chapters) || !chapters.length) return false;
    let found = false;
    for (const chapter of chapters) {
        if (!record(chapter) || chapter._lazy) return false;
        const body = chapter.content;
        if (typeof body === 'string') found ||= hasText(body);
        else if (Array.isArray(body) && body.every(line => typeof line === 'string')) found ||= body.some(hasText);
        else return false;
    }
    return found;
}
