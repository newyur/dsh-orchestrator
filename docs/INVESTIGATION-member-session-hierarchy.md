# 只读调查：成员会话为何成为顶层主会话（task_ef751977ec）

## 结论

1. **根因不是 DSH 不允许子会话，而是 dsh-orchestrator 创建成员会话时根本没走 DSH 的子会话（subagent）机制。**
   - 编排台账里写入了 `parentSessionId`，但 DSH 原生 SessionHeader 里没有 `parentSession`、没有 `origin:'subagent'`、`delegationDepth` 为 0。
   - 该会话又被 `nativeWs.attachSession(sessionId)` 加进原生工作区成员表，所以 DSH Web 左侧工作区把它当成普通顶层会话显示，与〔总控〕dsh-use 平级。
   - 现有 4 个复用成员（09d8ccf8、da7d46fb、c3adf796、dc752ecb）以及协调者 e9cdda72 的持久化 header 全部是普通顶层会话（实测见证据 JSON）。

2. **DSH 的层级定义（源码证据）**
   - `@deepseek-ai/dsh-session/src/types.ts:118,133,139`：`SessionHeader` 的 `parentSession`、`origin`、`delegationDepth` 均为只读字段；`origin` 注释明确：**absence means an ordinary Session**；`origin` 取值只有 `subagent | side | rewind`。
   - `@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts:249-256`：`sessionVisible()` 对 `origin === 'subagent' || origin === 'side'` 直接返回 false，所以子会话不会成为工作区顶层行。
   - `@deepseek-ai/dsh-agent/src/index.ts:67-88,454`：`ctx.agents.create()` 的 `meta` 支持 `parentSession/origin/delegationDepth`，但只是创建 Agent；它不会自动建立父会话 catalog，也不负责子会话生命周期。
   - `@deepseek-ai/dsh-subagent/src/index.ts:275-291`：`ctx.subagents.startActivation(spec)` 是创建托管子会话的入口，要求 `spec.parent` 是**精确的、活着的父 Agent**。
   - `@deepseek-ai/dsh-subagent/src/child-agent.ts:127-143`：`childSessionMeta()` 才会真正写入 `parentSession: parentHeader.id`、`origin: 'subagent'`、`delegationDepth: childDepth`。
   - `@deepseek-ai/dsh-subagent/src/manager.ts:362-366,420-430,1052`：管理器写 `subagent/descriptor`、子会话 header，并由 `establishCatalogChild()`（`catalog.ts:149-162`）向父会话追加 `subagent/catalog`，父会话才能列出子会话。
   - `@deepseek-ai/dsh-api-session-controller/src/agent.ts:100-113`：`origin === 'subagent'` 的会话归 subagent 路由，generic Session 路由会拒绝。

3. **dsh-orchestrator 的实际创建路径（源码证据）**
   - `index.js:2194`：`dispatchDynamicTeam()` 调用 `createWorkerSession(parent, wsRec, nativeWs, 'executor', seatNo, effort, binding)`。
   - `index.js:2200`：随后只写编排台账：`sessionRec.parentSessionId = caller`，这是插件自己的状态，不是 DSH header。
   - `index.js:2302-2307`：`createWorkerSession()` 生成 `sessionId`，`rec` 里的 `parentSessionId` 同样只是编排台账字段。
   - `index.js:2333` 关键行：`handle = await ctx.agents.create({ sessionId, meta: { cwd, agentPreset: rec.agentPreset }, agentOptions: options.agentOptions })` —— `meta` 里没有 `parentSession`、没有 `origin`、没有 `delegationDepth`。
   - `index.js:2336`：`nativeWs.attachSession(sessionId)` 把该原生会话加进工作区成员表，成为左侧顶层行。
   - `index.js:8`：当前注入列表没有 `subagents`，所以编排器没有调用 DSH 子会话运行时。

## 现有成员会话实测证据

读取 `E:\dshworkspace\dsh-0.3-trial\home\sessions\--E-dshworkspacefor3-dsh-use--\<id>\session.v4.jsonl.zstd` 的首行（zstd 解压后 JSON）：

| 会话 | origin | parentSession | delegationDepth |
|---|---|---|---|
| 09d8ccf8-c4f1-42ae-9d52-9030b997349d（成员） | 无 | 无 | 0 |
| da7d46fb-1d31-42ea-9ba6-64c6be9f3026（成员） | 无 | 无 | 0 |
| c3adf796-2c2e-4f04-81cc-43b7e9dc28f4（成员） | 无 | 无 | 0 |
| dc752ecb-c62d-487d-a8e2-4b58a8aa6aea（成员） | 无 | 无 | 0 |
| session-e9cdda72-a6b0-48a5-95bb-2be038a93cab（协调者） | 无 | 无 | 0 |

完整机器可读证据与引用行号：`tests/session-hierarchy-investigation-T11.json`。

## 现有成员会话能否迁成子会话

**不能通过受支持的 API 原地迁移。**

- `SessionHeader` 字段是只读的，在 `agents.create()`/`data.create()` 时一次性构建（`dsh-session/src/types.ts:118-139`）。
- `dsh-api-session-controller/src/commands.ts:230-310` 的 `fork()` 只接受 `origin: 'side'`，而且创建的是新会话，不是把旧会话改父。
- 直接改写 `session.v4.jsonl.zstd` 里的 header 属于破坏持久化格式的未支持手段，还会缺失父会话 `subagent/catalog` 事件与子会话 `subagent/descriptor`，不推荐。

