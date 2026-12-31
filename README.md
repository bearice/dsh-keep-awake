# dsh-keep-awake

<div align="center">

**DeepSeek Harness 防休眠插件（界面跟随 DSH 全局语言）**

任意 agent / subagent / 后台任务运行时阻止系统休眠 · 全部空闲后按宽限期自动释放 · 手动保持唤醒 · 可选阻止屏幕关闭 · 可选：存在待执行定时任务时保持唤醒 · Windows / macOS / Linux · 设置持久化 · 多语言 Web 设置页

[![version](https://img.shields.io/badge/version-0.6.1-4176E6)](https://github.com/bearice/dsh-keep-awake)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh](https://img.shields.io/badge/DeepSeek%20Harness-dsh--plugin-4176E6)](https://github.com/deepseek-ai/deepseek-harness)

[English](README.en.md) | **中文**

</div>

<div align="center">

![设置页截图](screenshot.png)

</div>

## 功能总览

| 功能 | 位置 | 说明 |
|---|---|---|
| 实时状态 | 设置页「防休眠」 | 状态徽章（保持唤醒中 / 宽限中 Ns / 待机 / 已停用 / 助手异常）、运行中 agent 数、后台任务数、辅助进程平台 + PID |
| 活动判定 | — | 运行中的 agent（主 agent / subagent / workflow 子代理）+ 运行中的后台任务（`run_in_background` 命令 / 后台 subagent 任务） |
| 宽限期 | 设置页可配 | 全部活动结束后 15s–5m（默认 60s）自动释放防休眠 |
| 手动保持 | 设置页 | 无视活动状态强制保持唤醒，点击取消 |
| 阻止屏幕关闭 | 设置页可选 | 默认只防系统休眠、允许熄屏；勾选后屏幕也保持 |
| 定时任务保温 | 设置页可选（默认关闭） | 开启后只要存在待执行的定时任务就保持唤醒，保证到点能触发；任务清空后按宽限期释放 |
| 多语言 | 全局 | 跟随 DSH 全局语言（zh/en），未显式设置时跟随浏览器/系统，切换即时生效（含侧边栏标签） |

## 工作原理

每 5 秒轮询 + 事件即时重扫（`agent/status`、`subagent/start|end`、job 集变更）：

- **运行中的 agent**：`agents.list()` 中 `status === 'running'` 的 agent（覆盖主 agent、subagent、workflow 子代理）
- **后台任务**：`jobs.list()`（无归属任务）加上对每个活跃会话的 `jobs.list(sessionId)`，统计 `running`/`stopping` 的任务（覆盖 `run_in_background` 命令与后台 subagent 任务）；任务事件来自 `jobs.events.subscribe({ owners: 'all' }, ...)`
- **定时任务（可选，默认关闭）**：开启 `scheduleHold` 后每轮重扫调用宿主的 `schedule` 服务读取 `catalog()`，统计 `status === 'active'` 的任务，存在则保持唤醒。`schedule/changed` 事件发在 schedule 服务自身的上下文、cordis 事件只向上冒泡，本插件订阅不到，因此该判定依赖 5 秒轮询——新建任务最迟一个轮询周期内进入保温，删除/暂停任务最迟一个周期后进入宽限释放

检测到活动时通过 Node `child_process.spawn()` 启动一个平台辅助进程（树级终止，进程退出即释放休眠标志）：

| 平台 | 机制 |
|---|---|
| Windows | PowerShell `SetThreadExecutionState(ES_CONTINUOUS \| ES_SYSTEM_REQUIRED)`（勾选“同时阻止屏幕关闭”时加 `ES_DISPLAY_REQUIRED`） |
| macOS | `caffeinate [-d] -i -s` |
| Linux | `systemd-inhibit --what=idle --mode=block sleep 1e8` |

## 设置

设置页的改动通过 DSH 的 `settings` 服务写入 profile 的插件补丁（本插件自己的 Loader 行），重启后保留：

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `graceMs` | `60000` | 全部活动结束后的宽限期（15s–5m） |
| `preventDisplaySleep` | `false` | 同时阻止屏幕关闭 |
| `manualHold` | `false` | 手动保持唤醒 |
| `scheduleHold` | `false` | 存在待执行定时任务时保持唤醒。开启后设置页会显示待执行任务数与最近一次预定时间；宿主没有 `schedule` 服务时此项无效并在设置页提示 |

这些字段在 `Config` 中都标记为 volatile，因此改动即时生效、不会重挂插件；每次修改都带修订号做乐观并发，两个设置页同时改时后改的一方会收到 409 并自动刷新为最新值。宿主没有 `settings` 服务时（例如老版本 DSH）设置页仍可操作，但改动只在本次运行内生效，界面会显示相应提示。

## 兼容性

| 项目 | 要求 |
|---|---|
| DSH | `>=0.2.0-rc.1 <0.5.0-0`（`engines.dsh`；开发验证于 `0.2.1-rc.2`，`scheduleHold` 及全量回归验证于 `0.2.1-rc.4`，0.3 线验证于 `0.3.0-rc.1`） |
| Node | `>=22.0.0`（插件自身要求；0.3 线宿主自身要求 Node `24.22.3` 或 `26.13.1`） |
| `@deepseek-ai/schemastery` | `>=3.18.5 <4`（volatile 字段需要 3.18.5 起的 `.volatile()`；0.2 线宿主捆绑 3.18.5，0.3 线捆绑 3.20.0，行为一致） |

`dsh.compatibility.dshReleases` 声明实际验证过的 `0.2.1-rc.2`、`0.2.1-rc.4` 、`0.3.0-rc.1` 与 `0.4.0-rc.2`。`scheduleHold` 依赖宿主的 `schedule` 服务（0.2 / 0.3 线均捆绑自带）；宿主没有该服务时选项惰性降级为无操作，设置页会提示。

0.3 线的唯一源码改动是取"本插件自己的 Loader 行 id"的方式：`Entry.id` 在 0.3 变成带路径前缀的（如 `include:dsh-keep-awake`），且 `entry.fiber` 不再等于插件 apply 时的 `ctx.fiber`，原先"扫 entries 找 fiber 相同者"会取不到行 id、设置页静默退回内存默认值。现在优先读 `ctx.fiber.entry.options.id`（与 `settings.describe()` 的 `ns` 同源），旧宿主仍走扫描回退。

## DSH 0.4 升级

插件 0.6.0 修复了 DSH 0.4 将计时服务从 `timer` 改名为 `std:timer` 后插件一直等待依赖、无法激活的问题。轮询与宽限期改用 Node 原生计时器，插件卸载时清理轮询、取消宽限期并停止辅助进程；保留 0.2 / 0.3 兼容路径。Windows 辅助进程以隐藏窗口启动。

本次在 Windows / Node 26.15.0 / DSH **0.4.0-rc.2** 上通过隔离集成测试：真实 Loader、settings/config-editor 与 jobs-local；验证设置落盘和重启恢复、volatile 更新不重挂、修订冲突、活动计数、后台任务、定时任务保温、宽限释放及卸载清理。Agent 和 schedule 使用受控输入，HTTP 路由由测试服务器承载；客户端注册与语言切换标签使用契约测试。本次未进行完整 Web 页面人工验收、macOS/Linux 实机测试或旧版宿主重跑。

## DSH Desktop

插件 0.6.1 修复了在 DSH Desktop 设置页修改任何选项都返回 403、显示"连接错误"的问题（[#2](https://github.com/bearice/dsh-keep-awake/issues/2)）。Desktop 校验页面来源后，会在转发给本机宿主前去掉 `Origin` 与 `Sec-Fetch-Site`；现在两者都缺失且连接来自本机回环地址时放行，跨站来源仍被拒绝。已在 Windows 的官方 Desktop **0.4.0-rc.2** 中实际点击验证手动保持、重启后恢复与宽限释放。

## 多语言

界面使用框架 `locale` 服务（本插件的语言 namespace 为 `keep-awake`，zh/en 字典）：未显式设置语言时自动跟随浏览器/系统语言；在 DSH 语言设置中切换后即时生效（设置页正文与侧边栏标签均跟随）。

## HTTP 路由（loopback）

- `GET /dsh-keep-awake/state` — 当前状态（活动计数、定时任务保温视图（`pendingSchedules`/`nextDueAt`/`scheduleService`）、助手进程、配置，含 `revision` 与 `persistent`）
- `PUT /dsh-keep-awake/config` — 更新配置，body `{ "section": {...}, "revision": <可选> }`；修订号过期返回 `409` 并附最新状态、未知键返回 `400`

## 安装

```sh
# 在 profile 目录内（如 ~/.dsh/profiles/web）
pnpm add "dsh-keep-awake@<来源>"   # npm / github:bearice/dsh-keep-awake / link:<本地路径>
# 并把 "dsh-keep-awake" 加入 package.json 的 dsh.profile.bundles
pnpm install
# 重启 profile
```

## 开发

- 本地开发建议以 `link:` 方式挂入 profile（见上方安装步骤），`node --check lib/*.js` 做语法校验
- 包结构：`lib/index.js`（Host）、`lib/client.js`（Web 设置页）、`cordis.patch.yml`（挂载行）

### 回归验证

```powershell
pnpm test
$env:DSH_TEST_HOST = "<已安装的 @deepseek-ai/dsh 包目录>"
pnpm run test:dsh
```

集成测试使用临时 profile，不读取或修改日常 profile。测试期间短暂启动防休眠辅助进程，结束时自动释放。
