# DSH Orchestrator · 主从工作区编排

面向 DeepSeek Harness（DSH）的可插拔第三方 Host + Client 插件：用户在唯一主工作区沟通，总控会话负责拆解、调度和汇总，角色子会话在独立子工作区执行并通过持久通知汇报。当前版本 `0.1.0`，在 Windows + DSH `0.3.0-rc.4` 的 `web` profile 实机验证。

> 这是社区实验插件，不是 DeepSeek 官方组件。本仓库仅包含插件源码与文档，不含本机业务数据、模型 API 密钥或 DSH 登录凭据。

## 安装（另一台 Windows 电脑）

前置：Git、可用的 DSH `0.3.0-rc.4` 安装，以及 DSH 中已配置好的模型。插件不依赖第三方 npm 包。

```powershell
git clone https://github.com/newyur/dsh-orchestrator.git
cd dsh-orchestrator
```

假设 DSH 的 `dsh` 命令已可用，当前使用 `web` profile：

```powershell
dsh plugin --profile web add (Get-Location).Path
```

如果 `dsh` 不在 PATH 中，可以直接调用已安装 DSH 包的入口。将下面两个路径改成公司电脑上的实际路径：

```powershell
$node = '<DSH 自带的 node.exe 路径>'
$dsh  = '<DSH 安装目录>\lib\bin.js'
& $node $dsh plugin --profile web add (Get-Location).Path
```

如果 DSH 使用自定义数据目录，调用前设置 `$env:DSH_HOME = '<DSH_HOME 路径>'`。我们的验证环境通过该入口安装，插件会以 `link:` 依赖指向克隆目录。

### 启用 bundle

安装依赖后，确认当前 profile 的 `package.json`（默认 `%DSH_HOME%\profiles\web\package.json`，本机验证安装的 `0.3.0-rc.4` CLI 没有自动写入）的 `dsh.profile.bundles` 包含 `dsh-orchestrator`：

```json
{
  "dsh": {
    "profile": {
      "bundles": ["...", "dsh-orchestrator"]
    }
  }
}
```

保留文件中已有的 bundle 和字段，编辑前备份该文件。插件支持热加载；若没有出现，完整重启 DSH。打开 DSH Web，左侧出现 **调度台** 即已加载。

### 更新

```powershell
git pull --ff-only
```

若 DSH 仍运行旧模块，在该 profile 的插件列表中先停用再启用，或完整重启。卸载时先在 DSH 中禁用/移除 bundle，再按需移除克隆目录。

## 使用

1. 在 DSH 左侧工作区列表，右键你的工作区，选择 **设为主工作区**；也可以在 **调度台 → 设置** 切换。右键菜单项依赖原生 contextMenus 扩展点。
2. 主工作区行前出现蓝条，标题后出现 `★ 主`。一个 profile 只有一个主工作区；切换主工作区会把原总控退役并保留历史。取消标记只解除编排，不删工作区或会话。
3. **设定主工作区之后再在该工作区新建的会话**会自动成为 `〔总控〕<工作区名>`，接管为协调者。设定前已经存在的会话标为 legacy，不会改角色或限制工具。
4. 直接对总控说目标。总控只分派，不直接执行；它调用 `orch_dispatch` 创建子工作区和子会话。子会话在自己的工作区执行，用 `orch_report` 回报；通知进入持久收件箱，唤醒总控汇总或继续调度。
5. 左侧 **调度台** 包含总览树、任务、角色卡、记忆与状态、通知、设置。可重试、取消、发补充指示、改名/锁定、编辑角色与共享信息。管理接口使用 DSH 登录鉴权并校验同源请求。
6. 首次使用先在模型选择器为总控选好模型；worker 默认继承。角色卡可选择单独覆盖模型。

### 命名与职责

- 内部以稳定 `roleRef` 做权限引用，不按显示名授权；工作区 ID 与会话 ID 稳定且不随名称变化。
- 自动显示名：总控 `〔总控〕主题`；研发子任务所在工作区 `〔研发〕主题`。同级重名追加 ` · 2`。
- 派发时磁盘目录另用独立短 ID，例如 `<主工作区>/.orchestrator/workers/task-xxxxxxxx`；中文显示名和磁盘路径解耦。
- 用户可改显示名并锁定；执行者没有管理或自改名权限。修改角色标签同步未锁定总控/执行会话的显示名和运行时提示词；锁定名称不自动改。

## 内置角色与工具

| 角色 | 职责 | 限制/能力 |
|---|---|---|
| dispatcher 总控 | 接用户需求、拆解、分派、汇总 | 只调用 `orch_dispatch`、`orch_memory`、`orch_state`、`orch_role`、`orch_manage`、`orch_status`；普通执行工具由运行时 guard 拒绝 |
| executor 执行 | 完成具体任务并上报 | 普通 DSH 执行工具及 `orch_report/memory/state/status`；不能调度、提权、创建下级或自行排程 |
| researcher 调研 | 查证、给证据和结论 | 执行权限，以调研为主 |
| developer 研发 | 实现、构建、自测并报告残余风险 | 执行权限，以研发为主 |
| reviewer 审查 | 独立核对，默认只审查 | 执行权限，以审查为主 |

