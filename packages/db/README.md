# `@tripquest/db`

TripQuest 的 PostgreSQL 适配包。它管理行程和计划版本、对话、账号、任务、知识库、用量账本与用户反馈。迁移从 `0000` 到 `0020`，按 [Drizzle 迁移日志](drizzle/meta/_journal.json) 的顺序应用。首次创建身份绑定原始 v1，同意图重放返回原结果。

## 当前内容

- `src/schema.ts` 定义当前各表的字段、约束与索引。
- `src/connection.ts`：创建可显式关闭的 `pg` 连接池，并在 Next.js 开发热重载期间复用一个延迟连接的共享池。
- `src/repository.ts`：事务写入初始行程；确认时锁定当前聚合并原子保存观察、计划 v2 与确认记录；按 current/position 读取并映射为 `+08:00`。
- `src/__tests__/repository.integration.test.ts`：使用真实 `tripquest_test` 数据库验证 round trip、事务回滚、排序、current 语义、空闲连接断开恢复、连接复用和测试库防误清。
- `drizzle/0000_faithful_lady_ursula.sql`：由 Drizzle Kit 生成并人工审查的首个迁移。
- `drizzle/0001_nervous_sunspot.sql`：为现有行程增加观察版本、观察与确认记录；旧行程版本默认为 0。
- `drizzle/0002_tense_scalphunter.sql`：增加创建类型、run 唯一身份与 `day_plan_details`；既有行程默认 `manual`，无删表/重建数据。
- `drizzle/0003_pale_changeling.sql`：只新增 `generated_day_edit_confirmations` 及其外键/版本/指纹约束，不改旧计划记录。
- `drizzle.config.ts`：读取仓库根目录被 Git 忽略的 `.env`，迁移记录写入数据库的 `drizzle.__drizzle_migrations`。
- `docker/init-test-database.sql`：容器首次初始化时额外创建隔离的 `tripquest_test` 测试库。

数据库约束会拦截非法时间区间、重复活动位置、同一行程的多个 current 版本、跨行程预约关联，以及未锁定或非高优先级的预约活动。活动间是否重叠、是否至少存在一个 current 版本等跨行规则，仍由 application 校验和后续 Repository 事务保证。

## 数据库表字典

下面记录 PostgreSQL 中实际使用的列名和类型。除 `journeys.current_observation_version` 对旧行程的默认值 0 外，UUID、版本号及时间均由应用层显式提供。

### `journeys`：行程

每行是一份单日行程的根记录。

| 字段 | PostgreSQL 类型 | 可空 | 键与约束 | 业务含义 |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | 否 | 主键 | 行程 ID，由应用层生成。 |
| `title` | `text` | 否 | 去除首尾空白后必须保持不变，长度 1–80 | 用户填写的行程标题。 |
| `creation_kind` | `text` | 否 | 默认 `manual`；仅 `manual / generated_day` | 区分旧手动行程与新生成行程。 |
| `creation_run_id` | `uuid` | 是 | 唯一；generated_day 必填、manual 必须空 | 首次创建使用已签发草稿的 run UUID。 |
| `creation_intent_fingerprint` | `text` | 是 | generated_day 必填 64 位小写十六进制，manual 必须空 | 原始标题、草稿语义与知悉内容的规范化意图。 |
| `date` | `date` | 否 | — | 行程发生的本地日历日期。 |
| `time_zone` | `text` | 否 | 当前只能是 `Asia/Shanghai` | 行程的业务时区。 |
| `created_at` | `timestamp(0) with time zone` | 否 | — | 行程创建的绝对时刻，精确到秒。 |
| `updated_at` | `timestamp(0) with time zone` | 否 | 必须大于或等于 `created_at` | 行程最后更新的绝对时刻，精确到秒。 |
| `current_observation_version` | `integer` | 否 | 默认 0，必须非负 | 当前已保存的用户报告观察版本；0 表示尚未保存观察。 |

### `plan_versions`：计划版本

每行表示一份行程计划的一个版本。创建时首版为 `version = 1`；确认顺延或省略后保留 v1 历史，v2 成为 current。

