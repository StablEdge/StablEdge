# Worker、安全和服务参考

## 两层 Worker

### Plugin Worker

- 随 `.seplugin` 声明和安装；
- 只服务当前插件；
- 每插件独立进程；
- 默认 `sandboxed_plugin`；需要本机系统能力时声明 `dev_unrestricted`（见“三档策略”）；
- 通过 Host Worker Broker 获取权限和 token。

### Global Worker Service

- 独立 `.seworker` 包、签名、安装和生命周期；
- 可被多个插件依赖：插件在 `required_services[]` 里按 `service_id` 加版本要求声明（见 `manifest.md`）；
- Plugin 只能声明依赖，不能静默下载安装、升级或替换；
- 服务不继承调用插件的全部权限。

只有共享、重型、版本独立的 OCR/媒体/模型能力适合 Global Worker。

**宿主没有服务包的打包工具。** `plugin_pack` 只打 `.seplugin`。要依赖的服务已经有人发布时，只写 `required_services[]` 并在
交付说明里告诉用户先装哪个服务包；要自己做服务包，只能按下文「服务包的格式」手工组包，只有源码、没有组出包时，按
SKILL.md 的验收规则只声明源码完成。能放进本插件 Worker 的能力不要做成服务。

## AI Runtime 不是第三层 Worker

`ai_runtime` 是 Host 托管的模型 companion：Host 会按签名声明拉取远端源码、建立 Python
环境，并在普通插件沙箱外启动进程。它不继承 Plugin Worker 的 sandbox、Broker 网络白名单
或 Global Worker Service 隔离承诺，因此不能把 companion 描述成“sandboxed worker”。

- manifest `ai_runtime` 与权限 `runtime.ai` 互为充要条件，缺一拒装；
- 安装来源只允许 Official，以及 debug 构建开发者模式中的 Developer；release 构建拒绝
  Developer，第三方 Publisher 一律拒绝；
- companion 入口必须来自 `contributions.resources` 中已哈希、已签名的资源（结构见
  `manifest.md` 的 “resources”）；
- Workspace 只能调用 manifest `endpoints.requests` 中具名请求，Host 按 fields、constants、
  confirmations、blobs 和 response 白名单收窄；
- companion 令牌只走 `STABLEDGE_RUNTIME_TOKEN`（兼容别名需在 manifest 声明），不得进入
  日志、KV、snapshot 或插件包。

需要跨插件共享、仍受 Worker Broker 管理的能力时使用 Global Worker Service；需要一方插件
托管模型运行时才使用 `ai_runtime`，二者不得互相替代。

## Worker Protocol 2.0

传输为有界 UTF-8 NDJSON JSON-RPC 2.0：

```json
{"jsonrpc":"2.0","id":"req-1","method":"worker.invoke","params":{"operation":"document.extract","input":{"blob_id":"blob-123"}}}
{"jsonrpc":"2.0","id":"req-1","result":{"output":{"text":"example"}}}
```

平台真源是 `plugin/protocol/worker-v2/registry.json`（作者机器上没有这个文件）；下面写的是宿主的
实际行为，与登记表不一致的地方以这里为准。

`worker.invoke` 的 `params` 固定有三个字段：`operation`、`input`、`context`（上面的例子省略了 `context`）。
`context` 是宿主写的调用方信息，不是权限依据：

| 字段 | 含义 |
| --- | --- |
| `plugin_id`、`plugin_version`、`worker_id` | 本插件和本 Worker |
| `origin` | 谁发起的这次调用：`surface`（界面）、`agent`、`trigger`（定时任务）、`event`（事件通道）、`channel`、`host`。只由宿主写，调用方伪造不了 |
| `workspace_id`、`workspace_instance_id`、`snapshot_version` | 界面发起时是那个界面的信息；Agent 带界面绑定调用时是绑定的那个界面会话（见「读 Agent 绑定的界面快照」）；其余情况可能是 `null` |
| `thread_id`、`stream_id`、`skill_name`、`user_id`、`worker_instance_id` | 可能是 `null`；界面发起时 `thread_id`、`stream_id` 是 `null` |

手写 Worker 从 `message.params.context` 读。官方 Node SDK **不把这个对象交给 operation**：SDK 传给 operation 的
第二个参数只有 `identity`、`signal`、`callHost`、`progress`（报进度用，见下文「报进度」），和这里的 `context`
不是一回事。全局服务收到的 `context` 是调用方插件的信息。

生命周期：

1. Host 创建隔离进程并提供一次性握手材料；
2. Host 发送 `worker.initialize`，`params` 是 `{ protocol_version, bootstrap_token, plugin_id,
   plugin_version, worker_id, available_services }`。`available_services` 恒为 `[]`，不要用它判断
   服务是否可用；Worker 必须在 30 秒内应答；
3. Worker 回显绑定身份、协议版本和方法；
4. Host 依次校验 `protocol_version`、`plugin_id`、`worker_id`、`features`、`methods` 五个
   字段后进入 ready（不校验插件 version / instance），报错里带的是第一个不合格的字段名；
5. 调用按方法 deadline 执行。**同一个 Worker 的调用严格串行**：每个 Worker 只有一个进程，界面、
   Agent、定时任务、事件通道发来的调用排成一队，前一次返回后才发下一次。清单里的
   `resource_limits.max_inflight` 只做校验（1–64），运行时不按它放开并发。一次慢调用会堵住
   后面所有调用，需要并行就在 Worker 内用 `worker_threads`，并让单次调用尽快返回；
6. UI 调 `worker.cancel(request_id)` 时，Host **中止该调用并终止整个 Worker 进程**，
   调用方收到 `PLUGIN_WORKER_CANCELLED`；Worker 侧**不会**收到 `$/cancelRequest`，
   下一次调用重新拉起进程（不计入崩溃预算）；
7. Host 当前**不发送** `worker.shutdown`，停止即终止进程；SDK 里的 shutdown 钩子不会
   被调用，临时资源要做到"进程被杀也不留脏状态"（写临时目录、幂等落盘）；
8. 崩溃与协议违规计入**崩溃预算**：同一 Worker（按 `plugin_id@version:worker_id`）
   5 分钟内退出满 3 次即 quarantine，Host 不再拉起，调用直接返回
   `PLUGIN_WORKER_QUARANTINED:<最后一次 stderr 尾部>`。超时**不**计入（进程保留）。
   预算是宿主内存态。隔离期间每来一次调用，宿主都会再记一次退出，所以反复重试只会把隔离往后拖：
   要连续 5 分钟没有任何调用才自动恢复。插件**停用 / 卸载 / 覆盖安装**、切换账号会立刻清零
   （`worker.cancel` 不清零）。开发迭代时改完 Worker 代码重新打包、覆盖安装一次，
   不要等 5 分钟，也不要把"修好了还报 QUARANTINED"误判成握手仍失败。停用期间授权只是暂停，
   重新启用后恢复（见 `delivery-troubleshooting.md`「停用只暂停授权」）。
9. 进程拉起后一直留着，宿主不做空闲回收。进程自己退出后，宿主要到下一次调用才发现：窗口内第 1 次退出等 250 ms、
   第 2 次等 500 ms 后重新拉起并继续这次调用，第 3 次进入上一条的 quarantine。

### 握手与健康应答的必填字段

手写 Worker（不用官方 Node SDK）时，`worker.initialize` 的 `result` 必须同时包含下列
字段，除 `runtime_version` 外缺任何一个 Host 都以 `PLUGIN_WORKER_HANDSHAKE_INVALID:<字段名>` 拒绝：

```json
{
  "protocol_version": "2.0",
  "plugin_id": "<原样回显 params.plugin_id>",
  "worker_id": "<原样回显 params.worker_id>",
  "methods": ["document.extract"],
  "features": [],
  "runtime_version": "<运行时版本，如 Node 的 process.version>"
}
```

