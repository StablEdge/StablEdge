# 后台运行、定时任务与事件监听

插件需要在**不打开 UI、没有 Agent 消息**时自己运行——定时同步外部 API、开机/唤醒后补一次、
持续监听 SSE/WebSocket/云端 Webhook 事件——时读取本分册。

用户问"插件能不能挂后台 / 一直监听事件"时，答案是**能**，但要用下面三种声明式能力，
不能靠 Worker 自己 `setInterval` 或自己维持 socket。

## 1. 先认清运行模型

- 关闭窗口默认驻留托盘，后台能力继续运行；用户把关闭行为设为"退出"、从托盘退出或关机后
  全部停止，应用不运行时不会执行任何插件任务。
- Worker 是**被动**的：只有 Host 发来 `worker.invoke` 时才执行 operation，`host.net.fetch` 等
  Host 调用也只在这次 invoke 期间被读取。Worker 内自行 `setInterval` 发出的 Host 调用没人接，
  会一直 pending，甚至扰乱帧顺序。
- 因此后台运行一律由 **Host 调度**：到点/开机/唤醒/来事件时，Host 调用你声明的 operation。
- 插件 `enabled` 是总开关：禁用即停止全部定时任务、事件连接和 Worker；KV、Blob、cursor 和
  凭据保留，重新启用后从上次 cursor 继续。
- 卸载时不保留数据，会删掉 KV、Blob、Worker 数据目录、凭据和 OAuth 授权，也会删掉定时任务的状态（是否启用、`input`、
  cursor）和事件通道的记录，重装后从头开始。保留数据卸载时这些都留着，重装同一个 `plugin_id` 后接着用旧的。

| 需求 | 用什么 |
| --- | --- |
| 每 N 分钟同步一次 | `triggers[]`，`kind: "interval"` |
| 应用启动后补一次 | `triggers[]`，`kind: "startup"` |
| 电脑睡眠唤醒后补一次 | `triggers[]`，`kind: "resume"` |
| 接近实时地接收推送 | `event_channels[]`（`sse` / `websocket` / `webhook`） |
| 调用需要 API key / OAuth 的接口 | `credentials[]` + `credential_refs` |
| Worker 进程随应用启动就绪 | Worker `activation: "on_startup"`（只拉起进程，不会自动跑业务） |

## 2. 定时任务 `triggers[]`

```json
"triggers": [
  {
    "id": "sync",
    "kind": "interval",
    "worker": "main",
    "operation": "sync.incremental",
    "minimum_interval_seconds": 900,
    "default_enabled": false,
    "catch_up": "once"
  },
  { "id": "boot", "kind": "startup", "worker": "main", "operation": "sync.incremental", "catch_up": "skip" },
  { "id": "wake", "kind": "resume", "worker": "main", "operation": "sync.incremental", "catch_up": "once" }
]
```

- 最多 32 项；`id` 在 triggers 内唯一（2–48 个字符，小写字母开头，只含小写字母、数字、`_`、`-`）；`worker` 必须是清单里
  声明的 Worker。
- `operation` 长 1–128，只含字母、数字、`.`、`_`、`-`，必须出现在握手 `methods`，并且不能列在同一个 Worker 的
  `host_only_methods` 里（那样清单校验不过，message 里的字段名是 `triggers`）。清单校验不看握手：`operation` 没出现在握手
  `methods` 里，要到执行时才以 `PLUGIN_WORKER_METHOD_NOT_DECLARED` 失败。