| 字段 | PostgreSQL 类型 | 可空 | 键与约束 | 业务含义 |
| --- | --- | --- | --- | --- |
| `journey_id` | `uuid` | 否 | 与 `version` 组成主键；外键到 `journeys.id`，删除行程时级联删除 | 所属行程。 |
| `version` | `integer` | 否 | 与 `journey_id` 组成主键；必须大于 0 | 行程内递增的计划版本号。 |
| `parent_version` | `integer` | 是 | 与 `journey_id` 组成自引用外键；有值时必须大于 0 且小于当前 `version` | 产生本版本的上一版本；首版为空。 |
| `change_reason` | `text` | 是 | 有值时必须是去除首尾空白后的非空文本 | 创建新版本的原因；首版为空。 |
| `is_current` | `boolean` | 否 | partial unique index 保证每个行程至多一个 `true` | 是否为该行程当前生效的版本。 |
| `created_at` | `timestamp(0) with time zone` | 否 | — | 本计划版本创建的绝对时刻，精确到秒。 |

索引 `plan_versions_one_current_per_journey` 只索引 `is_current = true` 的记录，因此同一行程最多存在一个 current 版本。数据库允许暂时没有 current 版本；业务事务必须保证正式状态始终存在一个。

### `reservations`：固定预约事实

预约独立于计划活动保存，用来表达用户确认过的固定事实。当前创建流程保存 `confirmed`、`user_reported`。

| 字段 | PostgreSQL 类型 | 可空 | 键与约束 | 业务含义 |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | 否 | 主键；与 `journey_id` 另有组合唯一约束 | 预约 ID，由应用层生成。 |
| `journey_id` | `uuid` | 否 | 外键到 `journeys.id`，删除行程时级联删除；与 `id` 组成组合唯一约束 | 所属行程。 |
| `place_id` | `uuid` | 否 | — | 预约地点的内部 ID。 |
| `place_name` | `text` | 否 | 去除首尾空白后必须保持不变，长度 1–80 | 创建预约时保存的地点名称快照。 |
| `starts_at` | `timestamp(0) with time zone` | 否 | 必须早于 `ends_at` | 预约开始的绝对时刻，精确到秒。 |
| `ends_at` | `timestamp(0) with time zone` | 否 | 必须晚于 `starts_at` | 预约结束的绝对时刻，精确到秒。 |
| `confirmation_status` | `text` | 否 | 只能是 `confirmed`、`pending`、`cancelled`、`unknown` | 预约确认状态。 |
| `source_kind` | `text` | 否 | 只能是 `fixture`、`user_reported`、`provider_record` | 预约事实的来源类型。 |
| `source_reference` | `text` | 是 | — | 来源系统中的引用；用户手工录入时可为空。 |
| `recorded_at` | `timestamp(0) with time zone` | 否 | — | TripQuest 记录该预约事实的绝对时刻。 |

普通索引 `reservations_journey_id_idx` 用于按行程查询预约。组合唯一约束 `(journey_id, id)` 为活动表的同一行程组合外键提供目标，避免活动关联其他行程的预约。

### `plan_activities`：计划活动

每行是一项计划活动，并通过 `position` 保存版本内的确定顺序。地点名称作为创建当时的快照保存。

| 字段 | PostgreSQL 类型 | 可空 | 键与约束 | 业务含义 |
| --- | --- | --- | --- | --- |
| `journey_id` | `uuid` | 否 | 与 `plan_version`、`activity_id` 组成主键；同时参与计划版本和预约组合外键 | 所属行程。 |
| `plan_version` | `integer` | 否 | 与 `journey_id`、`activity_id` 组成主键；和 `journey_id` 一起外键到 `plan_versions`，删除版本时级联删除 | 所属计划版本号。 |
| `activity_id` | `uuid` | 否 | 与 `journey_id`、`plan_version` 组成主键 | 活动 ID，由应用层生成。 |
| `position` | `integer` | 否 | 必须大于或等于 0；同一行程版本内唯一 | 活动在计划中的零基顺序。 |
| `place_id` | `uuid` | 否 | — | 活动地点的内部 ID。 |
| `place_name` | `text` | 否 | 去除首尾空白后必须保持不变，长度 1–80 | 创建计划时保存的地点名称快照。 |
| `starts_at` | `timestamp(0) with time zone` | 否 | 必须早于 `ends_at` | 活动开始的绝对时刻，精确到秒。 |
| `ends_at` | `timestamp(0) with time zone` | 否 | 必须晚于 `starts_at` | 活动结束的绝对时刻，精确到秒。 |
| `priority` | `text` | 否 | 只能是 `high`、`normal`、`low` | 活动优先级。 |
| `locked` | `boolean` | 否 | 关联预约时必须为 `true` | 是否禁止自动调整。 |
| `reservation_id` | `uuid` | 是 | 与 `journey_id` 组成外键到 `reservations(journey_id, id)`；有值时还要求 `locked = true` 且 `priority = 'high'` | 关联的固定预约；普通活动为空。 |