- `runtime_version`（字符串）是协议 `worker-v2/registry.json` 要求的必填字段；Host 目前
  不校验它，缺了也不会被拒，但要照写。官方 Node SDK 默认填 `process.version`。`result`
  不允许出现协议以外的字段（`additionalProperties: false`），不要自行添加。

- `features` 是**必填数组**，这是手写 Worker 最常漏的字段。Host 只校验它是数组，**不读取
  其中的值**，也没有定义合法枚举；手写 Worker 写 `[]` 即可。官方 Node SDK 固定宣告
  `["cancel", "host-broker"]`，只是信息性标记，不代表 Host 会发送 `$/cancelRequest`——
  取消语义始终是终止进程（见上文生命周期第 6 条），不需要实现协作式取消。SDK 传给 operation
  的 `context.signal` 因此不会被触发，不要依赖它。
- `methods` 要求是数组、每一项是非空字符串；空数组能过握手，但之后任何业务 operation 都会被拒绝。
- `worker.health` 的 `result.status` 只接受 `ready` 或 `degraded`；`ok`、`healthy` 等
  自造值会被 `PLUGIN_WORKER_HEALTH_INVALID:<status>` 拒绝，`activation: on_startup` 的
  Worker 将无法进入就绪态。
- `activation: on_startup` 的 Worker 在启用插件时就被拉起：握手之后宿主发一次 `worker.health`，5 秒内没有应答按
  `PLUGIN_WORKER_TIMEOUT` 失败。启用时握手或这次健康检查失败，插件启用失败、状态变成 `failed`，界面看到的是
  `PLUGIN_WORKER_START_FAILED`，原因在 message 里。所以 `worker.health` 要立刻返回，不要在里面做初始化；`on_demand` 的
  Worker 启用时不拉起，问题要到第一次调用才暴露。
- **本电脑模式（`dev_unrestricted`）的 Worker 一律写 `activation: "on_demand"`。** 当前版本里写 `on_startup` 的话，
  启用时拉起的进程是按沙箱档启动的，之后的调用都复用这个进程，`child_process`、任意路径读写这些本电脑模式才有的能力
  都用不了；并且用户还没授本电脑模式时，插件启用失败（`PLUGIN_WORKER_START_FAILED`，message 是
  `PLUGIN_WORKER_POLICY_DENIED`）。
- 握手失败的进程会被 Host 回收，下一次调用重新拉起并计入退避预算；不要在收到
  `HANDSHAKE_INVALID` 后原地重试。

### Worker 退出与错误码

- Worker 在应答前关闭 stdout（启动即崩、未捕获异常、主动 `process.exit`）时，Host 返回
  `PLUGIN_WORKER_EXITED:<stderr 尾部>`；stderr 最后 8 行会原样带回（每行最多 240 个字符，用 ` | ` 连接），
  因此启动期的异常信息一定要写到 stderr，最关键的那句放在最后、写在一行里。
- 入口文件的扩展名决定运行时：`.py` 用 Python，`.js`、`.mjs` 用 Node，`.exe` 按可执行文件启动；整个 `entrypoint`
  路径里一个 `.` 都没有的（如 `payload/worker/main`）也按可执行文件启动。其他扩展名
  （包括 `.cjs`、`.ts`）返回 `PLUGIN_WORKER_RUNTIME_UNSUPPORTED`。优先用应用自带的 Node / Python，没有时才找
  系统 `PATH` 里的；都找不到时没有专用错误码，调用方拿到的是系统报错原文。
- Worker 可以拆成多个文件（Node ESM `import` 相对模块、Python `import` 同包模块），Host
  已为沙箱运行时关闭符号链接解析；包内不允许出现符号链接。
- 一次调用超时后 Host 会补发一次 3s 的 `worker.health` 判定活性：有应答即
  `PLUGIN_WORKER_TIMEOUT`，进程保留，迟到的应答按 request ID 丢弃，后续调用照常；
  **无应答**即 `PLUGIN_WORKER_UNRESPONSIVE`——事件循环已冻死（死循环、永不返回的同步
  调用），Host 终止进程，下一次调用按崩溃计入预算后重拉。收到 UNRESPONSIVE 先查
  Worker 里有没有阻塞主线程的同步操作，不要加大 `timeout_ms`。
- UI 侧（`stabledgePlugin.worker.*`）收到的错误对象里，`error.code` 就是上面这些稳定码
  （`PLUGIN_WORKER_CANCELLED`、`PLUGIN_WORKER_UNRESPONSIVE`……），`error.message` 是
  `CODE[:detail]` 全文；`PLUGIN_WORKER_FAILED` 只在 Host 拿到的是 OS 原文等非稳定码文本时
  作为兜底出现。按 `error.code` 分支即可，不要从 message 里正则抠码。
- Worker 自己返回的 JSON-RPC `error` 到界面侧统一呈现为
  `PLUGIN_WORKER_REMOTE_ERROR:<code>:<message>:<data>`，`code` 是数值（Agent 用 `plugin_worker` 调用时
  拿到的是脱敏、限长的摘要，见 `agent-interactions.md` 10.3）。官方 Node SDK 里 operation
  抛出的异常一律以 `-32000` 返回，`message` 是异常的 message（SDK 找不到 operation 时也是 `-32000`，
  `message` 以 `WORKER_METHOD_NOT_FOUND:` 开头）；`-32601`、`-32602` 这类数值只有手写
  Worker 自己返回时才会出现。经 Host 调一个没写进握手 `methods` 的方法，请求到不了 Worker，Host 直接返回
  `PLUGIN_WORKER_METHOD_NOT_DECLARED`。所以不要按数值区分业务错误：给异常的 message 定一个稳定前缀（如
  `QUOTA_EXCEEDED:说明`），界面按前缀判断；手写 Worker 可以用自定义 `data`。
- 传输层错误码（会终止该进程并计入崩溃预算）：`PLUGIN_WORKER_INVALID_RESPONSE`（stdout
  出现非 JSON 行，或应答帧多了未知顶层字段、缺 `id`、`id` 写成了数字，或 `error` 对象里有 `code`、`message`、
  `data` 以外的字段；`result` 和 `error` 都没有或两者都有时也报这个码，
  但只有本次调用失败、进程保留）、`PLUGIN_WORKER_INVALID_REQUEST`（Worker
  发给 Host 的请求帧不合法）、`PLUGIN_WORKER_RESPONSE_MISMATCH`（`jsonrpc` 不是 `"2.0"`）、
  `PLUGIN_WORKER_IO:<os error>`（管道读写失败）。
- 应答的 `id` 要把请求里的字符串原样写回。写成另一个字符串时不报错：宿主把它当成上一次调用迟到的应答丢掉，这次调用
  一直等到超时。手写 Worker 调用「总是超时」时先查这一点。
- 单帧（一行 NDJSON）上限 **32 MiB**。Worker 写出超限的行时只有本次调用以
  `PLUGIN_WORKER_FRAME_TOO_LARGE` 失败，进程保留；Host 的应答超限时改发 JSON-RPC error
  `WORKER_PAYLOAD_TOO_LARGE`（-32004）。大文件存成 Blob、用 `host.blob.read` 分块读（单块 ≤ 1 MiB），
  不要把正文塞进单帧。

### 报进度

处理一次 `worker.invoke` 的过程中，Worker 可以给发起这次调用的界面报进度：往 stdout 写一帧 `worker.progress`
通知（不带 `id`，宿主不应答）。帧要写成一行，下面为了好读拆开了：

```json
{
  "jsonrpc": "2.0",
  "method": "worker.progress",
  "params": { "request_id": "<这次 worker.invoke 帧的 id>", "progress": 0.5, "message": "第 3 页" }
}
```

接在 `walkthrough.md` 第 5 节的框架上，把调 operation 的那一行改成多传一个报进度的函数：

```javascript
// request 是这次 worker.invoke 的帧；request_id 原样用它的 id（字符串）。
const progress = (value, message) =>
  send({
    jsonrpc: "2.0",
    method: "worker.progress",
    params: { request_id: request.id, progress: Math.min(1, Math.max(0, value)), message },
  });
reply({ output: await operation(request.params.input ?? null, { progress }) });
```

