'use strict';

// Module boundary gate.
//
// Scans every import, export-from, require() and dynamic import() across the
// frontend (app/) and the backend (services/, routes/, lib/, server entries),
// then checks the dependency rules described in config/module-boundaries.json.
// Existing exceptions are listed there as known debt. The list may only
// shrink: an entry that no longer occurs fails the gate so it gets removed.
//
//   node scripts/tests/moduleBoundaries.js   prints the report, exits 1 on violations

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '../..');
const CONFIG_PATH = path.join(ROOT, 'config/module-boundaries.json');
const SCAN_DIRECTORIES = ['app', 'services', 'routes', 'lib'];
const ENTRY_FILES = ['server.mjs', 'server.js'];
const SOURCE_FILE = /\.(?:js|cjs|mjs|ts|tsx|mts)$/u;
const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '.mjs', '.js', '.cjs', '.d.mts', '/index.ts', '/index.tsx', '/index.js'];
// Backend code loads isomorphic frontend modules by root-relative path strings.
const APP_PATH_LITERAL = /^app\/(?:features|lib|components|routes)\/[^\s'"]+$/u;
const BACKEND_ZONE = /^(?:services\/|routes$|lib$|entry$)/u;

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function listSourceFiles(root) {
  const files = [];
  const walk = (relativeDirectory) => {
    const absolute = path.join(root, relativeDirectory);
    if (!fs.existsSync(absolute)) return;
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const relative = toPosix(path.join(relativeDirectory, entry.name));
      if (entry.isDirectory()) walk(relative);
      else if (SOURCE_FILE.test(entry.name)) files.push(relative);
    }
  };
  SCAN_DIRECTORIES.forEach(walk);
  ENTRY_FILES.filter((file) => fs.existsSync(path.join(root, file))).forEach((file) => files.push(file));
  return files.sort();
}

function scriptKindFor(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (/\.(?:ts|mts)$/u.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function collectReferences(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, scriptKindFor(file));
  const declarationFile = /\.d\.(?:ts|mts)$/u.test(file);
  const references = [];
  const add = (specifier, typeOnly, dynamic, rootRelative = false) => {
    references.push({ specifier, typeOnly: declarationFile || typeOnly, dynamic, rootRelative });
  };
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = ts.isImportDeclaration(node) ? Boolean(node.importClause?.isTypeOnly) : node.isTypeOnly;
      add(node.moduleSpecifier.text, typeOnly, false);
    } else if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) {
      const specifier = node.arguments[0].text;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(specifier, false, true);
      else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') add(specifier, false, false);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      add(node.argument.literal.text, true, false);
    } else if (ts.isStringLiteralLike(node) && APP_PATH_LITERAL.test(node.text)) {
      add(node.text, false, true, true);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return references;
}

function resolveReference(root, fromFile, reference) {
  const specifier = reference.specifier.split('?')[0];
  if (!reference.rootRelative && !specifier.startsWith('.')) return null;
  // React Router generates ./+types/<route> declarations outside the source tree.
  if (specifier.includes('/+types/')) return null;
  const base = reference.rootRelative
    ? path.posix.normalize(specifier)
    : path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  for (const suffix of RESOLVE_SUFFIXES) {
    const candidate = `${base}${suffix}`;
    const absolute = path.join(root, candidate);
    if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) return candidate;
  }
  return { unresolved: base };
}

function scanModuleGraph({ root = ROOT } = {}) {
  const files = listSourceFiles(root);
  const edges = [];
  const unresolved = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const reference of collectReferences(file, text)) {
      const target = resolveReference(root, file, reference);
      if (target === null) continue;
      if (typeof target === 'object') {
        unresolved.push(`${file} -> ${reference.specifier}`);
        continue;
      }
      if (target === file) continue;
      edges.push({ from: file, to: target, typeOnly: reference.typeOnly, dynamic: reference.dynamic });
    }
  }
  return { files, edges, unresolved };
}