角色卡可配 `label`、`instructions`、自定义 `id`，以及可选 `model: { provider, model, reasoningEffort }`。内置角色可改提示词/模型但不能删除；仍被引用的角色不可删。worker 角色模型缺省字段继承父总控的会话局域模型，不改全局默认。模型/思考强度修改仅影响之后创建的 worker。

### 编排工具

- `orch_dispatch(title, brief, roleRef?, workspaceId?, sessionId?, workspaceTitle?, sessionTitle?)`：总控派新活；可新建子工作区/会话，也可给已有空闲子工作区开新会话。忙碌或等待确认的会话拒绝重复派发。
- `orch_report(kind, message, taskId?)`：worker 上报 `progress / result / blocked / question / error`。`result` 完成闭环；已取消任务不可上报。
- `orch_memory` / `orch_state`：`scope=session|workspace`，`action=list|set|delete|clear`，`key/value` 持久键值。用户可管理全部；总控可管自己和下属、主与直属子工作区；worker 仅可编辑自己的会话私有范围。
- `orch_role(action, role)`：总控查看/保存角色卡。
- `orch_manage(action, ...)`：`message / retry / cancel / rename`；对等待确认的会话补充指示会恢复任务。
- `orch_status`：返回树、任务、通知、角色、配置摘要。

### 记忆、状态与继承

- **工作区级**保存共享记忆（长期约定、事实）与状态（阶段、阻塞），同工作区会话共享；派生工作区读取主工作区的继承层。
- **会话级**保存私有记忆/状态，不自动写回工作区或兄弟会话。
- 运行时角色提示词顺序：职责边界 → 上级工作区信息 → 当前工作区信息 → 当前会话私有信息。越内层越具体；这些内容是参考数据，不扩大工具权限。
- 修改工作区条目会刷新其子工作区在线会话的提示词。

## 持久化

- 业务状态：`%DSH_HOME%\orchestrator\<profile>\state.json`，保存主工作区、角色、工作区关系、会话身份、任务、通知 outbox、审计与共享条目。
- 通知先入持久队列再尝试 `followup` 唤醒；未送达保留，成功投递记 `deliveredAt`。
- 自动失败重试默认最多 2 次，默认并行 4，可在调度台配置。宿主启动时将上次 running 任务重新入队。
- 插件不包含预置状态；首次加载会建立新的空状态。不同电脑各自维护业务数据，不随 Git 同步。

## 关于本机验证与已知边界

已在真实 DSH 与真实模型上跑通：自动识别总控、派活并创建研发工作区和子会话、子会话落盘、上报完成、通知送达并唤醒总控、`orch_status` 在 PTC 中返回数据、总控直接调用 `ops_bash` 被权限守卫拒绝、调度台各页渲染、角色/记忆写入。也验证了热停用后接口下线、主标识移除、原生工具权限恢复；重新启用后状态保留。

边界：

1. **不是 OS/容器沙箱。** 这是 DSH 工具调用层的编排与角色控制。worker 仍拥有 DSH 授予本机用户的权限，可以执行命令、读写文件；任意同权限本地代码可绕过插件直接触文件。不要用它承载不可信代码隔离。
2. 权限由运行时 `tools.restrict` 与 `tools.guard` 落地，不依赖模型自觉。第三方 agent-scoped 扩展若绕过 DSH 执行守卫，不在保证范围内。
3. 最终增量的工作区记忆继承与角色名称/提示词同步已通过语法检查和生产热加载，但未再次用真实模型完整重跑。自动重试、后台离线唤醒、重启恢复的完整故障注入仍属于待验证边界。
4. 宿主单进程单 profile 使用。原生侧栏归档/删除工作区不会自动级联业务台账；当前没有“清空所有编排历史”的 UI 按钮。
5. 记忆是共享键值条目而非向量检索；同一键最后一次写入生效并递增 revision，没有多作者合并审批。
6. 不提供精确金额预算、跨机分布式调度、worker 直接通信或旧 legacy 会话自动追派。微信/飞书等通知渠道不在本插件内；通知显示在 DSH 中。

## 开发目录

```text
dsh-orchestrator/
├─ package.json         DSH bundle 与 Web client 声明
├─ cordis.patch.yml     profile 插入行，无需修改原生源码
├─ index.js            Host：工具、角色守卫、调度、持久状态、HTTP 管理接口
├─ client.js           Web：调度台、主工作区星标、原生工作区菜单
├─ locale/zh-CN.json   中文名称与介绍
└─ icon.svg            图标
```

卸载时移除 bundle 与依赖即可撤销插件注册的工具、路由、UI 和运行时守卫；测试数据不会自动删除。
