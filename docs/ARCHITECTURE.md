# 架构说明

DSH Orchestrator 是面向 DeepSeek Harness（DSH）的第三方 **Host + Client** 插件。它不替代原生工作区与对话，而是在原生之上提供项目编排层与 Web 指挥台。

## 组成

| 文件 | 角色 |
| --- | --- |
| `index.js` | Host 插件：状态持久化、HTTP API、调度与派发、验收、权限校验、原生生命周期对账（`apply(ctx, options)`）。 |
| `client.js` | Client 插件：在 DSH Web 中注册「AI 项目指挥台」视图（负责人卡、详情、项目作战室、高级管理、侧栏显示控制）。 |
| `entity-base.js` | 通用档案底座：角色卡、会话/工作区记忆与状态、偏好。 |
| `cordis.patch.yml` | DSH bundle 补丁入口，声明插件加载方式。 |
| `locale/zh-CN.json` | 界面文案。 |
| `icon.svg` | 插件图标。 |

## 数据模型（`state.json`，schema version 7）

- **sessions**：coordinator（负责会话）与 worker（成员会话）的台账；含 `ownerLeadId`、`specialtyRef`、`specialtyVersion`、`dutyId`、`dutyTitle`、`dutyVersion`、`logicalOnly`、`resident`、`seat`、`archived`、`lost` 等字段。
- **duties**（v1.3）：负责会话按项目动态定义的职责，`{ id, leadId, title, description, version, status(active|archived), history[] }`；每次修改版本 +1 并保留快照；`leadId` 强制隔离，跨负责会话不可读写。
- **roles / specialties**：角色模板与版本化专长；v1.3 起仅作历史数据与普通成员档案保留，不再作为派活前提（`orch_dispatch` 无 `duty` 时仍兼容旧路径）。
- **entities**（统一五类档案）：`workspaces` / `sessions` 的 `roleCard` + `roleCardHistory`（最多 20 条快照，可回退）、`memory`、`stateEntries`、`archives`（超出预算折叠归档）；`projects` / `specialties` 的共享记忆与状态；`user.preferences/observations`。权限视图与项目/任务关系由 `unifiedProfileView` 实时派生，不落盘、不可借此提权。
- **projects**：项目目标、验收标准、`ownerSessionId`、`status`（`in_progress`/`done`/`cancelled`）、`accessMode`、`team`、`updates`。
- **tasks**：任务状态机（`queued`/`waiting`/`running`/`blocked`/`needs_report`/`submitted`/`interrupted`/`completed`/`cancelled`/`failed`），`projectId`、`sessionId`、`specialtyRef`、`dependsOn`、交付 `delivery` 与封存产物清单。
- **inbox**：持久通知队列（先落盘消息意图与稳定 ID，再调用原生 `followup`/`steer`，依据原生 `agent/inbox/spliced` 日志事件对账）。
- **userQuestions**：负责人登记给用户的待决定问题。
- **archivedLeads / archivedLeadOverrides**：归档负责人与隐藏空壳的持久标记（含归档原因、`nativeArchived`、`mergedInto`、`projectIds`）。
- **linkedResources**：按逻辑归属挂到负责人名下的原生工作区/会话，仅用于展示（`openable` 标记能否在原生打开）。
- **pendingMemberRenames**：等待通过原生 `sessionTitle.rename` 落地的成员改名队列。
- **audit**：动作审计（归档、恢复、改名、取消、派发、验收等）。

`state.json` 采用「临时文件 + 原子替换」写入，并轮换 `.bak` / `.bak.prev`；解析失败时保留损坏现场（`.corrupt-*`）并用备份恢复，没有可用备份则进入 `writeBlocked` 只读状态，绝不覆盖坏文件。

## 调度与成员席位

- **动态团队**：`dispatchTask` 检测到 `duty`/`dutyId`/`memberMode`/`workspaceMode` 时走 `dispatchDynamicTeam`：`resolveDutyForDispatch` 解析或自动建立职责 → 按 `memberMode(reuse|new|parallel)` 选择/创建成员（`reuse` 优先选空闲成员，忙时排队；`parallel`/`new` 用 `duty:<id>` 作为 `specialtyRef` 建新成员并按序号命名）→ 按 `workspaceMode` 复用当前工作区、新建职责工作区或仅逻辑归属。
- **旧路径兼容**：无上述字段时走原有 `allocateSeat`（按 `ownerLeadId + specialtyRef + specialtyVersion` 复用常驻成员）；`deriveLeads` 的专家 key 改为 id + 冒号 + sessionId，并行同职责成员不会互相覆盖。
- **角色/专长**：每个岗位会绑定一个持久角色工作区；角色与专长版本化，升级不影响历史任务记录。
- **权限**：`orch_dispatch`、`orch_manage`、`orch_team`、验收等工具只对负责会话开放；成员只上报与提交，不能派发、改职责、管理或验收；动态职责只描述行为，不改变任何权限。用户动作（改名、归档、恢复、取消、继续项目、档案编辑/回退）在服务端校验调用者与归属并记审计，重复执行幂等。
- **注入预算**：`entity-base.js` 的 `PROFILE_BUDGET`（总 300 token、人设 200 字、私有记忆 30×200、共享 50×200、状态 3×100）与 `estimateTokens` 在 `renderContext` 中按优先级装配；超限条目折叠归档并以「已折叠归档 N 条」提示，不调用模型。
- **项目和任务状态**：项目状态由任务信号派生（`awaiting_user`、`error`、`paused`、`active`、`done`、`cancelled`、`lead_idle`）；负责人状态由等待计数派生（`idle`、`working`、`awaiting_user`、`error`）。

