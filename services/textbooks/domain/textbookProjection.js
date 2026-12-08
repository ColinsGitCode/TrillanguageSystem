'use strict';

// Pure builders for what a published Track looks like outside the textbook
// tables: its hidden generations row, Markdown, ruby HTML and Study Item locators.

function trackBaseFilename(trackNumber) {
  return `track-${String(trackNumber).padStart(2, '0')}`;
}

function projectionPaths(courseKey, trackNumber, revisionNumber) {
  const base = trackBaseFilename(trackNumber);
  const folder = `textbook:${courseKey}`;
  const hiddenPath = `textbook/${courseKey}/${base}/revision-${revisionNumber}`;
  return {
    folder,
    base,
    md: `${hiddenPath}.md`,
    html: `${hiddenPath}.html`,
    meta: `${hiddenPath}.meta.json`,
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

function rubyHtml(segments = []) {
  return segments.map((segment) => {
    const text = escapeHtml(segment.text || '');
    if (!segment.reading) return text;
    return `<ruby>${text}<rt>${escapeHtml(segment.reading)}</rt></ruby>`;
  }).join('');
}

function buildProjectionMarkdown(track, expressions) {
  const lines = [
    `# ${track.title}`,
    '',
    `> Textbook Course: ${track.course_title}`,
    `> Track: ${String(track.track_number).padStart(2, '0')}`,
    '',
    '## Expressions',
    '',
  ];
  for (const expression of expressions) {
    lines.push(
      `### ${String(expression.display_ordinal).padStart(2, '0')}. ${expression.expression_key}`,
      '',
      `- **中文**: ${expression.zh_cue_text}`,
      `- **English**: ${expression.official_en_text}`,
      `- **日本語**: ${expression.official_ja_text}`,
      ''
    );
  }
  return `${lines.join('\n').trim()}\n`;
}

function textbookLocator({ track, expression, direction }) {
  return {
    schemaVersion: 2,
    extractorVersion: 'textbook-unit-v1',
    section: 'textbook-expression',
    trackId: Number(track.id),
    expressionId: Number(expression.expression_id),
    expressionRevisionId: Number(expression.id),
    expressionKey: expression.expression_key,
    direction,
  };
}

module.exports = {
  buildProjectionMarkdown,
  escapeHtml,
  projectionPaths,
  rubyHtml,
  textbookLocator,
  trackBaseFilename,
};
