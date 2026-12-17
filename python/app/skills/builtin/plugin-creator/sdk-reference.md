# Workspace SDK 能力索引

需要确认 `window.stabledgePlugin` 的真实 API 名、参数或返回值时读取本分册。插件开发以本分册
和运行时实际注入的对象为准；平台真源是 Workspace SDK 类型（`plugin/sdk/workspace.ts`）与
Workspace Bridge registry，用户机器上没有这些文件，不要尝试读取。

## 1. 初始化上下文

```javascript
const context = await window.stabledgePlugin.ready();
```

`context` 的字段：

| 字段 | 含义 |
| --- | --- |
| `plugin_id`、`workspace_id`、`instance_id` | 当前界面的身份。预览里 `plugin_id` 是宿主保留的预览 id，不要和写死的值比较。顶栏里没有这三个字段 |
| `placement` | 面板当前的摆放位置。顶栏和编辑器标签里没有 |
| `granted_permissions` | 实际授予的权限名数组。申请了不等于授予，按它决定显示哪些功能 |
| `theme` | `"light"` 或 `"dark"`，见 1.1 |
| `locale`、`messages` | 插件当前语言和词表，见 `workspace-agent.md` |
| `user?` | `{ user_id, tenant_id, device_id }`，独立窗口和预览里可能没有，代码要允许缺失。它是宿主身份快照，不是 JWT、发布者证明或权限依据 |
| `initial_context?` | 打开方给的初始信息，只在窗口和编辑器标签里有。窗口里是 `{ window_handle, window_id, capabilities, layout_id? }`（`window_id` 等于 `windows[].id`）；编辑器标签里是 `{ editor_id, display_name, extension, mode }`；示例卡「查看」浮层里是 `{ starter_view }`，用 `starterView.context()` 读（见第 12 节）。面板里没有这个字段 |

### 1.1 主题

- `context.theme`：`"light"` 或 `"dark"`，是**应用内**当前主题（不是系统偏好）。
- `host.theme_changed` 事件：应用切换主题时推送，payload 为 `{ theme: "light" | "dark" }`。
- SDK 在 `ready()` 返回和每次 `host.theme_changed` 时**自动**设置
  `document.documentElement.dataset.theme` 与 `style.colorScheme`；Host 注入的主题样式表
  （`--se-*` 变量与 `.se-*` 组件）据此切换。只用 CSS 变量的插件**不需要**监听该事件。
- 只有画布、图表库等必须用 JS 取色的场景才监听，并在回调里读取变量而不是写死颜色：

```javascript
function redraw() {
  const css = getComputedStyle(document.documentElement);
  ctx.strokeStyle = css.getPropertyValue("--se-accent").trim(); // ctx：插件自己的 canvas 2D
  drawChart(ctx);
}
window.stabledgePlugin.events.on("host.theme_changed", redraw);
```

不得用 `prefers-color-scheme` / `matchMedia` 判断明暗。变量清单、组件类和 `ui.theme: "none"`
opt-out 见 `workspace-agent.md`「插件 UI 主题与视觉」。

初始化同时兼容 Bridge 已存在和延迟注入：

```javascript
async function initialize() {
  const context = await window.stabledgePlugin.ready();
  render(context);
}

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
```

`stabledge:ready` 在 `DOMContentLoaded` 时派发（SDK 执行时文档已经加载完就立即派发）。页面 `load` 之后宿主还会主动推一次
`host.theme_changed`，所以监听它的回调在启动阶段就会被调用一次，回调要能重复执行。

### 1.2 会话与恢复

- 界面会话有效期 2 小时。存储、Blob、文件对话框这类要过授权检查的调用，在会话剩余不足 1 小时的时候会把它续回 2 小时；
  用 Blob 的 `src` 读内容不续期。会话过期以后，用 `src` 读 Blob 立刻失败；这类 Bridge 调用则要等宿主清理过期会话之后
  才收到 `PLUGIN_WORKSPACE_SESSION_EXPIRED`（打开任何一个插件界面、电脑睡眠唤醒时都会清理），清理之前的调用照常成功并
  把会话续上。所以界面一直开着、但一两个小时没有调用，就可能先是图片加载不出来，再是调用报过期。
- 侧栏面板收到 `PLUGIN_WORKSPACE_SESSION_EXPIRED` 后，宿主把面板换成恢复卡片。用户点重试会新开一个会话：新的
  `instance_id`、新的 iframe，页面从头加载，内存里的状态全部丢失。
- 所以要保留的状态及时写进 `storage.kv`，启动时一律按「`ready()`、读 KV、用 `blob_id` 重新 `resolve`」恢复，不要假设
  页面只加载一次。

## 2. API 总览

| 命名空间 | 正式能力 | 需要重点阅读 |
| --- | --- | --- |
| `ready()` | 会话上下文、实际 grant、`theme` | 本分册 |
| `i18n` | `locale`、`t`、`messages`、`onChange` | `workspace-agent.md` |
| `context` | `publish(snapshot)` | `agent-interactions.md` |
| `events` | `on(name, listener)`，含 `host.theme_changed`。`emit(name, payload)` 要 `agent.events`，独立窗口和整页里被拒（`PLUGIN_WORKSPACE_PERMISSION_DENIED`）；当前宿主收到后不会转给 Agent，不要靠它通知 Agent，要让 Agent 看到变化用 `context.publish` | `workspace-agent.md` |
| `storage` | KV `get` / `set` / `delete`、用量 `getUsage`、Blob `blob.put` / `blob.delete` / `blob.list` / `blob.resolve` | `storage-files.md` |
| `files` | `openFile`、`exportBlob` | `storage-files.md` |
| `worker` | invoke、可取消调用、status、cancel | `worker-security.md` |
| `services` | `invoke(serviceId, method, params)` | `network-host-services.md` |
| `net` | `fetch(url, options)` | `network-host-services.md` |
| `agent` | `trigger(options)`；成员 `lite`：`lite.send`、`lite.stop`、`lite.threads.list`、`lite.threads.get`、`lite.models.list`、`lite.projects.list`、`lite.reveal`（见第 10 节）；`request()` / `subscribe()` 已废弃，只返回 `migrated_to_chat: true`，不要再用 | `agent-interactions.md` |
| `ui` | 标题 `setTitle`、脏状态 `setDirty`、布局 `requestPlacement`、外链 `openExternal`、截图 `capture.register` / `capture.capture`、关闭 `close` | 对应能力分册 |
| `window` | `open`、`close`、`focus`、`setTitle`、`setLayout`、`startDragging`、`capabilities`、`setPosition`、`displays`、`on` | `windows-surfaces.md` |
| `profile` | `setStatus(itemId, text)` | `windows-surfaces.md` |
| `surface` | `postMessage`、`onMessage`（窗口间通信） | `windows-surfaces.md` |
| `editor` | `readDocument`、`saveDocument`、`onSaveRequested`（在编辑器标签里调用） | `windows-surfaces.md` |
| `account` | 本月额度 `balance.get()`、分模型用量 `usage.byModel()`、总用量 `usage.get()`（见第 10 节） | 本分册第 10 节 |
| `starterView` | 示例卡「查看」浮层里用：`context()` 读点开的是哪张卡，`apply()` 执行这张卡本来的动作（见第 12 节） | 本分册第 12 节 |
| `chat` | 对话包裹 `insertChip(options)`：把本插件声明的包裹放进输入框（见第 11 节）；`startChipDrag(pointerEvent, options)`：把包裹拖进主窗口输入框（0.4.6 起，旧版宿主没有） | 本分册第 11 节、`manifest.md`「chat_chips / 对话包裹」、`chat-chip-drag.md` |

**对象存在不说明当前界面能用。** `window`、`profile`、`surface`、`editor`、`account` 和 `agent.lite`
在所有界面都挂载（SDK 类型定义里它们标成可选，运行时一定在），调到当前界面
不支持的方法时由宿主返回错误码：面板里调窗口内专用的方法、非编辑器界面调 `editor.readDocument` 都会
被拒绝。要判断自己是否在窗口里，看 `ready()` 返回值里有没有 `initial_context.window_handle`（见第 1 节），
不要用 `if (stabledgePlugin.window)`。

