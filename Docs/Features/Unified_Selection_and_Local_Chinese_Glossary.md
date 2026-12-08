# 英日统一选区与本地中文释义

状态：Implemented · 2026-08-09 上下文消歧与多义词候选

## 1. 目标

学习卡片中的英文和日文正文使用同一套选区工作流：

1. 用户选择英文、日文词语或句子；
2. 页面在同一个选区工具条中显示简明中文释义；
3. 用户继续执行标记、复制、朗读、知识点查找或生成卡片；
4. 本地没有释义时，用户可以手动填写，或显式请求 DeepSeek 生成候选；
5. DeepSeek 候选必须由用户确认后才能进入本地词库。

本能力只辅助理解选区，不改变卡片正文、annotation、pronunciation、KG、Study Item、Review Event 或 FSRS 状态。

## 2. 交互基线

- 英文与日文共用 `.card-selection-toolbar`，不再维护两套操作入口。
- 日语注音 Tooltip 只负责快速显示读音；单击不会抢占文本选择。
- 双击已确认的日语 pronunciation token 会选择整个词语，再打开统一工具条。
- 手动拖选日语文字与英文拖选行为一致。
- 选区必须位于同一个标题、段落或列表项内；跨区块选择会立即清除，避免把整张卡误当成一个查询词条。
- 右键位于已有合法选区内时保留该选区；右键位于选区外时，英文按鼠标下的完整单词重选，日语按已确认的 pronunciation token 整词重选。
- 无法得到合法词语或句子时不显示应用内右键菜单，也不保留旧的蓝色大选区。
- 选区与 pronunciation token 相交时，页面可确定该内容来自日语投影，因此纯汉字也直接按日语处理。
- 脱离日语投影的纯汉字仍可能是中文或日文，继续要求用户明确语言，禁止猜测。
- 工具条最大宽度为桌面视口减去 16px，内容不足时仍保持单行；内容较多时换行，所有操作必须留在视口内。

## 3. 中文释义来源

本地查询按以下顺序执行，命中即停止：

1. 当前卡片中的英文/日文例句及其中文译文；
2. 已确认的教材表达及其中文提示；
3. `local_glossary_entries` 中的人工确认词条；
4. `local_dictionary_entries` 中的版本化本地词典，其中直接日中/英中来源优先，JMdict→ECDICT 英中桥接只作低可信兜底；
5. 最近 200 张历史卡片中的完全一致表达；
6. 未命中。

查询是只读操作。打开工具条、切换选区和重复查询都不得创建词条或 AI proposal。

本地词典是独立的只读事实层，不与人工词库混用。词典命中可以返回简短中文释义、日语读音、词性、辞书形和词典版本；用户不能直接编辑词典行，只能通过人工词库覆盖某个词条。查询过程不写入词典表。

本地词典不得把“数据库中最早的一条”当成唯一答案。选区查询同时携带所在语义区块（最多 400 个 code point）和日语 pronunciation token 的已确认读音：

- 日语优先匹配相同读音，用于区分 `本（ほん）` 与 `本（もと）`；
- 英语可使用相邻词做保守词性提示，例如 `public schedule` 优先形容词义；
- 多个不同义项同时存在时返回最多 4 个候选，工具条显示当前义项、来源和可信度，并允许用户切换；日语候选优先保留至少一个不同读音，避免同读义项挤掉同形异读词；
- 中文维基词典日语导出的直接中文释义优先于 JMdict 英文桥接，默认显示“需核对”，保留读音、词性、义项 ID 和来源页面；
- JMdict 经英文释义再匹配 ECDICT 中文的结果属于桥接候选，固定显示为“低可信”，不能冒充确定答案；
- 启动词典与读音/上下文精确匹配可显示“高可信”；其余本地词典结果默认“需核对”。

## 4. 本地规范化

- 英文使用 NFKC、大小写归一和保守的复数/时态候选别名。
- 日文复用现有 Kuromoji 分析器，保守提取辞书形；例如 `食べた` 可查询 `食べる`。
- 分析器不可用时自动降级为表面文本完全匹配。
- 分析结果只是查询候选，不自动写入词典，也不改变 pronunciation token。
- 不确定义项使用 `sense_key` 隔离；人工更正日语词时可按 `reading:<假名>` 保存，避免一个读音的更正覆盖同形异读词。

