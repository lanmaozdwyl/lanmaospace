// 章节索引从 0 开始，页码从 1 开始。长卷使用章内滚动比例，返回全书的整数百分比。
export function calculateReadingProgress(book, chapterIndex, page, totalPages, scrollRatio, isScrollMode) {
    // PDF 的目录项和页码描述同一位置，不能再按章节权重叠加一次。
    if (book?.format === 'pdf') {
        const total = Number(totalPages) || Number(book.totalPages);
        if (!Number.isFinite(total) || total <= 0) return 0;
        const current = Math.max(1, Math.min(total, Number(page) || 1));
        return Math.round(current / total * 100);
    }
    if (!book || !book.chapters || book.chapters.length === 0) return 0;
    const totalChapters = book.chapters.length;
    chapterIndex = Math.max(0, Math.min(totalChapters - 1, chapterIndex || 0));
    const chapterWeight = 100 / totalChapters;

    let currentChapterProgress = 0;
    if (isScrollMode && typeof scrollRatio === 'number' && !isNaN(scrollRatio)) {
        currentChapterProgress = Math.min(1, Math.max(0, scrollRatio)) * chapterWeight;
    } else {
        const safeTotalPages = Math.max(1, totalPages || 1);
        const safePage = Math.max(1, Math.min(safeTotalPages, page || 1));
        currentChapterProgress = (safePage / safeTotalPages) * chapterWeight;
    }

    const overallPct = Math.min(100, Math.round(chapterIndex * chapterWeight + currentChapterProgress));
    return overallPct;
}
