'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { BookOpen, Bookmark, CalendarCheck2, ChevronRight, Factory, Newspaper, NotebookTabs } = require('lucide-react');

const { nursery, life } = require('./collections');
const { base } = nursery;
const escape = s => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const css = ['tokens', 'shell', 'page-header', 'nursery-handbook'].map(name =>
  readFileSync(path.join(__dirname, '../../app/styles', name + '.css'), 'utf8')).join('\n');
const asset = base + '/assets/' + createHash('sha256').update(css).digest('hex').slice(0, 20) + '.css';

// Read the same preference as ProductShell before first paint; no storage writes or network.
const theme = `try{const t=localStorage.getItem('three-lans-theme-v1');document.documentElement.dataset.theme=t==='dark'||(!t&&matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light'}catch{}`;
const themeHash = createHash('sha256').update(theme).digest('base64');
const icon = component => renderToStaticMarkup(createElement(component, { 'aria-hidden': true, focusable: false }));
const icons = [BookOpen, Bookmark, CalendarCheck2, NotebookTabs, Factory, Newspaper].map(icon);
const chevron = icon(ChevronRight);
function navLink(href, label, image, current, extra = '') {
  return '<a href="' + href + '"' + (current ? ' class="active" aria-current="' + current + '"' : '') + extra + '>' + image + '<span>' + label + '</span></a>';
}
function page(title, area, content, scope = nursery) {
  const { home, saved } = scope;
  const other = scope === life ? nursery : life;
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escape(title) + ' · ' + scope.title + ' · Three LANS</title><script>' + theme + '</script><link rel="stylesheet" href="' + asset + '"></head>' +
    '<body class="handbook" data-handbook="' + scope.key + '" data-seen-key="' + scope.seenKey +
    '" data-last-key="' + scope.lastKey + '" data-area="' + area + '"><a class="skip" href="#content">跳到正文</a><div class="react-app-shell"><aside class="react-sidebar">' +
    '<a class="brand-block" href="/" aria-label="返回 Three LANS"><span class="brand-bars" aria-hidden="true"><i></i><i></i><i></i></span><div><strong>Three LANS</strong><small>Learning Workbench</small></div></a>' +
    '<nav aria-label="' + scope.title + '"><p>' + scope.title + '</p>' + navLink(home, '课程目录', icons[0], area === 'catalog' ? 'page' : area === 'lesson' ? 'location' : '', ' data-return') +
    navLink(saved, '还想练清单', icons[1], area === 'saved' ? 'page' : '') + '</nav><nav class="workspace-links" aria-label="返回工作区"><p>工作区</p>' +
    navLink(other.home, other.title, icons[0]) + navLink('/brief', '每日时政', icons[5]) + navLink('/learn', '今日学习', icons[2]) + navLink('/textbooks', '教材课程', icons[3]) + navLink('/', 'Cards Factory', icons[4]) +
    '</nav></aside><main class="react-workspace" id="content" tabindex="-1"><div class="handbook-content">' + content + '</div></main></div></body></html>';
}
function header(eyebrow, title, description) {
  return '<header class="product-page-header" id="top"><div class="product-page-header-copy"><p class="eyebrow">' + escape(eyebrow) +
    '</p><h1>' + escape(title) + '</h1><p class="product-page-header-description">' + description + '</p></div></header>';
}
module.exports = { escape, page, header, chevron, asset, css, themeHash };
