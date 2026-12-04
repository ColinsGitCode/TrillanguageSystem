# 保育园日语手册

状态：当前实现 · 2026-12-05

个人工作区里的私人日语课程：看中文提示回想日语，展开看原句、读音、用法，听正常和慢速录音；可标「还想练」，部分句子可打开完整学习卡。课程内容不在仓库里。发布、验收、回退见 [私人日语课程包](../Operations/Nursery_Lesson_Packs.md)。

## 页面和地址

- `/handbook/nursery/lessons` 课程目录；`/lessons/<slug>` 一课（`#card-<id>` 直达某句）；`/saved` 还想练清单。
- `/handbook/nursery` 旧入口：有 `core-30` 课就显示它，否则显示固定哈希的原版 30 句页。
- `/lessons/<slug>/audio/<digest>/<id>-normal.wav`（或 `-slow`）音频；`/lessons/<slug>/cards/<id>` 学习卡 JSON。
- `/lesson-card/<slug>/<id>` 完整学习卡，React 页面。

服务端在 `routes/nurseryHandbook.js`，由 `lib/httpRuntime.js` 挂在工作区访问中间件之后。

## 开关

`nurseryEnabled()`（`services/handbooks/nursery.js`）要求 owner 工作区且 `NURSERY_HANDBOOK_ENABLED=true`，否则 `/handbook/nursery/*` 和 `/lesson-card/*` 在读文件前就 404。默认 `false`。页面、音频、接口都是 `Cache-Control: private, no-store`，只有带哈希的样式文件可长期缓存。

## 课程数据

位于 `TEXTBOOK_SOURCE_ROOT`（容器内只读挂载）下 `personal-handbooks/nursery/library-v1/`：`active/<slug>.json` 只写 `{"digest": "..."}`，指向 `releases/<slug>/<digest>/` 里的 `lesson.json` 和 `audio/`。digest 是 `lesson.json` 原始字节的 SHA-256。

`services/handbooks/lessonLibrary.js` 每次读都重新校验：JSON 哈希等于目录名，每个音频的 sha256 和字节数与包内记录一致，路径经 realpath 检查，符号链接和越界都拒绝。一课损坏只让它从目录消失。音频地址带 digest，不是现行版本就 404，所以课程更新后旧标签页需刷新。音频支持单段 Range（206），其他 Range 返回 416。

写入只能用宿主机命令 `scripts/handbooks/lessonPack.js`：先在临时目录校验，再改名成不可变版本目录，最后原子替换指针；每课有锁防并发。

## 课程包格式 `nursery-lesson/v1`

`validateLesson()` 检查：

- 顶层 `format`、`slug`（小写字母数字和连字符，≤48）、`title`（≤100）、`intro`（≤500）、整数 `order`、`units`（1–200）；文件 ≤512 KB。
- 每项 `id`（同 slug 规则，课内唯一）、`kind`（表达 / 词汇 / 句型 / 练习）、`topic`（≤100）、`cue`、`ja`、`reading`、`note`（≤1500）；可选 `originalZh`、`speaker`（`teacher` / `parent`）；`audio.normal`、`audio.slow` 各有 sha256 和 bytes（≤4 MB）。
- 可选 `studyCard: {front, pattern, contrast}`（≤500），显示为回想卡。
- 可选 `fullCard`，与 `studyCard` 互斥：`title`、`point`、`structure`、`scene`、`usage`（≤500），`mistakes` 1–5 条，`examples` 1–4 条 `{id, zh}`，第一条是本项，id 须在本课且不重复。

`lessonPack.js check` 还要求 WAV 为单声道 PCM16、8–96 kHz、字节数相符、慢速比正常长。

## 页面和内联脚本

目录、课程页、清单由 `lessonViews.js`、`lessonShell.js` 在服务端拼成 HTML，文本都经 `escape()`，没有 React。样式取 `app/styles` 的 tokens、shell、page-header、nursery-handbook，合成 `/handbook/nursery/assets/<hash>.css`。

交互是内联 `<script>`，CSP 不开 `unsafe-inline`，按 SHA-256 放行：主题（`lessonShell.js` 的 `theme`）、播放器（`nurseryPlayer.js`，哈希 `nurseryAudio.scriptHash`）、还想练（`markControls.js` 的 `markHash`）、目录进度（`catalogProgress.js` 的 `progressHash`）、学习卡弹层（`fullCard.js` 的 `hash`）。除主题字符串外，每个脚本是自包含函数，模块加载时转成 `'(' + fn.toString() + ')();'` 并算出 base64 哈希，路由里 `shellPolicy()`、`playable()` 把用到的哈希拼进 `script-src`。改已有脚本，哈希会自动跟着变。开发者要做的：