function zoneOf(file) {
  const parts = file.split('/');
  if (ENTRY_FILES.includes(file)) return 'entry';
  if (parts[0] === 'app') {
    if (parts[1] === 'features') return `app/features/${parts[2]}`;
    if (['lib', 'components', 'routes', 'styles'].includes(parts[1])) return `app/${parts[1]}`;
    return 'app/root';
  }
  if (parts[0] === 'services') return `services/${parts[1]}`;
  if (parts[0] === 'routes' || parts[0] === 'lib') return parts[0];
  return parts[0];
}

function featureOf(zone) {
  return zone.startsWith('app/features/') ? zone.slice('app/features/'.length) : null;
}

// Strongly connected components of the runtime graph (Tarjan, iterative).
function findImportCycles(files, edges) {
  const adjacency = new Map(files.map((file) => [file, []]));
  for (const edge of edges) {
    if (edge.typeOnly || edge.dynamic || !adjacency.has(edge.to)) continue;
    adjacency.get(edge.from).push(edge.to);
  }
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];
  let counter = 0;
  for (const start of files) {
    if (index.has(start)) continue;
    const work = [[start, 0]];
    index.set(start, counter); low.set(start, counter); counter += 1;
    stack.push(start); onStack.add(start);
    while (work.length) {
      const frame = work[work.length - 1];
      const [node, position] = frame;
      const next = adjacency.get(node)[position];
      if (next !== undefined) {
        frame[1] += 1;
        if (!index.has(next)) {
          index.set(next, counter); low.set(next, counter); counter += 1;
          stack.push(next); onStack.add(next);
          work.push([next, 0]);
        } else if (onStack.has(next)) {
          low.set(node, Math.min(low.get(node), index.get(next)));
        }
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(node)));
      }
      if (low.get(node) === index.get(node)) {
        const component = [];
        let member;
        do {
          member = stack.pop();
          onStack.delete(member);
          component.push(member);
        } while (member !== node);
        if (component.length > 1) cycles.push(component.sort());
      }
    }
  }
  return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}

