import {initTheme} from './theme.mjs?v=20261214a';

const theme = document.querySelector('#theme');
let storage;
try { storage = window.localStorage; } catch {}
initTheme({
    root: document.documentElement, body: document.body, button: theme,
    storage, media: matchMedia('(prefers-color-scheme: dark)'),
});
theme.hidden = false;

const menu = document.querySelector('#menu');
if (menu) {
    // 兼容旧书房的深链接，仅转交两个明确的工具锚点。
    if (['#focus', '#ambient'].includes(location.hash)) location.replace('/study/' + location.hash);
    const nav = document.querySelector('#navigation');
    function expand(open) {
        menu.setAttribute('aria-expanded', String(open));
        menu.setAttribute('aria-label', open ? '收起导航' : '展开导航');
        nav.classList.toggle('open', open);
    }
    menu.hidden = false;
    document.body.classList.add('has-menu');
    menu.addEventListener('click', () => {
        const open = !nav.classList.contains('open');
        expand(open);
        if (open) nav.querySelector('a').focus({preventScroll: true});
    });
    document.addEventListener('click', event => {
        if (nav.classList.contains('open') && !menu.contains(event.target)) expand(false);
    });
    document.addEventListener('focusin', event => {
        if (nav.classList.contains('open') && !menu.contains(event.target) && !nav.contains(event.target)) expand(false);
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && nav.classList.contains('open')) {
            expand(false);
            menu.focus();
        }
    });
    const sections = [...nav.querySelectorAll('a')].map(link => ({
        link, section: document.querySelector(link.hash),
    })).sort((a, b) => a.section.offsetTop - b.section.offsetTop);
    let current;
    function markSection() {
        const atEnd = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
        let active = sections[0];
        for (const item of sections) {
            if (atEnd || item.section.getBoundingClientRect().top <= 135) active = item;
        }
        if (atEnd && location.hash) {
            const requested = sections.find(item => item.link.hash === location.hash);
            if (requested?.section.getBoundingClientRect().top >= 0) active = requested;
        }
        if (active === current) return;
        for (const {link} of sections) link.removeAttribute('aria-current');
        active.link.setAttribute('aria-current', 'location');
        current = active;
    }
    window.addEventListener('scroll', markSection, {passive: true});
    window.addEventListener('resize', markSection);
    window.addEventListener('hashchange', markSection);
    markSection();

    const dialog = document.querySelector('#lookup');
    if (dialog.showModal) {
        const find = document.querySelector('#find');
        const input = dialog.querySelector('input');
        const results = dialog.querySelector('#results');
        // 索引只来自公开页面中已经渲染的内容。
        const items = [...document.querySelectorAll('.entries a, .work article, main section[id], #now')].map(el => ({
            label: el.querySelector('h3, h2, .entry-title')?.textContent.trim(),
            text: (el.matches('#writing, #projects') ? el.querySelector('h2') : el).textContent.toLowerCase(),
            href: el.getAttribute('href') || '#' + el.id,
        })).filter(item => item.label);
        function render() {
            const query = input.value.toLowerCase().trim();
            results.replaceChildren();
            for (const item of items.filter(row => row.text.includes(query))) {
                const link = document.createElement('a');
                link.href = item.href;
                link.textContent = item.label;
                results.append(link);
            }
            if (!results.children.length) results.textContent = '没有找到相关内容，换个词试试。';
        }
        function search() {
            expand(false);
            input.value = '';
            render();
            dialog.showModal();
            input.focus();
        }
        find.hidden = false;
        find.addEventListener('click', search);
        input.addEventListener('input', render);
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter' && !event.isComposing) {
                event.preventDefault();
                results.querySelector('a')?.click();
            }
        });
        results.addEventListener('click', event => {
            if (event.target.closest('a')) dialog.close();
        });
        document.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
                event.preventDefault();
                if (!dialog.open) search();
            }
        });
    }
}
