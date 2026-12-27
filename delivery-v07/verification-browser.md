# v0.7.0 真实宿主隔离浏览器验证记录

日期：2026-12-27  
执行：研发员（developer 角色会话），使用 ego 浏览器驱动真实 Chromium（非无头伪造 DOM）操作隔离 DSH 宿主。

## 环境与隔离

| 项 | 值 |
| --- | --- |
| 临时 DSH_HOME | `E:\dshworkspace\dsh-0.3-trial\verify-v07-home-20261227`（真实 profile 的临时副本，验证后已删除） |
| 工作目录 | `E:\dshworkspace\dsh-0.3-trial\verify-v07-work-20261227`（mock 脚本与日志，验证后已删除） |
| 隔离宿主 | `node ...\dsh\lib\bin.js web --no-open --port 3098`，独立 token |
| 模型 | 本地 mock `127.0.0.1:3099`（Anthropic SSE 形状，支持 `MOCK_TOOL_CALL:` 触发 orch_* 工具调用），**未连接任何真实模型** |
| 真实宿主 | `127.0.0.1:3081`（PID 22036）全程未重启、未修改；验证结束后复检仍在监听同一 PID |
| 插件副本 | 隔离 profile 的 `profiles/web/node_modules/dsh-orchestrator` 为拷贝而非链接；修改源码后必须同步拷贝并重启隔离宿主才生效（本次一次「补丁未生效」即此原因，同步后通过） |

## 步骤与结果

| # | 操作 | 观察结果 | 截图/日志 |
| --- | --- | --- | --- |
| 1 | 首次打开隔离宿主 URL | 默认全屏进入「项目工作台」覆盖层（`shell.overlay`）；完成 onboarding 偏好表单（provider deepseek-official / model deepseek-flash / presets standard）；在「高级管理」里把 `default-workspace`（785f3b14…）设为主工作区后返回工作台 | 01-workbench-card.png（含空项目态较早截图） |
| 2 | 发起新项目空提交 | 校验失败，提示「请填写项目名」，不创建会话/项目 | — |
| 3 | 发起新项目：项目名「隔离验证项目A」、目标、验收标准，成员权限「完全权限」→「创建并打开负责会话」 | 自动新建 lead 会话「〔总控〕隔离验证项目A」`c9da1310-b28f-436d-9de1-34677f9d1dbf`（新原生会话）；project `proj_a3463c94bb`（status=in_progress，accessMode=full，ownerSessionId=新会话）；工作台关闭并打开负责会话；document.title=「〔总控〕隔离验证项目A — DeepSeek Harness」；消息经 mock 回复成功（未连真实模型） | — |
| 4 | 返回工作台看项目卡片 | 「我的项目（1）」卡片显示：项目名、状态「推进中」、负责人名称「〔总控〕隔离验证项目A」、进展摘要「暂无进展」、按钮「打开负责会话 / 修改项目」；「已完成（0）」；不展示 raw task id/席位/inbox | 01-workbench-card.png |
| 5 | 负责会话页 header.leading | 顶部出现明显「← 返回项目」按钮，点击重新打开工作台 | — |
| 6 | 发起 orch_ask_user（mock 工具调用：`{projectId, question, context}`） | 工作台「需要你决定（1）」显示问题与「打开对话回答」按钮；仅点开对话不提问不清除；在负责会话发送真实用户消息后自动标为 answered（answeredSeq=34），待决定区消失；重启宿主后保持 answered 不复活 | 02-workbench-question.png、03-workbench-question-cleared.png |
| 7 | 发起专长提案（orch_specialty propose，roleRef=developer） | 「需要你决定（1）— 待确认专长提案」显示 所属角色：研发 · 建议名称：隔离验证专长 / 范围 / 理由 / 批准 / 拒绝；点「批准」→ proposal status=approved，specialties 新增 `sp-developer-854d4365`（active），待决定区消失 | 04-workbench-proposal.png |
| 8 | 第二个提案「隔离验证专长B」→ 拒绝 | proposal status=rejected，未创建专长，待决定区清空 | — |
| 9 | 修改项目表单 | 字段含 项目名 / 目标（goal brief）/ 验收标准 / 成员权限(full|workspace) / 成员会话 ID / 项目记忆；改验收标准并把权限改为 workspace → 保存 → state 中 accessMode=workspace、acceptance 更新，弹窗关闭 | — |
| 10 | 右上角「高级管理」 | 打开旧调度台次级页面，全部旧 tab 可达：总览、任务、通用档案与偏好、角色与专长、记忆与状态（高级）、通知、审计、设置；切到「角色与专长」正常渲染旧内容；「← 返回项目工作台」返回 | 05-advanced-admin.png |
| 11 | 「切回 DSH 原生界面」 | 覆盖层消失，`localStorage['dsh-orchestrator.view']=native`，原生侧栏保留「项目」入口，会话头「← 返回项目」仍在；刷新页面后仍为 native（不强行再盖住）；点侧栏「项目」可重新打开工作台 | — |
| 12 | 控制台检查 | 注入 `error`/`unhandledrejection`/`console.error` 捕获并刷新，再执行 发起新项目(取消)→高级管理→返回→打开负责会话→返回项目→切回原生：捕获数组为空 `[]` | — |
| 13 | 窄屏（CDP `Emulation.setDeviceMetricsOverride` 390×844 mobile） | 工作台单列排版、触控目标足够大、无横向溢出（页面最小宽度 500，scrollWidth==clientWidth）；发起新项目表单同屏可滚动 | 06-workbench-narrow.png、07-narrow-new-project-dialog.png |
| 14 | 禁用/卸载插件：从隔离 profile `package.json` 的 `dsh.profile.bundles` 与 `dependencies` 移除 `dsh-orchestrator`，重启隔离宿主 | 启动日志无 `[dsh-orchestrator] ready`；页面无 `.orch-overlay`、`[class*="orch-"]` 计数 0、无 `.orch-return-btn`、侧栏无「项目」；`GET /api/dsh-orchestrator/state` → `404 not found`；原生侧栏其它入口（插件/自动化任务/Purge/更多）正常，无控制台错误 | 08-native-after-disable.png、logs/host4.log |
| 15 | 清理 | 停止隔离宿主（3098）与 mock（3099），端口已关闭；真实 3081 仍监听（PID 22036）；删除 `verify-v07-home-20261227` 与 `verify-v07-work-20261227`，复检不存在 | logs/host3.log、host4.log、mock2.log |

## 说明与局限

- 模型为本地 mock，仅验证插件自身后端/工具/UI 链路；真实模型是否稳定遵循「先 orch_ask_user 登记再向用户提问」的提示词约束未用真实模型验证（工具描述/协调者系统提示已写入该约束，并由自动化测试断言）。
- mock 下没有真实 worker 任务，卡片进展摘要显示「暂无进展」；摘要截断/计数逻辑由 `test-v07.mjs` 的 summary 断言覆盖。
- 窄屏截图基于 CDP viewport 模拟（390 宽，页面最小 500 宽），未在真实手机上验证。
- 本次验证发现并顺带修复了 v0.6.1 遗留缺陷：`orch_specialty` propose 的入参字段名不匹配导致报「文本不能为空」；修复为 `reason` 缺省回退 `rationale`。