**标题栏（顶栏）界面只开放很少的方法：** `ready`、`net.fetch` 和 `services.invoke`（都走 Host 服务）、
`worker.invoke`，以及窗口、信息条、界面间消息这几组由宿主统一处理的方法。其余的（KV 和 Blob 存储、文件
对话框、`context.publish`、Agent 相关、打开外链、Worker 状态查询和取消）一律返回
`PLUGIN_WORKSPACE_PERMISSION_DENIED`。顶栏里的 `worker.invoke` 还有三条限制：只能调本项
`topbar_items[].worker` 声明的那个 Worker；执行档位由宿主按清单决定，传 `policy` 不起作用；不能带
`service_id` 调全局服务。顶栏需要持久化时，让 Worker 存，或让面板存好后用界面间消息通知顶栏。

顶栏界面的 `ready()` 只返回 `theme`、`granted_permissions`、`user` 和多语言文案这几项，**没有** `plugin_id`、
`workspace_id`、`instance_id`、`placement`、`initial_context`，不要读这些字段。iframe 高 28 px，宽度规则见
`manifest.md` 的 topbar_items 小节。

### 2.1 宿主发给界面的事件

`stabledgePlugin.events.on(name, listener)` 订阅，返回一个取消订阅的函数（调用它就不再收到）。宿主会发的事件
只有下面这些，名字逐字匹配，写错了不报错、只是永远收不到：

| 事件名 | `listener` 收到 | 说明 |
| --- | --- | --- |
| `host.theme_changed` | 见 1.1 | 用户切换深浅色 |
| `host.locale_changed` | `{ locale, messages }` | 用户切换语言；用 `i18n.onChange` 更省事（`workspace-agent.md`） |
| `host.files_dropped` | `{ files: [Blob 引用] }` | 拖放，见 `storage-files.md` 第 4 节 |
| `agent.custom` | `{ event, payload }` | Agent 的 `invoke_action`，见 `agent-interactions.md` |
| `agent.lite.run` | 见第 10.4 节 | 插件发起的对话的进度 |
| `account.changed` | 见第 10.5 节 | 账号、额度变化 |
| `worker.lifecycle_changed` | `{ worker_id, state, error_code }` | 本插件某个 Worker 的运行状态变了，见下文 |
| `worker.progress` | `{ request_id, worker_id, progress, message }` | 本界面发起的一次 Worker 调用的进度，见下文 |
| `window.opened`、`window.closed`、`window.focus_changed` | — | 用 `window.on("opened" / "closed" / "focus_changed", …)` 订阅，见 `windows-surfaces.md` 8.4 |
| `surface.message` | — | 用 `surface.onMessage` 订阅 |
| `editor.save_requested` | — | 用 `editor.onSaveRequested` 订阅 |
| `host.capture_requested` | — | 用 `ui.capture.register` 处理，不要直接订阅 |

`worker.lifecycle_changed` 发给本插件当前打开的全部界面（侧栏、整页、顶栏、编辑器、插件窗口），
不用申请权限。同一个 Worker 500 ms 内的变化只推最后一次（启动时常常只收到 `ready`）。`state` 目前会出现
`starting`、`ready`、`failed_transient`（这次启动或调用失败，下次调用会重试）、`quarantined`（崩溃太多被隔离）、
`stopping`、`installed_disabled`（插件被停用，或停用后又启用、还没再启动）；其他取值是保留的，按
「暂不可用」处理。`error_code` 只有错误码、不带细节，没有失败时为 `null`。它只用来更新「运行中 / 出错」
之类的提示：调用被取消（`worker.cancel`）会同时停掉 Worker 进程，状态记为 `failed_transient`，`error_code` 为
`PLUGIN_WORKER_CANCELLED`，可以据此把「被取消」和其他失败分开；Worker 进程在两次调用之间自己退出时，
宿主要到下一次调用才发现，所以不要拿它当健康检查。

用之前要知道：

- **只推界面看得出的变化。** 和上次推给界面的 `state`、`error_code` 都相同就不推；Worker 正常运行（上次
  推的是 `ready`）时再来的调用，开始时不推 `starting`，成功后也不再推 `ready`。所以一个一直正常的 Worker，
  不管被调多少次（界面调、Agent 调都算）、每次多久，界面除了就绪时补的那一条（见下），都收不到事件。
- **失败不一定是进程出了问题。** Worker 自己返回错误、调用超时也记 `failed_transient` 并推送，这时进程
  可能还在正常运行。上次推的是失败、取消或停用时，下一次调用超过 500 ms 会先收到 `starting` 再收到
  结果，这个 `starting` 也不一定是进程在重启。
- **补发靠 `ready()` 触发：先订阅，再调 `ready()`，两步都不能少。** 宿主只在应答 `ready()` 之后，把本插件每个
  Worker 最近一次推出的状态再发一遍：同样是 `worker.lifecycle_changed`，载荷相同，只发给这个界面。
  **不调 `ready()` 的界面永远收不到补发**：只订阅、不握手，面板重开时已经是 `quarantined` 的 Worker 就一直没有
  事件。没人接的事件 SDK 不保留，订阅写在 `ready()` 之后就可能错过这一条，而状态不再变化时不会有下一条。
  每成功调一次 `ready()` 补一次（页面重新加载后再调也会补），预览里不补。
- **没有事件、或补到 `installed_disabled`，都按「未启动」显示并照常允许操作。** 应用启动或切换账号之后
  还没启动过的 Worker 没有可补的状态，不会来事件；插件停用后又启用、Worker 还没再被调用时，补到的是
  `installed_disabled`（停用会清掉之前的隔离，`quarantined` 不会再补出来）。两种情况下一次调用都会把
  Worker 拉起来，不要当成故障。界面仍然没有按 Worker 查运行状态的方法（`worker.status` 查的是某一次
  调用）；界面自己这次 `worker.invoke` 成功还是失败，可以和事件一起用来更新提示。
- **有两种情况不推**：调 Global Service（`worker.invoke` 带 `service_id`）；覆盖安装时宿主停掉旧进程。
- **这里的 `state` 和 `worker.status` 返回的 `state` 是两套取值**（后者见第 3 节），不要共用一段判断。

```javascript
async function initialize() {
  const api = window.stabledgePlugin;
  // 先订阅，再 ready()：补发由 ready() 触发，不调就没有；订阅写在它后面可能接不到。
  // showWorkerState 是插件自己的函数；没收到过事件的 Worker 按「未启动」画。
  api.events.on("worker.lifecycle_changed", ({ worker_id, state, error_code }) => {
    showWorkerState(worker_id, state, error_code);
  });
  const context = await api.ready();
  render(context);
}
```

这个事件只报运行状态，不带业务内容。Worker 能主动发给界面的只有下面的进度；结果只在调用返回时给出，
要中间结果就由界面再调一次 Worker 去问。

`worker.progress` 是 Worker 处理本界面发起的一次调用时报的进度（Worker 一侧怎么报见 `worker-security.md`
「报进度」）。不用申请权限。载荷：

| 字段 | 含义 |
| --- | --- |
| `request_id` | 这次调用的 id，就是 `worker.invokeCancelable` 返回的那个 |
| `worker_id` | 被调用的 Worker |
| `progress` | 0 到 1 的数 |
| `message` | Worker 附的一句说明，最长 1024 个字符；没有时是 `null` |

```javascript
const api = window.stabledgePlugin;
let activeRequestId = null;

// showProgress 是插件自己的函数。按 request_id 过滤：只认当前这次调用的进度。
api.events.on("worker.progress", ({ request_id, progress, message }) => {
  if (request_id !== activeRequestId) return;
  showProgress(Math.round(progress * 100), message ?? "");
});

async function extract(blob_id) {
  const call = api.worker.invokeCancelable({ worker_id: "main" }, "document.extract", { blob_id });
  activeRequestId = call.request_id;
  try {
    const { output } = await call.result;
    showProgress(100, ""); // 最后一条进度不保证送到，返回时自己置为完成
    return output;
  } finally {
    activeRequestId = null;
  }
}
```

- **用 `worker.invokeCancelable` 发起。** 它在调用开始前就给出 `request_id`。`worker.invoke` 发起的调用也会收到
  进度事件，但 `request_id` 要等调用返回才知道，没法在过程中按它过滤。
- **只发给发起这次调用的那一个界面实例**，同插件的其他界面收不到；界面关掉后不补发。
- **每次调用每 100 ms 最多收到一条**，多出的被宿主丢弃，最后一条不保证送到。不要拿「收到 1」当作完成的信号，
  完成与失败以 `result` 为准。