## 5. 人工词条

`local_glossary_entries` 保存用户确认的简明中文释义：

- 支持新建、编辑、软归档；
- 使用 `version` 做乐观并发控制；
- 活跃词条的 `(language, normalized_form, sense_key)` 唯一；
- `source_kind` 仅允许 `manual`、`llm-confirmed`、`imported`；
- 释义最长 120 个 Unicode code point；
- 词条不拥有学习调度或知识图谱状态。

## 6. DeepSeek 候选

DeepSeek 不参与普通查询。只有用户点击“AI 候选”时才调用：

1. 服务端只发送选区、语言以及页面标题与当前语义区块拼成的最多 200 字符上下文用于消歧；
2. 不发送整张卡片正文；
3. 返回值先写入 `local_glossary_proposals`，状态为 `pending`；
4. 用户可编辑中文释义；
5. 点击确认后才创建 `llm-confirmed` 词条；
6. 取消会把 proposal 标为 `rejected`；
7. 模型、prompt 版本、响应哈希和 token usage 留作审计，不保存完整模型原文。

服务端默认关闭该能力：`LOCAL_GLOSSARY_LLM_ENABLED=0`（2026-12-05 起代码默认开启，与线上一致；见 CLAUDE.md 的功能开关说明）。本地 owner Compose 可显式开启；关闭时返回 `LOCAL_GLOSSARY_LLM_DISABLED`，不得自动降级成其它远端模型。

## 7. 数据与 API

Migration `013_local_glossary.sql` 新增：

- `local_glossary_entries`：人工确认后的活动/归档词条；
- `local_glossary_proposals`：DeepSeek 候选与人工裁决审计。

Migration `014_local_dictionary.sql` 新增 `local_dictionary_entries`。仓库内的 `database/seeds/local-en-ja-zh-v2.json` 是一份原创简明启动词典（作为该表的种子数据，与 schema 一起版本化），不包含第三方词典内容；新启动版本写入后会把同一来源的旧版本标为 `retired`。

授权的第三方词典通过 `npm run dictionary:import:open` 导入，默认先 dry-run：

```bash
npm run dictionary:import:open -- \
  --source=ecdict --file=/path/ecdict.csv --scope=common
npm run dictionary:import:open -- \
  --source=jmdict --file=/path/jmdict.json --ecdict-file=/path/ecdict.csv
npm run dictionary:import:open -- \
  --source=zhwiktionary --file=/path/kaikki.org-dictionary-日本語.jsonl
```

确认条目数量、许可和版本后，增加 `--apply` 才写入 SQLite。ECDICT 提供英语词条、词性和中文翻译；中文维基词典日语导出提供直接的日语表记、读音、词性和中文义项，不经过英语中转。导入时使用 `opencc-js` 把繁体释义转换为简体，并把转换规则写入来源元数据；页面标记为“中文维基词典 · 直接日中”且默认“需核对”。JMdict-Simplified 只保留能与 ECDICT 英文释义**精确对应**的首个中文简释。没有可靠中文对应的日语词条直接跳过，不把英文释义冒充中文。经英语桥接的日语结果固定标记为“低可信度”；ECDICT 结果默认“需核对”，只有被上下文词性明确命中或由精选启动词典覆盖时才可升为“高可信”。

外部原始文件不进入 Git，也不复制进应用镜像；每条导入记录把 `source_id`、输入文件 SHA-256、来源 URL、许可和 `dictionary_version` 写入词典表，便于审计、升级和重建。更新时导入新的版本，同一来源的旧版本会标记为 `retired`，保留审计记录但不再参与查询；查询仍按现有的人工词条优先、本地词典兜底规则执行。

来源与许可：

