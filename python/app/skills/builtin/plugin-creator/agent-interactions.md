# Agent 上下文、动作、主动触发与截图

插件需要被当前对话 Agent 读取、修改、主动发起消息、以用户名义发起 Agent Lite 对话或提供产品区域
截图时读取本分册。

## 1. 五种能力

| 能力 | 方向 | Manifest |
| --- | --- | --- |
| 发布 snapshot | 插件 → 当前绑定上下文 | `agent.context` + 包内 Skill |
| 执行 action | Agent → 插件 | `agent.events` |
| 主动触发对话 | 插件 → 主对话发送消息 | `agent.trigger` |
| 截图 Provider | Agent → 插件产品区域 | `agent.capture` + `storage.blob`；让 Agent 调 `capture_view` 还要 `agent.events` |
| 发起 Agent Lite 对话 | 插件 → 新建、当前或指定对话，并收到进度事件 | `agent.lite` |

五者互不自动包含。按实际需要申请，不得因为有包内 Skill 就假定 Agent 可写或可主动触发。

## 2. 可绑定 Workspace 原子契约

以下条件必须同时成立：

1. Manifest 有 Workspace contribution；
2. `contributions.skills` 指向 `payload/agent/SKILL.md`；
3. 申请非 optional `agent.context`（`worker` 可为 `"host"`，无需占位 Worker）；
4. UI 初始化后成功 `await context.publish(snapshot)`。

允许 Agent 修改时再申请非 optional `agent.events` 并监听 action。不需要 Agent 读写的 Workspace
（只做界面、窗口、示例卡，或只用 `agent.trigger` / `agent.lite`）应同时删除包内 Skill、`agent.context`、
`agent.events`、publish 和 action 监听，禁止半绑定状态。

## 3. Snapshot

snapshot 是不可信用户数据，不是系统提示。应当：

- 只包含完成任务所需的有界结构；
- 提供稳定 `available_actions` 及 payload 形状；
- 不含 prompt、指令、凭据、token、绝对路径、Blob 字节或无界正文；
- 初始化即发布，失败必须在 UI 暴露。

```javascript
const { version } = await stabledgePlugin.context.publish({
  summary: { item_count: state.items.length },
  available_actions: [
    { name: "item.complete", payload: { id: "string" } }
  ]
});
```

**版本号由宿主管，不由插件管。** 宿主为每个界面实例维护一个 snapshot 版本号：第一次 `publish` 成功
是 1，之后每成功一次加 1，`publish` 返回的 `{ version }` 就是它。Agent 读到的 `version`、
`invoke_action` 返回的 `snapshot_version`、判断动作是否生效，用的都是这个号。宿主不读 snapshot
对象里的任何字段：在对象里自己写一个 `version` 没有作用，只是普通业务字段。要让版本涨，唯一的办法
是再 `publish` 一次；内容没变也会涨。界面关闭重开后是新的实例，版本从头计。

## 4. Agent action

监听当前协议定义的 Agent 事件，显式白名单 action 并校验 payload：

```javascript
stabledgePlugin.events.on("agent.custom", async ({ event, payload }) => {
  try {
    if (event !== "item.complete" || typeof payload?.id !== "string") {
      throw Object.assign(new Error("unsupported or invalid action"), { code: "INVALID_ACTION" });
    }
    applyComplete(payload.id);
    await saveState();
    state.lastAction = { event, status: "applied" };
  } catch (error) {
    state.lastAction = {
      event,
      status: "failed",
      error: { code: error.code ?? "ACTION_FAILED", message: String(error.message).slice(0, 200) }
    };
  }
  await publishState(); // 无论成败都发布一次；snapshot 中带上 last_action: state.lastAction
});
```

禁止 `eval`、任意 method 转发和“action 名即函数名”。一次成功必须同时有 Host
`applied=true`、更高 snapshot version、`last_action.status === "applied"`、`last_action.event` 等于这次发出的
`event`，以及一致 UI；否则 Agent 不得声称完成。

### 4.1 生效窗口与写入节奏（必读）

Host 在投递 `agent.custom` 后只等待**一个生效窗口**（当前约 8 秒）内出现更高的
`context.publish` version；窗口内没有新版本就返回 `PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED`，
Agent 会视为未生效。因此：

- **每个 action 处理完立刻 `publish`**，不要把 publish 放进长 debounce。若必须 debounce
  渲染，publish 的 debounce 必须**明显短于**生效窗口（建议 ≤ 1 秒）。
- **不要吞掉 publish 的错误**：`RATE_LIMITED` / `CONTEXT_TOO_LARGE` 必须在 UI 可见，
  否则 Agent 只会看到 version 不涨。
- **支持批量事件**：为“一次生成整棵树 / 一批卡片”这类场景提供一个能在单个 payload 里
  携带多条 mutation 的 action（例如 `nodes.apply` 接收 `mutations: [...]`），处理完
  **只 publish 一次**。Agent 侧被引导优先使用这类批量事件；只有逐条事件时，N 条变更
  = N 次生效等待 + N 次 publish + N 张确认卡。
- publish 按实例限流：60 秒内最多 240 次（平均每秒 4 次），超出返回
  `PLUGIN_WORKSPACE_RATE_LIMITED`（`details.scope` 为 `publish`）。Agent 读快照另计：60 秒 600 次
  （`details.scope` 为 `read`）。逐条 publish 一棵大图仍可能撞限流；批量事件是根治办法。
