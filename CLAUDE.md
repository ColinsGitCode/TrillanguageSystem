# CLAUDE.md

## Project

Three LANS Cards Factory is a local Express + React Router application for generating Markdown-first trilingual, Japanese grammar and scenario-expression learning cards with DeepSeek. English audio uses Kokoro; Japanese audio uses VOICEVOX; Chinese explanation text has no TTS.

This file is the authoritative index of the current architecture and its rules. Supporting documents are indexed in `Docs/README.md`; feature detail lives there. When a document disagrees with this file or the code, this file and the code win and the document must be fixed.

## Product boundary

Current runtime capabilities:

- card generation for `trilingual`, `grammar_ja` and `scenario_phrase`, with OCR input;
- DB-backed generation queue with retry, recovery and audit events;
- folder/card browsing, history, deletion, highlights and reading notes;
- CardModal with CONTENT and INTEL and one shared English/Japanese selection toolbar: read-aloud (conservative language confirmation, three speeds, retry, exclusive playback, isolated ephemeral cache), read-only layered Chinese gloss, manual local glossary entries, and explicit human-confirmed DeepSeek proposals;
- generation observability and infrastructure health;
- Learning Assistance 2.0 at `/learn*`: plan, daily queue, resumable review, idempotent rating, Study Item view models, learning history and outcome metrics;
- Textbook Courses (TC-P4) at `/textbooks`: Git-external draft Manifest import, search, controlled official Track audio, persisted highlights, human verification, explicit publish to `textbook_track` projections, per-expression English/Japanese TTS, `textbook_en/ja` Study Items, learning plan scope v2, selection card derivation, documented backup/recovery;
- `/dictionary` local glossary management and `/knowledge` Knowledge Graph 2.0 (unavailable unless `KG_ENABLED`);
- 练一句 sentence practice at `/practice`;
- 保育园日语 handbook at `/handbook/nursery` and its lesson card reader at `/lesson-card/:slug/:id`;
- 每日时政 daily brief at `/brief`: a private NHK/BBC bilingual political brief generated each morning, with local glossary lookup, read-aloud and card saving;
- manual tags, card engagement events, the onboarding checklist and the Activity Center;
- encrypted daily off-host backup of core data to Google Drive, with offline restore.

Retired on 2026-07-13: Mission Control; Knowledge Hub and Knowledge OPS; the knowledge analysis, taxonomy, synonym, grammar-link, issue-audit and relation domains; the legacy SRS, review, daily goal, difficulty, engagement-streak and learning-plan features; the card KNOWLEDGE tab, SRS footer and embed mode. Their code, routes, schema, tests and visual snapshots must not be restored. Learning Assistance 2.0 and Knowledge Graph 2.0 are new designs, not restorations.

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
    npm run test:public-sandbox
    npm run deploy:viewer            # see Traceable Viewer Deployment

Node is 22 (`.nvmrc`, `engines`), matching the `node:22.22-alpine` image. `npm install` points `core.hooksPath` at `.githooks`: pre-commit runs lint and the React typecheck (about 15 seconds; `git commit --no-verify` skips it once), and pre-push runs the unit and integration suites (about 40 seconds on X86-MAC) and cancels the push if either fails.

`.claude/settings.json` runs `.claude/hooks/guard-bash.js` before every Bash call Claude makes. It refuses the commands this project cannot take back: deleting data volumes, rollback images, private content, backups or a database; discarding uncommitted work; force-pushing or skipping the pre-push gate; raw `docker compose` on X86-MAC; printing `.env` or container secrets. The settings also deny reading `.env` and editing the guard, the settings and `.githooks`. When a needed step is refused, ask the owner to run it.

The Compose project name is `three_lans_system`; the viewer listens on 127.0.0.1:3010 of the host that runs it. On X86-MAC, operate the running stack only through `/Users/colin/ThreeLANS/bin/compose`, never raw `docker compose`.

## Host and workspace

Since 2026-10-30 the project runs and is developed on **X86-MAC** (SSH alias `ts_x86_mac`); the earlier workstation deployment was retired after a verified migration. The user-visible app is https://x86-mac.tailc3818f.ts.net/, served by Tailscale Serve from loopback port 3010. A clone on any other machine has no `.env`, dependencies or containers; it is only a Git copy.

- `/Users/colin/ThreeLANS/source-repository`: the Git workspace for development, tests and commits. It pushes to GitHub with a repository deploy key (SSH alias `github.com-colin`). It has no `.env`; a stale copy with retired Gemini keys was deleted on 2026-11-28 after the unit and integration suites passed without it. `npm run deploy:viewer` refuses to run there unless `THREE_LANS_RUNTIME_DIR` points at the runtime directory.
- `/Users/colin/ThreeLANS/app`: the runtime directory. It holds the live `.env` (mode 0600) and the Compose file the running containers use; it is not a Git checkout.
- `/Users/colin/ThreeLANS/bin/compose`: Compose bound to the runtime directory and Docker context `colima`. Never run `down -v` or a global Docker prune. Release evidence, SQLite backups and rollback image tags live under `/Users/colin/ThreeLANS/releases/`.
- `/Users/colin/ThreeLANS/textbook_sources/`: private textbook and handbook content (including the nursery lesson library). It never enters Git or an image.
- Daily off-host backup: LaunchAgent `com.threelans.core-backup.daily` runs at 04:15 Asia/Tokyo from `/Users/colin/ThreeLANS/backups/google-drive/tools`, a pinned copy of `scripts/backup/`, last synced on 2026-12-05 at 208d5fd. It does not follow the checkout: after changing `scripts/backup/`, keep the previous copy, install the changed files with mode 0600, and verify with one manual `upload.js run --origin manual` under a launchd-like minimal environment (`env -i` with PATH and TZ only). Archives are encrypted on the host with only the public key; the private key stays offline with the owner and must never be copied to X86-MAC or Drive. Card audio, model caches and `.env` are excluded. Contents, deadlines, retention (30 days, at least three kept, trash only) and restore: `Docs/Operations/Google_Drive_Core_Backup_Runbook.md`.
- Daily brief: LaunchAgent `com.colin.threelans.daily-brief` runs at 07:50 Asia/Tokyo through `/Users/colin/ThreeLANS/bin/run-daily-brief.sh`, which runs `scripts/brief/generateDailyBrief.js` straight from `source-repository` with the runtime `.env` and writes `textbook_sources/daily-briefs/<date>.json`. Unlike the backup it is not a pinned copy: a pushed change to the generator or the modules it loads takes effect at the next run, so dry-run it after changing them. Schedule, manual runs, withdrawal and troubleshooting: `Docs/Operations/Daily_Brief_Runbook.md`.

