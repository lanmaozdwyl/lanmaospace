const activities = {
    read: ['把阅读目标改写成一个想回答的问题', '带着问题精读，标出能支持答案的句子', '合上材料，用自己的话回答，并找一个例子'],
    practice: ['选一道有代表性的题，列出已知条件', '独立尝试，遇到卡点时记下已经试过的方法', '回看关键步骤，换个条件检查方法是否仍适用'],
    review: ['合上笔记，列出本次需要掌握的要点', '先凭记忆解释，再对照资料补全遗漏', '挑一个刚才没想起来的要点，再独立讲一遍']
};

export function planStudy(mode, minutes) {
    if (!Object.hasOwn(activities, mode) || !Number.isInteger(minutes) || minutes < 5 || minutes > 180) return [];
    const [prepare, work, recall] = activities[mode];
    const start = Math.min(5, Math.max(1, Math.round(minutes / 10)));
    const end = Math.min(10, Math.max(1, Math.round(minutes / 6)));
    const available = minutes - start - end;
    const blocks = Math.ceil(available / 30);
    const focused = available - 5 * (blocks - 1);
    const steps = [{minutes: start, text: prepare}];
    for (let i = 0; i < blocks; i++) {
        if (i) steps.push({minutes: 5, text: '起身休息，回来从上一个标记处继续'});
        steps.push({minutes: Math.floor(focused / blocks) + Number(i < focused % blocks), text: work});
    }
    steps.push({minutes: end, text: recall});
    return steps;
}

export function attachStudyHelper(goal) {
    const byId = id => document.getElementById(id);
    const form = byId('helper-form');
    const fields = byId('helper-fields');
    const summary = byId('helper-summary');
    const list = byId('helper-steps');
    fields.disabled = false;
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (fields.disabled) return;
        list.replaceChildren();
        const topic = goal.value.trim();
        if (!topic) {
            summary.textContent = '先在上方写下今日目标，再生成安排。';
            goal.focus();
            return;
        }
        const minutes = byId('helper-minutes').valueAsNumber;
        const steps = planStudy(byId('helper-mode').value, minutes);
        if (!steps.length) { summary.textContent = '请选择 5 到 180 之间的整分钟数。'; return; }
        summary.textContent = '「' + topic + '」 · 共 ' + minutes + ' 分钟';
        for (const step of steps) {
            const item = document.createElement('li');
            item.textContent = step.minutes + ' 分钟 · ' + step.text;
            list.append(item);
        }
    });
    return () => {
        fields.disabled = true;
        list.replaceChildren();
        summary.textContent = '';
        form.reset();
        byId('study-helper').open = false;
    };
}
