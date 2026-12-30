# 会话细节字段契约（v1.3.1 · 界面数据接口）

接口：`GET /api/dsh-orchestrator/state` 与 `GET /api/dsh-orchestrator/summary`

新增顶层字段 `sessionDetails`（对象，key = 会话ID）。只包含 `kind` 为 `coordinator` 或 `worker` 的编排会话；非编排会话不出现在映射中，原有 `sessions`/`state` 字段全部保持不变。`/state` 的 `data` 与 `/summary` 的 `data` 均新增该字段。

## 字段契约（每个 sessionDetails[id]）

| 分组 | 字段 |
|---|---|
| 身份 | `id`, `sessionId`, `name`(台账名), `displayName`(展示名), `kind` |
| 工作区 | `workspaceId`, `workspaceName`, `parentWorkspaceId`, `parentWorkspaceName` |
| 角色 | `roleRef`, `roleLabel`, `roleName` |
| 专长 | `specialtyRef`, `specialtyLabel`, `specialtyName`, `specialtyVersion` |
| 职责 | `dutyId`, `dutyTitle`, `dutyName`(与 dutyTitle 同值), `dutyDescription`, `dutyVersion`, `dutyStatus`(active/archived，无职责为 null), `dutyArchived`(boolean，无职责为 false) |
| 关系 | `parentSessionId`, `parentSessionName`, `ownerLeadId`, `ownerLeadName` |
| 状态 | `state`(lost/frozen/任务态/idle), `stateLabel` |
| 标记 | `resident`(常驻), `seat`, `locked`, `archived`(含 retiredAt/archivedLeads), `frozen`, `lost`, `lostReason`, `retiredAt` |
| 项目 | `projectId`, `projectTitle`, `projectIds`(含 ownerSessionId 为本会话的项目), `projectCount` |
| 任务 | `taskIds`(sessionId 或 parentSessionId 为本会话), `taskCount`, `taskCounts{total,done,active,failed,cancelled}`, `currentTaskId`, `currentTaskTitle` |
| 记忆 | `memory`(私有记忆 key/value 数组), `stateEntries`(私有状态数组), `sharedMemory[{key,value,source,sourceId,sourceName,updatedAt}]` |
| 时间/摘要 | `createdAt`, `updatedAt`, `lastUpdateAt`, `lastUpdate`, `lastSummary` |

## sharedMemory.source 取值

- `main`：主工作区（state.mainWorkspaceId）共享记忆
- `role-workspace` / `workspace`：本会话所属工作区共享记忆（非主工作区时纳入；kind=role 标为 role-workspace）
- `parent-workspace`：父工作区共享记忆（去重后纳入）
- `project`：本会话关联项目（projectId + 名下项目）的项目级共享记忆

私有记忆/状态优先取 `state.entities.sessions[id]`，回退至台账会话字段。

`dutyStatus` / `dutyArchived` 取自 `state.duties[dutyId].status`：职责归档后，其成员会话的 `dutyStatus` 为 `archived`、`dutyArchived` 为 `true`；未归档职责为 `active` / `false`；无 `dutyId` 或找不到职责记录的会话为 `null` / `false`。`/state` 与 `/summary` 的 `sessionDetails` 同步返回这两个字段。

## 实现位置

`index.js`：`buildSessionDetails()`（约 L3582），在 `getSummary()`（L3728）和 `getPublicState()`（L3740）的返回中注入 `sessionDetails`。

## 自测

`node tests/test-v131-session-details.mjs` — 58 条断言，真实 HTTP 请求 `/state`、`/summary`，覆盖：字段齐全、主/子会话、非编排会话不扩展、写共享记忆/项目记忆/私有记忆/私有状态后接口即时反映、renameSession 后接口反映；职责状态字段：活跃职责成员 `active/false`、归档后成员 `archived/true`（state 与 summary 同步）、无职责协调者 `null/false`。