唯一约束 `(journey_id, plan_version, position)` 防止同一版本出现重复位置。普通索引 `plan_activities_reservation_idx` 支持按行程和预约查找关联活动。

### `journey_observations`：确认时的用户报告观察

每次正式确认产生一行；旧 v1 不自动补记录。这里的时间、完成事实与位置来自用户声明，没有 GPS 或外部核验。

| 字段 | PostgreSQL 类型 | 可空 | 键与约束 | 业务含义 |
| --- | --- | --- | --- | --- |
| `journey_id` | `uuid` | 否 | 与 `version` 组成主键；外键到 `journeys.id` | 所属行程。 |
| `version` | `integer` | 否 | 主键部分，必须大于 0 | 独立于计划的观察版本。 |
| `observed_at` | `timestamp(0) with time zone` | 否 | — | 用户报告观察时间。 |
| `completed_activity_ids` | `uuid[]` | 否 | — | 用户报告已完成的活动 ID。 |
| `skipped_activity_ids` | `uuid[]` | 否 | 本切片要求空数组 | 用户报告跳过的活动；当前确认路径不接受独立跳过报告。 |
| `current_activity_id` | `uuid` | 是 | 本切片要求 `NULL` | 当前进行中的活动；本切片要求无进行中活动。 |
| `location_place_id` | `uuid` | 否 | — | 用户报告所在目标地点的内部 ID，非 GPS。 |
| `source` | `text` | 否 | 必须为 `user_reported` | 观察来源。 |
| `recorded_at` | `timestamp(0) with time zone` | 否 | — | TripQuest 记录这次确认的时间。 |

### `plan_confirmations`：确认与幂等记录

`(journey_id, idempotency_key)` 是主键；两个结果版本分别通过组合外键指向实际计划与观察。相同键且意图指纹一致时返回原结果，意图不同则拒绝。

| 字段 | PostgreSQL 类型 | 可空 | 键与约束 | 业务含义 |
| --- | --- | --- | --- | --- |
| `journey_id` | `uuid` | 否 | 主键部分；外键到 `journeys.id` | 所属行程。 |
| `idempotency_key` | `uuid` | 否 | 主键部分 | 本次确认的重试标识。 |
| `intent_fingerprint` | `text` | 否 | — | 规范化确认意图的 SHA-256 摘要。 |
| `base_plan_version` | `integer` | 否 | 大于 0 | 用户所见基础计划版本。 |
| `base_observation_version` | `integer` | 否 | 非负 | 用户所见基础观察版本。 |
| `result_plan_version` | `integer` | 否 | 等于基础计划版本 +1；组合外键到 `plan_versions` | 本次产生的新计划版本。 |
| `result_observation_version` | `integer` | 否 | 等于基础观察版本 +1；组合外键到 `journey_observations` | 本次产生的新观察版本。 |
| `normalized_input` | `jsonb` | 否 | — | 规范化后的观察、最早继续时间、完成 ID、位置声明及交通估计。 |
| `strategy` | `text` | 否 | `shift` 或 `omit` | 用户确认的候选策略。 |
| `preview_fingerprint` | `text` | 否 | — | 所见完整候选的语义摘要。 |
| `travel_source` | `text` | 否 | `user_estimate` 或 `same_place` | 本次交通分钟的来源。 |
| `transfer_buffer_minutes` | `integer` | 否 | 固定 10 | 本切片配置的跨地点缓冲分钟；同地点衔接实际为 0。 |
| `confirmed_at` | `timestamp(0) with time zone` | 否 | — | 正式确认时间。 |