## Runtime architecture

    Browser
      -> React Router v8 root route
      -> app/features/*
      -> /api/*

    server.mjs composition root
      -> React Router SSR + hashed client assets
      -> Express route adapters (incl. server-rendered /handbook/nursery pages)
      -> generation/llm/ocr/observability/storage services
      -> SQLite + records filesystem
      -> one in-process generation worker

The frontend is React Router v8 + TypeScript at `/`; `/api/*` remains Express in the same `server.mjs` process. The former `/__rr-poc` route and the legacy browser ESM frontend are retired and return 404. The production viewer is an immutable image; do not restore source or node_modules bind mounts.

`server.js` is not a second production entry. It is the CommonJS API-only bootstrap used by `tests/integration/_harness.js`; both entrypoints delegate Express construction and startup to `lib/httpRuntime`, while only `server.mjs` mounts React Router and runs in Compose.

Frontend feature styles belong to their route modules, not `app/root.tsx`; the root may load only shared tokens, page-header, dialog and page-state styles. The full CardModal is a deferred interaction module reached through `DeferredCardModal`, so Cards Factory and the review session must not eagerly import its JS or CSS. CardModal's generation info, selection knowledge, selection read-aloud, local-glossary panels and reading aids are separate deferred chunks and must not be folded back into the main modal bundle. `npm run test:architecture` includes `check:frontend-budget`, which enforces global CSS, per-route initial assets and deferred chunk budgets in `config/frontend-asset-budgets.json`.

**Card Reader v3** is at CR-P2 visible Canary. `services/cardReader/` owns the server-side Unified/Remark parser, the bounded v2/v3 comparator and the allowlisted CardDocument projection. Shadow and Canary reads must stay SQLite-write-free. `CARD_READER_V3_CANARY_ENABLED` plus `CARD_READER_V3_CANARY_GENERATION_IDS` may expose v3 only for server-validated `trilingual` generations whose parity passes and diagnostics are empty; every other card and every fetch/render failure must immediately use v2. `CardReaderV3` renders only controlled React nodes, and no frontend module may import Unified/Remark/Rehype. CR-P2 does not authorize full trilingual rollout, grammar/scenario migration, historical Ruby migration, legacy-reader removal or analyzer proposal acceptance.

**UI performance telemetry** is a privacy-safe operational signal, not an analytics or content pipeline. `routes/uiPerformance.js` and `services/observability/uiPerformanceService.js` may record only the fixed metrics and route buckets in `config/ui-performance-budgets.json`; never query strings, card or textbook content, selected text, user input, workspace ids, cookies or identity. An unauthenticated telemetry request at the public gateway must not allocate a sandbox.

**Activity Center** is a read-only projection, not a domain store. `routes/activity.js` and `services/activity/activityService.js` aggregate persisted generation jobs, textbook operations, the active learning session and KG source-sync jobs. The browser's typed shell event and `sessionStorage` copy are optimistic hints only and must never replace or mutate server state. One degraded source must not hide the others, and public summaries must not expose raw payloads, internal paths or provider errors.

## Workspaces and public sandbox

Public SaaS readiness adds no account, tenant, role or billing UI. `lib/workspaceAccess.js` owns the process-level `owner` / `sandbox` boundary and `routes/runtime.js` exposes the sanitized public descriptor. Owner-only features (sentence practice, the nursery handbook, selection-TTS prewarm) must refuse in a sandbox. Never bypass these checks or mount the owner's persistent volumes into an anonymous sandbox.

- A public owner workspace must be protected by a real gateway, VPN or reverse proxy.
- `sandbox-gateway.mjs` is the only anonymous public entrypoint. It maps one signed HttpOnly cookie to one dedicated viewer child process and one isolated storage root (SQLite, records, textbook source/work files, selection-TTS cache) under a dedicated instance id.
- `docker-compose.public.yml` must never mount owner SQLite, records, textbook media or caches; `docker-compose.yml` remains the owner deployment.
- Sandboxes are seeded only with synthetic cards; they expire, reset and shut down by deleting their child process and storage directory.
- Sandbox writes are fail-closed. High-cost generation, OCR and TTS are off by default; when enabled, `SandboxQuotaService` enforces per-session request and storage quotas before domain routes, behind a second gate.
- Capacity exhaustion and child startup failure fail closed with the recoverable gateway error contract. Never route an anonymous request to the owner viewer or another sandbox.
- `npm run test:public-sandbox` is the two-session isolation, quota, reset and cleanup gate. Operations: `Docs/Operations/Public_SaaS_Workspace_Runbook.md`.

## Routes

- `routes/generate.js`: `POST /api/generate`.
- `routes/generationJobs.js`: `/api/generation-jobs` list, summary, detail, events, retry, cancel, clear, recording preflight, and the write-free `GET /api/generation-jobs/duplicates` the composer calls while the user types.
- `routes/files.js`: folders, folder file lists, file reads, record lookup and deletion by file.
- `routes/history.js`: history, statistics, search, recent, record detail.
- `routes/misc.js`: delete record by id.
- `routes/health.js`: `/api/health`. `routes/runtime.js`: sanitized workspace and build descriptor at `/api/runtime`.
- `routes/activity.js`: read-only Activity Center at `/api/activity`.
- `routes/uiPerformance.js`: bounded, content-free samples at `POST /api/ui-performance`.
- `routes/ocr.js`: `/api/ocr`.
- `routes/selectionTts.js`: `GET/POST /api/tts/selection` config and immediate binary synthesis; `POST /api/tts/selection/prewarm` 202 cache warm-up.
- `routes/localGlossary.js`: read-only layered gloss lookup, manual glossary CRUD/restore, imported catalog statistics, proposal accept/reject, contextual explain, DIC-R2 feedback and its read-only stats.
- `routes/cardReader.js`: CR-P1 shadow report and CR-P2 CardDocument Canary by generation id.
- `routes/learning.js`: `/api/learning` plan, queue, session, review, Study Item and read-only history/metrics.
- `routes/textbooks.js`: `/api/textbooks` import, reads, verification, publish, highlights, derivation jobs, official audio and per-expression TTS content (on by default; `TEXTBOOK_FEATURE_ENABLED=false` disables).
- `routes/languageMetadata.js`: `/api/language-metadata` inspection, adjudication and job compensation; 404 when `LANGUAGE_METADATA_ENABLED` is off.
- `routes/annotations.js`: `/api/annotations` CRUD for `card_annotations` highlights and notes.
- `routes/cardEngagement.js`: `POST /api/card-engagement/events` idempotent open/query events, per-card stats, today's summary. Event metadata keeps only an allowlist of flags, counts and short labels; other fields are dropped.
- `routes/kg.js`: `/api/kg` search, lookup submission, points, surfaces, Evidence, resolution cases; unavailable when `KG_ENABLED` is off.
- `routes/manualTags.js`: `/api/manual-tags` tag CRUD/archive, assignment replacement, tagged-target listing. Creating the name of an archived tag restores that tag; replacing a target's tags leaves archived-tag rows alone; deleting a card removes its assignments.
- `routes/onboarding.js`: read-only first-run checklist at `GET /api/onboarding`.
- `routes/pronunciation.js`: Japanese reading overlay and human reading corrections. `routes/pronunciationTelemetry.js`: allowlisted in-memory UI counters and their snapshot.
- `routes/sentencePractice.js`: `/api/sentence-practice`, owner workspace only.
- `routes/nurseryHandbook.js`: server-rendered `/handbook/nursery` pages, lesson audio, and the 还想练 marks at `/handbook/nursery/saved`; owner workspace only; `NURSERY_HANDBOOK_ENABLED=false` disables it.
- `routes/dailyBrief.js`: read-only `/api/briefs` endpoints serving private NHK & BBC bilingual daily political briefs from `DAILY_BRIEF_ROOT` (or `<TEXTBOOK_SOURCE_ROOT>/daily-briefs`); owner workspace only; `DAILY_BRIEF_ENABLED=false` disables it.
- `routes/testReset.js`: E2E-only reset.

Routes under `/api/dashboard`, `/api/knowledge` and `/api/srs` do not exist and must return 404.

## Services

One directory per domain; files inside are the source of truth for names.

    services/
      application/        card generation use cases and ports (executeCardGeneration, executeGenerationJob, admission, deleteCard) and the cardLibrary the routes serve
      generation/         prompts, post-processing, quality and headword checks, card generation service, generation job service
      cardFormat/         card Markdown parsing and HTML/ruby/audio-task rendering, shared by generation and readers
      japaneseText/       Kuromoji/Kuroshiro analyzer: Japanese tokens and ruby
      tts/                Kokoro/VOICEVOX synthesis and the shared priority coordinator
      llm/                deepseekService, localLlmService (optional OCR/dev adapter), structured LLM errors
      ocr/                tesseract OCR
      storage/            databaseService, fileManager, SQLITE_BUSY retry, repositoryBinding; db/ holds every SQL repository and migrationRunner
      observability/      health checks, observability metrics, UI performance
      activity/           Activity Center projection
      annotations/        card_annotations domain, migration plan and observation
      cardReader/         Card Reader v3 parser, comparator, CardDocument
      cardEngagement/     engagement events and the planning-signal reader
      dataPreparation/    card tagging rules
      learning/           Learning Assistance 2.0 application, domain, planning, scheduling (ts-fsrs), time
      kg/                 Knowledge Graph 2.0 application, domain, storage, source sync
      textbooks/          Manifest contract/validator, import, media, workflow, operations, highlights, TTS
      pronunciation/      reading overlay, document revision and correction rules (application/), ruby parser, dictionaries, telemetry
      selectionTts/       selection TTS service and its ephemeral cache
      localGlossary/      layered gloss lookup, glossary, imported dictionaries, evaluation
      languageMetadata/   JLM proposals, extraction, corrections
      dailyBrief/         daily brief file reading, validation, search and furigana enrichment
      manualTags/  onboarding/  practice/  handbooks/  sandbox/  fixtures/

**Data access.** `databaseService` keeps only the shared connection and busy retry, schema initialization and the core card store (generations, card tags, statistics). A feature binds its own `services/storage/db` modules, usually with `bindRepository` from `services/storage/repositoryBinding.js` (reads as they are, writes inside the busy retry), and does not add wrappers to `databaseService`. A domain that only looks up another domain's row reads that SQL module instead of importing the other domain. Routes do not call `databaseService` methods: they go through domain services or `services/application/cardLibrary.js`, and use the connection only to compose services and in the E2E-only test reset.

Do not create a second copy of backend services inside the React app. React server code must call backend capabilities through explicit server-only adapters or HTTP contracts.

## Generation flow

    user input or OCR
      -> POST /api/generation-jobs
      -> SQLite persistent queue + atomic claim
      -> in-process generation worker
      -> executeGenerationJob adapter
      -> executeCardGeneration use case
      -> promptEngine -> deepseekService
      -> content post-processing and validation
      -> Markdown/HTML rendering -> TTS -> fileManager -> databaseService

`routes/generate.js` is a thin HTTP adapter. Both that route and the worker call the same `executeCardGeneration` use case; the former HTTP self-request bridge and worker bypass header are retired.

## LLM and TTS

- DeepSeek is the only active card-generation provider. `DEEPSEEK_MODEL` defaults to `deepseek-flash`; `deepseek-v4-flash` is a compatibility alias and `deepseek-v4-pro` is supported. Unknown model names fail explicitly. Legacy provider names normalize to `deepseek`. DeepSeek health only verifies the model is in the provider catalog.
- `localLlmService` is only an optional OpenAI-compatible OCR/development adapter.
- English TTS: Kokoro, MP3. The `tts-en` container uses `TTS_EN_THREADS` (default 3) for `OMP_NUM_THREADS`/`MKL_NUM_THREADS`; do not raise it on the 4-core X86-MAC (measurements: `Docs/Architecture/TTS_Model_Selection.md`).
- Japanese TTS: VOICEVOX, WAV. Style-Bert-VITS2 is archived behind an opt-in Compose profile.
- Provider errors use structured `Error.code`, `Error.status` and `Error.payload`. Do not classify errors by matching message text; the same holds for SQLite errors (for example `SQLITE_CONSTRAINT_UNIQUE`) and textbook contract errors (`contractErrorCode` in `manifestContract.mjs`).

**Selection TTS** (`Docs/Features/Selection_TTS_Product_and_Technical_Design.md`) is a desktop-only, on-demand English/Japanese tool on the same providers through `synthesizeSpeech()` and the shared priority coordinator: interactive work goes before waiting batch work, with a 5-second anti-starvation window for batch progress.

- `GET /api/tts/selection` exposes only controlled client configuration. `POST` returns binary audio with provider/cache metadata and must not create `audio_files`, generations, annotations, KG facts, Study Items, Review Events or FSRS state.
- `POST /api/tts/selection/prewarm` writes only the cache, runs at batch priority outside the interactive concurrency limit, synthesizes each phrase at most once, and is owner-only: the access gate refuses it in any sandbox with `WORKSPACE_OWNER_ONLY` before the quota middleware counts it. CardModal warms the summary strip only when `/api/runtime` reports the owner workspace.
- The cache is an opaque-hash, TTL-bounded named volume `three_lans_system_selection_tts_cache`, outside SQLite, `RECORDS_PATH`, textbook media and `express.static`. A cache write failure must degrade to `X-TTS-Cache: BYPASS` while still returning the provider audio.

## Local glossary and dictionaries

Detail: `Docs/Features/Unified_Selection_and_Local_Chinese_Glossary.md` and `Docs/Operations/Local_Dictionary_Runbook.md`.

- Lookup is read-only and local-first: current-card translations, textbook expressions, confirmed local entries, versioned dictionary entries, then exact recent-card history. Human-confirmed entries always outrank dictionary results; English-pivoted JMdict bridge glosses always stay low confidence. Lookup must never call DeepSeek or persist data.
- `LOCAL_GLOSSARY_LLM_ENABLED` gates the explicit proposal and `POST /api/local-glossary/explain` endpoints. Proposals stay pending until a user accepts them into `local_glossary_entries`. Explain runs only after an explicit click, returns an ephemeral explanation without writing anything, follows sandbox high-cost authorization and generation quotas, and the client cancels obsolete requests when the selection changes.
- Open dictionaries enter only through `scripts/import/importOpenDictionaries.js` (dry-run by default, `--apply` to write). Imports keep source hashes, URLs and licenses (CC BY-SA/GFDL attribution for Wiktionary), retire previous active versions of the same source, never delete audit rows and never override confirmed local entries. External dictionary files stay outside Git and images.
- DIC-R2 disambiguation is deterministic and LLM-free. `local_glossary_lookup_events` is append-only (update/delete-blocking triggers), stores the short selected term but never surrounding context or sentences, and allowlists source details server-side. Only an explicit `POST /api/local-glossary/feedback` writes; `GET .../feedback/stats` is a read-only projection and must not become an analytics pipeline. `scripts/maintenance/dicR2Observation.js` is the read-only accuracy gate.
- `/dictionary` edits only `local_glossary_entries`; imported `local_dictionary_entries` stay read-only. Archive/restore uses optimistic versions, and a dictionary upgrade must not rewrite manual overrides.

## Japanese language metadata

`services/languageMetadata/` owns JLM foreign-origin proposals (detail and ADR: `Docs/Features/LLM_Generated_Japanese_Linguistic_Metadata_Design.md`, `Docs/Architecture/Language_Metadata_Proposal_ADR.md`). `LANGUAGE_METADATA_ENABLED`, `LANGUAGE_METADATA_EXTRACTION_ENABLED` and `LANGUAGE_METADATA_A2_ENABLED` default on, as in production; A2 is effective only with the first two.

- Card generation only enqueues a durable job after persistence; a separate worker calls the provider with a timeout and a persisted three-attempt budget, and recovers interrupted jobs after restart. Enqueue failure is recorded in `generation_errors`; `POST /api/language-metadata/jobs` is idempotent compensation. The result never enters `/api/generate`.
- The pure validator re-locates every proposed katakana surface itself and rejects what it cannot locate; its `proposal_key` separator is NUL, never a space.
- Correction requests are not trusted: the server re-reads target, content hash, range and surface; a later correction supersedes by a new accepted proposal. Reads stay write-free, and adjudication never writes learning, FSRS, KG, TTS, annotation, Markdown or `content_hash` data.
- Historical Markdown/hash never changes, and every legacy `loanword-block` reader remains indefinitely.

## Markdown-first card contract

    Markdown -> marked -> ruby/audio adapter -> DOMPurify -> card renderer

- DOMPurify failure is fail-closed.
- Japanese ruby annotates only the corresponding kanji; generated audio tasks strip readings before TTS.
- English audio uses MP3 and Japanese audio uses WAV.
- New scenario cards have an AI-generated title within ten Chinese characters and exactly 20 expression blocks; legacy 12-block cards remain readable and reviewable.
- The card modal has CONTENT and INTEL only.
- Highlights and notes persist through `card_annotations`; `card_highlights` is a frozen migration/audit snapshot that runtime readers and writers must not use.
- Desktop modal height, focus trap, Escape and focus restoration remain stable.
- English and Japanese selections use the same toolbar. A selection intersecting a pronunciation token is deterministically Japanese, including kanji-only text; a kanji-only selection outside that projection is ambiguous and must not be guessed.

## Frontend

Feature code lives in `app/features/<feature>/` (`factory`, `card-modal`, `learning`, `textbooks`, `knowledge`, `dictionary`, `manual-tags`, `practice`, `brief`), route modules in `app/routes/` (registered in `app/routes.ts`), the shell and shared UI in `app/components/`, shared clients and logic in `app/lib/`, and styles in `app/styles/`. Code used by more than one feature lives in `app/lib/` or `app/components/`: card types, the `cardsApi` client, Markdown rendering and `card-layout.mjs` in `app/lib/cards/`; annotation anchoring in `app/lib/annotations/`; the reading overlay in `app/lib/pronunciation/`; selection TTS in `app/lib/selection-tts/`; `PronunciationText` in `app/components/pronunciation/`. The shell has Cards Factory (which includes the card library) and the Learning Workbench. User-visible learning routes are `/learn`, `/learn/plan`, `/learn/session` and `/learn/history`; the review session is entered from today's learning, not the sidebar.

`marked`, DOMPurify, React Query and Lucide are production dependencies bundled into hashed local assets.

**Module boundaries.** `npm run check:module-boundaries` (also run by `npm test` through `tests/unit/moduleBoundaries.test.js`) checks the import graph against `config/module-boundaries.json`:

- `app/lib` imports no UI, route or feature code, and `app/components` imports no feature or route code;
- a feature imports another feature only through that feature's declared public entries (for example `card-modal/DeferredCardModal`);
- the frontend imports no backend code, and backend code loads only isomorphic `app/lib/**/*.mjs` modules;
- only composition roots (`server.mjs`, `server.js`, `lib/httpRuntime.js`) import routes, and services never import them;
- `services/storage` imports no business service, service domains do not depend on each other in both directions, and there are no runtime import cycles.

Existing exceptions are listed there as known debt that may only shrink: an entry that no longer occurs fails the check until it is removed. The backend lists (storage importing business code, mutual service domains, import cycles) are empty since 2026-12-08. Do not add a new exception to make a change pass; move the shared code instead.

`app/lib/audio/exclusive-audio.ts` is the single browser playback owner shared by CardModal, Textbook Courses and the review session. Starting managed audio stops the previous one; selection change, navigation and unmount must abort unfinished selection synthesis, stop playback and revoke Blob URLs. Selection TTS keyboard handling closes its language confirmation before the surrounding toolbar and restores focus.

**CardModal lifecycle.** `useCardAnnotations` owns annotation writes for one card visit. Its note binding freezes the original selector and revision, even if the user selects new text before saving. `useCardNotes` owns the draft, busy/error state, focus and navigation guards. The deferred `SelectionNoteEditor` only renders the form. Only the selection that opened the draft may clear its toolbar and return focus to the body on success; selecting the same word again is a new occurrence. `useCardAudio` coordinates example playback and shadow replay. The trilingual summary and selection controls share `useCardSpeech`: reserve exclusive audio before synthesis and transfer it to the player before awaiting playback. An interrupted request may neither take playback back nor update a replacement control. Revoke the URL on finish, error or stop. `DeferredCardModal` alone restores the opener. `useCardDialogLifecycle` coordinates focus, background isolation, Escape and native cancel, deferring to the active confirmation. `useCardDeletion` owns the confirmed target and list refresh; never dismiss a pending deletion. The keyboard handler does not own audio cleanup. Paging cancels in-flight example prefetches and releases blob URLs.

**CardModal content.** `CardReadingBody` composes the reading aids, lesson leads and Markdown fallback. It keeps the annotation root separate from the summaries. `PronunciationCardContent` renders the body and v3 fallback. `usePronunciationInteraction` owns keyboard, pointer and tooltip timers. Hover must not replace an open editor. The measured panel stays inside the scrolling body, above the pager. Only actual reader scrolling dismisses it, not delayed focus-scroll events. Each opening of `PronunciationEditor` owns its draft, busy state and feedback. `useCardPronunciation` updates only the original generation's matching document and never rolls back its revision. A late save must not close or disable another editor, even on the same word. Coverage: `tests/e2e/card-pronunciation-editing.spec.js`.

**CardModal reading layout.** `useCardReadingView` owns per-kind reading preferences, self-test masks and single-line reveals. Only course masks persist across cards; a revealed line must never carry over. `CardModalHeader` renders one 64px header row (title, type chip, inline tags, tabs, reading toggle, highlight, a "⋯" menu holding delete, close). `card-layout.mjs` decorates the rendered card on both the Markdown and Card Reader v3 paths (section labels, `data-card-field` on "label: value" items, a hidden `.card-field-sep`, glued trailing play buttons, scenario blocks). Decoration may only add attributes and wrap nodes; it must never add, remove or reorder visible text, because annotations are anchored to the visible-text projection (`tests/unit/cardLayout.test.js` enforces this). The trilingual summary strip, the grammar summary (语法点 and 核心结构) and the scenario outline (`CardReadingAids`, deferred) read the Markdown and sit outside the content root; the body lines they repeat are hidden by CSS except a line holding a highlight. Older cards' loanword notes render as a quiet footnote; notes that only say 无 are marked `data-loanword-empty` and hidden; loanword blocks are outside the anchored text. The summary voices English and Japanese through selection TTS. The study record lives in 生成信息; the open event is recorded once per modal by `CardOpenRecorder`.

**Selection toolbar.** `useCardSelection` owns the current capture and assigns a new occurrence even for repeated text. `selection-capture.ts` reads visible text and annotation overlaps. `useSelectionInput` handles right clicks and keyboard selection inside the reader, never text fields. `useSelectionScope` applies only the latest request while the toolbar remains open. Right clicks, highlights and scope changes all require context or original position to recover a selection. See `tests/e2e/selection-input.spec.js`. `CardSelectionToolbar` owns placement, focus and menus, and `useSelectionCommands` submits lookups and card jobs. A late job may update the queue but must not clear a newer selection. Word/clause/sentence scope changes use the same visible-text projection, keep the original occurrence and exclude ruby readings and audio controls. Expand inside the field value, not its nested translation; validate before replacing the native range. `useSelectionPreload` starts control imports in parallel with the first selected toolbar. Read-only cards skip editing menus. Only explicit menu activation loads the shared Radix popup (`SelectionMenuSurface`); blur, Escape or a new selection cancels a pending open. After a reader remount the temporary highlight and placement may recover by context or original position, never by a lone matching word. This does not replace the selection or change stored annotation recovery. See `tests/e2e/selection-menu-loading.spec.js` and `tests/e2e/selection-remount.spec.js`. Notes and glossary details load on demand. A new selection keeps playback speed, not the previous request or language confirmation. Coverage: `tests/e2e/card-speech.spec.js`. Reading notes use `card_annotations`; selecting an existing note opens its editor. Candidate-gloss switching affects only the current view; explicit correction saves a reusable local glossary entry.

**Selection glossary.** `useSelectionGlossary` owns compact lookup and feedback. Only the first expansion loads `SelectionGlossaryDetails` and checks explanation capabilities. `useGlossaryEditor` keeps a single manual or AI draft per selection. Collapsing details preserves it; reselecting the same word starts fresh. Save against the original entry ID and version. On conflict, refresh candidates without overwriting the draft or automatically resubmitting. Coverage: `tests/e2e/card-glossary-editing.spec.js`.

## Nursery handbook

Detail: `Docs/Features/Nursery_Handbook.md`; publishing and rollback: `Docs/Operations/Nursery_Lesson_Packs.md`.

- `/handbook/nursery` pages are server-rendered by `routes/nurseryHandbook.js` and `services/handbooks/`, owner workspace only, and off when `NURSERY_HANDBOOK_ENABLED=false`. Their inline scripts are allowed by SHA-256 hashes computed from each script's source at module load, so editing a script updates its hash; a new inline script must export its hash and be added to the route's policy and tests. Never loosen the policy.
- The owner-only life Japanese catalog at `/handbook/life/lessons` shares the reader and handbook switch, but reserves `life-` slugs and separates its catalog, saved view and browser progress. Private examples stay outside Git.
- `app/lib/handbooks/collections.mjs` defines collection keys, routes, slug mapping and device-local progress keys for both React and server-rendered pages.
- Lessons come from the private library outside Git: `active/<slug>.json` points at a content-addressed release `releases/<slug>/<digest>/` holding a `nursery-lesson/v1` `lesson.json` and audio. Packs are checked, published, activated and withdrawn only with `scripts/handbooks/lessonPack.js`; reads verify the digest and fail closed.
- Browsing writes nothing and creates no learning records or review tasks. The only server write is an explicit 还想练 mark in `nursery_practice_marks`; reading progress stays in the browser.
- The lesson card reader `/lesson-card/:slug/:id` reuses CardModal through `LessonCardHost` with a read-only `ReaderSelection` of type `lesson`, not a generated grammar card. Only same-origin pages may frame it. `useCardSource` resolves Markdown and audio; `useCardNavigation` builds a single paging model for `CardModalPager` and `useCardControls`. Keyboard shortcuts work without a pager. Mount the pager with the reader, not behind a separate lazy boundary: the first arrow key must have a target. Only the pager activates `useCardSwipe`; both input paths activate the same links and buttons. Library steps guard note drafts and reset playback, selection and recall; lesson steps use replace links and preserve the saved-list scope. `LessonCardParts` renders the lesson lead and practice mark, not navigation.
- Scene lessons write each card's 核心结构 as 1–2 reusable patterns `「句型」：中文意思` joined by `；` (`～` for verb/adjective slots, Chinese labels joined with `＋` for noun slots), rendered one pattern per line by `structurePatterns()`; grammar lessons keep `A ＋ B → C` chips.

## Sentence practice

`/practice` (练一句) is owner-workspace only and works at phone width; it is entered from the Cards Factory "今天练一句" bar or a trilingual card's 练一句 button. Detail: `Docs/Features/Sentence_Practice.md`.

- The optional 还想练 source is injected by `lib/httpRuntime.js`. Only `services/handbooks/savedPracticeSource.js` reads private packs for practice. Disabling the handbook hides saved practice history and blocks saved prompts, answers and assessment without deleting attempts or disabling trilingual practice.
- Library prompts come from the target language's example sentences on existing trilingual cards and their Chinese translations; another scenario for the same expression uses another example first, and DeepSeek drafts a new scenario only when the examples are used up. The reference answer stays on the server.
- A submitted answer is saved before DeepSeek returns one piece of feedback, never a score or pass/fail. Failed feedback can be retried without overwriting the answer. The learner chooses 能独立表达, 还要练 or 我不同意. DeepSeek receives only the current scenario, target, reference example and submitted text.
- Migration 017 adds only `sentence_practice_attempts`. Practice never reads or writes review scheduling, Review Events, queues or card Markdown, and unsubmitted prompts are not history.

## Daily brief

`/brief` (每日时政) is owner-workspace only. Detail: `Docs/Features/Daily_Brief.md`; operations: `Docs/Operations/Daily_Brief_Runbook.md`.

- Brief files (`daily-brief/v1` JSON) are private content outside Git and images. `routes/dailyBrief.js` only reads them: it writes no SQLite and creates no learning records. `validateBrief` checks every read and write; damaged files are skipped before counting, so a broken newest file shows the previous issue.
- Only the generator writes files (`writeBriefAtomic`). Every story's source link must come from that run's fetched NHK/BBC items: invented links are replaced by the NHK item the story quotes, and a story with no traceable source is dropped. The generator calls DeepSeek only through `services/llm/deepseekService`; the server never calls DeepSeek for the brief.
- 已在词库 uses `cardLibrary.findExistingPhrases`, the duplicate check's rule (normalized phrase, `trilingual` only). Saving a card goes through `POST /api/generation-jobs`. Lookup uses only the read-only glossary lookup, so the page appends no `local_glossary_lookup_events`.
- Playback uses one audio element, primed on the tap for mobile Safari, and claims `exclusive-audio`. Text over the selection-TTS cap (300) is not voiced, and continuous listening skips a sentence that fails.

## Persistence

SQLite uses better-sqlite3 with WAL, foreign keys, `busy_timeout`, bounded SQLITE_BUSY retry and an atomic `UPDATE ... RETURNING` queue claim. Startup requeues stale running jobs. SIGTERM/SIGINT stops HTTP intake, drains the current worker job, and only then closes SQLite.

`database/schema.sql` is the complete desired-state schema. Existing-database transitions are versioned and idempotent under `database/migrations/` (001–019), with checksums recorded by `services/storage/db/migrationRunner.js`. Every schema change must update the full schema and add its transition in the same commit. `databaseService` initializes schema.sql, keeps `ensureSchemaMigrations` (implemented with `dropDeprecatedTables` in `services/storage/db/legacySchema.js`) only to add columns that older databases lack (it creates no tables or indexes), then runs the migration runner, which checks after every run that each migration's tables exist and that 019's dropped tables are gone (a new migration adds its entry to `MIGRATION_POSTCONDITIONS`); do not add learning-domain migrations to `ensureSchemaMigrations`. SQL storage lives under `services/storage/db`; learning application and scheduling code lives under `services/learning`. `dropDeprecatedTables` permanently removes the legacy training, Knowledge, SRS, `card_reviews` and `user_preferences` tables; this destructive cleanup is part of the approved retirement.

Current tables: generations; audio_files; observability_metrics; generation_errors; card_highlights (frozen snapshot); card_annotations; card_annotation_migration_events; generation_jobs; generation_job_events; card_tags; schema_migrations; learning_profiles; learning_source_admissions; learning_plans; study_items; learning_daily_queues; learning_queue_entries; learning_sessions; learning_review_events; learning_schedule_states; learning_manual_queue_intents; textbook_courses; textbook_tracks; textbook_track_revisions; textbook_track_assets; textbook_expressions; textbook_expression_revisions; textbook_card_derivations; textbook_operations; textbook_operation_events; textbook_expression_review_states; kg_points; kg_surface_forms; kg_evidence; kg_resolution_cases; kg_resolution_events; kg_point_transitions; kg_point_surface_links; kg_point_evidence_links; kg_lookup_events; kg_point_stats; kg_planning_signals; kg_source_sync_jobs; local_glossary_entries; local_glossary_proposals; local_dictionary_entries; local_glossary_lookup_events; language_metadata_jobs; language_metadata_proposals; card_engagement_events; manual_tag_definitions; manual_tag_assignments; pronunciation_documents; pronunciation_tokens; pronunciation_correction_events; sentence_practice_attempts; nursery_practice_marks; plus the `generations_fts` and `textbook_expressions_fts` virtual tables and triggers.

**Learning Assistance 2.0** (LA-P0–P4 complete; `Docs/Architecture/Learning_Assistance_2_0_Domain_and_Data_ADR.md`). Online generation materializes eligible Study Items in the same transaction: the generation use case computes the units with `buildOnlineStudyUnits` and the generation insert only writes them. Loading any learning page or `GET /api/learning/history` must stay read-only; history is derived from Review Events, queue snapshots and sessions without an analytics table. Historical skip counts are intentionally unavailable. `services/learning/planning` owns the synchronous, side-effect-free PlanningSignalProvider contract; providers run only after the base queue set is selected, and a missing, empty, failed, asynchronous or over-budget provider must preserve the base set and deterministic fallback order. Bucket 5 (`difficult-reappearance` and `manual-lookup`) always orders after due buckets 1–4 and before fresh bucket 6.

**Knowledge Graph 2.0** (KG-P0–P3, KG-R0–R1 complete; `Docs/Architecture/Knowledge_Graph_2_0_Domain_and_Data_ADR.md`, `Docs/Operations/Knowledge_Graph_2_0_Runbook.md`). `KG_ENABLED`, `KG_PLANNING_ENABLED` and `KG_INCREMENTAL_SYNC_ENABLED` default on, as in production; `KG_LLM_ENRICHMENT_ENABLED` defaults off.

- `applyKnowledgeBackfill` is the only initial-facts path: it needs an approved stable manifest hash, an empty KG store and a fresh source-hash match, and writes in one transaction; its CLI requires `--apply`, an SQLite backup path and a non-overwrite report path. Read the runbook before using it on a volume.
- SQLite restore happens with the viewer stopped and the matching WAL/SHM removed before replacing the main database.
- Search is read-only; only explicit lookup submission writes a lookup fact. The graph planning reader is injected only when core and planning flags are both on, runs one prepared primary-key query, and may only reorder after the base set is selected; any failure keeps the deterministic order. `kg:r1:canary` is the required read-only gate before enabling planning.
- KG must not write Review Events, Schedule States or FSRS data. `/knowledge` may request LA's manual-intent use case only after explicit confirmation; that use case accepts only admitted, active, already-scheduled Study Items and never admits items, changes plan scope or writes review state outside the normal review transaction.

**Queue completion.** The worker passes a synchronous commit callback through the job executor. Card admission, persisted readback, study items, and job success commit in one SQLite transaction. Post-commit failures (including the success audit event) must never retry generation or delete the accepted card. Direct HTTP generation has no queue callback.

**Record cleanup.** Both deletion routes use the same ownership check after removing the database row. Preserve the entire bundle when a sibling still owns the folder and basename. Check other exact file references before removing any candidate, including legacy prefix matches and orphan-file requests.

**Health checks.** Storage reports filesystem capacity and space available to the viewer, not a fixed records quota. Only the asynchronous HTML count is cached (60 seconds). Network probe deadlines include body transfer; a rejected critical check must still appear in the result.

**Records files.** Generated files live under `RECORDS_PATH`, which must never be exposed through `express.static`; reads go through the files routes. A folder must resolve strictly inside `RECORDS_PATH` and a file strictly inside its folder (`resolveFileInFolder`), both as path strings and again as real paths, so a symbolic link cannot lead out of the root or its folder; callers then read the real path. (A bare prefix test once let folder `.` read the records root, where the database lives.) Card audio is served with `res.sendFile` so Range requests work (Safari needs them) with ETag and Last-Modified; an unsatisfiable range returns 416 with `Content-Range: bytes */size`, and only a missing file returns 404. The owner workspace sends `Cache-Control: private, max-age=600`; a sandbox sends `no-store`. CardModal prefetches an example's audio into a Blob URL on hover or focus and plays that on click, never waiting on an unfinished fetch.

## Textbook tooling and runtime

`skills/import-textbook-track/` is the accepted TC-P0 Codex Skill that turns ordered local textbook screenshots and optional official Track audio into a Git-external draft Manifest. It uses image understanding directly, never `/api/ocr`, and never writes SQLite. Textbook text, screenshots, audio, Manifests and dry-run summaries stay outside Git.

Textbook workflow rules (draft import, review and copy-on-write, verification, publish, selection derivations, operations) live in `services/textbooks/application/` behind `TextbookService`, which also owns the textbook reads and runs both on databaseService's connection and busy-retry policy; `services/storage/db/textbook*.js` hold only SQL.

`TEXTBOOK_SOURCE_ROOT` is a controlled read-only media root and `TEXTBOOK_WORK_PATH` the writable projection/TTS root. Draft import and human verification must not create `textbook_track` projections, Study Items or formal TTS assets; only an explicit publish of a verified Track may create or update the projection, manual learning admission, `textbook_en/ja` Study Items with per-expression unit hashes and the following per-expression TTS. Recovery: `Docs/Operations/Textbook_Courses_Runbook.md`.

## Security

- Never commit a real DeepSeek key or any `.env`.
- Generated HTML rejects script, iframe, object and embed; card HTML is sanitized with DOMPurify.
- HTML responses use CSP. `app/entry.server.tsx` gives every React Router page a fresh nonce and the policy in `app/lib/document-policy.mjs`: scripts only from this origin or carrying that nonce (no `unsafe-inline`/`unsafe-eval`), media from this origin or Blob URLs, requests to this origin, and `frame-ancestors 'self'`. A new inline script must get its nonce from React Router, not loosen `script-src`. Card text from the files route is sent with `default-src 'none'; sandbox` and `nosniff`. `npm run test:architecture` checks the header and nonces on the production build, and `tests/e2e/page-security-policy.spec.js` fails on any browser policy violation.
- File paths stay constrained under `RECORDS_PATH` (see Records files).
- Test-only endpoints mount only under `E2E_TEST_MODE=1`.

## Traceable Viewer Deployment

On X86-MAC run `THREE_LANS_RUNTIME_DIR=/Users/colin/ThreeLANS/app npm run deploy:viewer` from the source repository. The image is built from the checkout and the container is recreated from the runtime directory's `.env` and Compose file with `--pull never`. The script refuses when the runtime directory lacks `.env` or its Compose file differs from the checkout's; sync Compose changes deliberately. The release safety steps are part of the command (`scripts/build/releaseSafety.js`), so there is no deploy without a backup:

- It refuses unless the viewer is running.
- Before the build it takes an online SQLite backup inside the viewer and checks it with `quick_check`, tags the image the viewer is running as `three_lans_system-viewer:rollback-<time>-<previous commit>`, and writes `rollback-viewer.sh`.
- After the restart it checks that `/api/runtime` reports the new commit and dirty state, that the read-only routes that answered 200 before still do, and that retired routes stay 404.
- Everything goes to `releases/deploy-<time>-<commit>/` beside the runtime directory (`THREE_LANS_RELEASES_DIR` overrides). `release.json` keeps the before and after results and only the `*_ENABLED` switches, never other environment values.
- A failed check exits non-zero and names the rollback script; it never rolls back by itself. The script restores only the image: restoring data means stopping the viewer and restoring `pre-deploy.sqlite` with the SQLite restore steps.
- Each backup is about 300 MB, and old release directories are not pruned automatically.

OCR/TTS and volumes remain untouched. Preview metadata without deploying with `npm run deploy:viewer -- --metadata-only`.

The image's `build-info.json` records the Git baseline commit, UTC build time, dirty state and a SHA-256 fingerprint of Git-visible source (ignored secrets and runtime data excluded; not an image digest). A source change during the build aborts before restart. `/api/runtime` and the help drawer report the baked values; runtime environment cannot relabel an image, and dirty builds identify a baseline, not a clean release. Direct Docker/Compose builds get only the build time automatically; CI must supply `BUILD_COMMIT`, `BUILD_TIME`, `BUILD_DIRTY` and `BUILD_SOURCE_HASH`. Missing fields stay unknown; invalid values fail the build.

## Testing

- Unit: `npm test` (node:test, in-memory SQLite where applicable).
- Integration: `npm run test:integration` boots the real Express stack with `DB_PATH=:memory:`, `E2E_TEST_MODE=1` and a random port. `server.js` loads the checkout's `.env`, so the harness pins the language-metadata, KG and local-glossary LLM switches off; a test file opts in with `TEST_LANGUAGE_METADATA_*`, `TEST_KG_*` or `TEST_LOCAL_GLOSSARY_LLM_ENABLED` before requiring the harness. Never let a developer `.env` decide a test result.
- E2E: `npm run test:e2e` uses deterministic generation and OCR fixtures and does not validate real DeepSeek or TTS quality. Core coverage includes the three card types, queue success/failure/retry/detail, OCR, folder and card browsing, the CONTENT/INTEL modal, highlights and deletion, theme, keyboard, desktop layout, visual snapshots, and 404 for retired pages and APIs.
- `tests/unit/docsAlignment.test.js` fails when this file's route or table list, `.env.example`, or the server containers' Compose environment drift from the code; fix the description in the same commit.
- Every page route needs its own entry in `config/frontend-asset-budgets.json`; the budget check fails on a route without one.
- `tests/e2e/nursery-handbook.spec.js` publishes a synthetic lesson into the E2E source root and fails on any page-policy refusal; real handbook content never enters tests.
- Full acceptance: `npm run test:acceptance`; Docker runtime is verified separately.
- Never update visual baselines without inspecting the images.

## Logging and environment

Use `lib/logger.js` (`LOG_LEVEL`, `LOG_PRETTY`, `LOG_SILENT`), not new console calls in backend code.

`.env.example` lists every runtime variable with its default. Key groups: DeepSeek (`DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_MODEL`, `DEEPSEEK_TIMEOUT_MS`); storage (`DB_PATH`, `RECORDS_PATH`, `RECORDS_TIMEZONE`); TTS (`TTS_EN_ENDPOINT`, `TTS_JA_ENDPOINT`); OCR (`OCR_PROVIDER`, `OCR_TESSERACT_ENDPOINT`, `OCR_LANGS`); optional local OCR/dev LLM (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_OCR_MODEL`); feature flags. Knowledge and SRS environment variables are retired and must not be reintroduced.

