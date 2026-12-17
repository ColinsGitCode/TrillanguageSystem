# CLAUDE.md

Three LANS Cards Factory is a single-owner Express + React Router application. It generates Markdown-first trilingual (English, Japanese, Chinese), Japanese grammar and scenario-expression learning cards with DeepSeek, and adds review, textbook, handbook, sentence-practice and daily-brief features around them. English audio uses Kokoro; Japanese audio uses VOICEVOX; Chinese text has no audio.

`Docs/Architecture/Current_Architecture.md` holds the architecture, every route, service and table, and the domain rules. Read the section for an area before changing it: many of its rules (what must stay read-only, what may call DeepSeek, which module owns what) cannot be seen from the code alone. `Docs/README.md` indexes the other documents. This file and the architecture document are authoritative; when another document disagrees with them or with the code, fix that document.

## Where it runs

The project runs and is developed on **X86-MAC** (SSH alias `ts_x86_mac`). Users reach https://x86-mac.tailc3818f.ts.net/, which Tailscale Serve forwards to the viewer on 127.0.0.1:3010. Any other clone, such as a laptop mirror, has no `.env`, dependencies or containers. It is only a Git copy, so tests and deploys run on X86-MAC.

- `/Users/colin/ThreeLANS/source-repository`: the Git workspace for development, tests, commits and deploys. It pushes to GitHub with a deploy key (SSH alias `github.com-colin`). It has no `.env`, on purpose.
- `/Users/colin/ThreeLANS/app`: the runtime directory. It holds the live `.env` (mode 0600, with the DeepSeek key) and the Compose file the containers use. It is not a Git checkout.
- `/Users/colin/ThreeLANS/bin/compose`: the way to operate the running stack. It binds Compose project `three_lans_system` to the runtime directory and Docker context `colima`; a raw `docker compose` would read the wrong directory.
- `/Users/colin/ThreeLANS/releases/`: deploy records, SQLite backups and rollback scripts.
- `/Users/colin/ThreeLANS/textbook_sources/`: private textbooks, handbook lessons and daily briefs. They never go into Git, an image or a test.

Two LaunchAgents run on X86-MAC:

- **`com.threelans.core-backup.daily`** runs at 04:15 Asia/Tokyo. It makes an encrypted off-host backup of the core data to Google Drive.
  - It runs a pinned copy of `scripts/backup/` in `/Users/colin/ThreeLANS/backups/google-drive/tools`, last synced on 2026-12-05 at 208d5fd. A change to `scripts/backup/` does nothing until it is installed there: keep the previous copy, install the changed files with mode 0600, and verify one manual `upload.js run --origin manual` under a launchd-like environment (`env -i` with only PATH and TZ).
  - The decryption key stays offline with the owner and must never be copied to X86-MAC or Drive.
  - Details: `Docs/Operations/Google_Drive_Core_Backup_Runbook.md`.
- **`com.colin.threelans.daily-brief`** runs at 07:50 Asia/Tokyo. It runs `scripts/brief/generateDailyBrief.js` straight from `source-repository`, so a pushed change to the generator or a module it loads takes effect the next morning. Dry-run it after such a change. Details: `Docs/Operations/Daily_Brief_Runbook.md`.

## Commands

    npm start                        # production server (server.mjs)
    npm run typecheck:react
    npm run lint
    npm test                         # unit
    npm run test:integration
    npm run test:architecture        # build, ownership, frontend budgets, page CSP
    npm run smoke
    npm run test:e2e
    npm run test:acceptance          # all gates above plus Playwright visual
    npm run test:textbooks:acceptance
    npm run test:public-sandbox      # sandbox isolation, quota, reset and cleanup
    npm run deploy:viewer            # see Deploying

Node is 22 (`.nvmrc`, `engines`), matching the `node:22.22-alpine` image. Which suites a change needs depends on what it touches:

- UI: e2e and the visual tests.
- Routes, bundles or page policy: `test:architecture`.
- Workspace or gateway code: `test:public-sandbox`.

These checks run on their own:

- **pre-commit** (`.githooks`, set up by `npm install`): lint and the React typecheck, about 15 seconds.
- **pre-push**: the unit and integration suites, under a minute on X86-MAC. A failure cancels the push.
- **Before every Bash call**: `.claude/hooks/guard-bash.js` refuses the commands this project cannot take back. These are:
  - deleting data volumes, rollback images, private content, backups or a database;
  - discarding uncommitted work;
  - force-pushing, or skipping pre-push;
  - running raw `docker compose` on X86-MAC;
  - printing secrets.

  `.claude/settings.json` also denies reading `.env` and editing the guard, the settings and `.githooks`. When a needed step is refused, ask the owner to run it.

## Deploying

From `source-repository` on X86-MAC, run `THREE_LANS_RUNTIME_DIR=/Users/colin/ThreeLANS/app npm run deploy:viewer`.

- It refuses unless the viewer is running and the runtime Compose file matches the checkout. Sync Compose changes deliberately.
- It backs up and checks SQLite, tags a rollback image, rebuilds and restarts only the viewer, then verifies the new build.
- If a check fails, it names `rollback-viewer.sh` in `releases/deploy-*/`.

After a deploy, check the live site with GET requests only. Details: "Traceable Viewer Deployment" in the architecture document.

## Rules

Each rule says why, so that edge cases can be judged.

- Retired products stay retired. Their code, routes, schema, tests and snapshots must not come back, and their routes must keep returning 404. The owner approved the retirement, and the tests check the 404s. The list is under "Product boundary" in the architecture document. Learning Assistance 2.0 and Knowledge Graph 2.0 are new designs, not restorations.
- Change the schema only together with a migration. In the same commit, update `database/schema.sql`, add the next numbered file in `database/migrations/`, and add its `MIGRATION_POSTCONDITIONS` entry. Existing databases change only through migrations, and the runner verifies them.
- Keep private content (textbooks, handbook lessons, briefs, real cards) and secrets (`.env`, keys) out of Git, images, tests and logs. Tests use synthetic fixtures.
- Inspect every image before updating a visual baseline. The 0.5% threshold lets small regressions pass, and a blind refresh would hide them.
- Do not add an exception to `config/module-boundaries.json` to make a change pass; move the shared code instead. The exception lists record debt that may only shrink.
- Classify errors by their structured `code` and `status`, never by message text, which can change without notice. This applies to provider, SQLite and textbook contract errors alike.
- Feature switch defaults live in `lib/serverConfig.js`, and they match production. `LOCAL_GLOSSARY_LLM_ENABLED` and `NURSERY_HANDBOOK_ENABLED` keep theirs in their own services.
  - Parse every switch with `lib/envFlag.js`.
  - Compose passes each switch as `${NAME:-}`, so the runtime `.env` holds only real overrides.
- Owner-only features must refuse in a sandbox, and an anonymous request must never reach the owner viewer or owner data. The public sandbox depends on this isolation.
- Log backend code through `lib/logger.js`, so that `LOG_LEVEL` and `LOG_SILENT` apply.
- Work directly on `main`, with scoped commit messages such as `fix(pronunciation): ...`.
