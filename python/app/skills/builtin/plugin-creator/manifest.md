# StablEdge Plugin Manifest 参考

平台真源是 manifest v3 schema（`plugin/protocol/v3/manifest.schema.json`）。本文用于创建插件时快速
参考；字段冲突时，以当前 Host `plugin_pack` 与安装校验的结构化错误为准。

宿主打包和安装时跑的是自己的校验代码，不按 JSON Schema 逐条检查，两边有出入时按更严的那条写。只写在 schema 里、宿主当前
不拦的数量和长度限制：`workers` 最多 16 项、`contributions.workspaces` 最多 16 项、`contributions.knowledge_providers`
最多 16 项、`contributions.resources` 最多 64 项、`requested_permissions` 最多 64 项、`required_services` 最多 32 项、
`i18n.languages` 最多 32 项、`publisher` 1–120 字符。`platforms` 在 schema 里只能取 `windows-x86_64`、`macos-aarch64`、
`macos-x86_64`、`linux-x86_64`；宿主只看列表里有没有当前平台，没有就报 `PLUGIN_PLATFORM_UNSUPPORTED`，写了别的值不报错。
打包时也查平台：在 Windows 上打一个只写 `linux-x86_64` 的清单会被拒（`PLUGIN_MANIFEST_INVALID`，message 是
`plugin platform is unsupported`），在哪个平台打包就把那个平台一起写进去。
包内文件路径按 schema 只用 ASCII 字母、数字和 `._/-`，不要用空格、中文或别的符号。

宿主会拦的数量上限：窗口 8、整页 1、信息条项 2（每项菜单 6）、编辑器 8、顶栏项 16、示例卡 3、对话包裹 16、Skill 1、每个 workspace 的截图
Provider 8、trigger 32、事件通道 16、凭据 16、每个 Worker 的 `host_only_methods` 16。各自的字段规则见对应小节。

## 版本范围与要点

本手册按 0.4.5 的宿主写：`minimum_app_version` 一律写 `0.4.5`，低于 0.4.5 的宿主不在本手册范围。

- `contributions` 里有 `windows`、`pages`、`profile_items`、`editors` 四个可选数组，
  `requested_permissions` 里有 8 项窗口权限（`ui.window`、`ui.window.always_on_top`、
  `ui.window.hide_taskbar`、`ui.window.transparent`、`ui.window.position`、`ui.window.autostart`、
  `ui.window.web`、`ui.window.web_any`）和编辑器写回权限 `editor.write_document`。写法、取值边界与
  SDK 见 [windows-surfaces.md](windows-surfaces.md)。
- `requested_permissions` 里还有 `agent.lite`（以用户名义发起 Agent Lite 对话）和账号三项
  `account.balance`、`account.usage.models`、`account.usage`。写法见下文“requested_permissions”，
  SDK 见 [sdk-reference.md](sdk-reference.md) 第 10 节。
- Host 默认拒绝私网和本机目标；访问局域网或本机服务须为同一 `worker` 另申请敏感权限 `net.local`
  （见 network-host-services.md 第 2.1 节）。
- `publisher_key_id` 与 `signature` 在 schema 里成对可选，源码清单不写；`plugin_pack` 打包时一律用本机
  创作者密钥签名并写入这两个字段。这不是官方签名，安装时按开发者来源走确认流程。
- Workspace 与 Topbar Surface 可以声明 `connect`，网络请求仍须通过 `stabledgePlugin.net.fetch` 交给 Host 代理。
- Worker 可声明 `execution_policy: "sandbox" | "trusted"`，默认使用 `sandbox`。
- `plugin_pack` 可从任意普通目录打包，不要求源码位于固定 workspace。
- `net.fetch.scope.domains` 接受 `host`、`host:port`、`*.host` 与 `*`。当前它只用于安装页
  展示与清单校验：Surface（`worker: "host"`）与 Worker 的 `net.fetch` 运行时都不按域名
  拦截，详见 [network-host-services.md](network-host-services.md) 第 2、3 节。
- 包内 Skill 不要求同时有 Workspace；但没有 Workspace 时至少要有一个 Worker，Agent 才用得上（见下文
  「requested_permissions」末尾）。一个插件至多贡献 1 个 Skill。
- 0.4.6 起有 `contributions.chat_chips`（对话包裹）和示例卡 `action: "insert"`；用到它们的包把 `minimum_app_version`
  写成 `0.4.6`，见下文「chat_chips / 对话包裹」。
- 包内 Skill 不是必填项：打包和安装都不要求它。只有 Agent 要读 snapshot、发 action 或调 Worker 时才写；只做界面、
  窗口、顶栏、示例卡、后台任务，或只用 `agent.trigger` / `agent.lite` 的插件不写（判定表见 `SKILL.md` 当前规则 8）。

禁止使用已废弃的根级 `locales` 或 `workspaces[].title_locales`；插件多语言统一使用 `i18n.languages[]`。

`schema_version: 3` 的清单也不能再写旧版的根级字段 `capabilities`、`network_domains`、`entrypoint`、`resource_limits`、
`workspaces`、`agent_integration`，这些内容现在写在 `requested_permissions`、`workers[]` 和 `contributions` 里。写了其中任何
一个都会被拒，而 message 是 `manifest field is invalid: schema_version`，不会指出是哪个字段：看到这条 message 而
`schema_version` 明明是 3 时，先查这六个字段。

## 源码清单与可安装包

下面示例是交给 Host `plugin_pack` 的源码清单：

- `files` 初始写 `{}`，打包时根据 `payload/` 的真实字节重建 SHA-256。
- 源码清单不写 `publisher_key_id` 与 `signature`；二者必须成对出现，由 `plugin_pack` 或官方
  发布流程写入，禁止填写占位字符串或手工伪造。
- 源码目录不能直接改后缀安装；必须先用 `plugin_pack` 打包，再安装生成物。
- 打包只取源目录顶层的 `plugin.json` 和 `payload/`；打包通过不等于能装上，最低应用版本、保留名称和
  `publisher` 是否变更只在安装时检查。打包步骤、安装顺序和各自的错误码见
  [delivery-troubleshooting.md](delivery-troubleshooting.md)。
- `publisher` 一经安装就不能改：同一个 `plugin_id` 再次安装时它必须一字不差，否则报
  `PLUGIN_PUBLISHER_CHANGED`。先想好再填。

## Topbar Surface 源码清单

`worker: "host"` 是 Host 服务伪 Worker，不需要在 `workers` 中声明；可用权限见下文 “requested_permissions”。

```json
{
  "schema_version": 3,
  "plugin_id": "com.example.perf-monitor",
  "name": "Performance Monitor",
  "display_name": "性能监控",
  "description": "显示本机 CPU 和内存使用率。",
  "plugin_type": "utility",
  "version": "1.0.0",
  "minimum_app_version": "0.4.5",
  "icon": { "resource_id": "icon" },
  "contributions": {
    "resources": [
      { "id": "icon", "path": "payload/resources/icon.png", "media_type": "image/png" }
    ],
    "topbar_items": [
      {
        "id": "system-metrics",
        "side": "left",
        "label": "CPU -- · MEM --",
        "tooltip": "CPU 与内存使用率",
        "priority": 50,
        "entrypoint": "payload/ui/topbar.html",
        "bridge_version": "1.0",
        "min_width": 145,
        "max_width": 280
      }
    ]
  },
  "workers": [],
  "requested_permissions": [
    {
      "permission": "system.metrics.read",
      "worker": "host",
      "optional": false
    }
  ],
  "required_services": [],
  "platforms": ["windows-x86_64"],
  "files": {},
  "publisher": "Local developer"
}
```

Surface 通过 `stabledgePlugin.services.invoke("host.system_metrics", "sample")` 读取数据。静态 Topbar 只需 `id`、`side` 和 `label`，无需入口、权限或 Worker；但图标仍必填（200×200 PNG，见下文 icon 一节）。
顶栏项的三种写法和全部字段见下文「topbar_items」。

## Workspace + Worker 源码清单

