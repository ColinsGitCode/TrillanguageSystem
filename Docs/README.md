# Docs 文档索引

更新：2026-12-17

先读根目录的 `CLAUDE.md`（在哪里运行、常用命令、自动检查、上线方法和工作规则），再读 [Current_Architecture](Architecture/Current_Architecture.md)（架构、路由、服务、数据表和各领域规则）。这两份是权威说明，和下面任何文档冲突时以它们和代码为准。`.env.example` 列出全部运行配置及默认值。

状态说明：**现行** = 描述当前实现，可以照着用；**参考** = 方向和原则仍有效，细节可能已过时；**历史** = 某次验收或决策的记录，不再更新。已退役产品（Mission Control、Knowledge Hub/OPS、旧 SRS 与旧学习计划、TRAIN 等）的文档已于 2026-12-04 删除，需要时从 Git 历史查。

## 架构与决策（Architecture）

| 文档 | 内容 | 状态 | 更新 |
| --- | --- | --- | --- |
| [Current_Architecture](Architecture/Current_Architecture.md) | 当前架构、路由、服务、数据表与各领域规则（2026-12-17 自 CLAUDE.md 原样移入） | 现行 | 2026-12-17 |
| [Card_Annotation_Layer_ADR](Architecture/Card_Annotation_Layer_ADR.md) | 标红与笔记的规范注解层 `card_annotations` | 现行 | 2026-07-27 |
| [Card_Reader_v3_Structured_Rendering_ADR](Architecture/Card_Reader_v3_Structured_Rendering_ADR.md) | 新版卡片阅读器（服务端解析、Canary 白名单） | 现行 | 2026-08-05 |
| [Japanese_Pronunciation_Overlay_and_Ruby_Retirement_ADR](Architecture/Japanese_Pronunciation_Overlay_and_Ruby_Retirement_ADR.md) | 日语读音浮层与旧 Ruby 退役 | 现行 | 2026-08-04 |
| [Knowledge_Graph_2_0_Domain_and_Data_ADR](Architecture/Knowledge_Graph_2_0_Domain_and_Data_ADR.md) | 知识图谱 2.0 领域与数据 | 现行 | 2026-12-05 |
| [Knowledge_Graph_2_0_Incremental_Maintenance_ADR](Architecture/Knowledge_Graph_2_0_Incremental_Maintenance_ADR.md) | 知识图谱增量维护（KG-R2） | 现行 | 2026-07-17 |
| [Language_Metadata_Proposal_ADR](Architecture/Language_Metadata_Proposal_ADR.md) | 日语外来语来源等语言元数据提案 | 现行 | 2026-08-11 |
| [Learning_Assistance_2_0_Domain_and_Data_ADR](Architecture/Learning_Assistance_2_0_Domain_and_Data_ADR.md) | 学习辅助 2.0 领域与数据 | 现行 | 2026-12-05 |
| [SaaS_Workflow_State_URL_and_View_Model_Contract](Architecture/SaaS_Workflow_State_URL_and_View_Model_Contract.md) | 长流程页面的状态、URL 与 View Model 约定 | 现行 | 2026-07-23 |
| [Textbook_Courses_Domain_Data_and_Media_ADR](Architecture/Textbook_Courses_Domain_Data_and_Media_ADR.md) | 教材课程领域、Manifest、API 与媒体 | 现行 | 2026-07-27 |
| [schemas/textbook-track-manifest.v1.schema.json](Architecture/schemas/textbook-track-manifest.v1.schema.json) | 教材 Manifest v1 的 JSON Schema | 现行 | 2026-07-14 |
| [TTS_Model_Selection](Architecture/TTS_Model_Selection.md) | 英日语音模型选型与 Kokoro 线程数实测 | 现行 | 2026-12-05 |
| [Fullstack_Migration_React_Router](Architecture/Fullstack_Migration_React_Router.md) | 迁到 React Router 的方案（当时为 v7，现为 v8） | 历史 | 2026-07-13 |
| [Fullstack_Migration_Acceptance_Report](Architecture/Fullstack_Migration_Acceptance_Report.md) | 全栈迁移 D0–P6 验收 | 历史 | 2026-07-13 |

