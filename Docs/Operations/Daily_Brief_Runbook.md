# 每日时政运维手册

状态：现行 · 2026-12-15

每日时政的生成、定时任务、补跑、撤下和排障。页面、接口和文件格式见 [Daily_Brief](../Features/Daily_Brief.md)。下面的命令都在 X86-MAC 上运行。综述是私有新闻内容：排障时只看状态、条数和报错，不要把正文贴到别处。

## 1. 组成

| 部分 | 位置 | 说明 |
|---|---|---|
| 生成脚本 | `scripts/brief/generateDailyBrief.js` | 在 Git 里 |
| 包装脚本 | `/Users/colin/ThreeLANS/bin/run-daily-brief.sh` | 不在 Git，权限 0700，内容见下 |
| 定时任务 | `~/Library/LaunchAgents/com.colin.threelans.daily-brief.plist` | 每天 07:50（X86-MAC 时区为 JST） |
| 日志 | `/Users/colin/ThreeLANS/logs/daily-brief.log`、`daily-brief.err.log` | 正常输出一行 JSON；警告和报错在 err |
| 输出目录 | `/Users/colin/ThreeLANS/textbook_sources/daily-briefs/` | 目录 0700，文件 0600，容器里只读挂载为 `/media/textbooks/daily-briefs` |

包装脚本的内容（不含密钥，密钥由 `--env-file` 从运行目录 `.env` 读入）：

    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
    exec "/usr/local/bin/node" "/Users/colin/ThreeLANS/source-repository/scripts/brief/generateDailyBrief.js" \
      --env-file "/Users/colin/ThreeLANS/app/.env" \
      --out-root "/Users/colin/ThreeLANS/textbook_sources/daily-briefs" \
      --prewarm-url "http://127.0.0.1:3010/api/tts/selection/prewarm"

**生成脚本直接从代码目录运行。** 这和异地备份不同：备份工具是固定副本，这里不是。推送到 `source-repository` 后，下一次 07:50 就用新代码，不需要部署。所以改了 `scripts/brief/` 或它用到的模块（`services/dailyBrief/`、`services/llm/`、`lib/serverConfig.js`）以后，先按第 4 节试跑一次。

包装脚本不转发参数。要用 `--date`、`--force` 等参数时，直接用 node 运行（见第 4 节）。

## 2. 每次运行做什么

1. **跳过已有的一期**：当天文件已存在时只输出 `{"status":"skipped_existing",...}`，什么都不改。加 `--force` 才会覆盖。
2. **抓新闻**：
   - NHK 政治 RSS（`news.web.nhk/n-data/conf/na/rss/cat4.xml`，最多 18 条）是必需的，抓不到整次失败。
   - BBC Asia RSS、BBC World RSS（各 15 条）和 BBC 日本专题页（8 条）是可选的，失败当作空。
   - 每次请求超时 15 秒。
3. **调用 DeepSeek**：
   - 通过 `services/llm/deepseekService.generateJson`，模型和思考模式取 `.env` 的 `DEEPSEEK_MODEL`、`DEEPSEEK_THINKING`，temperature 0.2，超时 180 秒。
   - 提示要求：只用抓到的内容，中立归因；选 4–5 条要闻；原句逐字引自 NHK 条目，不超过 120 字；英文标题不超过 160 字；6–8 个政治词汇；2 条后续关注。
4. **链接核对**（`stripInvalidUrls`）：
   - 来源链接只保留当天抓到的 NHK/BBC 条目里出现过的地址。
   - 一条要闻的链接全是编造的时，按它引用的原句找到对应的 NHK 条目，换成那条的链接。
   - 找不到出处的要闻直接去掉，err 日志里记 `Dropped N story item(s) without a traceable feed source`。
   - BBC 补充里不在抓取结果中的条目也会去掉。模型给出的注音一律删掉，由页面服务端补。
5. **校验和写入**：`validateBrief` 通过后用 `writeBriefAtomic` 原子写入。校验不过就不写文件，整次失败。原句或英文标题超过 300 字时只在 err 日志警告，页面会跳过朗读这一句。
6. **预热朗读**：前 5 条要闻的原句（正常和慢速）和英文标题，最多 12 段，每批 4 段，发到 `--prewarm-url`。失败只警告，不影响发布。
7. **输出**：一行 `{"status":"published","date":...,"items":...,"vocab":...,"bbcDigest":...}`。

## 3. 参数

| 参数 | 作用 |
|---|---|
| `--date YYYY-MM-DD` | 文件日期，默认今天（Asia/Tokyo）。注意它只是标日期，新闻仍是现在抓到的 |
| `--force` | 覆盖已有的同日期文件 |
| `--dry-run` | 照常抓取和调用 DeepSeek，把结果打到标准输出，不写文件、不预热 |
| `--env-file 路径` | 读入的 `.env`（密钥和模型设置） |
| `--out-root 目录` | 输出目录；不给时用 `DAILY_BRIEF_ROOT`，再不行用 `<TEXTBOOK_SOURCE_ROOT>/daily-briefs` |
| `--prewarm-url 地址` | 预热地址；不给时用 `DAILY_BRIEF_PREWARM_URL`，都没有就不预热 |

## 4. 常用操作

看定时任务状态和最近日志：

    launchctl print gui/$(id -u)/com.colin.threelans.daily-brief | grep -E "state =|runs =|last exit"
    tail -5 /Users/colin/ThreeLANS/logs/daily-brief.log /Users/colin/ThreeLANS/logs/daily-brief.err.log
    ls -la /Users/colin/ThreeLANS/textbook_sources/daily-briefs/