```javascript
const OPERATIONS = {
  async "document.extract"(input, { progress }) {
    progress(0, "读取文件");
    const pages = await readPages(input.blob_id); // readPages、extractPage 是插件自己的函数
    for (let index = 0; index < pages.length; index += 1) {
      await extractPage(pages[index]);
      progress((index + 1) / pages.length, `第 ${index + 1} 页`);
    }
    return { pages: pages.length };
  },
};
```

宿主对这一帧的要求：

- `request_id` 必须是字符串，并且等于这次 `worker.invoke` 帧的 `id`；
- `progress` 必须是 0 到 1 之间的数（含两端）；
- `message` 可以不写，写了必须是字符串，不超过 1024 个字符；
- `params` 里不能有这三个以外的字段；
- 整帧不超过 65536 字节。

**不合格的帧只是被丢掉**：不报错，没有对应的错误码，这次调用不会因此失败，进程也不会被终止。所以进度没显示出来
时没有错误可查，先对照上面五条和下面的限制。

谁收得到、什么时候收不到：

- **只有界面发起的调用有进度**，而且只发给发起这次调用的那一个界面实例（面板、整页、插件窗口都算）。同一个
  插件的其他界面收不到；那个界面已经关掉的话直接丢弃，不补发。
- **Agent 看不到进度。** Agent、渠道、事件通道、定时任务发起的调用，进度一律被丢弃；宿主为顶栏项取文字而发起的
  调用也没有接收方。
- **已知限制，未验证**：创作模式预览里发起的调用、带 `entrypoint` 的顶栏项自己的界面发起的调用，能不能收到进度，
  这一版没有实机验证过。不要依赖这两处显示进度；进度条在装上插件后的面板、整页或插件窗口里做和测。
- 全局服务（按 `service_id` 调用的目标）发的进度这一版不转发。
- 处理 `worker.initialize`、`worker.health` 时发的进度帧被丢弃，进度只在处理 `worker.invoke` 期间有效。
- **限频**：每次调用每 100 ms 最多转发一条，多出的丢弃，最后一条不保证送到。界面要在调用返回时自己把进度置为
  完成，不要等最后一条进度。
- 报进度不延长调用的超时，也不改变取消的行为。

界面收到的是 `worker.progress` 事件，载荷里的 `request_id` 是界面那次调用的 id，和 Worker 写的这个不是同一个值，
订阅写法见 `sdk-reference.md` 2.1。

用官方 Node SDK 写的 Worker 不用自己拼帧：operation 第二个参数上有 `progress(value, message?)`。SDK 会先处理入参：
不是有限数按 0，超出范围的取 0 或 1，`message` 超过 1024 个字符时截断。SDK 的测试替身 `createMockWorker` 返回值上的
`progressReports` 记录每次报进度的原始入参（不取边界、不截断）。

## Worker 实现规则

- stdout 只写一行一个完整协议帧；
- 业务日志只写 stderr；
- 原样回传 request ID；
- `worker.initialize` 的 `methods` 必须是非空字符串组成的真实业务 operation 集合；官方
  Node SDK 从 `definition.operations` 生成并稳定排序。不得把 `worker.health`、
  `worker.invoke`、`worker.shutdown` 等生命周期 RPC 填入业务清单；Host 会缓存清单并在
  每次调用前校验。空数组表示仅生命周期 Worker，任何业务 operation 都会被拒绝；
- 不输出 banner、进度条、调试 print 或多行 JSON；
- **没有流式输出，进度用 `worker.progress` 报**：Worker 发给 Host 的通知帧（不带 `id` 的帧）里，Host 只处理
  `worker.progress`（见上文「报进度」），其他的直接丢弃。结果只能在调用返回时一次给出，长任务拆成多次调用或
  分页返回；
- **不起子进程**：沙箱 Node 以 Permission Model 启动（`child_process.*` 一律同步抛
  `ERR_ACCESS_DENIED`，`spawn`/`exec`/`execSync`/`fork` 无一例外）。这不只是"会被拒"：
  AppContainer 对 `CreateProcessW` 的真实行为是**永不返回**，Node 层不先拦下来的话整个
  事件循环会冻死，之后所有调用都超时、只有 `worker.cancel` / 停用能救。`trusted` 同样
  适用这条规则。需要外部工具链时，第三方插件的可行路径只有：把逻辑改写为纯 Node/Python
  代码或 `worker_threads`；调用已独立安装的 Global Worker Service（见下文“服务依赖”）；
  让用户自行运行本机 HTTP 服务，由 Surface `net.fetch` 访问；或确实需要本机系统能力时，
  把 Worker 声明为 `dev_unrestricted` 并由用户授予本电脑模式（见下文 `unrestricted`）。AI Runtime companion（见上文“AI Runtime 不是
  第三层 Worker”）只对 Official 来源开放，不是第三方的替代方案。不要在 Worker 里
  `execSync`；探测/负面测试也只能捕获 `ERR_ACCESS_DENIED`，不得把"抛错"当作前提之外的
  可能性来兜底；
- 不在主线程做任何可能长时间阻塞的同步调用（`*Sync` 文件 API 只用于小文件、同步网络
  不存在）；重活放 `worker_threads`（已放行）。Host 在超时后补一次 `worker.health`，
  主线程被占住就会被判 UNRESPONSIVE 并终止；
- 对未知 method 返回稳定错误；
- 取消即进程被终止（见上文生命周期第 6 条），不要依赖收到 cancel 通知再清理；
- 幂等方法不能因为重试重复提交副作用；
- 不把无界二进制或文件正文塞入 RPC；
- 不在环境、日志、KV 或错误中持久化 token。

## 三档策略

### `sandbox`

官方默认。AppContainer/Seatbelt 隔离失败即拒绝启动，不降级为裸进程。默认没有文件、
网络、Keyring、Tauri IPC 或其他插件数据权限。唯一例外是当前插件独占的
`{plugin data root}/{plugin_id}/data`：Host 通过 `STABLEDGE_PLUGIN_DATA_DIR` 提供路径，
Windows 仅给该目录 AppContainer read/write ACL，macOS Seatbelt 仅放行该目录读写。
插件可在其中使用 SQLite、LanceDB 或其他嵌入式数据库，但不得拼接或探测父目录、其他
插件目录；包目录仍只读。沙箱里 Host 还设置 `STABLEDGE_PLUGIN_INSTANCE_ID`、`STABLEDGE_PLUGIN_HANDSHAKE_TOKEN`
（与握手 `params.bootstrap_token` 同值，不要写进日志），命令行最后一个参数是 `--stabledge-plugin`。Windows 上
工作目录是入口文件所在目录，其他平台不保证；读包内文件一律用入口文件自身的路径拼，不要依赖相对路径。
Node Worker 额外以 Permission Model 运行：文件与 `worker_threads`
放行（边界由 OS 沙箱负责），`child_process` 关闭、原生 addon 与 WASI 不放行；
`process.permission.has("child")` 为 `false`。

### `trusted`

Manifest 可声明该策略，但安装页必须逐项展示并由用户明确批准。仍保留独立进程和 Broker，
目前没有比 `sandbox` 更宽的 Broker 能力，只是一个需要用户批准的档位标记；不是任意代码权限，
也不因插件签名而自动获批。

注意：`trusted` 与 `sandbox` 跑在同一个 AppContainer/Seatbelt 里、同样以 Node Permission
Model 启动，`child_process` 依旧关闭。需要起子进程（PowerShell、命令行工具）、模拟鼠标键盘、
访问任意路径或本机硬件的插件，声明 `trusted` 没有用，应改用下面的 `unrestricted`。

### `unrestricted`

