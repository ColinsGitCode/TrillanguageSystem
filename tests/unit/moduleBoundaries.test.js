'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  evaluateBoundaries,
  findImportCycles,
  loadConfig,
  scanModuleGraph,
} = require('../../scripts/tests/moduleBoundaries');

const EMPTY_CONFIG = {
  compositionRoots: ['server.mjs', 'lib/httpRuntime.js'],
  featurePublicEntries: { 'card-modal': ['DeferredCardModal.tsx'] },
  knownDebt: { storageImportsBusiness: [], mutualServiceDomains: [], importCycles: [] },
};

function graphOf(edges, extraFiles = []) {
  const files = new Set(['app/features/card-modal/DeferredCardModal.tsx', ...extraFiles]);
  edges.forEach((edge) => { files.add(edge.from); files.add(edge.to); });
  return {
    files: [...files].sort(),
    edges: edges.map((edge) => ({ typeOnly: false, dynamic: false, ...edge })),
    unresolved: [],
  };
}

function violationsFor(edges, config = EMPTY_CONFIG, extraFiles = []) {
  return evaluateBoundaries(graphOf(edges, extraFiles), config).violations;
}

test('the repository keeps its module boundaries and known debt only shrinks', () => {
  const graph = scanModuleGraph();
  const result = evaluateBoundaries(graph, loadConfig());
  assert.deepEqual(result.violations, []);
});

test('the scanner sees static, type-only, require and path-string references', () => {
  const graph = scanModuleGraph();
  assert.ok(graph.files.length > 300, `expected the whole source tree, saw ${graph.files.length} files`);
  const find = (from, to) => graph.edges.find((edge) => edge.from === from && edge.to === to);
  assert.ok(find('app/features/factory/CardsFactory.tsx', 'app/features/card-modal/DeferredCardModal.tsx'));
  assert.equal(find('app/features/card-modal/CardModal.tsx', 'app/lib/cards/types.ts')?.typeOnly, true);
  assert.ok(find('routes/learning.js', 'services/storage/databaseService.js'));
  assert.equal(
    find('services/annotations/application/buildAnnotationMigrationPlan.js', 'app/lib/cards/card-render-transforms.mjs')?.dynamic,
    true
  );
});

test('frontend layering: lib and components stay below features, features use public entries', () => {
  assert.deepEqual(violationsFor([
    { from: 'app/features/factory/CardsFactory.tsx', to: 'app/features/card-modal/DeferredCardModal.tsx' },
    { from: 'app/features/card-modal/CardModal.tsx', to: 'app/lib/cards/types.ts' },
    { from: 'app/components/pronunciation/PronunciationText.tsx', to: 'app/lib/pronunciation/pronunciation-overlay.ts' },
  ]), []);
  const violations = violationsFor([
    { from: 'app/features/learning/Page.tsx', to: 'app/features/card-modal/CardModal.tsx' },
    { from: 'app/lib/cards/cards-api.ts', to: 'app/features/card-modal/card-modal-model.ts' },
    { from: 'app/components/ProductShell.tsx', to: 'app/features/factory/CardsFactory.tsx' },
    { from: 'app/features/factory/CardsFactory.tsx', to: 'services/storage/databaseService.js' },
  ]);
  assert.equal(violations.length, 4);
  assert.match(violations[0], /private module of feature card-modal/u);
  assert.match(violations[1], /app\/lib must not import/u);
  assert.match(violations[2], /app\/components must not import/u);
  assert.match(violations[3], /frontend imports backend/u);
});

test('backend layering: app/lib .mjs only, routes only from composition roots', () => {
  assert.deepEqual(violationsFor([
    { from: 'services/cardReader/cardReaderShadow.mjs', to: 'app/lib/annotations/text-projection.mjs' },
    { from: 'lib/httpRuntime.js', to: 'routes/learning.js' },
    { from: 'routes/learning.js', to: 'routes/_shared.js' },
  ]), []);
  const violations = violationsFor([
    { from: 'services/annotations/plan.js', to: 'app/features/textbooks/textbook-render.mjs' },
    { from: 'services/annotations/plan.js', to: 'app/lib/cards/types.ts' },
    { from: 'services/learning/service.js', to: 'routes/learning.js' },
    { from: 'services/learning/service.js', to: 'lib/httpRuntime.js' },
  ]);
  assert.equal(violations.length, 4);
  assert.equal(violations.filter((item) => /isomorphic app\/lib/u.test(item)).length, 2);
  assert.ok(violations.some((item) => /only composition roots may import routes/u.test(item)));
  assert.ok(violations.some((item) => /must not import the composition root/u.test(item)));
});

test('storage debt is explicit, and paid debt must be removed from the list', () => {
  const edge = { from: 'services/storage/db/textbooks.js', to: 'services/textbooks/textbookErrors.js' };
  assert.match(violationsFor([edge])[0], /storage must not import business services/u);
  const withDebt = {
    ...EMPTY_CONFIG,
    knownDebt: { ...EMPTY_CONFIG.knownDebt, storageImportsBusiness: [`${edge.from} -> ${edge.to}`] },
  };
  assert.deepEqual(violationsFor([edge], withDebt), []);
  const stale = violationsFor([], withDebt);
  assert.equal(stale.length, 1);
  assert.match(stale[0], /known debt no longer occurs/u);
});

test('mutual service-domain dependencies are reported once per pair', () => {
  const violations = violationsFor([
    { from: 'services/kg/a.js', to: 'services/learning/b.js' },
    { from: 'services/learning/c.js', to: 'services/kg/d.js' },
    { from: 'services/kg/e.js', to: 'services/learning/f.js' },
  ]);
  assert.deepEqual(violations, ['service domains depend on each other: services/kg <-> services/learning']);
});

test('runtime import cycles are found; type-only and dynamic edges do not count', () => {
  const files = ['a.js', 'b.js', 'c.js', 'd.js'];
  const edge = (from, to, extra = {}) => ({ from, to, typeOnly: false, dynamic: false, ...extra });
  assert.deepEqual(findImportCycles(files, [edge('a.js', 'b.js'), edge('b.js', 'c.js'), edge('c.js', 'a.js'), edge('c.js', 'd.js')]), [
    ['a.js', 'b.js', 'c.js'],
  ]);
  assert.deepEqual(findImportCycles(files, [edge('a.js', 'b.js'), edge('b.js', 'a.js', { typeOnly: true })]), []);
  assert.deepEqual(findImportCycles(files, [edge('a.js', 'b.js'), edge('b.js', 'a.js', { dynamic: true })]), []);
  const violations = violationsFor([
    { from: 'app/lib/x/a.ts', to: 'app/lib/x/b.ts' },
    { from: 'app/lib/x/b.ts', to: 'app/lib/x/a.ts' },
  ]);
  assert.deepEqual(violations, ['import cycle: app/lib/x/a.ts | app/lib/x/b.ts']);
});

test('a declared public entry must exist', () => {
  const config = { ...EMPTY_CONFIG, featurePublicEntries: { practice: ['Missing.tsx'] } };
  assert.deepEqual(violationsFor([], config), ['declared public entry does not exist: app/features/practice/Missing.tsx']);
});

test('sentence practice accepts injected sources instead of loading private packs or global storage', () => {
  for (const from of ['routes/sentencePractice.js', 'services/practice/sentencePracticeService.js']) {
    for (const to of ['services/handbooks/lessonLibrary.js', 'services/storage/databaseService.js']) {
      assert.match(violationsFor([{ from, to }])[0], /must use injected sources/u);
    }
  }
});