```json
{
  "schema_version": 3,
  "plugin_id": "com.example.my-plugin",
  "name": "My Plugin",
  "display_name": "My Plugin",
  "description": "Example workspace plugin",
  "plugin_type": "workspace",
  "version": "0.1.0",
  "minimum_app_version": "0.4.5",
  "i18n": {
    "default_locale": "zh-CN",
    "languages": [
      {
        "locale": "zh-CN",
        "label": "简体中文",
        "display_name": "示例插件",
        "description": "示例工作区插件。",
        "workspaces": { "main": { "title": "主面板" } },
        "ui_catalog": "payload/i18n/zh-CN.json"
      },
      {
        "locale": "en-US",
        "label": "English",
        "display_name": "My Plugin",
        "description": "Example workspace plugin.",
        "workspaces": { "main": { "title": "Main" } },
        "ui_catalog": "payload/i18n/en-US.json"
      }
    ]
  },
  "icon": { "resource_id": "icon" },
  "contributions": {
    "resources": [
      { "id": "icon", "path": "payload/resources/icon.png", "media_type": "image/png" }
    ],
    "workspaces": [
      {
        "id": "main",
        "title": "My Plugin",
        "entrypoint": "payload/ui/index.html",
        "bridge_version": "1.0",
        "worker": "main",
        "allowed_placements": ["replace_files", "replace_editor", "replace_both"],
        "default_placement": "replace_editor",
        "drops": {
          "extensions": ["wav", "mp3"],
          "max_files": 4,
          "max_bytes": 67108864
        }
      }
    ],
    "skills": [
      { "id": "agent", "entrypoint": "payload/agent/SKILL.md" }
    ]
  },
  "workers": [
    {
      "id": "main",
      "entrypoint": "payload/worker/main.mjs",
      "protocol_version": "2.0",
      "isolation": "sandboxed_plugin",
      "activation": "on_demand",
      "resource_limits": {
        "memory_mb": 128,
        "cpu_percent": 25,
        "max_inflight": 2
      },
      "execution_policy": "sandbox"
    }
  ],
  "requested_permissions": [
    { "permission": "storage.kv", "worker": "host", "optional": true },
    { "permission": "storage.blob", "worker": "main", "optional": false },
    { "permission": "files.dialog", "worker": "host", "optional": true },
    { "permission": "agent.context", "worker": "host", "optional": false },
    { "permission": "agent.events", "worker": "host", "optional": false },
    { "permission": "ui.open_external", "worker": "host", "optional": true },
    { "permission": "agent.trigger", "worker": "host", "optional": true }
  ],
  "required_services": [],
  "platforms": ["windows-x86_64", "macos-aarch64", "macos-x86_64"],
  "files": {},
  "publisher": "Local developer"
}
```

权限的 `worker` 字段：界面用的权限写 `"host"`。上例只有 `storage.blob` 写了 Worker id，这样界面照样能用，
用户还能在 Worker 授权页把它授给 Worker，让 Worker 用 `host.blob.read` 读界面存的 Blob；Worker 不读 Blob
时这一项也写 `"host"`。

`resource_limits.max_inflight` 必须写（1–64），但目前只做校验：同一个 Worker 的调用一律串行，写多大都
不会并发（见 `worker-security.md`「Worker Protocol 2.0」里生命周期的第 5 条）。

不需要拖放时删除 `drops` 和 `storage.blob`。不需要用户对话框导入/导出时删除
`files.dialog`（申请它时必须同时有 `storage.blob`）。上例默认是可读写的 Agent 绑定 Workspace：
只读绑定可删除 `agent.events`；插件不需要 Agent 操作时（判定见 `SKILL.md` 当前规则 8），同时删除 `skills`、
`agent.context`、`agent.events`、UI 的 `context.publish` / action 监听和 Agent Skill 文件，不要照模板留着。
外链与 Host 网络见 [network-host-services.md](network-host-services.md)；主动触发、Agent Lite 与截图
Provider 见 [agent-interactions.md](agent-interactions.md)。

申请 `storage.kv` 不代表可以把资产库塞进单个 Key：宿主的存储上限是单项 8 MiB、单插件总量 256 MiB，
但界面写入要整项走一条 Bridge 请求（上限 1 MiB），实际单项写不到 1 MiB；KV 只适合放小而有界的数据。
完整文档、缩略图、Base64/Data URL 和无界数组必须写 `storage.blob`，KV 仅保存有界索引与
`blob_id`/必要元数据，禁止持久化会话临时 `src` 或整个 Blob 引用。重开后用
`storage.blob.resolve(blob_id)` 刷新引用；插件应通过 `storage.getUsage()` 展示用量并处理
KV/Blob 单项与总量错误。

可绑定 Workspace 不需要 Worker。Workspace 作用域权限（`agent.context`、`agent.events`、
`storage.kv`、`storage.blob`、`files.dialog`）按 workspace 授权，与权限上的 `worker` 字段
无关，可以直接归属 `worker: "host"`。例外是 Worker 自己调 `host.blob.read` / `host.blob.delete`
时要的 `storage.blob`、调 `host.kv.*` 时要的 `storage.kv`、调 `host.agent.context.get` 时要的
`agent.context`：它们是该 Worker 的 grant，要按 Worker id
声明，安装时不会自动授予，须由用户在 Worker 授权页授予（见 `worker-security.md`「Host Broker 调用」）。没有业务 operation 时，删除 workspace 的 `worker`、
`workers`、Worker 文件，权限全部写 `"worker": "host"`：

```json
"workers": [],
"requested_permissions": [
  { "permission": "agent.context", "worker": "host", "optional": false },
  { "permission": "agent.events", "worker": "host", "optional": false },
  { "permission": "storage.kv", "worker": "host", "optional": true },
  { "permission": "storage.blob", "worker": "host", "optional": false }
]
```

上例的 workspace 带 `drops`，所以这里保留了 `storage.blob`：声明 `drops` 或申请 `files.dialog` 而整份清单
没有 `storage.blob` 时，校验会以 `manifest field is invalid: contributions`（或
`requested_permissions`）拒绝。不要拖放就把 `drops` 和 `storage.blob` 一起删掉。

不要再为权限归属保留初始化返回 `methods: []` 的占位 Worker。插件 Skill 只有在真实 Worker
暴露业务 operation 时才声明 `plugin_worker`；Agent 动作走 `plugin_workspace.invoke_action`。

## 必须满足的约束

### 名称与说明长度（按 UTF-8 字节计）

Host 安装与 `plugin_pack` 校验用字节数比较这些字段（去掉首尾空白后，不能为空）。中文、日文每字
占 3 字节，emoji 占 4 字节，所以「上限 200」对纯中文只有约 66 个字：

| 字段 | 上限（字节） | 纯中文约 | 超限时的错误 |
| --- | --- | --- | --- |
| 根级 `description` | 200 | 66 字 | `PLUGIN_MANIFEST_INVALID`，`manifest field is invalid: description` |
| 根级 `display_name` | 80 | 26 字 | `PLUGIN_MANIFEST_INVALID`，`... : display_name` |
| `i18n.languages[].description` | 200 | 66 字 | `PLUGIN_I18N_INVALID`，message 为 `description` |
| `i18n.languages[].display_name` | 80 | 26 字 | `PLUGIN_I18N_INVALID`，`display_name` |
| `i18n.languages[].label` | 40 | 13 字 | `PLUGIN_I18N_INVALID`，`label` |
| `i18n.languages[].workspaces.{id}.title` | 80 | 26 字 | `PLUGIN_I18N_INVALID`，`workspace title missing for {id}` |
| `contributions.workspaces[].title` | 80 | 26 字 | `PLUGIN_MANIFEST_INVALID` |

- 上表是**安装**时的码。**打包**时所有清单问题都报 `PLUGIN_MANIFEST_INVALID`，`i18n` 的问题 message 是
  `plugin i18n is invalid: description` 这样的形式，冒号后面和上表的 message 相同。
- 每种语言都按同一规则算，英文 1 字母 1 字节，中文版最容易超。写完后按字节自查，不要按字数。
- 根级 `name` 安装时不查长度（schema 写的是 80 字符），但它会进保留名单检查；窗口标题前缀先取
  `display_name`，没写才用 `name`。两个都按 80 字节以内写。
- `windows[].title`、`pages[].title`、`profile_items[].label`、`editors[].title` 按**字符数**
  计（见 windows-surfaces.md），不在上表之列。

### 根级字段的格式

- `plugin_id`：按 schema 写，小写字母开头，后面是小写字母、数字、`.`、`-`，总长 3–64，建议用反向域名加插件名
  （`com.example.my-plugin`）。宿主自己的检查更松（1–128 位字母、数字、`.`、`-`、`_`，不能是 `.` 或 `..`），
  按 schema 写两边都能过。`__studio-preview` 和 `__studio-preview-confirm` 是保留 id，打包和安装都拒绝。
  不合规时 message 是 `manifest field is invalid: plugin_id`。
- `version` 和 `minimum_app_version` 必须是完整的三段版本号（`1.0.0`，可以带 `-beta.1` 这样的后缀）。
  `1.0`、`v1.0.0` 都会被拒，message 分别指向 `version`、`minimum_app_version`。
- `plugin_type` 只能是 `workspace`、`knowledge`、`skill`、`integration`、`utility` 之一，安装时写错报
  `PLUGIN_TYPE_INVALID`。
- `requested_permissions` 里同一个 `worker` 下同一项权限只能出现一次，重复了报
  `manifest field is invalid: requested_permissions`。

### contributions

- 至少提供一种贡献：`workspaces`、`topbar_items`、`knowledge_providers`、`skills`、`resources`、`windows`、
  `pages`、`profile_items`、`editors`、`starter_cards`、`starter_provider`、`chat_chips` 十二类里至少一类不为空。
- `skills` 至多 1 项（Host 与校验脚本超过即拒装），`entrypoint` 必须是 `payload/agent/` 下的 `.md` 文件。
  `windows`、`pages`、`editors` 都引用已声明的 `workspaces[].id`，必须与
  workspace 一起声明；`profile_items` 的菜单只能引用本清单里的 workspace / window / page。
  注意：被普通单实例窗口引用的 workspace 默认**没有面板**，插件入口直接打开那个窗口；要面板和窗口并存，
  窗口写 `launch: "panel"`（见 [windows-surfaces.md](windows-surfaces.md) 2.1）。
- Topbar-only 插件合法，不要求额外创建 Workspace。Topbar 位于工作区插件专用栏，
  `side` 可取 `left`、`center`、`right`、`full`；`full` 独占整行，同分区插件不能
  同时启用。