界面上叫「本电脑模式」：Worker 不进沙箱，以用户的系统账户权限作为普通进程运行，可读写任意
文件、联网、启动子进程，没有内存 / CPU 上限。所有构建都可授予，不区分签名，条件是：

- 清单里该 Worker 声明 `"isolation": "dev_unrestricted"`；`sandboxed_plugin` Worker 不能被授予该档，
  请求它得到 `PLUGIN_WORKER_POLICY_DENIED`（宿主先校验授权、再比对 `isolation`）；反过来，
  `dev_unrestricted` Worker 以 `sandbox` 调用得到 `PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH`；
- 用户在插件详情或「设置 › 插件」里对这个 Worker 授予本电脑模式（强提示、须勾选确认）；
  安装或升级会清空授权，升级后需重新授予；
- 调用时请求 `unrestricted` 档。两条调用路径的缺省行为不同：
  - **Agent 路径**（`plugin_worker` 工具）：`policy` 可以省略，宿主按已启用插件的
    manifest 推导——`dev_unrestricted` 得 `unrestricted`，其余取该 Worker 的 `execution_policy`
    （声明了 `trusted` 就推导出 `trusted`）；插件未启用、manifest 读不到或 Worker 未声明时取
    `sandbox`，交给后续的声明校验拒绝。显式传的值原样使用；
  - **界面路径**（`stabledgePlugin.worker.invoke` / `invokeCancelable`）：直接调插件自己的
    本电脑模式 Worker、又没传 `policy` 时，宿主自动按 `unrestricted` 请求（缺省规则见 `sdk-reference.md` 3.1）；
  - 推导不等于授权：无论推导还是显式，宿主每次调用都校验用户授权，未授予时返回
    `PLUGIN_WORKER_POLICY_DENIED`；以错误档位调用（MISMATCH）与用户是否授权无关，只能改调用代码。
    宿主在 MISMATCH 码后附 `:明细`（声明的 `isolation` 与请求的档位），Agent 路径收到的是
    `{"error": "<码>:<明细>"}` 全文，按前缀判断，不要整串相等比较。

Manifest、签名、Skill、RPC 都不能让插件自行切换到该档。只有确实依赖系统能力时才声明
`dev_unrestricted`，并在插件说明里写清为什么需要、会访问什么；能用 Host Broker 完成的能力
不应要求本电脑模式。

本电脑模式的 Worker 是作为普通进程启动的，和沙箱里的启动方式有几处不同，写代码时要注意：

- **没有 `STABLEDGE_PLUGIN_DATA_DIR`**：Host 不给这个进程设置任何 `STABLEDGE_*` 环境变量。数据
  放哪里由插件自己决定（例如用户目录下的专用文件夹），并在插件说明里告诉用户；不要写进插件
  安装目录，覆盖安装会替换它。
- **工作目录是插件安装根目录**（`plugin.json` 所在目录），不是入口文件所在目录。读包内文件
  用入口文件自身的路径拼（Node 用 `import.meta.url`，Python 用 `__file__`），不要依赖相对路径。
- **Python Worker 每写一帧都要刷新 stdout**（`print(line, flush=True)`）：沙箱里 Host 用
  `python -I -u` 启动，输出不缓冲；本电脑模式不带这两个参数，输出到管道时默认整块缓冲，不刷新的话
  Host 收不到应答，表现为握手或调用超时。
- Node Worker 不带 Permission Model 参数，`child_process` 可用。

创作模式预览不读上面的安装授权：`dev_unrestricted` Worker 要在启动预览时勾选「本电脑模式」，只在
这一次预览里有效，没勾选时返回 `PLUGIN_WORKER_POLICY_DENIED`，不降级；`sandbox`、`trusted` Worker
在预览里都按沙箱运行。完整规则见 `delivery-troubleshooting.md`「创作模式预览」。

## 文件与 blob token

**把用户文件交给 Worker，当前只有 Blob 一条路。** `host.fs.stat` / `host.fs.read` 需要一个
`file_token`，而界面 SDK 和 Agent 工具都没有签发 `file_token` 的入口，插件拿不到它；不要按这两个方法
设计功能。可用的做法：

1. 界面用 `files.openFile`、拖放或 `storage.blob.put` 得到 `blob_id`；
2. 调 Worker 时只传 `blob_id`；
3. Worker 用 `host.blob.read` 分块读（见下文「Host Broker 调用」，Worker 要自己获授 `storage.blob`）。

```javascript
// Worker 内：按 1 MiB 分块读完一个 Blob。callHost 的写法见下文「Host Broker 调用」的「调用的帧格式」
async function readBlob(blobId) {
  const chunks = [];
  let offset = 0;
  for (;;) {
    const { data_base64, eof } = await callHost("host.blob.read", {
      blob_id: blobId, offset, length: 1024 * 1024
    });
    const chunk = Buffer.from(data_base64, "base64");
    chunks.push(chunk);
    offset += chunk.length;
    if (eof) break;
  }
  return Buffer.concat(chunks);
}
```

宿主内部对 `file_token` 的规则（供理解错误码，插件当前用不到）：token 绑定插件、版本、Worker 和
Worker 实例，有效期最长 15 分钟，带字节预算；只接受相对路径，拒绝绝对路径、`..` 和符号链接；插件停用或
撤权时整体吊销，账号切换时全部清空；调用 Global Service 时，`input` 里任意层级名为 `file_token` 的
字符串会被 Host 换成绑定给该服务的新 token，原 token 随即作废。过期返回
`PLUGIN_WORKER_FILE_TOKEN_EXPIRED`，不认识返回 `PLUGIN_WORKER_FILE_TOKEN_INVALID`。

## 网络

Worker 不获得裸 socket。`net.fetch` 由 Host 代理并限制：

- 该 Worker 必须获授 `net.fetch`（否则 `PLUGIN_WORKER_PERMISSION_DENIED`）；只允许 `http` /
  `https`（否则 `PLUGIN_HOST_NET_DENIED`）；
- 当前运行时**不按** `scope.domains` / `scope.methods` 拦截，也不限制端口；
  scope 只用于安装页展示，仍应如实填写实际访问范围；
- 访问本机、局域网、链路本地地址需要该 Worker 另获 `net.local`，否则返回
  `PLUGIN_HOST_NET_PRIVATE_TARGET`；云元数据地址始终拒绝（规则见 `network-host-services.md` 2.1）；
- 不传 `response_type` 时按 Base64 返回旧格式，和界面侧缺省 `text` 不同；始终显式传
  `response_type`（返回结构见 `network-host-services.md` 第 3 节）；
- header 与凭据注入：带 `credential_refs` 时目标必须是 https 且在凭据 `allowed_origins` 内
  （否则 `PLUGIN_CREDENTIAL_ORIGIN_DENIED`）；
- 不跟随 redirect；
- 响应上限：内联 20 MiB，Blob 32 MiB；超时由 Host 夹紧。

Host 注入的 Authorization/Cookie 不返回 Worker。日志不得记录完整 query、凭据或响应正文。
Worker 用 `host.net.fetch` 调用（帧格式和 `callHost` 写法见下文「Host Broker 调用」）；对应权限必须归属真实 Worker
id，不能复用 Surface 的 `worker: "host"` grant。持续高频数据应在 Worker 内聚合、窗口化后
有界返回，详细入口见 [external-data-ingress.md](external-data-ingress.md)。

## Host Broker 调用

Worker 能调的 Host 方法只有 14 个：`host.fs.stat`、`host.fs.read`、`host.net.fetch`、
`host.service.invoke`、`host.blob.read`、`host.blob.delete`、`host.kv.get`、`host.kv.set`、
`host.kv.delete`、`host.kv.list`、`host.agent.context.get`、`host.schedule.upsert`、
`host.schedule.remove`、`host.schedule.pause`（`host.schedule.*` 的用法见 `background-events.md`）。
列表以外的 `host.*` 方法返回 `PLUGIN_WORKER_HOST_METHOD_NOT_ALLOWED`。它们不是通用 RPC，各自的前提不同：

