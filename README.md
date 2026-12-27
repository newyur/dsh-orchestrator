# DSH Orchestrator · v1.2.0 AI 项目指挥台（主会话合并 · 三成员收缩 · 未归档资源逻辑收编 · 单岗位常驻成员会话）

面向 DeepSeek Harness（DSH）的可插拔第三方 Host + Client 插件。当前版本 **1.2.0**（v1.2.0 主会话合并为负责人1、成员收缩为研发员/调研员/执行员 3 名常驻成员、负责人2/3/空壳/多余成员/空 default 空会话归档、普通未归档工作区/会话与孤儿会话逻辑收编到负责人1；见第 20 节）（v1.1.2 修复 pendingMemberRenames 在成员非 live 时不执行的问题：宿主启动/在线 reconcile 自动 resume → 原生 sessionTitle.rename → 校验并清空 pending，失败保留并退避重试；见第 19 节。v1.1.0 单岗位常驻成员会话、成员口径与迁移清理脚本见第 17 节。v1.0.1 见第 16 节）（v1.0 归档级联隐藏、空壳过滤、图标化负责人卡+浮窗、负责人名=DSH 会话标题；见第 15 节。v1.0.1 浮窗遮挡修复与视觉升级见第 16 节）（在 0.7.0 项目工作台之上重做为 AI 项目指挥台 UI，见第 14 节 v0.9 与第 13 节 v0.8 说明；第 12 节保留 v0.7.0 工作台说明），在 Windows + DSH `0.3.0-rc.4` 的 `web` profile 中验证；社区实验插件，非 DeepSeek 官方组件。本版本在 v0.5 可靠性底座之上新增：项目访问模式（权限预设）与项目编辑、角色→专长→项目领域模型、用户批准式 AI 专长提案、版本化角色/专长、项目级与专长共享记忆、旧状态迁移。

它不替代 DSH 原生工作区或对话，而是在其之上提供：通用档案底座；多项目负责会话分派、核对与验收；可靠事件唤醒与至少一次投递；数据安全、中断恢复、原生生命周期对账与主工作区交接；项目状态硬门槛与公平调度；封存产物校验；负责会话等待状态面板；项目权限、角色专长与分层记忆。

## 1. 通用档案底座与用户偏好

- **角色卡**：定义工作区或会话负责什么、怎样工作、可选模型与思考档位。会话默认继承工作区角色卡，也可只在自己的会话里覆盖，不影响兄弟会话。角色模板是跨项目复用的长期职责。
- **记忆 / 状态**：相对长期的事实与当前进展、阻塞、下一步。工作区档案由同工作区会话共享；会话私有档案默认只属于该会话，不自动上升为共享内容。
- **普通原生工作区和会话也能用**：不要求先设置主工作区。左侧「调度台」→「通用档案与偏好」可选择目标查看和编辑；受管或普通会话可用 `orch_profile` 读自己的档案，用 `orch_memory`、`orch_state` 管理记忆和状态，用 `orch_role` 管理角色模板。
- **用户偏好明说才记**：用户明确表达的长期偏好可记为已确认并附原话；会话猜测的偏好只能作为待确认候选。确认的偏好对受管会话生效；这是协作规则，不是安全隔离。

## 2. 多个项目负责会话

主工作区是面向用户的入口，可包含多个负责会话（各带独立上下文、私有档案，共享主工作区规范与已确认偏好）。旧会话默认保持原生行为，设置主工作区后新建的会话才自动接管；旧会话在侧栏标琥珀色「未纳管」，可右键 **★ 纳为负责会话（仅协调，不执行）** 显式纳管，立即装回负责人权限与提示词并改名。已是负责会话的菜单项显示「★ 负责会话（已纳管）」。

负责人对用户负责，接活后建/读项目，把任务分给成员，核对交付，再向用户汇总；普通执行工具对负责人隐藏。成员不直接找用户，不能派发、改角色或验收，也不能创建下级。普通原生会话不受这些工具限制。

## 3. 交办、投递与封存（沿用并增强）

### 交办后结束回合，收到事件再唤醒

`orch_dispatch(projectId, title, brief, roleRef, dependsOn?)` 创建持久任务并交给空闲成员；没有空闲同角色席位才增席。`progress` 只更新摘要，不逐条唤醒；提交待验收、成员提问或阻塞、待补交付、重试耗尽失败、无活动提醒、依赖就绪等事件会把新通知投回并启动负责人的下一回合。默认 10 分钟无活动只提醒、不取消，阈值可调。

### 进行中补充用 `steer`，不抢跑或硬停

运行中负责人用 `orch_manage(action="message", sessionId, message)` 或用户在任务页补充；消息作为下一步插话，不中断当前生成。取消是独立动作并中断运行中的 Agent。

### 持久回执、至少一次投递

通知先写入插件持久收件箱（**先持久化消息意图/稳定 ID，再调用原生 followup/steer**），再投递；插件读取会话日志中的原生 `agent/inbox/spliced` 事件判定接管/丢弃。未接管前被取消或移除的记录指数退避后用新原生 ID 重发；接管后记为送达确认（表示原生队列接管，不表示模型已遵守）。宿主重启后依据持久记录与原生队列状态对账，避免重复投递。待投递/已投递待确认/已确认与重发次数在界面可见。

### 交付封存与验收分离

成员用 `orch_report(kind="result", message, artifacts, verification, risks)` 提交精简交付。报告接收后进入**封存中**：普通执行、记忆、状态和核对工具冻结，本轮只能收尾；重复提交幂等。等这一回合真正结束才标为**已封存、待验收**，再唤醒负责人。封存前内容不会被当成最终交付验收。

### 封存产物清单与验收校验（v0.5 新增）

`kind=result` 封存时，插件对声明的**本地文件产物**记录不可变清单（相对路径、大小、SHA-256、存在状态；只读核对仍限当前 worker 工作区边界之外不纳入硬校验，非本地/外链在清单内标注但不作为失败依据）。`orch_inspect` 展示封存清单与当前文件的比较结果（一致 / 已变 / 缺失）。`accept` 前服务端重新校验：任何声明文件变化或缺失会阻止验收并提示打回重提或恢复文件，不只信 worker 文本。风险高或声明审查的任务，`kind=result` 会要求独立审查封存（`reviewSeals`，记录审查者与主体哈希）；负责人可加派独立审查任务/成员，不能修改或伪造他人的审查记录。

### 负责人只读核对产物

`orch_inspect(taskId, action="stat"|"read"|"hash", artifact?, offset?, length?)` 仅用于负责人核对**已封存待验收**的交付；只读本次声明的本地产物、限角色工作区根目录范围内；拒绝网址、通配符、任意绝对路径、`..` 逃逸与目录外符号链接。`read` 单次最多 32768 字节；`hash` 返回 SHA-256。

## 4. v0.5 可靠性底座

### 4.1 数据安全与容量

- 状态文件损坏（JSON 解析失败）**静默退回 freshState 的行为已移除**：损坏文件保留现场（`.corrupt-时间戳`），用上一份完好备份恢复；没有可用备份时明确标记 `writeBlocked/fatalError` 并停止写入，要求用户修复或恢复，不覆盖坏文件。
- 写入采用临时文件+替换并轮换 `.bak`/`.bak.prev`；schema 版本升级前先备份。
- 任务、项目、验收历史不自动删除；DSH 会话原文不复制进编排库存。
- 为减轻轮询负担：`GET /api/dsh-orchestrator/summary` 返回轻量摘要（任务计数、活跃任务切片、项目、会话轻量字段、等待状态等），支持 `tasks/task/inbox/audit` 分页；`state` 与 `action` 旧接口保留兼容。客户端默认 2 秒刷新摘要而非整份状态。

### 4.2 中断恢复（至少一次语义）

