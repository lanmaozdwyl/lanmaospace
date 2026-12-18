// 仍使用 v2 JSON。每本书先单独编码，避免把整架 PDF 拼成一条巨型字符串。
export function encodeBackupBook(book, maxBytes = Infinity) {
    const data = Object.fromEntries(Object.entries(book).filter(([key]) =>
        !key.startsWith('_') && key !== 'pdfData' && key !== 'pdfDataBase64'));
    const json = JSON.stringify(data);
    if (book.format !== 'pdf') {
        const body = new Blob([json]);
        return body.size <= maxBytes ? body : null;
    }
    const size = book.pdfData?.byteLength;
    if (!size) throw new Error('PDF 正文缺失');
    const header = new Blob([json.slice(0, -1), ',"pdfDataBase64":"']);
    if (header.size + 4 * Math.ceil(size / 3) + 2 > maxBytes) return null;

    const parts = [header];
    const bytes = new Uint8Array(book.pdfData);
    // 除最后一块外均取 3 的整数倍，Base64 填充只出现在末尾。
    const chunk = 3 * 8192;
    for (let i = 0; i < size; i += chunk) {
        parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunk))));
    }
    parts.push('"}');
    return new Blob(parts);
}

function envelope(fields) {
    return new Blob([JSON.stringify(fields).slice(0, -1), ',"customBooks":[']);
}

function volume(header, bodies) {
    const parts = [header];
    for (const body of bodies) {
        if (parts.length > 1) parts.push(',');
        parts.push(body);
    }
    parts.push(']}');
    return new Blob(parts, {type: 'application/json'});
}

// 首卷包含全部个人记录，其余卷只装书。每卷均可用原来的恢复入口独立导入。
export function planBackupFiles(payload, entries, maxBytes = Infinity) {
    const {app, version, exportedAt} = payload;
    const base = {app, version, exportedAt};
    const upper = entries.length + 1;
    const largestPart = {index: upper, count: upper};
    const overhead = envelope({...base, part: largestPart}).size + 2;
    const omitted = [], bodies = [];
    for (const {id, title, body} of entries) {
        if (!body || body.size + overhead > maxBytes) omitted.push({id, title});
        else bodies.push(body);
    }
    const first = omitted.length ? {...payload, omittedBooks: omitted} : payload;
    const single = envelope(first);
    const total = bodies.reduce((size, body) => size + body.size, single.size + 2 + Math.max(0, bodies.length - 1));
    if (total <= maxBytes) return {files: [volume(single, bodies)], omitted};

    // 按最大可能卷号预留 JSON 字节数，包含 UTF-8 书名、分隔符和结束括号。
    let used = envelope({...first, part: largestPart}).size + 2;
    if (used > maxBytes) return {files: [], omitted};
    const groups = [[]];
    for (const body of bodies) {
        let group = groups[groups.length - 1];
        if (used + (group.length ? 1 : 0) + body.size > maxBytes) {
            group = [];
            groups.push(group);
            used = overhead;
        }
        used += (group.length ? 1 : 0) + body.size;
        group.push(body);
    }
    const files = groups.map((group, i) => volume(envelope({
        ...(i === 0 ? first : base), part: {index: i + 1, count: groups.length},
    }), group));
    return {files, omitted};
}