- Agent、定时任务、事件通道发起的调用不产生这个事件；调 Global Service（带 `service_id`）时服务进程报的进度
  这一版不转发。
- **已知限制，未验证**：创作模式预览里、带 `entrypoint` 的顶栏项自己的界面里能不能收到这个事件，这一版没有实机验证过，
  不要依赖；进度显示在装上插件后的面板、整页或插件窗口里做和测。
- 进度不延长调用的超时，也不改变 `worker.cancel` 的行为。

没有出现在当前 SDK/registry 的方法不可使用。尤其不存在 `storage.blob.get/text`、
`storage.getBlob`、持久目录 API、任意 shell、任意 Tauri command 或直接 Agent 对象。

## 3. Worker 调用

```javascript
const result = await stabledgePlugin.worker.invoke(
  { worker_id: "main" },
  "document.extract",
  { blob_id }
);
```

返回值是 `{ request_id, output, duration_ms, service_id }`，**业务结果在 `result.output` 里**，不是
`result` 本身：

```javascript
const { output } = await stabledgePlugin.worker.invoke({ worker_id: "main" }, "text.stats", { text });
render(output.words);
```

对应到 Worker 一侧：Worker 收到的 `worker.invoke` 的 `params` 是 `{ operation, input, context }`，应答的
`result` 必须是 `{ "output": <业务结果> }`。`result` 里没有 `output` 键时，Host 以
`PLUGIN_WORKER_INVALID_RESPONSE` 判这次调用失败。完整的手写 Worker 见 `walkthrough.md` 第 5 节。

示例里的 `{ blob_id }` 是界面用 `storage.blob.put` 存的 Blob 的 id。Worker 可以用
`host.blob.read` 分块读取同插件界面存的 Blob，前提是这个 Worker 自己在 `requested_permissions`
里按 Worker id 声明了 `storage.blob`、并由用户在 Worker 授权页授予（安装时不会自动授给 Worker）；
细则与读不到的情况见 `worker-security.md`「Host Broker 调用」。不想给 Worker 申请 `storage.blob` 时，
按下文 3.3 分块传输。

Worker 要在多次调用之间记住少量状态（同步游标、令牌过期时间等），宿主提供按 Worker 隔离的私有 KV：
`host.kv.get` / `set` / `delete` / `list`，前提是这个 Worker 按 Worker id 声明并获授 `storage.kv`。它和界面的
`storage.get/set` 互相读不到，两边要共用的数据仍经 `worker.invoke` 的 `input` / `output` 传；方法表与上限见
`worker-security.md`「Worker 私有 KV」。

Agent 带界面绑定调 Worker 时，Worker 可以用 `host.agent.context.get`（参数 `{}`）直接读绑定界面最新发布的
快照，前提是这个 Worker 按 Worker id 声明并获授 `agent.context`；其他来源的调用拿不到。返回结构与错误码见
`worker-security.md`「读 Agent 绑定的界面快照」。

可取消调用：

```javascript
const invocation = stabledgePlugin.worker.invokeCancelable(
  { worker_id: "main" },
  "document.extract",
  { blob_id },
  { timeout_ms: 30_000 }
);
// 返回值只有两个字段：request_id 与 result（Promise）。没有 .cancel() 方法——
// 取消要拿 request_id 调 worker.cancel，查这次调用的状态调 worker.status；进度订阅 worker.progress（2.1）。
const { request_id } = invocation;
cancelButton.onclick = () => stabledgePlugin.worker.cancel(request_id);
try {
  const result = await invocation.result;
} catch (error) {
  // 取消成功时 result 以 error.code === "PLUGIN_WORKER_CANCELLED" 拒绝；
  // 其余稳定码（PLUGIN_WORKER_TIMEOUT / UNRESPONSIVE / QUARANTINED …）同样在 error.code 上，
  // error.message 是 "CODE[:detail]" 全文。不要从 message 里正则抠码。
  if (error.code !== "PLUGIN_WORKER_CANCELLED") throw error;
}
```

`worker.status(request_id)` 返回 `{ request_id, state, error? }`，`state` 取值：
`queued`（bridge 已接收、宿主尚未登记——紧跟 invoke 的查询会短暂落在这里）、`running`、
`succeeded`、`failed`、`cancelled`、`unknown`（request_id 不属于本 Surface 的任何调用）。
Host 的 cancel 是**终止进程**，不是协作取消：`worker.cancel` 返回 `{ cancelled: true }`
表示调用已中止且 Worker 进程被回收，下一次 invoke 会重新拉起（不计崩溃预算）。

Bridge 自身也有 deadline，到期以 `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT` 拒绝：`worker.invoke` 为
`timeout_ms`（夹到 100 ms～120 s）+ 5 s 余量，没传 `timeout_ms` 时为 30 s + 5 s；`runtime.*`
operation 为 15 分钟；`agent.lite.send` 和 `agent.trigger` 为 100 s；其他 Bridge 方法为 30 s。它与 `PLUGIN_WORKER_TIMEOUT`（Host 等 Worker
应答）是两层不同的超时；bridge 这一层比 Host 多留 5 s 余量，传了 `timeout_ms` 就不会先撞到它。

宿主注入的 SDK 对**所有** Bridge 请求另有一层兜底计时，时限是上面的宿主 deadline 再加 5 s
（例如没传 `timeout_ms` 的 `worker.invoke` 为 40 s，普通方法为 35 s）：宿主始终没有应答时，
Promise 以 `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT`（message 为 `Bridge request timed out: the host never
answered`）拒绝，之后迟到的应答被忽略；请求发不出去（`postMessage` 同步抛错）时立即以
`PLUGIN_WORKSPACE_INVALID_REQUEST` 拒绝，message 以 `Bridge request could not be sent:` 开头。
宿主对身份合法但格式不对的请求（无法序列化、`method` 不是 3～80 字符的字符串、`params` 不是对象）
也回 `PLUGIN_WORKSPACE_INVALID_REQUEST`。

宿主处理请求时自己出了没有错误码的内部异常，同样回 `PLUGIN_WORKSPACE_INVALID_REQUEST`，真实原因只在
`error.message` 里，这时不是插件的参数有问题。宿主日志里会同时记一行
`[plugin-bridge] uncoded host error reported as INVALID_REQUEST`，带着同一段 message。

`worker.invoke(target, operation, input, options)` 的 `target` 可以直接写字符串（当作 `worker_id`），也可以写
`{ worker_id }` 或 `{ service_id }`；没给 `worker_id` 时用这个界面在清单里声明的 `worker`。`input` 不传是 `null`。
`invokeCancelable` 返回 `{ request_id, result }`，`request_id` 由 SDK 生成，拿它调 `worker.status(request_id)` 和
`worker.cancel(request_id)`。

operation 必须逐字出现在 Worker 初始化握手的 `methods` 业务清单中。`worker.initialize`、
`worker.health`、`worker.invoke`、`worker.shutdown` 是协议生命周期 RPC，不得当作业务
operation 宣告。

### 3.1 调用选项 `options`

`worker.invoke(target, operation, input, options)` 与 `worker.invokeCancelable(...)` 的第 4 个
参数 `options` 有两个字段：

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `timeout_ms` | 数值 | 业务超时，宿主夹到 100 ms～120 000 ms |
| `policy` | `"sandbox"` / `"trusted"` / `"unrestricted"` | 本次调用请求的运行档位 |

`policy` 规则（本节讲界面 SDK 路径；Agent 经 `plugin_worker` 工具调用时的缺省行为不同，见
`worker-security.md`「三档策略 › `unrestricted`」）：

- manifest 声明 `isolation: "dev_unrestricted"`（本电脑模式）的 Worker 只能以 `unrestricted`
  档调用。直接调插件自己的 Worker（目标为 `{ worker_id }`、不带 `service_id`）且界面不传 `policy`
  时，宿主自动按 `unrestricted` 请求；显式传 `{ policy: "unrestricted" }` 效果相同。带 `service_id` 的调用走
  Global Worker Service，不比对调用方 Worker 的 `isolation`，缺省按 `sandbox` 请求，不需要也不要传 `policy`：
  档位只由服务自己 manifest 的 `execution_policy` 决定（缺省 sandbox），传了高于声明的档位得到
  `PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED`；服务声明 `unrestricted` 时用户须为「本插件这个 Worker + 该服务」
  单独授权，否则 `PLUGIN_SERVICE_POLICY_NOT_GRANTED`。
  授权入口在「能力中心 › 插件」这个插件的详情里「本电脑模式服务」一栏；重装、升级插件后授权被清掉，要重新授，
  交付说明里要把这一步写给用户；