- 所有入口、资源和 Agent Skill 必须位于 `payload/` 并进入最终 `files`。
- `id` 取 2–48 位小写字母开头的 `[a-z0-9_-]`。`knowledge_providers`、`workspaces`、`skills`、
  `resources`、`topbar_items` 这五类的 `id` 合在一起不能重复（workspace 和 resource 不能同名）；
  `windows`、`pages`、`profile_items`、`editors`、`starter_cards`、`chat_chips` 只要求在各自数组内不重复。

#### workspaces

每一项不认识的字段都会被拒。任一条不满足，message 都是 `manifest field is invalid: contributions`。

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `id` | 是 | 2–48 位，写法见上 |
| `title` | 是 | 去掉首尾空白后不能为空，≤ 80 字节 |
| `entrypoint` | 是 | `payload/ui/` 下的 `.html` 文件，并且进入 `files` |
| `bridge_version` | 是 | 只能是 `"1.0"` |
| `allowed_placements` | 是 | 不能为空，取 `replace_files`、`replace_editor`、`replace_both` |
| `default_placement` | 是 | 必须是 `allowed_placements` 里的一项 |
| `worker` | 否 | 引用 `workers[].id` |
| `connect` | 否 | 见下文「网络声明」 |
| `drops` | 否 | 三个字段都必填：`extensions` 1–16 项，每项 1–16 位小写字母或数字（不带点），不重复；`max_files` 1–16；`max_bytes` 1 字节到 1 GiB。清单里要有 `storage.blob` |
| `capture_providers` | 否 | 最多 8 项，三个字段都必填：`id` 在本 workspace 内不重复；`description` 不能为空，≤ 160 字节；`max_long_edge` 256–4096。清单里要有 `agent.capture` 和 `storage.blob`；要让 Agent 调 `capture_view` 还要有 `agent.events`，这一条校验不查（见 `agent-interactions.md` 第 7 节） |

#### topbar_items

最多 16 项。一项有三种写法，由带哪些字段决定，混着写会被拒（message 同样是 `contributions`）：

| 写法 | 要带的字段 | 限制 |
| --- | --- | --- |
| 静态文字 | `id`、`side`、`label` | 不能带 `method`、`entrypoint`；`refresh_seconds` 只能不写或写 15 |
| Worker 提供文字 | 再加 `worker` 和 `method` | `method` 以 `topbar.` 开头，总长 ≤ 80，只含字母、数字、`.`、`_`、`-`；不能带 `entrypoint` |
| 界面（iframe） | 再加 `entrypoint` 和 `bridge_version`（两个必须一起出现） | `entrypoint` 是 `payload/ui/` 下的 `.html` 并进入 `files`，`bridge_version` 只能是 `"1.0"`；不能带 `method`；可以带 `worker`，供界面 `worker.invoke` 用 |

三种写法共用的字段：

| 字段 | 默认 | 规则 |
| --- | --- | --- |
| `side` | 必填 | `left`、`center`、`right`、`full` |
| `label` | 必填 | 去掉首尾空白后不能为空，≤ 32 个字符。Worker 还没返回或调用失败时显示它 |
| `tooltip` | 无 | 不能为空白，≤ 160 个字符 |
| `priority` | 0 | −100 到 100 的整数 |
| `workspace` | 无 | 引用本清单的 workspace；静态文字和 Worker 提供文字的顶栏项带了它才可以点击，点击后打开这个 workspace（或它的入口窗口） |
| `min_width` / `max_width` | 48 / 280 | 48–600，`max_width` 不能小于 `min_width` |
| `refresh_seconds` | 15 | 1–300；宿主实际最快 5 秒刷新一次，并且只在应用窗口有焦点时刷新 |

**界面（iframe）**写法下，宿主在顶栏里放一个高 28 px 的透明 iframe，宽度在 `min_width` 和 `max_width` 之间（空间够时取
`max_width`）。页面按这个高度排版，不要假定能撑高。界面加载出来以前，或者界面会话打开失败时，顶栏显示
`label`，**不提示错误**。应用窗口失去焦点时宿主不拆这个界面，页面状态和计时器都保留。能用的方法和 `ready()` 返回的
字段见 `sdk-reference.md` 第 2 节。

**Worker 提供文字**时，宿主按 `refresh_seconds` 定时调用 `method`：参数是空对象 `{}`，超时 3 秒，执行档位按清单里这个 Worker 的
声明推导。`method` 要出现在握手 `methods` 里，返回值只能有下面三个字段，多一个字段都算不合规：

```json
{ "text": "CPU 18%", "tooltip": "最近 5 秒平均", "tone": "info" }
```

- `text` 必填，去掉首尾空白后不能为空，≤ 32 个字符；`tooltip` 可选，≤ 160 个字符；`tone` 可选，取 `neutral`、`info`、
  `success`、`warning`、`danger`，决定文字颜色。
- 调用失败、超时或返回不合规时，顶栏保留上一次有效的文字（还没成功过就是 `label`），**不提示任何错误**。联调时文字一直不变，
  先确认 `method` 在 3 秒内返回、返回值没有多余字段、`text` 没超长。

#### starter_cards / starter_provider（新对话示例卡）

新对话空白页输入框下方的示例卡，插件可以贡献自己的卡。只声明数据，宿主统一渲染，不允许 HTML、链接或脚本；
只有示例卡、不带 Worker 的插件也合法。任一条不满足报 `PLUGIN_MANIFEST_INVALID`，message 是
`contributions.starter_cards`、`contributions.starter_cards.background` 或 `contributions.starter_provider`。

**静态卡** `starter_cards` 最多 3 张：

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `id` | 是 | 写法同其他 `id`，在 `starter_cards` 内不重复 |
| `label` | 是 | 卡片标题，单行纯文本，去掉首尾空白后不能为空，≤ 40 个字符 |
| `prompt` | 否 | 填入或发送的正文，≤ 2000 个字符，可以换行；不写就等于 `label` |
| `action` | 否 | `fill`（默认，填进输入框）、`send`（直接发送）、`invoke`（调本插件 Worker）、`insert`（0.4.6 起，把 `chip` 指定的对话包裹放进输入框，不发送） |
| `worker` / `method` | `invoke` 时必填 | `worker` 引用 `workers[].id`；`method` 以 `starter.` 开头，字符规则同 `topbar.*`。其他动作不能写这两个字段 |
| `chip` | `insert` 时必填 | 本清单 `chat_chips[].id`，必须已声明（见下文「chat_chips / 对话包裹」） |
| `priority` | 否 | −100 到 100，默认 0；只决定本插件几张卡之间的先后，大的在前 |
| `background` | 否 | 见下文 |
| `view` | 否 | 0.4.6 起，卡片上加一个「查看」按钮，点开是本插件一个 workspace 页面的浮层，见下文「查看浮层」 |

- `send` 要在 `requested_permissions` 里申请 `agent.trigger`。有 `workspaces` 的插件还要用户在至少一个工作区授予；没有
  `workspaces` 的插件申请了就行。条件不满足时这张卡不显示，位置让给后面的卡。用户点卡时宿主再核一次，通过后把正文当作
  用户消息发出，消息上标「来自插件 X」；不需要插件界面开着，也不经过插件 Worker。这条放宽只对示例卡有效：插件界面
  自己用 `agent.trigger` 发消息时，仍要求那个工作区已获授权。
- `invoke`：宿主调 `worker.method`，参数是 `{ "card_id": "...", "locale": "zh-CN" }`，超时 10 秒。返回值里可以带
  `{ "opens": { "kind": "workspace", "id": "main" } }`（`kind` 取 `workspace` / `window` / `page`）请宿主打开本插件声明过的
  界面，引用没声明的界面时宿主忽略。方法要出现在握手 `methods` 里；可以列进 `host_only_methods`，只让宿主调到。
  0.4.6 起也可以返回 `{ "insert": { "chip": "weekly-report", "ref": "week-47" } }` 把对话包裹放进输入框（字段见
  「chat_chips / 对话包裹」）。`opens` 和 `insert` 不能同时带；同时带了或 `insert` 不合法，这次点卡按
  `PLUGIN_STARTER_INVOKE_FAILED` 处理，什么都不放入。
- `insert`（0.4.6 起）：点卡时前端直接把 `chip` 指定的包裹放进输入框，不调 Worker，也不要求插件有 Worker；不发送。
  动态卡（`starter.list`）同样可以返回 `action: "insert"` 的卡。
- 插件之间的先后由宿主决定：按用户最近一次用这个插件（打开它的工作区、点它的卡、它发起的消息、放入它的
  对话包裹）从近到远，
  同样的按安装时间从新到旧。把 `priority` 填成 100 抢不到别的插件前面；用户也能在设置里关掉某个插件的卡或藏起单张卡。

**背景** `background` 有 `light`（必填）和 `dark`（可选）两套，每套只能写下面一种：

| 写法 | 规则 |
| --- | --- |
| `{ "image": "payload/resources/cards/today.webp" }` | 包内图片，路径要和 `files` 里的键一字不差，扩展名 `.png` / `.jpg` / `.jpeg` / `.webp`；建议放 `payload/resources/` |
| `{ "gradient": { "angle": 135, "stops": ["#FFE8D6", "#FFD1B3"] } }` | 线性渐变，角度 0–359，2–3 个色标；不接受 CSS 渐变串 |
| `{ "color": "#2A1F1A" }` | 纯色，只收 `#RRGGBB` |

