'use strict';

const home = '/handbook/nursery/lessons';
const saved = '/handbook/nursery/saved';
const escape = s => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const css = `:root{color-scheme:light;--ink:#203d33;--muted:#496156;--line:#bdc7b9;--paper:#faf7eb;--accent:#924529}
*{box-sizing:border-box}body{margin:0;color:var(--ink);background:linear-gradient(100deg,#edecdf,var(--paper) 25%,var(--paper) 80%,#efecdf);font:17px/1.65 "PingFang SC","Noto Sans CJK SC",sans-serif}main{max-width:48rem;margin:auto;padding:2rem clamp(1rem,4vw,3rem) 5rem;overflow-wrap:anywhere}
h1,h2,.ja{font-family:"Hiragino Mincho ProN","Songti SC",serif}h1{font-size:clamp(2rem,7vw,3.3rem);line-height:1.2;margin:.24em 0}h2{margin:1.6em 0 .5em}
header{border-bottom:3px double var(--ink);padding-bottom:.8em}.meta,small,.read{color:var(--muted)}a{color:inherit;text-underline-offset:.24em}
.crumb{display:inline-block;margin-bottom:1.4rem}nav{display:flex;gap:.8rem;flex-wrap:wrap;margin:1rem 0}details,.course{border-top:1px solid var(--line)}summary,.course a{cursor:pointer;padding:.8rem 0}summary small,.course small{margin-right:.5em;font-family:monospace;color:var(--accent)}
.course a{display:block;font-size:1.3rem;font-weight:650}.course p{margin:0 0 1rem}.ja{font-size:1.55rem;margin:.1rem 0}.read{margin:.2rem 0}.answer{padding:.2rem .5rem 1rem 1.3rem}button:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.mark-action{display:flex;align-items:center;gap:.7rem;flex-wrap:wrap;margin:.7rem 0}.mark-action button{font:inherit;border:1px solid var(--muted);border-radius:.45rem;background:transparent;color:var(--ink);min-height:44px;padding:.4em .9em;cursor:pointer}.mark-action [aria-pressed="true"]{background:var(--ink);color:white}.mark-action [role="status"]{font-size:.85rem}.saved-entry{border-top:1px solid var(--line);padding:.8rem 0}.saved-entry p{margin:.2em 0}`;
const savedLink = '<a href="' + saved + '">还想练清单</a>';
function anchor(slug, id) { return (slug === 'core-30' ? 'nursery-core-' : 'item-') + id; }
function markButton(slug, id, token = '') {
  return '<div class="mark-action"><button type="button" disabled data-mark-url="' + saved + '/' + encodeURIComponent(slug) + '/' + encodeURIComponent(id) +
    '" data-mark-token="' + escape(token) + '" aria-pressed="' + Boolean(token) + '">' + (token ? '已标记 · 取消' : '还想练') +
    '</button><span role="status"></span></div>';
}
function page(title, content) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escape(title) + ' · 保育园日语</title><style>' + css + '</style></head><main>' + content + '</main></html>';
}
function catalog(lessons) {
  return page('课程目录', '<a class="crumb" href="/">返回 Three LANS</a><header><small>个人日语笔记 / 课程目录</small><h1>保育园日语</h1><p>选一课，看中文先想一想，再展开日语、听原句。</p><p>' + savedLink + '</p></header>' +
    lessons.map((l, i) => '<article class="course"><a href="' + home + '/' + l.slug + '"><small>' + String(i + 1).padStart(2, '0') +
      '</small>' + escape(l.title) + '</a><p>' + escape(l.intro) + ' · ' + l.units.length + ' 项</p></article>').join('') +
    (!lessons.length ? '<p>暂无已发布课程。<a href="/handbook/nursery">打开原版 30 句</a></p>' : ''));
}
function lesson({ data: l, digest }, marked = null) {
  const groups = [...new Set(l.units.map(u => u.topic))];
  const base = home + '/' + l.slug + '/audio/' + digest;
  return page(l.title, '<a class="crumb" href="' + home + '">返回课程目录</a><header id="top"><small>个人日语笔记 / 学习专题</small><h1>' + escape(l.title) +
    '</h1><p>' + escape(l.intro) + '</p><p class="meta" data-lesson>' + l.units.length + ' 项 · 正常 / 慢速朗读 · 不加入今日学习</p><p>' + savedLink +
    (marked ? '' : ' · 标记暂不可用，可继续读和听') + '</p></header><nav aria-label="按主题跳转">' +
    groups.map((t, i) => '<a href="#t' + i + '">' + escape(t) + '</a>').join('') + '</nav>' +
    groups.map((t, i) => '<section id="t' + i + '"><h2>' + escape(t) + '</h2>' + l.units.filter(u => u.topic === t).map(u => {
      return '<details id="' + anchor(l.slug, u.id) + '" data-clip="' + base + '/' + u.id + '"><summary><small>' + escape(u.kind) + ' ' + u.id + '</small>' +
        escape(u.cue) + '</summary><div class="answer"><p class="ja" lang="ja">' + escape(u.ja) + '</p><p class="read" lang="ja">' +
        escape(u.reading) + '</p><p>' + escape(u.note) + '</p>' + (u.originalZh ? '<small>笔记原译：' + escape(u.originalZh) + '</small>' : '') +
        (marked ? markButton(l.slug, u.id, marked.get(u.id)) : '') + '</div></details>';
    }).join('') + '</section>').join('') + '<p><a href="#top">回到课首</a> · <a href="' + home + '">选另一课</a></p>');
}
function savedList(rows, lessons) {
  const courses = new Map(lessons.map(l => [l.slug, l]));
  return page('还想练清单', '<a class="crumb" data-return href="' + home + '">返回课程目录</a><header><small>个人日语笔记 / 收藏</small><h1>还想练</h1>' +
    '<p><b data-saved-count>' + rows.length + '</b> 项 · 按最近标记排序 · 不加入今日学习</p></header>' +
    '<p data-empty' + (rows.length ? ' hidden' : '') + '>清单还是空的。在任一课展开句子，点「还想练」，下次就能在这里找到。</p>' +
    rows.map(r => {
      const course = courses.get(r.slug);
      const u = course?.units.find(item => item.id === r.id);
      return '<article class="saved-entry" data-saved-entry><small>' + escape(course?.title || r.slug) + ' · ' + escape(r.id) + '</small>' +
        (u ? '<p><a href="' + home + '/' + r.slug + '#' + anchor(r.slug, u.id) + '">' + escape(u.cue) + '</a></p>' :
          '<p>此学习项暂不可用。保留标记后，重新发布可找回。</p>') + markButton(r.slug, r.id, r.token) + '</article>';
    }).join(''));
}
module.exports = { catalog, lesson, savedList };
