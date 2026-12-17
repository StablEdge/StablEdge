# Storage、Blob 与文件入口

实现持久化、拖放、用户可见导入导出或资产迁移时读取本分册。外链见
`network-host-services.md`，Agent/capture 见 `agent-interactions.md`。

## 1. 存储分层

| 数据 | 使用 | 禁止 |
| --- | --- | --- |
| 小型设置、有限索引、`blob_id` | `storage.kv` | Base64、全文、缩略图、无界数组 |
| 图片、文档、音视频、大型状态 | `storage.blob` | 把会话 `src` 当持久地址 |
| 用户可见备份/导入 | `files.openFile` / `files.exportBlob`（权限名是 `files.dialog`） | 获取或拼接 OS 路径 |
| 未来项目目录 | Directory Grant（尚未发布） | 臆造目录 API |

上表第二列前两行写的是权限名，对应的调用是 `stabledgePlugin.storage` 下的 KV 方法和
`stabledgePlugin.storage.blob`。

当前限额以 Host 配置和 SDK `storage.getUsage()` 返回为准。KV 的宿主常量是单项 8 MiB、插件总量
256 MiB（按值的 JSON 序列化长度算）。但界面写 KV 要整项走一条
Bridge 请求，单条请求上限 1 MiB，所以实际单项写不到 1 MiB，超了先报
`PLUGIN_WORKSPACE_PAYLOAD_TOO_LARGE`；KV 仍然只放小而有界的数据。Blob 单项默认 64 MiB、插件总量默认 512 MiB，可在
「设置 → 插件」调整（单文件 1–256 MiB，总量 64 MiB–8 GiB，总量不得小于单文件）。
插件必须处理真实写入时的结构化配额错误，不能只依赖预检查。运行时请读 `getUsage()`
的 `blob_item_limit_bytes` / `blob_total_limit_bytes`，不要把默认值写死进插件。

**KV 和 Blob 按「插件 + workspace」分开存，配额按整个插件合计。**

- 界面读写的是它所属 workspace 的那一份：面板、整页，以及 `windows[]`、`editors[]` 里引用同一个 workspace 的界面，
  看到的是同一份数据。
- 同一个插件的另一个 workspace 读不到：`get` 返回 `null`，`blob.list()` 里没有，拿着 `blob_id` 也 `resolve` 不出来。
  几个界面要共用数据，就让它们引用同一个 workspace，不要各声明一个。
- `getUsage()` 返回的用量和上限是整个插件的（所有 workspace 加 Worker 的合计）。它不需要 `storage.kv` 或
  `storage.blob` 权限，面板、整页、窗口里都能调。
- 数据按登录账号分开，用户换账号后读到的是另一份。Worker 的私有 KV 是另外一份，界面读不到（见
  `worker-security.md`「Worker 私有 KV」）。

## 2. KV

```javascript
const state = await stabledgePlugin.storage.get("state");
await stabledgePlugin.storage.set("state", nextState);
await stabledgePlugin.storage.delete("state");
const usage = await stabledgePlugin.storage.getUsage();
```

- `get` 读不存在的 key 返回 `null`，不报错；第一次运行时要自己给默认值。
- key 只能用字母、数字、`.`、`_`、`-`，长度 1–128。不能用中文、空格、`/`、`:`，不合规的 key 返回
  `PLUGIN_WORKSPACE_ASSET_INVALID`。
- 值要能被 `JSON.stringify`；不要存 `undefined`，要清掉一项就用 `delete`。

大型可编辑对象采用“Blob 正文 + KV 元数据/索引”：

1. 写入新 Blob；
2. 回读/解析并验证；
3. 原子更新 KV 索引指向新 `blob_id`；
4. 成功后删除旧 Blob；
5. 失败时保留旧索引并清理新孤儿 Blob。

从旧聚合 Key 迁移必须幂等；所有新对象验证成功前不得删除旧值。配额失败时保留内存状态和旧
持久状态，提供重试或导出，不得清空数据或产生未处理 rejection。

