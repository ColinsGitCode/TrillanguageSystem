# 练一句

状态：当前实现 · 2026-12-10

个人工作区的小型表达练习：看一句中文场景，用日语或英语说出来，拿到一条反馈，再自己判断会不会。Cards Factory 首页的「今天练一句」从已有三语卡挑题；三语卡阅读页的「练一句」限定当前卡。日语和英语分别练习，不需要教材或复习记录。

## 规则

- 中文题目先发到浏览器，参考答案留在服务端。优先取目标语言的卡片例句及随附中文翻译；同一表达的换场景优先用另一条例句，用完后才请求 DeepSeek 拟新场景。
- 用户提交后先保存原始作答，再请求一条关键反馈。反馈失败可重试同一答案，不能覆盖原作答。反馈不包含分数或通过状态。
- 「能独立表达」「还要练」和「我不同意」由用户决定。最近 30 次已提交作答可以作为换场景再练的入口。
- 迁移 017 只新增 `sentence_practice_attempts` 和其索引。练习不读写复习排程、复习事件或队列，不修改卡片正文。未提交的题目不进历史记录。
- 练习 API 仅在个人工作区可用。课程开关关闭或素材根目录未配置时，只提供三语卡练习。课程历史不删除，关闭期间不显示，也不能续题、提交、重试或自评。

## 页面

- `/practice`：`app/routes/practice.tsx` → `app/features/practice/SentencePracticePage.tsx`，手机宽度可用。`/practice?card=<generationId>` 表示从某张卡进入。
- 保育园和生活日语的「还想练」清单链接到 `/practice?source=saved&scope=nursery` 或 `scope=life`。统计和出题使用相同范围，未指定时为 `all`。
- 入口 `PracticeEntry.tsx`：Cards Factory 首页的「今天练一句」，以及三语卡弹窗（非只读、有 generationId）里的「练一句」按钮。入口只在 `/api/runtime` 报告 owner 工作区时显示。
- 页面流程：选日语或英语 → 开始练习 → 看场景和中文题目 → 作答（≤500 字）→ 看反馈 → 点「能独立表达」或「还要练」，有反馈时可点「我不同意」（再点可取消）→「换个场景」。「练习记录」列出最近作答，每条可「换场景再练」。从卡进入但这张卡没有可用例句时，可「换一张卡」。

## 接口

`routes/sentencePractice.js` → `services/practice/sentencePracticeService.js`。所有 `/api/sentence-practice/*` 带 `Cache-Control: no-store`；工作区不是 owner 时返回 403 `PRACTICE_OWNER_ONLY`。

| 方法与路径 | 作用 |
|---|---|
| `GET /api/sentence-practice/saved-summary?scope=life` | 返回所选范围的可用状态、总数、日英可练数和分类数量。停用时 `enabled=false`，各项为零 |
| `POST /api/sentence-practice/prompts` | 出题。body `{language: 'ja' \| 'en', generationId?, previousId?, source?, scope?}`，返回 `{id, generationId, language, scene, cue}`，不含参考答案 |
| `POST /api/sentence-practice/:id/answer` | 提交作答 `{answer}` 并取反馈；同一答案再提交就是重试反馈 |
| `PATCH /api/sentence-practice/:id` | 自评 `{selfAssessment: 'independent' \| 'keep_practicing'}` 或异议 `{disputed: true \| false}` |
| `GET /api/sentence-practice/history` | 最近 30 条可见的已作答记录 |

错误码：`PRACTICE_SCOPE`（400），`PRACTICE_SAVED_DISABLED`、`PRACTICE_NO_SAVED`（404），`PRACTICE_LANGUAGE`、`PRACTICE_CARD_ID`、`PRACTICE_ANSWER`、`PRACTICE_ASSESSMENT`（400），`PRACTICE_NOT_FOUND`、`PRACTICE_NO_MATERIAL`（404），`PRACTICE_NEXT`、`PRACTICE_ALREADY_ANSWERED`、`PRACTICE_UNANSWERED`（409），`PRACTICE_EXPIRED`（410），`PRACTICE_SCENE_UNAVAILABLE`（503）。