- `minimum_interval_seconds` 只给 `interval`，取 60–604800；其它 kind 不得填写。
- `catch_up` 必填：睡眠/关机错过多个周期时，`skip` 不补，`once` 最多补一次。没有"补跑全部"。它只对 `interval` 起作用。
- 各种时刻任务怎么动（都只管已启用、没暂停的任务）：
  - **应用启动**：`startup` 任务立刻跑一次；`interval` 任务如果已经过点，`skip` 的改到「现在 + 间隔」，`once` 的马上补跑
    一次；`resume` 任务不跑。
  - **睡眠唤醒**：`resume` 任务立刻跑一次，`interval` 任务按上面同样的规则处理。宿主靠系统的唤醒通知和「时钟一下跳了 20 秒
    以上」来判断唤醒，所以 `resume` 的 operation 要能承受偶尔多跑一次。
  - **第一次登记**（装好并启用后）：`default_enabled` 为 `true` 的 `interval` 任务第一次在「登记时刻 + 间隔」跑，`startup`
    任务马上跑一次。
  - **升级插件**：任务的启用和暂停状态、`input`、cursor、下次运行时间都保留。新版本把 `minimum_interval_seconds` 调大，间隔
    跟着变大；调小则不变。新版本删掉的 trigger 被停用，新加的按 `default_enabled` 处理。
- `default_enabled: false` 时需要用户在插件详情页"后台任务"里手动启用；那里也能暂停、恢复、
  重试并查看上次/下次执行时间、失败次数和最近错误。安装页会列出全部 trigger。
- Host 每 15 秒检查到期任务（一轮最多取 16 个），单次执行带 5 分钟租约；正常调度下同一任务不会并发执行，但 operation 仍要
  写成可以重复执行的。一次执行就是一次普通的 `worker.invoke`：
  Worker 没在运行会先被拉起，单次调用超时 120 秒。
- 失败（operation 抛错、超时、Worker 起不来）后自动退避：第一次等 60 秒，之后每次翻倍，最长 1 小时。**没有次数上限，也不会
  自动停用**，一直失败就一直每小时重试一次；成功一次，失败次数和退避全部清零。插件详情页的后台任务列表只显示错误码
  （冒号前的部分）、失败次数和退避到什么时候，看不到 message。用户在那里点重试，是清掉退避、立刻再跑一次，失败次数不清零。

operation 收到的 `input` 是 upsert 时设置的 `input` 对象，外加 Host 注入的 `_trigger`：

```json
{ "_trigger": { "id": "sync", "kind": "interval", "reason": "interval",
                "scheduled_at": 1760000000, "cursor": { "page": "abc" } } }
```

`reason` 和 `kind` 总是相同；`scheduled_at` 是这次按计划应该跑的时间（Unix 秒），不是实际开始的时间；还没有 cursor 时
`cursor` 是 `null`。`input` 里不要自己放 `_trigger` 这个键，会被宿主覆盖；`input` 不是对象时按空对象处理。

operation 的返回值里可选这些字段，Host 会原子提交：

| 字段 | 作用 |
| --- | --- |
| `next_cursor`（或 `cursor`） | 下次执行时出现在 `_trigger.cursor`；JSON ≤ 1 MiB，不放凭据。**超过 1 MiB 时不报错**：这次返回的 cursor 被丢弃、沿用旧值，这次执行仍算成功，下次会从旧位置重复同步 |
| `next_run_in_seconds` / `next_run_at` | 调整下次运行；不会早于这个任务当前生效的间隔（`host.schedule.upsert` 设过 `interval_seconds` 就按它，至少 60 秒），最远一年。`startup`、`resume` 任务返回这两个字段时，也会按给定时间再执行一次 |

Worker 也可以在任意 operation 里动态管理**自己声明过的** trigger（`callHost` 是手写 Worker 里自己实现的小函数，
写法见 `worker-security.md`「Host Broker 调用」的「调用的帧格式」；只能在处理一次调用期间调）：

```javascript
await callHost("host.schedule.upsert", {
  trigger_id: "sync",
  interval_seconds: 1800,      // interval 专用，不得低于 minimum_interval_seconds，最长 7 天
  input: { folder: "inbox" },  // 对象，≤ 64 KiB
  cursor: null,                // 清空 cursor；要保留原来的 cursor 就不要写这个字段
  enabled: true                // 写了才会启用并解除暂停；不写就不动开关，见下面第一条
});
await callHost("host.schedule.pause", { trigger_id: "sync", paused: true });
await callHost("host.schedule.remove", { trigger_id: "sync" });
```