## 3. Blob

```javascript
const ref = await stabledgePlugin.storage.blob.put(blob, {
  media_type: "application/json",
  filename: "asset.json"
});

const reopened = await stabledgePlugin.storage.blob.resolve(savedBlobId);
const all = await stabledgePlugin.storage.blob.list();
await stabledgePlugin.storage.blob.delete(ref.blob_id);
```

`PluginWorkspaceBlobRef`：

- `blob_id`：持久标识，32 位小写十六进制字符串，只保存它和必要元数据；
- `src`：当前 session 在插件资产端口上的临时 URL，禁止持久化；
- `media_type`、`size_bytes`、`filename`、`created_at`：受 Host 校验的元数据。

`list()` 按 `created_at` 从新到旧返回。

读取字节使用当前引用的 `src`（iframe 是 opaque origin，这是一次跨源请求，见第 7 节）：

```javascript
const current = await stabledgePlugin.storage.blob.resolve(blobId);
const response = await fetch(current.src);
if (!response.ok) throw new Error(`blob read failed: ${response.status}`);
const value = await response.json();
```

`put(source, options)` 只收 `Blob` 或 `File`（SDK 先调 `source.arrayBuffer()`）。`media_type` 依次取 `options.media_type`、
`source.type`，两个都空就被拒；`filename` 不传时取 `File` 的 `name`。SDK 把内容切成 128 KiB 一块，按「开始、逐块上传、
提交」三步走，每 32 块停 300 ms 给限流让路，中途任何一步失败都会自动放弃这次上传再把错误抛给你，所以大文件的
`put` 要几秒钟，界面要显示进行中。上传的限制：

| 限制 | 超出时 |
| --- | --- |
| 内容不能是 0 字节 | `PLUGIN_WORKSPACE_INVALID_REQUEST` |
| `filename` 不超过 255 字节（UTF-8） | `PLUGIN_WORKSPACE_ASSET_INVALID` |
| 大小不超过单项上限；加上已用量不超过总量上限（开始时就按声明的大小检查，不会白传） | `PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE`、`PLUGIN_WORKSPACE_BLOB_TOTAL_QUOTA_EXCEEDED` |
| 每个界面实例同时最多 4 个没提交的上传 | `PLUGIN_WORKSPACE_RATE_LIMITED`，`retryable: true`。并发 `put` 不要超过 4 个，多的排队 |
| 一次上传要在 120 秒内提交 | `PLUGIN_WORKSPACE_SESSION_EXPIRED`。侧栏面板收到这个码就会被宿主换成恢复卡片（见第 7 节），所以不要让一次 `put` 拖过 120 秒：大文件先压缩或分成几个 Blob |

`resolve` 一个不存在（或已删除）的 `blob_id` 返回 `PLUGIN_WORKSPACE_NOT_FOUND`；`delete` 不存在的 `blob_id` 不报错，
照常成功。

Bridge 不存在 `storage.blob.get/text` 或 `storage.getBlob`。图片/媒体可直接设置元素 `src`。
关闭、撤权、禁用、升级或 session 结束后旧 `src` 失败是正确行为；建立新 session 后重新
`resolve/list`。

`put` 只接受下面 18 种 `media_type`，按整串相等比较，别的一律返回 `PLUGIN_WORKSPACE_ASSET_INVALID`：
`image/png`、`image/jpeg`、`image/gif`、`image/webp`、`image/avif`、`image/bmp`、`audio/wav`、
`audio/mpeg`、`audio/flac`、`audio/ogg`、`audio/mp4`、`application/pdf`、`application/zip`、
`application/gzip`、`application/json`、`text/plain`、`text/markdown`、`text/csv`。要注意：

- **没有 `text/html`、`image/svg+xml`**；
- 不传 `media_type` 时 SDK 用 `Blob` 自己的 `type`。始终显式传，并且不要带参数：写 `text/plain`，不要写
  `text/plain;charset=utf-8`；