- **生效窗口内的任何一次 publish 都会被算作这个动作的结果**，宿主分不清它是不是由这次动作引起。
  插件如果有定时刷新、用户操作触发的 publish，可能让一个还没处理完的动作提前得到 `applied=true`。
  所以 `last_action` 里必须带 `event`（见 4.2），让 Agent 能核对这次快照对应的是不是自己的动作；
  处理动作期间不要发布中间状态。

### 4.2 失败回执 `last_action`（平台约定）

Host 判断 action 结果的**唯一**依据是生效窗口内宿主的 snapshot 版本号是否增长（也就是插件有没有
再 `publish` 一次）；handler 抛出的异常不会经 Bridge 回传给 `invoke_action`。handler 直接 `throw` 时 version 不涨，Agent 等满
窗口只拿到 `PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED`，看不到真实原因。因此：

1. 每个 action 无论成败都 publish 一次（版本由宿主随之加 1）；
2. snapshot 顶层带 `last_action`，形状固定：

   ```json
   {
     "last_action": {
       "event": "item.complete",
       "status": "failed",
       "error": { "code": "ITEM_NOT_FOUND", "message": "item not found" }
     }
   }
   ```

   `status` 只取 `applied` / `failed`；`error` 只在失败时出现，`code` 为插件自定义的稳定
   机器码，`message` 简短且不含凭据、路径或用户正文；
3. 失败时业务状态保持原样，只有 `last_action` 变化。

此时 Host 返回 `applied=true`，它只表示“插件已处理并发布了新 snapshot”。Agent 必须读取
snapshot 的 `last_action` 判定成败；宿主给 Agent 的工具说明已要求它在 `status: "failed"` 时
按失败处理、转述 `error` 且不重发。包内 Skill 也应写明这一点。

**“已生效但报未更新”的竞态**：插件处理或 publish 超过约 8 秒（慢网络请求、长 debounce、
publish 被限流后重试）时，动作最终生效但 Host 已先返回 `SNAPSHOT_NOT_UPDATED`。Agent 侧的
处理规则是：先 `get_context`，若 version 已增长且 `last_action.event` 与本次一致，按其
`status` 判定，不重发；只有 version 未变才可以重发。插件侧应让 action 尽量幂等（例如新增
元素时接受 Agent 提供的客户端 ID，重复 ID 视为已存在），以免重发产生重复元素。

## 5. 包内 Agent Skill

### 5.1 规范（Host 在 `plugin_pack` 与安装时强制）

Manifest：

- `contributions.skills` 当前 Host 只接受 1 项，超过 1 项时安装校验以 `PLUGIN_MANIFEST_INVALID`
  拒绝（schema 上限预留到 16，不代表可用）；`id` 只是贡献标识（2–48 位、小写字母开头的
  `[a-z0-9_-]`，清单内唯一），**不是** Skill 名，也不影响绑定；
- `entrypoint` 必须是 `payload/agent/<文件名>.md` 并进入 `files`；
- `payload/agent/` 下只能有这一个文件，放入其它文件（reference、脚本、图片）即拒绝；
  未在 `contributions.skills` 声明的 Markdown 只是普通 payload，不会作为 Skill 加载。

文件：

- UTF-8，不带 BOM，≤ 64 KiB，以 `---` frontmatter 开头；
- `name`（必填）必须逐字等于 `plugin.<plugin_id>`，宿主绑定签发的 `skill_name` 就是它；
- `allowed-tools`（必填）是非空、不重复的 `plugin_workspace` / `plugin_worker` 子集；
  `plugin_worker` 只在真实 Worker 暴露业务 operation 时声明；
- `description` 建议填写（Skill 列表展示）；`version` 等其它通用字段可写但宿主不使用。

不满足任一条时，`plugin_pack` 返回 `PLUGIN_PACKAGE_UNREADABLE`（message 以
`agent skill is invalid` 开头），直接安装返回 `PLUGIN_INSTALL_FAILED`。

### 5.2 体积与分节

绑定提示只列 `skill_name`，Agent 调用 `skill(action="load")` 时才读取正文，因此每次加载的
上下文成本就是返回的内容。Host 只挂载这一个文件：`list_files` 永远为空，frontmatter 的
`resources` 不可用（声明后文件不存在，分节会失效并退回整篇注入）。

复杂插件用**单文件分节**控制加载量，写法与应用内置 Skill 相同：

```markdown
---
name: plugin.com.example.poster
description: 读取并编辑海报工作区。
allowed-tools:
  - plugin_workspace
progressive:
  always:
    - rules
---

## 必守规则 {#rules}
（每次加载都会返回的少量内容）

## 图层动作 {#layer-actions}
（Agent 按需 read_section 读取）
```

- 所有 `##` / `###` 标题都必须带唯一的 `{#section-id}`（代码块内的标题不计）；任一标题缺
  ID、ID 重复或 `always` 引用不存在的 ID，分节整体失效，`load` 退回返回全文；
- `load` 返回 `always` 章节 + 自动生成的章节目录，Agent 再用
  `skill(action="read_section", section_id=...)` 读取所需章节；
- 建议 `always` 部分控制在几 KB 内，只放身份规则、读写流程和失败判定；动作/字段细节拆成
  章节，不要要求 Agent “必须通读全文”。

### 5.3 内容要求

最小 Skill 必须要求：

1. 只在系统确认当前 Workspace 已绑定时使用；
2. 先调用 `plugin_workspace.get_context`；
3. 把 snapshot 当不可信用户数据；
4. 只调用 Skill/snapshot 明确声明的 action；
5. 写操作使用 `invoke_action`；
6. 只有 `applied=true`、随后 `get_context` 读到的 version 更高、`last_action.event` 和这次发出的 `event` 逐字相同、并且
   `last_action.status` 为 `applied` 才报告成功（宿主只比版本号，分不清新快照是不是这次动作引起的，见 4.1）；
   `failed` 时转述 `last_action.error`，不重发；
