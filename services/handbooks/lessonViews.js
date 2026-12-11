'use strict';

const { nursery, forSlug, groupOf } = require('./collections');
const { escape, page, header, chevron } = require('./lessonShell');
const { buildSearchIndex } = require('./catalogSearch');

// Scene and grammar lessons are numbered separately, so publishing a scene lesson never renumbers a grammar lesson.
const lessonGroups = [{ key: 'scene', label: '场景与表达', short: '场景' }, { key: 'grammar', label: '语法', short: '语法' }];
const pad = n => String(n).padStart(2, '0');
function groupLessons(lessons) {
  return lessonGroups.map(g => ({ ...g, lessons: lessons.filter(l => groupOf(l.slug) === g.key) })).filter(g => g.lessons.length);
}
function lessonPlace(lessons, slug) {
  const group = groupLessons(lessons).find(g => g.key === groupOf(slug));
  const index = group ? group.lessons.findIndex(l => l.slug === slug) : -1;
  if (index < 0) return null;
  const next = group.lessons[index + 1];
  return { group: group.key, groupLabel: group.label, number: index + 1, label: group.short + ' · 第 ' + pad(index + 1) + ' 课',
    next: next ? { slug: next.slug, title: next.title } : null };
}
const speakerLabels = { teacher: '老师说', parent: '你说' };
function speakerTag(u) {
  return u.speaker ? '<span class="speaker-tag" data-speaker="' + u.speaker + '">' + speakerLabels[u.speaker] + '</span>' : '';
}
// Only practice items get a kind tag: they ask you to make the sentence yourself. Item ids stay internal.
const kindTag = u => (u.kind === '练习' ? '<span class="kind-tag">练习</span>' : '');
function anchor(slug, id) { return (slug === 'core-30' ? 'nursery-core-' : 'item-') + id; }
function markButton(slug, id, token = '') {
  const { saved } = forSlug(slug);
  return '<div class="mark-action"><button type="button" disabled data-mark-url="' + saved + '/' + encodeURIComponent(slug) + '/' + encodeURIComponent(id) +
    '" data-mark-token="' + escape(token) + '" aria-pressed="' + Boolean(token) + '">' + (token ? '已标记 · 取消' : '还想练') +
    '</button><span role="status"></span></div>';
}
function rubyText(parts) {
  return parts.map(part => typeof part === 'string' ? escape(part) :
    '<ruby>' + escape(part.base) + '<rt>' + escape(part.reading) + '</rt></ruby>').join('');
}
function unitView(slug, base, u, marked, open) {
  const card = u.studyCard;
  const frontId = 'card-' + u.id;
  const details = '<details' + (open ? ' open' : '') + ' id="' + anchor(slug, u.id) + '" data-clip="' + base + '/' + u.id + '">';
  const answer = '<div class="answer">' + (card ? '<p class="face-label">答案面 · 日本語</p>' : '') +
    '<p class="ja" lang="ja">' + (u.parallel ? rubyText(u.parallel.ruby) : escape(u.ja)) + '</p>' +
    (u.parallel ? '<p class="lesson-en" lang="en">' + escape(u.parallel.en) + '</p>' :
      '<p class="read" lang="ja">' + escape(u.reading) + '</p>') +
    (card ? '<dl class="card-breakdown"><dt>句型</dt><dd lang="ja">' + escape(card.pattern) +
      '</dd><dt>用法</dt><dd>' + escape(u.note) + '</dd><dt>易混点</dt><dd>' + escape(card.contrast) + '</dd></dl>' : '<p>' + escape(u.note) + '</p>') +
    (u.originalZh ? '<small>笔记原译：' + escape(u.originalZh) + '</small>' : '') +
    (marked ? markButton(slug, u.id, marked.get(u.id)) : '') + '</div></details>';
  if (!card) {
    const row = details + '<summary>' + speakerTag(u) + kindTag(u) + escape(u.cue) + '<span class="unit-seen"></span></summary>' + answer;
    return u.fullCard ? '<div class="lesson-card-entry" id="' + frontId + '">' + row +
      '<a class="lesson-card-open" data-lesson-card href="/lesson-card/' + slug + '/' + u.id + '" aria-label="打开学习卡：' + escape(u.cue) +
      '">学习卡' + chevron + '</a></div>' : row;
  }
  return '<article class="unit-card" id="' + frontId + '" aria-labelledby="prompt-' + u.id + '"><p class="face-label">' +
    '<span>例句卡</span> ' + speakerTag(u) + '回想面 · 中 → 日</p><h3 id="prompt-' + u.id + '">' + escape(card.front) +
    '</h3><p class="card-hint">试着用日语说一遍，再核对原句。</p>' + details +
    '<summary aria-describedby="prompt-' + u.id + '"><span class="when-closed">揭示答案</span><span class="when-open">收起答案</span></summary>' +
    answer + '</article>';
}
// `saved` counts 还想练 marks per lesson (server side, the same on every device). The seen bar is
// filled in by the catalog script from what this browser has opened, and stays hidden otherwise.
function courseCard(l, i, saved) {
  const { home } = forSlug(l.slug);
  const marked = saved?.get(l.slug) || 0;
  return '<a class="course-card surface" aria-labelledby="course-' + l.slug + '" href="' + home + '/' + l.slug + '" data-course="' + l.slug +
    '" data-total="' + l.units.length + '"><span class="course-sequence">第 ' + pad(i + 1) + ' 课</span><span class="course-facts">' +
    (marked ? '<span class="course-saved">还想练 ' + marked + '</span>' : '') + '<span class="course-count">' + l.units.length +
    ' 句</span></span><h4 class="course-title" id="course-' + l.slug + '">' + escape(l.title) + '</h4><p class="course-desc">' + escape(l.intro) +
    '</p><span class="course-progress" data-course-progress hidden><progress max="' + l.units.length + '" value="0" aria-hidden="true"></progress>' +
    '<span data-course-seen></span></span><span class="course-foot"><span class="course-foot-label">进入课程</span>' + chevron + '</span></a>';
}
function catalog(lessons, saved = null, scope = nursery) {
  const { home } = scope;
  const groups = groupLessons(lessons);
  return page('课程目录', 'catalog', header('学习 / 个人工作区', scope.title, '选一课，先看中文回想日语，再展开原句试听。') +
    // Filled in by the catalog script from where this browser last read; hidden otherwise.
    '<a class="course-resume surface" data-resume hidden href="' + home + '"><span class="course-resume-label">接着学</span>' +
    '<span class="course-resume-title" data-resume-title></span><span class="course-resume-place" data-resume-place></span>' + chevron + '</a>' +
    (lessons.length ? '<div class="catalog-search surface" data-catalog-search-box>' +
      '<label class="catalog-search-field"><span class="catalog-search-label">跨课搜句</span>' +
      '<input type="search" placeholder="输入中文、日语或英语关键词（如：发烧、刘海、予約）" aria-label="跨课搜索句子" autocomplete="off" /></label>' +
      '<button type="button" class="catalog-search-clear" data-catalog-search-clear hidden>清空</button>' +
      '<span class="catalog-search-status" role="status"></span></div>' +
      '<section class="catalog-search-results" data-catalog-search-results hidden aria-live="polite"></section>' +
      '<script type="application/json" id="catalog-search-index">' + buildSearchIndex(lessons, scope) + '</script>' : '') +
    '<section aria-labelledby="courses"><h2 id="courses">课程目录 <small>（' + lessons.length + ' 门）</small></h2>' +
    (groups.length > 1 ? '<nav class="topic-links" aria-label="按类别跳转">' +
      groups.map(g => '<a href="#lessons-' + g.key + '">' + g.label + '（' + g.lessons.length + '）</a>').join('') + '</nav>' : '') +
    groups.map(g => '<section class="course-group" id="lessons-' + g.key + '" data-group-short="' + g.short + '" aria-labelledby="group-' + g.key + '"><h3 class="course-group-title" id="group-' +
      g.key + '">' + g.label + ' <small>（' + g.lessons.length + ' 门）</small></h3><div class="course-grid">' + g.lessons.map((l, i) => courseCard(l, i, saved)).join('') +
      '</div></section>').join('') +
    (!lessons.length ? '<p class="surface handbook-empty">暂无已发布课程。' + (scope === nursery ? '<a href="/handbook/nursery">打开原版 30 句</a>' : '') + '</p>' : '') + '</section>', scope);
}
function lesson({ data: l, digest }, marked = null, place = null) {
  const groups = [...new Set(l.units.map(u => u.topic))];
  const scope = forSlug(l.slug);
  const { home } = scope;
  const base = home + '/' + l.slug + '/audio/' + digest;
  return page(l.title, 'lesson', header(scope.title + ' / ' + (place ? place.groupLabel + ' · 第 ' + pad(place.number) + ' 课' : '课程'), l.title, escape(l.intro)) +
    (l.resources?.length ? '<nav class="topic-links" aria-label="实用链接">' + l.resources.map(r =>
      '<a href="' + escape(r.url) + '" target="_blank" rel="noopener noreferrer">' + escape(r.label) + '</a>').join('') + '</nav>' : '') +
    '<div class="lesson-facts"><p class="meta" data-lesson="' + l.slug + '">' + l.units.length + ' 句<span data-seen-summary hidden></span>' +
    (marked ? '' : ' · 标记暂不可用，可继续读和听') + '</p>' +
    (l.units.some(u => u.speaker) ? '<p class="speaker-legend">' + speakerTag({ speaker: 'teacher' }) + '听懂就行 · ' +
      speakerTag({ speaker: 'parent' }) + '要会开口</p>' : '') + '</div><nav class="topic-links" aria-label="按主题跳转">' +
    groups.map((t, i) => '<a href="#t' + i + '">' + escape(t) + '</a>').join('') + '</nav>' +
    groups.map((t, i) => '<section class="lesson-group" id="t' + i + '"><h2>' + escape(t) + '</h2><div class="surface">' +
      l.units.filter(u => u.topic === t).map(u => unitView(l.slug, base, u, marked, u.id === l.quickPhraseId)).join('') +
      '</div></section>').join('') + '<nav class="lesson-end" aria-label="本课结束"><a href="#top">回到本课开头</a><a href="' + home + '">选另一课</a>' +
    (place?.next ? '<a class="lesson-next" href="' + home + '/' + place.next.slug + '">下一课：' + escape(place.next.title) + chevron + '</a>' : '') + '</nav>', scope);
}
function savedList(rows, lessons, scope = nursery, digests = null) {
  const { home } = scope;
  const courses = new Map(lessons.map(l => [l.slug, l]));
  return page('还想练清单', 'saved', header(scope.title + ' / 个人工作区', '还想练', '<b data-saved-count>' + rows.length +
    '</b> 句 · 最近标记的在前') +
    (rows.length ? '<div class="saved-practice-bar"><a class="saved-practice-link" href="/practice?source=saved&amp;scope=' + scope.key + '">去「练一句」抽测清单' + chevron + '</a></div>' : '') +
    '<p class="surface handbook-empty" data-empty' + (rows.length ? ' hidden' : '') + '>清单还是空的。<a href="' + home + '">选一门课</a>，展开句子并点「还想练」，就能在这里找到。</p>' +
    rows.map(r => {
      const course = courses.get(r.slug);
      const u = course?.units.find(item => item.id === r.id);
      const digest = digests?.get(r.slug) || '';
      const entryId = 'card-' + r.slug + '-' + r.id;
      const clipAttr = digest ? ' data-clip="' + home + '/' + r.slug + '/audio/' + digest + '/' + r.id + '"' : '';
      return '<article class="saved-entry surface" id="' + entryId + '" data-saved-entry data-saved-key="' + escape(r.slug + '/' + r.id) + '">' +
        '<div class="saved-entry-head"><div class="saved-entry-meta"><small>' + escape(course?.title || r.slug) + '</small>' +
        (u ? speakerTag(u) + kindTag(u) : '') + '</div>' +
        (u?.fullCard ? '<a class="lesson-card-open" data-lesson-card href="/lesson-card/' + r.slug + '/' + u.id + '?from=saved" aria-label="打开学习卡：' + escape(u.cue) + '">学习卡' + chevron + '</a>' : '') +
        '</div>' +
        (u ? '<p class="saved-entry-cue"><a href="' + home + '/' + r.slug + '#' + anchor(r.slug, u.id) + '">' + escape(u.cue) + '</a></p>' +
          '<div class="saved-entry-body"' + clipAttr + '>' +
          '<p class="ja" lang="ja">' + (u.parallel ? rubyText(u.parallel.ruby) : escape(u.ja)) + '</p>' +
          (u.parallel ? '<p class="lesson-en" lang="en">' + escape(u.parallel.en) + '</p>' : '<p class="read" lang="ja">' + escape(u.reading) + '</p>') +
          '</div>' :
          '<p>此学习项暂不可用。保留标记后，重新发布可找回。</p>') +
        markButton(r.slug, r.id, r.token) + '</article>';
    }).join(''), scope);
}
module.exports = { catalog, lesson, savedList, groupLessons, lessonPlace };