- 宿主重启或热卸载时处于 `running`（含提交流程进行中）的任务，恢复为 `interrupted`「中断待确认」，**不会自动重新排队/启动/发送通知**。Lead 先只读核对，再显式决定：`retry`（需 `confirm: true`，提示可能重复副作用）、`redispatch` 或 `cancel`；确需用户拍板的阻塞/提问仍走用户。未开始执行的 queued 任务才可自动继续。
- 消息投递先持久化意图与消息 ID，再调用原生 followup/steer；重启后依据持久记录与原生状态对账（sendingAt + 原生 inbox 事件），避免重复投递。测试覆盖发送前后崩溃窗口。

### 4.3 原生生命周期对账

- 轮询原生会话与工作区：受管会话或工作区被原生归档/删除/消失，立即标记**失联（lost）**并暂停/隔离相关岗位与任务，不再自动唤醒、恢复或复用该空闲岗位；用户恢复原件后可显式 `restore`，否则可显式 `retire` 退役。
- 原生会话改名会同步显示名，但不改变职责、角色与权限。

### 4.4 主工作区切换 / 取消（交接）

- 存在 queued/running/blocked/needs_report/submitted/interrupted 等未结束任务或未完成项目时，默认拒绝 `setMain/clearMain` 并列出阻塞项目，不会静默孤立。
- 提供显式用户确认交接：`setMain(confirm: true)`（或 `handoverMain`）先处理/停止在途任务，再把未完成项目 owner 转给新总控；已完成项目保留为可查历史，新主工作区可见历史。`clearMain(confirm: true)` 同样要求先收尾/显式暂停移交，不留下无主孤儿。

### 4.5 项目状态与公平调度

- `project.status`（`active / paused / done / cancelled`）是派发与调度硬门槛：`paused` 不派新任务、不启动其排队任务（已在跑可跑完，可另行取消）；`done` 需无未结束任务；`cancelled` 禁止新派/启动。`dispatch` 不会把 `paused/done/cancelled` 偷改回 `in_progress`。
- 保留全局 `maxParallel`；排队不再被最早的大项目独占：按项目轮转公平取任务，空闲名额可借用；任务的排队原因（等并发/等依赖/项目暂停等）在界面与数据中可见。

## 5. 负责会话等待状态视图（v0.5 新增）

- 统计范围：当前主工作区内**有效已纳管的 coordinator**（不含 legacy / retired / 失联归档）。
- 三态聚合（按各负责会话名下所有项目任务）：
  - **等待子会话**：有 `queued/running/waiting`；
  - **待总控处理**：有 `submitted/blocked/needs_report/interrupted/失联`；
  - **空闲**：两者都无。
- 左侧每个负责会话旁显示小徽标「等待 N」「待处理 N」，无状态不显示；主工作区行显示汇总「N 个会话等待中」（N 为等待中的负责会话数）。
- 调度台顶部新增「负责会话状态」列表：项目、状态、相关子会话与任务数，可「打开会话」（沿用原生会话打开）或「看任务」跳到该项目任务。
- 状态由后端持久记录并在摘要中派生，客户端 2 秒自动更新，重启不丢；不新增浏览器 tab 提醒。

+## 6. v0.6 项目权限、角色专长与项目记忆

### 6.1 项目访问模式（权限预设）

- 项目新增 `accessMode`：`full`（默认，完全访问）或 `workspace`（仅工作区内修改）。用户可在调度台项目卡片「修改项目」里修改标题、目标、验收标准、成员会话与访问模式；也可调用 `orch_project(action="update")`。
- 访问模式只影响**之后的新派发**（含新席位；复用空闲席在派发前也会按当前项目访问模式重设）。已派发、在跑或待验收的任务与模型上下文保持原样，不会静默改权限。
- 派发前插件通过 DSH 的 `permissionPresets` 服务把 worker 的 live session 设为对应预设（`full` → `danger-full-access`，`workspace` → `workspace-write`）并立即回读确认；预设名从服务目录按语义匹配，不硬编码单一默认值。设置或回读失败时**不派发**：任务标为 `blocked` 并写入阻塞原因，同时给父会话发通知，绝不静默降级成其他权限。
- 说明：完全访问是 DSH 工具的授权级别，不是操作系统沙箱；DSH 预设名以当前安装的 `permissionPresets` 目录为准。

### 6.2 角色 → 专长 → 项目

- 领域模型：角色（`roleRef`，带持久角色工作区与通用记忆）→ **专长（specialty）**（角色下的可复用岗位模板：id / label / instructions / status / version / 共享经验记忆，跨项目复用）→ 项目（目标、权限、项目记忆、成员）。
- 每个持久角色自动有一个默认专长，兼容旧调用：`orch_dispatch` 省略 `specialtyRef` 时使用该角色的默认专长。
- 专长与角色模板**版本化**：每次修改生成新版本，记录时间与操作者；修改只影响之后的新派发。已在执行或待验收的任务保留派发时的 label / instructions / 版本快照；旧版本会话不被当新版本复用。
- 专长可停用/启用：停用后不再派新任务，在途任务继续用旧版；默认专长不可停用或删除（保住旧调用入口）；被任务、席位或待确认提案引用的专长或角色不可删除，界面禁用按钮并显示原因。每个角色最多 12 个启用中（active）专长，超限要求先停用或合并。
- 会话（席位）绑定**唯一项目**：正式派发时分配或复用的席位必须同 projectId + roleRef + specialtyRef + 当前版本且空闲；忙、失联、冻结、版本旧或项目不同的席位不会被自动复用。无主旧空闲会话迁移时标记 `frozen`（冻结，不自动复用）。
- worker 会话名称/角色名使用专长 label（例如 `〔DSH插件研发〕插件主岗`），不再用任务名当角色名。

### 6.3 AI 提议专长，用户批准或拒绝

- 总控（lead）只能调用 `orch_specialty` 的 `list / get / propose / updateProposal`，**不能**自行创建、覆盖、改名或停用专长；用户是在调度台顶部的「待确认的专长提案」卡片里点「批准并创建」或「拒绝」（可填原因）的唯一角色。
- 提案按角色 + 名称 + 范围去重：同一待确认提案重复提议只会更新内容；被拒后无实质变化不得再提。超过 12 个启用专长时只能提示用户处理。
- 任务可携带专长提案草案（`orch_dispatch` 的 `specialtyProposal`）：在提案未处理前任务处于 `waiting`，不占席、不派发；批准后创建专长（version 1 active）、草案任务转 `queued` 并派发；拒绝则取消草案任务并唤醒父总控按现有专长改派或取消，不会假装已派发。
- 提案状态、所属角色、职责/范围、理由、提出者、最近处理结果都持久记录；只有用户会话的操作能批准/拒绝。

### 6.4 分层记忆：角色共享 / 专长共享 / 项目 / 会话

- `orch_memory` 支持 `scope`：`session`、`workspace`（角色共享，同工作区）、`project`（仅本项目：负责会话、项目成员或用户可读写）、`specialty`（该专长在所有项目中共享，仅该专长成员可读写）。
- 项目事实默认只保存在项目记忆，**不得**直接晋升到工作区或专长共享；需要跨项目复用时必须走候选审核并保持 `scope="project"`。跨项目候选不可见：总控只能看到自己项目（owner/descendant）相关的候选，worker 只能看到自己相关的候选。
- 候选仍为“提出→总控/用户审核→晋升”流程：同范围同 key 同值 pending 去重，不同值冲突报错；被拒同提案无实质变化不得重复提交。晋升写入对应档案/记忆并记录来源项目与任务，可 `revoke`。专用记忆与角色、专长版本互不影响。

### 6.5 旧状态迁移与兼容

- schema 升级到 **v6**，升级前先备份 state；项目/任务/验收/记忆全部保留。
- 迁移为每个现有角色创建默认专长；现有项目补 `accessMode = "full"` 与空成员列表；旧 worker/coordinator 会话绑定到其当前或最近任务所属项目；无归属的旧空闲会话标记 `frozen`（不自动复用，不删会话）。
- v0.5 的状态摘要、`state`/`action` 接口与既有工具调用保持兼容；`orch_role` 对总控只允许只读查询与提案，角色模板与专长的新增/修改/停用由用户执行。

### 6.6 调度台新增界面

