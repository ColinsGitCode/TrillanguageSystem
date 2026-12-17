#!/usr/bin/env node
'use strict';

// Claude Code PreToolUse hook for the Bash tool (registered in .claude/settings.json).
//
// It refuses the few shell commands this project cannot take back: deleting the data
// volumes or the images kept for rollback, deleting private content, backups or the live
// database, throwing away uncommitted work, rewriting the remote history, skipping the
// pre-push test gate, operating the X86-MAC stack outside bin/compose, and printing
// secrets. Everything else is left to the model and auto mode.
//
// It reads the whole command text, including the body of an `ssh host 'bash -s' <<EOF`
// script, because that is how X86-MAC is operated. It does not see inside a script that
// is run by path, so it guards against mistakes; it is not a security boundary.
//
// Exit 2 blocks the call and shows stderr to Claude. Any other outcome lets it run.

const DISPLAY_COMMANDS = new Set([
  'cat', 'less', 'more', 'head', 'tail', 'bat', 'nl', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack',
  'sed', 'awk', 'cut', 'sort', 'uniq', 'strings', 'xxd', 'hexdump', 'od', 'base64', 'vi', 'vim',
  'nvim', 'nano', 'emacs', 'code', 'open', 'pbcopy', 'source', 'diff', 'jq',
]);

const ENV_FILE = /(^|\/)\.env$/;
const PROTECTED_PATH = /ThreeLANS\/(app|releases|backups|textbook_sources|logs|bin)(\/|$)|textbook_sources|daily-briefs|trilingual_records|\.db(-wal|-shm)?$|(^|\/)records(\/|$)/;
const COMPOSE_READONLY_CONFIG = new Set(['--quiet', '-q', '--services', '--volumes', '--images', '--profiles', '--networks']);

function segmentsOf(command) {
  return command
    .split(/\r?\n|&&|\|\||;|\|(?!&)|\s&\s/)
    .map((text) => text.trim())
    .filter(Boolean);
}

