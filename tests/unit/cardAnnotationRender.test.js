'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function moduleUrl(file) {
  return pathToFileURL(path.resolve(__dirname, '..', '..', 'app', 'lib', file)).href;
}

test('renders a ruby-spanning annotation without marking furigana', async () => {
  const anchor = await import(moduleUrl('annotations/annotation-anchor.mjs'));
  const renderer = await import(moduleUrl('annotations/annotation-render.mjs'));
  const dom = new JSDOM(`
    <div id="root">
      <p><ruby>朝食<rt>ちょうしょく</rt></ruby>にはパンを食べます。</p>
    </div>
  `);
  try {
    const root = dom.window.document.getElementById('root');
    const textNode = root.querySelector('ruby').firstChild;
    const afterRuby = root.querySelector('p').lastChild;
    const range = dom.window.document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(afterRuby, 4);
    const selector = anchor.createAnchor(root, range);

    const diagnostics = renderer.applyAnnotations(root, [{
      id: '018f0f96-5a90-7d75-a2c6-86559b5de951',
      selector,
      annotationKind: 'highlight',
      color: 'red',
      status: 'active',
    }]);

    assert.equal(diagnostics[0].status, 'rendered');
    assert.equal(root.querySelectorAll('mark.study-highlight-red').length, 2);
    assert.equal(root.querySelector('rt mark'), null);
    assert.equal(root.querySelector('rt').textContent, 'ちょうしょく');
    assert.equal(
      root.querySelectorAll('[data-annotation-id="018f0f96-5a90-7d75-a2c6-86559b5de951"]').length,
      2
    );
  } finally {
    dom.window.close();
  }
});

test('keeps unresolved annotations out of rendered content', async () => {
  const renderer = await import(moduleUrl('annotations/annotation-render.mjs'));
  const dom = new JSDOM('<div id="root"><p>current text</p></div>');
  try {
    const root = dom.window.document.getElementById('root');
    const diagnostics = renderer.applyAnnotations(root, [{
      id: '018f0f96-5a90-7d75-a2c6-86559b5de952',
      selector: {
        projectionVersion: 'card-visible-text-v1',
        textQuote: {
          type: 'TextQuoteSelector',
          exact: 'old text',
          prefix: '',
          suffix: '',
        },
        textPosition: {
          type: 'TextPositionSelector',
          start: 0,
          end: 8,
        },
      },
      annotationKind: 'highlight',
      color: 'red',
      status: 'active',
    }]);

    assert.equal(diagnostics[0].status, 'orphaned');
    assert.equal(root.querySelector('mark'), null);
  } finally {
    dom.window.close();
  }
});

test('maps every supported annotation color to a controlled marker class', async () => {
  const anchor = await import(moduleUrl('annotations/annotation-anchor.mjs'));
  const renderer = await import(moduleUrl('annotations/annotation-render.mjs'));
  const colors = ['red', 'yellow', 'green', 'blue'];

  for (const [index, color] of colors.entries()) {
    const dom = new JSDOM(`<div id="root"><p>color ${color}</p></div>`);
    try {
      const root = dom.window.document.getElementById('root');
      const textNode = root.querySelector('p').firstChild;
      const range = dom.window.document.createRange();
      range.setStart(textNode, 6);
      range.setEnd(textNode, 6 + color.length);
      renderer.applyAnnotations(root, [{
        id: `018f0f96-5a90-7d75-a2c6-86559b5de95${index + 3}`,
        selector: anchor.createAnchor(root, range),
        annotationKind: 'highlight',
        color,
        status: 'active',
      }]);

      const marker = root.querySelector('mark');
      assert.equal(marker.classList.contains(`study-highlight-${color}`), true);
      assert.equal(marker.classList.contains('card-annotation-highlight'), true);
    } finally {
      dom.window.close();
    }
  }
});
