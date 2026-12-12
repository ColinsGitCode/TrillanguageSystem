'use strict';

// Exercise both readers' native event listeners without a device-specific touch driver.
async function swipeCard(target, dx, dy = 0) {
  await target.evaluate((node, delta) => {
    function send(type, x, y) {
      const touch = new Touch({ identifier: 7, target: node, clientX: x, clientY: y });
      node.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true, touches: type === 'touchstart' ? [touch] : [], changedTouches: [touch],
      }));
    }
    send('touchstart', 180, 200);
    send('touchend', 180 + delta.dx, 200 + delta.dy);
  }, { dx, dy });
}

module.exports = { swipeCard };