| 方法 | 前提 |
| --- | --- |
| `host.net.fetch` | 该 Worker 获授 `net.fetch`；本机或局域网目标还要 `net.local`；`response_type: "blob"` 还要 `storage.blob` |
| `host.blob.read`、`host.blob.delete` | 该 Worker 获授 `storage.blob` |
| `host.kv.get` / `set` / `delete` / `list` | 该 Worker 获授 `storage.kv` |
| `host.agent.context.get` | 该 Worker 获授 `agent.context`，且本次调用是 Agent 带界面绑定发起的 |
| `host.service.invoke` | 该 Worker 获授 `service.invoke`，且服务已在 `required_services[]` 登记给这个 Worker |
| `host.schedule.upsert` / `remove` / `pause` | 不需要授权；只能操作清单里绑在本 Worker 上的 trigger |
| `host.fs.stat`、`host.fs.read` | 需要 `file_token`，插件当前拿不到（见上文「文件与 blob token」） |

权限不足返回 `PLUGIN_WORKER_PERMISSION_DENIED`；调了表外的方法返回
`PLUGIN_WORKER_HOST_METHOD_NOT_ALLOWED`；缺必填参数返回 `PLUGIN_WORKER_PARAM_REQUIRED:<参数名>`。

**Worker 没有发布快照或给界面发事件的方法。** Worker 获授 `agent.context` 后只能读界面已发布的快照
（见下文「读 Agent 绑定的界面快照」）；Worker 获授 `agent.events` 后不是多一个可调的方法，而是由宿主
把 Agent 对插件的动作推给它（见下文「接收 Agent 事件」），上面 14 个方法都不用它。Worker 的 KV 是它自己的
（见下文「Worker 私有 KV」）：界面用 `storage.set` 存的 KV，Worker 读不到；Worker 用 `host.kv.set` 存的，
界面也读不到。两边要共用数据，由界面读出来放进 `worker.invoke` 的 `input`；Worker 要改界面的数据，就把新值
放在返回结果里，由界面去写。

### 调用的帧格式（手写 Worker）

用户机器上没有可以 `import` 的 Worker SDK，插件创建模式下的 Worker 都是手写协议（框架见 `walkthrough.md`
第 5 节）。本手册示例里的 `callHost(method, params)` 是下面这个要自己写的小函数，它收发这两种帧：

```json
{"jsonrpc":"2.0","id":"h1","method":"host.blob.read","params":{"blob_id":"blob-123","offset":0,"length":1048576}}
{"jsonrpc":"2.0","id":"h1","result":{"data_base64":"...","eof":true}}
```

第一行是 Worker 写到 stdout 的请求，第二行是 Host 写到 Worker stdin 的应答。失败时应答是
`{"jsonrpc":"2.0","id":"h1","error":{"code":-32010,"message":"..."}}`。规则：

- 请求帧顶层只能有 `jsonrpc`、`id`、`method`、`params` 四个键，**`id` 必须是字符串**。多写别的键、`id` 写成
  数字、`jsonrpc` 不是 `"2.0"`，Host 都按 `PLUGIN_WORKER_INVALID_REQUEST` 处理：外层这次调用失败，Worker 进程
  被终止。不带 `id` 的帧是通知，Host 不应答；通知里只有 `worker.progress` 会被处理（见上文「报进度」）。
- `id` 由 Worker 自己生成，每次不同，并且不要和 Host 发来的请求 `id` 相同（加个自己的前缀，如 `h1`、`h2`）。
  stdin 上带 `method` 的行是 Host 的请求，不带 `method`、`id` 是自己发出去的那个的行是 Host 的应答，按这个分流。
- **只能在处理 `worker.invoke` 期间调**，并且要等到应答后再写自己的 `result`。握手和 `worker.health` 期间调，得到
  `PLUGIN_WORKER_HOST_CALL_NOT_AVAILABLE`；调用返回之后再发的请求没有人接。不要用定时器在后台调 Host。
- Host 调用的耗时算在外层 `worker.invoke` 的超时里。
- 不需要带任何 token。
- 错误的 `code` 一律是 `-32010`，没有 `data`。`message` 可能是单独一个码（`PLUGIN_WORKER_PERMISSION_DENIED`），
  也可能是 `码:说明`（`PLUGIN_WORKER_PARAM_REQUIRED:blob_id`），还可能是几段拼起来的串。取第一个冒号之前的部分
  当码，不要整串相等比较。
- Host 的应答超过 32 MiB 时改回 `code` 为 `-32004` 的错误；大数据按块读。

接在 `walkthrough.md` 第 5 节的 Worker 框架上，最少要加这些：

```javascript
const pending = new Map();
let hostSeq = 0;

function callHost(method, params) {
  const id = `h${++hostSeq}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