- 宿主按内容判定真实类型，判定结果必须和声明的 `media_type` 相同，否则同样返回
  `PLUGIN_WORKSPACE_ASSET_INVALID`：图片、音频、PDF、压缩包看文件头；`application/json` 要能解析成 JSON；
  `text/plain`、`text/markdown`、`text/csv` 要是合法的 UTF-8；
- **空内容会被拒**，但码不是 `ASSET_INVALID`：`put` 0 字节返回 `PLUGIN_WORKSPACE_INVALID_REQUEST`，对话框或拖放选中的
  空文件返回 `PLUGIN_WORKSPACE_STORAGE_QUOTA_EXCEEDED`。不要存 0 字节的 Blob；
- 声明成上面四种文本类型、内容又通过校验时，按声明走，不看文件头：一段文本恰好以某种文件头开头（例如
  `BM`、`ID3`、`%PDF-`、`GIF89a`、`OggS`）也照常按文本存。

SVG/HTML 不得作为可执行内容进入插件 Blob。`fetch(src)` 与 `<img src>` 对所有已入库类型同样可用（iframe CSP
`connect-src 'self'`）；Host 只以静态白名单回吐 Content-Type：`image/png|jpeg|gif|webp|avif|bmp`、
`audio/wav|mpeg|flac|ogg|mp4`、`application/pdf|zip|gzip|json`、`text/plain`、
`text/markdown|csv`，其余 `media_type` 的 blob 读取返回 403。`application/json` 和三种
`text/*` 回吐时都带 `; charset=utf-8`。除插件资产端口（`src` 所在地址）外，iframe 内不能 `fetch` 任何地址，
外网请求一律走 Bridge `net.fetch` 或 Worker `host.net.fetch`。

## 4. 拖放

Workspace Manifest 声明 `workspaces[].drops`，同时申请 `storage.blob`。Host 整批校验扩展名、
数量、大小和 MIME 后发送：

```javascript
stabledgePlugin.events.on("host.files_dropped", async ({ files }) => {
  for (const file of files) await importBlob(file);
});
```

插件只收到 `PluginWorkspaceBlobRef`，不会得到 OS 路径。任一文件不合规时整批拒绝，不得把
没有事件解释成部分成功。具体规则：

- 文件数要在 1 到 `drops.max_files` 之间；每个都必须是普通文件（拖文件夹会被拒），扩展名在 `drops.extensions` 里（不分
  大小写），大小大于 0、不超过 `drops.max_bytes` 和 Blob 单项上限中较小的那个；
- 宿主先把整批检查一遍再开始导入；导入中途失败时，这一批里已经存进去的也会删掉；
- 被拒时**插件收不到任何事件，也拿不到错误码**，宿主只在面板上短暂显示一条失败提示。所以把允许的类型、数量和大小写在
  界面的拖放区域上，让用户自己能看出为什么没反应。

Agent 文件摆渡也必须走 `plugin_workspace.attach_file`，再把 Host 生成的 Blob 引用交给 UI；
禁止在 Agent 上下文传 Base64、裸路径或自定义读取旁路。

## 5. 系统文件对话框

申请 optional `files.dialog`，并同时申请 `storage.blob`：

```javascript
const opened = await stabledgePlugin.files.openFile({
  extensions: ["json", "png"],
  max_bytes: 10 * 1024 * 1024,
  title: "导入文件"
});
if (!opened.cancelled) await importBlob(opened.file);

const exported = await stabledgePlugin.files.exportBlob(ref, {
  suggested_filename: "backup.json"
});
if (exported.cancelled) return;
```

`openFile`：

