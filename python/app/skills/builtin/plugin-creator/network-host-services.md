# 网络、Host Services 与外链

实现外部 HTTP、本机 loopback、Host 系统服务或打开外链时读取本分册。

## 1. 三条路径不能混用

| 调用方 | API | Manifest 权限归属 | 用途 |
| --- | --- | --- | --- |
| Workspace/Topbar Surface | `stabledgePlugin.net.fetch` | `worker: "host"` | UI 发起的有界 HTTP |
| Plugin Worker | Host 方法 `host.net.fetch`（第 3 节） | 真实 Worker id | 后台计算中的 HTTP |
| Surface | `stabledgePlugin.services.invoke` | `worker: "host"` | 已登记的 Host 服务 |

Host grant 与 Worker grant 相互独立。声明权限不等于获得授权；required/optional 都必须进入
对应用户 grant，Host 每次调用再校验 Manifest、grant、发行策略和活动会话；scope 当前在
两侧都不参与运行时拦截（见第 2、3 节）。

## 2. Surface `net.fetch`

对应 Manifest 权限（`scope` 可省略）：

```json
{
  "permission": "net.fetch",
  "worker": "host",
  "optional": true
}
```

获权后 Host 代理任意公网 `http` / `https` URL。Surface 侧的检查是：插件已启用、
Manifest 声明了 host `net.fetch`、用户 grant 为授予、URL scheme 为 http/https、目标地址
通过私网判定（见第 2.1 节，再加方法白名单与大小上限）。**Surface 侧没有域名/端口白名单**：

| 声明 | 安装时 | Surface 运行时 |
| --- | --- | --- |
| `scope.domains` / `scope.methods` | 只校验格式（`host`、`host:port`、`*.host`、`*` 均合法） | 不拦截；仅作文档与安装页展示 |
| contribution `connect` | 必须是不带路径的 http(s) origin，且同时声明 host `net.fetch` | 不拦截；仅作展示 |
| Worker 权限的 `scope` | 同上 | 同样不拦截，见第 3 节 |

因此：

- 服务地址由用户在插件里配置的场景（本机/局域网 `IP:端口`），不要把地址写死进
  `connect` 或 `scope`，省略它们即可，改地址不需要重新打包；但必须另外申请 `net.local`（见 2.1）；
- 需要向用户说明访问哪些站点时，可以保留 `connect` / `scope.domains` 作为展示信息，
  但不要把它们当成安全边界；
- host grant 按权限名记录，升级时增删 `scope` / `connect` 不影响授予结果：required
  权限自动授予，optional 权限以升级确认页上这次的勾选为准（见 `delivery-troubleshooting.md`
  「升级、降级与重装」）。

### 2.1 私网、本机与 `net.local`

Host 默认拒绝本地目标，返回 `PLUGIN_HOST_NET_PRIVATE_TARGET`（不可重试）：

- IPv4：`0/8`、`10/8`、`127/8`、`169.254/16`、`172.16/12`、`192.168/16`、`100.64/10`、
  `192.0.0/24`、`224/4`、`240/4`、`255.255.255.255`；URL 里直接写 `198.18/15` 也拒绝；
- IPv6：`::`、`::1`、`fc00::/7`、`fe80::/10`、`ff00::/8`；`::ffff:0:0/96` 与 `64:ff9b::/96` 按内嵌 IPv4 判定；
- 主机名：`localhost`、`*.localhost`、`*.local`；
- 域名解析出的**任一**地址落在上述段即拒绝；解析到 `198.18/15`（Clash/Surge Fake-IP）视为代理中转放行。

要访问本机或局域网服务，给同一发起方再声明敏感权限 `net.local`（必须与同一 `worker` 的
`net.fetch` 或 `events.connect` 至少一项成对，scope 留空，建议 `optional: true`）：

```json
{ "permission": "net.local", "worker": "host", "optional": true }
```