Feature switches have one source of truth: their defaults in `lib/serverConfig.js` (plus `LOCAL_GLOSSARY_LLM_ENABLED` in `localGlossaryService` and `NURSERY_HANDBOOK_ENABLED` in `services/handbooks/nursery.js`), which match the owner deployment: everything on except `KG_LLM_ENRICHMENT_ENABLED`. Parse every switch with `lib/envFlag.js` (1/true/yes/on, 0/false/no/off, otherwise the default); never compare an environment value to `'1'` or `'true'` by hand. `docker-compose.yml` passes each switch as `${NAME:-}`, so an empty value means the code default and the runtime `.env` holds only real overrides, such as the per-database `CARD_READER_V3_CANARY_GENERATION_IDS`. A sandbox child keeps the owner-default switches off unless the gateway sets them (`OWNER_DEFAULT_ON_SWITCHES` in `sandboxInstanceManager.js`), and its KG switches stay off.

## Migration rules

1. D0–P6 are complete: retired products, the legacy frontend and the HTTP worker bridge must not be restored.
2. React Router owns `/`; `/__rr-poc` and `/index.html` must remain 404.
3. Keep the root package CommonJS; use an ESM composition root.
4. Keep existing Express API envelopes stable.
5. Preserve tokens, test ids, behavior and visual gates.
6. Keep the worker on the direct `executeGenerationJob -> executeCardGeneration` path.
7. New learning work follows the Learning Assistance 2.0 baseline and ADR; graph capabilities remain optional providers, never scheduling dependencies.