- `extensions` 必须从这 21 个里选（1–16 个，小写、不带点、不重复）：`png`、`jpg`、`jpeg`、`gif`、`webp`、
  `avif`、`bmp`、`wav`、`mp3`、`flac`、`ogg`、`m4a`、`pdf`、`zip`、`gz`、`gzip`、`json`、`txt`、`md`、
  `markdown`、`csv`。`md` / `markdown` 存成 `text/markdown`，`csv` 存成 `text/csv`。没有 `html`、`svg`；
- 文本类文件（`json`、`txt`、`md`、`markdown`、`csv`）必须是 UTF-8 编码，`json` 还要能解析；用户选了别的编码
  的文件，`openFile` 会失败，码是 `PLUGIN_WORKSPACE_ASSET_INVALID`。插件要接住这个失败，提示用户把文件另存为
  UTF-8 再选（宿主不转码；Excel 导出 CSV 时选「CSV UTF-8」，带不带 BOM 都可以）；
- `max_bytes` 默认和上限都是 64 MiB；`title` 最多 120 字；
- 一次只能选一个文件。选中的文件是空的、超过 `max_bytes`（或 Blob 单项上限，取较小的）或不是普通文件时返回
  `PLUGIN_WORKSPACE_STORAGE_QUOTA_EXCEEDED`；扩展名不在这次传的 `extensions` 里返回 `PLUGIN_WORKSPACE_ASSET_INVALID`；
- `openFile` 和 `exportBlob` 都受 Bridge 默认 30 秒截止时间约束：用户在系统对话框里停留超过 30 秒，调用就以
  `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT` 失败。接住这个码，提示用户再点一次，不要当成用户取消；
- 返回 `{ cancelled: true }`，或 `{ cancelled: false, file: <Blob 引用> }`（文件已存进插件的 Blob 存储）。

`exportBlob(ref 或 blob_id, { suggested_filename })`：

- 只能导出已经在 Blob 存储里的内容，所以要先 `storage.blob.put`；
- **文件名的扩展名不受上面的名单限制**。导出 Markdown：按 `text/plain` 存成 Blob，再用
  `suggested_filename: "notes.md"` 导出；
- 文件名最多 255 字符，不能含 `/`、`\`、`..`；不传时是 `export.bin`；
- 返回 `{ cancelled: true }`，或 `{ cancelled: false, bytes_written }`；
- 不要求在点击处理函数里调，可以先 `await` 生成内容再导出。

两个方法在面板、整页和独立窗口里可用，顶栏和编辑器标签里不可用。对话框取消是正常结果；Host 不向插件
返回路径。

当前没有持久目录授权或授权目录内相对读写。需要长期用户目录时记录为 Directory Grant 平台
需求，不得用外链、Worker、对话框或绝对路径绕过。

## 6. 必测场景

- 关闭重开只靠 `blob_id + resolve/list` 恢复，旧 `src` 不再使用；
- KV/Blob 单项与总量超限不覆盖旧索引；
- 迁移中断可幂等恢复，孤儿 Blob 可清理；
- 拖放整批成功/拒绝，无 OS 路径泄露；
- 对话框取消、错误扩展名、伪装 MIME 和超限；
- 撤权、禁用、升级、卸载和 session 结束后旧引用失效；
- 日志、snapshot 和 Agent 上下文不含 Blob 字节、token 或绝对路径。

## 7. iframe CSP 与 Workspace 错误码

插件 iframe 由 Host 注入的 CSP（逐字，Host 单点常量）：

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: https:; font-src 'self'; connect-src 'self'; media-src 'self';
object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'
```

含义：脚本/字体/媒体只能来自包内与 Blob `src`；`<img>` 额外允许 `data:` 与任意 `https:`
外链图；`fetch`/`XHR` 只能打插件资产端口（即 Blob `src`），外网走 Bridge `net.fetch` 或 Worker
`host.net.fetch`；不能内嵌子 iframe，不能提交表单。