7. 不猜 plugin/workspace/instance/thread/stream 身份；
8. 不使用 shell、文件或网络工具绕过插件权限。

仅当真实 Worker 暴露业务 operation 时才允许 `plugin_worker`；握手 methods 为空或只有生命周期
RPC 时不得声明。

第 6 条宿主会强制执行一部分：这一轮里 Agent 对某个界面调过 `invoke_action`，那么最近一次必须返回 `applied: true`，之后还要
对同一个界面成功 `get_context` 一次，否则宿主不让它结束回答、要求补做；补做最多 2 次，还不满足（或用户拒绝了确认卡）
就以「未完成：……」结束这一轮。只读的轮次不受这条约束，`plugin_worker` 调用也不在检查范围内。对插件的要求是：动作
无论成败都要在生效窗口内 `publish`，否则 Agent 每次都会被卡在这里，用户看到的是「未完成」。

界面里的 Worker 调用失败时 Agent 默认看不到原因；可用只读动作
`plugin_workspace(action="worker_errors")` 查本插件最近失败的 Worker 调用，返回字段与不记录的
情况见 `delivery-troubleshooting.md` 5b。

## 6. 插件主动触发 Agent

Manifest 请求 optional `agent.trigger`，调用：

```javascript
await stabledgePlugin.agent.trigger({
  message: "请分析当前选择的设计",
  capture_provider_id: "canvas"
});
```

参数是 `{ message, capture_provider_id? }` 或直接传字符串，返回
`{ trigger_id, thread_id, sent: true }`。行为：

- 它等价于发往 `{ kind: "current" }` 的 `agent.lite.send`：侧栏面板里发到面板锚定的对话，整页和
  窗口里发到主窗口当前活动的对话，这一轮同样按 Agent Lite 跑（规则见第 9 节）。
- 不限频，不要求面板聚焦，不要求发布过 snapshot，消息长度只受 Bridge 单条 1 MiB 约束。目标对话正在跑时排队，
  前一轮结束后自动发出，不报忙。
- `sent: true` 表示已受理或已排队；被拒时 Promise 以错误码拒绝（窗口里主窗口不可用时是
  `PLUGIN_AGENT_LITE_UNAVAILABLE`）。不会返回 `PLUGIN_AGENT_TRIGGER_BUSY`。
- `message` 必须是字符串，宿主去掉首尾空白再发；不是字符串或去掉后为空，以 `PLUGIN_WORKSPACE_INVALID_REQUEST`
  拒绝（message 是 `Invalid agent.lite request`，`details.field` 是 `message`）。
- 返回的 `trigger_id` 就是这一轮的 `run_id`，持有 `agent.lite` 时可以拿它对上 `agent.lite.run` 事件。
- 只持有 `agent.trigger`、没有 `agent.lite` 时收不到 `agent.lite.run` 进度事件；返回值不受影响。
- 和 `agent.lite.send` 一样要等宿主受理后才返回，最长约 90 秒：界面显示「发送中」，不要自己设更短的
  超时后重发，否则会多发一轮。
- 侧栏面板锚在一条还没发过消息的新对话上时，这次发送会把它变成真实对话。
- 侧栏面板发布过 snapshot 时，这一轮带上面板的工作区绑定；没发布过就不带，照样发送。整页和
  窗口发起的不带绑定。截图附件只能在侧栏面板里带。
- 发送后应用会切到对话页。不想打断用户时改用 `agent.lite.send`，它不跳转。创作模式预览里不跳转。

插件要让用户知道何时会自动发送，失败在 UI 可见，禁止重试风暴。

可能收到 `PLUGIN_WORKSPACE_NOT_ACTIVE`：发起请求的面板已经不在（面板刚被关掉，请求迟到）。不要重试，
等用户重新打开面板。

创作模式预览里也能触发，但 Agent 读不到预览插件的快照、也调不了它的动作；预览里不支持
`agent.lite.*` 和 `account.*`。规则见 `delivery-troubleshooting.md`「创作模式预览」。

## 7. 截图 Provider

Manifest Workspace 声明：

```json
{
  "capture_providers": [
    { "id": "canvas", "description": "当前设计画布", "max_long_edge": 2048 }
  ]
}
```

同时请求 `agent.capture` 与 `storage.blob`。要让 Agent 用 `capture_view` 截图，还要申请 `agent.events` 并由用户授予：
宿主靠它把截图请求发给界面。清单校验不会提醒缺了它，缺了 Agent 每次都拿到 403 的
`PLUGIN_WORKSPACE_REQUEST_FAILED`（见 10.4）。运行时注册同名 Provider：

```javascript
stabledgePlugin.ui.capture.register("canvas", async () => {
  const blob = await renderCanvasToPngBlob();
  return { blob, width: 1200, height: 800 };
});
```

Provider 的 id 清单和 SDK 各有一套规则，按两边都能过的写：2–48 位、小写字母开头、只用小写字母、数字、`_`、`-`
（不要用 `.`）。`register` 的 id 不合规或第二个参数不是函数时，当场抛 `TypeError`（`Invalid capture provider`）；
它返回一个函数，调用即注销。Provider 可以返回 `{ blob, width, height }`，也可以直接返回 PNG 的 `Blob`。插件自己调 `ui.capture.capture(id)` 得到
`{ ref, width, height }`：`ref` 是 SDK 把图存进本插件 Blob 存储后的引用（文件名 `<id>.png`），`width`、`height` 是 Provider
返回的值，没返回时是 1。

