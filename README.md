<p align="center">
  <img src="docs/assets/banner.svg" alt="DSH Orchestrator — 把 DSH 变成你的 AI 项目指挥台" width="100%">
</p>

<p align="center">
  <a href="package.json"><img alt="version" src="https://img.shields.io/badge/version-1.3.0-22d3ee?style=flat-square"></a>
  <img alt="DSH" src="https://img.shields.io/badge/DSH-0.3.0--rc.4-8b5cf6?style=flat-square">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-34d399?style=flat-square">
  <img alt="windows verified" src="https://img.shields.io/badge/Windows-verified-f472b6?style=flat-square">
</p>

<h1 align="center">DSH Orchestrator</h1>

<p align="center"><b>把 DeepSeek Harness 的主工作区变成 AI 项目指挥台。</b><br>
<sub>负责会话 · 岗位成员 · 项目与任务 · 权限与交付治理</sub></p>

> 社区实验插件，非 DeepSeek 官方组件。在 Windows + DSH `0.3.0-rc.4` 的 `web` profile 中验证。

## 为什么需要它

DeepSeek Harness（DSH）擅长单个会话里的长任务，但当你同时推进多个项目时，总会遇到这些问题：

- 谁在负责什么？谁在忙、谁在等、卡在哪一步？
- 任务交给哪个会话？交付到底验没验？
- 哪些旧会话、旧项目已经结束，可以从视野里收起来，但以后还能找回来？

DSH Orchestrator 在**不替代原生工作区与对话**的前提下，在你的主工作区之上加一层"指挥台"：一个（或多个）负责会话接活、拆解、派单、验收，岗位成员按专长常驻并复用，所有项目/任务/等待状态一屏看清。

## 核心能力

| 能力 | 说明 |
| --- | --- |
| **负责会话** | 主工作区里的负责会话彼此隔离、各自记忆；旧会话可显式"纳为负责会话"，不需要推倒重来。 |
| **动态团队** | 负责会话按项目拆解所需职责（需求分析 / UI 设计 / 程序开发 / 测试审查…），用 `orch_team` 定义、改名、改职责、归档并保留版本历史；**不再以固定角色模板或专长目录作为派活前提**，旧角色与专长只作历史数据保留。 |
| **成员复用与并行** | `memberMode=reuse/new/parallel`：复用已有成员会话（保留记忆与任务历史）、新建成员，或为同一职责并行创建多个成员（自动编号）；`workspaceMode=current/new/logical` 选择沿用当前工作区、新建工作区或仅逻辑归属。 |
| **统一档案** | 人设（含历史与回退）、记忆、状态、权限视图、项目/任务关系五类通用档案覆盖所有工作区与会话；工作区共享 + 会话私有覆盖；注入预算（总 300 token）内自动裁剪，超出部分折叠归档。 |
| **项目与任务** | 负责人拆解目标后派给成员，交付先封存、负责人只读核对后再验收；运行中补充用 `steer`，不打断当前生成。 |
| **项目作战室** | 项目卡四层信息（目标 / 当前卡在哪 / 在等什么 / 谁在推进），点开抽屉看任务链、交付与验收。 |
| **等你决定** | 负责人需要你拍板时登记问题，首页置顶提醒，回答后自动继续。 |
| **权限模式** | 每个项目可选访问模式（权限预设）；成员权限边界是协作规则，不是 OS 沙箱。 |
| **归档与恢复** | 负责人归档后本人及名下项目从默认视图与 KPI 隐藏，未结束任务自动取消不重跑；恢复后项目回来，任务保持原状态。 |
| **关联资源** | 不在编排台账里的原生工作区/会话，可以按负责人逻辑收编为"关联资源"只读展示，不移动原生位置、不改权限与任务归属。 |
| **数据与可靠性** | 状态损坏保留现场用备份恢复；宿主重启时运行中任务标记为"中断待确认"而不自动重跑；通知先持久化再投递。 |

## 界面预览

<p align="center"><img src="docs/assets/dashboard.png" alt="负责人总览：极简图标卡、HUD 概览与需要你决定" width="100%"></p>

<p align="center"><sub>负责人总览 —— 极简图标卡 + HUD 概览 + 需要你决定</sub></p>

| 负责人详情 | 项目作战室 |
| --- | --- |
| ![负责人详情](docs/assets/lead-detail.png) | ![项目作战室](docs/assets/project-room.png) |
| 职责、成员、项目与改名/归档操作 | 任务链、交付进度与验收入口 |

> 截图来自公开演示数据（虚构负责人与项目），可在隔离环境中复现。界面动效尊重系统 `prefers-reduced-motion` 设置。

## 安装

**前置条件**：可用的 DeepSeek Harness `0.3.0-rc.4`（`web` profile）与 Node.js；先在 DSH 中确认 `dsh` 命令可用。

PowerShell：

```powershell
git clone https://github.com/newyur/dsh-orchestrator.git
cd dsh-orchestrator
dsh plugin --profile web add (Get-Location).Path
```

bash / zsh：

```bash
git clone https://github.com/newyur/dsh-orchestrator.git
cd dsh-orchestrator
dsh plugin --profile web add "$(pwd)"
```

安装后**重启 DSH web 宿主**，在侧栏打开「AI 项目指挥台」。卸载或禁用插件（`dsh plugin --profile web remove dsh-orchestrator`）即可完全恢复原生 DSH 界面；插件不修改原生源码。

## 快速开始

1. **设置主工作区并接入负责会话**：在指挥台将主工作区指向你日常使用的工作区；旧的负责会话可右键纳管。
2. **发起第一个项目**：填写目标与验收标准，选择访问模式。
3. **让负责人拆解并派单**：负责会话按项目动态定义职责并派给成员——可复用已有成员、为并行新建同职责成员、或在需要时新建工作区；成员忙时任务自动排队。
4. **看板跟进**：首页查看 HUD、负责人卡与「需要你决定」；点开项目卡进入作战室查看任务链。
5. **验收或归档**：成员提交交付后负责人只读核对再验收；结束的负责人可归档，归档项留在「高级管理 → 已归档负责人」随时恢复。

更多操作细节（动态团队与统一档案、等待状态、权限预设、归档与恢复、侧栏显示开关）见 [docs/USAGE.md](docs/USAGE.md)。

## 权限与安全边界

- 本插件是**社区实验项目**，非 DeepSeek 官方组件，按 MIT 协议"按现状"提供。
- 项目访问模式里的 `full` 只表示把工具权限交给成员会话，**不是操作系统级沙箱**；请只在可信的本地工作区中使用。
- 归档级联、取消/恢复、改名、关联资源等动作只由用户发起，服务端校验负责人归属并写入审计；重复操作幂等。
- 插件只在本地 DSH 数据目录读写自身状态；不收集遥测，不向外部服务上传项目数据。
- 所有破坏性数据操作都先备份、可回滚；卸载插件后原生界面完全恢复。

## 文档

- [docs/USAGE.md](docs/USAGE.md) —— 日常使用、动态团队与统一档案、权限、归档与恢复、常见问题
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) —— 架构、数据流、原生集成点与状态模型
- [docs/TESTING.md](docs/TESTING.md) —— 测试矩阵与 `npm test` 运行方式
- [CHANGELOG.md](CHANGELOG.md) —— 版本演进（v0.1 → v1.3）

## License

[MIT](LICENSE) © 2026 newyur