function tokensOf(segment) {
  return segment.split(/[\s'"`()]+/).filter(Boolean);
}

// Returns the git subcommand and its arguments, skipping git's own global options.
function gitCommand(tokens) {
  const start = tokens.indexOf('git');
  if (start === -1) return null;
  let index = start + 1;
  const global = [];
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const option = tokens[index];
    global.push(option);
    index += option === '-C' || option === '-c' ? 2 : 1;
    if (option === '-c') global.push(tokens[index - 1]);
  }
  return { sub: tokens[index], args: tokens.slice(index + 1), global };
}

// Index of the token that runs Compose (`docker compose`, `docker-compose`, `bin/compose`), or -1.
function composeIndex(tokens) {
  return tokens.findIndex((token, index) => token === 'docker-compose'
    || /(^|\/)bin\/compose$/.test(token)
    || (token === 'compose' && /(^|\/)docker$/.test(tokens[index - 1] || '')));
}

function composeArgs(tokens) {
  const index = composeIndex(tokens);
  return index === -1 ? null : tokens.slice(index + 1);
}

function hasShortFlag(args, letter) {
  return args.some((arg) => /^-[a-zA-Z]+$/.test(arg) && arg.includes(letter));
}

const SEGMENT_RULES = [
  {
    id: 'compose-down-volumes',
    reason: 'Deletes the named volumes that hold SQLite, card records and caches.',
    test: (segment, tokens) => {
      const args = composeArgs(tokens);
      if (!args || !args.includes('down')) return false;
      const after = args.slice(args.indexOf('down') + 1);
      return after.includes('--volumes') || hasShortFlag(after, 'v');
    },
  },
  {
    id: 'docker-prune',
    reason: 'Deletes data volumes, or the tagged images kept for rollback.',
    test: (segment) => /\bdocker\s+(system\s+prune|volume\s+(prune|rm|remove)\b|image\s+prune\b.*(\s-a\b|\s--all\b)|rmi\b.*rollback)/.test(segment),
  },
  {
    id: 'remove-protected-data',
    reason: 'Deletes private content, backups, release evidence or a database. Move it aside, and ask the user before deleting.',
    test: (segment, tokens) => (tokens[0] === 'rm' || tokens.includes('rm') || tokens.includes('-delete'))
      && tokens.some((token) => PROTECTED_PATH.test(token)),
  },
  {
    id: 'print-env-file',
    reason: 'Prints or edits a .env file, which holds the DeepSeek key and other secrets. Compare it with cmp or shasum, or pass it with --env-file.',
    test: (segment, tokens) => {
      if (!tokens.some((token) => ENV_FILE.test(token))) return false;
      if (/^\.\s/.test(segment)) return true;
      const display = tokens.filter((token) => DISPLAY_COMMANDS.has(token));
      if (!display.length) return false;
      const quietGrep = display.every((token) => /grep$/.test(token))
        && tokens.some((token) => /^-[a-zA-Z]*[qclL][a-zA-Z]*$/.test(token) || ['--quiet', '--count', '--files-with-matches'].includes(token));
      return !quietGrep;
    },
  },
  {
    id: 'print-container-env',
    reason: 'Prints the container environment, including the DeepSeek key. Ask for specific fields with --format.',
    test: (segment, tokens) => (/\bdocker\b/.test(segment) && tokens.includes('inspect')
        && !tokens.some((token) => token === '-f' || token.startsWith('--format')))
      || (tokens.includes('exec') && (tokens.includes('env') || tokens.includes('printenv'))),
  },
  {
    id: 'compose-config',
    reason: 'Prints the Compose file with the .env values filled in. Validate with `config --quiet`.',
    test: (segment, tokens) => {
      const args = composeArgs(tokens);
      return Boolean(args && args.includes('config') && !args.some((token) => COMPOSE_READONLY_CONFIG.has(token)));
    },
  },
  {
    id: 'git-rewrite-remote',
    reason: 'Rewrites or deletes history on the remote.',
    test: (segment, tokens) => {
      const git = gitCommand(tokens);
      if (!git || git.sub !== 'push') return false;
      return git.args.some((arg) => /^--(force|force-with-lease|force-if-includes|mirror|delete)\b/.test(arg)
        || /^\+/.test(arg) || /^:/.test(arg))
        || hasShortFlag(git.args, 'f') || hasShortFlag(git.args, 'd');
    },
  },
  {
    id: 'git-skip-checks',
    reason: 'Skips the pre-push test gate. Fix the failing tests, or ask the user.',
    test: (segment, tokens) => {
      const git = gitCommand(tokens);
      if (!git) return false;
      if (git.global.some((option) => /^core\.hooksPath=/.test(option))) return true;
      if (git.sub === 'push' && git.args.includes('--no-verify')) return true;
      if (git.sub !== 'config' || !git.args.includes('core.hooksPath')) return false;
      if (git.args.some((arg) => ['--unset', '--unset-all', '--remove-section'].includes(arg))) return true;
      const value = git.args[git.args.indexOf('core.hooksPath') + 1];
      return value !== undefined && value !== '.githooks';
    },
  },
  {
    id: 'git-discard-work',
    reason: 'Throws away uncommitted work, which git cannot bring back.',
    test: (segment, tokens) => {
      const git = gitCommand(tokens);
      if (!git) return false;
      const { sub, args } = git;
      if (sub === 'reset') return args.includes('--hard');
      if (sub === 'checkout') return args.includes('--') || args.includes('.') || args.includes('-f') || args.includes('--force');
      if (sub === 'restore') return !args.includes('--staged') || args.includes('--worktree') || hasShortFlag(args, 'W');
      if (sub === 'clean') return args.includes('--force') || hasShortFlag(args, 'f');
      if (sub === 'stash') return args[0] === 'drop' || args[0] === 'clear';
      return false;
    },
  },
];

const X86_SSH = /\bssh\b[^\n]*\bts_x86_mac\b/;

function findViolations(command) {
  const violations = [];
  const segments = segmentsOf(command);
  for (const segment of segments) {
    const tokens = tokensOf(segment);
    for (const rule of SEGMENT_RULES) {
      if (rule.test(segment, tokens)) violations.push({ id: rule.id, reason: rule.reason, segment });
    }
  }
  if (X86_SSH.test(command)) {
    const raw = segments.find((segment) => {
      const tokens = tokensOf(segment);
      const index = composeIndex(tokens);
      return index !== -1 && !/(^|\/)bin\/compose$/.test(tokens[index]);
    });
    if (raw) {
      violations.push({
        id: 'raw-compose-on-x86',
        reason: 'On X86-MAC the stack is operated only through /Users/colin/ThreeLANS/bin/compose, which binds the runtime directory and the colima context.',
        segment: raw,
      });
    }
  }
  return violations;
}

function main(input) {
  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    return 0;
  }
  const command = payload?.tool_input?.command;
  if (payload?.tool_name !== 'Bash' || typeof command !== 'string') return 0;
  const violations = findViolations(command);
  if (!violations.length) return 0;
  const lines = ['Blocked by the project command guard (.claude/hooks/guard-bash.js):'];
  for (const { id, reason, segment } of violations) {
    lines.push(`- ${id}: ${reason}`, `  in: ${segment.slice(0, 160)}`);
  }
  lines.push('This is a hard project rule. If the step is really needed, stop and ask the user to run it themselves.');
  process.stderr.write(`${lines.join('\n')}\n`);
  return 2;
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => { process.exitCode = main(input); });