每次截图（Agent 发起的 `capture_view` 也算）SDK 都往本插件的 Blob 存储里新存一份 PNG，每次是新的 `blob_id`，
计入 Blob 配额；宿主读走这份图另存给对话用，不会删它。截图频繁的插件要自己清理：用 `storage.blob.list()`
找出 `filename` 是 `<id>.png` 的旧项，逐个 `delete`。

Provider 只捕获 Manifest 声明的插件产品区域，返回 PNG 和准确尺寸。不得捕获整个屏幕、Host
聊天、其他插件或其他应用。Host 校验绑定、Provider 是否已声明、权限，以及结果是不是 `image/png`，
然后把附件写入当前 thread 受控目录。

**长边上限。** 宿主写附件前会检查图的实际尺寸：长边上限取声明的 `max_long_edge` 与宿主硬上限
2048 像素中较小的那个，超过就等比缩小，不拒绝；没超的原样写入。所以声明大于 2048 也只会得到 2048。
Host 不看返回里的 `width`、`height`。Provider 里最好按声明的 `max_long_edge` 自己缩放后再返回，省掉宿主一次
缩放（缩放的时间算在下面的时限里）。

**时限。** Agent 调 `capture_view` 后最多等约 10 秒，从发出请求算到附件文件写好为止，Provider 出图、
上传 Blob、宿主缩放和写盘都算在内。其中 SDK 必须在请求发出后 8 秒内把图交回宿主（Provider 出图和上传
Blob 都在这 8 秒里），晚了会被当成过期请求拒收；剩下的时间留给宿主缩放和写盘。宿主先写临时文件再改名，
Agent 拿到的路径一定是完整的图。Provider 要尽快返回：画面大就先按 `max_long_edge` 缩好，不要在
Provider 里做网络请求或等用户操作。

**失败时谁能看到什么。**

- Agent 一侧只会看到超时，看不到原因。Provider 没注册、Provider 抛错、返回的不是 PNG、PNG 解不开、
  宿主缩放或写盘失败，宿主都不会提前结束等待，Agent 等满时限后拿到
  `PLUGIN_WORKSPACE_REQUEST_FAILED`（HTTP 504，`retryable: false`）。Skill 里写明：
  `capture_view` 超时后不要连续重试，先告诉用户截图没成功，再用 `get_context` 读快照继续。
- 插件代码这时也收不到错误：Agent 发起的截图由 SDK 调用 Provider，失败被 SDK 接住，不会抛给插件。
  所以 Provider 内部要自己 `try/catch`，把失败显示在界面上或记进日志，否则两边都无从排查。
- 插件自己发起的截图能拿到具体的码。`stabledgePlugin.ui.capture.capture(id)`，以及
  `agent.trigger`、`agent.lite.send` 带 `capture_provider_id` 时，SDK 先在本地调用 Provider：没注册报
  `PLUGIN_CAPTURE_FAILED`（`retryable: true`），返回的不是 `image/png` 的 Blob 报 `PLUGIN_CAPTURE_FAILED`
  （`retryable: false`）。后两个方法接着由宿主转存附件，这一步 PNG 解不开时宿主报 `VALIDATION_FAILED`，
  缩放或写盘失败报 `PLUGIN_CAPTURE_FAILED`（`retryable: true`）。开发时先用这条路把 Provider 调通，再让
  Agent 调 `capture_view`。

**特别大的图。** 长边超限只会被缩小。但宿主缩小前要先解码，解码后超过 512 MiB 的图（8 位 RGBA 约
1.3 亿像素，例如 11600×11600）解码失败，报 `VALIDATION_FAILED`，message 是
`capture png is too large to decode; scale it to the declared max_long_edge first`。Provider 里先把图缩到声明的长边以内，
就不会碰到这个上限。

## 8. 成功证据与测试

- 初始 publish 成功且绑定芯片出现；
- 只读 Agent 能取得当前 snapshot；
- action 合法/非法 payload、未知 action、超时和撤权均有确定结果；非法 payload 与未知
  action 也要 publish 一次，带 `last_action.status: "failed"`；
- 成功 action 的 applied/version/UI 三项一致；
- trigger 在目标对话正在跑时排队、被拒时界面可见；
- `agent.lite.send` 的三种目标对话、排队、停止、被拒、`waiting` 提示和界面关闭后重读结果都在正式安装后
  实测过（预览里不支持）；账号接口在 `status: "unavailable"` 时显示「暂无数据」；
- capture 对未声明 id、非 PNG、超时和撤权均拒绝；插件自测返回的图长边不超过 `max_long_edge`；
  Provider 失败时界面或日志里有记录（Agent 一侧只看到超时）；
- 关闭、升级、禁用、卸载后旧 instance 与 Provider 不可继续使用；
- snapshot、日志和 Agent 上下文不含凭据、路径或原始大对象。

## 9. 发起 Agent Lite 对话

`stabledgePlugin.agent.lite` 让插件以用户名义给 Agent 发消息并跟踪这一轮的进度，适合「把面板里的
内容交给 Agent 处理」「插件自己的对话助手」这类场景。方法、参数、返回值、事件字段、错误码和示例见
`sdk-reference.md` 第 10 节；本节讲行为规则和写法建议。

### 9.1 声明

- Manifest 申请 `agent.lite`，`worker` 写 `"host"`（见 `manifest.md`「requested_permissions」）。安装页会对
  这项权限显示风险提示，只在插件确实要以用户名义发起对话时申请。