- `upsert`：`trigger_id` 必填。`interval_seconds` 不写就取 `minimum_interval_seconds`。`input`、`cursor` 不写就保留原值，
  写 `cursor: null` 是清空 cursor。`enabled` 不写时**不改启用和暂停状态**：任务已有记录就沿用原来的启用 / 暂停
  （用户在详情页停用、暂停的任务仍是停用、暂停，调过 `remove` 的任务仍是停用），还没有记录就按清单的
  `default_enabled`。显式传 `enabled: true` 会启用并解除暂停，用户在详情页停用的任务也会被重新打开。所以只在用户明确要求
  开启（例如在插件界面里点了开关）之后才写；
  只是想推进 cursor，用 operation 返回值里的 `next_cursor`，不要调 upsert。还可以带 `next_run_at`（秒级时间戳）指定下次运行
  时间，范围是现在到一年后；不带时 `interval` 任务从现在起过一个间隔再跑，`startup` 任务立刻跑一次，`resume` 任务等下次唤醒。
- `pause`：`paused` 必须是布尔值，只对已启用的任务有效。恢复后 `interval` 任务过一个 `minimum_interval_seconds` 再跑。
- `remove`：把任务停用，`input` 和 cursor 留着，返回 `{ "removed": true, "trigger_id": "…" }`。
- `upsert` 和 `pause` 返回任务当前状态：`trigger_id`、`enabled`、`paused`、`interval_seconds`、`next_run_at`、`failure_count`、
  `backoff_until`、`last_error_code`。没有只读的查询调用：Worker 要知道任务状态，只能记下这两个调用上次的返回值。
- 只能管声明在**自己这个 Worker** 名下的 trigger，不能创建清单外的 trigger，也不能突破最小间隔。工作室预览里这三个调用
  一律被拒，定时任务要装成正式插件才能试。

调用失败时返回的错误码（格式见 `worker-security.md`「Host Broker 调用」）：

| 错误码 | 什么时候出现 |
| --- | --- |
| `PLUGIN_SCHEDULE_PARAM_REQUIRED:trigger_id` | 没带 `trigger_id`，或者它是空字符串 |
| `PLUGIN_SCHEDULE_TRIGGER_NOT_DECLARED` | 清单里没有这个 trigger，或者它声明在别的 Worker 名下 |
| `PLUGIN_SCHEDULE_INTERVAL_INVALID` | `interval_seconds` 小于 `minimum_interval_seconds` 或大于 7 天；给 `startup`、`resume` 任务带了 `interval_seconds` |
| `PLUGIN_SCHEDULE_INPUT_INVALID`、`PLUGIN_SCHEDULE_INPUT_TOO_LARGE` | `input` 不是对象；`input` 超过 64 KiB |
| `PLUGIN_SCHEDULE_CURSOR_TOO_LARGE` | `cursor` 超过 1 MiB（只有 upsert 会报，operation 返回值里的超限 cursor 是静默丢弃） |
| `PLUGIN_SCHEDULE_PAUSED_REQUIRED` | `pause` 没带布尔值 `paused` |
| `PLUGIN_SCHEDULE_NOT_FOUND` | `pause` 的任务没有启用 |
| `PLUGIN_SCHEDULE_PLUGIN_DISABLED` | 插件已停用，或者正在运行的 Worker 属于旧版本 |
| `PLUGIN_SCHEDULE_DB:<原因>` | 宿主读写数据库失败，稍后重试 |

## 3. 事件监听 `event_channels[]`

长连接由 **Host** 维持（建连、断线指数退避重连、账号切换与禁用撤销、唤醒重建），
每收到一条事件就调用一次声明的 operation。插件只处理标准化事件，不自己管理 socket。
WebSocket 上 Host 只回应服务端发来的 Ping，自己不主动发心跳；服务端要靠客户端心跳保活的话，
改成由服务端发 Ping，或在服务端超时后断开让 Host 重连。

```json
"event_channels": [
  {
    "id": "feed",
    "kind": "sse",
    "worker": "main",
    "operation": "events.consume",
    "url": "https://api.example.com/stream",
    "credential_refs": ["api-token"],
    "default_enabled": true
  }
],
"requested_permissions": [
  { "permission": "events.connect", "worker": "main", "optional": false }
]
```