- 图片只收 PNG、JPEG、静态 WebP，单张 ≤ 256 KB，宽高都 ≤ 1440 px（建议 720×360），固定铺满裁切。SVG、GIF、APNG、
  动画 WebP 一律拒绝，`http(s):`、`data:`、`file:` 和 `..` 也不收。打包和安装时宿主按文件头逐张检查：安装报
  `PLUGIN_STARTER_IMAGE_INVALID`，message 是 `<路径>: <原因>`；打包报 `PLUGIN_MANIFEST_INVALID`，message 以
  `plugin starter card image is invalid:` 开头。
- `position` 是图片的对齐方式：`center`（默认）、`top`、`bottom`、`left`、`right`。
- 没写 `dark` 时，深色主题下宿主把 `light` 压暗再盖遮罩。文字颜色、字号和遮罩都由宿主定，插件控制不了；高对比度主题下
  不画背景。卡片上半段是文字区、遮罩更厚，图里的主体尽量放在下半部。

**卡片文字多语言**写在 `i18n.languages[].starter_cards`，键是卡片 `id`，值里 `label` 必填、`prompt` 可选，规则同上；
只能翻译清单里有的卡。不合规时安装报 `PLUGIN_I18N_INVALID`，message 是 `starter_cards.<卡片 id> in <locale>`。某种语言没翻译的卡回退到清单原文。
0.4.6 起值里还可以写 `view_label`（查看按钮文字，规则同下表 `label`）。

**查看浮层** `view`（0.4.6 起，`minimum_app_version` 写 `0.4.6` 或更高）：卡上多一个「查看」按钮，点它不触发卡片
动作，而是在卡片旁开一个浮层，iframe 加载本插件的一个 workspace，让用户先看看这张卡会做什么。

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `workspace` | 是 | 本清单已声明的 `workspaces[].id` |
| `label` | 否 | 按钮文字，去掉首尾空白后不能为空，≤ 12 个字符，不含控制字符；不写用宿主的通用文案 |
| `icon` | 否 | 包内图标，路径和 `files` 里的键一字不差，格式规则同背景图 |
| `ref` | 否 | 插件自己的引用值，≤ 256 字节，不含控制字符，宿主原样交给页面 |
| `size` | 否 | `{ "width": 480, "height": 560 }`，宽 320–640、高 240–720，默认 420 × 520 |

- 静态卡的 `view` 不合规时安装报 `PLUGIN_MANIFEST_INVALID`，message 是 `contributions.starter_cards.<卡片 id>.view`；
  动态卡也可以带 `view`，不合规时只丢 `view`，卡照常显示。
- 页面从 `bridge.ready` 的 `initial_context.starter_view` 拿到 `{ "card_id", "source", "ref", "locale" }`，`source` 是
  `static` 或 `dynamic`。卡片已不在列表里报 `PLUGIN_STARTER_VIEW_CARD_NOT_FOUND`，卡没声明 `view` 或引用的
  workspace 不存在报 `PLUGIN_STARTER_VIEW_NOT_DECLARED`，插件已停用报 `PLUGIN_STARTER_VIEW_PLUGIN_DISABLED`。
- 页面里放一个「就用这张」之类的按钮，在用户点击里发 bridge 方法 `starter_view.apply`（参数只有
  `user_activated: true`），宿主按这张卡当前的动作执行，返回 `{ "action" }` 后关浮层；卡片由宿主按浮层绑定，
  页面不能指定。关浮层用 `ui.close`。
- 浮层里只能调 `bridge.ready`、主题与语言事件、`worker.invoke` / `worker.status` / `worker.cancel`、`storage.get`、
  `ui.report_crash`、`ui.close` 和 `starter_view.apply`，其余一律 `PLUGIN_WORKSPACE_PERMISSION_DENIED`；
  `starter_view.apply` 也只有浮层能调。同一个 workspace 当侧栏面板打开时不受这份名单限制。
- 同一个浮层只能 apply 一次，第二次报 `PLUGIN_WORKSPACE_NOT_ACTIVE`。同一时间最多一个浮层，点别的卡、切换对话、
  发送消息或卡片消失时关闭；窗口放不下 `size` 时宿主缩小。页面里的 `starterView.context()` / `apply()` 见
  `sdk-reference.md` 第 12 节。

```json
{
  "id": "weekly",
  "label": "带上周报模板",
  "action": "insert",
  "chip": "weekly-report",
  "view": { "workspace": "preview", "label": "看看模板", "ref": "weekly" }
}
```

**动态卡** `starter_provider` 让 Worker 按情况返回卡片：

| 字段 | 规则 |
| --- | --- |
| `worker` | 必填，引用 `workers[].id` |
| `method` | 必填，以 `starter.` 开头，要出现在握手 `methods` 里 |
| `refresh_seconds` | 300–86400，默认 600 |

- 宿主在后台调 `method`，参数只有 `{ "locale": "zh-CN" }`，不带对话内容；超时 1.5 秒。
- 返回 `{ "cards": [...], "expires_at": 1767225600000 }`：`cards` 每项和静态卡同一结构（文字按 `locale` 自己给），最多取
  前 3 张；`expires_at` 可选，Unix 毫秒，过了就不再展示。返回体 ≤ 64 KB，顶层多一个字段整批作废。
- 不合规的卡整张丢掉；卡合规但背景不合规（比如图片不在 `files` 里）只丢背景。动态卡的图片必须是包内已签名的文件。
- 宿主只读缓存、不等 Worker：空白页先显示上一次的结果（第一次只有静态卡），缓存超过 `refresh_seconds` 才在后台
  再拉，新结果下次打开空白页生效。失败、超时、返回不合规都保留上一次的结果，**不提示任何错误**；插件升级或界面语言
  变化时缓存作废。
- 同一插件内动态卡排在静态卡前面；两者 `id` 相同时只显示动态卡。

示例清单片段（还要声明 `workers` 里的 `main`，并且在握手 `methods` 里列出 `starter.resume` 和 `starter.list`）：

```json
{
  "contributions": {
    "starter_cards": [
      {
        "id": "today",
        "label": "Today's todos",
        "prompt": "Sort out today's todos by priority",
        "priority": 10,
        "background": {
          "light": { "image": "payload/resources/cards/today.webp" },
          "dark": { "gradient": { "angle": 135, "stops": ["#3A2416", "#5C3317"] } },
          "position": "right"
        }
      },
      { "id": "invoice", "label": "Draft this week's expense report", "action": "send" },
      {
        "id": "resume",
        "label": "Resume last note",
        "action": "invoke",
        "worker": "main",
        "method": "starter.resume",
        "background": { "light": { "color": "#FFF4E8" } }
      }
    ],
    "starter_provider": { "worker": "main", "method": "starter.list", "refresh_seconds": 600 }
  },
  "requested_permissions": [
    { "permission": "agent.trigger", "worker": "host", "optional": true }
  ],
  "i18n": {
    "default_locale": "en-US",
    "languages": [
      { "locale": "en-US", "label": "English", "display_name": "Notes" },
      {
        "locale": "zh-CN",
        "label": "简体中文",
        "display_name": "速记本",
        "starter_cards": {
          "today": { "label": "今天的待办", "prompt": "按优先级整理今天的待办" },
          "invoice": { "label": "生成本周报销单" },
          "resume": { "label": "继续上次的笔记" }
        }
      }
    ]
  }
}
```

`starter.list` 返回示例：

```json
{
  "cards": [
    { "id": "meeting", "label": "Summarize the 3pm meeting", "priority": 5,
      "background": { "light": { "color": "#E8F1FF" } } }
  ],
  "expires_at": 1767225600000
}
```

这是 handler 的返回值（手写 JSON-RPC 时放进 `result.output`），`invoke` 卡的 `{ "opens": ... }`、`{ "insert": ... }` 也一样。不要再包一层
`output`：宿主不认，动态卡会按返回不合规处理。

示例卡不显示时依次查：插件是否已启用、用户有没有在设置里关掉它的卡、动态卡是否在 1.5 秒内返回且没有多余字段、
`expires_at` 是不是写成了秒。

#### chat_chips / 对话包裹

插件把一个「包裹」放进对话输入框：一枚带图标和名字的药丸，可以附带一段说明文字和几份包内文件，用户发消息时一起带给
模型。图标、名字、说明和内容都由插件定，宿主统一渲染。**不需要申请任何权限**，不要求有界面、Worker 或包内 Skill；
只有 `chat_chips` 的插件也合法。要写 `minimum_app_version: "0.4.6"`。一个插件最多声明 16 个包裹。

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `id` | 是 | 写法同其他 `id`，在 `chat_chips` 内不重复 |
| `title` | 是 | 单行纯文本，1–40 个字符；没给 `label` 时药丸上显示它 |
| `description` | 否 | ≤ 200 个字符，悬停卡里显示 |
| `icon` | 否 | 包内图片，PNG / JPEG / WebP / GIF / SVG，≤ 1 MB；不写就用插件图标 |
| `content.text` | 否 | ≤ 2000 个字符，作为这一轮的上下文给模型（本轮 head 的 references 里的 `[Plugin chip notes]` 块），不进消息正文 |
| `content.files` | 否 | 包内文件路径，≤ 10 个；单个 ≤ 32 MB，一个包裹合计 ≤ 64 MB |
| `open` | 否 | `{ "kind": "workspace" \| "window" \| "page" \| "none", "id": "..." }`，用户双击或回车包裹时打开 |