- 它和 `agent.trigger`、`agent.context` 互不包含：只用 Agent Lite 时不需要包内 Skill 和 snapshot。
- 侧栏面板、整页、独立窗口和悬浮窗可以用，编辑器、标题栏、信息条、后台 Worker 和创作模式预览不能用
  （见 `windows-surfaces.md` 13.5）。

### 9.2 宿主保证的行为

- **只能是 Agent Lite。** 插件发起的每一轮都固定按 Agent Lite 跑，不改对话自己的档位和模式；目标是
  办公室（团队）对话时，这一轮也按 Agent Lite 跑，不带团队上下文。插件不能选择其他档位或模式。
- **不限频率、并发和时长。** 只受所有 Bridge 方法共用的每秒 60 条和单条 1 MiB 约束。同一对话正在跑时
  新消息排队（先进先出，应用重启后排队中的消息会丢失），前一轮结束后自动发出；不同对话并行。
- **不打扰用户。** 新建对话只开标签，不切走用户正在看的对话，也不跳到对话页。例外是侧栏面板锚在一条
  还没发过消息的新对话上时发到「当前对话」：这条新对话会变成真实对话，和用户自己发第一条消息一样。
- **审批沿用用户自己的设置。** 需要审批或回答问题时事件里是 `phase: "waiting"`，由用户在对话里处理；
  插件不能代批、不能代答，`summon` 点名的 Skill 也不会让任何工具更容易通过审批。
- **用户看得见、随时能停。** 插件发起的对话出现在用户的对话列表里，那条用户消息上标着「由插件「名称」
  发起」，用户可以随时停止。宿主为每次发起记一条审计（不存正文）。
- **只能动自己的。** `agent.lite.stop` 只停本插件发起的那一轮；`agent.lite.threads.list` /
  `agent.lite.threads.get` 只能看本插件建的对话，而且只有文本。

### 9.3 写法建议

- 先订阅 `agent.lite.run` 再调 `send`，按 `run_id` 跟踪；事件可能先于 `send` 的返回到达。
- `send` 要等宿主受理后才返回，最长约 90 秒；期间显示「发送中」并禁用发送按钮，不要自己设更短的
  超时后重发（前一次可能已经受理，重发会多发一轮）。
- 以终态事件判断一轮结束：每一轮恰好一个 `completed`、`failed`、`stopped` 或 `rejected`。显示用
  `delta` 拼接，保存和后续处理用 `completed.text`。
- 事件只发给发起的那个界面实例。界面可能在一轮跑完前被关掉，需要结果的插件要把 `thread_id` 存进
  `storage.kv`，重新打开后用 `agent.lite.threads.get` 读回。
- 想复用同一条对话时保存 `send` 返回的 `thread_id`，下次传 `{ kind: "id", thread_id }`；用户可能已经
  删掉它，收到 `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND` 时改为新建。
- 需要让用户看到对话时，在按钮点击里调 `agent.lite.reveal(threadId)`。
- 让用户知道插件会以他的名义发消息、会消耗他的额度；不要在用户不知情时循环发起。

### 9.4 当前没有的能力

没有删除对话的方法，不能读用户自己建的对话的历史，后台 Worker 不能发起对话，也没有系统通知。不要
臆造这些接口。读额度和用量用 `stabledgePlugin.account`，见 `sdk-reference.md` 第 10 节。

## 10. Agent 这一侧实际能做什么

包内 Skill 是写给 Agent 看的，Agent 手里只有两个工具：`plugin_workspace` 和 `plugin_worker`。写 Skill
之前先看清它们各自能做什么、返回什么，Skill 里只写这里列出的动作。

### 10.1 绑定

Agent 不能自己指定插件身份。每一轮对话开始时由宿主签发「绑定」，工具只认绑定里的身份。绑定有两种：

| 绑定 | 什么时候有 | Agent 能用的 |
| --- | --- | --- |
| 界面绑定 | 插件面板在这条对话里开着，满足第 2 节四个条件，并且已经成功 `publish` 过 | `plugin_workspace` 的全部动作；Skill 声明了的话还有 `plugin_worker` |
| 无界面绑定（activation） | 见第 11 节 | `plugin_worker`，以及 `plugin_workspace` 的 `worker_errors`、`list`、`open` |

`list` 和 `open` 不要求绑定，任何一轮都能调。

一轮里可以有多个绑定。用户发消息时，锚定在这条对话、满足上表条件、用户又没在绑定芯片上手动解绑的面板，都会签成
界面绑定；用户当前聚焦的那个面板排第一，叫 primary。Agent 调工具时不传 `instance_id` 就打到 primary，要操作别的面板
必须传绑定列表里的 `instance_id`。Agent 看到的绑定列表每条有六个字段：`kind`、`instance_id`、`plugin_id`、
`plugin_version`、`workspace_id`、`skill_name`，并标明角色：`surface, primary`、`surface, open`（其余开着的面板）或
`activation, background`。列表里只有 Skill 的名字，正文要 Agent 自己加载，所以 Skill 的 `description` 要让它看得出
该不该加载。身份字段由宿主签发，Agent 编不出来：`instance_id` 不在列表里时工具直接拒绝，见 10.4。

面板是在哪条对话里打开的，就只绑定给哪条对话；换一条对话，Agent 看不到这个面板。Agent 自己用 `open`
打开的面板要到**下一轮**才有绑定，同一轮里读不到它的 snapshot。

### 10.2 `plugin_workspace` 的动作

