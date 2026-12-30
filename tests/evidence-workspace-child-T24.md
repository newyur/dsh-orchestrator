# T24 自检报告：非主工作区普通子会话（无子智能体）

- 检查会话：`750d81a4-f832-437d-9832-e55f3f5cd513`（duty `非主工作区子会话实机验收`，task `task_bb122f7489`）
- 检查时间：2026-12-30（本地 20:00 后），全部只读，未修改业务文件、未重载
- 检查对象路径：
  - state：`E:\dshworkspace\dsh-0.3-trial\home\orchestrator\web\state.json`
  - 工作区存储：`E:\dshworkspace\dsh-0.3-trial\home\storages\workspace.json`
  - 我的会话日志：`E:\dshworkspace\dsh-0.3-trial\home\sessions\--E-dshworkspacefor3-dsh-use-.orchestrator-roles-executor-45faee36--\750d81a4-f832-437d-9832-e55f3f5cd513\session.v4.jsonl.zstd`

## 逐项结论

### 1) 编排台账 session 记录 — PASS（带 1 条命名残留说明）
state.json 第 2034 行起是我的 session 记录：
- L2035 `"id": "750d81a4-f832-437d-9832-e55f3f5cd513"`
- L2037 `"sessionKind": "workspace-child"`
- L2038 `"workspaceId": "b4546068-3328-4a80-ab5e-c4927499a95f"`（〔执行〕执行，非主工作区）
- L2039 `"parentWorkspaceId": "00ccec6d-a757-4060-bc8e-61fa64e5a511"`（主工作区 dsh-use）
- L2040 `"parentSessionId": "session-e9cdda72-a6b0-48a5-95bb-2be038a93cab"`（协调者，与要求一致）
- L2036 `"lost": false`，L2046 `"kind": "worker"`，L2041 `"ownerLeadId": "session-e9cdda72-..."`
- 无 `"subagent": true/false` 字段；仅有 `subagentModel` / `subagentCwd` / `subagentPreset` 三个命名字段（L2062-L2069），这是旧命名的执行参数，不是子智能体标志。
- 对比：state.json 中 `"subagent": true` 仅出现在 L1911、L1973 两个旧会话（afd5e33a、2bb2229b，主工作区 dsh-use，旧机制产物），我的记录没有。

工作区归属（state.json 按 workspaceId 聚合，sessions 共 25 条）：
- 主工作区 `00ccec6d-...`（dsh-use）：16 个 session（含全部旧总控/旧成员；不含 750d81a4）。
- 角色工作区 `b4546068-...`（〔执行〕执行）：2 个（f38f04eb + 我 750d81a4[workspace-child]）。
- 调研 4、研发 3。
- 主工作区当前 16 = 派工前 16，未新增，PASS。

任务/台账（state.json L15672 起 `task_bb122f7489`）：
- L15677 `"workspaceId": "b4546068-..."`
- L15678 `"sessionId": "750d81a4-..."`
- L15679 `"parentSessionId": "session-e9cdda72-..."`
- L15692 `"status": "running"`
- L15713-L15716 `"permission": {"accessMode": "full", "preset": "danger-full-access", "verifiedAt": "2026-12-30T12:00:45.526Z"}`，在 startedAt 同刻，权限回读先于投任务，PASS。

### 2) DSH 会话日志 header — PASS（delegationDepth:0 为普通会话默认值）
解压 session.v4.jsonl.zstd 首行（全文仅 237 字节、1 行 header）：
```
{"type":"session","version":4,"id":"750d81a4-f832-437d-9832-e55f3f5cd513","createdAt":1798632042969,"cwd":"E:\\dshworkspacefor3\\dsh-use\\.orchestrator\\roles\\executor-45faee36","isSeeded":false,"delegationDepth":0,"agentPreset":"ptc"}
```
- 无 `origin`（无 origin=subagent），无 `parentSession`，无 `subagent`。
- `workspace` 绑定：header 用 `cwd` = 角色工作区目录 `...\.orchestrator\roles\executor-45faee36`（非主工作区路径），配合台账 workspaceId。
- 说明：`delegationDepth` 字段存在但值为 0。对照同工作区已存在的普通会话 f38f04eb 的 header 同为 `"delegationDepth":0`，故 0 是普通会话基线，不是子智能体标记；若验收口径按“字段必须不存在”严格执行，则该项需标 PARTIAL。

### 3) workspace.json 归属 — PASS
`storages/workspace.json`：
- L119 我的 id 在 `b4546068-...`（〔执行〕执行）的 `sessionIds` 内，该工作区路径 `E:\dshworkspacefor3\dsh-use\.orchestrator\roles\executor-45faee36`。
- 主工作区 `00ccec6d-...` 的 `sessionIds` 共 20 条，不含 750d81a4；其中 5 条为 state.json 中已不存在的历史遗留 id（2748924e、86cf9f52、d732079a、ed9d6119、78ead8f3），与本次新建无关。
- 说明：state.json 的 workspace 对象本身无 sessionIds 字段，成员归属由 sessions[].workspaceId 与 storages/workspace.json 双处一致证明。

### 4) 3081 页面/DOM — 未核对（401）
- `curl http://127.0.0.1:3081/` 返回 401（Connect to this Host 登录页），/api/health 返回 unauthorized；本会话没有 3081 的登录凭据，未做 DOM/侧栏核对，未尝试绕过鉴权。
- 因此“原生侧栏非主工作区显示我的标题 / 父会话面板不再出现新的子智能体项”仅以 state.json 字段推断，未经 DOM 证实。

### 5) subagent catalog — 未直接核对
- state.json 无 catalog 结构，只有 sessions 中旧会话 afd5e33a、2bb2229b 带 `"subagent": true`；我的记录不在其中、不带该标志。
- 因 3081 需鉴权，未调用 API/页面目录核对 catalog 实时返回。

## 汇总
| 项 | 结论 |
|---|---|
| 1 台账记录（workspace 非主、sessionKind=workspace-child、parentSessionId 正确、无 subagent:true） | PASS |
| 主工作区 session 数 16→16 且不含我；执行工作区含我 | PASS |
| 2 日志 header 无 origin/subagent/parentSession；cwd 为角色目录 | PASS（delegationDepth:0 为普通会话基线，按字面口径记 PARTIAL） |
| 3 workspace.json 归属 | PASS |
| 4 3081 DOM/侧栏 | 未核对（401，无凭据） |
| 5 subagent catalog | 未直接核对（401）；仅证明 session 记录无 subagent 标志 |
| 权限回读先于派工、retries=0 | PASS（state.json L15713-L15716，verifiedAt 12:00:45.526Z = startedAt） |
