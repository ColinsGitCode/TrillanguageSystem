# 私人日语课程包：发布、验收和回退

个人区「学习 → 保育园日语」打开 `/handbook/nursery/lessons`。原链接 `/handbook/nursery` 仍直接打开第一课；原有题目锚点和 v1 音频 URL 保留。开关仍为 `NURSERY_HANDBOOK_ENABLED`。浏览只读，不自动产生学习记录或复习任务。

## 个人「还想练」

展开学习项，点「还想练」。在另一台设备打开同一个个人工作区，从课程目录或课程页进入 `/handbook/nursery/saved` 即可找回；点中文提示回到并展开原句。标记仅在用户明确操作时改变，播放、浏览和打开清单不会写入。清单不代表已掌握，不加入「今日学习」。

迁移 018 新增独立 SQLite 表 `nursery_practice_marks`。组合主键是稳定的「课程 slug + 单元 ID」，没有课程版本、设备 ID、原句或学习排程外键。发布修订时保留同一句的单元 ID，切勿把废弃 ID 复用给另一句。撤课或移除条目不会删除旧标记，清单显示暂不可用，允许主动移除。打开或刷新另一端可见最新状态，不是实时协同。

部署前保留 SQLite 在线快照并在副本试跑迁移；在空目录恢复后可检查迁移版本、表结构与标记行数。回退优先恢复旧 viewer 镜像，保留新增表和之后的业务写入；不要为了撤掉界面覆盖生产数据库。

## 准备课程

在 Git 外创建一份 UTF-8 `lesson.json` 和同目录的 `audio/`。格式见 `services/handbooks/lessonLibrary.js`，虚构样例见 `tests/unit/nurseryLessons.test.js`。必填：format（nursery-lesson/v1）、slug、title、intro、order 和 units。每项填写 id、kind（词汇/句型/表达/练习）、topic、cue、ja、reading、note、audio；originalZh 可选。场景课可给每项加 speaker：teacher（老师说，听懂就行）或 parent（你说，要会开口）；不填则不显示，旧课照常可用。文件名为「稳定单元 ID-normal.wav」与「稳定单元 ID-slow.wav」，audio.normal/slow 分别记录 sha256、bytes。用校对后的日语原句合成两档单声道 PCM16 音频；发布前检查读音、语体、句子对应及真实播放。不要在仓库、客户端 bundle 或静态目录存放私有内容。

目录分「场景与表达」「语法」两组，slug 以 `grammar-` 开头的课归入语法组，其余归入场景组；每组按 order、再按 slug 排序，并各自从第 01 课编号，所以新增场景课不会改变语法课的编号。课程页顶部和完整学习卡的标签使用同一编号。

查看课程或切卡时，编号和「下一课」只查询同一课程集、同一分组。每次请求读取当前启用的版本指针；相邻课程只复用校验过的排序和标题，不缓存卡片正文。通过下文工具发布、撤回或切回旧版后，无需清缓存或重启 viewer。

课程页可「整课连播」：按页面顺序用正常或慢速把每句播一遍，播放时标出当前句；点任一单句的朗读或打开学习卡即停止。打开过答案、播放过或看过学习卡的句子记为「本机已看」，只存在这台设备的浏览器里，不发送到服务器；目录据此显示每课进度条。目录上的「还想练 N」来自服务器上的标记，各设备一致。

可选：只在需要例句卡的学习项添加 `studyCard: { front, pattern, contrast }`，三项均为不超过 500 字符的纯文本。正面用中文提出回想任务，答案复用原句、读音、双速音频、用法和原标记。没有此字段的学习项仍按原样展示。课程内的 `#card-<id>` 可直达回想面；清单原有的答案锚点不变。这是课程内的练习，不生成 Cards Factory 卡片，也不加入学习排程。

## 发布一课

在 X86-MAC 源仓库运行，ROOT 指向宿主机实际教材素材根，不是 viewer 内挂载路径。PACK 是 Git 外的待发布包。写操作由宿主机 CLI 执行，viewer 的挂载仍然只读。示例中的变量由操作者填入：