放入时可以带的覆盖项（Worker 返回的 `insert`、`chat.insertChip` 的参数）：`chip`（必填，已声明的 `id`）、`label`（≤ 40，
缺省用当前语言的 `title`）、`ref`（≤ 256，插件自己的引用值，写进消息正文，模型和本插件 Worker 都看得到）、`text`（≤ 2000，
整体替换 `content.text`）、`files`（≤ 10，整体替换 `content.files`，不追加）。超限一律拒绝，不截断：`chat.insertChip` 字段
超上限在桥的参数校验阶段就被拒（`PLUGIN_WORKSPACE_INVALID_REQUEST`），包内文件超过大小上限是 `PLUGIN_CHAT_CHIP_TOO_LARGE`。

**安装校验**，任一条不满足报 `PLUGIN_MANIFEST_INVALID`，message 以 `contributions.chat_chips` 开头：

| 检查 | 规则 |
| --- | --- |
| 数量 | 一个插件最多 16 个包裹 |
| `id` | 格式正确、不重复 |
| 资源位置 | `icon`、`content.files` 都在 `payload/` 下，规范化后不含 `..`、不越出插件目录，并且是 `files` 里的键 |
| 大小 | 图标 ≤ 1 MB；单个附件 ≤ 32 MB；一个包裹的附件合计 ≤ 64 MB |
| 图标 | 按文件头判断是 PNG / JPEG / WebP / GIF；SVG 只查是 XML 且根元素是 `svg` |
| `open` | 指向的 workspace / window / page 在本清单里声明过 |
| 示例卡 | `action: "insert"` 的卡，`chip` 引用的包裹已声明 |

**多语言**写在 `i18n.languages[].chat_chips.<id> = { title, description }`，只能翻译清单里有的包裹，某种语言没翻译的
回退到清单原文（同 `starter_cards`）。`content.text` 不走 i18n。

**三种放入方式**：

| 方式 | 写法 | 要点 |
| --- | --- | --- |
| 示例卡「引入」 | `starter_cards[]` 写 `"action": "insert", "chip": "<id>"`；`starter.list` 返回的动态卡也可以 | 点卡时前端直接放入，不调 Worker，插件可以没有 Worker |
| `invoke` 卡由 Worker 决定 | handler 返回 `{ "insert": { "chip", "label"?, "ref"?, "text"?, "files"? } }` | 不要再包一层 `output`；`opens` 和 `insert` 不能同时带，同时带了或 `insert` 不合法按 `PLUGIN_STARTER_INVOKE_FAILED` 处理 |
| 插件界面 | `stabledgePlugin.chat.insertChip({ chip, label?, ref?, text?, files? })`，返回 `{ inserted: true }` | 必须在用户点击或按键内调用；错误码见 `sdk-reference.md` 第 11 节 |

拖拽放入见 [chat-chip-drag.md](chat-chip-drag.md)。

**显示与失效态**：

| 情况 | 样子 |
| --- | --- |
| 正常 | 宿主小标（插件图标缩小，悬停显示插件名）+ 包裹图标 + `label`；悬停卡显示 `title`、`description`、插件名和发布者（清单的 `publisher`）；双击或回车按 `open` 打开 |
| 宿主小标 | 一定显示，插件去不掉，用来和系统自己的引用区分 |
| 「未验证」角标 | 只有官方签名或随应用内置的插件算已验证；其余（用户批准安装的包，包括 `plugin_pack` 打的包、开发预览）都显示「未验证」 |
| 插件停用 | 虚线、变灰，悬停写「插件已停用」，双击不打开 |
| 插件卸载 | 保留文字，悬停写「插件已卸载」 |
| 图标读不到 | 换成插件图标，再读不到用宿主默认图标 |

随附文件和用户自己加的文件走同一条附件管线，显示在包裹后面；删掉包裹时一起删掉。放入包裹会记一次插件使用，影响
示例卡里插件之间的先后。

**模型看到什么**：`label`、插件 id、包裹 id、`ref` 写在消息正文的包裹标记里；`text` 不进正文，作为这一轮的上下文写在
本轮 head 的 references 里的 `[Plugin chip notes]` 块；随附文件按普通附件给出。带包裹的消息发出时这一轮自动接入该插件，
Agent 可以用它的工具或 Worker 按 `ref` 读细节。

**安全底线**：

- 资源必须在包里：`payload/` 下、在 `files` 里、不越出插件目录；网络地址和绝对路径都不收。
- SVG 一律当图片渲染（`<img>` 加 data URL），不内联、不执行脚本、不加载外链。
- 只有用户手势能放入（点卡、点界面按钮、拖拽）；Worker 和后台任务不能自己放。
- 放入后不自动发送，用户可以删掉再发。
- 模型能读到随附文件的内容，不想给模型看的文件不要放进包裹。

**最小示例**（只有一个包裹和一张「引入」卡，不带界面和 Worker；根级图标等其他必填字段照常写）：

```json
{
  "minimum_app_version": "0.4.6",
  "contributions": {
    "chat_chips": [
      {
        "id": "weekly-report",
        "title": "Weekly report template",
        "description": "This week's template and a sample chart",
        "icon": "payload/resources/chips/report.svg",
        "content": {
          "text": "Write this week's report with this template",
          "files": ["payload/resources/chips/template.docx", "payload/resources/chips/sample.png"]
        }
      }
    ],
    "starter_cards": [
      { "id": "bring-report", "label": "Bring the report template", "action": "insert", "chip": "weekly-report" }
    ]
  },
  "i18n": {
    "default_locale": "en-US",
    "languages": [
      { "locale": "en-US", "label": "English", "display_name": "Weekly Report" },
      {
        "locale": "zh-CN",
        "label": "简体中文",
        "display_name": "周报",
        "chat_chips": { "weekly-report": { "title": "周报模板", "description": "带上本周模板和示例图" } },
        "starter_cards": { "bring-report": { "label": "引入周报模板" } }
      }
    ]
  }
}
```

#### windows / pages / profile_items / editors

| 数组 | 上限 | 必填字段 | 要点 |
| --- | --- | --- | --- |
| `windows` | 8 | `id`、`title`、`workspace`、`size` | `chrome` 取 `app` / `none` / `system`；宽高 `none` 48–3840、其余 120–3840；透明只允许 `none`；`layouts` 最多 8；`launch` 取 `workspace`（默认）/ `window` / `panel`：默认时单实例、非网页的窗口成为入口窗口，被引用的 workspace 没有面板；`panel` 保留面板；`window` 指定入口窗口，须单实例、每个 workspace 至多一个、不能与 `panel` 同处一个 workspace |
| `pages` | 1 | `id`、`title`（1–32）、`workspace` | `icon` 可选，必须是 `resources[].id`，否则安装失败（message 是 `contributions.pages[].icon`） |
| `profile_items` | 2 | `id`、`label`（1–32） | `icon` 规则同 `pages`（message 是 `contributions.profile_items[].icon`）；`menu` 最多 6 项，`opens.kind` 取 `workspace` / `window` / `page`；宿主不显示会开窗的菜单项（`window`，以及指向有入口窗口的 workspace） |
| `editors` | 8 | `id`、`title`、`workspace`、`extensions`、`priority`、`mode` | 扩展名 1–16 个 `^[a-z0-9]{1,16}$`；`readwrite` 写回还需申请并获授 `editor.write_document`，未授予时按只读 |

任一项不合法都以 `PLUGIN_MANIFEST_INVALID` 拒绝，message 指出字段。完整字段表、默认值和示例见
[windows-surfaces.md](windows-surfaces.md)。

#### resources

```json
"resources": [
  { "id": "icon", "path": "payload/resources/icon.png", "media_type": "image/png" }
]
```

- 三个字段都必填，禁止额外字段；`path` 必须在 `payload/resources/` 下且进入 `files`；
  `media_type` 为 `type/subtype` 形式。
- resources 是给 **Host** 读取的文件，当前只有两个消费方：根级 `icon.resource_id`
  （必须 `image/png`）与 `ai_runtime.companion.resource_id`（仅 Official 来源）。

#### icon（新插件必填）

```json
"icon": { "resource_id": "icon" }
```

- 新建或重新打包的插件**必须**声明图标：`payload/resources/icon.png`，**恰好 200×200**
  的 PNG、≤ 500 KiB，并在 `contributions.resources` 里以 `image/png` 声明。
- 打包门禁：`plugin_pack` 在签名前校验，缺图标、非 PNG、
  尺寸不是 200×200、文件缺失或未进入 `files` 时直接拒绝出包（`PLUGIN_MANIFEST_INVALID`）。
  不要用缩放到其他尺寸或删除 `icon` 字段来绕过。
- 兼容：已发布的旧包没有图标仍可安装；旧规格 256×256 的图标安装时也仍接受，但
  重新打包前必须换成 200×200。
- Workspace/Topbar iframe 只能加载 `payload/ui/` 下的文件；UI 用的图片、字体、静态素材
  直接放 `payload/ui/` 并进入 `files`，不需要也不能通过 resources 声明给 iframe。

