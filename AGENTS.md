# Repository Guidelines

Read [CLAUDE.md](CLAUDE.md) first for the host layout, commands, automatic checks, deployment and working rules, then [Docs/Architecture/Current_Architecture.md](Docs/Architecture/Current_Architecture.md) for the architecture and the domain rules of the area you change. Together they are authoritative. [Docs/README.md](Docs/README.md) indexes the supporting documents. This file only adds coding conventions.

## Where to work

The project runs and is developed on X86-MAC (`/Users/colin/ThreeLANS/source-repository`). A checkout anywhere else is only a Git copy without `.env`, dependencies or containers. Operate the running stack only with `/Users/colin/ThreeLANS/bin/compose`; redeploy the viewer with `THREE_LANS_RUNTIME_DIR=/Users/colin/ThreeLANS/app npm run deploy:viewer`, which backs up SQLite, tags a rollback image and checks the result itself. Never run `down -v` or a global Docker prune.

## Commands

Use `npm ci`; the image runs Node.js 22.

- `npm run dev:react` / `npm run build:react && npm start`: development / production server at `http://127.0.0.1:3010/`.
- `npm run typecheck:react`, `npm run lint`, `npm test`, `npm run test:integration`, `npm run test:architecture`, `npm run test:e2e`.
- `npm run test:acceptance`: all of the above plus smoke and Playwright visual gates. Verify the Docker runtime separately.

## Coding style

Two-space indentation, single quotes, semicolons. Backend `.js` stays CommonJS; `.mjs` and frontend TypeScript use ES modules. PascalCase components, camelCase functions and services. Log through `lib/logger.js`. Classify errors by structured `code`/`status`, never by message text.

## Testing

`node:test` for `tests/unit` and `tests/integration`, Playwright for `tests/e2e`. Add behavioural regressions with isolated SQLite or managed E2E fixtures. Inspect every image before updating a visual baseline. Fixtures do not establish live DeepSeek or TTS quality.

## Commits

Scoped messages, e.g. `fix(pronunciation): ...`. Work directly on `main`. Never commit `.env`, keys, or private textbook/handbook content.
