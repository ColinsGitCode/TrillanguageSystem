# 卡片关注记录

状态：当前实现 · 2026-12-05

记录用户对一张卡「表现出关注」的几类动作：打开、重复查询、加入今日、要求新版本、搜索卡库。用途是卡片弹窗里的「学习记录」、Cards Factory 的今日列表、学习历史，以及学习队列里的一个排序加分。它只说明近期关注，不代表掌握。

## 事件种类

| `event_kind` | 谁写 | 时机 |
|---|---|---|
| `existing_card_opened` | `CardOpenRecorder`（卡片弹窗） | 每次打开弹窗，每张卡一次 |
| `generation_requested` | `routes/generationJobs.js` | 预检（`POST /api/generation-jobs/preflight`）或提交生成任务 |
| `duplicate_card_hit` | 同上 | 已有同词同类型的卡，或已有进行中的同一任务 |
| `new_version_requested` | 同上 | 已有卡仍要求生成新版本 |
| `added_to_today` | `routes/learning.js` | `POST /api/learning/generations/:id/add-to-today` |
| `library_search_submitted` | `CardsFactory.tsx` | 卡库搜索框按回车 |

`card_type` 限 trilingual / grammar_ja / scenario_phrase / textbook_track；`source_surface` 限 cards_factory / card_modal / learning_history / api。

## 接口

`routes/cardEngagement.js` → `services/cardEngagement/cardEngagementService.js` → `services/storage/db/cardEngagement.js`。

- `POST /api/card-engagement/events`：写一条事件，必填 `eventKey`、`eventKind`、`phrase`（或给 `generationId`，用卡片短语）；可选 `generationId`、`cardType`、`sourceSurface`、`metadata`。返回 `{ idempotent, event }`。
- `GET /api/card-engagement/generations/:id/stats`：一张卡的统计，返回打开、生成查询、重复命中、加入今日、新版本请求次数，成功版本数，复习次数（只读 `learning_review_events`），`attentionScore`（0–30）和最后一次时间。
- `GET /api/card-engagement/today`：今天（按学习时区）被加入今日的卡，Cards Factory 用它把这些卡放进今天的文件夹视图，不移动文件。

统计把「同一 generation」和「同一规范化短语 + 同一卡片类型」的事件合在一起算，所以同词的旧版本、新版本共用一份记录。

## 幂等

- `eventKey`：8–128 位，字母数字开头，只含 `A-Za-z0-9._:-`；表上唯一。
- 服务端对 `{generationId, phraseNormalized, cardType, eventKind, sourceSurface, metadata}` 做键排序后的 SHA-256，存为 `request_hash`。
- 同一 `eventKey` 再来：哈希相同返回原事件和 `idempotent: true`，不新增；哈希不同返回 409 `CARD_ENGAGEMENT_IDEMPOTENCY_CONFLICT`。
- 打开事件的 key 是 `card-open:<本次弹窗 id>:<generationId>`，弹窗内重新挂载不会重复计数，再次打开弹窗才算新的一次。生成相关事件由任务的 `interaction_key` 派生（`:requested`、`:duplicate`、`:new-version`、`:active-duplicate`），加入今日用 `<requestKey>:added`，搜索每次新建 key。

其他错误：参数不合法 400 `CARD_ENGAGEMENT_INVALID_REQUEST`，卡不存在 404 `CARD_ENGAGEMENT_GENERATION_NOT_FOUND`。`learning_day` 由服务端按 `learning_profiles.time_zone`（默认 Asia/Tokyo）计算，客户端不能指定时间。

## 数据

表 `card_engagement_events`：迁移 010 建表，迁移 011 重建时去掉了对 `generations` 的外键（原来的 `ON DELETE SET NULL` 会去改事件行，与不可修改的规则冲突）。列：`event_key`、`request_hash`、`generation_id`、`phrase_normalized`（NFKC、去空白、小写，1–500 字）、`card_type`、`event_kind`、`source_surface`、`learning_day`、`time_zone`、`metadata_json`、`created_at_utc`。

只能追加：`card_engagement_events_update_block` 和 `_delete_block` 两个触发器拒绝任何 UPDATE、DELETE。删卡时事件保留，`generation_id` 仍是旧 id。

## 学习规划怎么用

`services/learning/planning/engagementPlanningSignalProvider.js`（`card-engagement-v1`）包着 `CardEngagementPlanningSignalReader`，由 `routes/learning.js` 默认装入组合规划器，没有开关。读最近 30 天该卡的事件：重复查询每次 3 分（上限 12）、打开每次 1 分（上限 4）、加入今日每次 4 分（上限 8），合计上限 24，并附「近 30 天主动打开 N 次」之类的理由。

这个分数只在基础队列选定之后参与排序，而且排在 bucket、到期时间之后，只决定同等条件下谁先谁后，不会增加、删除或换掉队列里的卡。读取超过 10 ms 或出错时由组合规划器忽略。

## 不记录什么

- 不记录卡片正文、Markdown、答案、选中的文字，也不记录 IP、浏览器、账号等身份信息。
- 只读接口（stats、today、学习历史）不写事件；看卡库列表、翻页不写事件。
- 课程学习卡（`/lesson-card`）和没有 generation 的弹窗不记录打开。
- 不写 Review Event、排程状态或 FSRS 数据。

注意：`phrase` 对搜索事件就是用户输入的搜索词；`metadata` 是调用方给的任意 JSON 对象，服务端不做字段白名单。现有调用方只放计数和开关（如 `readOnly`、`duplicateCount`、`scope`、`resultCount`）。

## 测试

`tests/integration/cardEngagement.test.js`（预检、统计、加入今日不移动文件；只能追加、删卡后事件保留），`tests/unit/planningSignalProvider.test.js`（关注分只改顺序、不改候选集），`tests/e2e/react-cards-factory.spec.js`（弹窗学习记录、今日列表、打开事件）。缺口：没有测试覆盖 409 幂等冲突和 `metadata` 的大小、内容。