#### knowledge_providers

```json
"knowledge_providers": [{ "id": "knowledge", "worker": "main" }]
```

`worker` 必须引用 `workers[].id`。该贡献当前只通过清单校验，Host 尚无运行时消费方；
不要依赖它实现功能，也不要把它当作让 Agent 检索插件数据的入口。

### requested_permissions

每一项是 `{ "permission", "worker", "optional", "scope" }`：`permission` 和 `worker` 必填，`optional` 不写按 `false`，
`scope` 只有两项权限用得上（见表后）。合法的权限名一共 28 个，全部列在下表；写了表外的名字会被拒。界面本身不用
声明权限：声明了 workspace 就自带界面能力，报错里偶尔出现的那个界面能力名是宿主内部用的，不在表里，写进来同样被拒。
这一节的校验失败，除另有说明外 message 都是 `manifest field is invalid: requested_permissions`。

| 权限 | `worker` 写什么 | 放行什么 | 清单里的成对要求 | 没授予时 |
| --- | --- | --- | --- | --- |
| `storage.kv` | `host`；Worker 也要用就写 Worker id | 界面的 KV 存储；Worker 的 `host.kv.*` | 无 | 界面 `PLUGIN_WORKSPACE_PERMISSION_DENIED`；Worker `PLUGIN_WORKER_PERMISSION_DENIED` |
| `storage.blob` | 同上 | 界面的 Blob 存储、拖放、`net.fetch` 的 blob 响应；Worker 的 `host.blob.read` / `host.blob.delete` 和 blob 响应 | 有 `drops`、`capture_providers` 或 `files.dialog` 时必须申请 | 同上 |
| `agent.context` | 同上 | 界面 `context.publish`；Worker 的 `host.agent.context.get` | 有 workspace 时与包内 Skill 同有同无 | 同上 |
| `agent.events` | 同上 | 界面接收 Agent 动作；Worker 接收 `control.agent_event` | 无 | 界面：Agent 动作被拒；Worker：收不到推送，不报错 |
| `files.dialog` | `host` | `files.openFile`、`files.exportBlob` | `storage.blob` | `PLUGIN_WORKSPACE_PERMISSION_DENIED` |
| `agent.trigger` | `host` | `agent.trigger` | 无 | 同上 |
| `agent.capture` | `host` | 截图 Provider | `capture_providers` 非空时必须和 `storage.blob` 一起申请；Agent 调 `capture_view` 还要 `agent.events` | 同上 |
| `agent.lite` | `host` | 全部 `agent.lite.*` 方法 | 无 | 同上 |
| `account.balance`、`account.usage.models`、`account.usage` | `host` | 各管一个账号读取方法 | 无 | 同上 |
| `ui.open_external` | `host` | `ui.openExternal`；要打开 `http://` 链接还得写 `scope.allow_insecure_http: true`（见下文 `scope` 的规则） | 无 | 同上 |
| `runtime.ai` | `host` | AI Runtime（第三方不可用） | 与根级 `ai_runtime` 同有同无（message 指向 `ai_runtime`） | 同上 |
| `ui.window` 等 8 项窗口权限 | `host` | 开窗和窗口外观，逐项见 [windows-surfaces.md](windows-surfaces.md) 第 5 节 | 同左 | 同左 |
| `editor.write_document` | `host` | 编辑器写回文件 | 要有 `mode: "readwrite"` 的编辑器 | `PLUGIN_EDITOR_WRITE_DENIED` |
| `net.fetch` | 界面用写 `host`，Worker 用写 Worker id，两边互不通用，都要就写两行 | 界面 `net.fetch`；Worker `host.net.fetch` | 有 `connect` 时必须有 `host` 的这一项（message 指向 `contributions`） | 界面 `PLUGIN_HOST_SERVICE_DENIED`；Worker `PLUGIN_WORKER_PERMISSION_DENIED` |
| `net.local` | 同 `net.fetch` | 放行本机和局域网目标 | 同一个 `worker` 下要有 `net.fetch` 或 `events.connect` | `PLUGIN_HOST_NET_PRIVATE_TARGET` |
| `system.metrics.read` | 只写 `host`（写 Worker id 能过校验，但谁也用不上） | `services.invoke("host.system_metrics", "sample")` | 无 | `PLUGIN_HOST_SERVICE_DENIED` |
| `fs.source.read` | 只能写 Worker id | 为 Worker 读源文件预留；`file_token` 当前没有签发入口，实际用不上（见 `worker-security.md`「文件与 blob token」） | `scope.paths` 必填 | `PLUGIN_WORKER_PERMISSION_DENIED` |
| `events.connect` | 只能写 Worker id | 宿主为这个 Worker 建 `event_channels[]` 的长连接 | 有 `event_channels[]` 时，通道所属的 Worker 必须申请（message 指向 `event_channels`） | 不连接，不报错 |
| `service.invoke` | 只能写 Worker id | Worker 的 `host.service.invoke` | `required_services[]` 每一项的 Worker 都要申请（message 指向 `required_services`） | `PLUGIN_WORKER_PERMISSION_DENIED` |

`worker` 字段的规则：

- `fs.source.read`、`events.connect`、`service.invoke` 写成 `"host"` 会被拒；其余 25 项都可以写 `"host"`。写 Worker id 时，这个 id
  必须在 `workers[]` 里声明过。同一个 `worker` 下同一项权限只能出现一次。
- 宿主不拦「把界面权限写在 Worker id 下」，但能授给 Worker 的只有 9 项（见下一条）。窗口、账号、`agent.lite`、`agent.trigger`、
  `agent.capture`、`files.dialog`、`ui.open_external`、`editor.write_document` 写在 Worker id 下，界面照样能用，可是 Worker
  授权页会多出一个点了就报错的授予项。所以：**界面用的权限一律写 `"host"`，只有 Worker 自己要调对应的 `host.*` 时才写
  Worker id。**
- 安装时**不会**把任何权限授给 Worker：安装只写两类授权，一类是 `"host"` 下的 `net.fetch`、`net.local`、
  `system.metrics.read`，一类是按 workspace 授给界面的权限。写在 Worker id 下的权限即使是 `optional: false`、在安装确认页
  显示成「必需、已勾选」，装完以后 Worker 也还没有它。`optional: true` 的分两种：按 workspace 授给界面的
  那几项（`storage.kv`、`storage.blob`、`agent.context`、`agent.events`、`files.dialog` 等）即使写在 Worker id 下，确认页
  仍然带复选框，勾了是授给界面；其余的在确认页单独列出、没有复选框。
- 按 workspace 授给界面的权限记在哪个 workspace 上：`editor.write_document` 只记在 `mode: "readwrite"` 的编辑器所引用的
  workspace 上；8 项窗口权限只记在被窗口引用的 workspace 上；其余的记在全部 workspace 上。所以一个没被任何窗口引用的
  workspace，它的 `granted_permissions` 里不会有窗口权限。
  要用户在插件详情的 Worker 授权页逐项授予，交付说明里要写明这一步。那一页能授予的只有
  9 项：`fs.source.read`、`net.fetch`、`net.local`、`storage.kv`、`storage.blob`、`agent.context`、
  `agent.events`、`service.invoke`、`events.connect`。其中 `agent.events` 授给 Worker 后，宿主把 Agent 对插件的动作摘要以
  `control.agent_event` 推给它（还要在 `host_only_methods` 里声明，见 `worker-security.md`「接收 Agent
  事件」）；`storage.kv` 供 Worker 的 `host.kv.*` 使用，`agent.context` 供 Worker 在 Agent
  带界面绑定调用时用 `host.agent.context.get` 读界面快照（见 `worker-security.md`
  「Host Broker 调用」）。运行档位（trusted、本电脑模式）走单独的授权流程。Worker 拿不到
  权限时，对应的 Host 调用返回 `PLUGIN_WORKER_PERMISSION_DENIED`，要有提示用户去授权的路径。
- `worker: "host"` 用于 Surface 侧的 `system.metrics.read`、`net.fetch`、`ui.open_external`、
  `agent.trigger`、`agent.capture`，也可用于 Workspace 作用域权限 `agent.context`、
  `agent.events`、`storage.kv`、`storage.blob`、`files.dialog`。
- `scope` 的规则：`fs.source.read` 必须写 `scope.paths`（不能为空，每项 1–4096 字节），不能写 `domains`、`methods`；
  `net.fetch` 可以写 `scope.domains` 和 `scope.methods`（取 `GET`、`HEAD`、`POST`、`PUT`、`PATCH`、`DELETE`），不能写
  `paths`；`ui.open_external` 只能写 `scope.allow_insecure_http`，没有域名白名单；其余权限的 `scope` 必须不写或为空。
  授给 Worker 的 `fs.source.read` 范围不能超出这里声明的 `paths`。
- `ui.open_external` 默认只能打开 `https://` 链接。打开 `http://` 链接要同时满足两条：`"host"` 下这一项写了
  `"scope": { "allow_insecure_http": true }`；包不是官方签名的（`plugin_pack` 打出来的包、创作模式预览都满足）。官方签名
  的包和内置插件写了也不放行。不满足时 `http://` 链接返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。