**可执行替代方案：**
1. 旧成员会话保留为只读历史（不删), 在编排台账里停用/归档；其任务记录仍可查。
2. 为后续任务创建**新的** DSH 子会话成员，把职责、必要上下文摘要、记忆条目迁移到新成员；编排器已有 `memberSessionId` 复用参数，可把新子会话设为后续 member。
3. 修复上线前的过渡期，派工时只用 `memberMode:'reuse'` + `memberSessionId` 复用现有成员，或者不新建成员会话，避免继续增加顶层会话。

## 最小修复方案（建议）

**方案 A（推荐的受支持路径）：用 `ctx.subagents.startActivation` 替代 worker 的 `ctx.agents.create`。**

1. `index.js:8` 的 `inject` 增加 `'subagents'`（或在逻辑内 `ctx.get('subagents')` 取；建议显式注入以便加载顺序正确）。
2. 在 `createWorkerSession()`（`index.js:2302`）里改用 DSH 子会话运行时：
   - 取父会话的活 Agent：`const parentAgent = ctx.agents.get(parent.id)`；检查存在，否则报错。
   - 调用 `await ctx.subagents.startActivation({ provider: 'spawn', parent: parentAgent, label: name, name: <符合 [a-z][a-z0-9-]{0,31} 的唯一名>, childId: sessionId, prompt: <首个任务包内容>, agentOptions: options.agentOptions, agentPreset: rec.agentPreset, cwd, signal: abortController.signal, delivery: 'caller' })`。
   - 由管理器自动写入 `parentSession`、`origin:'subagent'`、`delegationDepth`、子会话 `subagent/descriptor` 和父会话 `subagent/catalog`，DSH Web 侧不会再把它列为顶层行。
   - **不要再对 worker 调用 `nativeWs.attachSession(sessionId)`**（`index.js:2336`），否则会把子会话加进工作区成员表。
3. 调度投递适配：
   - `startActivation()` 必须带初始 `prompt` 并会启动一次子会话回合；建议把“建席”与“首次任务投递”合并：首次派发时以该任务的 assigned 包作为 prompt，去掉当前重复入队的那一条（`index.js:1753` 附近）。
   - 后续任务不要再走 `ctx.agents.resume({resumeSessionId})` + `agent.followup()`（`index.js:1614-1631,1599-1603`）；改用同一树内的 `ctx.subagents.sendMessage(parentAgent, childId, content, { signal })`，它会处理冷/热唤醒。`agent.steer/cancel` 的现用逻辑也改为子会话管理器的 interrupt/dispose 语义或至少确认不会绕过管理器的运行登记。
   - `watchAgent()`、超时/重试、`lost` 检测等按子会话 activation 生命周期补对应处理；这是本修复的主要工作量。
4. 影响范围：
   - `index.js`：`inject`、`createWorkerSession()`、`dispatchDynamicTeam()` 的首次投递、`ensureLive/deliverPending` 的恢复与消息投递、`watchAgent/tick` 的存活检测；`client.js` 不需要改（左侧树是 DSH 自带 UI，按 header.origin 自动过滤；编排器自己的成员卡片读的是编排台账）。
   - `docs/SESSION_DETAILS_CONTRACT.md` 可补一句“成员会话 DSH header origin=subagent、parentSession=协调者会话”的契约；无新增对外字段。
   - 测试需新增：新成员 header 断言 `origin='subagent'`、`parentSession=<协调者id>`、`delegationDepth=1`；DSH 工作区 `sessionIds` 不含该子会话；左侧树不出现新顶层行；父会话 `subagentCatalog` 出现该成员；旧成员卡片仍正常。

**方案 B（不推荐，绕过运行时）：** 仍用 `ctx.agents.create`，但手动在 `meta` 里加 `{ parentSession: parent.id, origin:'subagent', delegationDepth: 1 }`，并向父会话追加 `subagent/descriptor`/`subagent/catalog`。这能让 UI 隐藏顶层行，但绕过了 DSH 子会话的所有权与生命周期管理；generic Session 路由会拒绝该会话（`agent.ts:100-113`），`subagent.sendMessage`/冷恢复的管理器台账也可能不一致，风险高于收益。

## 验证建议（修复实施后）

1. `orch_dispatch(memberMode:'new'|'parallel')` 新建成员后，读取该会话的 `session.v4.jsonl.zstd` 首行：`origin:'subagent'`、`parentSession:<协调者id>`、`delegationDepth:1`。
2. 从 DSH workspace controller 取 `dsh-use` 的 `sessionIds`：新成员不应被 `attachSession` 写入；DSH Web 左侧不出现新的顶层行。
3. 父会话 `subagentCatalog` 投影包含新成员 label/name；编排器成员卡片仍显示，且 5 秒轮询正常。
4. 既有普通顶层会话（包括旧成员）行为不变，未迁移的老会话按原样可读。

## 附：本次只读命令摘要

- `grep -n "orch_dispatch\|memberMode\|createWorkerSession\|parentSessionId" index.js`
- `sed -n '2125,2345p' index.js`
- DSH 侧：`grep -rn "parentSessionId\|origin === 'subagent'\|subagents.startActivation" ...`、`nl -ba` 抽取上述行号
- 实测 header：Node 读取各会话 `session.v4.jsonl.zstd`，`zlib.zstdDecompressSync(...).toString().split('\n')[0]`，结果写入 `tests/session-hierarchy-investigation-T11.json`