- 顶部（总览上方）「待确认的专长提案」：所属角色、建议名称、职责/范围、理由、提出者、最近处理；“批准并创建 / 拒绝”仅用户可用。
- 项目区：项目卡片带访问模式徽标（`完全访问 · danger-full-access` / `仅工作区内 · workspace-write`）与状态、成员数；「修改项目」打开内联表单可改标题、目标、验收标准、成员会话、访问模式；同一表单下方是「项目记忆」读写入口。
- 「角色」tab 改为「角色与专长」：按角色分组显示默认/自定义专长、版本、状态、使用中任务/会话数与共享经验；可新建/编辑/停用/启用专长；禁用操作按钮附原因（默认专长、被引用等）。
- 保留「负责会话状态」面板与侧栏等待/待处理徽标，行为同 v0.5。

## 7. 日常操作

1. 打开左侧「调度台」，首次确认真实模型偏好、负责人预设与执行席位预设。
2. 在工作区右键选 **★ 设为主工作区**，当前行显示 `★ 主 · N 个会话等待中`。切换/取消时如有未结束任务会显示阻塞项目并要求确认交接。
3. 在主工作区新建会话，插件接管空白草稿并命名 `〔总控〕<工作区名>`；告诉它目标，它会建/读项目并分派。
4. 「任务」看依赖、执行、封存清单、交付摘要、产物、自测、风险、审查与验收历史；「通知」分页查看可靠投递；「审计」分页查看操作记录；「设置」调并发（1–32）、重试（0–5）、无活动阈值和主工作区交接/清除。

## 8. 权限边界（已知边界）

角色授权来自稳定 `roleRef`/内部记录，不解析显示名。负责人仅可调用编排工具与 `run_code` 载体；成员禁止派发、角色管理、验收、面向用户工具与下级代理。**这是 DSH 工具层的协作约束，不是操作系统沙箱或防恶意代码边界**：拥有同一系统账号权限的任意代码仍可直接访问文件、进程与插件状态；`orch_inspect` 与封存清单校验只约束工具接口，不改变成员本人文件权限。不要用它隔离不受信任模型或恶意代码。封存清单校验证明「与封存时刻一致」，不证明内容正确。

## 9. 数据、兼容与热卸载

- 业务状态：`$DSH_HOME/orchestrator/<profile>/state.json`（含 `.bak` 轮换与损坏现场文件）。不向 DSH 原生会话数据库伪造事件。
- schema 版本 **v6**：兼容保留项目、任务、角色、档案、偏好；迁移为角色补默认专长、项目补 `accessMode`、旧会话绑定项目或冻结；旧任务可能无项目归属（兼容记录）。
- 调度台不会自动删除磁盘文件或原生数据；取消调度只终止当前运行并保留会话、记忆、产物。
- **停用或卸载**：从 profile `package.json` 的 `dsh.profile.bundles` 移除 `dsh-orchestrator`。热卸载会停止定时器、摘要轮询、撤下 HTTP 路由、槽位、上下文菜单与星标/徽标样式，并对运行时 Agent 释放工具限制、守卫与提示词；原生会话保留。状态不会自动删除。再启用时加入 bundles 并完整重启 Host 以加载新代码。

## 10. v0.6.1 修复：非终态任务占用席位

**缺陷（v0.6.0）**：席位占用判断 `activeTaskOf` 只把 `queued / running / blocked` 算作占用，`waiting`（依赖等待/专长提案等待）、`needs_report`、`submitted`、`interrupted` 都不在判断内。同项目同角色同专长已有任务处于 `waiting` 时，再次 `orch_dispatch` 可能把同一个 `sessionId` 分配给第二个任务，两个任务共用同一会话与长期上下文；显式指定这类席位也不会被拒绝。

**修复（v0.6.1）**：

- 席位占用集合统一为全部非终态任务：`waiting / queued / running / blocked / needs_report / submitted / interrupted`；只有 `completed / failed / cancelled` 才释放席位。`activeTaskOf`、`sessionBusy`、`allocateSeat`、显式 `sessionId` 校验与主工作区切换的未完成任务门槛共用同一集合。
- 自动分配（`allocateSeat` 省略 `sessionId`）不会再复用被非终态任务占住的席位；该席位继续绑定原任务，依赖释放后 `waiting → queued → running` 仍沿用原席位与原成员上下文。
- 启动前二次确认：`startTask` 在真正启动前再次调用席位冲突检查（覆盖手动 retry、自动 retry、依赖释放后重新排队等所有排队路径）。发现原席位被另一非终态任务占用时，任务置为 `blocked`，记录冲突任务与可操作提示（等待该任务结束，或取消本任务后用 `orch_dispatch` 重新派发到新的同项目同专长席位），并写入 `task-seat-conflict` 审计与负责人 `question` 通知；不会静默覆盖、不会共用会话启动。
- `retry`、`message`（恢复 blocked/needs_report）、`reject`（打回返工）这些复用原席位继续执行的入口，也先做同样的席位冲突检查；冲突时拒绝并给出明确可操作提示。`failed / cancelled` 之后若要 retry：先确认原席位已无其他非终态任务；闲置则回到原席运行，被新任务占用则拒绝（可等待、或取消占用任务后再 retry、或取消本任务后重派到新席）。
- 新增 `test-v061.mjs` 确定性回归测试（临时 dataDir / 模拟原生接口）：同项目同角色同专长已有任务 `waiting` 依赖时再 dispatch 必须新建席位且不共用 `sessionId`，两者各自完成并汇报；`submitted / needs_report / interrupted` 占席；`interrupted` 跨重启占席与确认 retry 回原席；`failed` 释放席位被新任务接替时 retry 原任务被拒绝、取消占用任务后 retry 成功；`startTask` 冲突守卫（持久化状态中出现"失败后又 queued 且原席被另一非终态任务占用"时拒绝启动、不产生 `task-start`、记录冲突审计与提示）。

## 11. 安装与回归测试

前置：Git、DSH `0.3.0-rc.4`、已配置模型。插件不额外依赖第三方 npm 包。

```powershell
git clone https://github.com/newyur/dsh-orchestrator.git
cd dsh-orchestrator
dsh plugin --profile web add (Get-Location).Path
```

更新后需完整重启 Host 才会保证加载新代码，已打开的浏览器页面需刷新。

```bash
node --check index.js && node --check client.js && node --check entity-base.js
node test-entity-base.mjs
node test-v03-integration.mjs
node test-v04-protocol.mjs
node test-v05.mjs
node test-v05-client.mjs
node test-v06.mjs
node test-v06-client.mjs
node test-v061.mjs
node test-v07.mjs
node test-v07-client.mjs
node test-v08.mjs

node test-v09.mjs
node test-v09-client.mjs
node test-v10.mjs
node test-v10-client.mjs
```