- `kind`：`sse` 要求 `https://`；`websocket` 与 `webhook` 要求 `wss://`。本地开发可用
  `http://`/`ws://` 指向 `127.0.0.1` 或 `localhost`（`[::1]` 在当前版本会被清单校验拒绝，不要用）。URL 不得含用户名、
  密码或 `#fragment`。`wss://` 只认公共 CA 签发的证书，用企业内网自签 CA 的服务连不上。
- `id` 和 `operation` 的写法规则同 `triggers[]`；`operation` 同样不能列在 `host_only_methods` 里。
- 连接目标受与 `net.fetch` 相同的私网规则约束（network-host-services.md 第 2.1 节）：每次建连和
  重连前都会重新解析、判定。指向本机或局域网（包括上面的本地开发地址）时，必须为同一 Worker 另申请
  `net.local` 并获授权，否则该通道会以 `PLUGIN_HOST_NET_PRIVATE_TARGET` 失败并进入退避；云元数据地址始终拒绝。
- `webhook` 是"云端 Webhook relay"：桌面端没有公网入口，由你的云服务接收第三方 Webhook，
  再经 `wss://` 推给 Host。url 填 relay 的 WSS 地址。
- `protocols` 只给 websocket/webhook（WebSocket 子协议，≤ 8 项，每项 1–64 个字符，只含字母、数字、`-`、`_`、`.`、`+`）。
- `credential_refs` 最多 8 项、不重复，只能引用声明在同一个 Worker 名下的凭据。`wss://` 通道带凭据时，凭据的 `allowed_origins`
  写对应的 `https://` origin（同主机、同端口）。本地 `http://`/`ws://` 通道不能带凭据：凭据只注入 `https` 目标，带了会以
  `PLUGIN_CREDENTIAL_ORIGIN_DENIED` 失败。
- 同一 Worker 必须在清单里申请 `events.connect`（没申请时清单校验不过，message 里的字段名是 `event_channels`），并且获得授权
  （没授权时不连接，也不报任何错）。安装时不会自动授给 Worker：要用户在
  插件详情的 Worker 授权页授予，授予后宿主当场建连，撤销后当场断开。交付说明里要写明这一步。
- **当前没有让用户单独开关事件通道的界面**：连接与否取决于 `default_enabled`。需要常开就写
  `true`，并在插件 UI/说明中告诉用户它会在后台保持连接、可通过禁用插件关闭。
- 最多 16 个通道；单条事件 ≤ 1 MiB（二进制帧 ≤ 512 KiB），每通道待投递积压上限 1000 条。超限的事件不投递，积压满了以后
  新事件也不收：两种情况都是连接断开、进入重连退避。
- 断线后重连的等待依次是 2、4、8……秒，最长 256 秒，收到一条消息后归零。建连超时 30 秒。不跟随重定向：SSE 的响应必须是
  2xx 且 `Content-Type` 为 `text/event-stream`，WebSocket 握手必须直接返回 101。遇到 401 时 Host 会强制刷新一次 OAuth token
  再试。
- **通道的连接状态和失败原因目前只写进宿主日志**，插件详情页不显示，插件也读不到。联调时在日志里找
  `plugin event channel disconnected`，后面跟着下表的码；给用户看的连接状态要自己在 operation 里记（例如把最近一次收到事件的
  时间写进 Worker 私有 KV）。

| 日志里的码 | 含义 |
| --- | --- |
| `PLUGIN_HOST_NET_PRIVATE_TARGET` | 目标是本机或局域网地址，而这个 Worker 没有获授 `net.local` |
| `PLUGIN_EVENT_HTTP_STATUS:<状态>` | SSE 响应不是 2xx（包括 3xx 重定向） |
| `PLUGIN_EVENT_SSE_CONTENT_TYPE_INVALID`、`PLUGIN_EVENT_SSE_INVALID` | SSE 响应的 `Content-Type` 不是 `text/event-stream`；事件流里有不是 UTF-8 的内容 |
| `PLUGIN_EVENT_CONNECT_TIMEOUT` | WebSocket 30 秒内没有完成握手 |
| `PLUGIN_EVENT_STREAM_CLOSED` | 服务端关闭了连接（会按退避重连） |
| `PLUGIN_EVENT_PAYLOAD_TOO_LARGE`、`PLUGIN_EVENT_INBOX_FULL` | 单条事件超限；待投递积压已有 1000 条 |
| `PLUGIN_EVENT_CREDENTIAL_HEADER_DENIED` | 凭据要注入的 header 是 `Upgrade` 或 `Sec-WebSocket-*` 这类连接用的头 |
| `PLUGIN_CREDENTIAL_*`、`PLUGIN_OAUTH_*` | 取凭据失败，含义见第 4 节的表 |
| operation 自己的错误码或 `PLUGIN_WORKER_*` | 投递给 operation 时失败（抛错、超时、Worker 起不来） |