- 不传时其余 Worker 一律按 `sandbox` 调用。界面路径不推导 `trusted`：申请了
  `execution_policy: "trusted"` 的 Worker 要以 trusted 档运行，必须显式传 `policy: "trusted"`；
- 显式传的值宿主原样使用。宿主先校验授权、再比对 `isolation`：请求一个用户没授予（或按声明根本
  不可授予）的放宽档，例如对普通 Worker 传 `unrestricted`，先得到 `PLUGIN_WORKER_POLICY_DENIED`；
  对本电脑模式 Worker 以 `sandbox` 请求（显式传或被按 `sandbox` 缺省）得到
  `PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH`；
- `policy` 只是「请求」，授权由宿主每次调用实时校验：用户没授予对应档位时返回
  `PLUGIN_WORKER_POLICY_DENIED`，这时才应提示用户去插件详情授予。

错误串的形式：宿主在 `PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH` 后附 `:明细`（写明 Worker 声明的
`isolation` 和本次请求的档位，例如 `worker isolation "dev_unrestricted" requires policy
"unrestricted", got "sandbox"`）。`worker.invoke` 拒绝时 `error.code` 是不带明细的稳定码、
`error.message` 是全文；`worker.status` 返回的 `error.code` 可能就是带明细的全文。判断时用
`error.code`，或按前缀（`startsWith("PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH")`）匹配，不要拿整串
做相等比较。

档位含义与授予条件见 `worker-security.md`「三档策略」。

### 3.2 调用本电脑模式 Worker

```javascript
// manifest 中该 Worker 声明了 "isolation": "dev_unrestricted"
const desktop = { worker_id: "desktop" };
const shot = await stabledgePlugin.worker.invoke(desktop, "screen.capture", {}, {
  policy: "unrestricted"
});
const job = stabledgePlugin.worker.invokeCancelable(desktop, "screen.capture", {}, {
  policy: "unrestricted",
  timeout_ms: 60_000
});
```

两个档位错误码含义不同，必须分开处理：

```javascript
try {
  await stabledgePlugin.worker.invoke(desktop, "screen.capture", {}, { policy: "unrestricted" });
} catch (error) {
  if (error.code === "PLUGIN_WORKER_POLICY_DENIED") {
    showGrantHint(); // 用户还没授予本电脑模式：引导到插件详情授予
  } else if (error.code === "PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH") {
    reportBug(error); // 调用代码传错了 policy：插件 bug，不要提示用户去授权
  } else {
    throw error;
  }
}
```

`PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH` 与用户是否授权无关，重新授权、停用再启用都没用，
只能改调用代码。

### 3.3 请求体积上限

- 界面发往宿主的**单条 Bridge 请求**（整个信封 JSON）上限 1 MiB；只有 `services.invoke` /
  `net.fetch` 走的 `host.service.invoke` 是 48 MiB。超限时宿主返回
  `PLUGIN_WORKSPACE_PAYLOAD_TOO_LARGE`。
- 体积按整个信封 `JSON.stringify(...)` 之后的字符串长度算（JS 字符串长度，一个汉字算 1），不是 UTF-8 字节数。
- 手写 `postMessage`（不推荐）时：`request_id` 必须是 8–128 个字符的字符串，否则这条消息被直接丢弃、没有任何应答；
  同一个界面实例里重复使用 `request_id` 回 `PLUGIN_WORKSPACE_INVALID_REQUEST`（message `Duplicate request id`）。
  用 SDK 就不会遇到这两种。
- 这条上限只针对「界面 → 宿主」的请求；Worker 的应答受 Worker 单帧 32 MiB 限制（见
  `worker-security.md`「Worker 退出与错误码」）。
- 最常见的踩法是把图片转成 base64 塞进 `worker.invoke` 的 `input`：base64 会膨胀约 4/3，原始
  数据超过约 700 KiB 就会超限。发送前可用 `JSON.stringify(input).length` 估算。
- 可以「界面存 Blob、只把 `blob_id` 交给 Worker 去读」：界面 `storage.blob.put` 后把
  `blob_id` 放进 `input`，Worker 用 `host.blob.read` 分块读。前提是该 Worker 声明并获授
  `storage.blob`（见第 3 节开头），否则得到 `PLUGIN_WORKER_PERMISSION_DENIED`。
- 分块做法：把数据切成每块原始字节 ≤ 512 KiB，分多次 `worker.invoke` 传给 Worker（带传输 id、
  序号、是否最后一块），由 Worker 拼接。Bridge 限流是每个 Surface 每秒 60 个请求，逐块 `await`
  串行发送，不要 `Promise.all` 并发。
- 能让 Worker 自己产生数据（例如截屏由 Worker 完成后直接落盘或返回）就不要让界面回传大对象。

```javascript
const CHUNK_BYTES = 512 * 1024; // 原始字节；base64 后约 683 KiB，给信封留余量
async function sendBytes(bytes, transferId) {
  for (let offset = 0, seq = 0; offset < bytes.length; offset += CHUNK_BYTES, seq += 1) {
    await stabledgePlugin.worker.invoke({ worker_id: "main" }, "upload.chunk", {
      transfer_id: transferId,
      seq,
      last: offset + CHUNK_BYTES >= bytes.length,
      data: toBase64(bytes.subarray(offset, offset + CHUNK_BYTES)) // 插件自己的编码函数
    });
  }
}
```

`upload.chunk` 是插件自定的 operation，同样要出现在 Worker 握手的 `methods` 里。

## 4. Host Services

```javascript
const sample = await stabledgePlugin.services.invoke(
  "host.system_metrics",
  "sample",
  {}
);
```

只有 Host 注册服务、Manifest 以 `worker: "host"` 请求对应权限且用户已实际授权时才可调用。
不要把 `services.invoke` 当通用 RPC、任意 command 或绕过 Worker 的后门。

## 5. 网络响应类型

```javascript
const response = await stabledgePlugin.net.fetch(url, {
  method: "POST",
  body: base64Body,
  body_encoding: "base64",
  response_type: "json",
  timeout_ms: 15_000
});
```

`response_type`：

- `text`：返回 `{ body_type: "text", body }`；
- `json`：Host 解析 JSON，返回 `{ body_type: "json", body }`；
- `base64`：小型二进制响应；
- `blob`：返回插件私有 `blob` 引用，要求活动 Workspace 和 `storage.blob`。

`body_encoding`：省略或 `utf8` 把 `body` 当 UTF-8 发出；`base64` / `binary_base64` 先解码再按字节发送（图片/multipart）。解码后上限 32 MiB。

响应对象含 `status`、`headers` 与上述 `body_type` / `body`。Host 不提供浏览器式 Cookie
共享，不得把长期凭据塞入 URL、KV、snapshot 或日志。

## 6. UI API

```javascript
await stabledgePlugin.ui.setTitle("结果");
await stabledgePlugin.ui.setDirty(true);
await stabledgePlugin.ui.requestPlacement("replace_editor");
await stabledgePlugin.ui.openExternal("https://example.com");
```

`ui.setTitle` 超过 80 个字符时只取前 80 个，不报错。独立窗口和整页里 `ui.setDirty` 调了不报错但没有效果，
`ui.requestPlacement` 返回 `PLUGIN_WORKSPACE_INVALID_REQUEST`（message 为 `method is unavailable in a plugin window`
或 `… in a plugin page`）；`context.publish`、`events.emit` 在这两种界面里返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。

外链需要真实用户激活和 `ui.open_external` grant。截图 Provider 通过
`ui.capture.register(id, provider)` 注册；Agent 调用与安全边界见 `agent-interactions.md`。

**用户激活由宿主核实**：`ui.openExternal`、`window.open`、`window.focus`、`agent.lite.reveal`、`chat.insertChip`，
以及用户拖动窗口后 30 秒内的 `window.setPosition`，都要求用户刚刚点击或按键。宿主页面通过浏览器读取这次请求发出时
插件页面是否处于用户激活状态；SDK 请求里的 `user_activated` 只是插件自报，宿主不采信。

- 这些操作必须经 `window.stabledgePlugin` 调用。绕过 SDK、自己给宿主发消息的请求按「没有用户
  激活」拒绝：`ui.openExternal` 返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`，窗口操作、
  `agent.lite.reveal` 和 `chat.insertChip` 返回 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`。