测试全部使用临时状态/模拟原生接口，不接触真实 profile、真实业务数据或模型。当前回归结果：
- `test-entity-base.mjs`：通过
- `test-v03-integration.mjs`：**367 项断言**通过
- `test-v04-protocol.mjs`：**371–375 项断言**通过（已按 v0.5 恢复语义适配；断言数随轮询次数略有浮动）
- `test-v05.mjs`：**847–855 项断言**通过（断言数随轮询次数略有浮动），覆盖损坏/备份恢复、中断不重跑、消息幂等与崩溃窗口、原生消失隔离/恢复/退役、切换拒绝与交接、项目状态门槛、轮转公平、封存产物篡改阻止验收、负责会话等待三态与 summary API
- `test-v05-client.mjs`：**53 项断言**通过，覆盖摘要合并、徽标 CSS、负责会话状态面板渲染与导航、apply 注册与清理
- `test-v06.mjs`：**511 项断言**通过，覆盖权限模式对应预设有回读、设置失败不派发、复用席切换访问模式、项目编辑与成员、专长版本/停用/默认保护/12 上限、席位项目与版本隔离、提案去重/拒绝不重复/批准创建并派发/未处理等待、项目与专长共享记忆隔离与候选可见性、v5→v6 迁移与会话冻结、summary 字段
- `test-v06-client.mjs`：**23 项断言**通过，覆盖待确认提案卡片、角色与专长页禁用与原因、启用/停用 action、项目访问模式徽标与修改项目表单
- `test-v061.mjs`：**346 项断言**通过（v0.6.1 新增），覆盖 waiting/submitted/needs_report/interrupted 占席、waiting 依赖释放后沿用原席运行并各自验收、失败席位被接替时 retry 拒绝与取消后 retry 成功、startTask 冲突守卫与审计/提示；对旧 0.6.0 代码运行该测试会在 waiting 席位显式分配处失败
- `test-v07.mjs`：**287–289 项断言**通过（v0.7.0 新增；断言数随异步轮询分支略有浮动），覆盖 `orch_ask_user` 工具权限/持久化/同项目更新/用户回复自动清除/lead resolve 撤回/assistant 与插件消息不误清/跨项目隔离、`createProject` 新建主工作区 lead 会话/失败回滚、v6→v7 状态迁移、项目卡片 summary（recent 摘要）字段、问题登记审计与 summary API
- `test-v07-client.mjs`：**103 项断言**（v0.8 更新了标题与卡片文案断言）通过（v0.7.0 新增），覆盖项目卡片渲染与状态/计数、问题与提案展示、发起新项目表单校验、修改项目表单、高级管理收纳、关闭/打开项目模式与 localStorage 标记、覆盖层/侧栏/会话头按钮注册与清理
- `test-v08.mjs`：**491 项断言**通过（v0.8.0 新增），覆盖 summary 新增字段（owner / team / waiting 细分计数 / stuck / state / stateLabel / lastActivityAt / latestDone）、顶层状态推导优先级（等你决定 > 异常 > 已暂停 > 推进中 > 待负责人推进 > 已完成/已取消）、等待原因分类（成员执行中 / 待负责人验收 / 待负责人处理 / 等前置任务 / 排队 / 中断待确认 / 会话失联 / 失败）、团队聚合（sessionId / assigneeName / roleRef / specialtyRef / seat 合并与按状态排序、任务标题与最新进展裁剪）、项目详情 tasks 轻量字段与截断
- `test-v08-client.mjs`：**188 项断言**通过（v0.8.0 新增），覆盖指挥台 KPI 指标与筛选、项目卡四层信息（状态徽标、负责人、团队成员 chip 与 +N 展开、等待链标签、最近更新时间与操作）、无成员占位文案、项目作战室抽屉（分工泳道、卡点横幅、已完成折叠、等你决定/提案、关闭与 ESC、暂停/继续按钮禁用原因）、状态色与图标渲染、打开负责会话/返回等交互

这些是确定性模拟的自动化测试，不等价于真实模型遵守提示词的概率或收费服务稳定性。

- **真实宿主隔离验证（v0.7.0）**：记录见 `delivery-v07/verification-browser.md`，截图在 `delivery-v07/screenshots/`，宿主与 mock 日志在 `delivery-v07/logs/`；使用临时 `DSH_HOME` 副本 + 隔离端口 3098 + 本地 mock 模型（3099），未连接真实模型、未改动真实 3081 profile/业务数据，验证结束后已停止隔离进程并清理临时目录。


## 12. v0.7.0 项目工作台

以**主工作区负责会话**为中心、以项目卡片为基本单位的日常界面，全部为插件自有覆盖层与槽位，不改 DSH 原生源码。

- **独立项目模式（可插拔）**：插件启用后默认全屏进入「项目工作台」（通过公开扩展点 `shell.overlay` 全屏覆盖层 + `main` 主面板 keyed 槽位 `dsh-orchestrator.panel` + `sidebar.panellist` 入口 + `conversation.header.leading` 返回按钮），不删改原生侧栏与页面。工作台内提供「切回 DSH 原生界面」，选择记在 `localStorage`（`dsh-orchestrator.view`），之后刷新不再强行盖住；侧栏「项目」入口可随时重新打开工作台；原生会话头有「← 返回项目」按钮。停用/卸载插件时覆盖层、侧栏入口、会话头按钮、样式与轮询全部撤下，原生完全恢复。
- **项目卡片**：顶部「需要你决定」区仅在有内容时显示；主体「我的项目」每个项目一张卡片，只展示项目名、负责人名称、人话状态（推进中 / 等你决定 / 已暂停 / 已完成）、一句当前进展摘要（取最近更新任务的进度，截断 90 字，没有则「暂无进展」）、以及「等待子会话 N」「待处理 N」计数（来自 `leadWait`，不显示 raw task id）；「已完成」折叠在底部。卡片点击/「打开负责会话」经 `ctx.uiWorkspace.openSession` 打开负责人的原生会话；「修改项目」打开最小完整表单（标题 / goal brief / 验收标准 / 成员权限 / 成员会话与项目记忆）。支持加载、空状态、错误提示；窄屏单列、触控目标 ≥38–40px、卡片键盘可达。
- **发起新项目**：首页主按钮打开表单（项目名必填、目标必填、验收标准可选、成员权限默认完全权限可选仅工作区内修改）。提交走 `POST action=createProject`：在主工作区用 `ctx.agents.create` 新建一个专门负责该项目的负责会话（新原生会话，不复用旧会话），attach 到主工作区、命名、配置协调者角色/工具限制/提示词（`prepareCoordinator`），建立 `in_progress` 项目（`ownerSessionId`=新会话、`accessMode`=所选），再把项目目标与验收作为初始任务消息发给它并关闭工作台、打开该负责会话。任一步失败整体回滚（删项目、删会话记录、detach、dispose 原生会话）并返回明确错误，不出现无主项目或半成品；按钮提交期间禁用防重复。
- **需要你决定（只来自显式事项）**：
  - 待确认的专长提案：显示所属角色、建议名称、范围、理由，复用 `approveProposal` / `rejectProposal`。
  - 负责人显式登记的问题：新增持久化 `userQuestions`（schema **v7**，`normalize` 兼容迁移）与仅 coordinator 可用的工具 `orch_ask_user`（`projectId`、`question`、可选 `context`；`action=ask/resolve/withdraw`）。同一项目重复登记会更新原问题只保留一项；问题只对当前主工作区中该项目的负责会话开放，worker 的 `WORKER_FORBIDDEN` 无此工具，跨项目不可读/改。工作台显示问题与「打开对话回答」，用户点击只打开会话不会清除。真正的清除来自原生会话事件：周期性（以及读取 summary 时）`reconcileUserQuestions` 通过 `session.readEvents(registeredSeq)` 读取登记后的事件，仅当出现 `type === 'user/message'` 且 `data.source.kind === 'user'` 才把问题标为 `answered` 移出等待区；负责人自己的 assistant 消息、插件投递的 notice 都不会误清；重启后同样对账。负责人可用 `orch_ask_user(action=resolve/withdraw)` 主动关闭。负责人系统提示词、`promptFor` 角色卡与工具描述均要求「先登记，再在对话里正常提问」。
- **高级管理收纳**：原调度台全部 tab（总览、任务、通用档案与偏好、角色与专长、记忆与状态（高级）、通知、审计、设置）不再出现在日常首页，改由工作台右上角「高级管理」与底部入口进入次级页面，全部既有功能与调试信息保留，可「← 返回项目工作台」。侧栏入口改名为「项目」，点击打开工作台；主面板旧 key `dsh-orchestrator.panel` 仍存在，把界面切到主面板时也显示工作台。
- **主题与共存**：工作台样式仅使用插件自有 `orch-*` 类名与 `VIEW_CSS`，尽量引用 DSH 原生主题变量；不隐藏/修改原生 DOM 作为骨架；不与其它 `shell.overlay` 插件冲突（list 槽位），不覆盖 `sidebar` 单槽。`conversation.header.leading` 是单占槽位，若其他插件也注册该槽位可能互斥，属已知残余风险。
- **状态迁移**：schema v6 → v7 只新增 `userQuestions: {}`，旧状态自动补字段，旧 `.bak` 轮换与损坏恢复逻辑不变。
- **真实宿主隔离验证**：兼容性与 UI 交互在临时 `DSH_HOME` 副本 + 隔离端口上验证，不连真实模型、不改真实 3081 profile/业务数据；证据见交付记录 `delivery-v07/`。

