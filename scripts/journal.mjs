// 只渲染明确收录的短文。源文件、草稿和写作清单均不加入发布目录。
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';

const root = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
const write = (name, text) => writeFileSync(new URL(name, root), text);
const origin = 'https://lanmaospace-app.pages.dev';
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const articles = JSON.parse(read('content/published.json'));
const seen = new Set();
for (const entry of articles) {
    const {slug, category, date} = entry;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || seen.has(slug) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date ||
        typeof category !== 'string' || !category.trim()) throw Error('文章清单格式错误或地址重复');
    seen.add(slug);
    const [heading, ...blocks] = read('content/' + slug + '.md').trim().split(/\r?\n\s*\r?\n/);
    if (!/^# .+$/u.test(heading) || !blocks.length) throw Error('缺少标题或正文 ' + slug);
    entry.title = escape(heading.slice(2));
    entry.description = escape(blocks[0].slice(0, 110));
    entry.path = '/journal/' + slug + '/';
    entry.meta = `<div class="meta"><span>${escape(category)}</span><time datetime="${date}">${date.replaceAll('-', '.')}</time></div>`;
    // 仅支持段落、二级标题、引用。原始 HTML 始终按文字处理。
    entry.body = blocks.map(block => {
        const tag = block.startsWith('## ') ? 'h2' : block.startsWith('> ') ? 'blockquote' : 'p';
        return `<${tag}>${escape(block.replace(/^(## |> )/, ''))}</${tag}>`;
    }).join('\n    ');
}
articles.sort((a, b) => b.date.localeCompare(a.date));
const replaceRegion = (text, pattern, content) => {
    if (!pattern.test(text)) throw Error('未找到生成区域 ' + pattern);
    return text.replace(pattern, () => content);
};
const entries = articles.map(a => `<a href="${a.path}">${a.meta}<span class="entry-title">${a.title}</span><i aria-hidden="true">↗</i></a>`).join('\n          ');
const home = replaceRegion(read('index.html'), /<!-- journal:start -->[\s\S]*?<!-- journal:end -->/,
    '<!-- journal:start -->\n          ' + entries + '\n          <!-- journal:end -->');
const routes = articles.map(a => a.path);
const headers = replaceRegion(read('_headers'), /# journal:start[\s\S]*?# journal:end/,
    ['# journal:start', ...routes.flatMap(path => [path, path + 'index.html']).map(path => path + '\n  Cache-Control: no-cache\n'), '# journal:end'].join('\n'));
const manifest = JSON.parse(read('config/assets.json'));
manifest.files = manifest.files.filter(f => !f.startsWith('journal/')).concat(routes.map(path => path.slice(1) + 'index.html'));
const sitemap = ['/', ...routes].map(path => '  <url><loc>' + origin + path + '</loc></url>').join('\n');
for (const [i, a] of articles.entries()) {
    const next = articles[(i + 1) % articles.length];
    mkdirSync(new URL('.' + a.path, root), {recursive:true});
    write('.' + a.path + 'index.html', `<!DOCTYPE html>
<!-- 由 scripts/journal.mjs 生成，请编辑 content/${a.slug}.md -->
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${a.title} · 蓝昴空间</title>
  <link rel="canonical" href="${origin}${a.path}">
  <meta name="description" content="${a.description}">
  <meta property="og:title" content="${a.title}">
  <meta property="og:description" content="${a.description}">
  <meta property="og:url" content="${origin}${a.path}">
  <meta property="og:type" content="article">
  <link rel="icon" href="/images/icon-192.png">
  <link rel="stylesheet" href="/lib/ui/tokens.css?v=20261215a">
  <link rel="stylesheet" href="/lib/ui/garden.css?v=20261218a">
  <script type="module" src="/lib/garden.mjs?v=20261218a"></script>
</head>
<body>
  <header class="mast">
    <div class="wrap bar">
      <a class="brand" href="/"><svg aria-hidden="true"><use href="/images/lanmao-icons.svg#cat"/></svg>蓝昴空间</a>
      <div class="actions"><a class="back" href="/#writing">全部文章</a><button id="theme" hidden aria-label="切换明暗外观"></button></div>
    </div>
  </header>
  <main class="post wrap">
    <article>
    ${a.meta}
    <h1>${a.title}</h1>
    ${a.body}
    </article>
    ${next === a ? '' : `<a class="row" href="${next.path}">接着读 · ${next.title} <span aria-hidden="true">→</span></a>`}
  </main>
  <footer class="wrap"><a href="/#about">关于蓝昴</a><a href="/#writing">回到文章列表 ↑</a></footer>
</body>
</html>
`);
}
write('index.html', home);
write('_headers', headers);
write('config/assets.json', JSON.stringify(manifest, null, 2) + '\n');
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemap}
</urlset>
`);