function loadConfig(configPath = CONFIG_PATH) {
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

function evaluateBoundaries(graph, config) {
  const violations = [];
  const compositionRoots = new Set(config.compositionRoots || []);
  const publicEntries = config.featurePublicEntries || {};
  const debt = config.knownDebt || {};
  const storageDebt = new Set(debt.storageImportsBusiness || []);
  const mutualDebt = new Set(debt.mutualServiceDomains || []);
  const cycleDebt = new Set((debt.importCycles || []).map((cycle) => [...cycle].sort().join(' | ')));

  const storageSeen = new Set();
  const serviceDomainEdges = new Set();

  for (const edge of graph.edges) {
    const fromZone = zoneOf(edge.from);
    const toZone = zoneOf(edge.to);
    if (fromZone === toZone) continue;
    const label = `${edge.from} -> ${edge.to}`;

    if (fromZone.startsWith('app/') && BACKEND_ZONE.test(toZone)) {
      violations.push(`frontend imports backend: ${label}`);
    }
    if (fromZone === 'app/lib' && (toZone === 'app/components' || toZone === 'app/routes' || toZone === 'app/root' || featureOf(toZone))) {
      violations.push(`app/lib must not import UI, routes or features: ${label}`);
    }
    if (fromZone === 'app/components' && (toZone === 'app/routes' || toZone === 'app/root' || featureOf(toZone))) {
      violations.push(`app/components must not import routes or features: ${label}`);
    }
    const fromFeature = featureOf(fromZone);
    const toFeature = featureOf(toZone);
    if (fromFeature && toFeature) {
      const entry = edge.to.slice(`app/features/${toFeature}/`.length);
      if (!(publicEntries[toFeature] || []).includes(entry)) {
        violations.push(`feature ${fromFeature} imports a private module of feature ${toFeature}: ${label}`);
      }
    }
    if (BACKEND_ZONE.test(fromZone) && toZone.startsWith('app/')
      && !(toZone === 'app/lib' && edge.to.endsWith('.mjs'))) {
      violations.push(`backend may only load isomorphic app/lib/*.mjs modules: ${label}`);
    }
    if ((fromZone === 'services/practice' || edge.from === 'routes/sentencePractice.js')
      && (toZone === 'services/handbooks' || toZone === 'services/storage')) {
      violations.push(`sentence practice must use injected sources: ${label}`);
    }
    if (toZone === 'routes' && !compositionRoots.has(edge.from)) {
      violations.push(`only composition roots may import routes: ${label}`);
    }
    if (fromZone.startsWith('services/') && (toZone === 'entry' || compositionRoots.has(edge.to))) {
      violations.push(`services must not import the composition root: ${label}`);
    }
    if (fromZone.startsWith('services/') && toZone.startsWith('services/')) {
      serviceDomainEdges.add(`${fromZone}\u0000${toZone}`);
      if (fromZone === 'services/storage') {
        storageSeen.add(label);
        if (!storageDebt.has(label)) violations.push(`storage must not import business services: ${label}`);
      }
    }
  }

  const mutualSeen = new Set();
  for (const pair of serviceDomainEdges) {
    const [a, b] = pair.split('\u0000');
    if (a < b && serviceDomainEdges.has(`${b}\u0000${a}`)) {
      const label = `${a} <-> ${b}`;
      mutualSeen.add(label);
      if (!mutualDebt.has(label)) violations.push(`service domains depend on each other: ${label}`);
    }
  }

  const cycles = findImportCycles(graph.files, graph.edges);
  const cycleSeen = new Set();
  for (const cycle of cycles) {
    const label = cycle.join(' | ');
    cycleSeen.add(label);
    if (!cycleDebt.has(label)) violations.push(`import cycle: ${label}`);
  }

  for (const entry of storageDebt) if (!storageSeen.has(entry)) violations.push(`known debt no longer occurs, remove it from the list: ${entry}`);
  for (const entry of mutualDebt) if (!mutualSeen.has(entry)) violations.push(`known debt no longer occurs, remove it from the list: ${entry}`);
  for (const entry of cycleDebt) if (!cycleSeen.has(entry)) violations.push(`known debt no longer occurs, remove it from the list: ${entry}`);
  for (const [feature, entries] of Object.entries(publicEntries)) {
    for (const entry of entries) {
      if (!graph.files.includes(`app/features/${feature}/${entry}`)) {
        violations.push(`declared public entry does not exist: app/features/${feature}/${entry}`);
      }
    }
  }
  for (const item of graph.unresolved || []) violations.push(`unresolved relative import: ${item}`);

  return {
    violations,
    debt: {
      storageImportsBusiness: [...storageSeen].sort(),
      mutualServiceDomains: [...mutualSeen].sort(),
      importCycles: cycles,
    },
  };
}

function main() {
  const graph = scanModuleGraph();
  const result = evaluateBoundaries(graph, loadConfig());
  const out = process.stdout;
  out.write(`Scanned ${graph.files.length} files and ${graph.edges.length} imports.\n`);
  out.write(`Known debt: ${result.debt.storageImportsBusiness.length} storage->business imports, `
    + `${result.debt.mutualServiceDomains.length} mutual service-domain pairs, `
    + `${result.debt.importCycles.length} import cycles.\n`);
  if (result.violations.length) {
    out.write(`\nModule boundary violations (${result.violations.length}):\n`);
    result.violations.forEach((violation) => out.write(`  - ${violation}\n`));
    process.exitCode = 1;
    return;
  }
  out.write('Module boundaries OK\n');
}

if (require.main === module) main();

module.exports = { evaluateBoundaries, findImportCycles, loadConfig, scanModuleGraph, zoneOf };
