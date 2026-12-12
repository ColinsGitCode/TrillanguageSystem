'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

test('selection scopes retain the actual repeated occurrence and exclude ruby/audio text', async () => {
  const { resizeSelectionRange } = await import('../../app/features/card-modal/selection-scope.mjs');
  const { canonicalRangeText } = await import('../../app/lib/annotations/annotation-anchor.mjs');
  const dom = new JSDOM('<div id="root"><h1>ユーザー</h1><p>以前の文。システムにおいて、<span>ユーザー</span>アカウントを<ruby>管理<rt>かんり</rt></ruby>します。<button>再生</button>次の文。</p></div>');
  try {
    const root = dom.window.document.getElementById('root');
    const selected = root.querySelector('span').firstChild;
    const range = dom.window.document.createRange();
    range.selectNodeContents(selected);
    const word = resizeSelectionRange(root, range, 'word');
    assert.equal(word.startContainer, selected);
    assert.equal(canonicalRangeText(word), 'ユーザー');
    assert.equal(canonicalRangeText(resizeSelectionRange(root, range, 'phrase')), 'ユーザーアカウントを管理します');
    assert.equal(canonicalRangeText(resizeSelectionRange(root, range, 'sentence')), 'システムにおいて、ユーザーアカウントを管理します。');
    assert.equal(resizeSelectionRange(root, range, 'unknown'), null);
  } finally { dom.window.close(); }
});

test('selection scopes reject collapsed or detached DOM ranges without throwing', async () => {
  const { resizeSelectionRange } = await import('../../app/features/card-modal/selection-scope.mjs');
  const dom = new JSDOM('<div id="root"><p>ユーザーを管理します。</p></div>');
  try {
    const root = dom.window.document.getElementById('root');
    const range = dom.window.document.createRange();
    range.selectNodeContents(root.querySelector('p').firstChild);
    root.innerHTML = '<p>ユーザーを管理します。</p>';
    assert.equal(resizeSelectionRange(root, range, 'sentence'), null);
    const outside = dom.window.document.createTextNode('別の文');
    range.selectNodeContents(outside);
    assert.equal(resizeSelectionRange(root, range, 'word'), null);
  } finally { dom.window.close(); }
});

test('a field phrase stops before a nested translation and excludes the label and audio', async () => {
  const { resizeSelectionRange } = await import('../../app/features/card-modal/selection-scope.mjs');
  const { canonicalRangeText } = await import('../../app/lib/annotations/annotation-anchor.mjs');
  const dom = new JSDOM(`<ul><li><strong>Example</strong><span class="card-field-body">Read
    <span>this</span> phrase.<button>Play</button></span><ul><li>Translation</li></ul></li></ul>`);
  try {
    const root = dom.window.document.querySelector('ul');
    const range = dom.window.document.createRange();
    range.selectNodeContents(root.querySelector('.card-field-body span').firstChild);
    for (const scope of ['phrase', 'sentence']) {
      const result = resizeSelectionRange(root, range, scope);
      assert.equal(canonicalRangeText(result), 'Read this phrase.');
      assert.ok(root.querySelector('.card-field-body').contains(result.commonAncestorContainer));
    }
  } finally { dom.window.close(); }
});