- 浏览器的激活状态只保留约 5 秒。点击处理函数里先 `await` 慢操作（超过约 5 秒）再调用这些方法
  会因激活过期而失败；要在处理函数里尽早调用，慢操作放到调用之后。
- `ui.openExternal` 另有频率上限：每个 UI 实例 10 秒内最多打开 5 次，超出返回
  `PLUGIN_WORKSPACE_RATE_LIMITED`（可重试：稍后再试，不要紧密循环重试）。

### 6.1 独立窗口与信息条

```javascript
const win = stabledgePlugin.window;
if (win) {
  openButton.onclick = async () => {
    const { window_handle } = await win.open("board"); // 必须在用户手势内
  };
}
// 窗口内：
const caps = await stabledgePlugin.window.capabilities();
await stabledgePlugin.window.setLayout("card");          // 返回 { size }
await stabledgePlugin.window.setTitle("第 3 页");         // 只改「插件名 · 」之后的部分
const off = stabledgePlugin.window.on("closed", ({ window_id, reason }) => {});
await stabledgePlugin.profile?.setStatus("timer_status", "剩余 5 分钟"); // ≤ 48 字
```

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `window.open(windowId)` | `contributions.windows[].id`；需用户激活（见第 6 节） | `{ window_handle }` |
| `window.close(handle?)` | 省略时关闭当前窗口 | `null` |
| `window.focus(handle)` | 不透明句柄；需用户激活 | `null` |
| `window.setTitle(title)` | 1–80 字纯文本 | `null` |
| `window.setLayout(layoutId)` | 本窗口 `layouts[].id` | `{ size: { width, height } }` |
| `window.startDragging()` | 在 `pointerdown` 内调用 | `null` |
| `window.capabilities()` | — | `{ platform, chrome, transparent, always_on_top, taskbar, rounded_corners, layouts, position }`；`layouts` 是布局 id 字符串数组（如 `["pet", "menu"]`），不含尺寸和锚点；`platform` 是操作系统名，常见为 `"windows"`、`"macos"`，也可能是其他值 |
| `window.displays()` | 需 `ui.window.position` | `[{ index, width, height, primary }]` |
| `window.setPosition({ x, y, display })` | 需 `ui.window.position`；工作区内逻辑像素 + `displays()` 序号；用户拖动窗口后 30 秒内需用户激活 | `null` |
| `window.on(name, listener)` | `opened` / `closed` / `focus_changed` | 取消订阅函数 |
| `profile.setStatus(itemId, text)` | `profile_items[].id`，空串清除；面板、整页、顶栏、编辑器标签、独立窗口、悬浮窗里都能调用（窗口里由宿主转主窗口）；同一项两次写入至少间隔 500 ms | `{}` |
| `surface.postMessage(target, data, { window_handle }?)` | `all` / `workspace` / `window` / `page` / `topbar` / `editor`；JSON ≤ 64 KiB | `{}` |
| `surface.onMessage(listener)` | `listener({ from: { surface_kind, window_handle? }, data })` | 取消订阅函数 |

拖拽区属性 `data-se-drag-region` / `data-se-no-drag`、事件载荷、调用会返回的 11 个 `PLUGIN_WINDOW_*` 错误码与
完整示例见 `windows-surfaces.md`。窗口和整页里只放开 `agent.lite.*`、`agent.trigger` 和 `account.*`
（见第 10 节和 `windows-surfaces.md` 13.5），编辑器内不提供 `agent.*`。`surface.*` 是同插件
surface 之间的窗口间通信（不跨插件、不回给自己、目标不在时静默丢弃），规则和示例见
`windows-surfaces.md` 13.3。

插件自定窗口坐标的限制与示例见 `windows-surfaces.md` 13.2（授予后窗口常驻位置角标）。无边框小窗的
自绘右键菜单与 `setLayout` 已知限制见 `windows-surfaces.md` 11.1 / 11.2。编辑器（`editor.readDocument`、
`saveDocument`、`onSaveRequested`）见 `windows-surfaces.md` 第 7 节；https 网页窗口见第 14 节。

## 7. 错误处理

- `requested_permissions` 是申请上限，`ready().granted_permissions` 才是当前 Surface 的实际能力提示；
- 客户端前置检查只改善 UX，Host 每次调用仍做最终校验；
- 权限撤销、插件禁用、升级、session 过期后旧调用和旧 Blob `src` 必须失败；
- 按稳定 `error.code` 分支，不匹配人类可读 message；
- 给用户看或写日志时把 `error.message` 一起带上，不要只显示 `error.code`。同一个码可能对应多种原因，
  例如 `PLUGIN_WORKSPACE_INVALID_REQUEST` 既可能是参数不对，也可能是宿主内部异常（见第 3 节），只看码分不出来；
- 非 retryable 的权限、schema、scope 和输入错误不得重试；
- 任何调用失败都保留旧状态，不发布虚假 snapshot 或成功提示；
- **每个 Promise 都要自己 `catch`。** SDK 监听了页面的 `error` 和 `unhandledrejection`，有没接住的异常就报给宿主。
  独立窗口、整页和编辑器标签收到后会拆掉插件页面、换成宿主的崩溃提示，不自动重新加载；侧栏面板和顶栏只记日志、
  页面保留。也就是说，窗口或整页里一个没 `catch` 的调用失败，就会让整个界面变成崩溃提示。

## 8. 调试

StablEdge 之外没有可供插件使用的 Mock 宿主。在 StablEdge 里可以先用创作模式的「启动预览」试跑当前工程，
但预览只支持部分能力，规则见 `delivery-troubleshooting.md`「创作模式预览」；交付前仍要用 `plugin_pack`
打包、安装到 StablEdge 中再验一遍。自己写的浏览器桩只能验证界面逻辑，权限、scope、会话、CSP、Blob MIME、
窗口能力和配额的结论只能以真实 Host 的运行结果为准。

## 9. iframe 内不可用的浏览器能力

插件界面跑在 `sandbox="allow-scripts"`（面板、窗口、整页、编辑器另有 `allow-downloads`）的
opaque-origin iframe 里，没有 `allow-same-origin`。iframe 上的 `allow=` 权限委托只有一项：宿主
给工作区、窗口、整页、编辑器四类界面的 iframe 带 `allow="clipboard-write"`；顶栏和个人信息条不委托
任何能力；任何界面都不委托 `clipboard-read` 和 `display-capture`。因此：

- **写剪贴板**：在上述四类界面里可以直接调 `navigator.clipboard.writeText()` / `write()`，但要在
  用户手势（例如点击「复制」按钮的处理函数）里调用——这是浏览器对剪贴板写入的要求，手势之外的调用
  可能被拒绝（`NotAllowedError`）。所以写入一定要 `await`
  并捕获异常，失败时在界面上提示用户（例如「复制失败，请手动选择文本复制」），不要静默吞掉。顶栏和
  个人信息条不能写剪贴板；
- **读剪贴板**：`navigator.clipboard.read()` / `readText()` 在任何界面都以 `NotAllowedError` 拒绝；
- `navigator.mediaDevices.getDisplayMedia()` 以 `NotAllowedError` 拒绝；
- 这些 API 对象本身存在，`typeof` 检测会通过，**不能用是否存在来判断可用**。

读剪贴板和截屏不要设计成主路径，也不要当「兜底」。替代做法：

- 读入图片 / 文本：监听用户主动粘贴触发的 `paste` 事件（读 `event.clipboardData`）、拖放，或
  `files.openFile`；
- 写出文件：`files.exportBlob`；
- 确实需要读系统剪贴板、在无用户手势时写剪贴板或截屏时，只能由本电脑模式 Worker 完成，并按
  第 3.1、3.2 节显式传 `{ policy: "unrestricted" }` 调用。

同样因为是 opaque origin，iframe 里的 `fetch` / `XHR` 一律是跨源请求（`Origin: null`），受 CSP
`connect-src 'self'` 约束：只能读插件资产端口上的资源（如 Blob `src`，响应带
`Access-Control-Allow-Origin: *`），其他地址都会被拦下。联网走 Bridge `net.fetch`（第 5 节）或
Worker 的 `host.net.fetch`；`localStorage`、cookie 这类依赖同源的存储同样不可用，改用 `storage.kv`（需申请该权限）。

## 10. Agent Lite 与账号接口

