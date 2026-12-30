# 只读排查：成员创建为“子智能体”而非“子会话”

结论：DSH 中 subagent 的每次运行确实是一个独立 Session（header 有 parentSession、origin=subagent、delegationDepth=1），但原生 UI 统一叫“子智能体”，并通过 workspace 侧栏过滤隐藏，只显示在父会话的“会话面板 → 子智能体”分栏和面包屑切换器里。因此用户看到的“子智能体”不是另一个对象，而是 DSH 对 subagent 子 Session 的原生呈现名称；原生侧栏没有把它当嵌套“子会话”行显示。

## 1. DSH 源码与文档证据

- 中文文案：`E:\dshworkspace\dsh-0.3-trial\dsh\node_modules\@deepseek-ai\dsh-client-ui-subagent\src\client\locales.ts:8` `'section.title': '子智能体'`；`:24` `正在加载子智能体…`；`:39` `tree.aria: 子智能体会话`；`:44` `此子智能体暂时只读`。
- 原生展示位置：`dsh-client-ui-subagent\README.zh.md:12`：在会话面板的「子智能体」分栏中浏览本地子代理对话，“普通侧边栏省略子代理对话”。`:28`：分栏 `subagents` order 200，标题为“子智能体”；根会话和子会话都平铺列出可达下级；选择 child 用 `{parentSessionId, childSessionId, mode}` 地址打开对话。`:34` 会话面板活动与侧栏箭头。
- 原生侧栏隐藏：`dsh-client-ui-workspace\src\client\tree.ts:49` 计算主视图行时遇到 `origin === 'subagent' || origin === 'side'` 上溯父会话；`:255` `sessionVisible()` 对 subagent/side 返回 false。README.zh.md:14 明确“subagent 与 side 来源的 Session 则保持隐藏”；:98 主视图显示子代理 Session 时列表选中最近的普通祖先行。
- 父子 Session API：`dsh-subagent\README.zh.md:63` `startActivation({ provider, label, name?, prompt, parent, signal, delivery })` 返回 `{ childId, name, messageId?, result, dispose }`，本地子级接受后续消息并支持冷恢复；`:91` `sendMessage()` 允许在线根和驻留可继续子代理；`:111` “兑现即发布”。子级不是临时伪会话，而是持久 Session。
- 关于“fok”：`dsh-client-ui-workspace\README.zh.md:94` `forkSession` 称为“创建子会话”，但 `dsh-api-session-controller\README.zh.md:71` 说明 Fork 复制事件前缀到独立 Session；workspace README:70 成功 fork 不 retain 子会话、不打开历史；它不会变成父会话下嵌套显示的普通会话。`dsh-client-ui-chat\README.zh.md:86` 也把 fork 出的对话作为独立分支显示继承分隔线。
- 结论：DSH 没有另一套“普通嵌套子会话”UI/API；主会话产生的持久父子关系就是 subagent 机制；`fork` 是独立分支会话，`side` 也是隐藏来源。原生把这类 Session 标注为“子智能体”。

## 2. 本机 3081 实测

### 数据层（成员 Session header）
文件：`E:\dshworkspace\dsh-0.3-trial\home\sessions\--E-dshworkspacefor3-dsh-use--\afd5e33a-9108-44d9-a118-39d18cd48492\session.v4.jsonl.zstd`
解压后的首行 header（只读，不改文件）：
```json
{"type":"session","version":4,"id":"afd5e33a-9108-44d9-a118-39d18cd48492","createdAt":1798525086568,"cwd":"E:\\dshworkspacefor3\\dsh-use","parentSession":"session-e9cdda72-a6b0-48a5-95bb-2be038a93cab","isSeeded":false,"origin":"subagent","delegationDepth":1,"agentPreset":"ptc"}
```
这是独立的 Session id，且有父 Session 与 subagent 来源。

### 原生界面实测（浏览器 3081）
在父会话 `session-e9cdda72-a6b0-48a5-95bb-2be038a93cab` 的 DSH 原生页面（标题 `〔总控〕dsh-use`）打开“会话面板”，页面文本：
`会话面板 | 对话 | ... | 子智能体 | 2 | 共 2 项 | 子会话链路实机验收 | 22小时前 | 子会话链路实机验收 | 22小时前`
DOM 核对：侧栏 `[data-row-key^="session:"]` 共 8 条，其中无 `afd5e33a...` 成员行（`hasMemberInSidebar=false`）；父会话面板 `hasMemberInSubagentText=true`。截图：`E:\dshworkspacefor3\dsh-use\dsh-orchestrator\tests\evidence-subagent-vs-child-T21.png`。

### 插件工作台
浏览器 3081 插件工作台已单独显示成员卡片与会话详情（本任务未改代码），与原生 subagent 列表并存；用户所见“子智能体”来源为 DSH 原生会话面板文案，非插件不创建 Session。

## 3. 与用户预期的差距

用户说的“子会话”有两种含义：
1) 数据层会话对象/父子关系：已经是（parentSession + delegationDepth + 独立 Session）。
2) 原生侧栏嵌套显示的会话行：DSH 原生不支持把 subagent 作为普通嵌套行，原生故意隐藏 subagent/side 并改在父会话“子智能体”分栏展示。
所以现象是“创建了子智能体”而非用户预期“侧栏嵌套子会话”，本质是 DSH 原生呈现/命名限制，不是本次成员创建方式漏了 parentSession。

## 4. 可选修正方案（仅建议，未实施）

- A（推荐，最小风险）：保留 DSH 原生 subagent 机制；向用户明确原生界面名称就是“子智能体”，数据层是子会话；在插件工作台成员树/成员卡片中按父子关系缩进显示为“子会话/子智能体成员”，点击成员卡片可打开对应成员会话。插件已完成成员卡片和会话页签，可再增加“用 DSH 原生子会话地址打开”的入口。
- B（若必须在 DSH 原生侧栏看到嵌套子会话）：需改 DSH 原生前端包 `dsh-client-ui-workspace` 的 `sessionVisible/tree.ts` 过滤逻辑和行渲染（取消对 origin=subagent 的隐藏并缩进挂到父行），同时处理选择/焦点/移动端布局和 `dsh-client-ui-subagent` 的面板；属于 DSH 宿主前端改造，升级覆盖风险高，不建议私有插件直接改官方 bundle。
- C（若有独立嵌套 Session API）：当前 DSH 公共能力只有 subagent `startActivation` 与独立 `fork`，未发现“嵌套显示普通子会话”的独立创建 API；若未来 API 出现再切换。当前最优是 A，不破坏现有已通过测试的成员层级实现。

## 5. 本次操作范围
未改 dsh-orchestrator/index.js、client.js、state.json，未重载插件或重启 3081。仅新增本证据文档与截图；浏览器只做了只读页面切换/展开面板核对。