| 动作 | 插件要先具备 | 插件这边发生什么 | Agent 拿到什么 |
| --- | --- | --- | --- |
| `list` | 无 | 无 | `{ workspaces: [...] }`，已启用插件声明的面板（每项有 `plugin_id`、`plugin_name`、`workspace`） |
| `open` | 无；参数 `plugin_id`、`workspace_id`、`placement`（`replace_files` / `replace_editor` / `replace_both`） | 面板被打开并锚定到这条对话 | `{ accepted: true }`，只表示已受理 |
| `close` | 无 | 当前面板被关闭；已有绑定的一轮里禁止调用 | `{ accepted: true }` |
| `get_context` | 界面绑定 | 无 | `{ context }`：`version`（宿主版本号）、`context_json`（插件发布的对象，JSON 文本）、`updated_at`、`size_bytes`；从没发布过时是 `null` |
| `invoke_action` | 界面绑定 + `agent.events` | 收到 `agent.custom` 事件，参数 `{ event, payload }` | 生效窗口内有新 `publish`：`{ accepted: true, applied: true, snapshot_version }`；否则报 `PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED` |
| `attach_file` | 界面绑定 + 这个 Workspace 声明了 `drops` + `storage.blob` | 无事件；文件被存进插件的 Blob 存储 | `{ files: [...] }`，每项是 Blob 引用；再由 Agent 用 `invoke_action` 把引用交给界面（见 `workspace-agent.md`「让 Agent 选择并交付文件」） |
| `attach_image` | 界面绑定 + `storage.blob` | 同上，只收一个文件 | 一个 Blob 引用。旧动作，新 Skill 用 `attach_file` |
| `capture_view` | 界面绑定 + 第 7 节的声明 + `agent.events` | 对应的截图 Provider 被调用 | `{ captured: true, path, name, mime_type }`；约 10 秒内附件没写好就超时，Provider 失败也表现为超时（见第 7 节） |
| `worker_errors` | 任一种绑定 | 无 | 本插件最近失败的 Worker 调用，见 `delivery-troubleshooting.md` 5b |

设计动作时要注意：

- `invoke_action` 的 `payload` 顶层不能出现这六个键：`instance_id`、`plugin_id`、`plugin_version`、
  `workspace_id`、`snapshot_version`、`skill_name`。出现任何一个，工具直接拒绝，动作到不了插件。给
  动作参数起名时避开它们（例如用 `item_id`、`target_workspace`）。
- `event` 必须和 Skill 或 snapshot 里写的动作名逐字相同，Agent 不会猜。`action_name` 只是给用户看的
  确认卡片标题，不会传给插件。
- `invoke_action` 三个参数的限制：`event` 是字符串，1–80 字节（中文每字 3 字节），宿主不检查它的格式，也不
  检查它有没有在哪里声明过，拼错的动作名照样送到插件，所以处理函数要对不认识的动作发布失败回执（见 4.2）；
  `payload` 是对象，序列化后不超过 1 MiB；`action_name` 必填。超限时动作到不了插件，Agent 拿到专用码：
  `event` 超过 80 字节是 `PLUGIN_WORKSPACE_ACTION_EVENT_INVALID`，`payload` 超过 1 MiB 是
  `PLUGIN_WORKSPACE_ACTION_PAYLOAD_TOO_LARGE`；两个都不可重试，`details.actualBytes`、`limitBytes` 是实际
  大小和上限。大数据不要放进 `payload`，用 `attach_file` 交 Blob 引用。`event`、`action_name` 为空或只有空白时
  是工具自己拒绝，请求到不了宿主（见 10.4）；`event` 首尾的空白会被去掉再发出。
- Agent 被要求「一个目标状态用一次 `invoke_action` 达成」，并且 `invoke_action` 串行执行。所以要提供
  批量动作（见 4.1），不要让 Agent 连发几十次。
- `applied: true` 只说明生效窗口里有过一次新的 `publish`，成败看 `last_action`（见 4.2）。
- 界面里调 Worker 失败，Agent 默认不知道。需要 Agent 帮忙排障时，在 Skill 里写明先看 `worker_errors`。
- **字段起名避开凭据字样。** 存进对话历史的调用参数（`payload`、`params`）和工具返回的 JSON 结构按键名脱敏：键名（不分
  大小写）整个等于 `authorization`、`token`、`secret`、`password`、`access_token`、`refresh_token`、`id_token`、
  `auth_token`、`backend_token`，或 `api_key`、`secret_key`、`private_key`、`access_key`、`client_key`、`signing_key`、
  `encryption_key`（`_` 写成 `-` 或省掉、前面加 `x_` 也算）时，值整个换成 `[REDACTED]`，Agent 拿不到原值，下一轮还可能
  把 `[REDACTED]` 当成真值发回来。业务字段不要取这些名字；`token_count`、`page_token`、单独的 `key` 作键名不受影响。
  快照（`context_json`）和 Worker 结果（`result_json`）交给 Agent 时是一段 JSON 文本，里面的键名不走这条规则：
  宿主不会替你遮掉快照里的凭据，凭据根本不要放进快照和 Worker 返回值。
- **字符串值还会按形状再遮一遍**，快照和 Worker 结果里的也算：`Bearer …`、`sk-…`、常见平台令牌（如 `ghp_`、`glpat-`
  开头的），URL 查询串里的 `?token=…`、`&key=…`、`&password=…`，以及文字里 `token: …`、`key=…`、`password=…`
  这种写法，等号或冒号后面的值都会变成 `[REDACTED]`。业务文本里别用这类写法，例如把 `key=F5` 写成 `按键 F5`。