## 功能设计（Features）

| 文档 | 内容 | 状态 | 更新 |
| --- | --- | --- | --- |
| [Nursery_Handbook](Features/Nursery_Handbook.md) | 保育园日语课程：页面、课程包格式、学习卡、核心结构写法 | 现行 | 2026-12-05 |
| [Sentence_Practice](Features/Sentence_Practice.md) | 练一句：出题、作答、反馈与自评 | 现行 | 2026-12-05 |
| [Daily_Brief](Features/Daily_Brief.md) | 每日时政：页面、接口、文件格式与边界 | 现行 | 2026-12-15 |
| [Manual_Tags](Features/Manual_Tags.md) | 手动标签 | 现行 | 2026-12-05 |
| [Card_Engagement](Features/Card_Engagement.md) | 卡片打开与查询记录 | 现行 | 2026-12-05 |
| [Selection_TTS_Product_and_Technical_Design](Features/Selection_TTS_Product_and_Technical_Design.md) | 划词朗读与预热缓存 | 现行 | 2026-12-05 |
| [Unified_Selection_and_Local_Chinese_Glossary](Features/Unified_Selection_and_Local_Chinese_Glossary.md) | 英日统一选区、分层中文释义、本地词典与消歧 | 现行 | 2026-12-05 |
| [LLM_Generated_Japanese_Linguistic_Metadata_Design](Features/LLM_Generated_Japanese_Linguistic_Metadata_Design.md) | 用 LLM 生成日语语言元数据 | 现行 | 2026-12-05 |
| [Card_Annotation_and_Selection_UX_Evaluation](Features/Card_Annotation_and_Selection_UX_Evaluation.md) | 卡片选区交互与注解层 UX | 现行 | 2026-07-27 |
| [Learning_Assistance_2_0_Design_Baseline](Features/Learning_Assistance_2_0_Design_Baseline.md) | 学习辅助 2.0 设计基线 | 现行 | 2026-12-05 |
| [Learning_Assistance_2_0_Product_Definition](Features/Learning_Assistance_2_0_Product_Definition.md) | 学习辅助 2.0 产品定义 | 现行 | 2026-07-24 |
| [Learning_Assistance_2_0_Data_Preparation_Plan](Features/Learning_Assistance_2_0_Data_Preparation_Plan.md) | 学习辅助 2.0 数据整备（已完成） | 历史 | 2026-07-24 |
| [Knowledge_Graph_2_0_Product_Definition](Features/Knowledge_Graph_2_0_Product_Definition.md) | 知识图谱 2.0 产品定义 | 现行 | 2026-07-16 |
| [Textbook_Courses_Product_Definition](Features/Textbook_Courses_Product_Definition.md) | 教材课程产品定义 | 现行 | 2026-07-23 |
| [Card_Classification_and_Tagging](Features/Card_Classification_and_Tagging.md) | 自动卡片分类标签 `card_tags`（API/UI 部分未实施） | 参考 | 2026-07-13 |
| [Japanese_Pronunciation_Overlay_and_Ruby_Retirement_Design](Features/Japanese_Pronunciation_Overlay_and_Ruby_Retirement_Design.md) | 读音浮层设计稿（实施以 ADR 为准） | 参考 | 2026-08-04 |
| [SaaS_App_Shell_and_Complex_Workflow_Design_Guidelines](Features/SaaS_App_Shell_and_Complex_Workflow_Design_Guidelines.md) | App Shell 与长流程设计规范 | 现行 | 2026-07-23 |
| [Modern_Web_Guidance_Frontend_Interaction_Design](Features/Modern_Web_Guidance_Frontend_Interaction_Design.md) | 前端交互方案 A/B/C/D（已上线） | 现行 | 2026-11-13 |
| [Public_SaaS_UI_UX_Evolution_Baseline](Features/Public_SaaS_UI_UX_Evolution_Baseline.md) | 公开化 UI/UX 诊断与基线 | 参考 | 2026-08-03 |
| [UI_Modernization_Design_System](Features/UI_Modernization_Design_System.md) | 设计 token 与视觉原则（旧实施路径已失效） | 参考 | 2026-12-05 |
| [prototypes/](Features/prototypes/) | 各功能评审时的交互原型（合成数据） | 历史 | 2026-08-10 |