- `net.fetch` 的 `scope.domains` / `scope.methods` 可省略。获权后 Surface `net.fetch` 与 Worker
  `host.net.fetch` 都由 Host 代理公网 http/https，运行时不按 scope 或 `connect` 拦截；
  非 http/https 协议返回 `PLUGIN_HOST_NET_DENIED`。按实际访问范围如实填写 scope，它会出现在
  安装页供用户判断。
- `net.local`（敏感）放行局域网与本机地址：必须与同一 `worker`（含 `host`）的 `net.fetch`
  或 `events.connect` 至少一项成对声明，scope 留空，建议 `optional: true`。未获授时本地目标（含
  `event_channels[]` 里的 `ws://127.0.0.1` 等本地开发地址）返回 `PLUGIN_HOST_NET_PRIVATE_TARGET`；
  云元数据地址永远拒绝。
- 窗口权限共 8 项：`ui.window`、`ui.window.always_on_top`、`ui.window.hide_taskbar`、
  `ui.window.transparent`、`ui.window.position`、`ui.window.autostart`、`ui.window.web`、
  `ui.window.web_any`，都写 `worker: "host"`，授权记录在被 `windows[]` 引用的 workspace 上。
  `windows[]` 非空时必须申请 `ui.window`；申请任一 `ui.window*` 却没有 `windows[]` 会拒装。
  `ui.window.autostart` 不需要申请，申请了也接受，它和窗口的 `open_on_startup` 之间没有成对要求。
  置顶 / 隐藏任务栏项 / 透明三项建议 `optional: true`，未授予时运行时自动降级；有入口窗口的插件 `ui.window` 写
  `optional: false`。
  编辑器写回另有 `editor.write_document`。
- 安装确认页把 `ui.window`、`ui.window.transparent`、`ui.window.always_on_top`、`ui.window.hide_taskbar`、
  `ui.window.position` 归为「窗口外观」，其中可选的默认勾选、用户可以取消；其余可选权限默认不勾。
  `ui.window.autostart` 不在确认页列出，也不再决定窗口是否随启动打开：那由用户选的「常驻 / 手动」决定（见
  [windows-surfaces.md](windows-surfaces.md) 2.2）。
- 敏感权限共 9 项：窗口类 7 项（上面 8 项里除 `ui.window` 以外的）、`net.local`、`agent.lite`。安装确认页给其中
  8 项逐项写风险提示，`ui.window.autostart` 不列出。