安装页会对 `net.local` 单独给出风险提示，用户可随时撤销。授权后放行上述本地段与主机名；
云元数据地址 `169.254.169.254`、`fd00:ec2::254`（含其 IPv4 映射 / NAT64 写法）**始终拒绝**。
Host 只解析一次域名并把连接固定到判定过的地址；不跟随 30x，插件自行处理 `Location` 时
新请求会重新判定。

事件长连接 `event_channels[]`（`events.connect`）同样受本节私网规则约束：首连和每次重连前都会
重新解析并判定，不跟随重定向；连本机 / 局域网（包括 `ws://127.0.0.1` 本地开发地址）需要该
频道所属 Worker 另获 `net.local`，否则返回 `PLUGIN_HOST_NET_PRIVATE_TARGET`。

调用（本机地址，需要 `net.local`）：

```javascript
const response = await stabledgePlugin.net.fetch(
  "http://127.0.0.1:8100/api/seg/jobs",
  {
    method: "POST",
    headers: { "Content-Type": "multipart/form-data; boundary=----B" },
    body: base64Body,
    body_encoding: "base64",
    response_type: "json"
  }
);
```

硬规则：

- iframe CSP 不开放直接外网；不得用浏览器 `fetch` 访问外部 origin；
- 用户必须授予 Host `net.fetch`；未声明、未授权或插件未启用时返回
  `PLUGIN_HOST_SERVICE_DENIED`（非 retryable，不要重试）；
- 只允许 `http` / `https`；`file:` 等返回 `PLUGIN_HOST_NET_DENIED`；
- 本地目标未获 `net.local`、或目标是云元数据地址时返回 `PLUGIN_HOST_NET_PRIVATE_TARGET`；
- 请求方法限于 GET/HEAD/POST/PUT/PATCH/DELETE，不区分大小写，不传是 GET；
- 请求体默认当 UTF-8 发出；`body_encoding: "base64"`（或 `binary_base64`）先解码再按字节发送，解码后上限 32 MiB；非法 Base64 返回 `PLUGIN_HOST_NET_REQUEST_BODY_ENCODING_INVALID`，不会当文本发出；
- `response_type` 明确选择 `text | json | base64 | blob`；
- `blob` 需要活动 Workspace 与 `storage.blob` grant；没有对应的界面实例、响应的 media type 不在 Blob
  允许的类型里、或 Blob 存储暂时不可用时返回 `PLUGIN_HOST_NET_BLOB_UNAVAILABLE`（只有存储不可用这一种
  `retryable` 为 `true`）；超配额仍是 `storage-files.md` 里的配额码；
- 单次响应默认及硬上限 32 MiB（`max_bytes` 可以调小，传 0 被拒），超过返回 `PLUGIN_HOST_NET_RESPONSE_TOO_LARGE`；
  请求体超过 32 MiB 返回 `PLUGIN_HOST_NET_REQUEST_TOO_LARGE`；
- `timeout_ms` 不传是 30 秒，只在 100–120000 毫秒之间取值，超出的按边界算；不跟随重定向，30x 原样返回，要跟就自己
  按 `Location` 再发一次；
- 请求头里不能写 `Host`、`Content-Length`、`Connection`；用了凭据注入时不能再自己写同名的请求头或查询参数。这两种
  和 `max_bytes: 0` 都返回 `PLUGIN_HOST_NET_INVALID_REQUEST`，改调用参数，不要重试。不在上面六个里的 method、解析不了的
  URL、不认识的 `body_encoding` 也是这个码；
- 连不上、超时、读响应中途断开返回 `PLUGIN_HOST_NET_FAILED`（`retryable: true`），可以重试；
- 界面里的 `net.fetch` 还受 Bridge 默认 30 秒截止时间约束：30 秒一到，界面先收到 `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT`，
  所以 `timeout_ms` 写到 30000 以上没有意义。要拿到 `PLUGIN_HOST_NET_FAILED` 这个可重试的码，把 `timeout_ms` 设在
  25000 以内；确实要等更久的请求交给 Worker 的 `host.net.fetch`；