## 归档与隐藏

- 负责人归档时：`archivedLeads[id]` 写入原因与（原生可归档时的）`nativeArchived`；其名下未结束任务通过现有取消机制终止（记录保留、不重跑）；其项目与负责人在默认视图、负责人列表、全部项目、「需要你决定」与 KPI 中隐藏。
- 恢复时：项目回到有效状态并保持原任务/暂停/待确认状态，不自动重跑；已取消任务不复活。
- 空壳负责人（0 项目）与归档负责人不进入 `summary.leads`，分别出现在 `hiddenLeads` 与 `archivedLeads`；异常但仍有在管项目的负责人保留并标记 `error`。
- `reconcileNative` 在宿主启动与在线周期对齐原生状态：工作区被移除、会话被原生归档或从工作区脱离时标 `lost` 并安全暂停相关任务；v1.1.3 对误判的 `session-detached` 自动愈合。

## HTTP 与摘要

- 用户动作新增 `profileView`（按会话/工作区返回五类统一档案视图与预算）与 `revertEntityCard`（回退角色卡历史）。
- `GET /api/dsh-orchestrator/summary`：轻量摘要（可带 `tasks`/`task`/`inbox`/`audit` 分页），包含 `leads`（已过滤隐藏/归档）、`hiddenLeads`、`archivedLeads`、`projects`、`tasks` 计数、`sessions`、`linkedResources`、`storage`（`writeBlocked`）等；客户端约 2 秒轮询。
- 其余 `state` / `action` / `audit` 等接口保留兼容。客户端对旧字段做回落，缺失时降级显示。

## 客户端界面

- 指挥台以覆盖层形式挂在 DSH Web 的原生工作区视图之上，不修改原生 DOM 结构；「切回 DSH 原生界面」即退出覆盖层。
- 负责人卡：头像/首字母、短名字（= DSH 会话标题）、状态灯（呼吸动效）、项目/成员/等待三组图标数字（0 弱化）；悬停/键盘聚焦/移动端点按信息图标弹出 body 级 Portal 浮窗（`position: fixed` 顶层、自适应翻转与夹紧）；点击卡片其余区域进入详情。
- 详情页：完整职责、改名（调用原生 `sessionTitle.rename` 并同步台账）、归档/恢复、成员列表与项目列表、关联资源区块（`data-orch=lead-linked`）、动态职责区块（`data-orch=lead-duties`）。
- 高级管理 → 通用档案：人设（含历史与「回退到此版本」）、记忆/状态编辑，以及「统一档案视图」（`data-orch=unified-profile`，展示人设/记忆/状态/权限视图/关系与注入预算）。
- 视觉：深空暗底 + 青/紫/品红点缀、细线分隔、玻璃卡片；背景极光/网格缓慢漂移、卡片错峰淡入、悬停轻微上浮与边缘流光、数字过渡、状态呼吸灯；全面遵守 `prefers-reduced-motion`。
- 原生侧栏显示控制：插件注入自有 `<style>` 只隐藏已归档/已退役/隐藏的旧会话与旧工作区，未归档的成员会话与角色工作区默认可见；高级管理中的「显示已归档/隐藏项」开关写 `localStorage`（键 `dsh-orchestrator.showArchivedHidden`，默认关），卸载或禁用插件即恢复原生。

## 与原生集成点

- `ctx.sessionTitle.rename`：负责人与成员会话改名均落到真实 DSH 会话标题。
- `workspaceRegistry`：读取原生工作区与归档状态，用于对账、侧栏隐藏与成员工作区归属。
- `ctx.agents`：临时 `resume` 非 live 会话以完成原生改名后 `dispose`；不新建会话、不改归属/任务引用。
- `ctx.get("...")` 等 Cordis 服务能力按可用性降级：原生能力缺失时只做插件侧逻辑，并在界面/审计中说明。