### `day_plan_details`：生成行程的版本详情（S5.3.1）

与 `plan_versions` 使用复合外键绑定，和根记录/初始 v1/活动/固定事项在同一事务保存。手动行程没有该明细；生成行程缺失、损坏或版本错误时读取失败，不能退回手动展示。

| 字段 | PostgreSQL 类型 | 可空 | 键与约束 | 业务含义 |
| --- | --- | --- | --- | --- |
| `journey_id` | `uuid` | 否 | 复合主键与外键的一部分 | 所属行程。 |
| `plan_version` | `integer` | 否 | 复合主键与外键的一部分，必须大于 0 | 所属计划版本；本步仅 v1。 |
| `details` | `jsonb` | 否 | 应用写入和读取都用严格版本 Schema 解析 | 原始需求、最终事实与完整时间线、稳定 ID 映射和确认信息。 |

`stored-day-plan.v1` 的 JSON 字段：

| 字段 | 内容 |
| --- | --- |
| `schemaVersion / planVersion` | 存储契约版本与初始计划版本 1。 |
| `planning.schemaVersion` | 内部确认事实契约 `day-draft-confirmation.v1`，不含签名或有效期。 |
| `planning.problem` | 已校验的原始需求、原输入/地点/活动、runId 与原需求指纹；保留必去、固定时间和原停留。 |
| `planning.places / activities` | 原始事项（含未选可选项）和最终选中的新发现事项所需的规范化虚构事实；不保存整个调查历史。 |
| `planning.selectedOrder / routes` | 最终活动顺序以及起点到活动、活动间、到终点的有向路线事实；同地假设单独标注。 |
| `planning.draft` | 当时展示的时间线：角色/停留来源、等待、行走/缓冲、结束到达、检查、未知项、假设、未纳入可选事项与原生成时间；保存前刷新路线证据时间。 |
| `placeBindings` | 临时地点 ID 到持久 UUID 的一对一映射，按 provider + externalId 去重，不按名称合并。 |
| `activityBindings` | 选中临时活动 ID 到持久 UUID 的一对一映射。 |
| `recheckedAt` | 保存前对本地虚构路线/同一顺序重新排程和独立校验的时间；不是现实地图实时刷新。 |
| `acknowledgeUnknowns` | 用户是否明确知悉仍待核实的营业、票务与预约。 |

固定事项保留原时间，标准活动行高优先级/锁定；预约事实为 `unknown + user_reported`。必去为高优先级/未锁定，角色另存在详情里；可选/新发现为普通优先级。不会写入伪造观察，初始观察版本仍为 0。详情不保存凭据、原始服务商响应、Prompt、模型内部输出或密钥。

数据库唯一 `creation_run_id` 防止竞争提交创建两份行程；相同规范化意图返回原行程/初始 v1，不同标题或知悉内容冲突。只把该唯一键的冲突当作重复提交，事务回滚后读取胜出者；其他插入错误继续作为失败。旧 v2 提交事务在锁住行程后也检查创建类型，不能绕过 application 守卫。



### 既有表关系

```mermaid
erDiagram
    journeys ||--o{ plan_versions : "拥有版本"
    journeys ||--o{ reservations : "拥有预约"
    plan_versions ||--o{ plan_activities : "包含活动"
    reservations o|--o{ plan_activities : "可被活动引用"
    plan_versions o|--o{ plan_versions : "父版本"
    journeys ||--o{ journey_observations : "报告观察"
    journeys ||--o{ plan_confirmations : "用户确认"
    plan_versions ||--o| plan_confirmations : "产生版本"
    journey_observations ||--o| plan_confirmations : "确认依据"
```

删除一份 `journeys` 会级联删除它的计划版本和预约；删除计划版本会级联删除其活动。预约被活动引用时不会自动删除，避免无意中留下失去固定事实的活动。

## Repository 与连接生命周期

服务端组合代码通过共享连接获取 Repository。连接池是延迟连接的，调用 `getSharedJourneyDatabase()` 本身不会访问数据库；第一次查询才建立连接。共享实例挂在当前 Node.js 进程的 `globalThis` 上，避免 Next.js 开发热重载不断新建连接池。