- 函数里不引用模块变量或 import，转成文本后它们不存在；
- 插入时用 `html.replace('</main>', () => ...)`，免得 `$` 被当成替换模式；
- 新增脚本要导出哈希、加进对应路由的策略，并在测试里断言页面每段 `<script>` 都被放行；
- 只在需要时加 `connect-src 'self'`（标记）或 `frame-src 'self'`（学习卡弹层）。其余固定为 `default-src 'none'`、`style-src 'self'`、`media-src 'self'`、`frame-ancestors 'none'`。

## 完整学习卡

带 `fullCard` 的句子有「学习卡」链接。`fullCard.js` 的脚本把它开在 `<dialog>` 里的 iframe 中；不支持 `showModal` 时按普通链接打开。

`app/routes.ts` 把 `/lesson-card/:slug/:id` 映射到 `routes/_index.tsx`（id `lesson-card`），它懒加载 `app/features/card-modal/LessonCardHost.tsx`。Host 取 `.../cards/<id>`：`fullCard.project()` 把 fullCard 转成已转义的 Markdown 和音频地址表，附课程编号、第 N / M 句和前后句。Host 以 `grammar_ja`、`readOnly` 和 `lessonSource` 打开 `CardModal`。有 `lessonSource` 时，CardModal 不请求卡库，顶部先显示本句及「老师说 / 你说」，提供「显示注音」「遮住中文」开关，可翻上一句、下一句；没有 CONTENT / INTEL 页签、高亮、笔记、删除，也没有 generationId，不记打开事件。关闭时用 `postMessage({type: 'handbook:close-card', id})` 通知课程页滚回最后看的那句。

`/lesson-card` 先经 nursery 路由的开关和 `frame-ancestors 'self'`，React Router 再追加常规文档策略（`app/lib/document-policy.mjs`），两条同时生效。

## 场景课和语法课

slug 以 `grammar-` 开头为语法课，其余为场景课。目录分两组，各按 `order`、`slug` 排序并各从第 01 课编号（`lessonViews.groupLessons`、`lessonPlace`）。

学习卡「核心结构」由 `app/features/card-modal/card-layout.mjs` 的 `structurePatterns()` 识别，`CardReadingAids.tsx` 的 `GrammarSummaryStrip` 显示（课程卡传 `segmented`）：

- 场景课写 1–2 个可复用句型 `「句型」：中文意思`，用 `；` 连接；动词、形容词空位写 `～`，名词空位写中文标签并用 `＋` 连接，如 `「～てもいいですか」：可以……吗；「东西＋をください」：请给我……`。整串都符合时，一行一个句型和意思。
- 语法课保持 `A ＋ B → C`。有一段不符合上面的格式，`structurePatterns()` 就返回 null，界面按 `＋` 切成不断行的小块。

判断只看字符串，不看 slug。

## 服务器存什么，浏览器存什么

服务器只存「还想练」：表 `nursery_practice_marks`（`database/schema.sql`、迁移 018），主键 `(lesson_slug, unit_id)`，另有 `marked_at_utc` 和 `mark_token`（UUID），不存版本、原句或设备。读写在 `services/handbooks/practiceMarks.js`，只在 owner 进程创建。

- `PUT /handbook/nursery/saved/<slug>/<id>`：该句须在现行版本，否则 404；新建 201，已有 200。
- `DELETE` 同地址：须带 `If-Match: "<token>"`，缺 428，不符 412（别的设备改过），本来没有也算成功。
- 都要带 `X-Nursery-Action: practice-mark`；有 `Sec-Fetch-Site` 时须为 `same-origin`，否则 403。
- 标记库读失败时课程照常显示，只是没有标记按钮。

浏览器 localStorage 存：`three-lans-nursery-seen-v1`（每课看过的句子：展开、播放、打开学习卡都算）、`three-lans-nursery-last-v1`（目录「接着学」用）、学习卡的两个开关、主题。不发给服务器。

## 边界

- 浏览、播放不写服务器；「还想练」只写 `nursery_practice_marks`，不建卡片、Study Item、复习队列或排程。
- viewer 不写课程目录，发布只在宿主机用 `lessonPack.js`。
- 私人课程文本和音频不进 Git、客户端 bundle 或 `public/`；测试只用虚构样例。
- 校验不通过就拒绝，不退回未校验的内容；内联脚本不放开 `unsafe-inline`。
- 学习卡只读，不建 generation，不进学习排程。

## 测试

`tests/unit/nurseryHandbook.test.js`（原版页和音频的固定哈希、Range、开关），`tests/unit/nurseryLessons.test.js`（发布、回退、撤回、转义、标记、学习卡、分组编号、speaker、进度只在本机、目录页内联脚本哈希），`tests/unit/cardLayout.test.js`（`structurePatterns`）。缺口：没有端到端测试覆盖课程页和 `/lesson-card` 弹层；课程页和清单页没有「每段内联脚本都被放行」的断言。