实际来源关系：iframe 的 `sandbox` 只有 `allow-scripts`（面板、窗口、整页、编辑器另有
`allow-downloads`），不含 `allow-same-origin`，页面是 opaque origin。因此 iframe 里的每个 `fetch` 都是
跨源请求（`Origin: null`）：`'self'` 放行的是页面加载时的资产地址，响应能读到靠的是资产响应带
`Access-Control-Allow-Origin: *`。所以不要给 `fetch` 加 `credentials: "include"`（通配符 CORS 不接受带凭据请求），
也不要依赖 cookie、`localStorage` 等同源能力。

`sandbox` 也没有 `allow-modals`、`allow-popups`、`allow-top-navigation`，按浏览器规则：`alert`、`confirm`、`prompt`
不会弹出，`window.open` 和 `target="_blank"` 打不开新窗口。提示和确认用页面里自己画的界面，外链走
`ui.openExternal`。CSP 的 `script-src` 没有 `'wasm-unsafe-eval'`、`img-src` 没有 `blob:`：WebAssembly 编译不了，
`URL.createObjectURL` 得到的地址不能给 `<img>` 用，图片改用 Blob 的 `src` 或 `data:` 地址。

包内界面文件（`payload/ui/` 下）怎么送到页面：

- 单个文件不超过 8 MiB，超过的加载不出来；
- 一个界面只能加载它自己的入口 HTML，包内别的 `.html` 文件加载不出来。要多个页面，就用一个入口加脚本切换视图，
  或者给每个界面各声明一个入口；
- Content-Type 按扩展名定：`html`、`css`、`js`、`mjs`、`json`、`svg`、`png`、`jpg`、`jpeg`、`webp`、`gif`、`woff`、
  `woff2` 有对应的类型，别的扩展名一律是 `application/octet-stream`；响应都带
  `X-Content-Type-Options: nosniff` 和 `Cache-Control: no-store`，所以脚本和样式表不要用别的扩展名；
- 入口 HTML 必须是 UTF-8 编码，否则加载失败。宿主在第一个 `</head>` 前面插入主题样式表和 SDK 脚本（没有 `</head>`
  就插在文件最前面），所以写一个完整的 `<head>`。

Bridge 与 Host 路由返回的稳定错误码（真源 `plugin/protocol/v2/workspace-bridge.registry.json`
`errors[]`；应用只按 `code` 分支）：