```ts
import {
  DrizzleJourneyRepository,
  getSharedJourneyDatabase,
} from "@tripquest/db";

const client = getSharedJourneyDatabase();
const repository = new DrizzleJourneyRepository(client.database);
```

每个 Pool 都注册了空闲连接 `error` 监听，数据库关闭、重启或网络中断不会因未处理的 EventEmitter error 直接终止进程。调用者可以通过 `onPoolError` 接收该错误并写入服务端监控，但回调自身的异常也会被连接层隔离。后续请求仍会通过 Pool 建立新连接或返回可由 Web 层安全映射的数据库错误。

独立脚本和测试使用 `createJourneyDatabase(url)`，并在结束时调用 `await client.close()`。不要从 Client Component 导入本包，也不要把 `DATABASE_URL` 传到浏览器。

`createInitialJourney` 会先检查初始 v1、活动顺序、不重叠，以及 `confirmed/user_reported` 预约关联，再用 serializable transaction 依次写入四张表；任何数据库步骤失败都会整体回滚。`findCurrentJourney` 使用 repeatable-read read-only transaction，只读取 `is_current=true` 的版本并显式按 `position` 排序，不以最大版本号代替 current 标记。

`commitConfirmedAdjustment` 在 serializable 事务中锁定旅程行，再检查幂等键、计划/观察版本及完整聚合快照；仅保存应用层重算、校验过的 `shift/omit`。一次事务写观察、旧计划非 current、新计划/current、有序活动、确认记录和旅程观察版本。PostgreSQL `40001` 会有限次重试整笔事务。测试覆盖同键重试、不同键竞争和确认记录插入时故障回滚。

## 本地迁移

先在仓库根目录创建本地环境文件并启动 PostgreSQL：

```bash
cp .env.example .env
pnpm db:up
pnpm db:migrate
```

`pnpm db:migrate` 默认使用 `.env` 中的 `DATABASE_URL`，即开发库 `tripquest`。迁移测试库时显式覆盖连接地址，避免误清开发数据：

```bash
DATABASE_URL="postgresql://tripquest:tripquest_local_dev@127.0.0.1:55432/tripquest_test" pnpm db:migrate
```

## 数据库集成测试

先启动 PostgreSQL，再从仓库根目录运行：

```bash
pnpm db:up
pnpm test:db
```

测试只读取 `TEST_DATABASE_URL`。启动时会拒绝数据库名不以 `_test` 结尾的地址，也会拒绝与 `DATABASE_URL` 指向同一主机、端口和数据库的目标。测试自动应用迁移，每个用例前按旅程级联清空业务数据，结束时显式关闭连接池；不会删除迁移记录或具名 volume。

## 修改数据库结构

1. 修改 `src/schema.ts`。
2. 在仓库根目录运行 `pnpm db:generate`。
3. 人工检查新生成的 SQL 和 snapshot，确认名称、外键、删除行为、约束与索引符合设计。
4. 从空测试库执行 `migrate` 并检查实际数据库结构，再运行集成测试。

正式验收路径使用迁移文件，不使用 `drizzle-kit push`。PostgreSQL 的 `timestamp with time zone` 以绝对时刻存储，输出格式受数据库会话时区影响；Repository 会基于绝对时刻显式、确定性地映射为 TripQuest 的 `Asia/Shanghai` / `+08:00` 业务时间。

## S5.3.2 后续演示版本与修改确认

`0003_pale_changeling.sql` 只增表。开发库迁移前后七张既有业务表的数量/哈希一致（5份旧行程保留）；随后仅新增一份虚构网页演示行程。`commitDayEdit` 在serializable事务锁行后检查基础计划/观察版本、语义指纹和确切候选，依次保存版本、活动、详情、修改确认和current指针。每次结果是base+1，不写观察、也不改预约或首次创建run/意图。两个不同修改竞争同一base只能成功一个；同edit/意图重复返回原结果。

### `generated_day_edit_confirmations` 字段