- ECDICT：[upstream repository](https://github.com/skywind3000/ECDICT)，仓库声明 MIT；由于其数据来自多个上游，重新分发前仍需保留并复核上游 notices。
- JMdict：[EDRDG license](https://www.edrdg.org/edrdg/licence.html) 与 [JMdict documentation](https://www.edrdg.org/jmdict/edict_doc_depr.html)；采用 CC BY-SA 4.0 / EDRDG 条款，更新时保留署名和许可信息。
- 中文维基词典日语导出：[Kaikki Japanese extraction](https://kaikki.org/zhwiktionary/日語/index.html)；文本继承中文维基词典的 CC BY-SA 4.0 / GFDL。导入记录必须保留 Kaikki URL、中文维基词典词条 URL、文件 SHA-256 和许可，不把原始 JSONL 提交到 Git。

HTTP contract：

- `GET /api/local-glossary/lookup?text=&language=&generationId=&reading=&context=`，其中 `reading` 与 `context` 可选；
- `GET /api/local-glossary/lookup` 返回 `sourceKind=dictionary` 时，同时提供 `reading`、`partOfSpeech`、`lemma`、`senseKey`、`sourceDetail`、`matchReason`、`confidence` 和 `dictionaryVersion`；
- 多义词通过 `alternatives` 返回最多 4 个同结构候选，查询仍然保持只读；
- `GET /api/local-glossary/entries`；
- `GET /api/local-glossary/catalog`：返回人工词条状态计数和只读词典来源/版本/条目数；
- `POST /api/local-glossary/entries`；
- `PATCH /api/local-glossary/entries/:id`；
- `DELETE /api/local-glossary/entries/:id`；
- `POST /api/local-glossary/entries/:id/restore`；
- `POST /api/local-glossary/proposals`；
- `POST /api/local-glossary/proposals/:id/accept`；
- `POST /api/local-glossary/proposals/:id/reject`。

## 8. 所有权边界

- `services/localGlossary`：规范化、分层查询、人工词条和 AI proposal 工作流；
- `services/storage/db/localGlossary.js`：SQLite 行映射与原子写入；
- `services/storage/db/localDictionary.js`：只读词典查询与版本化导入；
- `services/storage/db/localDictionaryCatalog.js`：启动词典的格式校验与加载（数据库初始化时写入）；
- `routes/localGlossary.js`：薄 HTTP adapter；
- `SelectionGlossaryInline.tsx`：选区工具条中的查询、人工编辑和候选确认；
- `PronunciationCardContent.tsx`：日语 hover 读音与整词选择，不保存中文释义。

本能力不得写入：

- `card_annotations`；
- pronunciation tables；
- `kg_*`；
- `study_items`；
- learning queue/session/review/schedule tables；
- `audio_files` 或生成任务。

## 9. 测试门禁

- 单元测试覆盖英文别名、日语辞书形、当前卡只读命中、人工 CRUD、proposal 确认和关闭开关；
- 单元和集成测试覆盖本地词典英文短语、上下文词性、日语读音消歧、日语辞书形候选、多义词列表、桥接低可信以及查询零写入；
- 集成测试覆盖真实 Express contract、零写入查询和禁用时 fail-closed；
- Cards Factory E2E 覆盖英文/日文共用工具条、本地中文释义、零自动 proposal、纯汉字日语上下文识别和视口不溢出；
- lint、React typecheck、unit、integration、architecture、build、smoke 和 Compose health 必须通过。

自动化测试使用 mock DeepSeek，不证明真实模型翻译质量。真实候选只能由用户显式触发并人工确认。

## 10. 后续扩展

- `/dictionary` 已提供独立的本地词典管理页面，用于检索、新建/编辑人工覆盖、软归档/恢复，并只读展示导入来源；外部大词典的实际导入仍由受控 CLI 完成；
- 将教材人工确认结果批量导入为 `imported` 词条；
- 基于真实使用数据评估是否需要更完整的英语词形分析器；
- 中文释义可作为未来学习提示信号，但不得直接成为 FSRS 调度事实。

## 附：自 CLAUDE.md 移入的实现细节（2026-12-04）

以下段落原样摘自 2026-12-04 精简前的 `CLAUDE.md`，保留英文原文。规则摘要仍在 `CLAUDE.md`，这里保存完整细节和依据；两者冲突时以 `CLAUDE.md` 和代码为准。

- Local Chinese-gloss lookup is read-only and local-first: current-card exact translations, textbook expressions, confirmed local entries, versioned local dictionary entries, then exact recent-card history. Human-confirmed entries always outrank dictionary results. Inside the dictionary layer, curated entries and direct Japanese-to-Chinese Wiktionary evidence rank before the JMdict-to-ECDICT English bridge; bridge results remain low-confidence fallbacks. Dictionary lookup receives a bounded semantic-block context and the accepted pronunciation reading when available; it ranks all matching senses instead of taking the first row, and returns bounded alternatives with visible source and confidence. It must never call DeepSeek or persist data during lookup. A Japanese selection that ends in an inflected word (落ち着いて, 乱れています, 受診しました, 活発な) is also looked up by its dictionary form, after the form as written. Card and textbook sources keep the narrower verb-plus-auxiliary rule, because deinflecting them as broadly gave 楽しい the textbook translation of 楽しかった. `LOCAL_GLOSSARY_LLM_ENABLED` controls the explicit proposal and contextual-explanation endpoints; proposals remain pending and editable until a user accepts them into `local_glossary_entries`.

- Open local dictionaries are imported only through `scripts/import/importOpenDictionaries.js`. Dry-run is the default; `--apply` is required for SQLite writes. ECDICT provides English-to-Chinese entries. The Chinese Wiktionary Japanese extraction provides direct Japanese-to-Chinese entries; import normalizes its Traditional Chinese glosses to Simplified Chinese with `opencc-js` and records that transform in `source_ref_json`. It must retain its CC BY-SA/GFDL attribution URL and input hash. Japanese JMdict-Simplified entries use only the first exact English-to-ECDICT Chinese mapping, are always shown as low confidence, and retain both JMdict and ECDICT source hashes, URLs, and licenses. Importing a new source version retires previous active versions for that source; it never deletes audit rows or overrides confirmed local entries. The curated starter dictionary follows the same retirement rule when its version changes. External dictionary files stay outside Git and application images.

- DIC-R2 disambiguation is deterministic and LLM-free. Context ranking infers a part of speech from English cue words (infinitive/modal/pronoun to verb, linking verb and degree adverb to adjective, determiner and preposition to noun, determiner plus a following non-verb to attributive adjective) and from the Japanese particle after the term (`する` to verb, `な` to adjective, case particles to noun); when no cue is confident it returns null and the deterministic order is preserved. Part-of-speech tags are compared as tokenized tag sets so ECDICT `n.`/`vt.`, JMdict `n, vs, vt`/`adj-i` and traditional `名詞`/`動詞` all match. A context match may raise confidence, but an English-pivoted JMdict bridge gloss stays low confidence regardless.

- `local_glossary_lookup_events` records DIC-R2 usage facts and is append-only, enforced by update/delete-blocking triggers. It stores the selected short term because the problem-term list needs it, but has no surrounding context, snippet, or sentence column; source details, match reasons and sense keys are server-allowlisted instead of copied from arbitrary client text. `GET /api/local-glossary/lookup` stays write-free; only an explicit `POST /api/local-glossary/feedback` records a `shown`/`rejected`/`switched`/`corrected` outcome, and each resolved selection reports `shown` once. Statistics report action-level interventions rather than a misleading query-level error rate. `GET /api/local-glossary/feedback/stats` is a read-only projection that ranks terms the user had to fix; it must not become an analytics pipeline.

- `scripts/maintenance/dicR2Observation.js` is the read-only before/after accuracy gate over `scripts/maintenance/fixtures/dicR2EvaluationCases.json`; see `Docs/TestReports/Local_Dictionary_DIC_R2_Observation_20260810.md`.

- `/dictionary` is the desktop management surface. It edits only `local_glossary_entries`; imported `local_dictionary_entries` stay read-only and are shown only as source/version/count metadata. Archive/restore uses optimistic versions, and an imported dictionary upgrade must not rewrite manual overrides.

The CardModal selection toolbar uses a compact summary plus expandable reading details. Word/clause/sentence scope changes use the same visible-text annotation projection, keep the original occurrence, and exclude ruby readings and audio controls. `SelectionMenuActions`, `SelectionExtraControls`, and `SelectionNoteEditor` load on demand. Reading notes use the existing `card_annotations` contract; selecting an existing note opens its editor. Candidate-gloss switching affects the current view; explicit correction saves a reusable local glossary entry.

`GET /api/local-glossary/capabilities` reports availability of contextual explanations. `POST /api/local-glossary/explain` runs only after an explicit click and when `LOCAL_GLOSSARY_LLM_ENABLED=1`; it validates bounded text/context, calls DeepSeek, and returns an ephemeral explanation without writing glossary proposals, annotations, or learning data. It follows sandbox high-cost authorization and generation quotas. The client cancels obsolete requests when the selection changes. Explain requests are distinct from the existing persistent AI glossary-proposal workflow.