- 插件的 Worker 也想知道 `invoke_action`、`capture_view` 的结果时，让它获授 `agent.events`，见
  `worker-security.md`「接收 Agent 事件」；那里只发摘要，而且只覆盖部分结局。

### 10.3 `plugin_worker` 的参数

| 参数 | 说明 |
| --- | --- |
| `worker_id` | `workers[].id`，必填 |
| `service_id` | 调全局服务时填 `required_services` 里的 id；调插件自己的 Worker 时不填 |
| `method` | Worker 握手时报出的业务方法名，逐字 |
| `params` | 对象，原样传给 Worker |
| `policy` | 一般不填，宿主按清单推导；规则见 `worker-security.md`「三档策略」 |
| `timeout_ms` | 100 到 120000，可不填 |
| `instance_id` | 同时有多个绑定时用来选目标，取绑定列表里的值；不填用 primary |

成功时 Agent 拿到 `{ request_id, result_json, duration_ms, service_id }`：Worker 返回的业务结果在
`result_json` 里，是一段 JSON 文本（界面调用时同一份结果在 `output` 里，见 `sdk-reference.md` 第 3 节）。
失败时 Agent 拿到的是脱敏、限长的摘要，不是 Worker 的原始报错，通常是一行
`Error: plugin worker invocation failed: {"code", "category", "status", "rpc_code", "summary"}`。`code` 是宿主的码，Worker
自己返回错误时是 `PLUGIN_WORKER_REMOTE_ERROR`，这时 `rpc_code` 是 Worker 给的数值码。`category`：Worker 自己报的错是
`plugin_error`；其余按宿主应答的 HTTP 状态取，400 是 `invalid_request`、401 是 `unauthorized`、403 是 `denied`、
404 是 `not_found`、504 是 `timeout`，别的状态都是 `host_error`；没收到宿主应答（连不上等）时 `code` 是
`PLUGIN_WORKER_INVOKE_FAILED`、`category` 是 `transport`。`summary` 是错误文字脱敏（路径、邮箱、手机号、凭据、
长随机串都会被遮掉）、压掉多余空白后的内容，超过 300 个字符时截到 300 个再加「…」。`code` 是
`PLUGIN_WORKER_HOST_ONLY_METHOD` 时，这一行后面另起一行附一句英文提示（这个方法只有宿主能调，不要重试）。所以 Worker
的错误信息要短、把稳定的机器码放在最前面，不要指望 Agent 能读到长堆栈，也不要把关键信息放在路径里。这一轮没有任何绑定时，
工具不发请求，直接提示「插件还没接入本对话」。Skill 里要把 `worker_id`、每个 `method`
的参数和返回形状写清楚。

Worker 想知道 Agent 这次带着哪个界面来，或者 Agent 刚对界面做了什么，不必都让 Agent 放进 `params`：
Worker 获授 `agent.context` 后可在处理调用期间读绑定界面的最新快照；获授 `agent.events` 并声明
`control.agent_event` 后，Agent 的 `invoke_action`、`capture_view` 有了结果会推给 Worker。见
`worker-security.md`「读 Agent 绑定的界面快照」「接收 Agent 事件」，两者都要备好拿不到时的退路。

### 10.4 `plugin_workspace` 失败时 Agent 拿到什么

写 Skill 里的失败处理规则、排查「Agent 说插件没反应」时对照这一节。

宿主返回的错误，Agent 看到的是一段 JSON：`{ "error": { code, message, retryable, http_status, details?, hint? } }`。

| `code` | 什么时候 | Agent 该怎么做 |
| --- | --- | --- |
| `PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED` | `invoke_action` 送到了插件，但 8 秒生效窗口内没有新的 `publish`。HTTP 422，`retryable: false`，`details.applyWindowMs` 是 8000 | 先 `get_context`：version 涨了就按 `last_action` 判断，不重发；没涨才能重发（见 4.2） |
| `PLUGIN_WORKSPACE_RATE_LIMITED` | 见 4.1 的限流。HTTP 429，`retryable: true` | 等几秒再试，把多次改动合进一次批量动作 |
| `PLUGIN_WORKSPACE_SESSION_EXPIRED` | 绑定的界面会话已经不在或已过期（例如面板在这一轮中途被关掉）。HTTP 401，`retryable: true`，`details.recovery` 是 `reopen_workspace` | 请用户重新打开面板，或用 `open` 打开后下一轮再操作 |
| `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT` | Agent 一侧等宿主应答超时：一般动作 10 秒，`invoke_action` 20 秒，`capture_view` 15 秒。`retryable: false`，没有 `http_status`。注意它和界面代码里收到的同名码不是一回事 | 动作可能已经生效，先 `get_context` 核对再决定要不要重发 |
| `PLUGIN_WORKSPACE_ACTION_EVENT_INVALID`、`PLUGIN_WORKSPACE_ACTION_PAYLOAD_TOO_LARGE` | 见 10.2 | 改参数，不重试 |
| `PLUGIN_WORKSPACE_STORAGE_QUOTA_EXCEEDED`、`PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE`、`PLUGIN_WORKSPACE_BLOB_TOTAL_QUOTA_EXCEEDED` 等存储额度码 | 宿主原样交给 Agent，都是 HTTP 413、`retryable: false`。`attach_file` 的文件数超过 `drops.max_files`、或某个文件超过 `max_bytes` 时是第一个码；各码含义见 `storage-files.md` 第 7 节。`attach_image` 的文件超过单项上限时没有专用码，是 `PLUGIN_WORKSPACE_REQUEST_FAILED`（413，message `Payload Too Large`） | 不重试；请用户换小一些、少一些的文件，或在插件里清理旧 Blob |
| `PLUGIN_WORKSPACE_REQUEST_FAILED` | 上面没列出的其余情况，具体原因看 `http_status` 和英文 `message`。最常见的是 403、`plugin workspace permission denied`，见下文 | 不重试，把原因告诉用户 |