| 字段 | PostgreSQL 类型 | 可空 | 键与约束 | 业务含义 |
| --- | --- | --- | --- | --- |
| `journey_id` | `uuid` | 否 | 与edit_id组成主键；外键journeys.id、删除行程时级联 | 所属行程 |
| `edit_id` | `uuid` | 否 | 复合主键一部分 | 本次已签发修改身份 |
| `intent_fingerprint` | `text` | 否 | 64位小写十六进制 | 凭据业务内容与知悉意图的指纹；不含签名/有效期 |
| `base_plan_version` | `integer` | 否 | >0；与journey_id外键到plan_versions | 试算所基于计划版本 |
| `base_observation_version` | `integer` | 否 | 必须为0 | 本步仅允许出发前修改 |
| `result_plan_version` | `integer` | 否 | 必须等于base+1；与journey_id外键到plan_versions | 该确认实际产生的版本 |
| `change` | `jsonb` | 否 | application严格单项修改Schema | remove / change_stay / replace、目标UUID及所需参数 |
| `candidate_fingerprint` | `text` | 否 | 64位小写十六进制 | 确认绑定的完整候选语义 |
| `confirmed_at` | `timestamp(0) with time zone` | 否 | 应用显式提供 | 本次确认时刻，读回按+08:00 |

原 `day_plan_details` 表继续按journey/version保存。初始行仍是严格 `stored-day-plan.v1`，不放宽为任意版本；后续行采用 `stored-day-plan.v2`：

| JSON字段 | 内容 |
| --- | --- |
| `schemaVersion / planVersion / parentVersion` | 当前表示及结果/父版本，结果必须是父版本+1 |
| `facts.context` | 不变的原run/需求指纹、日期/时区/窗口、起终点、缓冲 |
| `facts.places` | 当前活动和起终点实际需要的fixture地点及来源；已移除且不再使用的地点不复制 |
| `facts.activities` | 当前有序活动、角色/停留来源、fixed时间、营业/票务未知；不复制Agent调查历史或完整旧需求 |
| `facts.routes / draft` | 当前全部有向衔接、fixture时间/距离证据，以及重新排程/独立校验的完整时间线 |
| `placeBindings / activityBindings` | 当前临时ID→持久UUID；保留活动UUID不变，替换目标分配新UUID |
| `edit` | editId、单项change、基础/候选指纹；替换时额外记录旧活动UUID |
| `recheckedAt / acknowledgeUnknowns` | 本地确定性复核时刻及对这个候选重新知悉；不代表真实预约/营业核验 |

`findJourneyVersion` 使用同一repeatable-read事务只读目标版本；后续generated版本再读不可变v1核对根创建身份和受保护事实，避免扫描所有历史。网页历史标明查看/当前版本，禁止编辑。初次创建凭据在后来修改之后仍重放首次结果v1，不更新当前指针。

新真实库用例位于Web包 `api/journeys/__tests__/edits.test.ts`，使用专用 `tripquest_s532_dev_test`，覆盖v1→v2→v3（并补移除v4）、初次身份/历史、同键并发、不同修改竞争、一次晚步骤失败回滚和丢响应重试。运行Web与DB包测试时不要同时运行：旧用例共用tripquest_test且会清理测试数据。没有账户鉴权/跨用户隔离，不能将本地入口直接开放到公网。

## S5.3.3 进度报告与重规划确认（2026-10-10已验收）

`0004_progress_replan.sql` 只增两张表，不改旧表/旧约束。报告写入在 serializable 事务中锁 `journeys` 行，复核成员/时间/版本后插入快照并原子更新 `current_observation_version` 与 `updated_at`；重规划确认同样锁根，复核计划/状态双版本与基础指纹后写 `plan_versions` / `plan_activities`（可为 0 行）/ `day_plan_details`(v3) / 确认行并切换 current，不改报告、预约与首次创建身份，失败整笔回滚。两类写入竞争同一根锁，最多一方新写。

### `generated_day_progress` 字段