`stabledgePlugin.agent.lite` 让插件以用户名义发起 Agent Lite 对话；`stabledgePlugin.account` 读用户
本月的额度和用量。行为规则和使用建议见 `agent-interactions.md` 第 9 节，各界面能不能用见
`windows-surfaces.md` 13.5。

### 10.1 权限

两个对象在所有界面都挂载，能不能用看权限和所在界面：没获授对应权限，或在不支持的界面里调用，都以
`PLUGIN_WORKSPACE_PERMISSION_DENIED` 拒绝。要不要显示相关入口，看 `ready().granted_permissions` 里有没有
下表的权限，不要看对象在不在。

| 权限 | 管的方法和事件 |
| --- | --- |
| `agent.lite` | 全部 `agent.lite.*` 方法与 `agent.lite.run` 事件 |
| `account.balance` | `account.balance.get()` |
| `account.usage.models` | `account.usage.byModel()` |
| `account.usage` | `account.usage.get()` |

- 持有三项账号权限中任意一项，就能收到 `account.changed` 事件。
- 四项都写 `worker: "host"`，按 workspace 授给界面，后台 Worker 拿不到（写法见 `manifest.md`
  「requested_permissions」）。只申请实际要用的那几项。
- 未授予、或在不支持的界面里调用时返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。

### 10.2 方法

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `agent.lite.send(options)` | 见 10.3；也可直接传字符串，等于只传 `message` | `{ run_id, thread_id, queued }` |
| `agent.lite.stop(threadId)` | 对话 id；只能停本插件在这条对话里发起、正在跑或排队中的那一轮，用户自己发起的停不了 | `{ stopped }`（布尔值）；`false` 表示这条对话上没有这样的一轮（包括那一轮已经结束），不是出错 |
| `agent.lite.threads.list()` | — | `{ threads: [{ thread_id, title, project_id, updated_at, running }] }`，只列本插件建的对话 |
| `agent.lite.threads.get(threadId, options?)` | `options.limit`：1–200，默认 50；`options.before`：上一页最早一条消息的 `id`，取更早的一页 | `{ messages: [{ id, role, text, created_at }], has_more }` |
| `agent.lite.models.list()` | — | `{ models: [{ model_key, name, is_default }] }`，只列用户有权用的模型 |
| `agent.lite.projects.list()` | — | `{ projects: [{ project_id, name }] }`；全局不单列 |
| `agent.lite.reveal(threadId)` | 对话 id；必须在用户点击等手势内经 SDK 调用 | `{}`：主窗口切到这条对话并带到前台 |
| `account.balance.get()` | — | 见 10.6 |
| `account.usage.byModel()` | — | 见 10.6 |
| `account.usage.get()` | — | 见 10.6 |

- `thread_id`、`project_id`、`model_key`、`run_id` 都是 1–128 字的字符串；`updated_at`、`created_at`
  是毫秒时间戳；全局对话的 `project_id` 为 `null`。
- `agent.lite.threads.get` 只能读本插件建的对话，读别的对话返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`；
  对话已被用户删掉时返回 `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND`。`messages` 按时间从旧到新排，`role`
  只有 `user`、`assistant`，只给文本，不给工具参数和结果。
- `agent.lite.reveal` 不限于本插件建的对话；对话不存在时返回 `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND`，
  不在用户手势内时返回 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`（规则同第 6 节）。

### 10.3 `agent.lite.send` 的参数

| 字段 | 说明 |
| --- | --- |
| `message` | 必填，去掉首尾空白后至少 1 字（发出去的也是去掉空白后的文字）。不设字数上限，但整条 Bridge 请求受 1 MiB 上限约束（见 3.3） |
| `thread` | 可省略，省略等于 `{ kind: "current" }`，三种取值见下 |
| `model_key` | 可省略；只能取 `agent.lite.models.list()` 返回的模型，否则 `PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED`。只管这一轮，不改对话本身用的模型 |
| `summon` | 可省略；`{ skills?, capabilities? }`，各最多 16 项。`skills` 是 Skill 名（每项 ≤ 128 字）；`capabilities` 每项是 `{ kind, target }`，`kind` 取 `plugin` / `mcp_server` / `mcp_tool` / `cli`，`target` ≤ 256 字 |
| `capture_provider_id` | 可省略；同 `agent.trigger`：SDK 先在本地截图再上传，需要 `agent.capture`。只能在侧栏面板里用，独立窗口、悬浮窗和整页里会被宿主拒绝：`PLUGIN_WORKSPACE_PERMISSION_DENIED`，message 是 `agent.capture is unavailable in this surface` |

`thread` 的三种取值：

- `{ kind: "new", project_id?, title? }`：新建对话，只开标签，不切走用户正在看的对话。`project_id`
  取自 `agent.lite.projects.list()`，不存在时 `PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND`，省略则落在全局；
  `title` ≤ 80 字。新对话记为「本插件建的对话」。
- `{ kind: "current" }`：侧栏面板里是面板锚定的对话，整页和窗口里是主窗口当前活动的对话；没有（或者那是一条
  子代理的执行线）就新建一条，新对话落在输入框当前选中的项目里，不一定是全局。侧栏面板锚在一条还没发过消息的
  新对话上时，这次发送会把它变成真实对话（和用户自己在新对话里发第一条消息一样）。
- `{ kind: "id", thread_id }`：指定对话，不存在时 `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND`；指向子代理执行线也是这个码。

宿主先定目标对话、再校验模型、最后才真正新建对话，所以模型被拒时不会留下一条空对话。`title` 会去掉首尾空白，去完
为空就不设标题。

返回值：

- `queued: false`：宿主已受理这一轮（用户消息已写入对话、回复流已建立）后才返回。
- `queued: true`：目标对话正在跑，这条已排队，前一轮结束后自动发出，之后的结果走 `agent.lite.run` 事件。
- 被拒时 Promise 以错误码拒绝，不会返回假成功；错误码见 10.7。
- `agent.lite.send` 和 `agent.trigger` 要等宿主受理后才返回，最长可能等约 90 秒。等待期间界面显示
  「发送中」，不要自己设更短的超时后重发：前一次其实可能已经受理，重发会多发一轮。

### 10.4 事件 `agent.lite.run`

用 `stabledgePlugin.events.on("agent.lite.run", listener)` 订阅。公共字段 `{ run_id, thread_id, phase }`：

| `phase` | 额外字段 | 含义 |
| --- | --- | --- |
| `queued` | — | 已排队 |
| `started` | — | 已受理，开始跑 |
| `delta` | `text` | 上次以来新增的主回复文本（宿主每 100 ms 合并推送一次），不含思考过程和子代理的输出 |
| `tool` | `tool_name`、`status`（`started` / `finished` / `failed`） | 主对话的工具调用；不给参数和结果 |
| `waiting` | `reason`（`approval` / `question`） | 在等用户审批或回答；不给内容，插件不能批、不能答 |
| `completed` | `text`、`usage?: { total_tokens }` | 终态：本轮完整回复文本 |
| `failed` | `code`、`message` | 终态：出错；`code` 固定是 `PLUGIN_WORKSPACE_REQUEST_FAILED`，`message` 是固定的英文说明 |
| `stopped` | — | 终态：用户或插件停止，或用户撤回了这一轮 |
| `rejected` | `code`、`message` | 终态：排队后发出时被拒，`code` 见 10.7 |

- 事件归 `agent.lite` 权限管：只持有 `agent.trigger`、没有 `agent.lite` 的界面收不到它（`agent.trigger` 的返回
  值不受影响）。
- 事件只发给发起这一轮的那个界面实例；界面关了就收不到，重新打开后用 `agent.lite.threads.get`
  读结果。
- 每一轮恰好收到一个终态事件（`completed`、`failed`、`stopped`、`rejected` 之一）。
- `delta` 只供实时显示；模型撤回已输出的文本时不会补发更正，最终结果以 `completed.text` 为准。
- `completed.usage.total_tokens` 是这一轮主对话的模型调用合计（含看图等辅助调用），不含子代理的
  用量；宿主一帧用量都没收到时不带 `usage`。它只供粗略展示，账单以 `account.usage.*` 为准。
- `failed` 不带上游错误原文和后端错误码；`failed`、`rejected` 只有 `code` 和 `message` 两个字段。

最小示例（事件可能先于 `send` 的返回到达，所以按 `run_id` 现建状态）：