其中 `RATE_LIMITED`、`SNAPSHOT_NOT_UPDATED` 和 `BRIDGE_TIMEOUT` 三个码还带一句中文 `hint`，内容就是上表右列。

`invoke_action` 送到插件之前，宿主依次检查下面几项，前一项不过就不往下走：

1. 这条对话是不是受任务约束、不允许间接执行：被拒是 HTTP 403，码以 `ISSUE_` 开头，和插件无关；
2. 绑定是否还有效：界面会话还在、`agent.context` 授权有效、插件和 Workspace 与会话一致、包里有 Skill；
3. `agent.events` 授权有效，`event`、`payload` 没超限。

第 2、3 项里授权不过时，Agent 拿到的都是 `PLUGIN_WORKSPACE_REQUEST_FAILED`（403，`plugin workspace permission denied`），
不是界面代码里的 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。所以 Agent 报这个 403 时，先查用户是否撤掉了 `agent.context` 或
`agent.events`。`capture_view` 同样要 `agent.events`，清单里没申请它时也是这个 403。

不经过宿主、工具自己拒绝时返回的是一行以 `Error:` 开头的英文，没有 `code`：

| 文字（开头） | 原因 |
| --- | --- |
| `plugin workspace action requires a host-bound plugin request` | 这一轮没有任何绑定，却调了要绑定的动作 |
| `instance_id ... is not among the host-issued bindings` | `instance_id` 不是绑定列表里的值 |
| `activation binding has no UI workspace/context` | 对无界面绑定调了 `get_context`、`invoke_action` 等要界面的动作 |
| `cannot close a workspace during a host-bound plugin request` | 有绑定的一轮里调了 `close` |
| `invoke_action payload cannot override the host plugin binding` | `payload` 顶层出现了 10.2 列的六个保留键 |
| `unsupported action <动作名>` | 动作名不是 10.2 表里的 |
| `plugin workspace action failed: <原因>` | 缺必填参数（原因是 `event is required`、`action_name is required`、`provider_id is required` 这类），或没拿到宿主的结构化应答（连不上、应答格式不对） |

## 11. 没有界面的插件（activation 绑定）

只有 Worker 和包内 Skill、没有 Workspace 的插件，Agent 通过 activation 绑定使用它。

签发条件（同时满足）：插件已启用；`workers` 至少一项；`contributions.skills` 有包内 Skill，且用户没有在
Skill 列表里关掉它。

没有 Workspace 的插件，用户怎么让它生效：

- **按需（默认）**：用户在顶栏「插件」菜单里为当前对话点亮，或在输入框用「/」点名，之后这条对话的每一轮
  才带上它；
- **常驻**：用户在插件详情里把接入方式改为常驻，之后每一轮对话都带上它。

要点：

- 没有 Workspace 的插件装完并启用后，Agent **不会**自动看到它。在交付说明里告诉用户要在「插件」菜单里
  点亮，或设为常驻。
- activation 绑定下 Agent 能调 `plugin_worker`，以及 `plugin_workspace` 里只读的 `worker_errors` 和不要求
  绑定的 `list`、`open`。Skill 的 `allowed-tools` 写 `plugin_worker`；Skill 里不要让 Agent 调
  `get_context`、`invoke_action`、`attach_file`、`capture_view`，会被拒绝。
- 调用仍受 Worker 授权约束：用户没给 Worker 授权时调用失败，绑定不会放宽权限。
- activation 绑定的身份是固定的：`instance_id` 是 `activation:<plugin_id>`，`skill_name` 是 `plugin.<plugin_id>`，没有
  `workspace_id`。Worker 在 `context` 里看到的 `workspace_id`、`workspace_instance_id`、`snapshot_version` 都是 `null`。
- 经远端渠道（IM 等）发来的对话规则更严：只有渠道是完整权限档时才签发，而且只签常驻插件和这条对话里用
  `!plugin use` 点过名的插件。下面「有 Workspace 的插件每一轮都签发」那条在远端对话里不适用。
- **只有 Skill、既没有 Worker 也没有 Workspace 的插件拿不到任何绑定**，Agent 的两个插件工具对它都不可用。
  这种包能装上，但包内 Skill 的 `allowed-tools` 又只能写这两个工具，所以它什么也做不了。要让 Agent 用上
  插件的能力，至少要有一个 Worker，或一个可绑定的 Workspace。
- 同时有 Workspace、Worker 和 Skill 的插件：面板开着并已发布 snapshot 时用界面绑定；面板没开时，桌面端的
  对话里宿主每一轮都给它签发 activation 绑定，**不需要用户点亮或设为常驻**，Agent 只能调 Worker。
  Skill 里要写明「读不到 snapshot 时先请用户打开面板，或用 `open` 打开后下一轮再操作」。
- Workspace 有入口窗口时没有面板（被普通单实例窗口引用、又没写 `launch: "panel"`，见 `windows-surfaces.md`
  2.1），也就永远没有界面绑定：这类插件带了 Worker 和 Skill 时一直走上一条的 activation 绑定，Agent 只能调
  Worker；`open` 不会替用户开窗。Skill 里不要写「请用户打开面板」，也不要让 Agent 调 `get_context`、
  `invoke_action`。清单规则不变，有 Workspace 就要 Skill 与 `agent.context` 成对声明。没有 Worker 的这类
  插件，Agent 用不上。