operation 收到的 `input`：

```json
{
  "channel_id": "feed",
  "kind": "sse",
  "received_at": 1760000000000,
  "event": { "type": "message", "id": "evt-42", "data": { "...": "..." } }
}
```

`event` 的内容随通道类型不同：

| 通道 | `event.type` | `event.id` | `event.data` |
| --- | --- | --- | --- |
| `sse` | SSE 的 `event:` 字段，没有时为 `"message"` | 这条事件自己的 `id:` 字段，没带就是 `null` | 多行 `data:` 用换行拼接；能解析成 JSON 就是解析后的值，否则是字符串 |
| `websocket` 文本帧 | `"message"` | **恒为 `null`** | 同上 |
| `websocket` / `webhook` 二进制帧 | `"binary"` | `null` | `{ "data_base64": "…" }` |
| `webhook` 文本帧 | `"webhook"` | 取 `data.id`（字符串），没有时为 `null` | 同 `sse` |

`webhook` 通道里带 `id` 的事件投递成功后，Host 会自动向 relay 回一帧
`{"type":"ack","id":"<id>"}`，relay 据此判断可以不再重发。

投递语义是**至少一次**：operation 成功返回即确认。抛错或超时（120 秒）时，这条事件留在 inbox，**连接随即断开**并进入重连退避。
留在 inbox 里的事件在两种情况下会再投一次：

- 服务端重发了同一个事件 id：SSE 重连时 Host 带上 `Last-Event-ID`（它只在投递成功后才前进），服务端从那之后续传；`webhook`
  relay 没收到 ack 而重发。这时 Host 投的是 inbox 里存的那份旧内容。
- 这个通道的连接任务重新启动：应用重启、电脑唤醒、切换账号、停用后重新启用插件、撤销后重新授予 `events.connect`、升级后通道声明有
  变化。启动时 Host 先把积压里最早的 100 条按顺序重放一遍（遇到失败就停），再建连。

同一个连接任务里单纯的断线重连**不会**主动重放积压。所以没有事件 id 的事件（WebSocket 文本帧、没带 `id:` 的 SSE 事件）投递失败
后，要等到第二种情况才会重试；要及时重试，就让服务端给事件带 id 并支持重发。

重复事件不得产生重复副作用：`event.id` 有值时按它做幂等；它为 `null`
时（WebSocket 文本帧总是这样，没带 `id:` 的 SSE 事件也是）必须用 `event.data` 里的业务 id 去重，没有业务 id 就让服务端加上。

**同一通道里事件 id 必须唯一。** Host 自己也按「通道 + 事件 id」去重：收到的事件 id 和一条已投递
成功的事件相同，这条直接丢弃、不调 operation；和一条还没投递成功的事件相同，则重发旧的那条内容。
Host 只记每个通道最近 1000 条、并且是 7 天内投递成功的事件 id，更早的重复它认不出来，仍要靠 operation 自己幂等。
所以：

- SSE 服务端最好每条事件都带不重复的 `id:`。没带 `id:` 的事件 Host 照常投递，但没法替你去重，也不会
  推进重连时发给服务端的 `Last-Event-ID`（它只记最后一个带 id 的事件）：断线重连后服务端如果从那个 id
  之后续传，其后没带 id 的事件会再投递一次，要靠 `event.data` 里的业务 id 去重；
