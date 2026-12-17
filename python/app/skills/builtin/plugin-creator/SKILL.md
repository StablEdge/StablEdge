---
name: plugin-creator
description: "创建、开发、调试、校验、打包和迁移 StablEdge 插件。适用于 Plugin Workspace、Topbar、独立窗口与出现位置、Plugin Worker、Global Worker、Agent 联动、存储与文件、外部 API/设备数据、plugin.json、插件 I18N、.seplugin/.seworker 及安装调用排障。"
progressive:
  always:
    - current-rules
    - engineering-constraints
    - forbidden-boundaries
resources:
  - path: architecture-quickstart.md
    role: reference
  - path: walkthrough.md
    role: reference
  - path: sdk-reference.md
    role: reference
  - path: manifest.md
    role: reference
  - path: workspace-agent.md
    role: reference
  - path: storage-files.md
    role: reference
  - path: network-host-services.md
    role: reference
  - path: worker-security.md
    role: reference
  - path: agent-interactions.md
    role: reference
  - path: external-data-ingress.md
    role: reference
  - path: background-events.md
    role: reference
  - path: delivery-troubleshooting.md
    role: reference
  - path: windows-surfaces.md
    role: reference
  - path: chat-chip-drag.md
    role: reference
---

# StablEdge 插件创建器

本文件只提供必须常驻的规则与分册路由。详细内容按任务用
`skill(action='read_file', skill_name='plugin-creator', path='<分册>.md', offset=1, limit=200)` 读取。

分册属于 Skill bundle，不在工作区。禁止为了阅读而复制 Skill、使用通用文件工具访问技能目录，或把 reference 分册写入用户项目。

## 当前规则 {#current-rules}

1. 新插件使用 `schema_version: 3`。可用的判定依据只有三个：当前 Host 的 `plugin_pack` 与
   安装校验、运行时注入的 `window.stabledgePlugin`、本 Skill 分册。分册中出现的
   `plugin/protocol/...`、`plugin/sdk/...` 等只是平台真源的名称，用户机器上没有这些文件；
   插件目录与文件由插件创建模式在用户工作区现场生成，不依赖外部模板或脚手架。
2. 默认选择最小架构：只要 Workspace；需要后台计算或让 Agent 直接调用时再加 sandbox Plugin Worker；
   只有共享、重型、版本独立能力才使用 Global Worker Service。不创建无用 Worker。
3. 源码清单不写 `publisher_key_id` 与 `signature`；`plugin_pack` 的产物一律带本机创作者签名，不是官方
   签名。安装页展示来源、权限、网络和 trusted Worker 风险；装完默认停用，要启用后才生效。
4. 打包优先调用当前会话真实暴露的 `plugin_pack`，先读取工具 schema。不得手工 ZIP 改后缀、
   伪签名或用官方 CI 私钥流程冒充第三方交付。
5. Surface 外网只走 `stabledgePlugin.net.fetch`，Host 服务走 `services.invoke`；真实 Worker
   只走 Host Broker。界面拿到的授权不会带给真实 Worker，Worker 权限按 Worker id 单独授予。
6. `requested_permissions` 是申请上限，不是授权结果。required/optional 都必须进入对应 grant，
   Host 是最终权限裁决者。
7. KV 仅存有界设置、索引和 `blob_id`；文档、图片、Base64、大对象使用 Blob。Blob 字节与
   `blob_id` 持久，`src` 只属于当前 session，重开后用 `resolve/list`。
8. Agent 可通过 snapshot/action、`agent.trigger`、`agent.lite`（插件以用户名义发起 Agent Lite
   对话）和声明的截图 Provider 与插件交互；每项能力分别声明、授权和验证，不能因存在包内 Skill
   自动获得其它能力。读用户额度与用量用 `account`。包内 Skill 只给 Agent 看，按下表决定带不带，不照模板默认带：
   | 要让 Agent 做的事 | 包内 Skill（`contributions.skills`） |
   | --- | --- |
   | 读 snapshot、发 action（有 Workspace 时还要 `agent.context`），或经 `plugin_worker` 调 Worker | 带 |
   | 都不需要：只做界面、窗口、顶栏、示例卡、后台任务，或只用 `agent.trigger` / `agent.lite` | 不带，`agent.context` 也不申请 |