// 在逐行读 stdin 的回调开头先分流：没有 method 的行是 Host 对 callHost 的应答。
function takeHostReply(message) {
  if (message.method !== undefined || !pending.has(message.id)) return false;
  const waiter = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) {
    const text = String(message.error.message ?? "HOST_CALL_FAILED");
    const error = new Error(text);
    error.code = text.split(":")[0];
    waiter.reject(error);
  } else {
    waiter.resolve(message.result);
  }
  return true;
}
```

用法：在那个框架里 `request = JSON.parse(line)` 之后加一行 `if (takeHostReply(request)) return;`，再往下按
`request.method` 处理 Host 的请求；`OPERATIONS` 里的业务函数写成 `async`，在里面 `await callHost(...)`（框架已经
`await operation(...)` 之后才写 `result`）。因为同一个 Worker 的调用严格串行，同一时刻只会有一次
`worker.invoke` 在处理。

`host.blob.read` / `host.blob.delete` 需要该 Worker 自己获授 `storage.blob`：在
`requested_permissions` 里按 Worker id 声明 `{ "permission": "storage.blob", "worker": "<worker id>" }`，
安装后由用户在 Worker 授权页授予；安装时不会自动授给 Worker，未授予时返回
`PLUGIN_WORKER_PERMISSION_DENIED`。`host.blob.read` 按 `{ blob_id, offset, length }` 分块读，单块
`length` ≤ 1 MiB，返回 `{ data_base64, eof }`（读法示例见上文「文件与 blob token」）。能读到的范围：

- 宿主为**该 Worker** 创建的 Blob（例如 `host.net.fetch` 以 `response_type: "blob"` 取回的响应）；
- 同插件界面用 `storage.blob.put` 存的 Blob——界面可以只把 `blob_id` 传给 Worker，
  不必手工分块（见 `sdk-reference.md` 3.3）；
- 同插件其他 Worker 的 Blob、编辑器会话的文档 Blob、其他插件的 Blob 一律读不到，返回
  `PLUGIN_WORKER_BLOB_NOT_FOUND`（不区分是否存在）。

`host.blob.delete` 只能删本 Worker 自己的 Blob；对界面存的 Blob 调用返回
`PLUGIN_WORKER_BLOB_NOT_FOUND`，Blob 保留，仍由界面 `storage.blob.delete` 管理。
调用返回值必须保持 JSON 有界；文件正文和大型二进制使用 token/Blob，不进入 NDJSON 帧。

### Worker 私有 KV

`host.kv.*` 需要该 Worker 自己获授 `storage.kv`：按 Worker id 声明
`{ "permission": "storage.kv", "worker": "<worker id>" }`，安装后由用户在 Worker 授权页授予；安装时不会
自动授给 Worker，未授予时返回 `PLUGIN_WORKER_PERMISSION_DENIED`。按 Worker id 声明的 `storage.kv` 同时也
授给界面，界面的 `storage.get/set` 照常可用。

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `host.kv.get` | `{ key }` | `{ value }`，键不存在时 `value` 为 `null`；存过 `null` 的键读出来也是 `null`，两者分不出，要区分就存一个对象，或用 `host.kv.list` 看键在不在 |
| `host.kv.set` | `{ key, value }`，`value` 是任意 JSON | `{ stored: true }` |
| `host.kv.delete` | `{ key }` | `{ deleted }`，键本来就不存在时为 `false`，不算错误 |
| `host.kv.list` | `{ prefix?, cursor?, limit? }` | `{ items: [{ key, size_bytes, updated_at }], next_cursor }` |

- 键名 1–128 字节，只能用 `[A-Za-z0-9._-]`，否则返回 `PLUGIN_WORKER_KV_KEY_INVALID`。`host.kv.list` 的
  `prefix`（非空时）和 `cursor` 也按这条规则检查。
- `key` 缺失或不是字符串、`host.kv.set` 没带 `value`、`prefix` 或 `cursor` 不是字符串，返回
  `PLUGIN_WORKER_PARAM_REQUIRED:<参数名>`。
- `host.kv.list` 按键名升序返回，只给键名、大小（字节）和更新时间（Unix 秒），不给值。`prefix` 按字面量
  匹配；`limit` 默认 100、最大 500，传更大的数按 500 取，不报错；`next_cursor` 不为 `null` 时原样传回
  `cursor` 取下一页。
- 每个 Worker 一份，同插件其他 Worker、界面都读不到；数据存在当前登录账号名下，换一个账号登录读不到。和界面 KV 一样，
  卸载时选了清除数据才删除。
  数据按「插件 id + Worker id」存，不带版本号：升级插件后数据还在；改了 `workers[].id` 或删了这个 Worker，
  原来的数据就读不到了，但仍算在 256 MiB 总量里，直到卸载时选清除数据。不要改已发布 Worker 的 id。
- Global Service 的进程不能用这组方法，调用返回 `PLUGIN_WORKER_PERMISSION_DENIED`：授权是按插件的
  Worker 记的，服务进程没有对应的授权项。
- 其余存储失败返回 `PLUGIN_WORKER_KV_STORAGE_FAILED`（后面可能带 `:list`、`:stored value` 这样的说明），是宿主一侧读写
  出错，不是参数问题。Worker 收到的错误里没有「可不可以重试」的标记，这个码按可以稍后重试处理，连续失败就停下来报给用户。
- 单项上限 8 MiB，超出返回 `PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE`；每个插件的 KV 总量 256 MiB，与界面 KV
  合计，超出返回 `PLUGIN_WORKSPACE_KV_TOTAL_QUOTA_EXCEEDED`。大文件和二进制存 Blob，KV 里只放 `blob_id`。

### 读 Agent 绑定的界面快照

Agent 带着界面绑定调 Worker 时，Worker 在处理这次调用期间可以用 `host.agent.context.get`（参数 `{}`）
读到绑定的那个界面会话里界面用 `context.publish` 发布的最新快照，不必让 Agent 把快照再抄一遍放进
`input`。不用预先判断这次调用有没有绑定（官方 Node SDK 不把 `context` 交给 operation），直接调，按错误码处理。

**必须有退路。** 最常见的拿不到快照的情况：用户没开着面板时 Agent 走的是无界面绑定（activation），
返回 `:not_agent_binding`。面板开没开
不由插件决定，所以拿不到时 Worker 要改用 `input` 里的数据，包内 Skill 也要告诉 Agent：没有打开面板时，
把需要的字段放进 `input`。

- 前提：按 Worker id 声明 `{ "permission": "agent.context", "worker": "<worker id>" }`，安装后由用户在 Worker
  授权页授予；未授予时返回 `PLUGIN_WORKER_PERMISSION_DENIED`。`agent.context` 是 Workspace 作用域权限，
  按 Worker id 声明同时也授给界面，`context.publish` 与包内 Skill 的要求不变（见 `manifest.md`）。
- Worker 授权页的权限名旁标着「需重新确认」时，这项授权对 Worker 不生效，调用仍返回
  `PLUGIN_WORKER_PERMISSION_DENIED`；用户点权限名重新授予一次即可。界面这一侧的 `agent.context` 不受影响。
- 返回 `{ thread_id, workspace_id, workspace_instance_id, snapshot_version, skill_name, snapshot }`，
  `snapshot` 是 `{ version, value, published_at, size_bytes }`，`published_at` 是 Unix 秒。`snapshot_version` 是 Agent 发起调用时看到的
  版本，`snapshot.version` 是此刻最新的版本；二者不同说明界面之后又发布过，由 Worker 自己决定按哪一版处理。
- 只有绑定信息和界面自己发布的内容，没有对话正文；快照里本来就不该放凭据。
- 界面、渠道、事件、定时等来源的调用，或 Agent 没带界面绑定时，返回
  `PLUGIN_WORKER_CONTEXT_UNAVAILABLE:not_agent_binding`；绑定的界面已关闭或过期是 `:session_expired`；界面不再
  获授 `agent.context`、界面重开后快照从头计数是 `:binding_revoked`。读得太频繁（与界面 `context.get` 共用每会话
  每分钟 600 次）返回 `PLUGIN_WORKSPACE_RATE_LIMITED`，稍后可重试。快照存储读不出来是 `:storage`。只按冒号前的
  码判断，没列出的 detail 按暂时读不到处理，走上面的退路。
- Global Service 进程里用不了：服务进程的宿主调用身份是 `service:<服务 id>`，拿不到 `agent.context` 授权，
  返回 `PLUGIN_WORKER_PERMISSION_DENIED`。
- 预览里 Agent 不能绑定界面，Worker 即使获授 `agent.context`，调这个方法也只会拿到
  `PLUGIN_WORKER_CONTEXT_UNAVAILABLE`。

### 接收 Agent 事件

宿主把 Agent 对本插件的动作以 `worker.invoke`（`operation` 为 `control.agent_event`，`context.origin` 为
`host`）推给 Worker，Worker 不必轮询界面就能知道 Agent 开始了一轮、执行了哪个动作、截图有没有成功。

- 前提有三条，缺一条就收不到，也不报错：该 Worker 在 `workers[].host_only_methods` 里声明
  `"control.agent_event"`；握手的 `methods` 里也列出它；按 Worker id 声明
  `{ "permission": "agent.events", "worker": "<worker id>" }` 并由用户在 Worker 授权页授予。
  授予时确认框会告诉用户：可看到打开本插件面板的对话，以及每轮开始的时间。
- 和上一节的 `agent.context` 一样：`agent.events` 在 Worker 授权页标着「需重新确认」时，用户重新授予之前
  一条事件都不发。
  `host_only_methods` 里的方法只有宿主能调，Agent、界面调它会被以 `PLUGIN_WORKER_HOST_ONLY_METHOD` 拒绝。
- 只对有界面的插件有用：三种事件都要求 Agent 带着本插件的界面绑定（`turn_started` 看本轮绑定，
  `invoke_action`、`capture_view` 本身就要界面绑定）。只有 Worker 和 Skill 的插件声明了也一条都收不到。
- `input` 是 `{ event, thread_id, stream_id, at, data, dropped_count }`，`at` 是 Unix 秒。`event` 有三种：

| `event` | 何时发 | `data` |
| --- | --- | --- |
| `turn_started` | Agent 带着本插件已打开的界面开始一轮；面板没开、只有后台绑定的轮次不发 | `{ binding_kind }`，目前固定为 `surface` |
| `action_result` | Agent 的 `invoke_action` 有了结果 | `{ action, request_id, applied, snapshot_version, error_code }`，未生效时 `error_code` 为 `PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED` |
| `capture_result` | Agent 的 `capture_view` 有了结果 | `{ provider_id, request_id, captured, reason }`，超时时 `reason` 为 `timed_out` |

- 只有摘要：没有对话正文、动作参数、截图路径或图片。`action`、`provider_id` 最多 128 个字符。
  `capture_result` 的 `stream_id` 为 `null`。本轮结束仍由 `control.turn_end` 通知，这里不再发。
- `turn_started` 不等于 Agent 要用本插件：它只说明这条对话里本插件的面板开着，这一轮 Agent 可能完全
  不碰它。
- 没收到不代表没调用过。`action_result` 只在动作生效或快照没更新这两种结局发，`capture_result` 只在
  成功和超时时发；任务门禁拒绝、绑定校验失败、动作超限、界面已关等其他失败不发。只有 Agent 的
  `capture_view` 才发 `capture_result`，界面自己发起对话时带的截图不发。
- 尽力送达：只发给已经在运行的 Worker 进程（不为发事件拉起进程），超时 2 秒，不重试、不排队；
  Worker 正在处理别的调用时这条直接丢弃。每个 Worker 每秒最多 10 条，超出的丢弃。丢弃的条数记在下一条
  送到的事件的 `dropped_count` 里。需要可靠数据时让界面或 Agent 把内容放进 `worker.invoke` 的 `input`。
- 处理要快：只记内存或写 KV，不要在里面做网络请求等长耗时操作。处理期间这个 Worker 被占着，
  界面和 Agent 对它的调用都在后面排队；超过 2 秒且连健康检查都不回应（同步操作卡住了事件循环），
  进程会被终止。返回值宿主不读，返回 `{ ok: true }` 即可。
- 预览里 Agent 不能绑定、不能调预览插件的动作，收不到这些事件。

### 接收本轮结束通知

Agent 的一轮对话结束时，宿主给**这一轮里被 Agent 调用过的** Worker 发一次 `worker.invoke`，`operation` 为
`control.turn_end`，`context.origin` 为 `host`，`context.thread_id`、`context.stream_id` 是这一轮的。用来清理这一轮留下的
临时状态（临时文件、缓存的中间结果、占着的外部资源）。

- 前提两条，缺一条就收不到，也不报错：该 Worker 在 `workers[].host_only_methods` 里声明 `"control.turn_end"`；握手的
  `methods` 里也列出它。**不需要任何权限**，和 `control.agent_event` 不同。
- `input` 是 `{ "reason": "completed" }`，`reason` 取 `completed`（正常结束）、`cancelled`（用户中止）、`error`（出错结束）。
  返回值宿主不读，返回 `{ ok: true }` 即可。
- 只通知 Agent 用 `plugin_worker` 调用过的 Worker。这一轮里只被界面、定时任务、事件通道调用过的 Worker 不通知；Agent
  只做了界面动作（`invoke_action`）、没调 Worker 的轮次也不通知。一轮里调了多次只通知一次。
- 尽力送达，不能当成一定会来：只发给还在运行的进程（不为它拉起进程），超时 2 秒，不重试；Worker 正被别的调用占着时，
  宿主最多等 3 秒，等不到就放弃这次通知。所以临时状态还要有自己的过期清理（按时间，或在下一次调用开头清上一轮的）。

## 服务依赖

```json
{
  "service_id": "com.stabledge.ocr",
  "version": "^1.0.0",
  "worker": "main",
  "optional": true
}
```

- 必需服务（没写 `optional: true`）没装、装的版本都不满足版本要求，或装了但没启用：启用插件时被
  `PLUGIN_DEPENDENCY_BLOCKED` 拦下，message 写明是哪几个服务；先启用服务再启用插件，不用重装插件。服务清单的 `version`
  和 `api_version` 主版本号不一致时也在这里被拦，message 却是「必需服务已安装但未启用：<id> <版本>，请先启用该服务」，
  这时启用服务没有用，要服务作者改清单（见下文「服务包的格式」）；
- 调用时服务没装、没启用或版本不满足：`GLOBAL_WORKER_DEPENDENCY_MISSING`。Worker 里调
  `host.service.invoke` 时，服务没在 `required_services[]` 里登记给本 Worker 也是这个码；缺
  `service.invoke` 授权是 `PLUGIN_WORKER_PERMISSION_DENIED`；
- 服务清单没声明这个方法是 `GLOBAL_WORKER_METHOD_NOT_DECLARED`，服务握手时没报这个方法是
  `GLOBAL_WORKER_METHOD_NOT_DECLARED_BY_RUNTIME`；
- optional 缺失：调用同样得到 `GLOBAL_WORKER_DEPENDENCY_MISSING`，插件要自己走本地 fallback；
- `host.service.invoke` 的参数是 `{ service_id, method, input? }`，成功返回 `{ output }`。全局服务自己不能再调
  `host.service.invoke`，调了返回 `PLUGIN_WORKER_HOST_METHOD_NOT_ALLOWED`。这条路径不能传超时，固定 30 秒，而且算在本次
  `worker.invoke` 自己的超时里；创作模式预览里这个调用一律被拒；
- 服务在自己的清单里声明了 `execution_policy: "unrestricted"` 时，用户还要为「本插件这个 Worker + 该服务」单独授权，
  没授权时调用返回 `PLUGIN_SERVICE_POLICY_NOT_GRANTED`（规则见 `sdk-reference.md` 3.1）；
- 装了多个版本时，宿主解析依赖取满足版本要求的最高版本；singleton 冲突只在用户启用服务那一步报
  （`GLOBAL_WORKER_SINGLETON_CONFLICT`，显示在能力中心），插件运行时碰不到；
- 界面 `worker.invoke` 带 `service_id` 时，它必须在 `required_services[]` 里登记、且该条的
  `worker` 就是本次调用的 Worker，否则 Bridge 直接以 `PLUGIN_WORKER_DEPENDENCY_MISSING` 拒绝、
  不会启动 Worker；修法是把依赖补进 manifest 后重新打包安装，不要重试；
- 界面只传 `{ service_id }`（不传 `worker_id`）时，SDK 用当前 Surface 的默认 Worker 补上
  `worker_id`：面板、窗口取所用 workspace 的 `workspaces[].worker`（整页复用工作区会话）。顶栏是例外：
  顶栏里的 `worker.invoke` 只能调本项 `topbar_items[].worker`，并且宿主不传 `service_id`，所以顶栏里
  调不了全局服务，只能调这个 Worker 自己的方法。所以该 service 在 `required_services[]` 里登记的 `worker` 必须
  正好是这个默认 Worker，否则同样是 `PLUGIN_WORKER_DEPENDENCY_MISSING`；service 绑在别的 Worker 上
  时显式传 `{ worker_id: "<该 Worker>", service_id }`。workspace 没写 `worker` 时没有默认 Worker，
  只传 `service_id` 会以 `PLUGIN_WORKSPACE_INVALID_REQUEST`（`worker_id must be a string`）拒绝。
  编辑器标签里不能调 Worker（见 `windows-surfaces.md` 第 7 节）。

升级没有“等在途调用结束、新版握手成功再切换”的过程，不要按平滑升级设计：

- 插件包覆盖安装时，旧 Worker 进程被直接停掉，在途调用失败；装完插件回到停用状态，要重新启用；
  运行档位授权按升级规则重置，Worker 授权页授过的权限宿主不改动（见 `delivery-troubleshooting.md`
  「升级、降级与重装」）；
- 服务包（`.seworker`）安装是：预检、验签、解压到临时目录并校验哈希、替换目录（失败还原旧目录）、
  以停用状态登记，启用要用户操作。例外：覆盖安装一个**同版本、原来就启用着**的服务时，宿主先停掉它的进程，装完自动恢复
  启用。装了新版本号的服务包，新版本是停用的，要用户去启用。

所以 Worker 要做到随时被杀也不留脏状态，持久化数据要能被新版本读懂。

### 服务进程怎么运行

写服务、或者排查「调服务很慢、偶尔失败」时要知道的宿主行为：

- 服务进程在第一次被调用时才拉起，之后一直留着，没有空闲退出；用户停用服务、同版本覆盖安装时停掉。
- **所有调用方共用一个进程，调用严格串行。** 多个插件同时调同一个服务时排成一队，`resource_limits.max_concurrency` 只做
  校验、不放开并发。一次慢调用会堵住别的插件。
- 单次调用超时默认 30 秒。界面和 Agent 调用可以传 100–120000 毫秒；Worker 经 `host.service.invoke` 调用时固定 30 秒。
- **取消一次服务调用，会停掉这个服务的全部进程**，别的插件正在进行的调用也跟着失败。不要把取消当成常规手段，服务方法
  要自己做到能快速返回。
- 5 分钟内崩溃满 3 次，服务被隔离，之后的调用返回 `GLOBAL_WORKER_DEPENDENCY_MISSING`，和没装一样。和插件 Worker
  不同，服务的隔离状态是存下来的：过 5 分钟、重启应用都不会恢复，要用户重新启用这个服务。
- 握手时宿主发来的 `plugin_id` 是 `service:<service_id>`，`worker_id` 是 `<service_id>`，服务必须原样回显，其余握手规则
  同上文「握手与健康应答的必填字段」。`worker.invoke` 的 `context` 是调用方插件的信息。
- 启用了同一个 `service_id` 的多个版本时，宿主在主版本号相同的里面按**版本号的文本顺序**取最大的那个（`1.9.0` 排在
  `1.10.0` 前面），不看调用方声明的版本要求。同一个服务只启用一个版本最稳妥。
- 服务进程没有数据目录（没有 `STABLEDGE_PLUGIN_DATA_DIR`），也拿不到任何授权：`host.kv.*`、`host.net.fetch`、
  `host.blob.*`、`host.agent.context.get` 一律 `PLUGIN_WORKER_PERMISSION_DENIED`。所以调用方的 `blob_id` 服务读不了，
  `file_token` 插件当前又拿不到（见上文「文件与 blob token」）：服务要用的数据只能由调用方 Worker 读出来放进 `input`，
  体积受 Worker 单帧 32 MiB 的限制（见「Worker 退出与错误码」）。大文件处理目前不适合放在服务里。

### 服务包的格式

服务包是一个 zip 文件（扩展名 `.seworker` 或 `.zip`），根目录放清单 `worker.json`，其余文件必须和清单 `files` 里列的
**完全一致**：多一个、少一个、有重复条目或符号链接都拒装（`GLOBAL_WORKER_CLOSED_FILE_SET_VIOLATION`）。包 ≤ 512 MiB，
文件 ≤ 4096 个，解压后合计 ≤ 1 GiB，`worker.json` ≤ 256 KiB。

```json
{
  "schema_version": 1,
  "service_id": "com.example.ocr",
  "name": "Example OCR",
  "version": "1.2.0",
  "api_version": "1.0.0",
  "protocol_version": "2.0",
  "entrypoint": "main.mjs",
  "runtime": "node",
  "singleton": false,
  "methods": ["ocr.recognize"],
  "permissions": [],
  "resource_limits": { "memory_mb": 512, "cpu_percent": 50, "max_concurrency": 1 },
  "platforms": ["windows-x64"],
  "files": { "main.mjs": "<这个文件的 SHA-256，64 位十六进制>" },
  "publisher": "Example",
  "publisher_key_id": "dev",
  "signature": ""
}
```

| 字段 | 规则 |
| --- | --- |
| `schema_version` | 只能是 `1` |
| `service_id` | 写成 3–128 位、小写字母开头、只含小写字母、数字、`.`、`-`。服务清单自己的校验更松（还收大写字母和 `_`），但插件的 `required_services[].service_id` 只收前一种写法，用了大写或 `_` 的服务没有插件能依赖 |
| `version`、`api_version` | 完整的三段版本号。**两者的主版本号必须相同**（如 `2.3.0` 配 `2.0.0`），改了不兼容的接口就两个一起升主版本号。宿主登记服务时记的是 `api_version` 的主版本号，插件这边却按依赖解析到的 `version` 的主版本号去找。两者不一致时：把它列为必需依赖的插件启用不了（`PLUGIN_DEPENDENCY_BLOCKED`，message 说的是「已安装但未启用」）；列为可选依赖的插件调用时返回 `GLOBAL_WORKER_DEPENDENCY_MISSING` |
| `protocol_version` | 只能是 `"2.0"` |
| `entrypoint` | 包内相对路径，必须是 `files` 里的一项；路径用 `/`，不能有 `\`、`..` |
| `runtime` | `python`、`node`、`executable` 三选一（服务按这个字段选运行时，不看扩展名） |
| `singleton` | 可选，默认 `false`；为 `true` 的版本，在同一个 `service_id` 已有别的版本启用着时启用不了（`GLOBAL_WORKER_SINGLETON_CONFLICT`） |
| `methods` | 1–128 项，每项 1–128 位，只含字母、数字、`.`、`_`、`-`。调用的方法既要在这里，也要在握手 `methods` 里 |
| `permissions`、`platforms` | 必须写（字符串数组，可以为空），宿主目前只保存、不按它们做任何判断 |
| `resource_limits` | 三项都必填：`memory_mb` 64–8192、`cpu_percent` 1–100、`max_concurrency` 1–64，越界报 `GLOBAL_WORKER_INVALID_LIMITS` |
| `execution_policy` | 可选，`sandbox`（默认）、`trusted`（运行时和 sandbox 一样）、`unrestricted`（要用户按调用方单独授权） |
| `files` | 「路径 → SHA-256」，不能为空，不包含 `worker.json` 自己 |
| `publisher`、`publisher_key_id`、`signature` | 都必须写。`publisher_key_id` 不能为空，只含字母、数字、`.`、`_`、`-` |

上面的例子是开发者模式用的写法（不验签，见下）。上表的取值规则不满足时报 `GLOBAL_WORKER_INVALID_MANIFEST`；不是 zip、
包里没有 `worker.json`、JSON 解析不了、缺必填字段、多了不认识的字段、版本号不合规时，报的是 `PLUGIN_WORKER_FAILED`，
原因在 message 里。文件内容和 `files` 里的哈希对不上报 `GLOBAL_WORKER_HASH_MISMATCH:<路径>`。

**签名和安装。** 用户在设置的「插件开发」页找到「插件后台进程」，点「安装服务」选包，确认框里有两条路：

- 填「发布者公钥（Base64）」：宿主用它验签。`publisher_key_id` 必须是这把 Ed25519 公钥（32 字节）的 SHA-256 小写十六进制，
  否则 `GLOBAL_WORKER_PUBLISHER_KEY_MISMATCH`；签名不对是 `GLOBAL_WORKER_INVALID_SIGNATURE`。被签的内容是固定前缀
  `STABLEDGE_GLOBAL_WORKER_MANIFEST_V1` 加一个零字节，再接上把 `signature` 置成空串后的清单的 JCS 规范化 JSON；
  `signature` 是签名的 Base64。装成功后宿主记住这把公钥，下次同一个 `publisher_key_id` 的包不用再填。
- 勾「开发者模式：允许不提供发布者公钥」：不验签，`signature` 写空串即可。自己联调用这条路；两样都没有时报
  `GLOBAL_WORKER_SIGNATURE_REQUIRED`。

装完是停用状态，要用户在同一处启用；卸载前要先停用（`GLOBAL_WORKER_DISABLE_BEFORE_UNINSTALL`）。服务装好并启用以后，再启用
依赖它的插件。

## 测试清单

- initialize 身份、协议和方法；
- 非法 JSON-RPC、未知 method、超帧和 stdout 污染；
- deadline、cancel、幂等和晚到响应；
- 同一 Worker 的调用串行：一次慢调用期间，界面、Agent、定时任务的调用排队而不丢；
- 崩溃预算、退避、quarantine、无孤儿进程；
- 界面存的 Blob 只传 `blob_id` 给 Worker 分块读；Worker 未获授 `storage.blob` 时的拒绝路径；
- redirect 不跟随、非 http(s) 拒绝、凭据 origin 校验；
- required/optional 服务和 major 解析；
- AI Runtime Official/debug Developer 来源门槛、声明/权限配对与 endpoint 收窄（若使用）；
- 撤权、禁用、升级、卸载和账号切换；
- 日志脱敏。
