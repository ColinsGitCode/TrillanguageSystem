'use strict';

const { expect } = require('@playwright/test');

// A <summary> styled as flex or grid loses the browser's disclosure triangle, and then nothing
// shows that the row opens. The visual baselines miss this: the triangle is far below their
// diff threshold. Check the marker and the tap height at the test's own width and at phone
// width, then restore the viewport the test was using.
async function expectDisclosureRow(page, summary, { minHeight = 0, phoneMinHeight = 44 } = {}) {
  const original = page.viewportSize();
  try {
    for (const [width, height, least] of [[original.width, original.height, minHeight], [390, 844, phoneMinHeight]]) {
      await page.setViewportSize({ width, height });
      await expect(summary).toHaveCSS('display', 'list-item');
      await expect(summary).not.toHaveCSS('list-style-type', 'none');
      const box = await summary.boundingBox();
      expect(box?.height ?? 0, `summary height at ${width}px`).toBeGreaterThanOrEqual(least);
    }
  } finally {
    await page.setViewportSize(original);
  }
}

module.exports = { expectDisclosureRow };