9. Worker 初始化握手 `methods` 只列真实业务 operation；生命周期 RPC 不进入业务 allowlist。
10. 插件产品文案和 UI 词条只放插件包，不写入主应用 `src/i18n/**`。
11. 插件**可以**在无 UI、无 Agent 消息时后台运行：定时/启动/唤醒任务用 `triggers[]`，
    SSE/WebSocket/云端 Webhook 事件监听用 `event_channels[]`，密钥用 `credentials[]`，均由
    Host 调度并调用 Worker operation（见 `background-events.md`）。Worker 不得自建定时器或
    socket；后台事件不能主动叫起 Agent 或弹通知。
12. 插件可出现在独立窗口 / 悬浮窗（`windows[]` + `ui.window*`）、一级导航整页（`pages[]`）、个人信息条
    （`profile_items[]`）和编辑器声明（`editors[]`）；窗口、整页、编辑器都引用已声明的 workspace。被单实例窗口引用的
    workspace 默认**没有面板**（保留须写 `launch: "panel"`），细则见 `windows-surfaces.md`。

## 工程化硬约束 {#engineering-constraints}

### 插件开发者必须遵守 {#plugin-author-constraints}

适用于所有插件源码（包括第三方）：

- 最小权限：只申请实际使用的权限，optional 未授权时有降级路径；
- 封闭文件集：包内只有 `plugin.json` 与 `payload/`，由打包器生成 `files`；
- UI 只经 `window.stabledgePlugin` 访问宿主，不直触 FS、Shell、Tauri API 或主应用状态；
- 所有失败路径在 UI 可见，按 `error.code` 分支，不吞错、不伪造成功；
- 持久化状态可迁移、可回滚：升级读得懂旧 KV/Blob，失败保留旧数据；
- 撤权、禁用、升级、session 结束后停止使用旧引用与旧 token。

插件自身的文件行数、代码风格和测试框架由插件作者决定，平台不限制。

### 仅在修改 StablEdge 平台时适用 {#platform-constraints}

以下条目约束 Host、前端或 sidecar 的实现，对插件源码**不适用**，只供平台开发者参考：

- 契约先于实现；跨进程 DTO、方法、事件、错误码和阈值有单一真源；
- Host command 保持薄层，受控 FS/Net/设备能力走 Security Gateway/Broker；
- 运行时逻辑文件不超过 350 行，常量集中，不新增裸 `any`；
- 新增字段向后兼容；持久化变化必须有迁移、回滚和卸载语义；
- 成功、拒绝、边界、取消、超时和恢复路径都有自动化测试；
- 结构变化同步项目结构/切片文档，并留下独立 review log。

## 不可违反的边界 {#forbidden-boundaries}

1. 插件自己的页面始终运行在 sandbox iframe；独立窗口由 Host 创建并把 iframe 挂在宿主壳页里，
   插件不创建原生 WebView、不绕过 CSP。
2. 不直接使用 OS 路径、裸 socket、设备句柄、Keyring、Tauri command、shell 或主应用数据库。
3. Worker 只接收相对范围或 opaque token；不传长期凭据、绝对路径或其他插件身份。
4. `files` 封闭列出全部包内文件及 SHA-256；拒绝符号链接、绝对路径、`..`、重复 entry 和漏项。
5. 不关闭 schema、hash、签名、CSP、MIME、scope 或权限校验来解决安装/调用问题。
   新插件**必须带图标**：`payload/resources/icon.png`，**恰好 200×200** 的 PNG、≤ 500 KiB，
   在 `contributions.resources` 声明为 `image/png` 并由根级 `icon.resource_id` 引用；
   `plugin_pack` 打包门禁会拒绝缺图标或尺寸不符的源码（见 [manifest.md](manifest.md) 的 icon 一节）。
