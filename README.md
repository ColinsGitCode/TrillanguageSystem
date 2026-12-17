# 三语卡片生成系统（Three LANS Cards Factory）

一个自用的语言学习工作台：用 DeepSeek 生成中/英/日三语卡、日语语法卡和场景表达卡，为英文和日文合成语音，并在此基础上做复习、教材跟读、句子练习和保育园日语课程。

## 当前功能

- 三类 Markdown-first 卡片生成，支持图片 OCR 输入；服务端共享生成队列、失败重试与审计详情。
- 卡片库：文件夹、历史、搜索、删除、标红与阅读笔记、手动标签。
- 学习卡弹窗（CONTENT / INTEL）：英日划词朗读、分层中文释义、本地词典与人工词条、读音浮层。
- 学习辅助 2.0（`/learn`）：学习计划、今日队列、FSRS 复习、四档评分、学习记录与结果指标。
- 教材课程（`/textbooks`）：Git 外 Manifest、人工校对、官方整轨音频、英日单句 TTS、标红、派生卡、接入学习计划。
- 知识图谱 2.0（`/knowledge`）与本地词典管理（`/dictionary`）。
- 练一句（`/practice`）：用已有三语卡的例句出题，保存作答并给一条反馈，不打分。
- 保育园日语课程（`/handbook/nursery`）：场景课和语法课、整课播放、学习卡阅读、「还想练」标记。
- 生成指标、服务健康检查、全局活动中心。
- 核心数据每天加密备份到 Google Drive，可离线恢复。

英文语音用 Kokoro（MP3），日文用 VOICEVOX（WAV），中文只作解释文本、不生成语音。Mission Control、Knowledge Hub、旧 SRS 等已于 2026-07-13 退役，不会恢复。

## 运行在哪里

线上运行和日常开发都在 X86-MAC 上，访问地址 https://x86-mac.tailc3818f.ts.net/ （Tailscale）。其他机器上的副本只是 Git 拷贝，没有 `.env`、依赖和容器。目录约定和上线方法见 `CLAUDE.md` 的 Where it runs 与 Deploying 两节，上线细节和回滚见 `Docs/Architecture/Current_Architecture.md` 的 Traceable Viewer Deployment 一节。

本地试跑：

    npm ci
    npm run build:react
    npm start          # http://127.0.0.1:3010/

在 X86-MAC 上重新部署 viewer（部署前先备份 SQLite、保留回滚镜像）：

    THREE_LANS_RUNTIME_DIR=/Users/colin/ThreeLANS/app npm run deploy:viewer

运行中的容器只用 `/Users/colin/ThreeLANS/bin/compose` 操作，Compose 项目名 `three_lans_system`（viewer、ocr、tts-en、tts-ja）。

## 检查命令

    npm run typecheck:react
    npm run lint
    npm test
    npm run test:integration
    npm run test:architecture
    npm run test:e2e
    npm run test:acceptance      # 以上全部加视觉回归

## 架构速览

    Input/OCR
      -> generation queue (SQLite, atomic claim)
      -> executeCardGeneration use case
      -> promptEngine -> DeepSeek
      -> Markdown/HTML validation
      -> TTS + filesystem
      -> SQLite history/observability

前端是 React Router v8 + TypeScript，和 Express API、CommonJS services、better-sqlite3 在同一个 `server.mjs` 进程里。

    server.mjs     生产入口：React Router SSR + Express
    server.js      只给接口集成测试用
    app/           前端路由、功能模块、API 客户端、样式
    routes/        Express 接口
    services/      业务逻辑（每个领域一个目录）
    database/      schema.sql 与版本化迁移
    prompts/       三类卡片的提示词模板
    scripts/       构建、部署、备份、导入和维护脚本
    tests/         unit / integration / Playwright
    Docs/          设计、运维和测试报告（索引见 Docs/README.md）

## 文档

- `CLAUDE.md`：在哪里运行、常用命令、自动检查、上线方法和工作规则。
- `Docs/Architecture/Current_Architecture.md`：当前架构、路由、服务、数据表和各领域规则。
- `Docs/README.md`：全部文档的索引。
- `.env.example`：全部运行配置及默认值。
