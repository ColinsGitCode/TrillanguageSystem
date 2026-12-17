'use strict';

// The Claude Code command guard (.claude/hooks/guard-bash.js) must block the commands the
// project cannot take back and let the everyday X86-MAC workflow through.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', '..', '.claude', 'hooks', 'guard-bash.js');

function runHook(payload) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8' });
}

function bash(command) {
  return runHook({ tool_name: 'Bash', tool_input: { command } });
}

const BLOCKED = [
  ['compose-down-volumes', '/Users/colin/ThreeLANS/bin/compose down -v'],
  ['compose-down-volumes', 'docker compose down --volumes --remove-orphans'],
  ['compose-down-volumes', 'bin/compose down -tv 5'],
  ['docker-prune', 'docker system prune -af'],
  ['docker-prune', 'docker volume rm three_lans_system_selection_tts_cache'],
  ['docker-prune', 'docker image prune -a -f'],
  ['remove-protected-data', 'rm -rf /Users/colin/ThreeLANS/releases/brief-e5cbb84'],
  ['remove-protected-data', 'rm /Users/colin/ThreeLANS/textbook_sources/daily-briefs/2026-12-15.json'],
  ['remove-protected-data', 'find /Users/colin/ThreeLANS/backups -name "*.tlans" -delete'],
  ['print-env-file', 'cat /Users/colin/ThreeLANS/app/.env'],
  ['print-env-file', "grep DEEPSEEK .env"],
  ['print-env-file', 'set -a; source /Users/colin/ThreeLANS/app/.env'],
  ['print-env-file', '. ./.env'],
  ['print-env-file', 'diff .env.example .env'],
  ['print-container-env', 'docker inspect three_lans_system-viewer-1'],
  ['print-container-env', '/Users/colin/ThreeLANS/bin/compose exec viewer printenv'],
  ['compose-config', '/Users/colin/ThreeLANS/bin/compose config'],
  ['git-rewrite-remote', 'git push --force origin main'],
  ['git-rewrite-remote', 'git push -f origin main'],
  ['git-rewrite-remote', 'git push origin +main'],
  ['git-rewrite-remote', 'git push origin --delete old-branch'],
  ['git-skip-checks', 'git push --no-verify origin main'],
  ['git-skip-checks', 'git -c core.hooksPath=/dev/null push origin main'],
  ['git-skip-checks', 'git config --unset core.hooksPath'],
  ['git-discard-work', 'git reset --hard origin/main'],
  ['git-discard-work', 'git checkout -- .'],
  ['git-discard-work', 'git checkout .'],
  ['git-discard-work', 'git restore app/routes/brief.tsx'],
  ['git-discard-work', 'git clean -fdq -- services'],
  ['git-discard-work', 'git stash drop'],
  ['git-discard-work', 'git -C /Users/colin/ThreeLANS/source-repository reset --hard'],
  ['raw-compose-on-x86', "ssh ts_x86_mac 'cd /Users/colin/ThreeLANS/app && DOCKER_CONTEXT=colima docker compose ps'"],
];

const ALLOWED = [
  '/Users/colin/ThreeLANS/bin/compose up -d --no-build --no-deps viewer',
  '/Users/colin/ThreeLANS/bin/compose ps',
  '/Users/colin/ThreeLANS/bin/compose config --quiet',
  'node scripts/brief/generateDailyBrief.js --dry-run --env-file /Users/colin/ThreeLANS/app/.env > "$OUT"',
  'cmp -s /Users/colin/ThreeLANS/app/.env /tmp/pre.env && echo same',
  "grep -c '^DEEPSEEK_API_KEY=' /Users/colin/ThreeLANS/app/.env",
  'cat .env.example',
  'ls -la .env',
  "docker inspect --format '{{.Config.Image}}' three_lans_system-viewer-1",
  'diff /Users/colin/ThreeLANS/app/docker-compose.yml docker-compose.yml',
  'git push -q origin main',
  'git push -u origin main',
  'git restore --staged CLAUDE.md',
  'git checkout -b experiment',
  'git stash && git stash pop',
  'git reset -q',
  'git config core.hooksPath',
  'git config core.hooksPath .githooks',
  'rm -f /tmp/brief/commit-msg.txt',
  'npm run test:e2e -- --update-snapshots=all',
  'docker tag three_lans_system-viewer:latest three_lans_system-viewer:rollback-e5cbb84',
  "ssh ts_x86_mac 'cd /Users/colin/ThreeLANS/source-repository && git status --short && npm test'",
  'grep -v down notes.txt',
];

for (const [rule, command] of BLOCKED) {
  test(`blocks ${rule}: ${command}`, () => {
    const result = bash(command);
    assert.equal(result.status, 2, `expected a block, got ${result.status}`);
    assert.match(result.stderr, new RegExp(`- ${rule}:`));
    assert.match(result.stderr, /ask the user/);
  });
}

for (const command of ALLOWED) {
  test(`allows: ${command}`, () => {
    const result = bash(command);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
  });
}

test('reads the body of an ssh heredoc script', () => {
  const command = [
    "ssh ts_x86_mac 'bash -s' <<'EOF'",
    'cd /Users/colin/ThreeLANS/source-repository',
    'git log --oneline -1',
    '/Users/colin/ThreeLANS/bin/compose down -v',
    'EOF',
  ].join('\n');
  const result = bash(command);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /compose-down-volumes/);
});

test('ignores other tools and unreadable input', () => {
  assert.equal(runHook({ tool_name: 'Read', tool_input: { file_path: '.env' } }).status, 0);
  assert.equal(runHook('not json').status, 0);
  assert.equal(runHook({ tool_name: 'Bash', tool_input: {} }).status, 0);
});