- `webhook` relay 发来的 `data.id` 不要复用（例如不要用自增序号在重启后从头计）。

operation 要快：同一通道严格串行投递，慢处理会堵住后续事件；同一个 Worker 的其他调用也排在同一队里
（见 `worker-security.md` 生命周期第 5 条）。

## 4. 凭据 `credentials[]`

后台任务和事件连接常需要 API key 或 OAuth token。凭据由用户在插件详情页填写或完成授权，
存在系统 Keyring；Worker、Agent、UI 都**读不到明文**，只能按引用让 Host 注入。

```json
"credentials": [
  {
    "id": "api-token",
    "label": "API Token",
    "kind": "static",
    "worker": "main",
    "allowed_origins": ["https://api.example.com"],
    "injection": { "location": "header", "name": "Authorization", "prefix": "Bearer " }
  }
]
```

- 使用：`host.net.fetch` 传 `credential_refs: ["api-token"]`，或在 event channel 上声明。只有这两个入口，插件界面发的
  请求用不了凭据；界面要调带凭据的接口，就调 Worker 的 operation 让它去请求。一次请求最多引用 8 个凭据，不能重复引用，
  两个凭据也不能注入到同一个位置（同名 header 或同名 query 参数）。
- 凭据按「账号 + 插件 + 凭据 `id`」存在本机的系统 Keyring：换账号、换电脑都要重新填写或授权，升级和停用不会丢，卸载时勾选
  清除数据才删。`static` 凭据的值长 1 字节到 16 KiB。
- `allowed_origins` 写 1–32 项，只能是 `https://` origin：不带用户名密码、路径只能是 `/`、不带
  query 和 `#fragment`；请求目标不在其中时 Host 拒绝注入。
- 声明凭据的 Worker 必须申请 `net.fetch` 或 `events.connect`。
- 最多 16 个凭据；`id` 在凭据内唯一，`label` 非空且不超过 80 字。
- `injection.location` 可以是 `header` 或 `query`（作为 URL 查询参数注入）。`injection.name` 以字母
  开头，只含字母、数字、`-`、`_`，不超过 64 字符；注入到 header 时不能是 `Host`、`Content-Length`、
  `Connection`。`injection.prefix` 不超过 64 字符，不含换行。
- 以上任一条不满足，打包和安装都以 `PLUGIN_MANIFEST_INVALID` 拒绝，message 里的字段名是 `credentials`。
- `kind: "oauth2"` 时补 `oauth2` 对象（字段见下表），Host 负责 PKCE、刷新与轮换；遇 401 会强制刷新并重试一次。
- 不要把 token 放进 KV、trigger `input`、cursor、日志或 Worker 内存长期缓存。

`oauth2` 对象的字段。任一项不合规都拒装，message 里的字段名是 `credentials`；写了表里没有的字段也拒装，码同样是
`PLUGIN_MANIFEST_INVALID`，但 message 是 `manifest json is invalid: unknown field …`，里面没有 `credentials`：

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `authorization_endpoint`、`token_endpoint` | 是 | `https` 地址，≤ 2048 字符，不带用户名密码、query 和 `#fragment` |
| `client_id` | 是（`https_relay` 除外） | 非空，≤ 512 字节；`https_relay` 时不能写 |
| `callback_mode` | 是 | `custom_scheme`：回调地址是 `stabledge://plugin-oauth/callback`；`loopback`：回调地址是 `http://127.0.0.1:<随机端口>/plugin-oauth/callback`。在授权服务那边登记应用时填对应的回调地址；`https_relay`：回调落在 StablEdge 用户后端（UB）的固定 https 地址，见下文「中转回调」 |
| `scopes` | 否 | ≤ 64 项，每项非空、≤ 256 字节 |
| `client_auth` | 否 | `none`（默认）、`client_secret_post`、`client_secret_basic`。后两种要用户先在插件详情页填 client secret，没填时报 `PLUGIN_OAUTH_CLIENT_SECRET_REQUIRED`。不要把 client secret 写进清单 |
| `token_method` | 否 | `post`（默认）或 `get` |
| `token_request_encoding` | 否 | `form`（默认）或 `json`；`token_method: "get"` 不能配 `json` |
| `authorization_params`、`token_params` | 否 | 额外参数，各 ≤ 32 项；名字 1–64 位、只含字母、数字、`_`、`-`，值 ≤ 1024 字节。不能用宿主自己要填的参数名：前者不能是 `client_id`、`redirect_uri`、`response_type`、`scope`、`state`、`code_challenge`、`code_challenge_method`、`client_secret`，后者不能是 `client_id`、`client_secret`、`code`、`code_verifier`、`grant_type`、`redirect_uri`、`refresh_token` |
| `revoke_endpoint` | 否 | 规则同两个 endpoint |
| `response` | 否 | token 响应不是标准形状时用：每项是一个 JSON Pointer（以 `/` 开头，≤ 256 字节）。`access_token` 默认 `/access_token`，不能为空；`refresh_token`、`expires_in`、`token_type`、`error`、`error_description` 默认是同名的 `/字段`，可以写空串表示没有；`metadata` 最多 16 项，键名 2–48 位、小写字母开头、只含小写字母、数字、`_`、`-`，值是不能为空的 JSON Pointer |

