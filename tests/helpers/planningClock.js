'use strict';

// The learning queue drops any planning signal whose provider takes longer than
// its 10 ms budget, measured with performance.now() (services/learning/planning/
// planningSignalProvider.js). Route tests share the machine with other test
// files running in parallel, so a provider can exceed that budget on a busy
// machine, and the queue then rightly falls back to its base order. A route test
// that asserts what a provider contributed runs that request with the clock
// frozen, so it checks the wiring however fast the machine is. The KG-R1 canary
// unit test does the same, because its report also fails on a slow reader sample.
// The budget itself is covered with an injected clock in
// tests/unit/planningSignalProvider.test.js.

const { performance } = require('node:perf_hooks');

async function withFrozenPlanningClock(run) {
  const ownDescriptor = Object.getOwnPropertyDescriptor(performance, 'now');
  const frozenAt = performance.now();
  Object.defineProperty(performance, 'now', { value: () => frozenAt, configurable: true, writable: true });
  try {
    return await run();
  } finally {
    if (ownDescriptor) Object.defineProperty(performance, 'now', ownDescriptor);
    else delete performance.now;
  }
}

module.exports = { withFrozenPlanningClock };