6. 不臆造 SDK：不存在 `storage.blob.get/text`、任意目录 API、任意 Host service 或任意 Agent。
7. 不把大对象塞进 KV、snapshot、单帧 Bridge 或 Worker JSON-RPC。
8. 不在 snapshot、日志、错误、URL、包或插件 I18N 中泄露凭据、token、路径和原始业务正文。
9. 工具失败、`applied != true`、version 未增长或产物不可验证时不得声称成功。
10. reference 分册只读，不复制到工作区，不链式引用未声明资源。

## 真源优先级 {#source-of-truth}

**插件开发**按以下顺序裁决：

1. 当前 Host `plugin_pack` / 安装校验的结构化错误码与 message；
2. 运行时实际行为：`ready()` 返回、`granted_permissions`、Bridge/Worker 错误码；
3. 本 Skill 分册；
4. 示例插件、旧版本说明和历史对话。

没有独立的“只校验不出包”工具：`plugin_pack` 的 `output_path` 指向临时文件即完成打包校验（Manifest、封闭文件集、图标、ui_catalog、包内 Skill）。
打包通过不等于能装上：最低应用版本、保留名称、`publisher` 是否变更只在安装时检查（见 `delivery-troubleshooting.md`）。

**修改平台时**（仅平台开发者）按以下顺序裁决，并把过期文档列入同一改动：

1. 当前 Host 安装/运行时安全校验；
2. `plugin/protocol/v3/manifest.schema.json`；
3. Workspace/Worker registry 与 Schema；
4. codegen 生成的 Rust、TypeScript、Python 类型和常量；
5. `plugin/sdk/workspace.ts`、`plugin/sdk/worker/index.ts` 与实际注入 SDK；
6. `docs/plugin-workspace-standard-v1.md`、Quickstart 和本 Skill 分册；
7. 示例插件、旧版本说明和历史对话。

不得用旧示例覆盖当前 schema，也不得只改文档掩盖运行时契约错误。平台尚未发布的能力必须明确
标为设计目标，不能写成可调用 API。

## 能力路由 {#capability-routing}

按任务读取最少分册：

| 任务 | 必读分册 |
| --- | --- |
| 选架构、建目录、最小文件结构 | `architecture-quickstart.md` |
| 第一次做插件；界面 + Worker + Agent + 窗口从源码到安装的完整示例 | `walkthrough.md` |
| 查 SDK 方法/返回类型 | `sdk-reference.md` |
| 写/审 Manifest v3、I18N、权限、新对话示例卡（`starter_cards`，含背景图）、对话包裹（`chat_chips`） | `manifest.md` |
| Workspace 初始化、事件、I18N | `workspace-agent.md` |
| 任何插件 UI 的样式、亮暗主题、表单控件（**写 CSS 前必读**） | `workspace-agent.md`「插件 UI 主题与视觉」 |
| KV、Blob、拖放、文件对话框 | `storage-files.md` |
| HTTP、Host service、外链 | `network-host-services.md` |
| Plugin/Global Worker、Broker、安全 | `worker-security.md` |
| snapshot/action、trigger、Agent Lite、capture、Agent 侧两个工具能做什么、无界面插件 | `agent-interactions.md` |
| 账号额度与用量（`account`） | `sdk-reference.md` 第 10 节 |
| 外部 API、USB、结构化/高频数据 | `external-data-ingress.md` |
| 后台运行、定时同步、事件监听、凭据 | `background-events.md` |
| 校验、预览、打包、安装、排障 | `delivery-troubleshooting.md` |
| 独立窗口、悬浮窗、整页、信息条、编辑器声明 | `windows-surfaces.md` |

涉及多域时读取对应多册；不要整套全读。分册与代码冲突时，以当前 Schema、registry、生成类型和
Host 校验为准，并修正文档漂移。