## 运维手册（Operations）

所有手册按 X86-MAC 写：用 `/Users/colin/ThreeLANS/bin/compose` 操作容器，用 `THREE_LANS_RUNTIME_DIR=/Users/colin/ThreeLANS/app npm run deploy:viewer` 重建 viewer。

| 文档 | 内容 | 状态 | 更新 |
| --- | --- | --- | --- |
| [Google_Drive_Core_Backup_Runbook](Operations/Google_Drive_Core_Backup_Runbook.md) | 每日加密异地备份、保留与恢复 | 现行 | 2026-12-04 |
| [Nursery_Lesson_Packs](Operations/Nursery_Lesson_Packs.md) | 保育园课程包的发布、验收和回退 | 现行 | 2026-12-04 |
| [Daily_Brief_Runbook](Operations/Daily_Brief_Runbook.md) | 每日时政的生成、07:50 定时任务、补跑、撤下与排障 | 现行 | 2026-12-15 |
| [Textbook_Courses_Runbook](Operations/Textbook_Courses_Runbook.md) | 教材导入、备份与恢复 | 现行 | 2026-12-05 |
| [Knowledge_Graph_2_0_Runbook](Operations/Knowledge_Graph_2_0_Runbook.md) | 知识图谱回填、Canary、增量维护与回退 | 现行 | 2026-12-05 |
| [Selection_TTS_Runbook](Operations/Selection_TTS_Runbook.md) | 划词朗读开关、排障与缓存清理 | 现行 | 2026-12-05 |
| [Pronunciation_Overlay_Runbook](Operations/Pronunciation_Overlay_Runbook.md) | 读音浮层开关与排障 | 现行 | 2026-12-05 |
| [Local_Dictionary_Runbook](Operations/Local_Dictionary_Runbook.md) | 开放词典导入与升级 | 现行 | 2026-08-09 |
| [Public_SaaS_Workspace_Runbook](Operations/Public_SaaS_Workspace_Runbook.md) | 公开沙盒与工作区边界（X86-MAC 未部署公开沙盒） | 现行 | 2026-12-05 |

## 测试与验收报告（TestReports）

都是当时的记录，结论可能已被后续工作改变。