| Code | 何时出现 | 处理 |
| --- | --- | --- |
| `PLUGIN_WORKSPACE_INVALID_REQUEST` | 方法未知、参数形状不对、同一界面实例里重复使用了 `request_id`。`request_id` 不是 8–128 个字符的字符串、或缺身份字段的消息不回这个码，而是直接丢弃、没有任何应答。宿主处理请求时出了没有错误码的内部异常也回这个码，真实原因在 `error.message` 里 | 对照 SDK 签名，不要手拼 postMessage；参数确认没问题时看 `error.message`，见 `sdk-reference.md` 第 3 节 |
| `PLUGIN_WORKSPACE_NOT_FOUND` | `resolve`、`exportBlob` 的 `blob_id` 不存在或已删除（`delete` 不报这个码）；要打开的 workspace 不存在 | 不要重试；从自己的索引里去掉这个 `blob_id` |
| `PLUGIN_WORKSPACE_ASSET_INVALID` | Blob 的 `media_type` 不在允许列表、内容和声明的类型不符、`filename` 超过 255 字节、文件扩展名不在允许范围；snapshot 嵌套超过 16 层 | 改内容或声明，不要重试 |
| `PLUGIN_WORKSPACE_PLACEMENT_DENIED` | 打开 workspace 时指定的位置不在清单 `allowed_placements` 里（message「插件不允许使用该工作区位置」） | 把这个位置加进 `allowed_placements`，或换一个清单允许的位置 |
| `PLUGIN_WORKSPACE_PROTOCOL_INCOMPATIBLE` | registry 预留；当前 Host 不发 | — |
| `PLUGIN_WORKSPACE_SESSION_EXPIRED` | 会话已销毁（关闭/撤权/禁用/升级） | 侧栏面板里任何一次调用或拖放收到这个码，宿主都会把面板换成恢复卡片；用户点重试后页面从头加载，内存状态全丢。所以要保留的状态及时写进 KV，启动时从 KV 和 `blob_id` 恢复（见 `sdk-reference.md` 1.2） |
| `PLUGIN_WORKSPACE_DISABLED` | 少见：界面还开着，但插件已不是启用状态，或已装的版本和这个界面的版本不一致（存储类调用会查）。通常先收到的是上一行的码 | 不要重试；提示用户启用插件后重新打开界面 |
| `PLUGIN_WORKSPACE_PERMISSION_DENIED` | 未声明或未授予对应 permission，或这种界面不开放该方法（如编辑器里调 `worker.invoke`） | 补 manifest `requested_permissions` 或引导用户授权，不要重试 |
| `PLUGIN_WORKSPACE_RATE_LIMITED` | 两种来源。① Bridge 闸门：每个界面实例每秒最多 60 条请求，超出的这条 `retryable: false`。② 宿主业务限流，`retryable: true`：`context.publish` 每实例 60 秒 240 次、Agent 读取快照 60 秒 600 次（`details.scope` 为 `publish` / `read`）、`ui.openExternal` 10 秒 5 次、Blob 每个界面实例同时最多 4 个没提交的上传、`profile.setStatus` 同一项 500 ms 一次 | 不要只看 `retryable`：两种都是降频后才会好。合并高频写、一次 publish；循环里的 Bridge 调用加节流 |
| `PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED` | Agent `invoke_action` 已投递，但插件在生效窗口（约 8 秒）内没有 publish 更高 version | 处理完 action 立刻 publish；失败也要推进 version 并发布 `last_action` 回执（见 `agent-interactions.md` §4.2）；不要吞掉 publish 错误。这是 Agent 一侧收到的码，Agent 收到的其他错误见 `agent-interactions.md` 10.4 |
| `PLUGIN_WORKSPACE_ACTION_EVENT_INVALID` | Agent 调 `invoke_action` 时 `event` 为空或超过 80 字节（UTF-8 字节，一个汉字 3 字节）；`details.actualBytes/limitBytes`。插件界面不会收到这条，是 Agent 一侧拿到 | 动作名用短的英文点分名，与 Skill 里写的完全一致 |
| `PLUGIN_WORKSPACE_ACTION_PAYLOAD_TOO_LARGE` | Agent 调 `invoke_action` 时 `payload` 序列化后超过 1 MiB；`details.actualBytes/limitBytes`。同样只在 Agent 一侧出现 | Skill 里写明动作参数只放 id 和短字段，大段内容让插件自己从 Blob 或文件读 |
| `PLUGIN_WORKSPACE_PAYLOAD_TOO_LARGE` | 界面发往宿主的单条 Bridge 请求超过 1 MiB（`host.service.invoke` 为 48 MiB）；`details.limit_bytes`。KV/Blob/Context 超限仍走下面的细分码 | 分块发送（`sdk-reference.md` 3.3）；要把大数据交给 Worker，也可以先 `storage.blob.put` 再只传 `blob_id`，Worker 须自己声明并获授 `storage.blob`（`worker-security.md`「Host Broker 调用」） |
| `PLUGIN_WORKSPACE_NOT_ACTIVE` | 发请求的侧栏面板已经不在布局里（面板刚被关掉，请求迟到），面板的任何方法都可能收到，不只是 `agent.trigger`、`agent.lite.send`；编辑器标签已经换了会话时也是它。整页和独立窗口不会返回这个码 | 不要重试，等用户重新打开面板 |
| `PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE` | 单个 KV 值超过宿主单项上限（8 MiB）；`details.key/actualBytes/limitBytes`。从界面写时通常先撞上 1 MiB 的请求上限 | 拆分或改存 Blob |
| `PLUGIN_WORKSPACE_KV_TOTAL_QUOTA_EXCEEDED` | KV 总量超过宿主上限（256 MiB）；以 `details.limitBytes` 为准 | 清理旧键；索引只存 `blob_id` |
| `PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE` | 单个 Blob 超过当前单文件上限（默认 64 MiB，以 `getUsage()` 为准） | 分块或压缩 |
| `PLUGIN_WORKSPACE_BLOB_TOTAL_QUOTA_EXCEEDED` | Blob 总量超过当前插件上限（默认 512 MiB，以 `getUsage()` 为准） | 删除孤儿 Blob 后重试 |
| `PLUGIN_WORKSPACE_CONTEXT_TOO_LARGE` | `context.publish` 序列化后 > 64 KiB；`details.actualBytes/limitBytes` | 精简 snapshot，正文留在 Blob。snapshot 嵌套超过 16 层时报的是 `PLUGIN_WORKSPACE_ASSET_INVALID`，不是对象时是 `PLUGIN_WORKSPACE_INVALID_REQUEST`（见 `workspace-agent.md`） |
| `PLUGIN_WORKSPACE_STORAGE_QUOTA_EXCEEDED` | 上述四类之外的通用配额失败 | 同上；不要清空旧索引 |
| `PLUGIN_WORKSPACE_STORAGE_FAILED` | 宿主读写本地数据库或文件失败，和插件传的内容无关；`retryable: true` | 有限次重试；仍失败就保留内存里的数据并提示用户，不要清空旧索引 |
| `PLUGIN_WORKSPACE_REQUEST_FAILED` | sidecar → Host 路由的兜底失败（HTTP 4xx/5xx 无更细分类） | 看 `message`，通常是请求形状问题 |
| `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT` | bridge 层 deadline 到期：默认 30s，`worker.invoke` 为 `timeout_ms` + 5s（没传 `timeout_ms` 时为 30s + 5s），`agent.lite.send` 和 `agent.trigger` 100s，`runtime.*` 15 分钟；各方法的时限见 `sdk-reference.md` 第 3 节 | 与 Host 的 `PLUGIN_WORKER_TIMEOUT` 是两层；正常不该先于宿主到期，出现时核对 `timeout_ms` |
| `PLUGIN_HOST_SERVICE_DENIED` | `services.invoke` / `net.fetch` 走的 host grant 被拒：插件未启用、未以 `worker: "host"` 声明或用户未授予 | 展示授权指引，不要重试 |
| `PLUGIN_HOST_NET_DENIED` | `net.fetch` URL 不是 http/https | 修正 URL scheme |
| `PLUGIN_EXTERNAL_OPEN_FAILED` | `ui.openExternal` 的校验都通过了，但系统没能打开这个链接；`retryable: true` | 让用户再点一次。没有用户激活、`http://` 链接不放行报的是 `PLUGIN_WORKSPACE_PERMISSION_DENIED`，见 `network-host-services.md` 第 6 节 |
| `PLUGIN_AGENT_TRIGGER_BUSY` | 协议里还登记着这个码，但宿主不会返回：对话忙时 `agent.trigger` 自动排队 | 不要按它写分支，也不要自己排队重复触发 |
| `PLUGIN_CAPTURE_FAILED` | capture provider 未注册 / 返回的不是 `image/png` Blob / Host 缩放或写盘失败。只有插件自己发起截图（`ui.capture.capture`、带 `capture_provider_id` 的 `agent.trigger` / `agent.lite.send`）时才抛给插件；Agent 调 `capture_view` 时两边都拿不到这个码，Agent 只看到超时（`agent-interactions.md` 第 7 节） | 前两者是插件 bug；缩放、写盘失败可重试 |

配额类（`*_TOO_LARGE` / `*_QUOTA_EXCEEDED`）都带 `retryable: false`；同一请求原样重试必然
再失败，必须先缩小数据。