## 13. v0.8.0 AI 项目指挥台

在 v0.7.0 项目工作台基础上重做首页视觉与信息架构：全宽、深色极光玻璃风格，把「谁负责 / 谁在干活 / 项目在等什么」做成卡片与抽屉的一等信息；不恢复旧后台 tabs，v0.7 全部功能保留（默认全屏项目模式与切回原生、侧栏项目入口、会话头返回项目、发起新项目、待确认专长提案、userQuestions 与打开对话回答、修改项目表单/项目记忆、高级管理旧 tabs、移动端）。

- **整体布局**：全宽（极限最大宽度 + 留白）工作台。顶部标题、简短说明、右上「高级管理 / 切回 DSH 原生 / 发起新项目」与醒目渐变主按钮「＋ 发起新项目」；标题下实时概览指标（进行中项目、等你决定、成员执行中任务、待负责人处理任务等 glass KPI pill，标签写明口径，点击可筛选）；其下「需要你决定」仅非空时显示，再下「我的项目」两列自适应卡片网格（桌面 2 列 / 超宽 2–3 / 手机单列），已完成/已取消折叠。加载 / 空 / 错误态保持优雅。
- **项目卡四层信息**：① 项目名 + 状态徽标（内联 SVG 图标、语义色、活动时轻微呼吸点）；② 负责人行（头像圆标、名字、小字「项目负责人 · 负责拆解、分派与验收」）；③ 团队成员 chip（后端从项目任务聚合 sessionId / assigneeName / roleRef / specialtyRef / 专长 label + 席位，展示正在或即将工作的成员，最多 3 个 + 「＋N 展开全部」，每个显示状态点、成员名/角色专长、状态与当前任务标题或最新进展摘要；无成员时显示「暂无成员执行，等待负责人拆解或派活」，不编造）；④ 等待链「在等什么」（等你决定 / 等成员执行 N / 等负责人验收 N / 等负责人处理 N / 排队等待 N / 等前置任务 N / 中断待确认 N / 会话失联等）。底部保留最近更新时间、「查看分工」「打开负责会话」「修改项目」。卡片有悬停上浮/高光边框与状态色边光。
- **状态推导（后端 summary）**：`deriveProjectSignal` 为每个项目推导顶层状态，优先级固定为 等你决定(开放问题或待确认提案) > 异常(中断待确认/会话失联/失败) > 已暂停 > 推进中(有 running/queued/waiting 依赖任务) > 待负责人推进(进行中但无在途任务) > 已完成 / 已取消；等待原因细分计数 `waiting.{question,proposal,running,review,owner,dependency,queued,interrupt,lost,failed}`，同时给出 `team`、`owner`、`stuck`（一句人话卡点）、`lastActivityAt`、`latestDone`、`activeCount`。`/summary` 仍保持轻量（只带上述小字段），项目详情 action 额外返回按 updatedAt 降序截断的 compact tasks 供作战室泳道使用。
- **项目作战室抽屉**：点击项目卡或「查看分工」在工作台内打开右侧 drawer（可关闭、ESC、移动端全屏），不直接跳聊天。顶部为项目名、状态、最近更新、操作「打开负责会话」「修改项目」「暂停/继续」（按项目状态决定可用性并给出禁用原因，复用既有项目状态接口）。主体以「你 → 负责人（姓名/角色/职责）→ 各专长成员（成员名、角色专长、当前状态、任务标题与最新进展时间、等待原因）→ 任务状态」泳道展示分工；可按成员分组显示活跃/待处理任务与最新完成项（全部历史折叠）；展示「当前卡在哪」横幅；有开放问题或待确认提案时突出「等你决定」并可打开对话回答 / 批准拒绝。
- **视觉**：深石墨炭黑底叠加克制的靛蓝/紫/青绿极光光晕；半透明玻璃卡片（backdrop-filter 模糊 + 细透明边）圆角约 20px；清晰字号层级与 tabular-nums 数字；状态色语义统一（等你决定=紫、执行中=青蓝、待负责人处理=橙琥珀、暂停=灰、异常=红、完成=绿）；内联 SVG 图标，无 emoji 堆砌、无外部图片字体依赖；活动状态柔和呼吸点/脉冲、悬停上浮与光晕、短过渡；支持 `prefers-reduced-motion`；暗色为主，亮色主题用变量降级保证可读。纯 CSS 内联 SVG。
- **兼容**：插件仍只有首页 + 高级管理两级；v0.7 全屏覆盖层/主面板/侧栏入口/会话头返回、发起新项目与修改项目表单、用户问题、专长提案、高级管理旧 tabs 全部保留；`test-v07.mjs` / `test-v07-client.mjs` 回归通过（仅按新标题更新断言）。

源码：`index.js`（Host、状态机、投递、工具与守卫）、`entity-base.js`（档案与偏好）、`client.js`（Web 项目工作台与高级管理）、`cordis.patch.yml`（bundle 声明）。仓库不含用户状态、工作区产物、登录凭据或密钥。

## 14. v0.9.0 / v0.9.1 负责人优先指挥台与弹窗浮层修复

**v0.9.0（commit 1cb8b03）** 在 v0.8 之上新增：

- **负责人优先组织视图**：工作台默认「负责人」视图（可一键切「全部项目」）。负责人 = 当前主工作区有效 coordinator 会话；每人显示去重后的名字、职责、状态（等你决定/处理中/空闲/异常）、名下项目数与进度、下属固定专家数与当前摘要。点卡片进入负责人详情：职责、打开负责人会话、新建项目（预选该负责人）、下属专家卡、负责项目列表。
- **固定专家身份与每项目线程**：专家按 lead + specialtyRef 跨项目聚合成同一个人（名字不带「· N席」，职责取专长 instructions / 角色职责、可展开看全）；同一项目仍各用独立 DSH 会话线程，不跨项目复用聊天。项目卡与作战室的团队成员列出全部已分配专家（含仅有完成任务、当前待命的成员），不再因为空闲显示「暂无成员」；只有从未分配过专家的项目才显示暂无成员。
- **项目完成 / 终止**：项目卡与作战室对进行中/暂停项目提供「完成」「终止」。完成仅在无未结束任务（openTaskCount=0）时可用，否则禁用并在按钮与卡片上写明还有几个未结束任务；确认后 project.status=done 并记录 completedAt 与审计。终止需勾选危险确认：项目标 cancelled、取消全部未结束任务并通知/停止运行中成员，保留全部历史与产物，不影响其他项目与负责人会话。已完成/已取消项目只读。
- **按负责人新建项目与追加内容**：新建弹窗先选交给哪位现有负责人（或显式选「新建负责人」走 v0.7 流程），默认不新建 lead 会话；后端 action `createProjectForLead` 在现有负责人名下建项目并向其会话投递初始消息（失败回滚）。进行中项目的「追加内容」经 `appendProjectInstruction` 写入项目 update/audit 并向负责人会话发送「项目名 + 追加内容 + 请更新计划与安排」，不新建 lead/worker、不自动下发任务。
- **高级赛博朋克 HUD**：深黑/深空蓝底 + 霓虹青/电子紫/品红点缀、网格与扫描线纹理、切角面板与细发光描边、等宽字体英文小标签、mono tabular KPI；状态灯呼吸、进度条能量感；切换栏、弹窗、抽屉、空/加载态统一风格；尊重 prefers-reduced-motion；390px 窄屏无横向溢出；独立于 DSH 亮色主题，切回原生恢复原样。高级管理沿用原风格。
- 后端 summary 新增轻量 `leads`（id/name/duty/state/lost/lostReason/counts/projects/experts）、项目的 `team`（全部已分配专家 + 成员任务线程）与 `owner` 等字段，旧字段兼容；旧数据（跨项目 worker、frozen/lost、缺 roleCard/specialty、旧 lead）容错显示不崩溃。