## 怎么出题

- 清单新题（`source=saved`）：`lib/httpRuntime.js` 注入 `services/handbooks/savedPracticeSource.js`。只有手册模块读取标记和已发布课程包，练习模块只接收分类、课名、主题和主句、关联例句的中文提示与英日文本。不可用的课程不参与抽题。
- 三语卡新题：给了 `generationId` 就只用这张卡，否则随机取最多 40 张三语卡，用第一张有可用材料的。只用 `card_type = 'trilingual'` 的卡。
- 材料：用 `parseTrilingualMarkdown` 取目标语言部分的例句和中文翻译，去掉 ruby 读音、HTML 和 Markdown 符号；中文须含汉字，答案须含目标语言文字；按中文去重，最多 6 条。没有例句时退回整卡的中文与目标语言译文。都没有就 404 `PRACTICE_NO_MATERIAL`。第一题场景固定为「三语卡 · 例句场景」。
- 换场景（`previousId`）：上一题必须已作答且同语言，否则 409 `PRACTICE_NEXT`。先用这张卡还没用过的例句；都用过才请求 DeepSeek，生成 `{scene, cue, reference}`。结果要求中文题目含汉字、答案是目标语言、场景非空、题目未出现过、题目和场景里不含答案，否则 503。已用题目记在 `material_json.usedCues`，保留最近 10 个。

## 作答和反馈

- 答案去空白后 1–500 字。先写库，再请求反馈。已作答的题再提交不同文字 409，不覆盖。
- 同一题的并发提交合并成一次 DeepSeek 请求（进程内 `inFlight`）。
- DeepSeek 用 `generateJson`，超时 15 秒。反馈只接受 `feedback`、`suggestion` 两个字段，`feedback` ≤360 字；像「8 分」「80/100」这样的打分会被拒掉。失败时返回已保存的作答、`feedback: null`，界面显示「重试反馈」。
- 出题超过 1 天还没作答，提交时 410 `PRACTICE_EXPIRED`。

发给 DeepSeek 的内容：反馈时只有语言、本题场景、中文题目、参考例句和提交文本；拟新场景时只有语言、这张卡的目标表达、第一条例句和已用过的中文题目。不发送练习历史或其他卡片。

## 数据

表 `sentence_practice_attempts`（`database/migrations/017_sentence_practice.sql`，`database/schema.sql` 同步），每次出题一行：`id`（UUID）、`generation_id`（删卡时置空）、`language`、`material_json`（本卡材料和已用题目）、`scene`、`cue`、`reference_answer`、`created_at_utc`，作答后填 `answer`、`answered_at_utc`、`feedback`、`suggestion`、`self_assessment`、`disputed`。

未作答的题也会先存一行，但不进历史；下次出题时删除超过 1 天仍未作答的行。自评和异议可以改，取最新值。

## 边界

- 不读写 Review Event、排程状态、每日队列、卡片关注记录或卡片正文；单元测试比对这些表前后不变。
- 不打分，不给通过 / 不通过；DeepSeek 不决定复习。
- 参考答案不出现在出题响应里。

## 测试

`tests/unit/sentencePractice.test.js`（两种语言出题不泄露参考答案、只有作答进历史、先存后问、并发合并、不覆盖、打分回复被拒、失败可重试、不改学习相关表），`tests/e2e/sentence-practice.spec.js`（首页流程、手机宽度从卡进入）。端到端测试在 `E2E_TEST_MODE` 下用固定反馈，不调用线上模型。缺口：没有测试覆盖非 owner 工作区的 403、1 天过期的 410，以及例句用完后由 DeepSeek 拟场景和失败时的 503。