| 字段 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| `journey_id`, `version` | `uuid`, `integer` | 复合主键；journey 级联删除；version > 0 | 状态版本 |
| `previous_version` | `integer` | = version − 1 | 前一状态版本（首份为 0） |
| `base_plan_version` | `integer` | 外键到 `plan_versions` | 报告时的计划版本 |
| `report_id` | `uuid` | 每行程唯一 | 一次保存意图 |
| `intent_fingerprint` | `text` | 64 位十六进制 | 报告内容指纹，同 report 不同内容即冲突 |
| `observed_at`, `earliest_resume_at` | `timestamptz` | 继续 ≥ 观察 | 用户报告的时刻（分钟精度） |
| `completed_activity_ids`, `skipped_activity_ids` | `uuid[]` | 各 ≤ 6、互不相交 | 累计集合，含已归档身份 |
| `location_place_id` | `uuid` | 可空 | 已保存地点；空表示位置未知 |
| `source`, `recorded_at` | `text`, `timestamptz` | source = `user_reported` | 来源与服务器记录时刻 |

### `generated_day_replan_confirmations` 字段

| 字段 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| `journey_id`, `run_id` | `uuid` | 复合主键 | 一次已确认的重规划运行 |
| `intent_fingerprint` | `text` | 64 位十六进制 | 凭据业务内容与知悉；不含签发/过期时刻 |
| `base_plan_version` | `integer` | 外键到 `plan_versions` | 基础计划版本 |
| `base_observation_version` | `integer` | > 0；外键到 `generated_day_progress` | 依据的报告版本 |
| `result_plan_version` | `integer` | = base + 1；外键到 `plan_versions` | 产生的新版本 |
| `confirmed_at` | `timestamptz` | — | 确认时刻 |

读取：生成行程状态指针 > 0 时必须读到对应报告，缺失或与当前成员/地点不符即失败关闭；只有 `stored-day-plan.v3` 允许 0 条 `plan_activities`，manual/v1/v2 仍为 1–8 条。

## S6.1 规划任务 `planning_tasks`

`0005_planning_tasks.sql` 只增一张表。`input`/`progress`/`result`/`offer` 用 `json`（不是 `jsonb`）：`jsonb` 会重排键，而地点快照等比较依赖原样文本。

| 字段 | 约束 | 含义 |
| --- | --- | --- |
| `id` | 主键 uuid | 任务，也是 LangGraph `thread_id` |
| `kind` / `journey_id` | `day_draft` 无行程；`day_replan` 必有行程（级联删除） | 任务种类 |
| `request_key` / `intent_fingerprint` | key 唯一；指纹 64 位十六进制 | 页面意图幂等：同 key 同指纹返回原任务，异指纹冲突 |
| `status` | queued / running / completed / failed / cancelled | 状态；running 当且仅当持有租约 |
| `stop_reason` | cancelled / deadline / worker_lost / 空 | 无运行结果时的结束原因 |
| `attempts` | 0–3 | 已领取次数 |
| `lease_owner` / `lease_token` / `lease_expires_at` | 三者同时有或同时无 | Worker 租约与栅栏令牌 |
| `cancel_requested_at` / `deadline_at` | 截止 = 创建 + 180 秒 | 取消请求与截止 |
| `created_at` / `started_at` / `finished_at` | 终态当且仅当有 `finished_at` | 时刻；终态 24 小时后清理 |

`PgPlanningTaskRepository`（`src/task-repository.ts`）提供幂等创建、`SKIP LOCKED` 领取、栅栏心跳/进度/终态、取消、清扫与清理。检查点表由官方包 `setup()` 管理在 `langgraph` schema，不在 Drizzle 迁移内。连接池默认 `statement_timeout` 10 秒、`lock_timeout` 5 秒、`idle_in_transaction_session_timeout` 15 秒及客户端 `query_timeout` 15 秒（O-007）。

## V2.12 用户与按用户隔离（迁移 0014）