**v0.9.1（弹窗浮层修复）** 修复真实宿主验收发现的问题：`.orch-modal-backdrop` 在 v0.8 重做 CSS 时丢失了基础定位规则，导致新建 / 修改 / 追加 / 完成 / 终止弹窗按普通文档流渲染在页面底部或视口之外。现补回：

- `.ov8 .orch-modal-backdrop { position:fixed; inset:0; display:flex; align-items:center; justify-content:center; padding:24px 12px; overflow:auto; background; backdrop-filter; z-index:70 }`（全屏遮罩 + 居中浮层）；
- `.ov8 .orch-modal { width:100%; max-width:620px; max-height:calc(100vh - 48px)/calc(100dvh - 48px); overflow:auto; overscroll-behavior:contain; padding:18px 20px }`（弹窗内容可滚动）；
- 640px 以下媒体查询：遮罩 padding 12px 8px、弹窗 max-height 与 padding 收紧，移动端居中可见且可滚动；
- `test-v09-client.mjs` 新增第 14 组 CSS 回归断言（解析 V9_CSS 规则块，要求 backdrop 为 fixed/inset:0/flex 居中/overflow:auto，modal 有 max-width/max-height/overflow:auto，并覆盖 640px 媒体查询），可抓住本次缺陷。项目作战室抽屉 `.ov8-room-backdrop` 原本就是 `position:fixed; inset:0`，已复查通过。
## 15. v1.0.0 归档级联隐藏、极简图标卡与动态赛博界面

**归档级联（以 DSH 原生会话归档为准）**

- 负责人会话被原生归档后，该负责人与其名下所有项目从首页、负责人列表、全部项目、待办/等你决定与 KPI 中隐藏；其未结束任务（running/queued 等）由既有 terminate/cancel 机制自动取消并保留记录，项目置为 `paused`（`pausedBy:'lead-archived'`），不弹警告、不自动重跑；只处理该负责人名下项目，其他负责人不受影响。
- 归档负责人、被取消任务、暂停项目均有审计（`lead-archived` / `task-cancelled-lead-archive` / `lead-restored` 等）与持久化（state.archivedLeads）；重复归档/恢复幂等。
- 原生解归档后自动恢复显示（native reconciliation），项目保持暂停/待确认状态，已取消任务不复活；需要用户明确「继续/重派」。若原生归档状态不在活跃会话列表里，后端 reconciliation 与持久 `archivedLeads` 标记仍保证 summary 与 UI 正确过滤且可恢复。
- 空壳负责人（0 项目，含只有空闲专家但 0 项目）默认隐藏并进入 `hiddenLeads`（reason=`empty`）；失联/异常但仍有在管项目的负责人保留显示（标异常），不会被误隐。
- 「高级管理 → 已归档负责人」列出已归档负责人（原因、项目数、已取消任务数、归档时间），可一键恢复（`restoreLead`）。负责人详情内提供「归档负责人」（二次确认，明确后果）。服务端 action `archiveLead` / `restoreLead` 仅用户可调用、跨 lead 隔离、带审计与持久化，并校验 lead 存在与归属。
- summary 扩展：`leads` 只含当前可见负责人（已过滤隐藏/归档/空壳）、新增 `hiddenLeads`（含隐藏原因）、`archivedLeads`（供高级管理查看恢复）；项目的 `hidden` 标记与其 `team`/专家聚合继续工作；旧字段保持兼容。

**图标化极简负责人卡**

- 折叠卡只保留：头像/首字母、短名字、状态灯（空闲/进行中/异常/等待，呼吸动效）、三组图标数字（项目/专家/等待，0 值以 `is-zero` 弱化）。不再显示整段职责说明书、重复角色标签或英文小标签。
- 悬停 / 键盘 focus / 移动端点击 `i` 按钮弹出玻璃浮窗：一句职责方向、最多 2 个项目与进度摘要（未结束优先）、专家/成员名单、等待原因/需用户处理摘要；浮窗不被屏幕边缘裁切，移动端可点击关闭，Esc 可关闭。
- 点击卡片其余区域进入负责人详情；详情保留完整职责/专家/项目与全部操作。负责人切换、全部项目、详情、新建项目、追加、完成、终止、高级管理、打开会话等旧功能全部保留。

**负责人名字 = DSH 会话标题**

- 负责人显示名取 DSH 原生会话标题（session header title / `sessionTitle`），不再拼接重复〔总控〕与长 UUID；无标题时使用可读短默认名（如「负责人·后四位」）。
- 详情页提供改名入口：`renameLead` 调用 `ctx.sessionTitle.rename` 重命名真实 DSH 会话标题，并立即同步 state/首页/全部项目/详情（同步反映到 DSH 侧栏与会话头）。无会话/失联负责人改名禁用并说明原因。

**视觉与动态（更干净、克制）**

- 保留暗色赛博朋克 DNA 并降噪：减少粗发光边框/密集英文标签/重复标题/杂乱网格，提升留白、排版层级与对比；深空暗底 + 克制青/紫/品红霓虹点缀、细线分隔。
- 动态：背景极光/细网格缓慢漂移、卡片错峰淡入（`ov10-rise`）、hover 轻上浮与边缘流光、数字变化过渡、活动状态呼吸灯、筛选/切换平滑过渡；无满屏闪烁，完整尊重 `prefers-reduced-motion`。
- 390px 移动端与亮/暗主题可读；只有 2 个有效负责人时首页均衡居中显示。

**验证**

- `test-v10.mjs`（后端 465 断言）覆盖：原生归档 lead → lead 与其项目从 summary 默认列表隐藏、未结束任务被取消且不重跑、其他 lead 项目不受影响、归档列表可查；恢复后项目回来仍暂停、任务保持 cancelled/不重启；0 项目空壳 lead 隐藏；有项目异常 lead 保留；改名走 native `sessionTitle.rename` 且状态/显示同步；插件归档/恢复路径与幂等、跨 lead 隔离、审计。
- `test-v10-client.mjs`（80 断言）覆盖：图标精简卡/浮窗内容与项目上限/0 弱化/键盘 focus/点击与 Esc 关闭/详情完整/改名校验/归档二次确认/归档列表恢复与刷新/动态 CSS 与 reduced-motion。
- 旧测试全部保持通过（`test-v07.mjs` 既有不自动退出，用 `timeout` 运行）。
- 隔离真实宿主副本 + 真实无头 Chrome E2E（临时 DSH_HOME、隔离端口 3109、不触碰真实 3081/真实数据）证据见角色工作区 `delivery-v10/`（verification.md、截图、脚本）。

## 16. v1.0.1 浮窗彻底防遮挡 + 首页更大气精致的赛博 HUD

**浮窗遮挡修复（顶层 portal 浮层）**

- 负责人简介浮窗从卡片内部（受卡片/父容器 overflow、transform、z-index、clip-path 与相邻卡片层叠影响）改为 **React portal 挂载到 `document.body`**（`require('react-dom').createPortal`），拥有自己的顶层定位上下文。
- 定位改为 `position:fixed` + 行内 `z-index:2147483200`（高于顶部栏、卡片、抽屉、弹窗），并由纯函数 `v10PopoverLayout(anchorRect, viewport, opts)` 按触发卡片的 `getBoundingClientRect()` 计算：
  - 宽屏默认在卡片下方 12px 弹出；采用**适配内容高度**的翻转：下方能完整容纳内容则放下方，否则上方能容纳则向上翻转，两侧都放不下时选择更宽裕的一侧（浮窗加 `box-sizing:border-box` 并以 `maxHeight` 限高、内部可滚动），常见 1920/1600/1366 视口下浮窗自动选边并完整落在视口内；
  - 水平居中于卡片并 **夹紧在 `[16px, vw-16-width]`**，垂直同样带 16px 安全边距，任何位置都不被视口边缘裁切；
  - 视口 ≤ 640px 改用 **底部抽屉**（left/right/bottom 均 16px，高度 ≤ 72vh）+ 全屏遮罩，点遮罩/×/Esc 关闭。