- 顶栏里调 `net.fetch` 不能用 `response_type: "blob"`：顶栏没有对应的界面实例，一律返回
  `PLUGIN_HOST_NET_BLOB_UNAVAILABLE`；
- HTTP 状态码不是 2xx 时调用照常成功返回，要自己判断返回值里的 `status`；
- 返回的 `headers` 键名都是小写；同名的响应头只留一个（有多个 `Set-Cookie` 时拿不全），值里带非 ASCII 字符的响应头被丢掉；
- optional 未授权时展示启用指引，不循环重试。

## 3. Worker `host.net.fetch`

Worker 不能使用裸 socket，要向 Host 发 `host.net.fetch` 请求。下面的 `callHost` 是手写 Worker 里自己实现的
小函数，帧格式和完整写法见 `worker-security.md`「Host Broker 调用」的「调用的帧格式」：

```javascript
const result = await callHost("host.net.fetch", {
  url: "https://api.example.com/v1/items",
  method: "GET",
  response_type: "json"
});
if (result.status !== 200) throw new Error(`UPSTREAM_HTTP_${result.status}`);
const items = result.body;
```

参数：`url`、`method`、`headers`、`body`（文本）或 `body_base64`（二进制）、`response_type`、
`max_bytes`、`credential_refs`（见 `background-events.md` 第 4 节）、`file_name`（只在
`response_type: "blob"` 时有用，1–255 字符）。

**始终显式传 `response_type`。** 返回结构取决于它：

| `response_type` | 返回 |
| --- | --- |
| `"text"` | `{ status, headers, body_type: "text", body: "<字符串>" }`；正文不是 UTF-8 时返回 `PLUGIN_HOST_NET_RESPONSE_NOT_TEXT` |
| `"json"` | `{ status, headers, body_type: "json", body: <解析后的值> }`；正文不是 JSON 时返回 `PLUGIN_HOST_NET_JSON_INVALID` |
| `"base64"` | `{ status, headers, body_type: "base64", body: "<Base64>" }` |
| `"blob"` | `{ status, headers, body_type: "blob_ref", blob: { blob_id, media_type, size_bytes, filename, created_at } }`；之后用 `host.blob.read` 分块读 |
| 不传 | 旧格式 `{ status, headers, body_base64 }`，没有 `body_type` 和 `body`。这是为早期 Worker 保留的兼容行为，和界面侧不传时按 `text` 返回不一样，新代码不要依赖 |

HTTP 4xx、5xx 不是错误：调用照常返回，自己判断 `status`。

权限的 `worker` 必须是该真实 Worker id。Worker 侧的运行时检查与 Surface 基本一致：

- 该 Worker 必须获授 `net.fetch`，否则返回 `PLUGIN_WORKER_PERMISSION_DENIED`；
- 只允许 `http` / `https`，其它协议返回 `PLUGIN_HOST_NET_DENIED`；方法限于
  GET/HEAD/POST/PUT/PATCH/DELETE；
- **不按 `scope.domains` / `scope.methods` 拦截，也不限制端口**；scope 只在安装页展示，请如实填写；
- 私网 / 本机地址规则与 Surface 完全一致（第 2.1 节）：该 Worker 需另获 `net.local`，否则返回
  `PLUGIN_HOST_NET_PRIVATE_TARGET`；云元数据地址始终拒绝；
- 带 `credential_refs` 注入凭据时，目标必须是 https 且在该凭据的 `allowed_origins` 内，否则返回
  `PLUGIN_CREDENTIAL_ORIGIN_DENIED`；
