# @tripquest/web

Next.js/React 的旅行助手网页与 HTTP 服务。用户在同一工作区进行需求对话、查看卡片与地图、生成及确认行程，并在途中报告进度或提出修改。核心校验、Agent、认证和数据库能力来自同仓库的包。

## 服务端分层

`app/api/**/route.ts` 声明 HTTP 入口，相关 handler 负责会话、来源、大小和格式检查；`app/plan/*-service.ts` 组装业务用例与依赖；`packages/agent` 负责模型和工具循环；`packages/application`、`packages/domain` 校验候选和确认条件；`packages/db` 通过用户绑定的 Repository 和事务保存。

页面使用 `pageUser`，API 使用 `withUser` 取得服务端会话中的用户。`proxy.ts` 只做无 cookie 时的乐观页面跳转，不能代替完整认证。接口不接受客户端自报的用户编号；跨用户编号返回 404。账号支持 cookie，会话模块也支持后续客户端的 Bearer。

## 主要入口

| 入口 | 作用 | 源码 |
| --- | --- | --- |
| `/`、`/plan/new`、`/plan/[conversationId]` | 日常/出游选择、对话、卡片、地图、进度与修改 | `app/plan/chat-controller.tsx`、`conversation-service.ts`、`plan-service.ts` |
| `/api/conversations/**` | 对话、需求卡、分配、生成、调整、确认及任务接续 | `app/api/conversations/` |
| `/demo` | 免登录体验，用合成地点和路线在浏览器内选点、排程和调整 | `app/demo/` |
| `/trips` | 已保存的一日、多日行程，按日查看和重开详情 | `app/trips/` |
| `/journeys/[journeyId]` | 重开已保存的一日、历史与进度；真实详情按需重查 | `app/journeys/`、`app/real-places/` |
| `/api/trips/[tripId]` | 多日出游的只读进度结构与删除 | `app/api/trips/` |
| `/login`、`/register`、`/account`、`/preferences` | 邀请注册、登录、用量、偏好及删除 | `app/auth/session.ts`、`app/api/register/` |
| `/ops` | 站长查看用量及运行、调整额度与处理反馈 | `app/ops/` |
| `/api/feedback`、`/api/ops/feedback` | 登录用户提交反馈，站长查询、标记已处理或重新打开 | `app/feedback/api.ts`、`app/ops/api.ts` |
| `/planning/new`、`/api/planning/draft`、`/api/planning/confirm` | 保留的表单/演示规划及确认入口 | `app/planning/new/`、`app/api/planning/` |
| `/api/tasks/**` | 旧演示持久任务的状态、凭据与取消 | `app/api/tasks/` |
| `/api/health/live`、`/api/health/ready` | 只读进程/就绪检查，不发计费请求 | `app/deployment/health.ts` |

## 对话和长任务

对话控制器消费 NDJSON，每行是一个完整事件，网络分块不一定与行对应。`done` 等终态才代表本轮结束；未收到终态时不能把断网当成成功。服务端会检查请求编号和基础状态，重复请求不能产生重复的正式结果。

真实对话任务由 `app/plan/jobs.ts` 管理进程内事件、订阅与中止信号，并由数据库记录状态、进度和心跳。刷新可接上当前进程的任务；重启后标为中断，恢复以已保存结果为边界，不承诺任意步骤级恢复。任务元数据和 Agent Checkpointer 分开。

`PLANNING_TASKS_ENABLED=true` 时，旧的 fixture + scripted 表单任务可交给同仓库 Worker，通过 `/api/tasks/**` 轮询；真实对话任务仍由 Web 执行。生产保持单个常驻 Web 实例。

## 真实模式与地图

四个服务配置入口共享 `app/deployment/environment.ts` 的判断：

- `development + local`：沿用本地显式开关。
- `production + invited`：仍需原有真实开关、密钥、模型 profile 和保存签名；启动前检查完整配置。
- 生产缺少 `invited`、非法模式或测试环境：真实能力保持关闭。

`real-places/real-mode.ts` 控制真实行程，`planning/new/planning-config.ts` 控制选点，`generation-config.ts` 控制生成，`journeys/map-config.ts` 控制底图。旧的一次性真实实验仍只用于开发验证，不因受邀部署开放。

客户端使用 JS Key 和同源 serviceHost；`AMAP_JS_SECURITY_CODE` 由固定的 `/_AMapService/v4/map/styles` 服务端代理注入，服务端 Key 不进入客户端。该代理不是任意 URL 转发工具。定位只在页面内使用；后台定位与原生客户端不属于网页的能力保证。

只长期保存地点编号、名称和自有对话/计划，其他详情实时查询。来源为手写 fiction 的测试数据不会被标成真实地点。启用模式不等于获得第三方数据许可。

## 确认与生产配置

正式写入需要用户确认、有效凭据及服务端权限/版本/硬约束检查。时间、可达性、已完成事实、固定事项和修改范围不能只依靠提示词。来源、凭据过期和基础版本变化都可能拒绝写入。

`src/instrumentation.ts` 在生产启动前检查 HTTPS 地址、独立签名秘密、数据库地址、模型默认日额度和受邀配置。未设置站长覆盖值时，全站模型额度使用 `MODEL_DAILY_LIMIT`。用量在调用前通过数据库预留。就绪检查还比对镜像内迁移文件与数据库已应用哈希。

运行环境和模型 profile 放在仓库外。镜像内工作目录为 `/app/apps/web`，模型配置仍从仓库根目录 `../..` 读取；生产启动不重新构建。操作命令、维护发布、备份恢复和资源边界见[部署指南](../../deploy/README.md)。

## 站长费用与运行

站长可进入 `/ops` 按用户查看用量、运行和费用，调整全站或个人的每日额度。下一次预留用量时会读取最新额度，生效值为 0 时暂停相应调用。站长可以处理从账号页和对话页提交的分类反馈。页面和接口均从服务端会话核验管理员身份。

详情按 Agent 展示工具、耗时和失败代码，最慢的已计时步骤可直接跳转。自动修复关联触发的模型回执，子任务和修复费用都计入本次规划。历史缺失的耗时或费用保持未知。运行中的长任务每五秒刷新。 [价目与清理](../../deploy/README.md)

## 本地开发与阅读

根目录 `pnpm dev` 同时管理 Web 和按配置启用的 Worker；`pnpm dev:web` 只启动 Web。手机定位需要 HTTPS，本地可用 `pnpm dev:https`。基础配置与账号初始化见[根 README](../../README.md)。

`pnpm test:web`、`pnpm typecheck`、`pnpm lint`、`pnpm build` 是根检查入口。数据库测试只连接 `*_test`。测试注入 Provider/模型与真实供应商调用分开；Better Auth 的生产来源检查还须在测试运行器之外验证。

阅读从 [chat-controller](src/app/plan/chat-controller.tsx) → [conversation-service](src/app/plan/conversation-service.ts) → [plan-service](src/app/plan/plan-service.ts) → [确认接口](src/app/api/planning/confirm/confirm-handler.ts) 开始，完整目录分工见[工程导读](../../PROJECT_CONTEXT.md)。