- 浮窗结构：头部（名字+状态+关闭）、「负责方向」小标签+职责摘要（≤140 字）、项目（最多 2 条含状态/任务数）、专家（≤6 人芯片）、待处理（等待原因/失联原因）。
- 行为：悬停打开（120ms 延迟）、移出 180ms 延迟关闭（鼠标进入浮窗本身取消关闭）、键盘 focus / 点击 `i` 按钮打开/固定、`×` 按钮关闭、Esc 与点击外部关闭；`resize` 与 `scroll`（capture）时重新定位，卡片完全滚出视口则自动关闭；打开期间通过 `aria-controls`/`aria-expanded` 关联，浮窗 `role=dialog` 且 `aria-modal=false`。
- 无 `react-dom`/无 `document.body` 的环境（如纯文本单测桩）自动回退到卡片内联浮窗，旧逻辑与测试不受影响。

**视觉/友好性升级**

- 首页：内容最大宽 1320px、更大留白；负责人卡宽 340–410px（`auto-fit` 居中）——1366 宽两列、宽屏三列、移动端单列，2 个负责人时居中不空旷；卡片高度/内边距增大，名字 19–20px、数字 20–24px、辅助文字不小于 12px。
- 顶部精简：标题「AI 项目指挥台」+ 赛博徽标「指挥中枢 · 在线」+ 副标题；新增紧凑 HUD 概览条（有效负责人 / 全部项目 / 进行中 / 等你决定 四格图标数字，数字变化有过渡动画），并删除下方重复的分区计数（原「N 位 · 等你决定 M」）。
- 氛围与动态：深空暗底 + 极光缓移 + 52px 细网格漂移 + 星点 + 16s 扫描光带（`.ov8::after`，fixed 不参与滚动重绘）；卡片错峰淡入、hover 上浮、头像晕环旋转、状态灯呼吸；详情、全部项目、作战室、弹窗统一尺寸与质感；完整尊重 `prefers-reduced-motion`（关闭全部新增动画/过渡）。
- 旧功能与数据逻辑（归档级联隐藏/恢复、图标数字、0 弱化、改名=重命名原生会话、高级管理）全部保留。

**验证**

- `test-v101-client.mjs`（80 断言）覆盖：portal 挂载到 document.body、顶层 fixed+z-index、下方不足向上翻转、水平/垂直夹紧、移动端底部抽屉与遮罩、滚动出视口关闭、Esc/外部点击/关闭按钮、键盘 focus 打开、卡片点击仍进详情、HUD 与 CSS token、reduced-motion。
- `test-v101.mjs`（72 断言，发布/打包一致性）校验 package.json、locale、README 版本与 token。
- 旧全量测试通过（`test-v09-client.mjs` 中两处 v1.0 布局计数断言适配为 HUD 概览；`test-v07.mjs` 用 `timeout` 运行）。
- 隔离真实宿主副本 + 真实无头 Chrome 多视口 E2E（1920x1080 / 1600x1000 / 1366x768 / 390x844；临时 DSH_HOME、隔离端口、不触碰真实 3081/真实数据）证据见角色工作区 `delivery-v101/`。

## 17. v1.1.0 单岗位常驻成员会话、原生侧栏隐藏与迁移清理

- **责任跟岗位走**：每个有效负责人下，每个专长岗位只有一条常驻成员会话（按 `ownerLeadId` + `specialtyRef` 查找，跨该负责人名下所有项目复用；该成员正忙时新任务排队等待，一个成员同一时间只执行一个任务，不自动分身、不自动扩容）。成员会话记录 `ownerLeadId`/`specialtyRef`/`resident`/`seat`；新任务默认作为任务还是新项目仍由负责人判断（提示词写明，不设代码硬规则）。
- **成员口径**：负责人卡/浮窗/详情的成员数 = 该负责人名下真实常驻成员会话数（`counts.members` / `counts.residentMembers` / `counts.experts`），标签统一为「成员」/「在岗成员」，不再显示岗位/线程双计数或整段职责。
- **原生侧栏隐藏（v1.1.1 调整）**：插件用自有 `<style id="dsh-orchestrator-sidebar-hide">` 按原生行 `data-row-key="session:<id>"` / `workspace:<id>"` 只隐藏已归档/已退役/隐藏的旧项（已归档负责人会话及其旧子会话、空壳负责人、retired/legacy 会话、已归档角色工作区与 task-legacy 旧工作区）；所有未归档的子会话（常驻成员会话）及其角色工作区、有效负责人会话与普通用户工作区默认正常显示。高级管理 →「侧栏显示」提供默认关闭的「显示已归档/隐藏项」开关（localStorage 键 `dsh-orchestrator.showArchivedHidden`，旧键/旧导出名保留为别名）；卸载/禁用插件即恢复原生（样式随 effect 清理）。
- **清理计划与脚本（本轮不碰真实数据）**：`delivery-v11/analysis/` 为真实 state/native session 目录只读快照分析；`delivery-v11/migration-plan.json` 为确定性清理计划（保留 5 条常驻席位：负责人1 2 条、负责人2 1 条、负责人3 2 条；删除多余 worker；历史任务按 `project.ownerSessionId`+`specialtyRef` 重映射到常驻席位；4 条无项目孤儿已完成任务保留原引用并加 `migrationNote`；成员与〔调研〕工作区规范化改名；native 工作区索引同步）。脚本 `delivery-v11/scripts/v11-migrate.mjs` 默认 dry-run，`--apply` 需在停宿主并备份后执行（自动备份 state 与 native 会话目录，拒绝删除保护会话/当前运行宿主；`--protect` 可指定当前运行脚本宿主会话）。`--verify` 校验清理后不变量。
- **验证**：隔离 home 副本（真实 state + native session 目录复制）跑通 `--apply` → 三位负责人成员 5 条（2/1/2）、命名「负责人N · 岗位」、无悬挂任务引用、历史任务保留；隔离宿主（3109）+ 无头 Chrome E2E 验证首页卡/浮窗/详情成员口径、原生侧栏隐藏与开关、打开成员会话触发原生改名落地、console/page 错误 0。测试：`test-v11.mjs`（T1 常驻复用/串行排队、T2 原生改名同步、T3 原生归档级联与恢复不重跑、T4 空壳隐藏/异常保留、T5 隔离与迁移）与 `test-v11-client.mjs`（侧栏隐藏 CSS/开关/兼容）及全部旧测试通过（`test-v07.mjs` 已知退出不返回，用 timeout 运行）。


## 18. v1.1.1 侧栏只隐藏已归档/已退役/隐藏项（不再隐藏未归档子会话）

- **用户要求（m07336）**：不要隐藏未归档的子会话。原生侧栏必须显示所有未归档的成员会话（5 条常驻成员）及其所在角色工作区；只隐藏明确 archived/hidden/retired/legacy 的旧项（已归档负责人、其旧子会话、旧 task-legacy 工作区）。
- **实现**：`computeSidebarHidden` 以 `archivedLeads` + 会话/工作区自身 `archived`/`hidden`/`retiredAt` 标志为准，只有有效负责人（`summary.leads` 或回退：未归档且有项目的负责人）之外的 coordinator 才隐藏；未归档 worker（不论常驻或旧线程、是否有项目）一律可见。`summary.workspaces` 增加 `archived/hidden/retiredAt` 透传。
- **开关**：`SHOW_ARCHIVED_KEY = dsh-orchestrator.showArchivedHidden`，`readShowArchivedHidden/writeShowArchivedHidden/onShowArchivedHidden`；旧 `SHOW_INTERNAL_KEY/readShowInternal/...` 保留为别名；面板文案改为「显示已归档/隐藏项（归档负责人 / 旧会话）」并列出当前隐藏的旧会话/旧工作区数量；默认关闭（=隐藏归档项），开启后归档/隐藏项恢复显示。
- **测试**：`test-v11-client.mjs`（63 断言）新增回归：5 常驻成员与角色工作区不在 hide CSS；隐藏集合只含 archived/retired/legacy/隐藏在项；开关只控制归档隐藏项、默认关、开=移除样式、关=重新注入；full-state 回退与面板文案。全量旧测试通过（`test-v07.mjs` 用 timeout）。