- 内联响应上限 20 MiB，`response_type: "blob"`（需 `storage.blob`）上限 32 MiB；不跟随重定向；
- `timeout_ms`、请求头限制、请求体上限，以及 `PLUGIN_HOST_NET_INVALID_REQUEST`、`PLUGIN_HOST_NET_REQUEST_TOO_LARGE`、
  `PLUGIN_HOST_NET_RESPONSE_TOO_LARGE`、`PLUGIN_HOST_NET_FAILED` 四个码和第 2 节相同。`timeout_ms` 算在外层这次
  `worker.invoke` 自己的超时里：要等慢接口，调用方也要把 `worker.invoke` 的超时调大。

Host 返回的错误以 JSON-RPC error（code `-32010`）到达 Worker，`message` 是 `CODE` 或 `CODE:说明`，取第一个
冒号前的部分当码，错误里没有 `retryable` 字段。参数形状不对时的三个码：

| Code | 何时出现 |
| --- | --- |
| `PLUGIN_WORKER_NET_REQUEST_INVALID` | `params` 不是对象；没有 `url`，或 `url` 不是字符串 |
| `PLUGIN_WORKER_NET_FILE_NAME_INVALID` | 传了 `file_name`，但它是空串或超过 255 个字符 |
| `PLUGIN_CREDENTIAL_REFS_INVALID` | `credential_refs` 不是数组，或者里面有一项不是 1–64 字节的字符串 |

`response_type: "blob"` 存响应时还可能返回 `PLUGIN_WORKER_BLOB_TOO_LARGE`、`PLUGIN_WORKER_BLOB_QUOTA_EXCEEDED`（插件的 Blob
配额满了，先用 `host.blob.delete` 删掉不用的）、`PLUGIN_WORKER_BLOB_STORAGE_FAILED`（写盘失败）；请求还没返回时用户切换了账号，
返回 `PLUGIN_WORKER_ACCOUNT_SCOPE_CHANGED`，这次的响应不会存下来。
Host Broker 授权绑定插件、版本、Worker 与 grant；不得把任何 token 转交 UI、Agent 或其他
Worker；调用 Global Service 时由宿主自己换发（见 `worker-security.md`「文件与 blob token」）。

Surface `worker: "host"` 的授权不能让真实 Worker 联网，反之亦然。

## 4. Host Services

只有 registry 已登记的 service/method 可调用：

```javascript
const metrics = await stabledgePlugin.services.invoke(
  "host.system_metrics",
  "sample",
  {}
);
```

对应权限示例：

```json
{
  "permission": "system.metrics.read",
  "worker": "host",
  "optional": false
}
```

当前只有两个 Host 服务：`host.system_metrics` 的 `sample`，和 `net.fetch` 底下用的 `host.net_fetch` / `fetch`（直接用
`net.fetch`，不要自己调它）。`sample` 返回：

| 字段 | 说明 |
| --- | --- |
| `sampled_at` | 采样时间，UTC 的 RFC 3339 字符串，带毫秒、以 `Z` 结尾，如 `2025-11-14T08:30:00.123Z` |
| `cpu_percent` | 0–100，是和上一次采样之间的平均占用，所以应用启动后第一次采样是 0 |
| `memory_percent` | 0–100，已用物理内存占比 |
| `uptime_seconds` | 整数 |

失败时的码：

| Code | 何时出现 | 处理 |
| --- | --- | --- |
| `PLUGIN_HOST_SERVICE_DENIED` | 插件没启用，或没声明、没获授对应的 `worker: "host"` 权限 | 显示授权指引，不要重试 |
| `PLUGIN_HOST_SERVICE_NOT_FOUND` | `service_id` 或 `method` 不是上面两个 | 改调用，不要重试 |
| `PLUGIN_HOST_SERVICE_INVALID_REQUEST` | `params` 不是 JSON 对象，或序列化后超过 64 KiB（`net.fetch` 的上限另算，见第 2 节） | 改参数，不要重试 |
| `SYSTEM_METRICS_SAMPLE_FAILED` | 系统采样失败；`retryable: true` | 下个周期再取 |
| `PLUGIN_HOST_SERVICE_FAILED` | 宿主内部出错（读插件注册表或授权失败等），和调用参数无关 | 保留上一次的数据，稍后再试 |