## 实施顺序 {#implementation-flow}

1. 读取 `architecture-quickstart.md`，确认最小架构、数据规模和权限面；第一次做插件先照 `walkthrough.md` 做一遍。
2. 读取 `manifest.md`，先写 Manifest v3 和贡献/权限组合。
3. 按能力路由读取分册，实现 UI、Worker、存储、网络或 Agent。
4. 使用 `sdk-reference.md` 核对所有 API 名、参数和返回值，不凭旧样例猜测。
5. 实现插件私有 I18N、失败恢复、撤权和 session 生命周期。
6. 按 `delivery-troubleshooting.md` 校验、预览、真实打包、安装并启用。
7. 观察实际 ready/grant、Worker handshake、snapshot、持久化和错误码。
8. 只在证据齐全后报告完成；否则准确说明源码/校验/打包/安装停在哪一层。

## 完成标准 {#completion-criteria}

插件交付：

- Manifest v3、贡献、权限、Worker/service 和包内文件组合通过 `plugin_pack` 校验；
- `files` 封闭、哈希正确，签名状态与发布说明一致；
- 使用的 API 都在 `sdk-reference.md` 与运行时 SDK 中存在，无臆造方法；
- KV/Blob、网络/设备、Agent 和 Worker 均满足各自生命周期与配额边界；
- 界面里每一条 `worker.invoke` / `invokeCancelable` 调用路径都从界面实际触发、在真实宿主里成功过
  一次；Agent 用 `plugin_worker` 调通不能代替（两条路径各自传 `policy` 和参数）。本电脑模式 Worker
  须验证授予后成功、未授予时界面给出授权引导；做不到实际触发的路径在交付说明里逐条列为「待用户
  实测」，不得写成已完成；
- 两个以上 surface（面板、窗口、整页、编辑器）共用同一份数据时，一处改动后其余 surface 能看到最新
  数据（`surface.postMessage` 通知或重新读存储），不存在各自持有一份、互不同步的状态；
- 没有超过 1 MiB 的单次 Bridge 请求（常见于把图片 base64 放进 `worker.invoke` 的 `input`），大数据
  按 `sdk-reference.md` 3.3 分块；
- Workspace ready、I18N、刷新恢复、撤权、禁用和卸载场景通过；
- 亮暗跟随**应用**主题：在应用里切换亮/暗后界面随之切换，且应用与系统主题相反时仍正确；
  CSS 中没有 `prefers-color-scheme` 明暗判断；
- `payload/ui/` 下的 CSS（含 HTML `<style>` 与 `style="…"`）不含裸颜色值：无 hex、`rgb()`、
  `hsl()`、`Canvas`/`CanvasText`，唯一例外是 `:root` 里一行 `--se-accent` 覆盖；颜色、字号、
  圆角、字体都用 `--se-*` 变量；
- 按钮、输入框、下拉、多行文本、复选框、开关等表单控件使用 `.se-*` 组件类；
- 未声明 `ui.theme: "none"`；确需声明时在交付说明里写明理由，并自行完成亮暗适配；
- Agent 写操作有 `applied=true`、更高 snapshot version、`last_action.status: "applied"`、`last_action.event`
  与发出的 `event` 相同和一致 UI；失败时有 `last_action` 失败回执；
- `.seplugin` 由 `plugin_pack` 生成并可验证，否则只声明源码完成；`.seworker` 没有打包工具，见 `worker-security.md`；
- 未申请多余权限，没有 Agent 能力却带包内 Skill 也算多余（判定见当前规则 8）；未泄露凭据、路径或原始大对象。

仅修改平台实现时追加：相关 codegen、typecheck/lint/test、Rust/Python 门禁和 review log 完成。

## 排障入口 {#troubleshooting}

读取 `delivery-troubleshooting.md`，按“schema → entrypoint → closed files/hash → grant/scope →
session → Worker handshake → 业务状态”顺序定位。优先修正契约或实现，禁止降低 Host 安全策略。