- Agent Lite 与账号四项：`agent.lite` 管全部 `agent.lite.*` 方法和对话进度事件；`account.balance`（本月额度）、
  `account.usage.models`（本月分模型用量）、`account.usage`（本月总用量）各管一个读取方法，持有其中
  任意一项就能收到账号变化事件（方法与事件名见 `sdk-reference.md` 第 10 节）。四项都写
  `worker: "host"`，和 `agent.trigger` 一样按 workspace 授给界面；后台 Worker 拿不到，不要写在真实
  Worker id 下。按最小权限用哪项申请哪项（只显示余额就只申请 `account.balance`）。安装页会对
  `agent.lite` 显示风险提示。未授予时调用返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`，界面要有降级路径：

  ```json
  { "permission": "agent.lite", "worker": "host", "optional": true },
  { "permission": "account.balance", "worker": "host", "optional": true }
  ```

- 权限声明只是申请上限，最终以用户安装授权为准。Workspace 作用域权限（`storage.kv`、`storage.blob`、
  `agent.context`、`agent.events`、`files.dialog` 等）按 workspace 授给界面，不论声明给哪个 `worker`
  界面都能用；Worker 自己要用 `storage.kv`、`storage.blob`、`agent.context`、`agent.events` 时，须按 Worker id 声明并由
  用户在 Worker 授权页另行授予（`files.dialog` 等其余几项 Worker 用不上）。宿主类权限
  `net.fetch`、`net.local`、`system.metrics.read` 只有以 `worker: "host"` 声明时界面才能用。创作模式
  预览的授予规则与安装后相同，只是不弹授权页、可选权限视为已同意、只授予预览支持的能力（见
  `delivery-troubleshooting.md`「创作模式预览」）。
- 用户装好以后在插件详情页改任何一项可选权限（授予或撤销），宿主都会关掉这个插件的全部窗口并重建界面会话；授予时会把原来
  开着的入口窗口重新打开，撤销时不会。界面上没保存的状态会丢，要保留的东西及时写进 KV。
- 可绑定 Workspace 的 `agent.context` 写 `optional: false`；允许 Agent 写操作时 `agent.events` 也写 `optional: false`。
  宿主和打包都不拦这两项写成可选，但可选权限在安装页默认不勾，用户没勾时 `context.publish` 被拒、Agent 动作被拒，
  绑定就是半成品。
- 清单里有 Workspace 时，包内 Skill 与 `agent.context` 必须同时有或同时没有，两个方向都查：有 Skill 没申请
  `agent.context`，或申请了 `agent.context` 却没有 Skill，都会以
  `manifest field is invalid: contributions` 拒绝。没有 Workspace 的插件带包内 Skill 时不需要
  `agent.context`；Skill 文件仍必须进入 `files`，且不会因此获得额外工具权限。注意：没有 Workspace 的插件
  要让 Agent 用上，必须至少有一个 Worker（Agent 经无界面绑定调用它）；只有 Skill、既没有 Workspace 也没有
  Worker 的包能装上，但 Agent 拿不到绑定，什么也做不了（见 `agent-interactions.md` 第 11 节）。

### ai_runtime

**第三方 Publisher 不可用。** `ai_runtime`（及配对权限 `runtime.ai`）只接受 Official 来源，
以及 debug 构建开发者模式中的 Developer 来源；release 构建与第三方包一律拒装。第三方插件
需要模型/重型计算时，改用 Global Worker Service 或用户自行运行的本机 HTTP 服务。字段契约
与安全边界见 `worker-security.md` “AI Runtime 不是第三层 Worker”。

### workers

每一项不认识的字段都会被拒。下表任一条不满足，message 都是 `manifest field is invalid: workers`。

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `id` | 是 | 2–48 位，小写字母开头，只含小写字母、数字、`_`、`-`，不重复 |
| `entrypoint` | 是 | `payload/worker/` 下的文件，并且进入 `files`；宿主按扩展名选运行时：`.py` 交 Python、`.js` / `.mjs` 交 Node、`.exe` 或没有扩展名的当可执行文件直接起（见 `worker-security.md`「Worker 退出与错误码」和下文「Linux 上的 Worker」） |
| `protocol_version` | 是 | 只能是 `"2.0"` |
| `isolation` | 是 | `sandboxed_plugin` 或 `dev_unrestricted`，**没有默认值** |
| `activation` | 是 | `on_demand`（第一次调用时拉起）或 `on_startup`（随应用启动拉起进程，不会自动跑业务），**没有默认值**。`dev_unrestricted` 的 Worker 只写 `on_demand`（原因见 `worker-security.md`「握手与健康应答的必填字段」） |
| `resource_limits` | 是 | 三个字段都必填：`memory_mb` 64–2048、`cpu_percent` 1–100、`max_inflight` 1–64。内存和 CPU 上限只对沙箱里的 Worker 生效，本电脑模式的 Worker 不受这两项限制 |
| `execution_policy` | 否 | `sandbox`（默认）或 `trusted` |
| `host_only_methods` | 否 | 最多 16 项，每项 1–128 个字符，只含字母、数字、`.`、`_`、`-`，不重复 |

- `host_only_methods` 里列的方法只有宿主能调，用来接宿主发来的通知（`control.agent_event`、`control.turn_end`）。界面、Agent、
  定时任务和事件通道调它都被拒，所以 `triggers[]`、`event_channels[]` 的 `operation` 不能指向它（写了拒装，message
  分别指向 `triggers`、`event_channels`）。列在这里的方法同样要出现在握手 `methods` 里。用法见 `worker-security.md`
  「接收 Agent 事件」。
- `protocol_version` 当前为 `2.0`，`isolation` 一般写 `sandboxed_plugin`；需要起子进程、
  模拟键鼠或访问任意路径时声明 `dev_unrestricted`，由用户授予本电脑模式。界面调用
  （`worker.invoke` 的第 4 个参数）和 Agent（`plugin_worker`）都可省略 `policy`、由宿主按
  本声明推导（见 `worker-security.md`「三档策略」与 `sdk-reference.md` 3.1）。
- `execution_policy` 默认 `sandbox`；`trusted` 安装时须用户勾选确认，且仍在沙箱内、不能起
  子进程。
- `resource_limits` 按实际需求设置，不要为规避问题盲目放大。
- **Linux 上的 Worker**：要直接起的入口用没有扩展名的文件名（规则是「整个 `entrypoint` 里不含 `.`」，所以路径里
  也不要有点），并且必须是 x86_64 的 ELF。执行位不用自己给：包里记的权限解包时不看，装完会丢，宿主在安装时
  按清单和文件头补上（`security/worker_exec.rs`：清单里按可执行文件启动的入口，加包目录下以 ELF 头开头的普通
  文件）。包内 Skill 不涉及：`payload/agent/` 下只许有清单点名的那一个 `.md`，带不了脚本和程序。
  沙箱里没有 `/tmp`，可写的只有数据目录和宿主给的临时目录（经 `TMPDIR` 告知）；`/dev/shm` 和 `HOME`
  都是那个临时目录下的子目录，随 Worker 结束一起删，要长期留的东西写数据目录。Python 的多进程锁和进程池因此可用。
- **Linux 上的内存上限：`memory_mb` 不用为 Linux 另改。** Linux 上这个上限是用 `RLIMIT_DATA` 落的，每个线程的栈
  （默认 8 MB）和运行时给自己留的堆都算在里面，解释器还没执行你的一行代码就占掉一截（实测 Node 空转约
  49 MB，一做异步文件读写线程池起满约 84 MB）。所以宿主在 Linux 上给的实际上限是「清单值＋运行时自己占的一截」：
  Node 入口加 96 MB，Python 入口加 64 MB，`memory_mb` 写的是留给你自己代码的量，和别的平台同一个数即可。
  要知道四件：① 入口本身是可执行文件的不加。Linux 上每个线程的栈（默认 8 MB）算在上限里，Windows 上不算，
  所以原生 Worker 的 `memory_mb` 请按 Linux 的口径留够：起多少线程、留多少堆都算在里面，要在 Linux 上自己量过
  再定；② Node 的 96 MB 够但不宽：实测「1 个 worker 线程加 8 个并发异步读」这种用法，占满清单值之后只剩约
  7 MB。自己多起 worker 线程的，每个约 8 MB，要算进 `memory_mb`；③ Python 的 64 MB 管的是解释器、常用标准库和
  一个两进程的进程池（池子自己要起 3 个线程），这样用占满清单值后约剩 31 MB。你自己每起一个线程另占约
  8 MB，要算进 `memory_mb`；④ 内存不够时进程是无声退出的（常见
  退出码 134，多半一个字都不输出），调用方看到的是 `PLUGIN_WORKER_EXITED`，不会提示「内存不够」——在 Linux 上
  遇到 Worker 一启动或一做某件事就消失，先试着把 `memory_mb` 调大。另外，不起线程的 Worker 在 Linux 上实际
  能用到的会比清单写的多一些（余量是按线程池起满给的），不要依赖这一点。

### required_services

```json
"required_services": [
  { "service_id": "com.example.ocr", "version": "^1.2", "worker": "main", "optional": false }
]
```

- `service_id`：3–128 位，小写字母开头，只含小写字母、数字、`.`、`-`。
- `version`：版本要求表达式，如 `^1.2`、`>=1.0.0, <2.0.0`、`1.4.2`；解析不了会被拒。
- `worker`：由哪个 Worker 调用，必须是 `workers[]` 里声明的，并且这个 Worker 名下要申请了 `service.invoke`。
- `optional`：不写按 `false`（必需）。必需服务没装、版本不满足或没启用时，插件能装上但启用不了（`PLUGIN_DEPENDENCY_BLOCKED`）。
- 同一个 `worker` 下同一个 `service_id` 只能出现一次。任一条不满足，message 是 `manifest field is invalid: required_services`。
- 调用方式、服务包怎么做和怎么装，见 `worker-security.md`「服务依赖」。

### i18n

- `default_locale` 和每个 `languages[].locale` 只能写成 `zh` 或 `zh-CN` 这两种形式（两个小写字母，或再加 `-` 和两个大写字母），
  `zh-Hans`、`zh_CN`、`ZH-cn` 都会被拒。`languages` 不能为空，`locale` 不能重复，`default_locale` 必须是其中一项。
  违反时报 `PLUGIN_I18N_INVALID`，message 依次是 `default_locale`、`locale`、`languages empty`、`duplicate locale`、
  `default_locale not in languages`；`ui_catalog` 路径不合规或没进 `files` 是 `ui_catalog`。
- 每种语言提供独立完整条目。
- `label`、`display_name`、`description`、`workspaces.{id}.title` 的上限按 UTF-8 字节算，见上文
  「名称与说明长度」。
- 有 Workspace 时，每种语言都要提供对应 `workspaces.{id}.title`。
- 示例卡的文字写在 `starter_cards.{卡片 id}`（`label`、`prompt`，「查看」按钮文字 `view_label`），可以只翻译一部分卡，见上文「starter_cards」。
- 对话包裹的文字写在 `chat_chips.{包裹 id}`（`title`、`description`），见上文「chat_chips / 对话包裹」。
- `ui_catalog` 指向包内 JSON，必须是 `payload/i18n/` 下的 `.json` 文件，并进入最终 `files`。
- `ui_catalog` 文件必须是下面这个形状：顶层只有 `locale` 与 `messages`，`locale` 与清单
  条目一致，`messages` 的值全部是字符串，单文件 ≤ 256 KiB。Host `plugin_pack` 在打包阶段
  拒绝扁平键值表（`{"probe.title": "..."}`）、多余顶层键、locale 不一致或非字符串值
  （`PLUGIN_MANIFEST_INVALID`，message 含 `ui_catalog <路径>`）。旧包里的错误 catalog 在运行时
  仍会被整份丢弃，iframe 只收到空词表：

  ```json
  {
    "locale": "zh-CN",
    "messages": {
      "probe.title": "能力探测",
      "probe.run": "开始"
    }
  }
  ```

- 插件文案不得写入主应用 `src/i18n`。

### files

- 键为使用 `/` 分隔的 `payload/...` 相对路径。
- 值为原始文件字节的 64 位小写 SHA-256。
- 禁止漏文件、多声明文件、绝对路径、`..`、反斜杠和符号链接；路径的任何一段都不能含 `:`。
- 各类文件只能放在固定目录，放错位置会被拒（message 是 `manifest field is invalid: files`，入口类的指向 `contributions`
  或 `workers`）：

  | 内容 | 只能放在 |
  | --- | --- |
  | `.html`、`.css` | `payload/ui/` |
  | `.js`、`.mjs` | `payload/ui/` 或 `payload/worker/`（所以 `payload/resources/`、`payload/agent/` 里不能有脚本） |
  | workspace、顶栏界面的 `entrypoint` | `payload/ui/` 下的 `.html` |
  | Worker 的 `entrypoint` | `payload/worker/` |
  | 包内 Skill 的 `entrypoint` | `payload/agent/` 下的 `.md` |
  | `resources[].path` | `payload/resources/` |
  | 示例卡背景图 | `payload/` 下任意目录，建议 `payload/resources/`；只收 `.png`、`.jpg`、`.jpeg`、`.webp` |
  | 对话包裹的 `icon`、`content.files` | `payload/` 下任意目录，建议 `payload/resources/chips/`；仍受本表其他行约束 |
  | `ui_catalog` | `payload/i18n/` 下的 `.json` |
- 每次修改 payload 后必须重新打包；旧哈希与旧签名立即失效。

## 网络声明

Topbar 或 Workspace 贡献项可选声明 `connect`（仅作安装页展示；声明时必须同时申请下面的
host `net.fetch`，否则拒装）。地址由用户配置时省略它。下例是本机地址，还需要 `net.local`：

```json
"connect": ["http://127.0.0.1:17641"]
```

对应权限：

```json
{
  "permission": "net.fetch",
  "worker": "host",
  "optional": false
},
{
  "permission": "net.local",
  "worker": "host",
  "optional": true
}
```

插件页面调用 `stabledgePlugin.net.fetch(url, options)`；iframe CSP 不开放直接联网。
`options.response_type` 支持 `text | json | base64 | blob`，省略时为 `text`。
请求体可用 `body_encoding: "base64"` 上传二进制（解码后上限 32 MiB）。
`blob` 响应返回 `PluginWorkspaceBlobRef`，额外要求 `storage.blob` 权限和活动 Workspace。
响应默认及 Host 硬上限为 32 MiB；Host 不自动跟随重定向。

## 安装失败排查

这里只列和清单直接相关的几个码；打包错误、安装的完整检查顺序和全部错误码见
[delivery-troubleshooting.md](delivery-troubleshooting.md)。

1. `PLUGIN_MANIFEST_INVALID`：检查 JSON 语法、schema 字段和贡献组合；message 会指出字段（窗口与
   出现位置的错误、插件名命中保留名单也归在这里）。没有任何贡献时同样返回这个码。
2. `PLUGIN_PACKAGE_UNREADABLE`：包内有未声明文件、声明了却缺失的文件、重复 entry 或路径越界；
   用 `plugin_pack` 重新打包（它会按 `payload/` 重建 `files`），禁止手改 `files`。
3. `PLUGIN_FILE_HASH_MISMATCH`：payload 已变化，但仍在使用旧哈希或旧包。
4. `PLUGIN_SIGNATURE_INVALID`：只在按官方来源安装时校验签名；`plugin_pack` 产出的第三方包按开发者来源安装，
   不会遇到这个码。包内容变了会先报上面的 2 或 3，重新 `plugin_pack` 即可。
5. `PLUGIN_PUBLISHER_CHANGED`：新包的 `publisher` 和本机记录的不一样（卸载后重装也会比对）；改回原值或换
   `plugin_id`。
6. `PLUGIN_STARTER_IMAGE_INVALID`：示例卡背景图不在包里，或不是 PNG / JPEG / 静态 WebP、超过 256 KB、宽高超过 1440、
   是动图；message 开头就是图片路径。打包时同一问题报 `PLUGIN_MANIFEST_INVALID`（message 以
   `plugin starter card image is invalid:` 开头），压缩或换格式后重新打包。

不要通过关闭 schema、哈希、签名、CSP 或权限校验解决安装问题。