```javascript
const api = window.stabledgePlugin;
const runs = new Map(); // run_id → { thread_id, preview, text, error, done }
const runOf = (id) => runs.get(id) ?? runs.set(id, { preview: "", done: false }).get(id);

api.events.on("agent.lite.run", (event) => {
  const run = runOf(event.run_id);
  run.thread_id = event.thread_id;
  if (event.phase === "delta") run.preview += event.text;            // 只用于实时显示
  if (event.phase === "completed") run.text = event.text;            // 以它为准
  if (event.phase === "failed" || event.phase === "rejected") {
    run.error = { code: event.code, message: event.message };
  }
  if (["completed", "failed", "stopped", "rejected"].includes(event.phase)) run.done = true;
  else run.phase = event.phase;                                      // queued / started / tool / waiting
  render(run);
});

async function ask(question) {
  const lite = api.agent.lite;
  try {
    const { run_id, thread_id, queued } = await lite.send({
      message: question,
      thread: { kind: "new", title: "周报助手" }
    });
    Object.assign(runOf(run_id), { thread_id, queued });
  } catch (error) {
    showError(error.code);                                           // 被拒是抛错，不是假成功
  }
}
```

### 10.5 事件 `account.changed`

载荷是空对象 `{}`。额度数据确实变了才推送，短时间内的多次变化合并成一次；收到后插件自己再调
`account.*` 方法取最新值。具体是：第一次变化后等 500 ms，到点时把三个账号接口此刻会返回的内容和上次推送时比，不同才推
（变过又变回去就不推）；登出、切换账号、第一次拿到数据这类 `ok` 和 `unavailable` 之间的变化一定会推。只推给还开着、
并且持有至少一项 `account.*` 权限的界面。`account.*` 方法只读宿主手里现成的数据，不会触发刷新，插件也没有强制刷新的
方法：要跟进变化就订阅这个事件，不要轮询。

### 10.6 账号接口的返回值

| 方法 | 返回 |
| --- | --- |
| `account.balance.get()` | `{ status, period, unit, unlimited, budget, used, remaining, block_reason }` |
| `account.usage.byModel()` | `{ status, period, unit, items: [{ model_key, model_name, amount, total_tokens }] }`，本月按模型列出的用量 |
| `account.usage.get()` | `{ status, period, unit, used, total_tokens }`，本月总用量；`total_tokens` 是分模型明细的合计 |

- `status` 取 `ok` 或 `unavailable`。`unavailable` 出现在：没有当前账号（未登录、没有企业），手里还
  没有这个账号的额度快照，或快照的月份不合法。后台正在刷新、或上一次刷新失败，但手里还有本账号
  上一份快照时，照常返回 `ok` 和快照里的数。
- `unavailable` 时其余字段全是 `null`：必须先判 `status` 再读其他字段，界面上显示为「暂无数据」，
  不要当成 0。
- `period` 形如 `2026-11`（当月）；`unit` 固定是 `CNY`。
- 金额（`budget`、`used`、`remaining`、`amount`）是十进制字符串，保留后端精度。原样显示，或用十进制
  库计算；不要转成浮点数。`total_tokens` 是数字。
- `remaining` 可以是负数（已超额）。`unlimited` 为 `true` 时 `budget` 和 `remaining` 一定是 `null`，
  界面上显示「不限额」，不要拿它们计算。
- `block_reason`：当前不能发起推理、并且宿主记下了原因码时，是这个原因码（大写字母、数字、下划线，
  最长 64 位）。能发起推理时是 `null`；不能发起但宿主没有记下原因码时**也是 `null`**。所以
  `block_reason === null` 不代表能发起推理，不要拿它当「可用」的判断。
- 只返回上面这些字段，不含用户身份、部门、公司等信息。

```javascript
const account = window.stabledgePlugin.account;
async function refreshBalance() {
  if (!account) return showUnsupported();
  const balance = await account.balance.get();
  if (balance.status !== "ok") return showUnavailable(); // 其余字段都是 null
  renderBalance(balance.used, balance.unlimited ? null : balance.remaining); // 字符串原样显示
}
window.stabledgePlugin.events.on("account.changed", () => void refreshBalance());
```

### 10.7 错误码

| Code | 何时出现 | 处理 |
| --- | --- | --- |
| `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND` | `thread: { kind: "id" }` 指定的对话不存在；`agent.lite.threads.get` 读的本插件对话已被用户删掉；`agent.lite.reveal` 的对话不存在 | 从插件自己的记录里删掉这个 id，必要时改用 `{ kind: "new" }`；不要重试 |
| `PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND` | `thread: { kind: "new" }` 的 `project_id` 不存在 | 重新 `agent.lite.projects.list()` 让用户选，或省略 `project_id` 落到全局 |
| `PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED` | `model_key` 不是用户有权用的模型 | 重新 `agent.lite.models.list()`，或省略 `model_key` 用默认模型 |
| `PLUGIN_AGENT_LITE_REJECTED` | 宿主拒绝这一轮，`details.reason` 带原因（见下表）；排队后发出时被拒走 `phase: "rejected"` 事件 | 在界面上显示失败；按原因提示用户，不要紧密循环重发 |
| `PLUGIN_AGENT_LITE_UNAVAILABLE` | 两类情况。一是独立窗口或悬浮窗里调用 `agent.lite.*` / `agent.trigger` / `account.*`，宿主要转主窗口代发，但主窗口不可用（`account.*` 这时也是这个码，不是 `status: "unavailable"`）。二是暂时发不出去：模型目录还没就绪，或发起后账号切换了（`details.reason` 见下表） | 主窗口不可用：提示用户打开主窗口后再试；其余按原因处理 |
| `PLUGIN_WORKSPACE_PERMISSION_DENIED` | 没申请或没获授对应权限；在编辑器、标题栏、信息条或创作模式预览里调用；读别的对话 | 不要重试；补权限声明或换到支持的界面 |
| `PLUGIN_WORKSPACE_NOT_ACTIVE` | 只在侧栏面板里出现：发请求的面板已经被关掉，请求迟到。整页和独立窗口不会返回这个码 | 不要重试 |
| `PLUGIN_WORKSPACE_INVALID_REQUEST` | 参数不合法（例如 `message` 为空、`title` 超过 80 字）；排队后发出时才发现的参数问题走 `phase: "rejected"`，`code` 同样是它 | 对照 10.3 修正参数，不要原样重试。`details.field` 指出字段，取值是 `message`、`model_key`、`thread`、`thread.thread_id`、`thread.project_id`、`thread.title`、`summon`（不是对象）、`summon.skills`、`summon.capabilities`，后两个指到具体某一项时带下标，如 `summon.skills[2]`；`stop`、`threads.get`、`reveal` 的参数不对时是 `thread_id`、`limit`、`before` |

`details.reason` 的常见取值（可能还有其他宿主原因码，没列出的按「发送被拒」处理）：

| `details.reason` | 错误码 | 含义 | 处理 |
| --- | --- | --- | --- |
| `model_not_authorized` | `PLUGIN_AGENT_LITE_REJECTED` | 插件没传 `model_key`，而目标对话自己的模型用户已无权使用 | 用 `agent.lite.models.list()` 选一个模型，显式传 `model_key` |
| `send_rejected` | `PLUGIN_AGENT_LITE_REJECTED` | 发送链路拒绝；另带 `details.host_error_code` | 显示失败，让用户决定是否重发 |
| `accept_timeout` | `PLUGIN_AGENT_LITE_REJECTED` | 约 90 秒内宿主没有受理，也查不到这一轮 | 显示失败；可以让用户重发 |
| `model_catalog_unavailable` | `PLUGIN_AGENT_LITE_UNAVAILABLE` | 模型目录还没就绪（应用刚启动、刚登录） | 稍后重试 |
| `account_switched` | `PLUGIN_AGENT_LITE_UNAVAILABLE` | 发起后用户登出或切换了账号；排队中的请求也以这个原因结束 | 不要自动重发，这一轮属于上一个账号 |

- 方法报错时 `error.details` 只可能有 `reason`、`host_error_code`、`field` 三个字段，值都是代码式的
  短字符串；没有其他字段，也不带上游错误原文。
- 按 `error.code` 分支，不匹配 `message`。
- `error.retryable` 只有「主窗口不可用」这一种是 `true`。`model_catalog_unavailable`、`account_switched` 和
  `PLUGIN_AGENT_LITE_REJECTED` 的各种原因都是 `false`，其中有的过一会儿再发是可以成功的。要不要重试按上面两张表的
  「处理」一列，不要只看这个字段。

