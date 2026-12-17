# 外部 API、设备与高频数据接入

插件需要接入外部结构化数据、USB/串口设备、本机采集程序、行情或其它持续数据源时读取本分册。

## 1. 先按数据源和频率选入口

| 场景 | 当前推荐入口 |
| --- | --- |
| 低频 REST/JSON | Surface `net.fetch` |
| 后台拉取、转换、聚合 | Plugin Worker `host.net.fetch` |
| 无 UI 定时同步 / 开机、唤醒补一次 | `triggers[]` 调度 Worker（见 `background-events.md`） |
| SSE / WebSocket / 云端 Webhook 推送 | `event_channels[]`，Host 维持连接（见 `background-events.md`） |
| 本机/局域网已有 HTTP 服务 | Surface `net.fetch`，并另申请 `net.local`（不申请会被 `PLUGIN_HOST_NET_PRIVATE_TARGET` 拒绝，见 `network-host-services.md` 2.1）；地址由用户配置，运行时不按域名拦截 |
| 多插件共享采集/分析能力 | Global Worker Service |
| USB、串口、厂商原生 SDK | 受控 Worker/Global Service，经专项 Broker |
| 高频 tick/波形/遥测 | Worker 内聚合、降采样、窗口化后有界输出 |
| 大型批次/二进制 | Blob/token，不进 JSON-RPC 或 KV |

## 2. 当前明确不支持

- Workspace iframe 没有通用 WebUSB、WebSerial、原生 DLL、驱动或任意 socket 能力；
- Bridge 不是 WebSocket、共享内存、零拷贝流或高频行情总线；
- `net.fetch` 是有界请求/响应，不是长期双向连接；需要长期接收推送时声明
  `event_channels[]`，由 Host 维持连接，不在 Surface 或 Worker 里自建 socket；
- 取消 Bridge 限流不会自动得到可靠高吞吐，反而会破坏 UI、公平性和内存边界；
- 插件不能绕过 Host 直接访问设备、系统端口、私网或用户文件。

如果产品必须持续接收原始高频数据，应先设计专用 Host Broker/stream protocol、背压、取消、
资源配额、权限和审计，再扩展平台；不能在插件中自行发明私有旁路。

## 3. 低频结构化数据

适合温度、设备状态、业务列表、周期指标等。页面关闭后仍要继续同步的，用 `triggers[]`
让 Host 定时调用 Worker（见 `background-events.md`）。只在页面可见期间刷新的，Surface 可
定时调用 `net.fetch`，但必须：

- 有明确超时、最大响应和取消/停止条件；
- 页面不可见或 session 销毁时停止轮询；
- 使用 ETag、增量游标或时间窗口，避免全量重复下载；
- 对 offline、429、5xx 和不可重试 4xx 分开处理；
- 只把 UI 所需的有界结果发布到 snapshot。

## 4. 高频与大数据

采集和聚合放在 Worker/Service：

```text
设备或外部源
→ 受控 Worker/Service
→ 环形缓冲与背压
→ 降采样/特征/时间窗口
→ 有界事件或查询结果
→ Workspace 渲染
```

要求：

- 原始流不逐点穿过 iframe Bridge；
- 明确采样率、窗口、最大积压、丢弃/合并策略和时间戳语义；
- UI 按帧率批量刷新，不让每条数据触发 React 状态更新；
- 大型原始批次落 Blob 或 Worker 私有受控存储，返回引用/摘要；
- Worker crash、重连、乱序和重复数据有幂等策略；
- 用户撤权、禁用插件或关闭 session 后立即停止数据交付。

## 5. USB/串口/厂商设备

通用设备接入属于高权限平台扩展，不等同于普通 `net.fetch`：

1. 明确设备类别、VID/PID、驱动/SDK、平台和读写命令；
2. 选择 Plugin Worker 还是共享 Global Service；
3. 设计 Host Broker 的设备枚举、用户选择、一次性 grant 和 token；
4. token 绑定 plugin/worker/device/operation/epoch/TTL，不暴露系统句柄；
5. 危险写命令、固件操作或电气控制必须单独确认并审计；
6. 插件只收到规范化数据或有界 Blob，不获得任意设备访问。

当前 Host 没有相应 Broker 时，应输出平台扩展设计和插件侧模拟适配器，明确“真实设备接入尚未
可用”，不得声称已经支持。

## 6. 安全和隐私

- Manifest 只申请实际数据源所需权限和 scope；
- API key/设备凭据不放入包、UI 源码、KV、snapshot 或日志；
- 日志记录阶段、状态码、字节数和请求 ID，不记录原始信号或完整业务正文；
- 对外发送采集数据需要明确用户知情和目的限制；
- 多插件共享服务不能继承调用方全部权限，必须重新做 identity/grant/quota 校验。

## 7. 验证清单

- 正常、断连、超时、重连、取消、撤权、关闭和升级；
- 过载时背压/合并/丢弃符合定义，内存有上限；
- 乱序、重复、缺失和时间漂移；
- 大批次不进入 KV、snapshot 或单帧 RPC；
- Worker/Service 崩溃后无孤儿设备句柄或后台采集；
- 未授权的设备和操作被 Host 拒绝；没有 `net.local` 时本机和局域网目标被拒绝（HTTP 的域名和端口运行时不拦截，
  见 `network-host-services.md` 第 2、3 节）；
- UI 不因数据突发阻塞，Agent snapshot 始终有界；
- 模拟器与真实适配器使用同一规范化数据契约。