`host.system_metrics` 只有 Windows 实现，macOS 上固定返回不可重试的
`SYSTEM_METRICS_UNSUPPORTED`；跨平台插件不要把它当作可用能力，`platforms` 也不要因此只写
`windows-x86_64`。

`services.invoke` 不是任意 Tauri command、任意 Rust 函数或 Worker operation 转发器。新增
Host Service 属平台能力变更，必须先更新 registry/schema、权限、typed DTO 和 Host 测试。

## 5. HTTP 与本机服务

- Surface `net.fetch` 允许 `http` 与 `https`；loopback 与局域网需要另申请并获授 `net.local`（见 2.1）。地址由用户在插件里填写，Host 不维护域名白名单（`connect` / `scope` 只作展示，见第 2 节）。
- Worker 侧 `host.net.fetch` 同样可以访问本机与局域网的 http 服务（同样要求该 Worker 的 `net.local`）；
  按业务归属选择发起方（UI 交互走 Surface，后台计算走 Worker）；
- 不把 API key、Cookie、Authorization、完整 query 或响应正文写入日志；
- 长期凭据不得放在插件包、KV、snapshot、URL 或前端源码；
- 本机服务不可达要有离线/重连状态，不能让 Workspace 白屏。

## 6. 打开外链

Manifest 请求 `ui.open_external`。调用必须发生在真实用户点击等激活事件内：

```javascript
button.addEventListener("click", () =>
  stabledgePlugin.ui.openExternal("https://example.com/help")
);
```

只允许绝对 HTTP(S) URL，长度不超过 2048 字节。不得使用 `window.open`、顶层导航、`javascript:`、`file:`、带
userinfo 的 URL 或伪造 `user_activated`。

**默认只打得开 `https://` 链接。** `http://` 链接要同时满足两条才放行，否则返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`：

- 清单里 `"host"` 下的 `ui.open_external` 写了 `"scope": { "allow_insecure_http": true }`；
- 包不是官方签名的（`plugin_pack` 打出来的包、创作模式预览都满足）。

校验都通过、但系统没能打开链接时返回 `PLUGIN_EXTERNAL_OPEN_FAILED`（`retryable: true`），可以让用户再点一次。

用户激活由宿主核实：宿主页面通过浏览器读取请求发出时插件页面是否处于用户激活状态，SDK 请求里的
`user_activated` 只是插件自报，宿主不采信。因此：

- 必须经 `window.stabledgePlugin` 调用 `ui.openExternal`；绕过 SDK、自己给宿主发消息的请求按
  「没有用户激活」拒绝，返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`；
- 浏览器的激活状态只保留约 5 秒：点击处理函数里先 `await` 慢操作（超过约 5 秒）再打开会失败，
  要在处理函数里尽早调用，慢操作放到打开之后；
- 频率上限：每个 UI 实例 10 秒内最多打开 5 次，超出返回 `PLUGIN_WORKSPACE_RATE_LIMITED`
  （可重试：稍后再试，不要紧密循环重试）。

## 7. 必测场景

- required/optional Host grant 的允许、拒绝、撤销和升级保留；
- Surface grant 与真实 Worker grant 互不串权；
- Surface 可访问 http 本机地址；非 http/https 被拒；
- 二进制请求体 `body_encoding: base64` 与非法 Base64 稳定错误码；
- text/json/base64/blob 四种响应及大小上限；
- 无活动 Workspace 时 blob response 拒绝；
- 本机服务离线、超时、取消和非 retryable 错误；
- 外链无用户激活、非法 scheme、HTTP 策略和撤权后拒绝；10 秒内第 6 次打开返回限流；
- 日志不含凭据、完整 URL query 或响应正文。