| 文档 | 内容 | 日期 |
| --- | --- | --- |
| [2026-11-13-modern-web-guidance-abcd](TestReports/2026-11-13-modern-web-guidance-abcd.md) | 前端交互 A/B/C/D 实施与发布 | 2026-11-13 |
| [2026-11-13-dependency-security-six](TestReports/2026-11-13-dependency-security-six.md) | 依赖安全修复发布 | 2026-11-13 |
| [2026-11-13-development-dependency-security](TestReports/2026-11-13-development-dependency-security.md) | 开发依赖安全修复 | 2026-11-13 |
| [2026-09-07-selection-reading-ux-audit](TestReports/2026-09-07-selection-reading-ux-audit.md) | 阅读选区工具条 UI/UX 复测 | 2026-09-07 |
| [2026-09-07-selection-reading-toolbar](TestReports/2026-09-07-selection-reading-toolbar.md) | 阅读选区工具条第 1 轮 | 2026-09-07 |
| [Language_Metadata_JLM_A2_New_Card_Cutover_20260811](TestReports/Language_Metadata_JLM_A2_New_Card_Cutover_20260811.md) | 日语元数据 A2 新卡切换 | 2026-08-11 |
| [Language_Metadata_JLM_A0_A1_Remediation_20260811](TestReports/Language_Metadata_JLM_A0_A1_Remediation_20260811.md) | 日语元数据 A0/A1 可靠性修复 | 2026-08-11 |
| [Language_Metadata_JLM_P0_DryRun_20260810](TestReports/Language_Metadata_JLM_P0_DryRun_20260810.md) | 日语元数据提取干跑与成本 | 2026-08-10 |
| [Local_Dictionary_DIC_R2_Observation_20260810](TestReports/Local_Dictionary_DIC_R2_Observation_20260810.md) | 本地词典上下文消歧与准确率门禁 | 2026-08-10 |
| [Local_Dictionary_DIC_R1_Acceptance_20260809](TestReports/Local_Dictionary_DIC_R1_Acceptance_20260809.md) | 本地词典 DIC-R1 验收 | 2026-08-09 |
| [Card_Reader_v3_CR_P2_Ruby_Parity_Sweep_20260804](TestReports/Card_Reader_v3_CR_P2_Ruby_Parity_Sweep_20260804.md) | 新版阅读器含注音历史卡复核 | 2026-08-04 |
| [Card_Reader_v3_CR_P2_20260804](TestReports/Card_Reader_v3_CR_P2_20260804.md) | 新版阅读器可见 Canary | 2026-08-04 |
| [Card_Reader_v3_CR_P1_20260804](TestReports/Card_Reader_v3_CR_P1_20260804.md) | 新版阅读器 Shadow 双渲染 | 2026-08-04 |
| [Card_Reader_v3_POC_20260804](TestReports/Card_Reader_v3_POC_20260804.md) | 新版阅读器 POC | 2026-08-04 |
| [Pronunciation_Read_Contract_Remediation_20260804](TestReports/Pronunciation_Read_Contract_Remediation_20260804.md) | 读音读取合同修复 | 2026-08-04 |
| [Pronunciation_Final_Acceptance_20260803](TestReports/Pronunciation_Final_Acceptance_20260803.md) | 读音浮层与 Ruby 退役最终验收（分阶段报告已删除） | 2026-08-03 |
| [Learning_Assistance_LA_R1_Real_Use_20260729](TestReports/Learning_Assistance_LA_R1_Real_Use_20260729.md) | 学习辅助真实使用记录 | 2026-07-29 |
| [Card_Annotation_CA_I1_Acceptance_20260727](TestReports/Card_Annotation_CA_I1_Acceptance_20260727.md) | 卡片交互补齐验收 | 2026-07-27 |
| [Card_Annotation_CA_R1_Observation_20260727](TestReports/Card_Annotation_CA_R1_Observation_20260727.md) | 注解层运行观察 | 2026-07-27 |
| [Selection_TTS_ST_P4_Acceptance_20260727](TestReports/Selection_TTS_ST_P4_Acceptance_20260727.md) | 划词朗读验收 | 2026-07-27 |
| [SaaS_Workflow_Final_Acceptance_20260723](TestReports/SaaS_Workflow_Final_Acceptance_20260723.md) | App Shell 与长流程最终验收 | 2026-07-23 |
| [SaaS_Workflow_DS_W3_Acceptance_20260723](TestReports/SaaS_Workflow_DS_W3_Acceptance_20260723.md) | 横向工作流一致性验收 | 2026-07-23 |
| [SaaS_Textbook_Workflow_DS_W2_Acceptance_20260723](TestReports/SaaS_Textbook_Workflow_DS_W2_Acceptance_20260723.md) | 教材长流程验收 | 2026-07-23 |
| [Cloudscape_Workflow_POC_Assessment_20260723](TestReports/Cloudscape_Workflow_POC_Assessment_20260723.md) | Cloudscape 组件库评估（只借鉴原则，未引入组件包） | 2026-07-23 |
| [Knowledge_Graph_KG_R2_Incremental_Maintenance_20260717](TestReports/Knowledge_Graph_KG_R2_Incremental_Maintenance_20260717.md) | 知识图谱增量维护验收 | 2026-07-17 |
| [Knowledge_Graph_KG_R1_Canary_20260717](TestReports/Knowledge_Graph_KG_R1_Canary_20260717.md) | 知识图谱 Planning Canary | 2026-07-17 |
| [Textbook_Courses_TC_P4_Acceptance_20260715](TestReports/Textbook_Courses_TC_P4_Acceptance_20260715.md) | 教材课程 TC-P4 验收 | 2026-07-15 |
