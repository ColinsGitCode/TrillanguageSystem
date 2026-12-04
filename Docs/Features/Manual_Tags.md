# 手动标签

状态：当前实现 · 2026-12-05

用户自己建的标签，可以贴在四种内容上：学习卡片（`generation`）、教材 Track（`textbook_track`）、教材表达（`textbook_expression`）、知识点（`knowledge_point`）。它和自动分类的 `card_tags` 是两回事，互不读写。

## 用户看到什么

`app/features/manual-tags/ManualTagBar.tsx` 是唯一的界面组件，按需懒加载，出现在三处：

- 卡片弹窗标题行（`inline`）：仅当卡片有 generation 记录时显示；只读弹窗只能查看。
- `/textbooks` 已发布浏览：点「管理教材和表达标签」后出现「整轨标签」和「当前表达标签」。
- `/knowledge` 知识点列表（`compact`）。

点「管理标签」打开对话框：搜索、多选已有标签、新建、编辑名称 / 类型 / 颜色、归档、查看「关联页面」（用了这个标签的所有内容）。点「应用到当前页面」才保存，保存的是整组标签，不是逐个增删。改名或换色在所有使用位置同时生效。

## 接口

`routes/manualTags.js` → `services/manualTags/manualTagService.js` → `services/storage/db/manualTags.js`。前端调用在 `manual-tags-api.ts`。

| 方法与路径 | 作用 |
|---|---|
| `GET /api/manual-tags` | 列出标签；带 `targetKind` + `targetId` 时同时返回该内容的 `assignedTagIds`；`includeArchived=1` 含已归档 |
| `POST /api/manual-tags` | 新建，返回 201 |
| `PATCH /api/manual-tags/:id` | 修改，须带 `expectedVersion` |
| `DELETE /api/manual-tags/:id` | 归档（不删除），body 带 `expectedVersion` |
| `PUT /api/manual-tags/assignments/current` | 用 `{targetKind, targetId, tagIds}` 整组替换某内容的标签 |
| `GET /api/manual-tags/:id/targets` | 列出用到这个标签的内容，可按 `targetKind` 过滤，`limit` 1–200（默认 100）、`offset` |

成功返回 `{ success: true, ... }`；失败由 `lib/httpRuntime.js` 的统一错误处理返回 `{ error, code, details }`，状态码取自错误对象。错误码都以 `MANUAL_TAG_` 开头：`INVALID_INPUT`、`NAME_INVALID`、`CATEGORY_INVALID`、`COLOR_INVALID`、`TARGET_KIND_INVALID`（400），`NOT_FOUND`、`TARGET_NOT_FOUND`（404），`NAME_CONFLICT`、`VERSION_CONFLICT`（409，后者在 `details.current` 带最新标签），`ASSIGNMENT_LIMIT`（400）。

## 数据

迁移 `database/migrations/009_manual_content_tags.sql`（`database/schema.sql` 同步）建两张表：

- `manual_tag_definitions`：`name`（1–40 字）、`normalized_name`（唯一）、`category`（priority / status / skill / topic / custom）、`color`（gray / blue / cyan / green / yellow / orange / red / purple）、`status`（active / archived）、`is_seed`、`version`、创建和更新时间。
- `manual_tag_assignments`：`tag_id`、`target_kind`、`target_id`、`created_at_utc`，`(tag_id, target_kind, target_id)` 唯一；只对标签有外键，对内容没有外键。

迁移预置 8 个标签：重点、待复习、易错、已掌握、口语、听力、语法、工作。

## 规则

- 名称先做 NFKC、去首尾空白、合并连续空白；`normalized_name` 再转小写。重名按 `normalized_name` 判断，已归档的标签也占着名字。
- 修改和归档都是乐观锁：`version` 不等就 409，不覆盖别人的改动。已归档的标签不能再改或再归档（404）。
- 归档只改 `status`，不删分配记录。已归档标签不再出现在内容的标签里，也不能被新分配；没有恢复接口。
- 整组替换在一个事务里先删后插：`tagIds` 去重，非正整数直接丢弃，最多 20 个，每个都必须是 active，目标内容必须存在于对应表（`generations`、`textbook_tracks`、`textbook_expressions`、`kg_points`）。
- 「关联页面」的标题和副标题从内容表现查，查不到时显示「卡片 #id」这类占位。
- 列表按类别（priority → status → skill → topic → custom）再按名称排序，`usageCount` 是分配行数。

## 工作区

没有单独的开关。个人工作区可读写；沙箱按通用规则，`SANDBOX_WRITE_ENABLED` 关闭时写请求被 `lib/workspaceAccess.js` 以 `WORKSPACE_READ_ONLY` 拒绝。

## 边界

- 标签只是用户整理内容的记号。学习计划、复习队列、排程、知识图谱都不读这两张表（代码里除本模块外只有迁移清单和 E2E 重置引用它们）。
- 不改卡片 Markdown、教材内容或知识点本身。
- 不自动打标签，也不由模型生成标签。

## 测试

`tests/integration/manualTags.test.js`：新建、分配、全局改名改色；重名、过期版本、目标不存在；归档后保留分配行且内容上不再显示。`tests/e2e/react-cards-factory.spec.js` 覆盖卡片弹窗里的标签，`tests/e2e/textbooks.spec.js` 检查教材页默认不显示标签栏、展开后才出现。缺口：没有测试覆盖 20 个上限、已归档名称的重名，以及删除内容后留下的分配行。