用户发起授权后要在 5 分钟内完成，超时要重新发起（`https_relay` 的时限由 UB 给出，最长 15 分钟）。

中转回调（`callback_mode: "https_relay"`）：供应商只接受固定 https 回调地址、或换令牌必须带 client secret 时用。client id、client
secret 和换令牌请求都由 UB 的 clients 配置管，客户端用当前登录账号向 UB 轮询拿结果，刷新也经 UB。清单规则：

- 不写 `client_id`、`revoke_endpoint`、`token_params`；`client_auth` 只能是 `none`，`token_method` 只能是 `post`，
  `token_request_encoding` 只能是 `form`；`response` 里令牌字段的指针只能用默认值。`token_endpoint` 仍须填写。
- `authorization_endpoint` 要和 UB 配置里该凭据的授权页一致（忽略末尾 `/`），否则不发起授权。
- `response.metadata` 的指针相对 UB 随令牌返回的 `raw_metadata`；键名不能是 `client_id`，Host 会把 UB 下发的
  client id 写进 `metadata.client_id`。
- 不支持手动粘贴回调地址；授权和刷新都要求用户已登录。

```json
"oauth2": {
  "authorization_endpoint": "https://auth.example.com/oauth/authorize",
  "token_endpoint": "https://auth.example.com/oauth/token",
  "scopes": ["documents.read"],
  "callback_mode": "https_relay",
  "response": { "metadata": { "account_name": "/user/name" } }
}
```

取凭据失败时，`host.net.fetch` 以下面的码报错（事件通道则记进日志并进入重连退避）。Worker 应当把前三行转成给用户的提示，
而不是反复重试：

| 错误码 | 含义 | 怎么处理 |
| --- | --- | --- |
| `PLUGIN_CREDENTIAL_NOT_CONFIGURED` | 用户还没填这个 `static` 凭据，或者已经删了 | 提示用户到插件详情页填写 |
| `PLUGIN_OAUTH_NOT_AUTHORIZED` | 用户还没完成 OAuth 授权，或者已经断开 | 提示用户到插件详情页授权 |
| `PLUGIN_OAUTH_REAUTH_REQUIRED` | 授权失效且没法自动刷新（没有 refresh token、刷新被拒、升级后凭据声明有变化） | 提示用户重新授权 |
| `PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE` | 刷新 token 时网络出错，或授权服务返回 429、5xx | 稍后重试 |
| `PLUGIN_OAUTH_TOKEN_REJECTED` | 授权服务以其他错误拒绝了 token 请求，多半是清单里的 `oauth2` 配置（端点、`client_id`、参数）不对 | 改清单 |
| `PLUGIN_CREDENTIAL_ORIGIN_DENIED` | 请求目标不是 `https`，或者它的 origin 不在这个凭据的 `allowed_origins` 里 | 改清单或改请求地址 |
| `PLUGIN_CREDENTIAL_NOT_DECLARED` | 引用的凭据清单里没有，或者声明在别的 Worker 名下 | 改清单 |
| `PLUGIN_CREDENTIAL_TOO_MANY_REFS`、`PLUGIN_CREDENTIAL_DUPLICATE_REF`、`PLUGIN_CREDENTIAL_DUPLICATE_TARGET` | 引用超过 8 个；同一个凭据引用了两次；两个凭据注入到同一个位置 | 改调用参数或清单 |
| `PLUGIN_CREDENTIAL_PLUGIN_DISABLED` | 插件已停用，或者正在运行的 Worker 属于旧版本 | 无需处理 |
| `PLUGIN_CREDENTIAL_KEYRING:<原因>`、`PLUGIN_CREDENTIAL_DB:<原因>` | 宿主读系统 Keyring 或数据库失败 | 稍后重试 |
| `PLUGIN_OAUTH_RELAY_FORBIDDEN` | 只对 `https_relay`：当前登录方式不能授权第三方 | 提示用户换账号登录，不要重试 |
| `PLUGIN_OAUTH_RELAY_NOT_CONFIGURED`、`PLUGIN_OAUTH_RELAY_FAILED` | 只对 `https_relay`：UB 没开中转、没有这个凭据的配置或与清单不一致；UB 返回了无法识别的结果 | 联系管理员核对 UB 配置或改清单 |

