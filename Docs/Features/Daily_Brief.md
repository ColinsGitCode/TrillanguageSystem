# 每日时政

状态：当前实现 · 2026-12-15

个人工作区的日本政治双语晨报。每天早上，一个脚本从 NHK 政治新闻和 BBC 英文报道里选出 4–5 条要闻，配上日语原句、中英摘要、政治词汇和后续关注点，存成一个文件。页面 `/brief` 按天阅读这些文件，可以划词查本地词典，听日语原句和英文标题，把句子或词送去生成三语卡。生成、定时任务和排障见 [Daily_Brief_Runbook](../Operations/Daily_Brief_Runbook.md)。

## 规则

- 只在个人（owner）工作区可用。`DAILY_BRIEF_ENABLED=false` 关闭（默认开，默认值在 `lib/serverConfig.js`）。沙盒子进程强制关闭（`services/sandbox/sandboxInstanceManager.js` 的 `OWNER_DEFAULT_ON_SWITCHES`）。关闭时 `/api/briefs*` 返回 404 `DAILY_BRIEF_DISABLED`，侧栏不显示入口。
- 综述文件是私有内容，不进 Git 和镜像。目录是 `DAILY_BRIEF_ROOT`，未设置时为 `<TEXTBOOK_SOURCE_ROOT>/daily-briefs`。容器里固定为 `/media/textbooks/daily-briefs`，也就是主机 `/Users/colin/ThreeLANS/textbook_sources/daily-briefs` 的只读挂载。Compose 只传开关，不传 `DAILY_BRIEF_ROOT`。
- 服务端只读文件，不写 SQLite，不建学习记录。写文件的只有生成脚本。
- 页面写数据的只有两处：
  - 「制卡」提交一个三语卡生成任务（`POST /api/generation-jobs`，和 Cards Factory 相同）；
  - 朗读和打开一期时的朗读预热，只写划词朗读缓存。
- 划词和「查词」只调用只读的 `GET /api/local-glossary/lookup`。和卡片弹窗不同，这里不发查词反馈，所以不会追加 `local_glossary_lookup_events`。
- 内容要求中立、可追溯：每条要闻至少有一个来源链接，而且链接必须来自当天抓到的 NHK/BBC 条目（见 Runbook 的「链接核对」）。

## 页面

`app/routes/brief.tsx` → `app/features/brief/DailyBriefPage.tsx`，样式 `app/styles/brief.css`。侧栏「每日时政」只在 `/api/runtime` 报告 owner 工作区且 `features.dailyBrief` 为真时显示。

- **日期**：默认打开最新一期。用「上一期 / 下一期」或下拉框切换，地址带 `?date=YYYY-MM-DD`，最新一期不带参数。下拉框列出最近 60 期；从搜索结果打开的更早一期会临时加进列表，仍能前后翻。
- **搜索**：搜索框按关键词查历史期数（标题、概览、各条要闻的分类、标题、摘要、BBC 视角、原句与译文，BBC 补充，词汇的各个字段），不分大小写，点结果跳到那一期。
- **显示**：「中英双语 / 中文 / English」切换语言；「注音 开/关」控制原句上的读音。服务端用 Kuromoji 给原句补 `<ruby>` 读音分段；转换失败时退回显示整句平假名读音。
- **朗读**：每条原句可以听「正常」（1.0 倍）、「慢速」（0.8 倍）和英文标题；「整期听读」可以连播日语正常、日语慢速、跟读停顿（每句后停 2.2–8 秒）和英文速听。朗读走划词朗读（`POST /api/tts/selection`），同一时间只播一个声音，和卡片、教材共用 `app/lib/audio/exclusive-audio.ts`。
  - 页面只用一个播放器，第一次点击时先播一段静音，让手机 Safari 允许之后自动播放。
  - 超过 300 字的句子不朗读，会提示「这句太长」；连播时跳过这种句子和合成失败的句子，结束时提示跳过了几句。
  - 打开某一期时预热前两句日语和前两个英文标题。
- **划词查词**：在要闻区选中 48 字以内的英文或日文，底部弹出查词面板（本地词典，不调用 DeepSeek）。
  - 注音开着时，选中的文字会去掉 `<rt>` 读音，只查句子本身。
  - 只有汉字的选区只在日语文字里（`lang="ja"`）才当日语查，在中文摘要里不触发。
  - 词汇表每行另有「查词」按钮，会带上读音。
- **制卡**：原句、词汇和查词面板都有「制卡」，提交 `trilingual` 生成任务。
  - 服务端用和查重相同的规则（短语规范化后相同、同为三语卡）判断哪些已经在卡片库，这些按钮显示「已在词库」并禁用（`cardLibrary.findExistingPhrases`）。
  - 提交时如果卡片库已有（409 `CARD_DUPLICATE_EXISTS`），提示"卡片库里已经有这张三语卡"；如果同一短语已在队列（409 `duplicate_active_generation_job`），提示"已经在制卡队列里"。两种都不再显示原始报错。