## 19. v1.1.2 pendingMemberRenames 在成员非 live 时也能完成原生标题改名

- **根因**：v1.1.0 的离线迁移把常驻成员改名写入 `pendingMemberRenames`，但 v1.1.1 的在线 reconcile 只在成员会话已 live 时调用 `ctx.sessionTitle.rename`，宿主重启后常驻成员均处于离线，导致 3 条 pending 永不执行、原生侧栏仍显示旧名。
- **修复**：`ensureMigrationSeats()` 的 pending 循环在成员非 live 时通过 `ctx.agents.resume({ resumeSessionId })` 临时载入会话（不新建会话、不改归属/项目/任务引用、不发起任何任务轮次），调用原生 `ctx.sessionTitle.rename` 后校验标题一致，再同步 `state.sessions[sid].name` 与 `state.entities.sessions[sid].title`、清空对应 pending 并记审计 `resident-member-renamed`，最后 `dispose()` 释放临时句柄恢复离线。
- **健壮性**：无效条目/已不存在的会话记录自动清理；成员已失联(lost)跳过；改名或 resume 失败保留 pending，并在内存中按 1.5s 起指数退避（上限 120s）重试，明确日志 `resident rename failed/resume failed`，幂等不重复改名；会话已 live 时直接改名不 resume。
- **测试与验证**：test-v11 新增 T6（非 live 重启后自动 resume+改名+清 pending、归属/任务/项目不变、dispose 后离线、再次重启不重复）与 T7（原生改名失败保留 pending 并退避重试成功）；`test-v101` 版本一致性检查通过；隔离真实副本验证见 `delivery-v11-2/verification.md`（5 条常驻成员原生标题全部正确、pendingMemberRenames=0）。
- **部署应用**：更新插件后正常重启宿主即可，启动后 reconcile 会自动完成所有 pending 项；也可用 `delivery-v11-2/scripts/` 中的验证脚本核对。真实 3081 的本次应用由后续部署任务执行。


## 20. v1.2.0 主会话合并、三成员收缩与未归档资源逻辑收编

- **唯一有效主负责人**：保留 dsh-能力扩展负责人1（session-31df92ce-fc0a-43ae-8495-24f4a6983acc）；负责人2（session-08cceb64-7d65-4b40-9fef-f53d8be6f3a1）与负责人3（session-92a22c05-0ecc-4ff8-b505-d5a41e86f104）名下全部项目的 ownerSessionId、相关任务的 parentSessionId 归并到负责人1（保留 project.mergedFrom、task.migratedFromSessionId 与审计 v12-project-merged / v12-task-parent-remapped）；项目/任务历史、原生 cwd 与聊天记录不动。
- **负责人3 项目收尾**：负责人3 名下 7 个 in_progress 且任务全部完成的项目在迁移中置为 done（写 completedAt / completedBy: v12-unify / doneReason，审计 v12-project-done）。负责人2 名下 2 个 in_progress 项目保持原状态转交负责人1（其任务均已完成，由用户后续决定完成或继续）。
- **归档**：负责人2、负责人3、空壳负责人（session-49f09508-21a3-48f2-a7ff-1547dca6b8c1，0 项目）进入 archivedLeads（reason: native，nativeArchived: true，mergedInto 指向负责人1 或 null，projectIds: [] 以避免恢复时污染负责人1项目）并写入原生 workspace.json 的 global.archivedSessionIds；不再出现在有效负责人列表/侧栏，可在「高级管理 → 已归档负责人」查看；不物理删除。
- **成员收缩为 3 人**：保留常驻成员 研发员 2328db16-…、调研员 942c8df7-…、执行员 f38f04eb-…（ownerLeadId/parentSessionId → 负责人1，name 与实体标题改为简洁固定岗位名「研发员」「调研员」「执行员」；原生标题改名通过 pendingMemberRenames 在宿主启动/在线 reconcile 时由 ctx.sessionTitle.rename 完成）。负责人2·研发员 ff244447、负责人3·调研员 355bb92a、负责人2·调研员 9021dd71 置 archived: true 并加入原生 archivedSessionIds，记录保留不删除；其历史任务 sessionId 按 roleRef/specialtyRef 重映射：研发→2328db16、调研→942c8df7、执行→f38f04eb。allocateSeat 只复用未归档（且未失联/退役/冻结）的同专长成员，已归档成员永不再被分配。
- **default-workspace 空会话归档**：default-workspace 中不在编排台账、无磁盘目录或原生文件无消息事件的会话（session-1121de58…、session-d6d73a8d…）加入原生 archivedSessionIds（审计 v12-empty-session-archived）；非空会话跳过。
- **逻辑收编（linkedResources）**：新增持久字段 state.linkedResources[leadId] = { workspaces, sessions, updatedAt, note }。负责人1 的关联工作区：未归档、非主工作区、非 3 名成员所在角色工作区、非 default-workspace 的普通/角色工作区（perInfo、tool-use、〔编写〕内容编辑、〔审查〕审查）；关联会话：这些原生工作区中未归档且不在编排台账的已注册会话（可打开，openable: true）与未注册于 workspace.json、不在台账、未归档的孤儿会话目录（openable: false，标注「仅关联」）。仅展示归属，不进入权限/任务/成员系统，不移动原生会话、不改 cwd/权限/聊天记录。
- **summary 扩展**：getSummary().leads[i] 增加 linkedWorkspaces / linkedSessions / linkedUpdatedAt，顶层增加 linkedResources；getPublicState() 透传 linkedResources。sessions.archived 兼容 rec.archived（被归档成员不再进入负责人卡/成员口径与派发）。
- **前端**：负责人详情新增「关联资源 · 逻辑收编」区块（[data-orch=lead-linked]）：关联工作区列（名称、路径、原生/虚拟角色、会话数、仅关联标签）与关联会话列（可打开会话调用原生 openSession；孤儿/不可打开项显示「仅关联」）；浮窗/首页/全部项目/侧栏隐藏逻辑保持 v1.1 行为（归档负责人/归档成员/空壳隐藏，未归档 3 名成员与其角色工作区、普通用户工作区默认显示）。
- **迁移脚本**：delivery-v12/scripts/v12-unify.mjs（含 --help）。默认 dry-run（只读，--plan <file> 输出计划 JSON）；--apply --confirm 才写入：先备份 state.json / state.json.bak / workspace.json / session_auto_resume.json 到 --backup <dir>（默认 <stateDir>/v12-backup-<时间戳>，含 sha256 清单）→ 原子写（.v12tmp 写后回读再 rename）→ verifyApplied 不变量校验 → 失败自动回滚原字节；幂等（再次执行为 alreadyUnified: true / applied: false）。safetyViolations 非空时拒绝应用（退出码 4）。
- **测试**：test-v12.mjs（v1.2 关联资源透传、归档成员不复活/不进入成员口径、合并负责人恢复不改项目、reconcile 跳过归档）、test-v12-reconcile-race.mjs（v1.1.3 会话失联竞态与自动恢复回归）与 test-v12-client.mjs（locale/README 版本与关联资源键、关联资源区块 CSS 与 V9LeadDetail 渲染/空态/仅关联标签），旧测试全部通过（test-v07.mjs 已知退出不返回，用 timeout 运行）；迁移脚本 v12-unify.mjs 的 dry-run/--apply/幂等/保护校验在隔离副本执行并验证（见 delivery-v12/migration-plan.json 与 delivery-v12/verification.md）。
- **隔离验证**：复制真实 DSH_HOME 到隔离目录并运行 v12-unify.mjs --apply，校验 1 负责人 / 29 项目 / 3 常驻成员 / 归档负责人 4 条（含旧 0478f212）/ 3 多余成员归档 / 7 项目 done / 任务 70 条无新增悬挂 / pendingMemberRenames 3 条等待原生改名；隔离宿主 + 无头 Chrome 验证与截图见角色工作区 delivery-v12/verification.md。真实数据仅只读分析（delivery-v12/migration-plan.json），真实 3081 未动。
