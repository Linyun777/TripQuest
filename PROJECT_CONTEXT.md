# TripQuest 工程导读

TripQuest 是 TypeScript 全栈旅行助手。用户在对话里说需求，系统规划日常一日、附近短途或多日出游；旅途中可以报告进度、修改剩余安排。AI 全栈是交付方向，Agent 工程是技术重点。本文说明当前工程边界与源码入口，运行和部署结果以实际检查为准。

## 用户流程与业务保护

需求对话 → 可编辑需求卡片 → 生成候选 → 查看行程与修改差异 → 用户确认 → 服务端检查权限、基础版本和硬约束 → 保存。聊天本身不会直接覆盖正式行程。

时间、路程、固定事项、已完成事实和修改范围由代码检查。模型可以提出推荐、调用调查或试排工具，但不能绕过校验；没有可行方案是合法结果。未验证的营业、价格和预约信息保持未知或给出处，不当成硬事实。

规划卡片支持在地图上搜索或用当前位置识别起终点，编辑全程默认或单日时段，以及填写车站、发车和到站日期时间。出游从实际起点查询去车站的路线，将进站余量留在发车前。跨城自驾在目的城市挑选活动，从实际出发地核对第一程。开放末站按到达事件保存，次日出发地独立设置。

页面还提供地图、当前位置与导航入口、旅行信息问答、文档知识库、长期偏好、我的行程和账号。注册需要邀请码；数据在服务端按用户隔离。

## 目录分工

| 区域 | 职责 |
| --- | --- |
| `apps/web` | Next.js 页面、React 交互、HTTP 路由、服务端业务组装；实时对话任务在单个常驻 Web 进程执行 |
| `packages/agent` | LangGraph 编排、需求理解与问答、日程/出游规划、审查、工具调用、模型适配及运行记录 |
| `packages/application` | 应用命令、确认协议、候选与保存契约、规划和修改用例 |
| `packages/domain` | 领域模型、确定性约束、时间和候选校验；可独立测试 |
| `packages/providers` | 地点/路线等外部能力的统一契约、真实高德适配与虚构 fixture |
| `packages/db` | Drizzle schema/迁移、按用户绑定的 Repository、业务持久化、用量账本和任务元数据 |
| `packages/auth` | Better Auth 会话、用户名密码、邀请码、拥有者 CLI、停用与删除 |
| `packages/rag` | 自有语料切分、向量/关键词召回、重排、引用与入库 CLI；使用同一个 PostgreSQL/pgvector |
| `apps/worker` | 旧演示任务队列与 PostgreSQL Checkpointer；不代替真实对话任务的执行进程 |
| `packages/evals` | 受控模型/地点世界、评测题和质量检查；与真实供应商验证区分 |
| `deploy`、`Dockerfile`、`scripts/deploy.mjs` | 生产容器、Caddy、启动检查、维护发布和备份恢复 |

如果熟悉 Spring MVC，可从“Route Handler → Service → Repository → PostgreSQL”理解服务端。Next.js 页面和 React 组件属于展示层；Agent 是由 Service 调用的规划能力，领域校验与数据库事务仍由代码负责。

## 一条对话如何执行

1. [对话接口](apps/web/src/app/api/conversations/handlers.ts)检查会话、请求格式和来源；[会话解析](apps/web/src/app/auth/session.ts)从服务端会话取得用户，不相信请求自带的用户编号。
2. [对话服务](apps/web/src/app/plan/conversation-service.ts)读取当前卡片、历史和偏好，组装模型、地点及知识能力；[Agent 入口](packages/agent/src/chat-index.ts)处理结构化动作。
3. [规划服务](apps/web/src/app/plan/plan-service.ts)组装一日、短途及出游相关流程；[出游图](packages/agent/src/outing-graph.ts)复用日程规划，并保持分配、逐天生成、审查与修改的边界。
4. [应用规划契约](packages/application/src/day-planning.ts)和[领域包](packages/domain/README.md)规定候选及确定性检查；模型输出不直接写正式业务状态。
5. [确认接口](apps/web/src/app/api/planning/confirm/confirm-handler.ts)验证凭据与确认，Repository 在用户归属、版本和约束复核后保存。