- 只读工作区不显示「制卡」。

## 接口

`routes/dailyBrief.js` → `services/dailyBrief/dailyBriefService.js`，在 `lib/httpRuntime.js` 挂载并注入两个能力：注音转换（`services/japaneseText/japaneseFurigana.toRuby`）和已在词库判断（`cardLibrary.findExistingPhrases`）。所有响应带 `Cache-Control: private, no-store`。

| 方法与路径 | 作用 |
|---|---|
| `GET /api/briefs?limit=60` | 最近的有效期数摘要（日期、标题、概览、条数），最多 180 |
| `GET /api/briefs?q=关键词&limit=20` | 搜索历史期数，最多看最近 180 个文件、返回 60 条，每条带 `matchCount` 和一段命中文字 |
| `GET /api/briefs/latest` | 最新一期（带注音）、`existingPhrases`（已在词库的原句和词汇）、`availableDates`（最近 60 期） |
| `GET /api/briefs/:date` | 指定日期一期，同样带注音和 `existingPhrases` |

错误码：`INVALID_BRIEF_DATE`（400），`BRIEF_NOT_FOUND`（404），`DAILY_BRIEF_DISABLED`（404）。`/latest` 在还没有任何一期时返回 `brief: null`。

读取规则：

- 只读目录下 `YYYY-MM-DD.json`。文件名必须是合法日期，内容里的 `date` 必须和文件名一致。符号链接和超过 256 KB 的文件跳过。
- 损坏或校验不过的文件直接跳过，不影响其他期。列表和「最新一期」都先跳过坏文件再计数，所以最新的文件坏了时显示的是上一期。
- 注音按原句缓存在进程内（最多 300 句），转换失败不缓存，下次请求会重试。

## 文件格式

每天一个 `<YYYY-MM-DD>.json`，`format: "daily-brief/v1"`，不超过 256 KB。读和写都经过 `validateBrief`。写入用 `writeBriefAtomic`：先写临时文件再改名，权限 0600。

| 字段 | 要求 |
|---|---|
| `format`、`date` | `daily-brief/v1`；合法日期，与文件名一致 |
| `timeZone`、`generatedAtUtc` | 非空，≤64 字 |
| `title` | ≤200 字 |
| `overview.zh` / `overview.en` | ≤1200 / ≤1500 字 |
| `items` | 1–12 条，见下面几行 |
| `items[].id`、`category` | ≤32（不重复）、≤60 字 |
| `headlineZh` / `headlineEn` | ≤240 / ≤320 字 |
| `summaryZh` / `summaryEn` | ≤2000 / ≤2400 字 |
| `bbcAngle` | 可选；缺省、`null`、空白都算没有；有内容时 ≤1500 字 |
| `nhkQuote.ja` / `reading` / `zh` | ≤800 / ≤1200 / ≤800 字 |
| `nhkQuote.ruby` | 可选的注音分段：拼起来必须等于 `ja`，普通段不能含汉字，注音段的字全是汉字、读音全是平假名。生成脚本不写，由服务端在读取时补 |
| `sources` | 1–8 条，`outlet` ≤40、`label` ≤120，`url` 只接受 https |
| `bbcDigest` | 最多 8 条，多的截掉：`title` ≤260、`summaryZh` ≤1000、`summaryEn` ≤1200、https `url`、可选 `publishedAt` |
| `vocabulary` | 最多 30 条：`ja` ≤120、`reading` ≤200、`en` ≤240、`zh` ≤200、`context` ≤400 |
| `watchNext` | 最多 6 条：`zh` ≤500、`en` ≤600 |

朗读上限是 300 字（`SELECTION_TTS_MAX_CHARS`），格式本身允许更长的原句和标题；生成脚本要求原句不超过 120 字、英文标题不超过 160 字。

## 边界

- 不读写复习排程、复习事件、学习队列、知识图谱或卡片正文。
- 不在服务端调用 DeepSeek。只有生成脚本调用 DeepSeek，查词面板也不调用。
- 综述文件和真实新闻内容不进测试；测试用合成数据。

## 测试

- `tests/unit/dailyBriefService.test.js`：日期与开关、不安全链接和不匹配的注音被拒、原子写入与排序、坏文件被跳过（包括最新文件损坏时）、`bbcAngle` 为 `null` 或空白、注音解析与补全。
- `tests/unit/generateDailyBrief.test.js`：链接只保留抓到的条目，编造的链接换成所引用的 NHK 条目，找不到出处的要闻被去掉；经由注入的 DeepSeek 客户端生成并校验。
- `tests/integration/dailyBriefApi.test.js`：各接口、沙盒 404、最新文件损坏、注音失败后重试。
- `tests/integration/cardLibraryExistingPhrases.test.js`：已在词库与查重规则一致。
- `tests/e2e/daily-brief.spec.js`：阅读、切换语言和日期、查词、制卡、两种重复提示、去掉读音的划词、只有汉字的划词、搜到更早一期后的翻页、连播跳过失败的句子（播放用桩代替真实音频）。