## 5. 后台拿到的数据放哪里

- Worker 私有数据目录 `STABLEDGE_PLUGIN_DATA_DIR`（见 `worker-security.md`）：可放 SQLite 等，
  是后台结果的主要落点。本电脑模式（`dev_unrestricted`）的 Worker 没有这个环境变量，数据目录要自己定，
  见 `worker-security.md`「unrestricted」。
- 小状态（上次同步时间、设置、计数）放 Worker 私有 KV：`host.kv.get` / `set` / `delete` / `list`，要该 Worker 获授
  `storage.kv`，用法和上限见 `worker-security.md`「Worker 私有 KV」。它和插件界面用的 KV 不互通。定时任务的同步位置优先用
  `next_cursor`，它和执行结果一起提交。
- 大响应用 `host.net.fetch` 的 `response_type: "blob"` 落 Blob。
- UI 打开时调用 Worker operation 读取最新结果；Agent 通过插件 Skill 里声明的 `plugin_worker`
  operation 按需查询。

## 6. 当前做不到的事（不要承诺）

- **后台事件不能主动叫起 Agent，也不能弹系统通知。** `agent.trigger` 和 `agent.lite.send` 只能由
  打开着的插件界面（侧栏面板、整页、独立窗口或悬浮窗）调用；Worker 没有通知或触发对话的 Host
  调用。正确做法是后台把结果落库，用户打开插件或问 Agent 时再呈现。
- 应用未运行（已退出、关机）时不执行任何任务；不是系统服务，也不做开机自启承诺。
- 不能低于 60 秒轮询，不能自建无限补跑。
- 高频原始数据流（行情 tick、波形）仍按 `external-data-ingress.md` 聚合降采样，不要逐条走
  event channel。

## 7. 验证清单

- 不打开 UI、不发 Agent 消息，启用的 interval 任务到点执行并产生真实请求；
- 睡眠跨多个周期后唤醒，按 `catch_up` 最多补一次，cursor 连续、无重复同步；
- 事件通道断网重连后从 checkpoint 继续，重复事件被去重（`event.id` 为 `null` 的通道按业务 id 去重）；
- operation 抛错时事件保留：服务端重发同一个事件 id，或者停用再启用插件之后，这条事件再次投递，成功后不再重复投递；
- 禁用插件后，连接、任务和请求全部停止；在 Worker 授权页撤销 `events.connect` 后，连接当场断开；
- 删除凭据或断开 OAuth 后，之后的 `host.net.fetch` 以 `PLUGIN_CREDENTIAL_NOT_CONFIGURED` 或 `PLUGIN_OAUTH_NOT_AUTHORIZED`
  失败；**已经建立的事件连接不会因此断开**，要到下一次重连才因取不到凭据而失败；
- 详情页"后台任务"状态、失败次数和最近错误与实际一致；日志和错误中无凭据。