[上下文布局](packages/agent/src/context-layout.ts)控制对话和一日规划请求的 JSON 键序。[出游波次选择](packages/agent/src/outing-wave.ts)按城市与兴趣处理逐天依赖。并行波次结束后，出游图按天号依次记录草稿。开关见[环境配置模板](.env.example)。

对话路由、工具、运行记录的分类见[Agent 登记表](packages/agent/src/agents/registry.ts)。登记为步骤的摘要、信息整理等不等同于独立 Agent。

## 长任务、账本与数据库

[实时任务](apps/web/src/app/plan/jobs.ts)在 Web 进程里持有事件与中止信号；[任务仓库](packages/db/src/job-repository.ts)保存状态、进度和心跳。刷新可以接上同一进程中的任务；进程重启后的恢复以已保存的业务结果为边界，用户决定是否继续，不承诺任意模型步骤都能恢复。

业务行程、对话记录、任务元数据和旧 Worker 的 Agent Checkpointer 分开。真实第三方详情不进入 Checkpointer。当前只部署一个 Web 实例，多实例需要另行设计任务归属和停止信号。

[用量账本](packages/db/src/usage.ts)在请求前预留次数，通过 PostgreSQL 事务和 advisory lock 保证多用户并发不超过个人/全站上限。生产必须配置有限的 `MODEL_DAILY_LIMIT`，0 可暂停新模型请求；次数上限不等于金额上限，失败请求也保守计数。

站长从账号页进入[费用与运行](apps/web/src/app/ops/view.tsx)。[模型传输层](packages/agent/src/live.ts)在每次实际尝试后更新同一份预留凭证；[站长查询](packages/db/src/ops.ts)按受邀者和根运行汇总，跨天、子任务和自动修复都能追溯到单次规划。

[数据库指南](packages/db/README.md)说明表与 Repository；[认证指南](packages/auth/README.md)说明邀请码和账号管理。所有数据库测试只连 `*_test` 库。

## 外部数据与运行方式

模型服务商和模型通过仓库外的 `agent-models.local.json` 及环境变量选择，沿用 LangChain 的 Chat Completions 适配，不在客户端保存服务端密钥。

真实地点模式需要明确开启。开发环境默认采用 `local`；生产默认关闭真实服务，只有 `TRIPQUEST_DEPLOYMENT_MODE=invited` 且开关、密钥和模型配置齐全时启用。该标记不是供应商授权，也不开放公共注册。

只长期保存地点编号、名称和自有对话/计划。坐标、地址、营业、路线和天气实时查询，显示时区分真实、虚构和未知数据。问答的外部网页保留出处；自有知识文档存在 pgvector 相关表中。

本地启动见[README](README.md)。生产使用同一个应用镜像运行 Web、可选 Worker 和运维 CLI，Caddy 提供 HTTPS；[部署指南](deploy/README.md)包含构建、维护更新、健康检查和备份恢复。生产构建不依赖开发数据库或真实配置，真实供应商可用性需要单独验证。

## 推荐阅读顺序

先读一个页面及其接口，再跟到 Service、Agent、校验和 Repository：

1. [对话控制器](apps/web/src/app/plan/chat-controller.tsx)：用户操作如何变成请求，NDJSON 进度如何显示，确认卡片怎样触发后续操作。
2. [对话服务](apps/web/src/app/plan/conversation-service.ts)与[规划服务](apps/web/src/app/plan/plan-service.ts)：依赖在哪里组装，模型和确定性代码怎样分工。
3. [出游图](packages/agent/src/outing-graph.ts)与[领域指南](packages/domain/README.md)：图中各步的职责、工具结果与校验反馈。
4. [确认接口](apps/web/src/app/api/planning/confirm/confirm-handler.ts)、[Repository](packages/db/src/repository.ts)与[用量账本](packages/db/src/usage.ts)：用户确认、版本保护、事务及并发额度。
5. [部署配置检查](apps/web/src/app/deployment/config.ts)与[发布脚本](scripts/deploy.mjs)：开发环境如何变成可运行、可恢复的受邀服务。

让网页端 GPT 带读时，要求它依据当前文件指出输入、输出、调用者及失败处理，区分实现、测试结论与未验证的供应商能力。
