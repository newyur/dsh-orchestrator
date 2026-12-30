# 测试说明

本仓库自带完整的自动化回归（Host 行为 + Client 渲染逻辑），不依赖真实 DSH 数据或网络。

## 运行

```bash
npm run check   # node --check index.js / client.js / entity-base.js
npm test        # 运行 tests/test-*.mjs 全部 27 个测试
```

- 测试文件位于 `tests/`，命名 `test-*.mjs`；每个都是独立 Node 进程，使用临时目录作为数据目录，不读写真实 DSH 状态。
- `npm test` 由 `scripts/run-tests.mjs` 驱动：逐个以子进程顺序执行并施加超时；任一测试非 0 退出、超时（除下面说明的已知例外）或打印失败都会让整轮以非 0 退出。
- `tests/test-v07.mjs` 历史上打印通过信息后不会自行退出。runner 对它使用较短超时（默认 45s），**只有在 stdout 中发现 `test-v07 all passed, assertions: N` 时才记为预期通过**，否则失败；其余测试超时一律判失败。
- 只跑指定测试：`node scripts/run-tests.mjs v05 v12-client`（按文件名前缀匹配），或直接 `node tests/test-v05.mjs`。
- 环境变量：`ORCH_TEST_TIMEOUT_MS`（默认 240000）、`ORCH_V07_TIMEOUT_MS`（默认 45000）。

## 测试矩阵

| 测试 | 覆盖内容 |
| --- | --- |
| `test-entity-base.mjs` | 通用档案底座：角色卡、记忆/状态、偏好确认。 |
| `test-v03-integration.mjs` | 多负责会话、项目/任务主流程、权限与审计。 |
| `test-v04-protocol.mjs` | 投递协议、回执对账、封存与只读核对。 |
| `test-v05.mjs`、`test-v05-client.mjs` | 可靠性底座：数据损坏保留/备份恢复、中断恢复、调度、HUD 与界面组件。 |
| `test-v06.mjs`、`test-v06-client.mjs` | 访问模式、角色→专长、专长提案、分层记忆、schema 迁移。 |
| `test-v061.mjs` | 非终态任务占用席位、启动前冲突守卫。 |
| `test-v07.mjs`、`test-v07-client.mjs` | 项目工作台 UI、发起项目、「需要你决定」登记。 |
| `test-v08.mjs`、`test-v08-client.mjs` | 项目/成员状态派生、等待链、项目作战室。 |
| `test-v09.mjs`、`test-v09-client.mjs` | 负责会话优先指挥台、项目完成/终止/追加、高级管理。 |
| `test-v10.mjs`、`test-v10-client.mjs` | 归档级联隐藏、空壳过滤、负责人改名（原生会话标题）、图标卡与浮窗。 |
| `test-v101.mjs`、`test-v101-client.mjs` | 发布一致性（版本/文案/导出/README 链接）与 Portal 浮窗防遮挡布局。 |
| `test-v11.mjs`、`test-v11-client.mjs` | 常驻成员复用与排队、原生改名同步、归档级联、侧栏隐藏与开关。 |
| `test-v12.mjs`、`test-v12-reconcile-race.mjs`、`test-v12-client.mjs` | 关联资源透传与渲染、归档成员不复活、失联竞态回归、元数据与文档契约。 |
| `test-v13.mjs`、`test-v13-client.mjs` | 动态团队：职责定义/改名/改职责留史/归档、成员复用/新建/并行、工作区模式、跨负责会话隔离、旧数据迁移；统一档案：人设历史回退、私有覆盖共享、预算裁剪、无变化不写；Web 端统一档案视图、人设历史回退按钮、负责人动态职责区块、locale/版本文档契约。 |
| `test-bili-context-tools.mjs`、`test-ptc-sdk-bili-integration.mjs` | bili 上下文压缩工具在负责会话允许清单中的保留、工具面变化后的允许清单刷新与 PTC SDK 集成。 |

## 隔离浏览器验证（可选，开发时）

需要真实宿主行为时，在**临时 DSH_HOME 副本**上启动隔离端口的宿主（如 `web --port 3199`），再用无头 Chrome 检查界面与截图；绝不指向真实用户数据目录或线上端口。公开截图（`docs/assets/`）均来自虚构演示数据。