立即补跑今天，和定时任务完全一样（已有当天文件时只会跳过）：

    launchctl kickstart gui/$(id -u)/com.colin.threelans.daily-brief

试跑，不写文件。改过生成代码后用它验证。标准输出里 JSON 前面还有 dotenv 的提示行，所以先存进一个只有自己能读的临时文件，只看条数，看完删掉：

    cd /Users/colin/ThreeLANS/source-repository
    umask 077; OUT=$(mktemp)
    node scripts/brief/generateDailyBrief.js --dry-run --env-file /Users/colin/ThreeLANS/app/.env > "$OUT"; echo "exit $?"
    node -e 'const d=require("fs").readFileSync(process.argv[1],"utf8");const b=JSON.parse(d.slice(d.search(/^\{\s*$/m)));console.log(b.date,b.items.length,"items",b.vocabulary.length,"vocab",b.bbcDigest.length,"bbc")' "$OUT"
    rm -f "$OUT"

重新生成今天（覆盖当天文件，比如内容有问题时）：

    cd /Users/colin/ThreeLANS/source-repository
    /usr/local/bin/node scripts/brief/generateDailyBrief.js --force \
      --env-file /Users/colin/ThreeLANS/app/.env \
      --out-root /Users/colin/ThreeLANS/textbook_sources/daily-briefs \
      --prewarm-url http://127.0.0.1:3010/api/tts/selection/prewarm

不要用 `--date` 补几天前的日期：新闻源只有最近的条目，生成出来的是今天的新闻，却标着旧日期。

撤下某一期：把文件移到 `textbook_sources` 以外的私有位置（先移走，确认不要了再删）。服务端每次请求都重新读目录，移走后刷新页面就看不到了，最新一期会变成前一期。

检查目录里每个文件能不能通过校验（只读，只打印文件名和结果）：

    cd /Users/colin/ThreeLANS/source-repository
    node -e '
    const fs=require("fs"),path=require("path");const {validateBrief}=require("./services/dailyBrief/dailyBriefService");
    const dir="/Users/colin/ThreeLANS/textbook_sources/daily-briefs";
    for (const f of fs.readdirSync(dir).filter((n)=>/^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort()) {
      try { const b=validateBrief(JSON.parse(fs.readFileSync(path.join(dir,f),"utf8"))); console.log(f, b.date===f.slice(0,10)?"ok":"date mismatch"); }
      catch (e) { console.log(f, "INVALID:", e.message); }
    }'

暂停和恢复定时任务：

    launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.colin.threelans.daily-brief.plist
    launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.colin.threelans.daily-brief.plist

关闭页面：在运行目录 `/Users/colin/ThreeLANS/app/.env` 加一行 `DAILY_BRIEF_ENABLED=false`，再用 `/Users/colin/ThreeLANS/bin/compose up -d --no-build --no-deps viewer` 让 viewer 带新设置重建。已有的综述文件不受影响，删掉这一行再重建就恢复。

## 5. 排障

| 现象 | 先看 | 处理 |
|---|---|---|
| 页面还是前一天的一期 | 定时任务状态和 err 日志 | 按报错处理后用 `kickstart` 补跑 |
| err 里 `No NHK Politics items fetched` 或 `HTTP ... fetching` | NHK RSS 当时不可用 | 过一会儿补跑 |
| err 里 `DEEPSEEK_API_KEY is required`、超时、`not JSON` | 运行目录 `.env` 是否有密钥；DeepSeek 是否可用（`/api/health`） | 修好后补跑；偶发超时直接补跑 |
| err 里 `Invalid daily brief ...` | 模型这次给的内容没过校验，没有写文件 | 补跑一次，通常就好 |
| err 里 `Dropped N story item(s)` | 有要闻找不到出处，被去掉了 | 正常保护；如果全部被去掉，校验会失败，补跑 |
| 页面跳过某句朗读 | err 里 `too long to read aloud` | 正常保护；可以 `--force` 重新生成 |
| 页面显示前一期，但今天的文件在 | 今天的文件没通过校验 | 用上面的校验命令找出原因，移走或 `--force` 重新生成 |
| 原句没有注音，只有整句平假名 | 注音转换失败 | 刷新会重试；一直这样就看 viewer 日志 |
| `/brief` 提示未开放、接口 404 `DAILY_BRIEF_DISABLED` | 开关关了，或不是 owner 工作区 | 检查 `.env` 的 `DAILY_BRIEF_ENABLED` |
| 07:50 时 Mac 在睡眠 | — | launchd 会在唤醒后补跑一次 |
| `runs` 一直是 0 | 任务没加载 | `launchctl bootstrap`（见上） |

## 6. 备份与恢复

- 每天 04:15 的加密异地备份会把 `textbook_sources/` 下的 `.json` 收进核心包，所以每一期都有备份。当天 07:50 生成的一期在第二天的备份里。
- 恢复时按 [Google_Drive_Core_Backup_Runbook](Google_Drive_Core_Backup_Runbook.md) 解出 `textbook_sources/daily-briefs/`，放回原目录，目录 0700、文件 0600，不需要重启 viewer。
- 丢了的某一期没法重新生成同样的内容（见第 4 节关于 `--date` 的说明），只能从备份恢复。
