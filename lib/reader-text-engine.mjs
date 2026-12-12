// 阅读器纯文本解码、章节切分与全文检索核心（零 DOM 依赖，Worker 与主线程共用）

export const CHAPTER_TITLE_REGEX = /^\s*(?:第[0-9一二三四五六七八九十百千]+[章回卷节篇部]|Chapter\s+\d+|#{1,3}\s+)(.*)$/i;

export function decodeBookText(buffer) {
    const bytes = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer);
    try {
        return new TextDecoder('utf-8', {fatal: true}).decode(buffer);
    } catch {
        // 兼容老式中文 TXT 的 GBK / GB2312 / GB18030 编码
        try {
            return new TextDecoder('gb18030').decode(buffer);
        } catch {
            return new TextDecoder('utf-8').decode(buffer);
        }
    }
}

export function parseUploadedText(fileName, rawText, {id} = {}) {
    const cleanName = String(fileName || '').replace(/\.[^/.]+$/, '').trim() || '本地导入书籍';
    const chapters = [];
    let currentChapter = null;

    let start = 0;
    const len = rawText.length;

    while (start < len) {
        let end = rawText.indexOf('\n', start);
        if (end === -1) end = len;
        let line = rawText.slice(start, end);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        start = end + 1;

        const trimmed = line.trim();
        if (!trimmed) continue;

        const match = trimmed.match(CHAPTER_TITLE_REGEX);
        if (match && trimmed.length < 50) {
            if (currentChapter && currentChapter.content.length > 0) {
                chapters.push(currentChapter);
            }
            const chTitle = trimmed.replace(/^#{1,3}\s*/, '');
            currentChapter = {
                title: chTitle,
                content: [],
            };
        } else {
            if (!currentChapter) {
                currentChapter = {
                    title: '前言与开篇',
                    content: [],
                };
            }
            currentChapter.content.push(trimmed);
        }
    }

    if (currentChapter && currentChapter.content.length > 0) {
        chapters.push(currentChapter);
    }

    const bookId = id || ('custom_' + Date.now());
    // 未识别出章节标记（如纯文本散文）时，按每 40 段均匀分块
    if (chapters.length === 0 || (chapters.length === 1 && chapters[0].content.length > 80)) {
        const allParas = chapters.length === 1 ? chapters[0].content : [];
        const CHUNK_SIZE = 40;
        const chunkedChapters = [];
        for (let i = 0; i < allParas.length; i += CHUNK_SIZE) {
            chunkedChapters.push({
                title: `第 ${Math.floor(i / CHUNK_SIZE) + 1} 部分`,
                content: allParas.slice(i, i + CHUNK_SIZE),
            });
        }
        const finalChapters = chunkedChapters.length > 0 ? chunkedChapters : [{title: '正文', content: ['文件内容为空']}];
        return {
            id: bookId,
            title: cleanName,
            author: '本地导入',
            coverEmoji: '📄',
            description: `本地离线导入书籍 · 全 ${finalChapters.length} 章节 · 本地持久化`,
            chapters: finalChapters,
        };
    }

    return {
        id: bookId,
        title: cleanName,
        author: '本地导入',
        coverEmoji: '📄',
        description: `本地离线导入书籍 · 全 ${chapters.length} 章节 · 本地持久化`,
        chapters,
    };
}

export function parseBookBuffer(fileName, buffer, {id} = {}) {
    const rawText = decodeBookText(buffer);
    if (!rawText || !rawText.trim()) {
        return {empty: true, book: null};
    }
    return {
        empty: false,
        book: parseUploadedText(fileName, rawText, {id}),
    };
}

export function searchBookChapters(chapters, query, {maxMatches = 500} = {}) {
    const trimmed = String(query || '').trim();
    if (!trimmed || !Array.isArray(chapters) || chapters.length === 0) {
        return {matches: [], matchedChapterCount: 0, truncated: false};
    }

    const matches = [];
    const matchedChapters = new Set();
    const lowerQuery = trimmed.toLowerCase();
    let truncated = false;

    for (let chIdx = 0; chIdx < chapters.length; chIdx++) {
        const chapter = chapters[chIdx];
        if (!chapter) continue;
        let text = '';
        if (Array.isArray(chapter.content)) {
            text = chapter.content.join('\n');
        } else if (typeof chapter.content === 'string') {
            text = chapter.content;
        }
        if (!text) continue;

        const lowerText = text.toLowerCase();
        let pos = 0;
        let indexInChapter = 0;
        while ((pos = lowerText.indexOf(lowerQuery, pos)) !== -1) {
            if (matches.length >= maxMatches) {
                truncated = true;
                break;
            }
            const start = Math.max(0, pos - 26);
            const end = Math.min(text.length, pos + lowerQuery.length + 26);
            const prefix = (start > 0 ? '…' : '') + text.slice(start, pos).replace(/\s+/g, ' ');
            const matchText = text.slice(pos, pos + lowerQuery.length);
            const suffix = text.slice(pos + lowerQuery.length, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');

            matches.push({
                id: `m-${chIdx}-${indexInChapter}`,
                chapterIndex: chIdx,
                chapterTitle: chapter.title || `第 ${chIdx + 1} 章`,
                indexInChapter,
                matchOffset: pos,
                prefix,
                matchText,
                suffix,
            });
            matchedChapters.add(chIdx);

            indexInChapter++;
            pos += lowerQuery.length;
        }
        if (truncated) break;
    }

    return {
        matches,
        matchedChapterCount: matchedChapters.size,
        truncated,
    };
}