### 10.8 当前没有的能力（不要臆造）

当前版本没有删除对话的方法，不能读用户自己建的对话的历史，没有历史月份、趋势或单条对话的金额，
用量不按厂商或档位分组，`summon` 不支持「组合」，后台 Worker 不能发起对话，也没有系统通知。
创作模式预览里不支持 `agent.lite.*` 和 `account.*`，要在正式安装后验证。

## 11. 对话包裹 `chat.insertChip`

`stabledgePlugin.chat.insertChip(options)`（0.4.6 起，桥方法名 `chat.insert_chip`）把本插件在
`contributions.chat_chips` 里声明的包裹放进对话输入框，**不发送**。不需要任何权限；必须在用户点击或按键内经 SDK
调用（规则同第 6 节「用户激活由宿主核实」）。较早版本的宿主上 `stabledgePlugin.chat` 是 `undefined`，调用前先判断。
清单写法、显示与失效态见 `manifest.md`「chat_chips / 对话包裹」。

| 参数 | 说明 |
| --- | --- |
| `chip` | 必填，`chat_chips[].id` |
| `label` | 可省略，≤ 40 字，药丸上显示的文字；缺省用声明的 `title`（当前语言的译文） |
| `ref` | 可省略，≤ 256 字，插件自己的引用值（如记录 id），写进消息正文，模型和本插件 Worker 都看得到 |
| `text` | 可省略，≤ 2000 字，整体替换声明里的 `content.text`；作为这一轮的上下文给模型（`[Plugin chip notes]` 块），不进消息正文 |
| `files` | 可省略，≤ 10 个 `payload/` 下的包内路径，整体替换声明里的 `content.files`（不追加）；单个 ≤ 32 MB，合计 ≤ 64 MB |

返回 `{ inserted: true }`：包裹已放进输入框，并记一次插件使用（影响示例卡里插件之间的先后）。侧栏面板、整页、独立窗口 / 悬浮窗里可用（窗口里由宿主转主窗口）。落点是插件
面板对应的对话所在的栏，否则是当前聚焦的栏。

| Code | 何时出现 | 处理 |
| --- | --- | --- |
| `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED` | 不在用户点击或按键内调用，或绕过 SDK 自己发消息 | 在点击处理函数里尽早调用，慢操作放到调用之后 |
| `PLUGIN_CHAT_CHIP_NO_COMPOSER` | 哪一栏都没有输入框（比如当前不是对话页） | 提示用户先打开一个对话；不要自动重试 |
| `PLUGIN_CHAT_CHIP_NOT_DECLARED` | `chip` 不在本插件的 `chat_chips` 里 | 改清单或参数，不要重试 |
| `PLUGIN_CHAT_CHIP_PLUGIN_DISABLED` | 插件已停用 | 不要重试 |
| `PLUGIN_CHAT_CHIP_RESOURCE_INVALID` | 文件不在包里（越界、不在 `payload/` 下）、不在 `files` 表里或哈希不符；图标不是图片 | 改成包内已打包的路径，重新打包 |
| `PLUGIN_CHAT_CHIP_TOO_LARGE` | 包内文件超过大小上限：图标 1 MB、单个附件 32 MB、一个包裹合计 64 MB | 换小文件或减少文件；宿主不截断 |
| `PLUGIN_WORKSPACE_INVALID_REQUEST` | 参数不合 schema：`chip` 缺失，或 `label` > 40、`ref` > 256、`text` > 2000、`files` > 10（在桥的参数校验阶段就被拒） | 对照参数表修正，不要原样重试 |

```javascript
button.addEventListener("click", async () => {
  const chat = window.stabledgePlugin.chat;
  if (!chat) return showUnsupported(); // 0.4.6 以前的宿主
  try {
    await chat.insertChip({ chip: "weekly-report", label: "第 47 周", ref: "week-47" });
  } catch (error) {
    showError(error.code, error.message); // 按 error.code 分支
  }
});
```

## 12. 示例卡「查看」浮层 `starterView`

示例卡可以在清单里声明 `view`，卡片右下角就多一个「查看」按钮。用户点它，宿主在卡片旁边弹出一个浮层，加载
本插件的一个 workspace 页面（`view.workspace`），让用户先看看这张卡会带来什么，满意了再在页面里点「就用这个」。
清单写法见 `manifest.md`「starter_cards」。浮层里的页面用 `stabledgePlugin.starterView` 的两个方法；较早版本的宿主
上它是 `undefined`，调用前先判断。

| 方法 | 说明 | 返回 |
| --- | --- | --- |
| `starterView.context()` | 同步读取，`ready()` 之后才有值。不在查看浮层里时返回 `null` | `{ card_id, source, ref, locale }` 或 `null` |
| `starterView.apply()` | 执行这张卡本来的动作（发送、填入、调 Worker、放入包裹，和用户直接点卡片完全一样），成功后宿主关闭浮层。不带参数：执行哪张卡由宿主按开浮层时的那张卡决定，页面不能指定别的卡或别的动作。必须在用户点击或按键内经 SDK 调用（规则同第 6 节） | `{ action: "fill" \| "send" \| "invoke" \| "insert" }` |

`context()` 的字段：`card_id` 是卡片 `id`；`source` 是 `"static"`（清单里的卡）或 `"dynamic"`（Worker 的
`starter.list` 返回的卡）；`ref` 是 `view.ref` 原样（没写时为 `null`），用来决定页面显示什么；`locale` 是当前语言。

- **每个浮层只认一次 apply。** 不管第一次成功还是复核失败，宿主都会关闭浮层；关闭前再调用（比如连点两下）
  返回 `PLUGIN_WORKSPACE_NOT_ACTIVE`。按钮点一次就置灰。
- **关闭浮层**用 `ui.close()`；用户点 ×、按 Esc、点浮层外面、切换对话、发送消息，或卡片消失时，宿主也会关闭。
  关闭后页面直接销毁，不会收到通知，要保留的东西及时写进 `storage.kv`。
- **浮层里能用的方法很少：** `ready`、`host.theme_changed` / `host.locale_changed` 事件、`worker.invoke` /
  `status` / `cancel`、`storage` 的 KV 读取 `get`、`ui.close`、`starterView.apply`（另有 SDK 自动上报的崩溃报告）。其余方法（写存储、
  `context.publish`、`agent.*`、`chat.insertChip`、`window.*`、`surface.*` 等）一律返回
  `PLUGIN_WORKSPACE_PERMISSION_DENIED`。在面板、整页、独立窗口里调 `starterView.apply()` 也返回这个码。
- 8 秒内没有调 `ready()` 宿主就显示加载失败和「重试」，页面要先 `await ready()` 再做慢操作。

| Code | 何时出现 | 处理 |
| --- | --- | --- |
| `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED` | 不在用户点击或按键内调用，或绕过 SDK 自己发消息 | 在点击处理函数里尽早调用 |
| `PLUGIN_STARTER_VIEW_CARD_NOT_FOUND` | 开浮层后这张卡已经不在（过期、被隐藏、动态卡刷新后没了） | 不要重试；宿主已关闭浮层 |
| `PLUGIN_STARTER_VIEW_PLUGIN_DISABLED` | 插件已停用 | 不要重试 |
| `PLUGIN_STARTER_VIEW_NOT_DECLARED` | 这张卡现在已经没有 `view`（比如动态卡刷新后去掉了） | 不要重试 |
| `PLUGIN_WORKSPACE_NOT_ACTIVE` | 这个浮层已经 apply 过 | 不要重试 |
| `PLUGIN_WORKSPACE_PERMISSION_DENIED` | 不在查看浮层里调用，或在浮层里调了名单外的方法 | 改代码，不要重试 |

```javascript
async function initialize() {
  const plugin = window.stabledgePlugin;
  await plugin.ready();
  const context = plugin.starterView?.context() ?? null;
  if (!context) return; // 不在查看浮层里
  renderTemplate(context.ref ?? "default", context.locale);
  applyButton.addEventListener("click", async () => {
    applyButton.disabled = true; // 每个浮层只认一次
    try {
      await plugin.starterView.apply(); // 成功后宿主关闭浮层
    } catch (error) {
      showError(error.code, error.message);
    }
  });
  closeButton.addEventListener("click", () => {
    plugin.ui.close().catch((error) => showError(error.code, error.message));
  });
}
```