```sh
node scripts/handbooks/lessonPack.js check "$PACK"
node scripts/handbooks/lessonPack.js publish "$ROOT" "$SLUG" "$DIGEST" "$PACK"
```

先审阅 check 输出的 slug、单元数、内容摘要，再用该摘要发布。校验覆盖字段、重复 ID、文件路径、两个音频的校验值、WAV 格式与慢速时长。发布到不可变版本目录，校验完成后才原子切换该课指针；同一课并发发布会拒绝。保留输出的 previous、active 用于回退。内容包不是教材 Track，不运行教材导入、数据库迁移或 Docker 重建。

## 验收与恢复

目录与课程为私有、不可缓存的动态读请求。验证目录、题目揭晓、两档音频、Range 206 和原书签。独立发布新课不改动其他课；旧标签页引用已退役版本时音频会被拒绝，刷新后读取现行版本。无法校验的课程不在目录中展示；原版第一课保留故障回退。

```sh
node scripts/handbooks/lessonPack.js activate "$ROOT" "$SLUG" "$PREVIOUS_DIGEST"
node scripts/handbooks/lessonPack.js withdraw "$ROOT" "$SLUG" "$CURRENT_DIGEST"
```

两条命令分别用于切回保留的旧版本、撤下当前课；不是依次执行。撤回后该课的正式页面及音频均不再提供（原版 30 句的兼容地址除外）。不要删除旧版本。备份教材素材根下 personal-handbooks/nursery 的完整目录，包含 library-v1 的 active、releases 以及首课旧版资源；在空目录恢复后重新检查课程数、版本摘要和音频。若出现遗留发布锁，应先确认没有活跃发布进程，不要无条件清锁。

## 课程中的完整学习卡

学习项可选使用 `fullCard`（与 `studyCard` 互斥）。提供 title、point、structure、scene、usage、mistakes，以及 examples（首例必须是当前项，以同课学习项 id 和中文译文 zh 引用）。例句、读音与音频取自该课程的现行版本。发布前用 lessonPack check 检查，保留旧版本供回退。

title 写成「日语：中文」，手机上日语和中文分两行显示。structure 用「＋」分隔各部分，弹窗摘要把每一部分作为不会断开的一块显示。usage 在卡上显示为「怎么用」。

从课内「打开完整学习卡」使用卡库同一弹窗；无弹层支持时链接可独立打开。卡头显示课程编号和「第 N / M 句」，卡底可按本课顺序切换上一句、下一句，并注明来源；关闭后回到最后看的那一句。私有校对卡只读，提供选区复制、词典与朗读，不创建 generation 或学习队列，也不提供依赖卡库记录的高亮、笔记或删除。

## 生活日语

成人生活场景从个人区「生活日语」进入（`/handbook/life/lessons`）。复用同一份发布工具、备份、所有者限制和 handbook 开关。仅新课使用 `life-` 开头的稳定 slug；它决定所属目录，不要改动已有课程的 slug。生活和保育园的目录、收藏视图、下一课和浏览器阅读进度分开。发布时只使用匿名学习示例，不存问诊答案或个人病历。新课的内容回退使用 `withdraw ROOT SLUG ACTIVE_DIGEST`；若回退到不识别新目录的 viewer，先撤下生活课以免出现在旧目录。

### 场景课三语学习卡

新编场景课在每个例句源单元保存 `parallel: { en, ruby }`。ruby 是按日文原文顺序排列的数组：普通假名和标点用字符串，汉字词用 `{ base, reading }`；例如「読める」为 `[{"base":"読","reading":"よ"},"める"]`。不可存 HTML，重建的表层文本须逐字等于 `ja`。英文译文写完整句，避免从中文反推或补写性别、时态、诊断。为每个译文随包提供 `audio/<id>-en.wav`（单声道 PCM16）和 `audio.en` 的字节数、SHA-256；保留原日文两档录音。主句与关联例句通过同一单元 ID 引用，不复制翻译。旧包可直接激活回退。校验查看真实 ruby/rt、注音开关、每个关联例句的英语按钮及音频地址，不能用网页出现假名或按钮代替播放验收。