- 账号表 `users`、`sessions`、`accounts`、`verifications`、`rate_limits` 归 Better Auth 使用（`@tripquest/auth`），表名和列名是我们的风格，id 是 uuid。邮箱是注册时填的占位地址，页面不显示。
- `invites`：邀请码只存 SHA-256 哈希；`claimed_at` 是注册时的原子占用，`used_by` / `used_at` 是用掉了。
- 顶层表 `conversations`、`journeys`、`trips`、`preferences`、`planning_tasks` 加了非空的 `user_id`（删除用户时级联删除）；消息、决策记录、版本、进度、确认、调整都通过外键归到它们。迁移 0014 创建拥有者 `owner`（管理员，没有密码），把原有数据全部归给它。资料库（`knowledge_*`）是公共语料，不分用户。
- 仓库在构造时绑定一个用户：`new DrizzleConversationRepository(database, userId)`、`DrizzleJourneyRepository`、`DrizzlePreferenceRepository` 同理；每个查询都按这个用户过滤，按编号拿别人的数据和不存在一样（返回 `null` / `not_found`，接口回 404）。子表按所属行程或对话的用户过滤。`PgPlanningTaskRepository(pool, { userId })` 给网页用，`PgPlanningTaskRepository(pool, "worker")` 给 Worker 领取和写结果（跨用户，任务带着 `userId`）。
- `usage_events`、`usage_limits`、`site_usage_limits` 与 `src/usage.ts` 管理调用的个人和全站日额度。同一天同一类的预留用事务级 advisory lock 串行。模型请求在同一行记录用量与费用估算，其他服务计次。生产要求配置有限的 `MODEL_DAILY_LIMIT` 作为默认值，站长的数据库覆盖值在预留时优先读取。
- 测试：`isolation.integration.test.ts`（B 拿 A 的编号读改删，A 的数据不变；删除用户只删他的数据）、`usage.integration.test.ts`（两层上限、并发预留不超）。


### 模型费用回执

`usage_events.id` 是一次额度预留的凭证，`user_id` 和 `run_id`（根运行）确定费用归属。模型结算按用户与凭证有条件更新，金额按币种累计。以下列均可空，历史行可继续读取。

| 列名 | 类型 | 用途 |
| --- | --- | --- |
| `child_run_id` | uuid | 发起调用的 Agent 运行 |
| `meter_status` | text | 预留、未发送、待核对、已估算、仅计次；空值表示接入前或超过保留期 |
| `provider` | text | 模型供应商 |
| `requested_model` | text | 实际请求的模型 |
| `returned_model` | text | 回执里的模型标识 |
| `tokens` | jsonb | 输入、输出及供应商返回的缓存分项 |
| `price` | jsonb | 生效版本、渠道、模型、费率及来源快照 |
| `currency` | text | 已估算金额的币种 |
| `amount` | numeric | 本次调用的精确十进制估算 |

计价由 `src/model-prices.ts` 实现。站长查询、隐私字段投影与到期清理在 `src/ops.ts`。

### `site_usage_limits` 全站日额度覆盖

| 列名 | 类型 | 用途 |
| --- | --- | --- |
| `category` | text | 类别主键，支持 `amap`、`model`、`web`、`embed` 和 `jev` |
| `daily_limit` | integer | 每日上限，范围 0–100000。0 表示暂停该类别 |
| `updated_at` | timestamptz(0) | 最近更新时间，默认当前时间 |

删除覆盖行后使用环境配置或该类别的代码默认值。按账号的覆盖值仍保存在 `usage_limits`。 [迁移 0019](drizzle/0019_site_usage_limits.sql)

### `user_feedback` 用户反馈

| 列名 | 类型 | 用途 |
| --- | --- | --- |
| `id` | uuid | 反馈主键，默认生成 UUID |
| `user_id` | uuid | 提交用户，删除账号时级联删除 |
| `category` | text | `plan_issue`、`ui_bug`、`suggestion` 或 `other` |
| `content` | text | 反馈正文 |
| `page_path` | text，可空 | 提交入口的路径，最多 160 字符 |
| `context_label` | text，可空 | 页面附带的上下文标签，最多 80 字符 |
| `conversation_id`、`journey_id` | uuid，可空 | 对话或行程的定位编号，无外键 |
| `status` | text | `open` 或 `resolved`，默认待处理 |
| `created_at` | timestamptz(0) | 提交时间，默认当前时间 |
| `resolved_at` | timestamptz(0)，可空 | 标记已处理的时间，重新打开时清空 |

`FeedbackStore` 按状态或用户查询反馈，处理列表按提交时间排序。 [仓储](src/feedback.ts) · [迁移 0020](drizzle/0020_user_feedback.sql)
