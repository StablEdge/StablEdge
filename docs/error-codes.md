# 错误码登记册

本文是 P5 起统一维护的错误码登记册。`docs/工程化落地标准.md` 是目标标准；`docs/执行记录.md` 只记录历史事实，不作为新增错误码的设计来源。

## 1. 通道分类

| 通道 | 形状 | 说明 |
| --- | --- | --- |
| setup-only Host startup failure | `code / message / tier` | 发生在 Tauri command 可用之前，不走 IPC envelope。P5 只渲染启动失败引导与写日志。 |
| Tauri command envelope | `SerializableError { code, message, retryable }` | 运行期 Host command 错误，保持现有 wire shape，不新增 `tier` 字段。 |
| Host event payload | 事件文档登记的 payload | `sidecar_failed` 与 `SerializableError` 字段对齐；事件必须先登记到 `events.md`。 |
| Sidecar HTTP envelope | `success=false, error, code?, retryable?` | P5 起 `code/retryable` 为兼容新增字段，旧消费面仍可只读 `error`。 |
| 结构化日志 | `code / message / tier` | Host / Sidecar / UI 的观测字段；不得包含长期凭据、token、API key、用户邮箱明文。 |

`tier` 仅用于观测归类：`fatal` 表示阻断启动或当前能力不可继续；`warn` 表示降级或需用户介入但应用可继续；`info` 表示状态记录（当前仅 Sidecar 日志使用）。

## 2. Setup-only 错误

| code | tier | 来源 | 触发位 | 用户动作 |
| --- | --- | --- | --- | --- |
| `SCOPE_PATH_MIGRATION_FAILED` | fatal | Host setup | `src-tauri/src/state/paths.rs::migrate_v0_flat_user_root` | 按 `data-lifecycle.md §6.1` 检查旧 / 新 user_root，不自动 copy fallback，不直接删除整个 `<config_dir>`；处理后从启动失败页重新启动。 |
| `SCOPE_STALE` | non-retryable | Account-scoped write gate | `commands::scope_guard` | 丢弃旧 generation 的异步回包或保存任务；重新读取当前 scope token 后由用户重试。 |
| `SCOPE_WRITE_FROZEN` | retryable | Account switch | `commands::scope_guard` | 等待账号切换完成；若切换失败则保持 fail-closed，并重新登录或重启应用。 |
| `MAINTENANCE_ACTIVE` | retryable | Account-scoped write gate | `commands::scope_guard` | 等待恢复或重置维护事务结束后重试普通写入。 |
| `UI_PREF_SCHEMA_MIGRATION_FAILED` | fatal | Host setup / 首次 UI pref 打开 | `src-tauri/src/commands/ui_preferences.rs::migrate` | 按 `data-lifecycle.md §6.2` 将 `ui_prefs.db` 重命名为 `.bak` 后重启。 |
| `RESOURCE_SIDECAR_BINARY_MISSING` | fatal | Host setup | `src-tauri/src/resource_check.rs::verify_critical_resources` | 按 `data-lifecycle.md §6.3` 重新安装并检查安全软件隔离。 |
| `RESOURCE_BUNDLED_PYTHON_MISSING` | warn | Host setup | `src-tauri/src/resource_check.rs::verify_critical_resources` | 当前不阻断启动；P9 打包正式化时再评估升格 fatal。 |

这些错误不进入 Tauri command envelope。`MissingResource.hint` 只允许进入日志与 setup failure message，不进入 IPC payload。

## 3. Host lifecycle / sidecar

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `SIDECAR_START_FAILED` | fatal | Host event / lifecycle snapshot | sidecar spawn、端口读取或 health 失败。 |
| `SIDECAR_POST_INIT_FAILED` | fatal | Host event / lifecycle snapshot | sidecar 已启动但 scope 推送失败；不允许发 `sidecar_ready`。 |
| `SIDECAR_OP_FAILED` | warn | Tauri command | `sidecar_*` 运行期命令失败或 sidecar 暂不可用。 |
| `SIDECAR_LOGGING_READY` | info | Sidecar log | sidecar 文件日志初始化成功。 |
| `SIDECAR_UNAUTHORIZED` | warn | Sidecar HTTP envelope（401） | 请求不是经宿主私有管道进来的（0.4.7 管道 4c 起 sidecar 只认管道）；`retryable=false`。正式运行时 sidecar 不监听端口，只有进程内测试客户端会碰到。见 `security-gateway.md` §1.1。 |
| `SIDECAR_EXITED_UNEXPECTEDLY` | fatal（可重试） | Host event / lifecycle snapshot | sidecar 意外退出（含心跳判定卡死后被宿主杀掉，宿主日志记 `SIDECAR_UNRESPONSIVE`，只进日志不下发）且 10 分钟内已自动重启 3 次，预算用完不再自动重启，界面给「重试」。预算内的崩溃发 `sidecar_restarting` 事件，不报错。 |
| ~~`SIDECAR_AUTH_TOKEN_MISSING`~~ | — | — | **0.4.7 管道 4c 退役**：宿主全局令牌随端口一起删掉。退出码 78 不再使用，保留不复用。 |
| `HOST_EXIT_LOCKED` | fatal | 宿主进程退出码 75（sysexits `EX_TEMPFAIL`） | 方案 C：宿主锁 `host.lock`（桥文件同目录）已被别的宿主拿着。常量在 `src-tauri/storage-locator/src/host_runtime.rs`。**第 2 步起已使用**：纯终端宿主 `stabledge-host` 拿锁（间隔 100ms、最多等 10s，同图形版长等）仍被拿着就以 75 退出，标准错误打 `HOST_EXIT_LOCKED: …`；图形版见下文。非 Windows 还没有宿主锁，不会出现。 |
| `HOST_EXIT_SCHEMA_NEWER` | fatal | 纯终端宿主进程退出码 76（sysexits `EX_PROTOCOL`） | 方案 C：数据目录的库版本比本程序新。常量同上。**第 2 步起已使用**：`AppState` 初始化的数据版本预检报 `STORAGE_SCHEMA_TOO_NEW` / `STORAGE_FORMAT_TOO_NEW` 时以 76 退出（`src-tauri/src/host/headless/mod.rs::exit_code_for`），标准错误打 `HOST_EXIT_SCHEMA_NEWER: <原始错误>` 和处理建议。 |
| `HOST_EXIT_SANDBOX_UNREGISTERED` | fatal | 纯终端宿主进程退出码 77（sysexits `EX_NOPERM`） | 方案 C 第 2 步：沙箱启动目录登记后核对，应用标识的五个目录（local_data / data / cache / config / log）不全在名单里（`security::sandbox::all_identifier_dirs_registered`），不往下起 sidecar；标准错误打 `HOST_EXIT_SANDBOX_UNREGISTERED: …`。常量同上。 |
| （退出码 1） | fatal | 纯终端宿主进程退出码 1 | 其余初始化失败（`HOST_EXIT_INIT_FAILED`，`src-tauri/src/host/headless/mod.rs`）：标准错误打 `<启动错误码>: <原始错误>`（启动错误码取自 `observability::classify_startup_error`，如 `STORAGE_SCHEMA_UNREADABLE`、`STARTUP_FAILED`）和处理建议，同时记启动失败。正常退出（`host.shutdown`、Ctrl+C / 关控制台 / 注销 / 关机）退出码 0；宿主不会自己退出。 |

图形版（Windows）启动时两步让位，都在 `app_lifecycle::setup::setup_app` 里、`AppState` 初始化之前：

- **开会话之前先预探**（`host::gui::yield_to_terminal_host`）：只读共享探一下锁，纯终端宿主 `stabledge-host` 拿着就直接让位——它不会自己退出，不必等；也不能先开会话，否则会改写它正在用的会话标记。
- **开会话之后正式拿锁**（`host::lock::acquire_at_startup`，可能同步等最多 10 秒）：还是被拿着就让位。

让位（`host::gui::lock_gate::refuse`）：按锁正文里的宿主形态弹说明框（标题 `tui:bridge.hostLockTitle`；纯终端宿主或正文读不懂时正文 `tui:bridge.hostLockTerminalHost`，让用户运行 `stabledge-tui --stop-host`；图形版时 `tui:bridge.hostLockDesktop`），用户关掉后以 `HOST_EXIT_LOCKED`（75）退出；无窗口启动（`--headless`）不弹框，记 `stabledge::host` target 的 error（`another host holds the host lock; exiting`）后直接以 75 退出。锁**不可用**（打不开锁文件等，`AcquireOutcome::Unavailable`）时不让位，记 warn（`host lock unavailable; starting without it`）照常启动；锁正文写失败同样只记 warn。非 Windows 还没有宿主锁，图形版与纯终端宿主都记一条 warn 照常启动。

`sidecar_ready` 前端订阅完成度属于 P10 UI 切片；P5 只登记依赖，不把它声明为已完成。

### 3.1 Agent 发流互斥（agent_send_message）

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `AGENT_THREAD_STREAM_ACTIVE` | warn | Tauri command（`agent_send_message`，`retryable=false`） | 注册流槽时该 thread 已有活动流（`src-tauri/src/commands/agent/stream.rs` 的 `RegisterStreamResult::ThreadBusy`），按 thread 互斥，不是全局单飞；`message` 为 `thread <id> already has active stream <sid>`。流槽在 `agent_send_message` 收尾（tracker 结束、结束日志）后才释放，前端此时可能已收到终止帧、认为对话空闲，这段窗口里再发就会撞上。**僵尸槽回收（Q-286-3）**：撞上旧槽时宿主先判活（`src-tauri/src/state/stream_liveness.rs::classify_busy`，回收在 `commands/agent/stream_reclaim.rs`）——旧任务已结束、收尾已完成只差注销、sidecar 已换实例的直接回收；终结帧转发后超过 10 秒仍未注销（`STALE_TERMINAL_GRACE_MS`）、或 90 秒没收到任何帧含心跳（`STALE_SILENCE_LIMIT_MS`）的先中止、最多等 5 秒清理（`ABORT_COMPLETION_WAIT_SECS`）再强制回收；回收时广播 `agent_thread_idle`、记 warn 日志（target `stabledge::agent_stream_reclaim`，带原因），然后**只重新注册一次**，再撞上就按活着处理。只有旧流确实还活着才返回本码。另外读循环转发终结帧后最多再等 sidecar 断开 5 秒（`TERMINAL_EOF_GRACE_MS`），前端收尾后强制复位 streaming 时也会请宿主中止本轮（`src/stores/chatActions/streamForcedRelease.ts`），都是为了让流槽尽早注销。本轮没有发出、不计费。前端常量 `ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE`（`src/platform/errorCodes.ts`），Host 侧常量 `agent_codes::THREAD_STREAM_ACTIVE`（`src-tauri/src/commands/agent/constants.rs`）。 |

前端处理（`src/stores/chatActions/sendFailure.ts`）：

- 送达确认（`onUserSegmentSaved`）以 Host 登记了本轮流为准：本流首帧、`agent_active_streams` 出现本 `stream_id` 或命令正常返回，先到为准、只结算一次（`sendConfirmation.ts`）；撞上本码时结算为被拒，`onRejected(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE)`。
- 传了 `onRejected` 的程序化发送（来信、后台子代理结论、预发送队列）软拒绝：撤回本地刚写入的用户段与空 assistant 占位，不显示横幅，由发送方按自己的退避重投（`PEER_STREAM_ACTIVE_RETRY_MS`、`BACKGROUND_STREAM_ACTIVE_RETRY_MS`、`QUEUE_STREAM_ACTIVE_RETRY_MS`），不计入连续失败。三者在认领 / 出队前后还会先用 `agent_active_streams` 判忙（`streamActiveGuard.ts`），把窗口缩到最小。
- 输入框直接发送（Q-286-3 起）：同样带 `onRejected`（outbox 包的结算，`src/features/chat/outbox/outboxSend.ts`），撤回用户段，原文进输入框上方的「未发出」条（`thread_outbox` 记 `failed`，重启后仍在），由用户重发 / 编辑 / 删除。不走 outbox 的其余直接发送仍保留用户段，横幅用专门文案 `chat:errors.codes.threadStreamActive`（「上一轮还在收尾，请稍后重发」）。
- 两种情况都只移除本轮自己写入的 streaming 态，不清别的流（含恢复出的 Host 活动流）。
- 前端视为已知码（`src/entities/errors/hostErrorCatalog.ts` 的 `HOST_KNOWN_ERROR_CODES`）：错误通知的 `decision.known=true`，诊断报告输出 `known: true`。
- 来信投递等确认超时（`PEER_SAVE_TIMEOUT_MS`）时先查 `agent_active_streams`：本轮 `stream_id` 仍在跑就按已送达结算，不在跑才释放认领。

终端版桥（`turn.send`、专注 runner）在写库前先按对话占位，撞上时报桥自己的码，不走上面的 `AGENT_THREAD_STREAM_ACTIVE`：

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_TURN_BUSY` | warn | 终端版桥应答（`turn.send`） | 这条对话正在别处跑一轮：本桥另一条连接或专注 runner 占着位（`src-tauri/src/tui_bridge/turn_slot.rs`），或宿主流槽 `state.stream_abort` 里已有这条对话（图形版、手机、渠道起的）。占位在写用户消息、建 stream id 之前，所以被拒的一轮什么都没写、没发出、不计费；一轮跑完先放位再推 `turn_end`。`message_key` 为 `tui:bridge.turnBusy`。终端版把原文放回输入框并提示，不自动重试（`tui/src/app/turn.rs`）。公开说明见 `docs/桥协议.md` §7。 |
| `TUI_BRIDGE_LOGOUT_FAILED` | warn | 终端版桥应答（`auth.logout`） | 终端里退出登录没做完（`src-tauri/src/tui_bridge/logout.rs`）。先删已存会话（钥匙串 / 凭据管理器，或本地凭据文件：Linux 无窗口宿主钥匙串不能用、Windows 无凭据集会话；Linux 钥匙串与凭据文件两份一起删）：删失败且不是 Linux 钥匙串锁着的延后（延后照常成功，回 `cleared: "deferred"`；Windows 不会延后，删失败一律回本码），直接回本码，同步、凭据会话、身份都没动，仍是登录状态。会话删掉以后撤销凭据会话或清身份出错也回本码，这时已先广播 `auth_changed`。原始错误码与原因只进宿主日志（`stabledge::tui_bridge`，`tui logout failed`）。`message_key` 为 `auth:logout.cleanupFailed`（同图形版）。公开说明见 `docs/桥协议.md` §4.21。 |
| `TUI_BRIDGE_OAUTH_FLOW_NOT_FOUND` | warn | 终端版桥应答（`*.oauth.cancel`、`*.oauth.complete_manual`、`cli.login.cancel`）与 `*.oauth.completed` 推送的 `error_code` | 方案 C O1 纯终端授权（`src-tauri/src/tui_bridge/oauth.rs`、`oauth_flows.rs`）：这次授权已经不在了（超时、已取消、已了结、已经交过一次），或 `flow_id` 不是本连接发起的这一类（别的连接的当不存在）；服务层丢掉了结通道（同一对象重新发起把它顶掉、账号切换清空）时，了结推送也用本码。`message_key` 为 `tui:bridge.oauth.flowNotFound`。公开说明见 `docs/桥协议.md` §8.3。 |
| `TUI_BRIDGE_OAUTH_MANUAL_INVALID` | warn | 终端版桥应答（`plugin.oauth.complete_manual`、`mcp.oauth.complete_manual`） | 粘回来的回调地址不是这次授权的：host / port / path 与 `redirect_uri` 对不上、state 不对或参数重复。回调地址不进错误文本，日志只记 `security::redaction::redact_callback_url` 脱敏后的地址。`message_key` 为 `tui:bridge.oauth.manualInvalid`。 |
| `TUI_BRIDGE_OAUTH_CALLBACK_UNSUPPORTED` | warn | 终端版桥应答（`plugin.oauth.complete_manual`） | 对 `https_relay`（UB 中转回调）的授权调 `plugin.oauth.complete_manual`（`host::oauth_flow::ManualError::Unsupported`）：回调落在 UB，宿主轮询中转拿结果，不收粘贴的地址，授权仍在进行；`message_key` 为 `tui:bridge.oauth.manualUnsupported`。中转授权的错误码见 §39.7。0.4.6 起 `plugin.oauth.begin` 不再回本码：custom_scheme（deep-link）插件在纯终端照常发起，应答 `callback_kind` 为 `custom_scheme`、`manual_paste` 为 `true`，用户把浏览器跳到的 `stabledge://…` 地址经 `complete_manual` 粘回来，校验同 deep-link 回调（Q-268）；原 `message_key` `tui:bridge.oauth.callbackUnsupported` 已删。 |
| `TUI_BRIDGE_OAUTH_NO_DEFAULT_FORGE` | warn | 终端版桥应答（`forge.oauth.start`） | 请求没带 `host`，宿主配置里也没有开放设备码登录的代码托管平台（`forge::oauth::service::StartError::NoDefault`；默认取配置里第一个可设备码登录的平台，代码里不写死任何一家）。同步返回，不发起授权。`message_key` 为 `tui:bridge.oauth.noDefaultForge`。 |
| `TUI_BRIDGE_EXPORT_FAILED` | warn | 终端版桥应答（`threads.export`） | 方案 C N2：导出的 Markdown 没能写进文件（目录不可写、磁盘满等），`message_key` 为 `tui:bridge.exportFailed`，`params.error` 是系统错误原文。客户端提示换个目录再试（`/export <序号> <目录>`），不自动重试。详见 §80。 |
| `TUI_BRIDGE_FORK_REFUSED` | warn | 终端版桥应答（`threads.fork`） | 方案 C N2：这条对话现在不能分叉（规则同图形版侧栏「分叉」），或新对话的文件访问范围没设上、已撤销；错误对象带 `reason`（原因名）。客户端把 `message` 给用户看，不自动重试。详见 §80。 |
| `TUI_BRIDGE_UNSUPPORTED` | warn | 终端版桥应答（`host.shutdown`、`focus.*` 的屏幕与窗口目标） | 方案 C 第 2 步：这个宿主不支持该请求（`src-tauri/src/tui_bridge/protocol.rs` 的 `codes::UNSUPPORTED`）。图形版收到 `host.shutdown` 回本码，`message_key` 为 `tui:bridge.hostShutdownUnsupported`（从托盘菜单退出）；纯终端宿主的进程内总线还没就绪、退出请求送不出去时也回本码，`message_key` 为 `tui:bridge.hostShutdownFailed`（带 `error`）。不开 `focus-screen` feature 的宿主（纯终端宿主）收到屏幕 / 窗口的选取、目标清单请求回本码，`message_key` 为 `tui:bridge.focusScreenUnsupported`；`focus.probe` 不报错，屏幕与窗口都标 `host_unsupported`。客户端把 `message` 给用户看，不要自动重试。 |
| `MOBILE_LISTENER_UNAVAILABLE` | warn | Tauri command 与终端版桥应答（`mobile.*` 的配对、开启监听） | 宿主还没就绪：宿主上下文（`host::try_app_state`）还没装好时 `ensure_listener` / `issue_code` 回本码，什么都不动（`src-tauri/src/mobile/listener_host.rs`）。方案 C 手机随行去 tauri 化后，纯终端宿主与图形版一样支持扫码配对、局域网监听、中转与离线推送，正常启动后不会出现；只在启动早期或宿主上下文装配失败时出现。桥上 `message_key` 为 `tui:mobile.error.listenerUnavailable`（该文案仍写「请在图形版里配对」，待终端会话改）。监听本身启动失败仍是原来的 `MOBILE_LISTEN_FAILED`。纯终端宿主拒收业务帧见 §71。 |

## 4. Scope / KB

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `SCOPE_NOT_PUSHED` | warn | Sidecar HTTP envelope / tool string | sidecar 尚未收到 Host 下发的 scope，或 KB 必要路径未配置。P5 起 HTTP envelope 可附带 `code=SCOPE_NOT_PUSHED`、`retryable=true`。 |

### 4.1 `kb_db_path` 与 scope payload 的合并评估（P5 评审深修）

P5 评审要求给出明确结论而不是悬而未决的"评估边界"。

- **当前事实**：`kb_db_path` 由 `PUT /api/v1/settings/knowledge` 单独写入 sidecar `app.config`，主 scope payload（`PUT /api/v1/settings/scope`）只承载 `tenant_id` / `user_id` / `department_id` / `user_root` / `knowledge_base_path` 与 identity 预留字段。两个端点共享同一 `_require_kb_scope()` guard：缺任一字段 KB 路由立即返回 `SCOPE_NOT_PUSHED`，因此**功能上不会出现"只设置了 scope 没有 kb_db_path"导致的静默错路径**。
- **结论**：**P5 维持分裂入口，不合并**。理由：
  1. `kb_db_path` 与 scope 的写入语义不同——scope 是登录态绑定的身份维度，kb_db_path 是用户在 onboarding / 设置页主动选择的本地路径；二者的 reset 触发条件、UI 入口、写入频率都不同。
  2. 真正能合并的前提是"kb_db_path 也由 Host 在 scope 推送阶段统一计算并下发"——这要求 Host 拥有 KB 路径的权威来源。当前 `UserConfig::knowledge_base_path` 已经在 Host 侧，但仍需先把 sidecar 的 `set_knowledge_base_path()` 入口替换成只接受 scope payload 的版本，属物理 wire 改造而非 P5 的可观测性范围。
  3. 不合并并未在 P5 范围引入新的失败路径——`SCOPE_NOT_PUSHED` 已经覆盖"两端点其一未推送"的所有错误形态。
- **后续触发条件**：以下任一发生再开切片合并入口：
  - P6 前端结构拆分时 `KBPanel.tsx` / `OnboardingWizard.tsx` 对"设置完整 scope"的双调用变成 ≥3 处重复样板；
  - P10 sidecar lifecycle UI 引入"重新推送 scope" 按钮，需要保证一次按钮触发恢复完整 KB 能力（届时合并能简化重试链路）；
  - P11 引入 ABAC / 多租户隔离时把 `kb_db_path` 提升为身份字段（届时**必须**进 scope payload，否则跨租户隔离不闭合）。
- **归属切片**：合并改造由后续切片承接，不再属于 P5 / P6 范围。优先归 P11；若 P11 之前被 P6 / P10 触发，可在对应切片内独立提案。

## 5. Storage reset

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `STORAGE_RESET_OP_FAILED` | fatal | Tauri command | 停机前的预览或计划构建失败（CredentialRegistry 不可读等），运行时、凭据与磁盘均未动。 |
| `STORAGE_RESET_CONFIRM_REJECTED` | warn | Tauri command | confirm phrase 不匹配，未触磁盘 / keyring。 |
| `STORAGE_RESET_PLAN_STALE` | warn | Tauri command | 预览后账号、Registry 或凭据计数变化，需重新预览。 |
| `STORAGE_RESET_INTERRUPTED` | fatal | Tauri command | 账号运行时已停机，凭据与磁盘未动；保持维护窗口，前端引导重启。 |
| `STORAGE_RESET_PARTIAL` | fatal | Tauri command | 凭据可能已清理而 `user_root` 未删净；前端清除 `se_auth*` 并重启，重新登录后可再次重置。 |
| `STORAGE_INTEGRITY_STATUS_FAILED` | warn | Tauri command | 更新完整性基线读取或确认失败；不影响启动，设置页告警不可用。 |

正式构建与 debug 构建共用设置页“重置当前账号数据”入口（`ResetUserDataSection`）。

### 5.1 user.db 写锁争用（SQLITE_BUSY）策略

不新增错误码：BUSY 重试用尽后沿用各命令原有错误码（如 `thread_update` / `thread_messages_save` 的存储失败）原样上抛，前端提示不变。常量集中在 `src-tauri/src/storage/db/busy.rs`。

| 常量 | 值 | 说明 |
| --- | --- | --- |
| `SQLITE_BUSY_TIMEOUT` | 8s | 所有读写 user.db 的开库点统一设置（原为 rusqlite 默认 5s，部分点各写一份）；高于最长 IMMEDIATE 写事务（大会话整段保存 + FTS 重建）。 |
| `BUSY_RETRY_MAX_ATTEMPTS` | 3 | busy_timeout 等满仍拿不到锁时的整体重试次数（含首次）。 |
| `BUSY_RETRY_BASE_DELAY` | 100ms | 退避基数，每次翻倍。 |

- 先读后写的写路径（技能 upsert / stale 标记 / 使用计数、`thread_update`、cache boundary commit、中断记录）一律开 `BEGIN IMMEDIATE`，避免 DEFERRED 事务读后升级写锁时直接 BUSY 而不等待。
- 只对 `SQLITE_BUSY` / `SQLITE_LOCKED` 重试；revision 冲突、约束错误、只读库等非 busy 错误立即返回、不退避。
- 文件哈希、目录存在性等非 DB 工作放在事务外，持锁期间只做 SQL。
- 0.4.5 起沿用同一组常量的两处：子代理沙箱记录（`git_worktree/sandbox/store_retry.rs`，异步退避）用尽后返回 `SANDBOX_STORE_FAILED`（已有码，见 §9.2）；`/secure/subagent-state` 的「释放孤儿租约」（`security/server/routes/subagent_state_sweep.rs`）用尽后只记 warn、继续派发，不再返回 500 `release orphaned leases: database is locked`。主事务改为 `BEGIN IMMEDIATE`。

## 6. Data recovery

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `DATA_RECOVERY_SCAN_FAILED` | warn | Tauri command | `data_recovery_scan`：配置目录 / `system.db` 不可读，无法枚举候选目录。 |
| `DATA_RECOVERY_SOURCE_REJECTED` | warn | Tauri command | 传入的 `sourceRoot` 不是扫描器能枚举出的本机 identity scope 目录，或就是当前账号目录。 |
| `DATA_RECOVERY_SOURCE_DB_UNREADABLE` | warn | Tauri command | 源 `user.db` 快照 / 迁移失败（源 schema 比当前应用新、文件损坏等）。 |
| `DATA_RECOVERY_TARGET_DB_FAILED` | warn | Tauri command | 打开或写入当前账号 `user.db` 失败。 |
| `DATA_RECOVERY_SESSION_FAILED` | fatal | Tauri command | journal 缺失/损坏、目标快照校验失败、持久化失败或运行期最终重载失败；不得标记 complete。 |
| `DATA_RECOVERY_PLAN_STALE` | warn | Tauri command | approve/apply 时源 fingerprint、目标 scope token 或 plan hash 已变化，必须重新 inspect。 |
| `DATA_RECOVERY_SESSION_REQUIRED` | warn | Tauri command | 旧直写合并入口已禁用，调用方必须走 inspect → approve → apply。 |
| `DATA_RECOVERY_SOURCE_NOT_OWNED` | warn | Tauri command | 0.4.5 P0：inspect / approve / apply 的来源目录是本机候选目录，但不能证明属于当前账号（判定：同 scope 租户且同后端账号 ID；不同账号、不同租户、无后端账号 ID 标签、v0 扁平目录或未登录一律拒绝）。不可重试；扫描本身只返回本人目录，正常 UI 路径不会触发。 |

## 7. UI preferences

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `UI_PREF_DB_OPEN_FAILED` | warn | Tauri command | 打开 `ui_prefs.db` 失败，可短重试但通常需要用户介入。 |
| `UI_PREF_SCHEMA_INIT_FAILED` | warn | Tauri command | 已弃用，仅为 wire 兼容保留。 |
| `UI_PREF_SCHEMA_MIGRATION_FAILED` | fatal | setup / Tauri command | SQLite schema migration 失败，启动失败引导链接到 `data-lifecycle.md §6.2`。 |
| `UI_PREF_QUERY_FAILED` | warn | Tauri command | 查询偏好失败。 |
| `UI_PREF_WRITE_FAILED` | warn | Tauri command | 写入偏好失败。 |

### 7.0 侧栏项目排序（workspace_set_order）

宿主真相源 `src-tauri/src/commands/workspace/order.rs`。前端放下拖拽后乐观更新，失败时回滚并重拉列表。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `WORKSPACE_ORDER_INVALID` | warn | Tauri command | 排序请求不合法：空列表、重复 / 空白 uuid、超过 1000 项或含未登记的项目；整体不写入。 |

### 7.1 开机启动（autostart）

宿主真相源 `src-tauri/src/autostart/codes.rs`，命令 `app_autostart_get` / `app_autostart_set`。设置页切换失败时回滚开关并提示。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `AUTOSTART_READ_FAILED` | warn | Tauri command | 读 HKCU `Run` / `StartupApproved\Run` 失败或取不到当前 exe 路径；设置页不展示开关。 |
| `AUTOSTART_WRITE_FAILED` | warn | Tauri command | 写入 / 删除开机启动项失败（如被安全软件拦截）。 |
| `AUTOSTART_UNSUPPORTED` | warn | Tauri command | 当前平台暂不支持（macOS）；`app_autostart_get` 返回 `supported=false`，前端已隐藏开关，正常不会触发。 |

### 7.2 更新安装包后台下载（update_staging）

宿主真相源 `src-tauri/src/update_staging/codes.rs`，命令 `updates_background_download` / `updates_staged_get` / `updates_staged_install`（`docs/安装器与更新方案.md` §5.5）。后台下载失败界面不提示，只记日志，下次检查更新时重试；「重启并更新」失败时界面回到手动的「下载并安装」。前端常量在 `src/platform/updateStagingErrorCodes.ts`（`UPDATE_STAGING_ERROR`，不并入 `ERROR_CODE`）。三条命令只许主窗口调用，别的窗口调用得到的是 `PLUGIN_WINDOW_COMMAND_DENIED`，不在下表里。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `UPDATE_STAGING_NOT_CONFIGURED` | warn | Tauri command | 当前构建没有配置更新通道（本地构建、fork），更新插件未注册。前端在没有更新通道时不会发起，正常不会触发。 |
| `UPDATE_STAGING_IN_PROGRESS` | warn | Tauri command | 已有一次后台下载在进行，或安装包已交给安装器、应用正在退出。可重试。 |
| `UPDATE_STAGING_VERSION_UNAVAILABLE` | warn | Tauri command | 界面要的版本现在不是更新服务器给出的版本（已无更新、已有更高版本，或版本号含不能做文件名的字符）。要先重新检查更新，原样重试无意义。 |
| `UPDATE_STAGING_DOWNLOAD_FAILED` | warn | Tauri command | 查询更新、下载或验签失败（含 30 分钟整体超时）。可重试。 |
| `UPDATE_STAGING_PACKAGE_UNSUPPORTED` | warn | Tauri command | 更新包不是单个可执行安装包（压缩包 / MSI），或当前平台不是 Windows。 |
| `UPDATE_STAGING_WRITE_FAILED` | warn | Tauri command | 取不到应用缓存目录，或安装包写不进去（磁盘满、被安全软件拦截）。可重试。 |
| `UPDATE_STAGED_NOT_FOUND` | warn | Tauri command | 要安装的版本没有下载好，或磁盘上的文件与下载时记下的 SHA-256 对不上（此时登记已作废）。 |
| `UPDATE_STAGED_LAUNCH_FAILED` | warn | Tauri command | 安装包进程启动失败；应用不退出，登记保留。 |

**Linux（deb / rpm）。** 检查、下载、安装都在宿主：`updates_check`（宿主查更新，返回版本、修订号、说明，没有更新返回 `null`，清单接口回 204 也按没有更新）和 `updates_package_identity`（本机包类型 `linux-deb` / `linux-rpm` / `linux-unknown` 和修订号）两条命令同样只许主窗口调用；上面三条命令在 Linux 上多一个可选修订号参数（`expectedRevision` / `revision`），不传时不核对。修订号对不上时 `updates_background_download` 以 `UPDATE_STAGING_VERSION_UNAVAILABLE` 失败。认不出本机包类型时下载以 `UPDATE_STAGING_PACKAGE_UNSUPPORTED` 失败，界面直接弹更新窗口、给「手动安装」。安装由更新安装小程序（经 pkexec 提权）完成，结果按下表对码；前端常量 `UPDATE_LINUX_ERROR`（同一文件），文案和处理见 `src/features/updates/hostUpdateErrors.ts`。任何一种失败应用都照常运行，界面一直给「重试」和「手动安装」，不自动重试（包括小程序 20）。标「丢包」的码宿主已删掉那份安装包，重试从头下载；其余保留安装包，重试直接再装。

| code | tier | 小程序 / pkexec 退出码 | 说明 |
| --- | --- | --- | --- |
| `UPDATE_LINUX_HELPER_MISSING` | warn | —（不调 pkexec） | 这个构建没带更新安装小程序：不支持应用内安装，提示手动安装。 |
| `UPDATE_LINUX_ELEVATOR_MISSING` | warn | — | 系统里没有 pkexec。 |
| `UPDATE_LINUX_BAD_REQUEST` | warn | 10 | 调用不对（参数、文件属主、大小）。 |
| `UPDATE_LINUX_BAD_SIGNATURE` | warn | 11 | 签名不对。丢包。 |
| `UPDATE_LINUX_BAD_PACKAGE` | warn | 12 | 包的类型、包名、架构、版本格式不对。丢包。 |
| `UPDATE_LINUX_NOT_NEWER` | warn | 13 | 包的版本不比已装的高。丢包。 |
| `UPDATE_LINUX_SYSTEM_STATE` | warn | 14 | 系统状态不对（查不到已装的包、没有包管理器）。 |
| `UPDATE_LINUX_UNKNOWN_KEY` | warn | 15 | 签名用的密钥这个版本的小程序不认识。 |
| `UPDATE_LINUX_PACKAGE_HELD` | warn | 16 | 用户把包锁住不升。 |
| `UPDATE_LINUX_PKG_MANAGER_BUSY` | warn | 20 | 包管理器一直被占用；用户稍后手动重试，界面不自动重试。 |
| `UPDATE_LINUX_INSTALL_FAILED` | warn | 21 | 没装上，旧版还在；`message` 带包管理器输出的最后一段，界面显示在文案下面。 |
| `UPDATE_LINUX_NO_SPACE` | warn | 22 | 磁盘空间不够。 |
| `UPDATE_LINUX_INSTALL_INCOMPLETE` | warn | 23 | 装到一半，要手动安装；`message` 带包管理器输出的最后一段。 |
| `UPDATE_LINUX_HELPER_BUSY` | warn | 30 | 已有一个小程序在跑。 |
| `UPDATE_LINUX_AUTH_CANCELLED` | warn | pkexec 126 | 用户在授权框点了取消。 |
| `UPDATE_LINUX_AUTH_FAILED` | warn | pkexec 127 | 没有权限、授权出错或系统里没有授权代理。 |
| `UPDATE_LINUX_UNKNOWN_RESULT` | warn | 其它 | 小程序没写出看得懂的结果，或给了这个版本不认识的码。 |

小程序退出码 0 时宿主重启应用，不返回错误。

## 8. Diagnostics

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `DIAGNOSTICS_OP_FAILED` | fatal | startup gate（前端本地） | 启动失败探测 IPC（`diagnostics_startup_failure_get`）自身失败时，前端以 fatal 本地状态保持启动阻断并提供重启入口。 |
| `DIAG_BUNDLE_DIALOG_FAILED` | warn | Tauri command | `diagnostics_log_bundle_export` 的保存对话框没能打开或返回（`src-tauri/src/diag/codes.rs`）；用户取消不算错误，返回 `null`。 |
| `DIAG_BUNDLE_WRITE_FAILED` | warn | Tauri command | 打包日志时读日志或写 zip 失败，半成品 `.partial` 已删除；前端在错误条 / 设置 › 诊断下方显示原因。 |
| `DIAGNOSTICS_DATA_DIR_OPEN_FAILED` | warn | Tauri command | 启动失败页「打开数据目录」（`diagnostics_data_dir_open`，不依赖 AppState）失败：`<config_dir>`（`storage::data_root::config_dir`，与 setup 同源）不存在，或文件管理器没能启动。只打开、不写入；失败页就地显示原因（`startup.action.openDataDirFailed`）。 |
| `DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED` | warn | Tauri command | 「只重置界面偏好」（`diagnostics_ui_prefs_reset`）被拒：本次启动失败码不是 `UI_PREF_SCHEMA_MIGRATION_FAILED`，或宿主没记下 `ui_prefs.db` 的位置（`observability::record_ui_prefs_db_path`，写入点 `ui_preferences::open_db`）。不收前端路径；没有改动任何文件。 |
| `DIAGNOSTICS_UI_PREFS_RESET_FAILED` | warn | Tauri command | 把 `ui_prefs.db`（及 `-wal` / `-shm` / `-journal`）改名为 `ui_prefs.db.bak-<YYYYMMDD-HHMMSS>`（重名追加 `-2`、`-3`…）失败，message 带系统错误；已改名的文件尽量改回，不删除任何文件（`data-lifecycle.md §6.2`）。失败页就地显示原因（`startup.action.resetUiPrefsFailed`），可关闭占用程序后重试。 |

### 8.1 前端本地错误（聊天错误条）

前端自己合成、写进 `errorNoticeByThread` 的本地码，以及会经 `CommandError` 落进聊天错误条的常见宿主码，登记在 `src/entities/errors/localErrorCodes.ts` / `localErrorPolicy.ts`（`LOCAL_ERROR_CATALOG`，与 `DAB_ERROR_CATALOG` 同型并强制穷举）。`decideDabError` 先查 DAB 目录，再查本目录，都没命中（含空码、其余宿主码）才落到 `errors.codes.unknown`。错误条只渲染 `textKey` 文案，不显示 `detail.message`（宿主 message 可能带本机路径和 SQL）；message 只进日志和用户主动复制的错误详情。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `THREAD_HYDRATION_FAILED` | warn | chat error notice（前端本地） | 发送前补全完整对话失败，本条消息未发出；文案 `errors.codes.threadHydrationFailed`。 |
| `THREAD_SAVE_FAILED` | warn | chat error notice（前端本地） | 对话落盘失败；内容仍在内存里，下次发送前自动补存；文案 `errors.codes.threadSaveFailed`。 |
| `MODE_SWITCH_FAILED` | warn | chat error notice（前端本地） | 发送前落地暂存的模式切换失败（含 Complex 任务未确认放弃、目标会话不存在），本条消息未发出；文案 `errors.codes.modeSwitchFailed`。 |
| `THREAD_FORK_FAILED` | warn | chat error notice（前端本地） | 分叉被拒绝（在途回合 / 进行中的 Complex 任务）或宿主分叉命令失败；文案 `errors.codes.threadForkFailed`。 |
| `TURN_INTERRUPTED_APP_EXIT` | warn | chat error notice（前端本地） | 打开对话时宿主中断记录仍是 `running`（上一轮进行到一半应用就退出了），前端补出这条错误条并上报宿主；文案 `errors.codes.turnInterruptedAppExit`。 |
| `SKILL_RESULT_RETRY_FAILED` | warn | SSE `error` 帧（sidecar 本地码，Q279） | DAB 以 `dab_encryption_skill` 拒收某个技能工具结果，sidecar 按 tool_use_id 换成占位文本、自动重发一次后仍被拒，本轮结束（status 400，retryable=false，不换模型）；源 `python/app/agent/skill_result_constants.py`；文案 `errors.codes.skillResultRetryFailed`。 |
| `SKILL_RESULT_UNLOCATABLE` | warn | SSE `error` 帧（sidecar 本地码，Q279） | 同上拒收，但 DAB 没给 tool_use_id 或给的 id 在本次请求里找不到技能结果，无法替换，本轮直接结束不重发；文案 `errors.codes.skillResultUnlocatable`。 |
| `CACHE_BOUNDARY_PERSIST_FAILED` | warn | SSE `error` 帧（sidecar 本地码，`CacheBoundaryPersistError.code`） | 调模型前把缓存边界写进本机宿主（`/secure/cache-boundary/commit`）既不能降级也补救不了，本轮停止：只剩宿主判请求无效（409 以外的 4xx，status 照带）与回执对不上（status 0）两种。宿主的 CAS 409（`cache epoch CAS failed`）、超时与 5xx 都在 sidecar 降级为未持久化继续本轮，不出本码（11-19 现场之前会以空码 `internal_error` 中断，见 `python/app/agent/context/cache_boundary_persist.py`）。帧带 `retryable=true`，message 为固定文案、不带宿主响应体；源 `python/app/agent/context/cache_boundary_constants.py`。前端 `retryMode: "bounded"`、有重试按钮，`features/chat/errors/cacheBoundaryAutoRetry.ts` 对同一用户轮自动原地重跑 `CACHE_BOUNDARY_AUTO_RETRY_MAX`=1 次（走错误条「重试」同一条路，轮内执行过工具、有插话等不能重跑时不重跑）；文案 `errors.codes.cacheBoundaryPersistFailed`。 |
| `AGENT_OP_FAILED` | warn | chat error notice（宿主码） | `agent_send_message` 等失败；文案 `errors.codes.agentOpFailed`。 |
| `SIDECAR_OP_FAILED` | warn | chat error notice（宿主码） | 后台服务未就绪；文案 `errors.codes.sidecarOpFailed`。 |
| `SCOPE_STALE` | warn | chat error notice（宿主码） | 账号作用域已换代，本次操作被丢弃；文案 `errors.codes.scopeStale`。 |
| `SCOPE_WRITE_FROZEN` | warn | chat error notice（宿主码） | 账号切换中写入冻结；文案 `errors.codes.scopeWriteFrozen`。 |
| `MAINTENANCE_ACTIVE` | warn | chat error notice（宿主码） | 恢复 / 重置维护事务进行中；文案 `errors.codes.maintenanceActive`。 |

预发送队列：DAB 目录（`dabErrorCatalog.ts`）与本目录的每一项都必须声明 `pausesQueue`。一轮以错误结束时，`useQueuedMessages` 只在 `decision.pausesQueue` 为 true 时暂停队列；unknown（含空码）一律暂停。本节本地码中只有 `MODE_SWITCH_FAILED` 与 `SKILL_RESULT_UNLOCATABLE`（历史未改，下一条大概率再被拒）、`CACHE_BOUNDARY_PERSIST_FAILED`（先停住等自动重跑，重跑开流时 `beginTurn` 清掉暂停）暂停（§9 的 sidecar 本地码 `TOOL_ARGUMENTS_EMPTY_LOOP` 也登记在同一目录，同样暂停），`SKILL_RESULT_RETRY_FAILED`（被拒结果已在历史里换成占位）与 `THREAD_SAVE_FAILED` / `THREAD_HYDRATION_FAILED` / `THREAD_FORK_FAILED` / `TURN_INTERRUPTED_APP_EXIT` 可自愈或仅告知，不暂停；上表 5 个宿主码均暂停。强制发送不受暂停影响。

日志：错误条每次新出现（或被替换），`features/chat/errors/logChatErrorNotice.ts` 经 `logger.warn("[chat:error-notice]", …)` 写入 host.log，字段为 `threadId / code / known / retryable / requestId / streamId / message`（message 截断到 300 字）；同一 threadId+code 30 秒内只记一次。`platform/log.ts` 的脱敏除 token / email 外，还把 `C:\Users\<name>`（任意盘符、正反斜杠）与 `/Users/<name>` 中的账户名替换为 `[USER]`。

`.migration_v2_status` 不是新的 fatal 错误码。它是非致命迁移的诊断状态文件，当前无 UI 展示；排障时直接查看该文件的 `failures / migrated_threads / last_error`，处置见 `data-lifecycle.md §6.4`。

## 9. Agent 工具执行

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `TOOL_ARGUMENTS_INVALID` | warn | Sidecar 工具结果（`tool_results[].error_code`，不进 HTTP envelope） | 工具入参校验失败：工具主动抛 `ToolArgumentError`，或入参过不了工具的 `tool_call_schema`。定义在 `python/app/tools/tool_errors.py`（`app.agent.tool_errors` 转出），由 `nodes/tool_execution.py` 写入。确定性错误，不重试：`services/repeat_failure_guard.py` 拦下本轮内工具与参数都相同的再次调用，并补发同码的 tool_result 要求改参数或换做法。工具内部校验 Host 响应等抛出的 `ValidationError` 不记此码。参数整体包进 `{"input": "<JSON>"}` 的调用先由 `tool_node` 展开成平铺参数再执行（`services/wrapped_arguments.py`，回执前加一句提示；`input` 本身是参数的工具如 terminal 只在原参数过不了、展开后能过 schema 时才展开），展开后仍不合法才记此码。 |
| `TOOL_ARGUMENTS_EMPTY` | warn | Sidecar 工具结果（`tool_results[].error_code`，不进 HTTP envelope） | 工具调用参数为空或缺必需字段，工具没有执行（不弹确认）。判定口径统一在 `python/app/llm/proxy/required_tool_args.py`，必需字段从工具 schema 自动推导（流式守卫按本次请求发出的 `tools`，执行层按工具的 `tool_call_schema`，`services/empty_args_guard.py`）：参数为空时，缺任何顶层必需字段（顶层 `required`、判别字段、`oneOf`/`anyOf` 各分支共同必填的字段）都算，所有工具都覆盖；给了参数时只看判别字段（如 terminal / text_file 的 `action`），只是少写普通字段的仍记 `TOOL_ARGUMENTS_INVALID`。拿不到 schema 时用兜底登记 `TOOL_REQUIRED_ARG_FIELDS`（测试核对它都能从真实 schema 推出）。`{"input": "<JSON>"}` 包装按里面那层判定。同一口径也用在流式 done 边界与重试守卫对结果的复核（`tool_call_guard.raise_if_result_tool_calls_incomplete`，抛 `IncompleteToolCallError` 并带 `missing_fields`；连续 `MISSING_ARGS_STOP_AFTER`=2 次这类失败不再原样重发，交给换模型），所以进到工具层的多是重试 / 换模型后仍为空的调用。回执按本轮内该工具连续次数升级（`tool_errors.empty_arguments_message`）：第 1 次要求补全参数重试，第 2 次起要求不要再调用该工具、改用文字说明或询问用户，第 3 次告知本轮已停止。2026-11-13 兜底模型 glm-5.3-flashx 连续 285 次 `terminal({})` 的现场。 |
| `IMAGE_REQUEST_REJECTED` | warn | SSE `error` 帧（sidecar 本地码） | 实际含图片块的请求收到本地核心或上游 400，建议换一个支持图片的模型，暂停队列，不原样重发。只变更展示码，诊断沿用上游原码、状态和追踪信息；上下文超长仍走既有处理。 |
| `TOOL_ARGUMENTS_EMPTY_LOOP` | warn | SSE `error` 帧（sidecar 本地码，`EmptyToolArgsLoopError.code`） | 同一轮内同一工具连续 `EMPTY_ARGS_MAX_CONSECUTIVE`=3 次记 `TOOL_ARGUMENTS_EMPTY`（中间该工具成功一次即重新计数，别的工具的结果不打断），agent 节点在下一次调模型前抛错结束本轮（`services/empty_args_guard.raise_if_empty_args_loop`）；工具结果已先写进状态，历史里每个调用都有结果。message 写明工具名与次数、建议重试或换模型。前端登记在本地码目录（`src/entities/errors/localErrorCodes.ts` / `localErrorPolicy.ts`），文案 `errors.codes.toolArgumentsEmptyLoop`，无重试按钮（重发由用户在输入框完成），暂停预发送队列（这一轮的模型在反复吐空参数，下一条大概率还落到它身上）。 |
| `SUBAGENT_REPORT_INVALID_ID` / `SUBAGENT_REPORT_INVALID_MODE` / `SUBAGENT_REPORT_TOO_LARGE` | warn | Security Gateway `/secure/subagent-report/write`、`/secure/subagent-report/delete`（`SecurityError::Validation`），sidecar `write_report` 转成 `Error:` 工具结果；`restore_report` 删除失败只记日志 | 研究子代理写报告被拒（删除只会遇到 `INVALID_ID`）：ID 不能当路径段或是工作树作用域、`mode` 不是 append / replace、写入后超过 1 MiB。常量在 `src-tauri/src/security/subagent_report.rs`。确定性错误，不重试；超限时子代理应改用 replace 精简报告。见 `docs/security-gateway.md` §2.5.1b。 |
| `SUBAGENT_REPORT_READ_ONLY` / `SUBAGENT_REPORT_OTHER_THREAD` | warn | 文件网关（`fs_guard`）的路径拒绝，经文件工具结果返回 | 通用文件通道写报告目录，或别的对话读这份报告。报告只能由 `write_report` 写、只给所属对话（含其隔离工作树子代理）读。需要改报告时另存到项目里。`OTHER_THREAD` 的文案（0.4.6，`subagent_report::other_thread_message`）带所属对话 ID，并提示：请所属对话用 `subagent_tool(action="save_report")` 或报告卡片「存入项目」另存到工作区 `docs/subagent-reports/`，再按普通项目文件读；可以用 `conversation send` 请对方另存。 |
| `SUBAGENT_REPORT_NO_PROJECT` / `SUBAGENT_REPORT_NOT_FOUND` / `SUBAGENT_REPORT_NAME_EXHAUSTED` / `SUBAGENT_REPORT_SAVE_FAILED` | warn | Tauri 命令 `subagent_report_save_to_project`（`SerializableError.code`），前端报告卡片「存入项目」按钮弹 toast；Security Gateway `/secure/subagent-report/save`（错误体 `{code, message}`，状态码依次为 422 / 404 / 409 / 500），sidecar `subagent_tool(action="save_report")` 转成 `{"error": {code, message}}`（宿主没给码时——网关不通、超时、非 JSON 错误体——一律是 `SUBAGENT_REPORT_SAVE_FAILED`，原因不为空） | 把调研报告存到项目 `docs/subagent-reports/<标题>.md`（5e）失败：对话没有绑定单个本地项目（全局 / 联调组 / SSH）、源文件不是本对话的子代理报告、同名文件序号用到 99 还重名、读源报告或经文件网关写目标失败（消息带网关原因）。常量在 `src-tauri/src/security/subagent_report_save.rs`（0.4.6 从 commands 移来；图形版卡片命令、终端版桥 `subagent.report.save`（经 `commands/subagent_report_core.rs`，见 §92.1）与 Agent 入口共用）。Agent 入口另有 `save_report_agent_only`（Chat 模式不写盘）与 `worker_id_required`。确定性错误，不重试。 |
| `SANDBOX_POLICY_INVALID` | warn | Tauri 命令 `subagent_sandbox_policy_set`，设置页「子代理沙箱」回收设置 | 闲置回收天数不在 1–365，或单项目磁盘上限不在 1–1024 GB（0 / 空表示不限，前端不发上限字段）。常量在 `src-tauri/src/git_worktree/sandbox/gc_policy.rs`。确定性错误，不重试。 |
| `TERMINAL_LOG_HIDDEN` | warn | 文件网关（`fs_guard/terminal_log.rs`）的路径拒绝（`SecurityError::PathTraversal`），经 text_file read / search 工具结果返回 | 用户在设置里关闭了「允许 Agent 读取我的终端日志」（`user_config.agent_reads_user_terminal_logs`），Agent 读的是用户终端的日志。只放行 Agent 自己的日志：`oneshot-*.txt`，或首行以 `[stabledge terminal] owner=agent ` 开头的 session 日志；列目录与目录检索里隐藏的日志直接不出现。确定性错误，不重试；需要内容时请用户贴出或打开开关。 |
| `FS_FILE_TOO_LARGE` | warn | Tauri 命令 `fs_read_text` / `fs_read_as_data_url`（`SerializableError.code`），编辑器标签 | 整文件读取超过上限：文本 16 MB（`FS_READ_TEXT_MAX_BYTES`）、data URL 200 MB（`FS_READ_DATA_URL_MAX_BYTES`），常量在 `src-tauri/src/commands/media_download.rs`，前端同值常量 `MAX_OPENABLE_TEXT_BYTES` / `MAX_DATA_URL_BYTES`。宿主先 stat 再读，超限不分配内存并记 warn（只记扩展名）。编辑器打开 / 启动恢复 / 重载前会先按大小把标签标成占位，正常不会走到这里；文件在 stat 与读之间变大时才会出现。确定性错误，不重试。`details.actualBytes` / `details.limitBytes`（`SerializableErrorDetails` 已有字段）带实际大小与上限，前端经 `src/shared/format/fsErrorMessage.ts` 的 `describeFileTooLarge` 显示"文件过大（X / 上限 Y）"（`common:errors.fileTooLarge`）。只需要文件开头的调用点用 `fs_read_text_head(path, max_bytes)`（`src-tauri/src/commands/fs_read_head.rs`，上限钳到 `FS_READ_TEXT_HEAD_MAX_BYTES` 4 MB，截断对齐 UTF-8 / GBK 字符边界），它不返回本错误；`CMD.FS_READ_TEXT` 仅限编辑器 store 与 HtmlPreview，由 `check-structure` 的 `whole-text-read-restricted` 规则拦截。来由见 `docs/fix&optimize/超大文本文件恢复标签导致启动闪退-2026-10-28.md`。 |
| `analyze_image_use_view_image` | warn | Sidecar 工具结果（`{"error": {"code", "message"}}` JSON 文本，不进 HTTP envelope） | 本轮主模型支持多模态（tool_node 把 state 的 `model_supports_vision` 写进工具运行 metadata），却调用了 `analyze_image` / `analyze_images`：工具入口直接返回「当前模型可直接看图，请改用 view_image」，不读图、不请求 vision 模型。通常是模型能力画像拉取失败、工具面临时换成了 analyze_image(s)。只拦这两个 @tool 入口，`call_vision` / `call_vision_batch` 等内部 vision 路径不受影响；字段缺失或为假时照常执行。常量在 `python/app/tools/image_analysis_constants.py`。确定性错误，不重试，改用 `view_image`。 |
| `PLAN_UNPARSEABLE` | warn | Sidecar SSE `error` 帧的 `code`（Plan 模式 `/stream`） | Plan 模式下规划模型的输出里解析不出任何步骤。定义在 `python/app/agent/orchestrator.py`（`PlanUnparseableError`，仅 `generate_plan(strict=True)` 抛出），`api/agent/plan_stream.py` 会重新请求一次（`PLAN_PARSE_MAX_ATTEMPTS`），仍失败才发此码；不再用「明确目标和边界」等模板步骤冒充方案。Complex 档 harness start 不开 strict，仍走原兜底。用户可直接重发。 |
| `AGENT_OUTPUT_PATH_NOT_FOUND` / `AGENT_OUTPUT_PATH_IS_DIRECTORY` | warn | Security Gateway `/secure/agent-output/record`（404 / 422，`{code, message, retryable=false}`），经 `artifact_report` 工具结果返回 | 产出物登记时 path 不存在 / 指向目录。宿主 `agent_output/service.rs::record_at` 判定，码定义在 `agent_output/constants.rs::codes`，message 不带路径；路由 `route_error` 以 `tracing::warn` 记 code 与路径摘要（长度、扩展名、sha256 前 12 位）。sidecar（`tools/artifact_tool.py`）按码给明确文案：目录时再调一次 `/secure/file/list`（不递归，最多 `ARTIFACT_DIR_CANDIDATE_LIMIT` 个）附第一层候选文件名，列目录失败只给提示。其余非普通文件仍是 `AGENT_OUTPUT_VALIDATION_FAILED`。 |
| `CODE_RUN_INVALID` / `CODE_RUN_TIMEOUT` / `CODE_RUN_FAILED` / `CODE_RUN_SNIPPET_ERROR` | warn | Security Gateway `/secure/code/run`（sidecar `api/code_routes.py::run_code` 转发）与 Tauri 命令 `code_node_run`（前端代码节点，`CMD.CODE_NODE_RUN`） | Q315：代码节点改由宿主拉起 code-worker 子进程执行（`src-tauri/src/security/code_run.rs`，常量同文件），子进程收进宿主进程树，超时整树结束，`AGENT_*` 环境变量不传。`INVALID`：语言不在调用方给的白名单里或代码为空——javascript 只对代码节点开放（`code_run.rs::LANGUAGES_CODE_NODE`，Q-265 甲，见 §83），网关 `/secure/code/run` 仍只认 python（`LANGUAGES_GATEWAY`）；`TIMEOUT`：超过 `SNIPPET_TIMEOUT_SECS`（30 秒，与 sidecar `SNIPPET_TIMEOUT_SECONDS` 同值）；`FAILED`：启动、写入、等待或结果解析失败（stderr 只带末尾 2000 字）；`SNIPPET_ERROR`：片段自身抛错。Agent 来源的调用先过执行封顶，外部任务会话返回 `ISSUE_EXEC_CAP_DENIED`。确定性错误，不重试。宿主任务引擎（§82）的 code 节点已接上（`task_engine/nodes/code.rs`，支1b），同样走 code-worker，这些码写进节点 summary，嵌在 `TASK_ENGINE_NODE_FAILED` 的带键文案里。 |
| `ARTIFACT_PATH_NEEDS_APPROVAL` / `ARTIFACT_RECORD_FAILED` | warn | Sidecar 工具结果（`Error: <code>: ...` 文本，不进 HTTP envelope） | `artifact_report` 侧判定：`ARTIFACT_PATH_NEEDS_APPROVAL` 是 `path_classify` 返回 `ask`（受限范围下工作区外的路径），不提交宿主，提示复制到工作区或把所在文件夹打开为工作区；`ARTIFACT_RECORD_FAILED` 是宿主没给结构化 code（网关不可达、响应不是产出物记录等）时的兜底。宿主有 code 时工具结果直接透传宿主的 code、message 与 retryable，日志里的 message 经 `logging_redaction.redact_paths` 脱敏。 |
| `LOGIN_SOURCE_READ_FAILED` / `LOGIN_SOURCE_SCOPE_SWITCHING` / `LOGIN_SOURCE_PROFILE_MIGRATION_PENDING` / `LOGIN_SOURCE_IDENTITY_NOT_SHARED` / `LOGIN_SOURCE_SYSTEM_EDGE_FAILED` / `LOGIN_COOKIES_INJECTED` | info | `browser_open` / `navigate` 工具结果的「注意：」行（`[CODE] 句子`，不进 HTTP envelope） | agent 浏览器登录态共享的提示，只给模型看，句子只含条数、域名和来源身份的显示名（只在读到 0 条时出现，默认身份写「默认」），不含 Cookie 值、路径或 WebView label。`READ_FAILED`：从内嵌浏览器标签和它身份的 Profile 都读不出（WebView 未就绪、超时等），句子写明本次未导入 Cookie；`SCOPE_SWITCHING`：账号切换中；`PROFILE_MIGRATION_PENDING`：旧版共享 Profile 还没选保留 / 复制 / 清空；`IDENTITY_NOT_SHARED`：没有系统 Edge、回落到内嵌 WebView2，最近用的身份不是默认身份，带不过去（默认身份或 `off` 不提示）；`SYSTEM_EDGE_FAILED`：询问档里选了系统 Edge，这次读不到；`COOKIES_INJECTED`：注入摘要；导入 0 条时同一个码给「登录态：已导入 0 条 Cookie（原因）」，原因是登录模式为关（`off`，后端回落内嵌 WebView2 时不说）、该站在询问档下选过「不使用」、读到 0 条（附来源：内置浏览器标签或身份 Profile 的身份名 / 本机系统 Edge）、读到了但导入 agent 浏览器失败（`cookies/notes.rs::not_imported`，入口 `service/cookie_io.rs` 的 `read_embedded` / `inject` / `skipped_note`）。`READ_FAILED` 与所有 0 条说明末尾都带「使用 localStorage 保存登录状态的站点不会同步」。询问档下读取失败或读到 0 条的提示同样带回。常量在 `src-tauri/src/agent_browser/cookies/notes.rs`，来源顺序见 `docs/内置浏览器工具自动化设计.md`「登录态共享来源选择」。页面照常打开，不重试。外部任务会话的 `LOGIN_SKIPPED_EXTERNAL_TASK` / `LOGIN_EXTERNAL_*` 见 §34。 |
| `LOGIN_SOURCE_TAB_REQUIRED` | info | `browser` 的 open / navigate 工具结果的「注意：」行（`[CODE] 句子`，不进 HTTP envelope） | 只在 Linux 上出现，不是错误：Linux 上内嵌网页标签是 WebKitGTK，只能从还开着的内嵌标签（隐藏着的也算）读写登录态，读不了身份 Profile 目录；选来源时一个开着的标签都没有，就不读，直接给这句（不走 `LOGIN_SOURCE_READ_FAILED`）。**每个对话只带一次**；之后从标签读成功过一次就重新计，标签再没了时再提一次；状态只在内存里，重启后重新计。模型该怎么办：页面不需要登录就不用管；需要登录时，请用户先在应用的网页标签里登录这个网站并留着那个标签，再重新打开页面。常量在 `src-tauri/src/agent_browser/cookies/notes.rs`，转换和只带一次的记账在 `cookies/tab_only.rs`（`require_live_tab`、`for_platform`、`once_per_thread`；`source::resolve` 经 `for_platform` 只在 Linux 上套，`service/cookie_io.rs` 的 `read_embedded` 过 `once_per_thread`），读写实现在 `cookies/webkit.rs`。页面照常打开，不重试。 |
| `UNATTENDED_HARD_EXCEPTION_BLOCKED` | warn | Sidecar 工具结果（`Error: [UNATTENDED_HARD_EXCEPTION_BLOCKED] kind=<kind> …` 文本，不进 HTTP envelope） | 无人值守运行（任务中心节点、试运行，以及后续的定时运行）遇到必须由用户当场确认的调用：任何权限档（read-only / workspace-write / full）、任何显式白名单都不放行，守门 `nodes/tool_execution.py` 直接拒绝，不执行、不弹卡；审批入口 `tool_permissions.request_approval_outcome` 的无人值守分支同样裁决为拒绝。`kind` 取值：`browser_login_sharing`（`browser(action="set_login_sharing")`，开关两个方向都算）、`focus_high_risk_shell`（专注对话里命中高危类别的 terminal execute / write，判定复用 `services/focus_risk.py`）。码、kind 常量与回执模板在 `python/app/agent/services/unattended_policy.py`，判定是 `unattended_hard_exception_kind`。其余硬例外沿用各自回执：`integration_apply` 由工具返回 `apply_unattended`（§9.2），新建对话返回 `conversation_create_unattended`（§9.5），不属于硬例外的越界调用仍是原「不在本任务预声明的权限范围内」文案。确定性错误，不重试；模型应跳过这一步继续，或说明需要用户回来处理。 |

### 9.1 子代理对话（插话 / 追问 / 回答 / 用户续聊）

`subagent_tool` 的 steer / message / reply 动作与 `/api/v1/agent/workers/steer`、`/workers/message` 路由（宿主命令 `agent_workers_steer` / `agent_workers_message` 原样转发）返回 `{"error": {"code", "message"}}`；成功时返回 `{"ok": true, "outcome": ...}`（`message` 带 `wait=true` 时例外：直接返回子代理这一轮的交付，格式同 run），outcome 取 `delivered`（插话已进收件箱）/ `answered`（提问已回答）/ `answer_as_steer`（子代理已超时继续，回答改作插话）/ `resumed`（在空闲实例上续了一轮）/ `held`（`reply(hold=true)` 把等待延长到最多 10 分钟，结果带 `next` 提示主 Agent 先 ask_user 再转告；可选，5e）。`hold` 对不在等的子代理同样返回 `not_waiting`。常量在 `python/app/agent/subagent_runtime/constants.py`，前端文案键 `chat:composer.subagentDialog.error.<code>`。全部是确定性错误，不重试。设计见 `docs/mode/子代理状态与组合方案.md` §2.2–§2.5。

| code | 说明 |
| --- | --- |
| `parent_thread_required` | 当前主对话 ID 缺失（与 run 同码）。 |
| `worker_id_required` | 没给 worker_id。 |
| `message_required` / `message_too_long` | 正文为空，或超过 8000 字符（不静默截断）。经工具调用时空正文先被参数校验拦下（`TOOL_ARGUMENTS_INVALID`），`message_required` 只在路由上出现。 |
| `not_running` | 插话时子代理已不在运行；已交付的改用 message。 |
| `not_steerable` | 这个子代理不接受运行中插话。 |
| `not_waiting` | reply 时子代理不在运行、不支持主子对话，或没有对应的待答 / 已超时问题（`question_id` 不匹配、问题已被回答）。 |
| `not_idle` | message 时子代理还在运行；运行中补充用 steer。 |
| `dialog_disabled` | 主 Agent 追问不支持主子对话的子代理。 |
| `not_interactive` | 用户在标签页里续聊不支持用户对话的子代理（如无人值守派出的）。 |
| `instance_unavailable` | 实例已不在：交付超过 2 小时被回收、记忆压缩后超过 8 MiB 没能落库而应用重启过（5e 起空闲实例落 user.db，重启后按需重建）、预设已被删、被 reset、类型本身不可续聊（如 quick），或带记忆运行的子代理不保留实例。沙箱（隔离工作树）子代理保留实例，续聊时按原分支重新取槽位（5b）。**也可能属于另一个对话**：实例、记忆、续聊模板、报告和分支都只属于派发它的对话，新对话带旧 worker_id / instance_id 调用同样报这个码（与 2 小时回收是两件事）。文案常量 `delegate_constants.SUBAGENT_INSTANCE_UNAVAILABLE_MESSAGE`，提示换对话后用新的 instance_id 重新派发，并在 task 里写明旧对话 id、报告路径、分支名。 |
| `background_limit` | 续聊要在后台跑，但本对话后台子代理已满（与 run 同码）。 |
| `direct_busy` | operator 续跑时本对话已有一个直写主工作区的 operator 在跑（与 run 同码）。 |
| `instance_busy_or_unavailable` | operator 续跑时拿不到宿主实例锁（被占用或存储异常）；实例仍留着，可稍后再试。 |
| `override_run_only` | steer / message / reply / list / reset 等非 run 动作带了 `deliver` / `steerable` / `dialog` / `interactive` / `tier`（5e 单项覆盖，只用于 run）。 |
| `deliver_inherit_context` | 带记忆（`inherit_context=true`）的 run 传了 `deliver="document"`：带记忆沿用主对话工具列表，没有 write_report。 |
| `tier_inherit_context` | 带记忆的 run 传了 `tier`：带记忆只能用主模型（5d）。 |
| `interactive_unattended` | 无人值守时传了 `interactive=true`：没有用户在子代理标签页里对话。带记忆的 run 传 `dialog` / `interactive` 返回 `instance_unavailable`。 |

`run(workspace="direct", instance_id=X)` 在本对话里还没有 X 时不报错，而是新建一个记忆为空的实例（0.4.5 起不再静默）：宿主 `/secure/subagent-state` 的 acquire 结果在实例里带 `created`（`INSERT OR IGNORE` 生效时为 `true`，常量 `subagent_state::INSTANCE_CREATED_FIELD`），sidecar 在交付结果里加 `instance_note` 提示「这是本对话里新建的实例，别的对话里的同名实例不会被带过来」（`delegate_run_steps.success_result`，带记忆的 run 不加）。不是错误码。同一 run_id 在 5xx 后重试 acquire 时，若上一次已插入，这次 `created` 为 `false`，提示会缺一次。跨对话转移方案见 `docs/mode/子代理跨对话转移方案.md`。

### 9.2 子代理分支与集成（5b）

`subagent_tool` 的 `branch_create / branch_list / branch_merge / branch_delete / integration_apply` 动作、带 `workspace` / `branch` 的 run，以及前端分支卡片的宿主命令（`subagent_branch_*`、`subagent_integration_apply`）共用下列码。宿主码定义在 `src-tauri/src/git_worktree/sandbox/mod.rs`（Security Gateway `/secure/sandbox/*` 经 `WorktreeError` 返回 `"<code>: <message>"`，命令经 `SerializableError.code`），sidecar 码定义在 `python/app/tools/delegate_branch.py` / `delegate.py`，经 `{"error": {"code", "message"}}` 工具结果返回。全部是确定性错误，不重试。设计见 `docs/mode/子代理状态与组合方案.md` §2.4.2–§2.4.7。

| code | 来源 | 说明 |
| --- | --- | --- |
| `branch_exists` | 宿主 | branch_create 的名字在本对话已有。 |
| `unknown_branch` | 宿主 | 分支不存在（已丢弃 / 对话删除时已清理），或拿集成分支合进它自己。分支记录按对话归属，**别的对话的分支一律报这个码**；文案（`sandbox/branch_lookup.rs::unknown`）提示可以 `branch_create(base="stabledge/<短id>/<名>")` 以旧 ref 为起点另建一条。 |
| `branch_busy` | 宿主 | 分支正被一个子代理使用，不能再派一个、合并或丢弃。 |
| `integration_pending` | 宿主 | 集成分支上上一次合并的冲突还没解决：先派子代理到 `branch="integration"` 解决。 |
| `sandbox_pool_full` | 宿主 | 立即取槽（`wait_ms=0`）时池已满；派发链路改为排队，只在续聊重取槽位失败时作为错误交给主 Agent。 |
| `workspace_operable_only` | sidecar | 只读子代理（researcher / quick）传了 `workspace` / `isolated` / `branch`。 |
| `branch_required` | sidecar | branch_create / branch_merge / branch_delete 没给 branch。 |
| `apply_unattended` | sidecar | 无人值守时 integration_apply：做到集成分支为止，等用户在卡片上应用。 |
| `branch_failed` | sidecar | 宿主返回未归类的失败（git 失败、网关不可用等），message 为网关脱敏后的原因。 |
| `not_a_git_repo` | 宿主（5c） | 非 git 项目（走影子仓库）的 `integration_apply` 传了 `commit=true`：项目没有版本管理可提交，去掉 `commit` 只应用。定义在 `sandbox/shadow_flow.rs`。 |
| `shadow_too_large` | 宿主（5c） | 给非 git 项目拍快照时一次新发现的文件超过 10 万个（多半是排除规则漏了大目录），什么都没建；在设置页「影子仓库排除规则」补规则后重试。0.4.4 起先套排除规则（内置清单补了 `target-*/`、`.cargo-*/`、`*-target/`、`gate_*/`）并剔除嵌套仓库再计数，消息里带实际个数和文件最多的前 5 个目录。0.4.5 S2 起同一错误码也用于字节数超限：一次快照新增 / 改动的文件合计超过 2 GiB（不计超过 50 MiB 被自动排除的单个文件），统计到超限即停，消息里带已统计的大小、上限和占用最多的前 5 个目录（`sandbox/shadow_size.rs`）。定义在 `sandbox/shadow.rs`。 |
| `repo_required` | 宿主（0.4.4） | 执行根目录不是 git 仓库、下面有多个仓库，没传 `repo` 无法确定沙箱落在哪个仓库（建分支、可写 run）；或本对话有多条集成分支，`integration_apply` / `run(branch="integration")` 没指定仓库。sidecar 把消息末尾的候选拆成 `error.candidates`（相对执行根目录），主 Agent 从中选一个填 `repo`。定义在 `sandbox/repo_scope.rs`。 |
| `repo_invalid` | 宿主（0.4.4） | `repo` 是绝对路径、含 `..`、目录不存在、不是 git 仓库，或不是仓库的顶层目录。定义在 `sandbox/repo_scope.rs`。 |
| `integration_base_mismatch` | 宿主（0.4.4） | 同一主仓库的两个检出（如主仓与它的工作树）建出的任务分支要合进同一条集成分支，但集成分支还没应用、记录的 `base_root` 与这次不同：先应用或丢弃现有集成分支。定义在 `sandbox/mod.rs`。 |
| `sandbox_repo_scope` | 宿主（0.4.4，文件网关） | 按仓库定位的沙箱里，子代理用文件工具写执行根目录内、所选仓库外的文件：拒绝（读不受限）。终端命令不受这条限制，由工作树说明提醒子代理。前缀定义在 `sandbox/mod.rs`（`ERROR_REPO_SCOPE`），拦截在 `security/fs_guard/io.rs`。 |
| `apply_commit_rolled_back` | 宿主 | `integration_apply(commit=true)` 写入后 `git commit` 失败（钩子拒绝、`index.lock` 被占用、身份未配置等）：按写入前记下的原样把工作区与暂存区恢复（新建的删掉、修改的还原、删除的恢复），集成分支仍待应用、不进「本对话改动」。消息里写明「已回滚」并带脱敏截断后的失败原因；处理好原因后重试。定义在 `sandbox/mod.rs`，回滚在 `sandbox/apply_commit.rs`。 |
| `apply_rollback_failed` | 宿主 | 同上提交失败，且回滚本身也失败（HEAD 已变化、文件写不回等）：不静默，改为把这批写入登记进「本对话改动」（一个应用批次，可整批撤销），消息里带批次 id、回滚失败原因与提交失败原因；登记也失败时列出受影响的文件请用户手动检查。定义同上。 |
| `integration_out_of_scope` | 宿主（0.4.5） | 应用集成分支（`integration_apply`，含 `commit=true`；卡片「应用到工作区」同样）时，分支记录里的 `base_root` 不在对话**当前**作用域内：对话开聊后换了项目（办公室对话），这条集成分支属于原项目，不能应用，什么都没写。作用域口径：本地项目要求等于或位于项目根下，组合项目要求在某个本地成员根下，全局 / 未知 / SSH 一律拒绝；对话在会话级工作树里时先改写回原项目再判断。卡片另选的目录也必须在当前作用域内；只有 `base_root` 已不在磁盘上时才只看另选的目录。需要这些改动时在当前项目里重新建分支、派子代理后再应用。定义在 `sandbox/codes.rs`，校验在 `sandbox/apply_scope.rs`。 |

`SANDBOX_STORE_FAILED`（宿主，`sandbox/mod.rs` 的 `ERROR_STORE_FAILED`，已有码）：沙箱 / 分支记录读写失败。0.4.5 起归还槽位（`/secure/sandbox/release`）写记录撞上 `database is locked` 时按 §5.1 的常量退避重试；用尽返回此码（sidecar 侧表现为 `worktree_finish_failed`），此时槽位记录与集成分支的待解决合并都**原样未动**（同一 IMMEDIATE 事务，不留半截），槽位仍 busy 但已不算本进程在用，由对账收回。

0.4.5 新增日志事件（不新增错误码）：

| 级别 | message | 字段 | 说明 |
| --- | --- | --- | --- |
| warn | `sandbox store busy; retrying` | `step`、`tried`、`attempts` | 沙箱记录写入锁争用，退避后重做。 |
| warn | `sandbox release not recorded; slot left busy for reconcile` | `code`、`branch`（分支短名）、`pending_resolved` | 归还写记录重试用尽，留待对账。 |
| info | `integration pending reconciled` | `pending_cleared`、`slots_freed`、`skipped_active`、`cleared`（来源分支短名） | 对账结果：待解决合并的来源已是集成分支 tip 的祖先则清掉；没有子代理在跑（不在本进程在用集合）的 busy 槽位回收为空闲；有活跃运行的整条跳过。启动 / 切换账号时对全部对话执行，`branch_list`、`branch_merge`、`run(branch="integration")` 入口对本对话惰性执行。 |
| warn | `subagent orphaned leases not released; dispatch continues` | `busy`、`attempts` | 派发前释放孤儿租约失败，跳过清理继续派发。 |

非 git 项目建分支时传了 `base`（影子仓库只有项目快照，没有别的提交可选）返回 `WORKTREE_UNAVAILABLE`。

5e 起非 git 项目的 `integration_apply(commit=true)` 在弹审批卡之前就由 sidecar 预检（`delegate_branch.commit_blocked`，`nodes/tool_confirm.py` 调用）返回 `not_a_git_repo`，用户不会先批准再被宿主拒绝；预检查不到分支列表时照常走审批，由宿主兜底。

可写子代理先亮卡片再准备沙箱（5e「影子快照进度」）：建分支、拍快照或取槽失败时，除了把错误 JSON 交给主 Agent，还补发一条 `worker_done(success=false, error_type="SandboxPrepareFailed")` 把卡片收尾（`python/app/tools/delegate_sandbox_open.py`）。

`workspace` 与 `isolated=true` / `branch` 同时传 `direct` 时由参数校验拦下（`TOOL_ARGUMENTS_INVALID`）。`integration_apply` 的非成功结果不是错误码而是 `status`：`conflict`（执行根目录的新提交与集成分支冲突）、`workspace_conflict`（用户未提交的改动与要应用的文件重叠，什么都没写）、`base_branch_changed`（执行根目录已切到别的分支，确认后以 `target_branch_override=true` 重试）、`base_root_missing`（建分支时的目录已不在，卡片上另选目录以 `target_root` 重试），前端文案键为 `chat:integration.*`（`IntegrationBranchBar.tsx`）。

### 9.3 可写子代理禁止构建

| code | 说明 |
| --- | --- |
| `subagent_build_forbidden` | 可写子代理（operator / builder）的 terminal 命令（`command` / `input`）命中构建、编译、打包或依赖安装模式（`python/app/agent/services/subagent_build_guard.py::BUILD_COMMAND_PATTERNS`：cargo build/check/clippy/test/run、`run-cargo.mjs`（fmt 除外）、npm run build / tauri / test:rust / check:all、npm install、vite build、安装包与发版脚本等），在 tool_node 执行前直接拒绝，经 `{"error": {"code", "message"}}` 工具结果返回。pytest、ruff、vitest、tsc、eslint、cargo fmt 放行；主 Agent 不受影响。原因：多个子代理在各自沙箱工作树里同时构建会写满磁盘（2026-10-26）。构建由主 Agent 合并到自己的工作树后统一执行。确定性错误，不重试。 |
### 9.4 云端文本知识库（knowledge）

`knowledge` 工具（`python/app/tools/knowledge_tool.py`）的失败一律以工具结果文本返回，格式为 `Error: <CODE>: <固定文案>（<本地补充说明>） (retryable=true|false)`，不进 HTTP envelope，也不带后端响应体、令牌或请求头。码定义在 `python/app/knowledge/errors.py`（`KnowledgeErrorCode`），HTTP 状态 / 信封 `code` 到本地码的映射在 `python/app/knowledge/client.py` 的 `classify_failure`（信封 `code` 优先于 HTTP 状态）。设计见 `docs/云端文本知识库接入方案.md` §4.3。

| code | 可重试 | 来源 | 说明 |
| --- | --- | --- | --- |
| `KNOWLEDGE_NOT_FOUND` | 否 | HTTP 404 | 文案固定为「目标不存在或无权访问」，不向模型暗示对象是否存在。 |
| `KNOWLEDGE_FORBIDDEN` | 否 | HTTP 403 / 信封 403 | 无该操作权限或目标在只读区域。 |
| `KNOWLEDGE_REAL_NAME_REQUIRED` | 否 | 信封 `4501` | 账号未实名，提示用户先完成实名认证。 |
| `KNOWLEDGE_POLICY_DENIED` | 否 | 信封 `5501` | 企业策略不允许。 |
| `KNOWLEDGE_CONFLICT` | 否 | HTTP 409（非版本、非同名） | 其他对象状态冲突（如位置已变化、带其他 `data.error` 的 409）。版本冲突见 `KNOWLEDGE_STALE_VERSION`，同名见 `KNOWLEDGE_NAME_CONFLICT`。 |
| `KNOWLEDGE_NAME_CONFLICT` | 否 | HTTP 409 + 信封 `code=409` + `data=null` | create / rename 时同一目录下已有同名文档或目录（含在企业知识库根下改名为保留名），提示换个名字。接口文档 §5.2：同名与版本冲突同为 HTTP 409，按信封 `code` / `data.error` 区分。 |
| `KNOWLEDGE_QUOTA_EXCEEDED` | 否 | HTTP 413 | 存储容量不足。 |
| `KNOWLEDGE_INVALID_ARGUMENT` | 否 | HTTP 422 / 本地参数校验 | 名称、UUID、查询词或正文长度不合规；也用于 read 同时给 `object_uuid` 与 `library_uuid`、同时给 `section` 与 `section_index`、`offset` 超出全文（或章节）长度、对知识库目录调用 outline / read；retrieve 同时给 `library_uuid` 与 `object_uuid`、`top_k` 不在 1～50、`mode` 不合法（均本地拒绝、不发请求），或请求带了 `embedding_model_uuid` 而该模型不存在 / 未上架（后端 422；不带 `embedding_model_uuid` 的 retrieve 收到 422 改报 `KNOWLEDGE_RETRIEVE_UNSUPPORTED`）；rename 指向「文本知识库」容器目录（本地拒绝）。retrieve 以外的 op 收到 422 一律报本码。 |
| `KNOWLEDGE_RETRIEVE_UNSUPPORTED` | 否 | retrieve 收到后端 422（HTTP 422 或信封 `code=422`）且请求没带 `embedding_model_uuid` | 通常是服务端版本还不支持 `op=retrieve`：新版服务端对不带 `embedding_model_uuid` 的合法 retrieve 不回 422（向量不可用时降级并返回 200），本地参数校验失败不发请求。文案让模型改用 search 检索、不要换参数重试 retrieve；sidecar 不自动降级为 search。判断在 `python/app/knowledge/retrieval.py`。 |
| `KNOWLEDGE_UNAVAILABLE` | 是 | 5xx、网络失败、未分类状态、工具内未预期异常 | 未预期异常只在日志记异常类型。 |
| `KNOWLEDGE_AUTH_REQUIRED` | 否 | HTTP 401（换一代凭据重试一次仍失败）/ 凭据租约不可用 | 提示用户重新登录。 |
| `KNOWLEDGE_PASSWORD_CHANGE_REQUIRED` | 否 | HTTP 403 + 4223（Q-91 强制改密）/ 宿主拒签租约 `CREDENTIAL_PASSWORD_CHANGE_REQUIRED` / 云盘网关回报同码 | 提示用户先在桌面端改密。不刷新、不归为 `KNOWLEDGE_FORBIDDEN` / `KNOWLEDGE_AUTH_REQUIRED`，见 §40。 |
| `KNOWLEDGE_READ_REQUIRED` | 是 | 本地 | update 前本对话没有完整读过该文档全文：同一版本下各次读到的原文区间（整篇 read 的 `[offset, end)`，按章节 read 折算成章节在原文里的位置）合起来覆盖全文才算读过，未覆盖处只有空白也算；只读了部分章节、文档在读的过程中被改、sidecar 重启后都算未读。自己 create / update / rename 成功后会续记新版本。 |
| `KNOWLEDGE_STALE_VERSION` | 是 | 本地 / HTTP 409 + 信封 `code=5502` + `data.error=STORAGE_VERSION_CONFLICT` | 读取后文档正文版本已变，需重新 read 后合并。文案不推断是谁改的。本地来源：提交前再取元数据，`content_updated_at`（后端未下发时退回 `updated_at`）与 read 时不一致；改名、移动只推进 `updated_at`，不会让正文写入判为过期。后端来源：PATCH `/storage/documents` 请求体 `expected_updated_at`（update_content 原样回传 `content_updated_at`，rename 回传 `updated_at`；不带时区或拿不到时不带），后端在写入事务内判定不一致时返回该 409（常量见 `python/app/knowledge/constants.py`）；sidecar 不重试、不覆盖，作废本对话的读记录。接口口径见《Storage API 接口文档》§5.2「写入前提」。 |
| `KNOWLEDGE_HEADING_RESERVED` | 否 | 本地 | 正文含 `#` / `##` 标题（系统保留给知识库名 / 文档名）。 |
| `KNOWLEDGE_SECTION_NOT_FOUND` | 否 | 本地 | read 指定的章节标题或 `section_index` 不存在；说明里列出现有章节的 index 与标题路径，用 `section_index` 读取。 |
| `KNOWLEDGE_SECTION_AMBIGUOUS` | 否 | 本地 | read 按标题匹配到多个同名章节；说明里列出候选 index，改用 `section_index`。 |
| `KNOWLEDGE_APPROVAL_REQUIRED` | 否 | 本地 | update / rename 没有有效的用户逐次确认证明（缺失、过期、参数被篡改或非用户决定）。 |
| `KNOWLEDGE_DRIVE_NOT_A_FILE` | 否 | 本地 | 云盘 `drive_read` / `drive_download` 指向目录；提示改用 `drive_list` 浏览。 |
| `KNOWLEDGE_DRIVE_TOO_LARGE` | 否 | 本地 | `drive_read` 要读入对话的文件超过内联上限（`python/app/knowledge/drive_constants.py::DRIVE_INLINE_MAX_BYTES`，4 MiB）；提示改用 `drive_download` 下载到工作区。 |
| `KNOWLEDGE_DRIVE_PATH_DENIED` | 否 | 网关 HTTP 403 | `drive_download` 的目标路径未通过 Security Gateway 写入裁决（`/secure/cloud-drive/download` → `FileSecurityGuard::validate_write_target`）；文案不带解析后的本机路径。 |
| `KNOWLEDGE_DRIVE_DOWNLOAD_FAILED` | 是 | 网关其它失败 | `drive_download` 网络中断、服务端错误、签名 URL 重取后仍失败或写入本机失败。网关错误体带宿主错误码（`error.code`，形如 `CLOUD_DRIVE_*`）时，说明里附「宿主错误码 …」，便于对照宿主日志；错误正文不转发。 |
| `KNOWLEDGE_DRIVE_REDIRECT_DENIED` | 否 | 宿主 `CLOUD_DRIVE_REDIRECT_BLOCKED` / `CLOUD_DRIVE_REDIRECT_INSECURE` | `drive_download` 的 307 目标不在白名单里（或带 userinfo、二次跳转），或不是 https。属于配置问题，每次都会失败，所以不可重试；说明里附宿主错误码。 |
| `KNOWLEDGE_DRIVE_DOWNLOAD_TOO_LARGE` | 否 | 宿主 `CLOUD_DRIVE_TOO_LARGE` | `drive_download` 的文件超过单次下载上限 200 MiB（`cloud_open::MAX_FILE_BYTES`）。 |
| `KNOWLEDGE_DRIVE_UPLOAD_FAILED` | 是 | 网关 502 / 网关传输失败 | drive_upload / drive_replace 上传失败：网络中断、服务端错误、宿主读本机文件失败。服务端明确拒绝（宿主 `CLOUD_DRIVE_UPLOAD_REJECTED`）时改按 `storage_status` / `storage_code` 走 `classify_failure`（如同名 409、容量 413、扩展名不一致 422）。 |
| `KNOWLEDGE_DRIVE_UPLOAD_TOO_LARGE` | 否 | 网关 413（宿主 `CLOUD_DRIVE_UPLOAD_TOO_LARGE`） | 本机文件超过云盘单文件上限 5 GiB，确认前取大小时就拒绝，不发起上传。 |
| `KNOWLEDGE_DRIVE_SOURCE_DENIED` | 否 | 网关 403 | 上传 / 替换的本机源文件不在本对话工作区允许范围（fs_guard 越界、`..`、私有数据目录），宿主未读文件。 |

云盘 drive_* 动作的 404 / 401 / 403 / 5xx 沿用上表的 `KNOWLEDGE_NOT_FOUND` / `KNOWLEDGE_AUTH_REQUIRED` / `KNOWLEDGE_FORBIDDEN` / `KNOWLEDGE_UNAVAILABLE`。只读动作对 Chat / researcher 开放的判定见 `python/app/agent/services/chat_action_scope.py`。

无人值守下 update / rename 在确认门直接拦下，返回 `Error: 无人值守运行不能修改或重命名知识库文档…`（`app/agent/services/knowledge_approval.py` 的 `KNOWLEDGE_UNATTENDED_BLOCKED`），不弹卡。

云盘写动作（drive_mkdir / drive_upload / drive_replace / drive_favorite）同样逐次确认、复用上表 `KNOWLEDGE_APPROVAL_REQUIRED`；无人值守下一律拦下、不弹卡、不走白名单，返回 `Error: 无人值守运行不能写云盘…`（`KNOWLEDGE_DRIVE_UNATTENDED_BLOCKED`）。

### 9.5 跨对话通信（conversation send / reply / create）

`conversation(action="send" | "reply" | "create")` 的结果是 JSON：成功 `{ok: true, message_id, ...}`，失败 `{ok: false, error: {code, message, retryable?, candidates?}}`（`candidates` 只在 `create` 的目标项目解析失败时出现）。`PEER_SUBAGENT_FORBIDDEN`、`PEER_ARGUMENT_INVALID`、`PEER_GATEWAY_FAILED` 由 sidecar `python/app/tools/conversation_peer.py` 产生，其余由宿主 `src-tauri/src/peer/types.rs::codes` 产生（网关 200 返回；`PEER_SCOPE_DENIED` 是网关 401）。投递命令 `peer_inbox_*` 失败时以同样的 code 经 `SerializableError` 返回。`create` 的确认卡拒绝 / 超时与无人值守见下面第二张表（code 带 `conversation_create_` 前缀）。

| code | 说明 |
| --- | --- |
| `PEER_THREAD_NOT_FOUND` | 收件或发件对话不存在 / 已删除 / 是隐藏对话（任务、子代理线程）。改用 `conversation(action="search")` 查对话 id。`send` 传了不完整的 id 时也是此码：`thread-` 之后不足 8 个字符（`recall/thread_ref.rs::SHORT_ID_MIN_CHARS`）直接拒绝、不匹配；前缀在可见对话里没有命中时 message 说明需要完整 thread id，`error.candidates` 列出共享前缀最长的可见对话 `[{thread_id, title, workspace_uuid, workspace_name, updated_at}]`（最多 10 个，可能为空）。 |
| `THREAD_ID_AMBIGUOUS` | `send` 的不完整 id 在可见对话（当前账号、非隐藏，跨项目）里按前缀命中多条，不发送。`error.candidates` 列出命中的对话 `[{thread_id, title, workspace_uuid, workspace_name, updated_at}]`（最近活跃的在前，最多 10 个，`recall/thread_ref.rs::THREAD_CANDIDATES_MAX`），改传完整 id。前缀唯一命中时按完整 id 发送，回执多带 `resolved_thread_id` / `resolved_title` / `resolved_workspace_uuid` / `resolved_workspace_name`。常量在 `recall/thread_ref.rs`，`peer/types.rs::codes::THREAD_ID_AMBIGUOUS` 引用它。 |
| `PEER_SELF_TARGET` | 发给了当前对话自己。 |
| `PEER_MESSAGE_NOT_FOUND` | `reply` 的 `message_id` 不存在（或对话删除后已被清理）。 |
| `PEER_REPLY_NOT_RECIPIENT` | 当前对话不是这条消息的收件方，不能回复。 |
| `PEER_ALREADY_REPLIED` | 这条消息已回复过；需要继续对话就用 `send` 新开一条链。 |
| `PEER_HOP_LIMIT` | 同一条链来回超过 16 跳，防止两个 Agent 无限互回；确有需要用 `send` 新开。 |
| `PEER_RATE_LIMITED` | 收件对话最近一分钟已收到 6 条消息；`retryable=true`，稍后再试。被拒的 `reply` 不消耗回复权。 |
| `PEER_BODY_INVALID` | 正文去掉首尾空白后为空或超过 16384 字符。 |
| `PEER_TITLE_INVALID` | `create` 的 `title` 去掉首尾空白后为空或超过 120 字符。 |
| `PEER_WORKSPACE_NOT_FOUND` | `create` 的 `workspace` 在当前账号的项目登记里找不到（按 uuid、名称、忽略大小写的名称依次匹配；别的账号的项目同样找不到）。`error.candidates` 列出已登记项目 `[{name, uuid}]`（最多 50 个，不带路径），改传其中之一或 `"@global"`。确认卡之前就返回，不弹卡、不建对话。 |
| `PEER_WORKSPACE_AMBIGUOUS` | `create` 的 `workspace` 按名称命中多个项目。`error.candidates` 只列同名的那几个，改传 uuid。同样在确认卡之前返回。 |
| `PEER_MODEL_NOT_FOUND` | sidecar 产生。`create` 的 `model`（或用户在确认卡上改选的模型）不在当前账号的可用模型里（按模型 key、显示名、忽略大小写的显示名依次匹配）。`error.candidates` 列出可用模型 `[{id, name}]`（最多 50 个）。模型清单暂时取不到时只接受形如 key 的值，显示名一律返回此码，`message` 说明清单不可用、请改填模型 key。卡前解析失败不弹卡；卡上改选后重新校验失败按拒绝处理，不回退到原参数。 |
| `PEER_MODEL_AMBIGUOUS` | sidecar 产生。`create` 的 `model` 按显示名命中多个模型。`error.candidates` 只列同名的那几个，改传模型 key。 |
| `PEER_MODEL_KEY_INVALID` | 宿主产生（`peer/types.rs::codes`）。网关收到的 `model_key` 去掉首尾空白后超过 200 字符；正常情况下 sidecar 已先校验，不会走到这里。 |
| `PEER_STORE_FAILED` | 读写 `user.db` 失败（宿主内部故障）。 |
| `PEER_SCOPE_DENIED` | 网关 401：sidecar token 不匹配（`/secure/peer/*`）。 |
| `PEER_SUBAGENT_FORBIDDEN` | 子代理（含团队成员）调用了 send / reply / create；只有主对话的 Agent 能跨对话通信。 |
| `PEER_ARGUMENT_INVALID` | `thread_id` / `message_id` / `title` 为空，或当前轮没有对话 id。 |
| `PEER_GATEWAY_FAILED` | sidecar 调网关失败（网关不可用、超时）；可重试。 |

`conversation(action="create")` 还会在建对话**之前**被拦下，回执带自己的 code。拒绝 / 超时发生在确认门（工具未执行），回执是文本 `Error: <code>: …`；无人值守由工具本体返回，格式同上表的 `{ok: false, error: {code}}`。前端卡片两种格式都能认出 code：

| code | 说明 |
| --- | --- |
| `conversation_create_declined` | 用户在确认卡上拒绝了这次新建对话（每次必弹，与权限档位无关）。任务没有转交，新对话也没有创建。 |
| `conversation_create_timeout` | 确认卡超时未被处理，等同拒绝；模型可提醒用户后重试。 |
| `conversation_create_unattended` | 无人值守轮次没有在场用户能确认，因此不弹卡也不新建（工具本体返回 `{ok: false}`）。后台任务要拆分工作请用 `subagent_tool`。 |

`send` / `reply` 可以带 `delivery: "queue" | "steer"`（缺省 `queue`）。成功回执一律带实际投递方式 `delivery`；请求了 `steer` 却没能插进收件对话正在运行的轮时，信**已落库并照常排队**，回执是 `ok: true`、`delivery: "queue"`，另带 `steer_fallback` 说明原因。这些不是失败，模型不必重发。码由宿主 `src-tauri/src/peer/types.rs::steer_fallback` 产生（`peer/steer.rs::try_steer`）：

| `steer_fallback` | 说明 |
| --- | --- |
| `PEER_STEER_NOT_RUNNING` | 收件对话在本机没有正在运行的桌面轮（空闲、已在停止中，或是 headless / 远端渠道轮）。等它下一轮按普通来信送。 |
| `PEER_STEER_ALREADY_CLAIMED` | 这条信刚落库就已被负责窗口按普通来信认领（或读写 `user.db` 失败），插话没有认领到它；它会随那次来信轮送达。 |
| `PEER_STEER_REJECTED` | sidecar 没接这次插话（这一轮已结束、收件箱已满、正文超过 40000 字符）。宿主立即释放认领并广播，按普通来信送。 |
| `PEER_STEER_UNAVAILABLE` | 宿主拿不到应用状态，或调 sidecar 失败（不可达、超时）。处理同上。 |

`delivery: "steer"` 表示信已投进收件轮的插话收件箱，会在下一次「工具 → 思考」之间注入。收件轮本身不接插话（团队、无人值守）或注入前就结束了的，轮末由宿主释放认领，按普通来信在下一轮送达。

### 9.5.1 对话检索与读取（conversation search / get）

`conversation(action="search" | "get")` 走 Security Gateway `/secure/recall/conversation/search`、`/secure/recall/conversation/get`，失败时网关返回 `{code, message}`，sidecar `python/app/tools/conversation_tools.py` 转成 `conversation_search failed: <CODE>: …` / `conversation_get failed: <CODE>: …` 工具结果。常量在 `src-tauri/src/recall/conversation.rs` 与 `conversation_page.rs`。入参不合法（某 action 不支持的参数、`get` 同时传 `segment_ids` 与 `limit` / `before` / `after`）在工具层拦下，记 `TOOL_ARGUMENTS_INVALID`，回执列出该 action 支持的参数。

| code | HTTP | 说明 |
| --- | --- | --- |
| `RECALL_SCOPE_DENIED` | 401 | sidecar token 不匹配。 |
| `CONVERSATION_NOT_VISIBLE` | 404 | 线程不存在、已删除或是隐藏线程（任务、子代理线程）。分页读取与按 `segment_ids` 读取同一判定。`get` 传不完整 id 时：前缀太短（`thread-` 之后不足 8 字符）或在可见对话里没有命中也是此码，message 说明需要完整 thread id，没有命中时体里的 `candidates` 列出最接近的可见对话。 |
| `THREAD_ID_AMBIGUOUS` | 409 | `get` 的不完整 id 在可见对话里按前缀命中多条，不读取；体里 `candidates` 同 9.5 节。sidecar 把完整候选拼进 `conversation_get failed: THREAD_ID_AMBIGUOUS: …` 结果（`conversation_recall_format.py`）。唯一命中时按完整 id 读取，响应的 `thread_id` 为完整 id，另带 `resolved_thread_id` / `resolved_title` / `resolved_workspace_name` / `resolved_updated_at`。 |
| `RECALL_RESULT_LIMIT_EXCEEDED` | 422 | `search` 的 `limit` 不在 1–20。`get` 的 `limit` 不报错，按 1–50 截断。 |
| `RECALL_CURSOR_INVALID` | 422 | `get` 的 `before` / `after` 在该线程里没有对应的段（段已删除或值不是上一页返回的 `index` / `next_before` / `next_after`）。确定性错误，不重试；去掉游标重新从最新一页读。 |
| `RECALL_INDEX_UNAVAILABLE` | 503 | 打开 `user.db` 或查询失败。 |
| `RECALL_QUERY_TIMEOUT` | 504 | search / get 的查询超过宿主期限（`recall/query_deadline.rs::RECALL_QUERY_DEADLINE`，10s，短于 sidecar 的 15s），宿主 `sqlite3_interrupt` 中止它，不留下客户端已放弃、却仍占着库的查询。可稍后重试，或缩小范围（更小的 `limit`、带 `before` / `after` 翻页）。 |

以下 code 由 sidecar 产生（`python/app/tools/conversation_recall_format.py::describe_recall_error`，常量在 `conversation_constants.py`），search / get / status 共用，结果形如 `<前缀>: <CODE>: <原因>`，冒号后不会为空：

| code | 说明 |
| --- | --- |
| `RECALL_GATEWAY_TIMEOUT` | sidecar 等网关超过 `RECALL_GATEWAY_TIMEOUT_SECONDS`（15s）没收到回应（httpx 超时，异常文本为空，所以单列此码）。库忙或宿主卡住；可稍后重试。 |
| `RECALL_GATEWAY_UNAVAILABLE` | 连不上网关（连接被拒、连接中断）。 |
| `RECALL_GATEWAY_FAILED` | 网关回了错误，但错误体不是 `{code, message}`；原因里带 HTTP 状态码与前 600 字符正文。 |
| `RECALL_UNEXPECTED_ERROR` | sidecar 内部异常且异常文本为空；原因只有异常类型名。 |

`get` 分页读取的扫描有上限（`recall/row_scan.rs`：一次最多 5000 行、32 MiB 正文，单行超过 1 MiB 的行按不可见处理、不读正文）。上限用完时不报错：返回已找到的段（可能为空），`has_more=true`，`next_before` / `next_after` 指向扫到的位置，另带 `scan_limited=true`，接着翻即可。

`conversation(action="status")` 走 `/secure/recall/conversation/status`（`src-tauri/src/security/server/routes/recall_status.rs`，事实读取在 `recall/conversation_status.rs`），沿用上表的 code：`RECALL_SCOPE_DENIED`（401）、`RECALL_RESULT_LIMIT_EXCEEDED`（422，`thread_id` 去重后为空或超过 20 个）、`RECALL_INDEX_UNAVAILABLE`（503）、`RECALL_QUERY_TIMEOUT`（504，整批与 search / get 同一期限，超时整批失败，可减少 `thread_id` 个数后重试）。`CONVERSATION_NOT_VISIBLE` 不让整批失败，只出现在对应条目的 `code` 字段里（`state` 为空），判定与 `get` 相同。

0.4.6 起可见条目另带（没有就不输出该键，都不报错）：`todo`（清单进度 `{index, total, done, current?, status, at?}`，sidecar 本进程 `todo_write` 记下的优先，否则取库里最新的 todo_list 段；子代理与 harness 的 `todo_write` 不记，`python/app/agent/services/thread_todo_cache.py`）、`last_reply`（最后一段助手回复 `{summary, kind, segment_id, index, at?}`，`summary` 取最后 200 个字符、截断时开头加「…」，`kind` 为 `final` / `progress`）、`waiting_on`（`ask_user` / `approval` / `subagents` / `background` 来自 sidecar 内存，`python/app/agent/services/thread_waiting_on.py`；`peer_replies` 是本对话发出、还没收到回复的跨对话消息，最多 5 条，只作参考，不让对话算 active）。`todo` / `last_reply` 从最新一段往前扫，每个对话最多 1000 行、8 MiB 正文（`recall/conversation_status_extra.rs::STATUS_SCAN_BUDGET`，单行超过 1 MiB 跳过），扫完预算还没找到就不输出。`peer_replies` 走开库时幂等补建的索引 `idx_peer_message_from_replied`（不升库版本）。

错误条落库命令 `thread_error_notice_report / clear`、`thread_turn_interrupt_settle_stale`（`src-tauri/src/commands/thread_error_notice.rs`，供 `conversation(action="status")` 读取）以 `SerializableError` 返回下列 code；调用方是前端 `errorNoticeSync` / `staleTurnInterrupt`，失败只记 console 警告，不打扰用户。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `THREAD_ERROR_NOTICE_INVALID` | 否 | 报告不是 JSON 对象，或超过 `THREAD_ERROR_NOTICE_REPORT_MAX_BYTES`（16 KiB）。 |
| `THREAD_ERROR_NOTICE_STORAGE_UNAVAILABLE` | 是 | 打开或读写 `user.db` 失败。 |

### 9.6 会话级记忆（memory，scope thread）

`memory` 工具落到会话级记忆（`scope="thread"`，或 `memory_id` 以 `tm-` 开头）时走 `/secure/memory/thread/*`。宿主错误以 `CODE: 详情` 返回，sidecar `python/app/tools/public_errors.py` 收敛成 `Error: CODE: 中文说明（详情） (retryable=…)`。常量定义在 `src-tauri/src/recall/thread_memory.rs`（文本 / 额度 / 修订号）与 `security/server/routes/memory.rs`（对话校验）。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `MEMORY_THREAD_TEXT_INVALID` | 否 | 正文去首尾空白后为空。 |
| `MEMORY_THREAD_BUDGET_EXCEEDED` | 否 | 写入后超过本对话上限（`THREAD_MEMORY_MAX_ENTRIES` 30 条 / `THREAD_MEMORY_MAX_TOTAL_CHARS` 2000 字，协议 `protocol/recall-v1/memory-entry.schema.json`）；详情带用量 `entries a/30, chars b/2000`，先合并或删除再写。 |
| `MEMORY_THREAD_REQUIRED` | 否 | 请求没有对话 id。 |
| `MEMORY_THREAD_UNKNOWN` | 否 | 宿主不认识这条对话（尚未落库或已删除），不落库以免留下删不掉的孤儿条目。 |
| `MEMORY_REVISION_CONFLICT` | 是 | `expected_revision` 与当前修订号不符（长期记忆同码）。memory 工具的 update / forget 回执为两行：首行 `Error: MEMORY_REVISION_CONFLICT: …你传入的修订号是 a，当前修订号为 b… (retryable=true)`，第二行 JSON `{"error": {code, retryable, memory_id, expected_revision, current_revision}}`；模型用 `current_revision` 直接重试。 |
| `MEMORY_STORAGE_UNAVAILABLE` | 是 | 读写 `user.db` 失败。 |
| `MEMORY_PROJECT_UNAVAILABLE` | 否 | 全局对话（不属于任何项目）用 `scope="project"` 读写长期记忆（`routes/memory.rs`，HTTP 400）。回执提示改用 `scope="user"`（全局记忆）或 `scope="thread"`（本对话记忆）；预期内拒绝，sidecar 网关客户端只记 WARNING，系统提示词注入按「没有项目记忆」静默跳过。 |

#### 9.6.1 按编号操作的入参核对（memory get / update / forget，三种范围通用）

由 sidecar 工具层判定（`python/app/tools/memory_preflight.py`，code 常量在 `public_errors.py`），不经宿主，确认卡之前就拦下（长期记忆写入不会白弹一张卡）。回执格式同上：首行 `Error: CODE: 文案 (retryable=…)`，第二行 JSON `{"error": {...}}` 带结构化字段。`scope` 对这三个动作是可选的：不传时行为不变（按 `memory_id` 定位，`tm-` 开头走会话级记忆）；传了只做核对，不参与分流，也不计入审批哈希。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `MEMORY_SCOPE_MISMATCH` | 否 | 传入的 `scope` 与条目实际所属范围不一致，文案如「该条目属于 thread，而你传入的是 project」。字段：`memory_id`、`entry_scope`（条目实际范围）、`scope`（传入值）；update / forget 另带 `current_revision`。去掉 `scope` 或改成 `entry_scope` 后重试。 |
| `MEMORY_REVISION_REQUIRED` | 是 | update / forget 没带 `expected_revision`，未做任何修改。字段：`memory_id`、`entry_scope`、`current_revision`；确认要改的就是这一版后带上 `expected_revision=current_revision` 重试。 |

`scope` 不是 `user` / `project` / `thread` 之一时仍回 `Invalid scope '…'` 提示；`memory_id` 找不到时回 `Memory entry not found.`。某 action 不支持的参数记 `TOOL_ARGUMENTS_INVALID`，回执列出该 action 支持的参数（`memory_inputs.MEMORY_ACTION_FIELDS`）。

面板命令 `thread_memory_list / update / delete`（`src-tauri/src/commands/thread_memory.rs`）以 `SerializableError` 返回同一组 code：上表的文本 / 额度错误原样透传，另有 `MEMORY_NOT_FOUND`（条目已被 Agent 或别的窗口删掉；网关侧此时返回 `null` / `success: false` 而不是错误）。前端文案键为 `chat:threadMemory.error.*`，失败后面板先重读再提示。

#### 9.6.2 写入排队、去重与审批（Q-286，长期记忆与会话级记忆）

宿主常量在 `src-tauri/src/security/server/routes/memory/constants.rs`，sidecar 同值常量在 `python/app/tools/memory_error_constants.py`。路由与判定规则见 `docs/security-gateway.md` §2.5.1f。

| code | 产生方 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `MEMORY_HOST_BUSY` | 宿主写入队列，`SecurityError::Busy`，HTTP 503 | 是（一次） | 写入队列满或排到时已过 10 s 截止时间，**写入没有执行**。回执让模型稍后重试一次。 |
| `MEMORY_APPROVAL_INVALID` | 宿主，HTTP 401（不变） | 否 | 审批回执无效或已过期（5 分钟），未写入；需要重新发起。原正文 `memory write requires a valid single-call approval receipt` 前加码。 |
| `MEMORY_APPROVAL_TIMEOUT` | sidecar 确认门 | 否 | 用户在限时内没有作答，未写入。回执要求本轮不要重试，有必要就在回复里请用户确认。 |
| `MEMORY_HOST_TIMEOUT` | sidecar 网关客户端 | 视动作 | `/secure/memory/*` 请求超时。读、搜、取可直接重试；写入超时时**可能已经写入**，回执要求先 search / get 核对再决定。 |
| `APPROVAL_NOT_PENDING` | sidecar `POST /tool-approval`（常量在 `python/app/agent/services/approval_pending.py`） | 否 | 只给前端：作答时这张卡已不在等待中，`{ success: false, code, reason: "timeout" \| "stream_ended" \| "unknown" }`；前端把卡记为 expired 并显示原因。 |

成功回执里的标记（不是错误）：`duplicate: true`（与已有条目完全相同，未写入，`duplicate_of` 为已有条目）、`similar_to`（相近但照写，提示核对是不是同一件事）、`unchanged: true`（update 内容与现状相同，未写入，修订号不变）。完全相同的 append 在弹卡前就会被 sidecar 查出（`/secure/memory/duplicate`），不弹卡、直接回同样的 `duplicate` 回执。`MEMORY_REVISION_CONFLICT` 的回执另附 `current_preview`：冲突后 sidecar 读一次现状，给出当前正文脱敏后的前 160 字，读不到时省略。

### 9.7 本地 MCP（LOCAL_MCP_*）

前缀 `LOCAL_MCP_`，与 DAB 托管 MCP 的 `MCP_*` 区分（设计 `docs/mode/本地MCP接入-完整设计.md` §14.1）。宿主在 `/secure/mcp/call` 的 `{status: "error", error_code, message}` 里返回；sidecar 常量在 `python/app/mcp/errors.py`，经 `mcp_adapter` 转成工具结果文本 `Error: <CODE>: <说明>`。「给模型 = 否」的码只回一句通用说明，不带宿主细节。sidecar 自己只产出四种：宿主不可用（`LOCAL_MCP_DISABLED`）、无人值守白名单外（`LOCAL_MCP_APPROVAL_REQUIRED`）、用户拒绝（`LOCAL_MCP_APPROVAL_DENIED`，附用户备注）、宿主结果无法解析（`LOCAL_MCP_PROTOCOL_ERROR`）；另有 CLI 与 MCP 共用的 `LOCAL_ABILITY_MODE_BLOCKED`（当前会话模式不允许使用 MCP，见 §32）；停止对话时向宿主 `/secure/mcp/cancel` 发 `{call_id, request_id, thread_id, reason=LOCAL_MCP_CANCELLED}`（宿主按 `call_id` 定位调用）。

| code | 给模型 | 期次 | 说明 |
| --- | --- | --- | --- |
| `LOCAL_MCP_DISABLED` | 是 | P1 | 本地 MCP 被关闭或被企业策略禁用；sidecar 连不上宿主 MCP 路由时也回这个码。 |
| `LOCAL_MCP_POLICY_BLOCKED` | 是 | P1 | 服务器或工具被企业策略拦截。 |
| `LOCAL_MCP_SERVER_NOT_FOUND` | 是 | P1 | 服务器不存在或已删除。 |
| `LOCAL_MCP_TOOL_NOT_FOUND` | 是 | P1 | 工具不存在、已删除或不可用。`mcp_allow_tools` 批量写工具规则时只要有一个工具不在服务器当前快照里，就整批报这个码、一条规则也不写。 |
| `LOCAL_MCP_UNTRUSTED` | 是 | P1 | 服务器待信任（含指纹变化）。 |
| `LOCAL_MCP_CONFIG_INVALID` | 否 | P1 | 配置错误（缺命令、URL 非法、变量未解析等）。 |
| `LOCAL_MCP_START_FAILED` | 是 | P1 | 进程启动失败 / 连接失败。 |
| `LOCAL_MCP_START_TIMEOUT` | 是 | P1 | 启动超时。 |
| `LOCAL_MCP_SERVER_EXITED` | 是 | P1 | 调用中进程退出或连接中断。 |
| `LOCAL_MCP_SERVER_FAULTED` | 是 | P1 | 连续失败已标故障，需用户重新连接。 |
| `LOCAL_MCP_PROTOCOL_ERROR` | 是 | P1 | 协议错误；sidecar 收到无法解析的宿主结果、宿主拒绝请求（除 404 / 405 外的 4xx 且没有结构化错误体，通常是请求格式不符）、或用户确认后宿主仍要求审批时也回这个码。 |
| `LOCAL_MCP_INVALID_ARGUMENTS` | 是 | P1 | 参数不符合 `inputSchema`（附校验信息）。 |
| `LOCAL_MCP_TOOL_TIMEOUT` | 是 | P1 | 调用超时（宿主已发取消）：`toolTimeoutSec` 内没有进度也没有结果（收到进度重新计时），或总时长超过 600 秒。 |
| `LOCAL_MCP_CANCELLED` | 否 | P1 | 用户停止或对话结束。 |
| `LOCAL_MCP_APPROVAL_DENIED` | 是 | P1 | 用户拒绝（附用户备注）；确认卡超时同样按拒绝。 |
| `LOCAL_MCP_APPROVAL_REQUIRED` | 是 | P1 | 无人值守下不在白名单（`mcp:<server>/<tool>`、`mcp:<server>/*`），或宿主判定需要人确认。不排队等人。 |
| `LOCAL_MCP_RESULT_TOO_LARGE` | 是 | P1 | 超过硬上限（16 MiB）。 |
| `LOCAL_MCP_CAPACITY` | 是 | P1 | 并发服务器数达到上限。 |
| `LOCAL_MCP_TRANSPORT_UNSUPPORTED` | 否 | P1 | 不支持的传输：未知 `type`（如 websocket）；`http` 握手判定为旧服务器、回退到 HTTP+SSE 后仍不支持；或旧 HTTP+SSE 的 GET 收到 400 / 404 / 405、响应不是 `text/event-stream`（R2，见设计 §8.3.2）。 |
| `LOCAL_MCP_AUTH_REQUIRED` | 是 | R1 | 远程服务器回 401（含 `WWW-Authenticate`）：缺少或配错了鉴权请求头 / Bearer token（本期不做 OAuth）。不计入退避。 |
| `LOCAL_MCP_AUTH_FAILED` | 是 | R1 | 远程服务器回 403：凭据有效但权限不足。不计入退避。 |
| `LOCAL_MCP_URL_BLOCKED` | 否 | R1 | 远程 URL、DNS 解析结果或重定向目标被 MCP 出站档案拒绝（scheme、私网未放行、链路本地 / 元数据地址、跨源 / 降级重定向等，见设计 §8.3.1）。不计入退避。 |
| `LOCAL_MCP_CLIENT_CERT_UNREADABLE` | 否 | R3 | 远程 mTLS 客户端证书 / 私钥文件读不到（不存在、无权限、不是文件、不是绝对路径）。即拆期方案里的 `CLIENT_CERT_*`。错误文本只带文件名。 |
| `LOCAL_MCP_CLIENT_CERT_INVALID` | 否 | R3 | 客户端证书不可用：不是未加密 PEM（加密私钥、PKCS#12、DER 均不支持）、证书与私钥不配对、私钥个数不对，或文件在保存后被改过（SHA-256 不符，需在「密钥」页重新选择）。即拆期方案里的 `CLIENT_CERT_*`。 |
| `LOCAL_MCP_INSUFFICIENT_SCOPE` | 是 | P3 | 403 需要额外 scope（R1 未实现，403 暂归 `LOCAL_MCP_AUTH_FAILED`）。 |
| `LOCAL_MCP_OAUTH_FAILED` | 否 | P3 | 发现、注册、换令牌、iss 校验失败。 |
| `LOCAL_MCP_ELICITATION_DECLINED` | 是 | P3 | 用户拒绝或取消服务器的输入请求。 |
| `LOCAL_MCP_INSTALL_SECRET_PLAINTEXT` | 是 | W3 | `mcp_install` preview：配置里有明文密钥（密钥类 env 名 / 请求头、或像密钥的值），需改成 `${secret:name}` / `${env:NAME}` 引用；宿主不会替模型把明文搬进钥匙串。 |
| `LOCAL_MCP_INSTALL_TOKEN_EXPIRED` | 是 | W3 | `mcp_install` commit：`preview_token` 不存在、已用过、超过 10 分钟，或不属于本对话；需重新 preview。sidecar 缓存里找不到票据时也回此码且不弹卡。 |
| `LOCAL_MCP_INSTALL_UNATTENDED_DENIED` | 是 | W3 | 无人值守任务里调用 `mcp_install`：sidecar 不发请求直接拒绝；宿主 commit 收到 `unattended=true` 时也在碰票据前拒绝。 |
| `LOCAL_MCP_INSTALL_DENIED` | 是 | W3 | 用户在安装审批卡上拒绝，或卡片超时（按拒绝）。 |
| `LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED` | 是 | Q398 | 外部任务会话调用 `mcp_install`（永久规则：外部任务会话不能安装 MCP 服务器，需在本机对话里安装）：宿主在登记审批（弹卡前，403，不登记票据）与 commit（审批核验与兑现预览票据前）两处都直接拒绝，不弹卡，票据有效也不放行、不写库。 |
| `LOCAL_MCP_INSTALL_FIELD_FORBIDDEN` | 是 | Q359 | `mcp_install` preview：任一服务器带了非空 `cwd` 或 `envFile`（审批卡不展示，不接受 Agent 设定），整批拒绝、不签票据；message 写明服务器与字段，需用户在「能力中心 › MCP」手工配置。sidecar 把 message 原样交给模型并标不可重试。另：`stabledge.{approval, trustReadOnlyHint, tier, description}` 不报错，宿主剥成默认值后落库（tracing warn）；用户手工导入不受影响。 |

`mcp_install` 还复用了既有码，不另开 `INSTALL_INVALID`：配置不合法 / 重名回 `LOCAL_MCP_CONFIG_INVALID`，企业策略拦截回 `LOCAL_MCP_POLICY_BLOCKED`，非 stdio 配置回 `LOCAL_MCP_TRANSPORT_UNSUPPORTED`，用户库不可用回 `LOCAL_MCP_STORAGE_UNAVAILABLE`；sidecar 侧连不上宿主回 `LOCAL_MCP_DISABLED`、响应无法解析回 `LOCAL_MCP_PROTOCOL_ERROR`。四个新码的细节都给模型（配置是模型自己写的），不进 `MODEL_HIDDEN_CODES`。路由与载荷见 §14 末尾和 `docs/events.md` 的安装审批卡。

### 9.8 本机任务（issue，ISSUE_*）

0.4.5 任务四十一。常量定义在 `src-tauri/src/issues/codes.rs`，前端镜像在 `src/platform/issueErrorCodes.ts`（由 `errorCodes.ts` 展开进 `ERROR_CODE`），文案键为 `pages:issues.error.<code>`。返回途径有三条：

- 本人操作的 Tauri 命令（`commands/issue_store.rs` / `issue_delivery.rs`），以 `SerializableError` 返回；
- Agent 的 `issue` 工具调 `/secure/issue`（`security/server/routes/issue.rs`），以 `CODE: 详情` 返回，其中 `ISSUE_STATE` 映射成 409，其余映射成 422；
- 越档动作在 Gateway 被拦（`shell_execute` 识别出 push / 开 PR / 外发数据，或沙箱分支合并、`apply(commit=true)`）时，以 `ISSUE_MANDATE_DENIED: …` 的 `Unauthorized` 返回给 Agent；受任务约束的会话开常驻终端或写终端被拒时，以 `ISSUE_TERMINAL_DENIED: …`（或对应的 `ISSUE_GATE_*`）的 `Unauthorized` 返回；
- 对外发消息（Q136-C9 P2，`issues/external_gate.rs`）：对话间消息（`/secure/peer/send|reply|create|create/target`）与 MCP 调用（`/secure/mcp/call`）按 `external_message` 档重校，不通过时 `ISSUE_MANDATE_DENIED`（或对应的 `ISSUE_GATE_*`）以各自的业务拒绝体返回（peer 为 200 + `{ok:false, error:{code}}`，MCP 为 200 + `status:error, error_code`）；CI/CD 写操作（`/secure/cicd` 的 run / rerun / cancel / download）同样重校，以 `Unauthorized` 返回；浏览器写动作（click / type / js / login / fill_generated_password）被拒时以 `ISSUE_BROWSER_WRITE_DENIED: …`（或对应的 `ISSUE_GATE_*`）的 `Unauthorized` 返回。浏览器与 MCP 请求判约束用 sidecar 带的 `gate_thread_id`（与 shell 同取 `fs_scope_thread_id()`），缺失或为空时用 `thread_id`。

重校原因码（`no_mandate` / `revoked` / `policy_changed` / `exceeds_policy` / `tier_exceeded` / `inferred_too_weak` / `never_grantable`）只记在 `issue_audit.reason` 里，也会拼进拒绝消息，但不另设错误码。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `ISSUE_STORE_FAILED` | 是 | `issues.db` 打不开或读写失败。 |
| `ISSUE_INVALID_INPUT` | 否 | 入参不合法，例如空标题、派给 Agent 却没给会话、关联格式不对。 |
| `ISSUE_TEXT_TOO_LONG` | 否 | 标题、描述、验收标准、备注超过 `issues/constants.rs` 的字数上限。 |
| `ISSUE_NOT_FOUND` | 否 | 任务不存在。 |
| `ISSUE_STATE` | 否 | 当前状态不允许这个操作，例如已结束、不在待验收、没有待批的越档。 |
| `ISSUE_NOT_ASSIGNED` | 否 | 调用会话（沿归属链）不是该任务的执行者或验收人。只经 `/secure/issue` 返回。 |
| `ISSUE_REVIEWER_IS_ASSIGNEE` | 否 | 验收会话与执行会话相同，或在同一条归属链上。 |
| `ISSUE_STOPPED` | 否 | 任务已被本人停止，不能再被唤醒或恢复，只能重新派发。 |
| `ISSUE_NOT_SELF_OWNED` | 否 | Q322：本人「开始做 / 停下」（`issue_self_start` / `issue_self_stop`）只给本人负责、没有执行会话的任务；负责人是 Agent（或带着执行会话）时返回这个码，库不改。任务已结束返回 `ISSUE_STATE`，同事负责或本机是同事派任务的接收方返回 `ISSUE_COLLEAGUE_TRANSITION`，UB 拉回的只读行返回 `ISSUE_SYNC_READ_ONLY`。 |
| `ISSUE_RESUME_EXPIRED` | 否 | 超过恢复期（`RESUME_WINDOW_MS`，14 天），只能重新派发。 |
| `ISSUE_ACTOR_NOT_SELF` | 否 | 宿主内部断言：普通用户消息投递只允许本人发起。外部来源（41-3）走到这条路径时报这个码。例外（Q175-D5）：外部来源（GitHub / 飞书 / 飞书项目 / 普通同事转发）由本人在界面上点「接入」并交给 Agent 时，首派以本人身份投递，之后以外部发起人名义的投递（验收打回、越档批复、恢复）按宿主落库的 `user_handoff` 准入事件放行。自动接入、规则接入、团队指派、带 `trigger_ref` 的同事请求要交给 Agent 时也报这个码。 |
| `ISSUE_TIER_NOT_GRANTABLE` | 否 | 选择的档位不能授予：改生产，或超过当前策略给该来源的上限。 |
| `ISSUE_MANDATE_DENIED` | 否 | 越档动作重校不通过，动作已拦下，任务转为「等我审」。`policy_changed` / `exceeds_policy` 会同时吊销授权。默认授权只到 `commit`，所以默认档下 `git push`、`gh pr create` 会得到这个码，本人批准后才放行。`shell_execute` 里的外发数据命令（curl / wget / `iwr` / `irm` 写请求或上传、nc / ftp / socat 等裸连接，与同事档 `EXTERNAL_DATA_COMMAND_PATTERNS` 同口径，只读下载不算）按 `external_message` 档重校。Q175-D5 起，`shell_execute` 里的 `git commit`（含 `&&` / `;` 串联、`sudo` / `env` 等前缀）在归属链上有 open 任务授权低于 `commit`（外部来源交给 Agent 封顶的 `local_edit`、本人选的 `read_only` / `local_edit`）时按 `commit` 档重校并返回这个码。间接写法（`bash -c`、git alias、脚本）推送被执行层阻断时也返回这个码，并附上原始输出；受约束会话申请注入 `GH_TOKEN` / `GITLAB_TOKEN` 时也返回这个码，但不转「等我审」（见 §9.8.1）。 |
| `ISSUE_CLAIM_STALE` | 否 | 投递认领已过期（`DELIVERY_CLAIM_LEASE_MS`）或已经结算过。 |
| `ISSUE_GATE_THREAD_UNKNOWN` | 否 | Gateway fail-closed：请求带了 `thread_id`，但 `user.db` 里查不到这个会话（也不是登记中的工作树作用域）。按默认档只放行到本地提交，推送 / 开 PR / 合并被拒。 |
| `ISSUE_GATE_PARENT_MISSING` | 否 | Gateway fail-closed：沿父链往上查时某一级断了（父 id 有值却查不到，或工作树作用域的登记已丢失）。处理同上。 |
| `ISSUE_GATE_CHAIN_INVALID` | 否 | Gateway fail-closed：归属链成环或超过 `OWNER_CHAIN_MAX` 层。处理同上。 |
| `ISSUE_GATE_LOOKUP_FAILED` | 是 | Gateway fail-closed：`user.db` 打不开或查询会话归属出错。处理同上。 |
| `ISSUE_GATE_STORE_UNREADABLE` | 是 | Gateway fail-closed：`issues.db` 存在但打不开、读写失败。处理同上。例外（Q175-D5）：`shell_execute` 里的 `git commit` 在已确定是任务会话（归属链上能打开任务库）但读不出链上 open 任务或其授权时也返回这个码并拦下，能定位到任务的转「等我审」；归属链本身查不清时不判定为任务会话，按默认档放行 commit 并记 warn。 |
| `ISSUE_GATE_STORE_BUSY` | 是 | Q-49 Gateway fail-closed：`issues.db` 正被别的写事务占着，判定读库短等待加退避（`issues::gate_read`：单次等锁 1s、共 3 次、退避 100/200ms，开库后再复探 0.5s，最坏 3.8s，小于 sidecar 读超时 5s）后仍拿不到读锁。与 `ISSUE_GATE_STORE_UNREADABLE` 分开报，处理同上，稍后重试即可。执行封顶（`ISSUE_EXEC_CAP_DENIED`）查不清时拒绝码不变，本码放在 exec-gate 回包的 `reason` 与消息 `[ISSUE_GATE_STORE_BUSY]` 里；sidecar 遇到本码或读超时重试 1 次（退避 0.5s，总预算 10s），仍不行时分别报「任务库忙」「宿主判定超时（可能任务库忙）」，连不上沿用「宿主不可达」。`service::open` 开库阶段的失败只有字符串错误，仍归 `ISSUE_GATE_STORE_UNREADABLE`。 |
| `ISSUE_TERMINAL_DENIED` | 否 | 受任务约束的会话（归属链上有 open 任务）要开常驻终端（`shell_execute` 的 `mode=persistent`）或调 `/secure/terminal/write`（含专注模式交给它的用户终端），一律拒绝：常驻终端里写入的命令不再逐条分档，会绕过授权重校。详情里带 `persistent` / `write` 区分动作；不转「等我审」，改用 oneshot 即可，越档命令照旧重校。判定与越档重校同口径（`issues::binding::bind`）：归属链或任务库查不清时同样拒绝，但返回上面对应的 `ISSUE_GATE_*`。`shell_execute` 的 `script_path`（宿主只能按命令判档、看不到脚本内容）由下面 `ISSUE_INDIRECT_EXEC_DENIED` 的 `script_path` 类别整体拒绝。 |
| `ISSUE_INDIRECT_EXEC_DENIED` | 否 | 受任务约束的会话（归属链上有 open 任务）调用任务图类建图、改图、定时或运行工具时，sidecar 在工具列表过滤与调用前经 `/secure/issue/exec-gate` 询问宿主并拒绝，防止借任务图间接执行脚本或代码；宿主不可达或回包无法识别时 sidecar fail-closed，也返回此码。动作类别 `plugin_worker`：受约束会话整类禁用 `plugin_worker` 工具与 `plugin_workspace(action=invoke_action)`（iframe 收到动作后能经桥再调 Worker），除 sidecar 两层外，宿主 `/secure/plugin/worker/invoke`（403，错误体 `{error, code}`）与 `/secure/plugin/workspace/action` 的 `invoke_action`（403，workspace 错误信封）也按请求 thread 再判一次。动作类别 `script_path`：受约束会话调用 `terminal(action=execute)` 时只要带非空 `script_path` 即拒绝（含 `call_deferred_tool` 包装），改用 `command` 走逐条分档；「解释器 + 脚本文件」形式的 `command`（如 `python x.py`）仍只按命令判档，属已知残留（C9 方案处理）。不拦：skill run_script（0.4.7 评估不拦）。 |
| `ISSUE_BROWSER_WRITE_DENIED` | 否 | Q136-C9 P2：受任务约束的会话（归属链上有 open 任务）在 agent 浏览器里点击、输入、执行 JS、登录或填生成的密码，一律拒绝：页面上的写动作可能就是「发送」「提交」，宿主分不出来。详情里带动作名；不转「等我审」。只读动作（打开、导航、读文本、截图、标签页）不受影响。判约束用 sidecar 带的 `gate_thread_id`，查不清时返回对应的 `ISSUE_GATE_*`。 |
| `ISSUE_EXEC_CAP_DENIED` | 否 | Q315：外部来源的任务（与严格链路同口径的 `exec_cap_derive::is_external`，含历史上有 `external_edited` 的任务）派给 Agent 后，整条归属链上的会话执行封顶为 `no_exec`，以下 15 类一律拒绝、不设白名单：`oneshot`、`persistent`、`remote`、`terminal_write`、`script_path`、`skill_script`、`browser`、`web_fetch`、`web_search`、`plugin_worker`、`plugin_workspace`、`task_graph`、`mcp_call`、`code_run`、`cli_install`（Q359：`/secure/cli/install/commit`，在核验审批票据之前拒绝，不消费票据）。文件读写与代码托管 / issue / cicd 通道不受影响；终端面板的用户操作（`ExecOrigin::User`）不受影响。宿主各 Gateway 路由在 handler 内调 `issues::exec_cap::guard`（实时查库、不缓存），按各自原有错误信封返回；sidecar 在工具列表过滤与调用前经 `/secure/issue/exec-gate` 询问，宿主不可达或回包无法识别时 fail-closed 也返回此码；`/secure/code/run`（代码节点经宿主执行）转发失败同样以此码拒绝，不回落本地执行。推导 fail-closed：`user.db` / `issues.db` 打不开或查询出错按 `no_exec`；库不存在或归属链上没有外部任务为不封顶。Agent 请求缺 thread 时拒绝（受上述短路约束）。本人在接入卡片勾「允许执行」或在任务详情点「放开」（`issue_exec_cap_release`，确认一次）后封顶变 `local_edit`，14 类恢复但原有守门照旧接管；本人可再「收回」（`issue_exec_cap_revoke`）回到 `no_exec`，或「跟随默认」（`issue_exec_cap_clear`）；没有手动值时按默认值：本机收到的同事派任务、派发人是垂直上级（只读详情接口实时算的布尔值，宿主内存快照按账号隔离、10 分钟失效不沿用，没拉到或过期按 `relation_unknown` 不允许，见 events.md §2.44）或在本人的派发白名单里且未到期（同步域 `dispatch_prefs`，原因 `allowlisted`；到期为 `allowlist_lapsed`，见 §11.2.3）为 `local_edit`，其余 `no_exec`。正在跑的命令不中断，下一次放行判定起再按此码拒绝；非外部任务传 `allowExec: true`、调放开、收回或跟随默认以 `ISSUE_INVALID_INPUT` 拒绝；上级派来的任务在宿主常量 `VERTICAL_SUPERIOR_MANUAL_DENY` 为假时收回也以此码拒绝。外部任务会话（任何封顶，含查不清）一律不注入任何 secret_env（`GH_TOKEN` / `GITLAB_TOKEN` 预置条目与用户手工添加的条目都不注入，本地与 SSH 远端 oneshot 同口径，`cicd::token_env::names_for_session`），放开后也不注入：放开的是执行能力，不交出密钥。命令照常执行、不返回错误码，只是不注入（info 日志只记被丢掉的变量名与个数，不记值）；Agent 的 secret_env 工具入口另以 `ISSUE_SECRET_ENV_DENIED` 拒绝。常量在 `src-tauri/src/issues/codes.rs`，sidecar `app.issues_gate.constants.ISSUE_EXEC_CAP_DENIED` 同值。确定性错误，不重试。 |
| `ISSUE_SECRET_ENV_DENIED` | 否 | Q315：外部任务会话（判定同上，任何封顶，含已放开到 `local_edit` 与查不清）调 `/secure/secret-env/list`（sidecar `secret_env` 工具的 list / request / delete 都先经它，请求体带 `thread_id`）一律以 `Unauthorized` 拒绝，不弹录入 / 删除卡片：外部正文不能诱导 Agent 申请密钥再外发。放开的是执行能力，不交出密钥。本人会话不受影响。常量在 `src-tauri/src/issues/codes.rs`（路由 `security/server/routes/secret_env.rs::guard`），前端 `ISSUE_ERROR.ISSUE_SECRET_ENV_DENIED` 同值。确定性错误，不重试。 |
| `ISSUE_ALREADY_CONVERTED` | 否 | 这条系统提醒已经转成过任务（`issue_link` 里已有同值的 `reminder` 关联，值为 `system-reminder:<提醒 id>`）。`details.key` 是已有任务的 id，前端提示「已转过」并跳过去。 |
| `ISSUE_SYNC_CONFLICT` | 否 | 双向同步（41-4）：保存绑定时 `baseRevision` 与当前修订号不一致；或外部版本已变，本地优先覆盖并在「等我处理」里出一条冲突提示。 |
| `ISSUE_SYNC_UNAVAILABLE` | 否 | 该平台在当前版本不可用（适配器未接入）。另：`issue_sync_credentials_save` 对 GitHub 也返回本码，GitHub 的凭据是代码托管账号，任务同步不再单独保存令牌（Q-159）。 |
| `ISSUE_SYNC_NOT_CONNECTED` | 否 | 该平台还没在「设置 → 远程 → 任务同步」里填写凭据。GitHub 平台：后台同步走严格范围的 `for_github`；用户主动的校验、列仓库、保存绑定走 `for_github_setup`（代码托管账号或同步令牌任一即可，不要求绑定已启用）；两者都拿不到可用凭据时返回此码。凭据存储读不了时改报 `ISSUE_SYNC_KEYRING_FAILED`，平台状态里的凭据来源显示 `unknown`。 |
| `ISSUE_SYNC_INVALID_CONFIG` | 否 | 凭据字段缺失 / 超长，或同步目标、工作项类型等选项不合法。 |
| `ISSUE_SYNC_KEYRING_FAILED` | 是 | 读写系统钥匙串失败。 |
| `ISSUE_SYNC_AUTH_FAILED` | 否 | 平台返回 401：凭据无效或已过期。 |
| `ISSUE_SYNC_PERMISSION_MISSING` | 否 | 平台返回 403 或校验发现缺权限；`details` 列出缺少的权限名。 |
| `ISSUE_SYNC_RATE_LIMITED` | 是 | 平台限流（429 或额度用尽），按 `Retry-After`（上限 `RETRY_AFTER_MAX_MS`）推迟后重试。 |
| `ISSUE_SYNC_NETWORK` | 是 | 网络错误或超时。 |
| `ISSUE_SYNC_REMOTE_NOT_FOUND` | 否 | 外部条目或同步目标不存在（404）。 |
| `ISSUE_SYNC_REMOTE_FAILED` | 5xx 是，其余否 | 平台返回其它错误；详情截断到 `ERROR_DETAIL_MAX_CHARS`，不含凭据。 |
| `ISSUE_SYNC_OUTBOUND_DENIED` | 否 | 出站请求被 Security Gateway 拒绝。 |
| `ISSUE_SYNC_READ_ONLY` | 否 | 待办上云（Q242）：这条任务是从 UB 拉回的只读镜像（钩子行 task / approval / workflow 整行只读、只能改私密；执行设备不是本机时执行区只读），命令层写操作前由 `sync::stabledge_guard::ensure_writable` 拒绝；UB 返回 6205 / 6206 时出站项也记这个码。 |
| `ISSUE_SYNC_REMOTE_DELETED` | 否 | 待办上云（Q242）：UB 上这条待办已删除（6214），写回被拒。本人行（本机自建 / `desktop_issue`）且本机未删除时换新 `client_ref` 重建（POST），映射改绑新行，不报这个码；钩子行等非本人行记 `todo_remote_gone` 历史、不重建；本机已删除的按墓碑处理，出站项结束。 |
| `ISSUE_SYNC_ROUTE_INVALID` | 否 | Q307：「同步到」不合法——超过一个平台（`ROUTES_MAX`）、选了系统平台 `stabledge`、平台没连接或没启用、或 target 不是设置里当前绑定的仓库 / 空间；Agent `sync_to` 格式不对也报这个码。新建、接入、改平台三处共用 `sync::routes::validate`，事务回滚、不写任何路由。 |
| `ISSUE_TODO_DELETE_BLOCKED` | 否 | 待办上云（Q291）：同事派任务还没结束，删除被宿主拦下（`sync::stabledge_eligibility::delete_block`）；`details.key` 是本机角色：`assignee`（先交回或拒绝）/ `assigner`（先收回）。撤回 / gone / 终态后可删，派发方删除只删本机、不发撤回。 |
| `ISSUE_SYNC_ORIGIN_INVALID` | 否 | 待办来源回填（0.4.7 P10）：`POST /api/v1/todos:origin-backfill` 的逐条结果是 `invalid`（UB 6203，来源取值格式不对）。`app_meta.origin_backfill_v1:<issue_id>` 记 `invalid:<UB 错误码>`，不重试；warn 日志只带本码、UB 错误码和字段名（只认 `origin_platform` / `origin_kind`），不写来源取值。只进日志，不返回前端。 |
| `ISSUE_SYNC_ORIGIN_UNSUPPORTED` | 否 | 待办来源回填（0.4.7 P10）：UB 没有回填接口（HTTP 404 或业务码 4203，自部署老 UB）。按「UB 服务器 + 账号」记 `app_meta.origin_backfill_v1_unsupported:<账号摘要>` 并停下；之后探测到能力位 `features.todo_origin` 不在时清掉，能力位再出现就重新回填。info 日志，不返回前端。 |
| `ISSUE_INTAKE_NOT_FOUND` | 否 | 外部任务准入（41-3）：待接入记录或回复副作用不存在。 |
| `ISSUE_INTAKE_DECIDED` | 否 | 待接入记录已经接入或拒绝过（含被自动接入），不能再决定。 |
| `ISSUE_INTAKE_TEAM_ONLY` | 否 | 团队指派、同事转发、飞书项目工作项只在团队版提供；个人版（tenant 为 `personal` / `default` / `local`）校验这些来源时返回。飞书按 Q160（11-04 放开）个人版也可用，仅在 `FEISHU_TEAM_ONLY` 为 true 时对飞书校验返回。 |
| `ISSUE_INTAKE_CREDENTIAL_MISSING` | 否 | 来源凭据没填：GitHub 用「设置 › 连接与账号 › 代码托管账号」里 github.com 的账号（任务同步里旧的 GitHub 令牌从 0.4.5 起不读，Q-159）。飞书不再单独填凭据，用的是「远端控制」里的飞书账号。 |
| `ISSUE_INTAKE_SOURCE_FAILED` | 是 | 访问来源 API 失败（网络、限流、权限、响应格式）。轮询里只记进 `lastPollError`，下一轮再试。 |
| `ISSUE_INTAKE_REPLY_FAILED` | 是 | 回复来源失败。回复走持久化队列，按 `SIDE_EFFECT_BACKOFF_MS` 退避，连续 `SIDE_EFFECT_MAX_ATTEMPTS`（5）次失败才标为失败并写失败回执，等本人重试；标为失败的那一轮把 `ISSUE_INTAKE_REPLY_FAILED: 详情` 记进 `lastPollError`（`intake/poller.rs::drain_replies`）。 |
| `ISSUE_INTAKE_FEISHU_NOT_MIGRATED` | 否 | 未选择飞书账号：外部任务准入还没选「远端控制」里的飞书账号（`feishu.account_id` 为空）。回复来源延后、不计失败次数，选好账号后下一轮发出（`intake/channel_reply.rs` 的延后原因）；`issue_intake_check` 只报这一条（`target`、`detail` 为空），设置页据此引导去远端控制选或新建账号。码名沿用已发布的字面值。 |
| `ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE` | 否 | 选定的远端控制飞书账号不存在、已停用，或远端控制整体关闭：回复延后、不计失败次数；`issue_intake_check` 同样报此问题（`target` 是账号 id）。 |
| `ISSUE_INTAKE_CHANNEL_NOT_CONNECTED` | 是 | 远端控制的连接器没在运行（未启动、掉线重试中）：回复延后、不计失败次数；`issue_intake_check` 同样报此问题，`detail` 是连接器的错误码。 |
| `ISSUE_INTAKE_CHANNEL_DEGRADED` | 是 | 连接器在运行但降级（如取不到机器人身份 `BOT_INFO_FAILED`），@ 识别不可靠：只由 `issue_intake_check` 报出，`detail` 是连接器的错误码。按账号判断：连接器在运行、但设置里选定的飞书账号收消息连接没建立时，`target` 是该账号 id、`detail` 是这个账号的错误码；只是别的账号掉线时不报。 |
| `ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED` | 否 | 勾选的任务群不在远端控制的放行名单里（没放行或已撤销）：入站钩子仍认领但不入列、不回执；回复延后、不计失败次数；`target` 是群 id。 |
| `ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT` | 否 | 飞书回 230002：机器人不在这个群里（常见于迁到另一个应用后）：重试无用，回复直接标为 failed，等本人把机器人拉进群后再重试；`issue_intake_check` 把补拉错误 `CHANNEL_PROVIDER_LARK_BACKFILL_BOT_NOT_IN_CHAT` 归到此码。 |
| `ISSUE_INTAKE_BACKFILL_SCOPE_MISSING` | 否 | 没授予 `im:message.group_msg`，离线补拉已关闭：关机期间的 @ 不会补回：`issue_intake_check` 报出，scope 同时列进 `missingScopes`。 |
| `ISSUE_INTAKE_BACKFILL_FAILED` | 是 | 某个任务群最近一次补拉失败：下一轮再试；`target` 是群 id，`detail` 是渠道或连接器的错误码。 |
| `ISSUE_INTAKE_RATE_LIMITED` | 是（窗口过后） | Q98：同一来源对话的 Agent 在 `AGENT_CREATE_WINDOW_MS`（10 分钟）内用 issue 工具 `create` 新建待办已达 `AGENT_CREATE_MAX_PER_WINDOW`（5）条；只经 `/secure/issue` 返回给 Agent，无人值守时同样计数。 |
| `ISSUE_INTAKE_FORGE_ACCOUNT_MISSING` | 否 | Q301：GitHub 来源开着，但「设置 › 接入 › 代码托管」里选不到可用的 github.com 账号（没连接、令牌缺失，或探测 `GET /user` 返回 401）：接单回执与完成回写会发不出去。只作为 `issue_intake_check`（GitHub）的具名问题报出，不影响 `ok`、不阻止保存；`target` 是 `github.com`，`detail` 是 forge 错误码（`FORGE_ACCOUNT_REQUIRED` / `FORGE_TOKEN_INVALID`）。选账号与发送同口径（`intake/forge_check.rs`）。 |
| `ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED` | 是 | Q301：有 github.com 账号，但探测在 `FORGE_CHECK_TIMEOUT_MS`（8 秒）内没有结果、网络或平台出错、账号索引读不了：无法确认账号可用，**不**当作没有账号。同样只是 `issue_intake_check` 的具名问题；`detail` 是 forge 错误码（超时记 `FORGE_NETWORK`），不带消息、地址或令牌。 |
| `ISSUE_INTAKE_NOT_EXTERNAL` | 否 | Q332：详情页「提醒此人 / 不再提醒」（`issue_intake_notify_watch_set`）只对外部人员的单（`actor_trust = external`）有效；内部人员的单本来就计入提醒，返回这个码，名单不改。 |
| `ISSUE_INTAKE_ACTOR_ID_MISSING` | 否（等此人下一条） | Q332：提醒名单按 GitHub 数字 `user.id` 匹配，这条单的 `actor_trust` 事件只记了 `login:`、没有 `id:`，加不进名单，名单不改。界面提示「这条缺少 GitHub id，等此人下一条」。 |
| 过滤原因 `rate_limited`（`FilterReason::RateLimited`，不是错误码） | 是（窗口过后） | Q308：公开仓库里外部人员的单超过限流，第一层直接挡掉（`IntakeOutcome::Filtered`），不入列、不回复。两档：同一个人在同一个仓库 `EXTERNAL_RATE_WINDOW_MS`（1 小时）内 `EXTERNAL_MAX_PER_ACTOR_REPO`（3）条、同一个仓库所有外部人员合计 `EXTERNAL_MAX_PER_REPO`（20）条（`intake/public_constants.rs`）。身份优先 GitHub 数字 `user.id`，拿不到退回小写 login。超限记一条 info 日志，只有 `platform=github`、仓库、`code=rate_limited`，不记正文与发起人。与上面 Agent 的 `ISSUE_INTAKE_RATE_LIMITED` 无关。 |
| `ISSUE_WRITEBACK_FAILED` | 视情况 | 回写来源（Q175-D4）发送失败，写进回写队列行的 `lastError` 与回执。平台拒绝（HTTP 401 / 403 / 404 / 422）、回复目标格式不对、拿不到 GitHub 凭据（内含 `ISSUE_GITHUB_CREDENTIAL_MISSING` 及细分文案）、来源对话已不存在：直接标为 failed，等本人点「重试」或「不回写」；断网、限流、5xx：按 `SIDE_EFFECT_BACKOFF_MS` 退避重试，`SIDE_EFFECT_MAX_ATTEMPTS` 次后才标为 failed（`intake/writeback_send.rs`）。 |
| `ISSUE_GITHUB_CREDENTIAL_MISSING` | 否 | 宿主共用取 GitHub 凭据（`issues/forge_credential.rs::for_github`）拿不到可用令牌。顺序：先用「设置 › 连接与账号 › 代码托管账号」里 github.com 的账号；没有账号、或账号令牌缺失时，回退任务同步（41-4）钥匙串里的 GitHub 令牌，但只用于「已启用的同步绑定仓库 ∪ 接单列表 `settings.github.repos`」（`adopt::same_repo` 比对；平台级操作要求绑定已启用或接单列表非空）；钥匙串读不了不回退。41-3 接单轮询与 41-4 同步也走同一函数（单个仓库取不到凭据记进本轮错误后跳过）；同步设置入口（校验、列仓库、保存绑定）用 `for_github_setup`，不要求仓库在范围内。用代码托管账号时，后台每轮拉取前把它的 login 写回 `settings.github.login`，@我与自评论识别跟随实际凭据。文案（`issues/forge_credential_constants.rs`）四种：两份都没有→去「代码托管账号」连接 github.com 账号，或在「任务同步」填令牌并启用同步；只有同步令牌但仓库不在范围→「任务同步令牌只用于同步仓库和接单列表里的仓库，<仓库> 不在其中，请在…代码托管账号里连接」；只有同步令牌但同步没启用、接单列表为空→去启用同步或连接代码托管账号；代码托管账号令牌缺失且同步令牌用不上→去「代码托管账号」重新连接。消息不含令牌。回写时包在 `ISSUE_WRITEBACK_FAILED` 里（直接 failed）；回写详情的发送身份显示「代码托管账号 <login>」/「任务同步令牌 <login>」/「任务同步令牌 <login>（代码托管账号的令牌缺失，当前在用旧令牌）」。 |
| `ISSUE_WRITEBACK_UNSUPPORTED` | 否 | 这个任务没有可回复的来源（手动新建、接入时没记回复目标），或来源第一批不支持回写（团队指派、同事，第二批再接）；`issue_writeback_open` 返回，对非完成回写的副作用调 `issue_writeback_send` / `_skip` / `_retry` 也返回。 |
| `ISSUE_WRITEBACK_DEFERRED` | 是 | 只在团队版提供的来源（飞书项目等）在个人版账号下回写：延后 `WRITEBACK_DEFER_MS`、不计失败次数，切回团队版账号后自动发出；只记进回写队列行的 `lastError`。 |
| `ISSUE_COLLEAGUE_DISABLED` | 否 | Q175-D6：同事接手开关 `COLLEAGUE_TASK_ENABLED`（`issues/colleague/constants.rs`，默认关）关着时，`issue_reassign` 的「派给同事」与 `issue_colleague_task_action` / `issue_colleague_task_sync` 一律返回；改回自己、改给 Agent 不受影响。 |
| `ISSUE_COLLEAGUE_IN_FLIGHT` | 否 | Q175-D6：任务已有在途派任务（pending / accepted / submitted / returned），改给自己或 Agent 前须先收回；`details.key` 是 share_uuid。派给另一位同事时宿主先自动取消在途的那条。同一任务正在派出（并发双击）、或上一次派出还没收尾（撤回失败）时也返回此码，无 `details.key`。 |
| `ISSUE_COLLEAGUE_TASK_NOT_FOUND` | 否 | Q175-D6：本机 `issue_colleague_task` 里没有这条 share_uuid，或 UB 快照不带 `task`（不是派任务）。 |
| `ISSUE_COLLEAGUE_TRANSITION` | 否 | Q175-D6：按本机角色（派出方 / 接收方）与状态迁移表（`issues/colleague/transitions.rs`）这个动作不允许，或必填的原因 / 说明没填；请求没有发给 UB。接收方的任务不能再转派也用这个码。补建待办（动作 `repair`，不写 UB）时 UB 快照不是 accepted、或快照上的接受人（`task.status_by_user_uuid`）不是当前用户，也用这个码，本机不改。 |
| `ISSUE_COLLEAGUE_ALREADY_DONE` | 否 | Q274 复核：派出方「收回」（`issue_colleague_task_action` 动作 `recall`）时派任务已经完成（`approved`，`issues/colleague/constants.rs::status::COMPLETED`）。本机映射已是 approved 时直接拒绝、不发 UB；UB 取消回 5638 后重拉到 approved 时，先把状态写回本机（任务结束为已完成），映射保留、负责人不改。前端显示「这条任务已经完成，不能收回」。declined / cancelled / gone 不用此码，照常收尾。 |
| `INTAKE_JUDGE_CREDENTIALS` | 是 | sidecar `POST /api/v1/agent/issue-intake/judge`：拿不到 desktopAgentBackend 凭据租约（未登录 / 租约失效）。错误文本只附截断后的租约错误码，不带异常原文；宿主按「配置类、可延后」处理，码名与宿主逐字一致。常量在 `python/app/api/agent/issue_intake_routes.py`。 |
| `INTAKE_JUDGE_MODEL_UNAVAILABLE` | —（只记日志） | sidecar 研判：设置 › 接入里单独选的研判模型（`IntakeSettings.judgeModelKey` → 请求 `model_key`）不在当前账号可用清单里（已删除 / 下架 / 清单拉取失败）。**不回错误信封**：记一条 warn 后回落到后台模型（Agent 槽 → 兜底链 → 清单第一项），研判照常进行；回落后仍无模型才按 `INTAKE_JUDGE_NO_MODEL` 处理。常量在 `python/app/api/agent/issue_intake_model.py`。 |

出站队列连续失败 `OUTBOX_MAX_ATTEMPTS` 次后才把错误显示给用户，之前的失败只记在队列行上。

只有两种情况不做任务授权检查、照常放行：请求没带 `thread_id`；本机没有 `issues.db`（从没建过任务）。

#### 9.8.1 已知限制（发版检查项）

**威胁模型**：防模型失误和常见间接手法，不防有意对抗的任意代码执行。要形成真正的边界，需要操作系统级沙箱或网络出口代理，放到 0.4.7 以后评估。

Gateway 先按 `shell_execute` 的命令文本识别越档动作（`issues/classify.rs`），认出来就重校、转「等我审」。认不出来的间接写法由**执行层推送阻断**兜底（Q136-C9 P0，`issues/push_guard/`）：会话受任务约束、且授权不到 `push_pr` 时（归属链或任务库查不清时同样按受约束处理），本地 oneshot 子进程会被注入一组环境变量，所有子孙进程都会继承：

- `GIT_CONFIG_COUNT` 下顺延追加 `url.<哨兵协议>://.pushInsteadOf`，前缀覆盖 `https://`、`http://`、`ssh://`、`git://`，把推送 URL 改写成不存在的协议，推送在联网前失败，fetch 不受影响。已有的 `GIT_CONFIG_COUNT` 与 longpaths 保留，序号顺延。执行前在命令目录读一次 git 配置：remote 显式配置的 `pushurl` 按完整 URL 追加 `insteadOf`（git 对 `pushurl` 不应用 `pushInsteadOf`）；remote 的完整 URL 与 `insteadOf` 简写各追加一项 `pushInsteadOf`，比本地已有的改写规则更具体。指向本机路径的 remote 不追加；
- `GIT_SSH_COMMAND` 是一段内联 sh 函数（shim）：远端命令是 `receive-pack` 就拒绝，`upload-pack`（fetch / clone）放行。同时设置 `GIT_SSH_VARIANT=ssh`；
- `GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`；`GH_TOKEN` / `GITLAB_TOKEN` 设成哨兵值，盖掉 gh / glab 本机保存的登录态。这类会话用 `secret_env` 申请 `GH_TOKEN` / `GITLAB_TOKEN` 时直接以 `ISSUE_MANDATE_DENIED` 拒绝，不注入真实令牌。

命令执行结束后，如果输出里出现哨兵（remote helper 找不到哨兵协议的报错，或 shim 的拒绝行；只认自定义标记，不依赖 git 的本地化文案），就补走一次推送档重校：审计里留下 escalation 记录，任务转「等我审」，返回 `ISSUE_MANDATE_DENIED`，并附上原始输出的末尾部分。

已知限制（发版检查项），发版前要逐条确认仍是已知限制而不是回归：

1. `sh -c "git push"`、`bash -c`、`pwsh -Command` 等包一层再执行的命令：**P0 已在执行层拦下**（转「等我审」）。命令文本层仍认不出（递归解析留给 P1）。
2. shell 别名、git alias（如 `git config alias.p push` 后 `git p`）、函数包装：**P0 已在执行层拦下**。
3. 脚本间接调用：把 `git push` / `gh pr create` 写进 `.sh` / `.ps1` / `.py` / npm script 再执行：最终调用 git 命令行推送的，**P0 已在执行层拦下**；gh / glab 拿不到真实令牌，推送和开 PR 会失败，但不会转「等我审」。同样，受约束会话里只读的 `gh pr view` 之类也会失败，请改用 `cicd` 工具的只读动作。
4. 对外发消息（`external_message` 档）：已处理（Q136-C9 P2）。对话间消息、MCP 调用、CI/CD 写操作按该档重校，浏览器写动作在受约束会话里直接拒绝（`ISSUE_BROWSER_WRITE_DENIED`）。仍是已知限制的：SSH 远端执行（P0 残留）；`gate_thread_id` 由 sidecar 提供，可信度与终端守门用的 `fs_scope_thread_id` 相同，0.4.7 宿主同步登记子代理 thread 后改为宿主自判；插件 Worker / 插件工作区归 A8，`curl` 等命令行出网归 A9；`ask_user`、`share_with_colleague` 与 `/secure/issue` 自身不拦。
5. 不带 `thread_id` 的调用方（定时任务、CLI）不受任务授权约束，也不会被注入推送阻断环境；CLI 要等 41-2 的客户端令牌接入后才纳入。

残留风险（P0 处理不了，发版说明里写明）：

6. 刻意清掉或覆盖注入的环境变量：例如命令里重设 `GIT_CONFIG_*` / `GIT_SSH_COMMAND`，用 `git -c` 写一条更具体的 `pushInsteadOf`，或改写 remote 的 `pushurl`。字符串层的防篡改留给 P1。
7. 直接读取凭据：从系统凭据库或明文凭据文件取出令牌，再直接调用 ssh 或代码托管的 HTTP API。
8. SSH 远端执行（`shell_remote`）：命令在远端主机上执行，本机环境变量传不过去，所以不注入。
9. 常驻终端（persistent）不注入：受约束会话按 `ISSUE_TERMINAL_DENIED` 不能开常驻终端，也不能写入终端。如果终端是在会话受约束**之前**开的，之后的写入同样会被拒；终端创建时附带的首条命令在创建前已经过 `guard_shell`。

### 9.9 密钥环境变量用于命令（secret_env，含 SSH 远端）

`terminal(action="execute", secret_env=[...])` 由 Security Gateway `/secure/shell/execute` 校验，失败时以 `SecurityError::Validation` 返回（HTTP 400，`message` 以错误码开头）；sidecar 的错误文本里带网关响应体，`secret_env_tool.run_with_token_grant` 按码分流。远端相关常量在 `src-tauri/src/security/secret_env/remote/constants.rs`，sidecar 镜像在 `python/app/tools/secret_env_remote.py`。错误信息只含变量名、profile id 与 `user@host:port`，不含值。全部是确定性错误，不重试。设计见 `docs/0.4.5目标.md` §二十三。

| code | 给模型 | 说明 |
| --- | --- | --- |
| `SECRET_ENV_LOCAL_ONESHOT_ONLY` | 是 | `secret_env` 只支持 oneshot（本地或 SSH 远端）；`mode="persistent"` 带 `secret_env` 被拒（常驻 shell 会把值留在会话环境里）。常量在 `secret_env/inject.rs`。 |
| `SECRET_ENV_REMOTE_HOST_NOT_GRANTED` | 否（sidecar 消化） | 第一次把密钥送到这台 SSH 主机，还没经用户确认。消息带 `profile_id=<id> host=<user@host:port> names=<A,B>`；sidecar 解析后弹 `secret_env_remote_grant` 卡，用户允许后经 `secret_env_remote_grant` 记录授权并把变量加入该主机白名单，再重试一次。无人值守、超时或拒绝时命令不执行，回给模型一句说明（无人值守时带本码）。授权按 profile 绑定，profile 改指向别的 `user@host:port` 后视为未授权。设置页对未授权主机改白名单也返回本码。 |
| `SECRET_ENV_REMOTE_NOT_ALLOWED` | 是 | 命令里有变量不在该主机白名单上（整条拒绝，命令未执行），或用了 `GH_TOKEN` / `GITLAB_TOKEN`（代码托管令牌只注入本机命令）。请用户在「设置 › 密钥环境变量 › 远端主机」加入白名单。 |
| `SECRET_ENV_REMOTE_SHELL_UNSUPPORTED` | 是 | 识别不出远端 shell：`uname -s` 失败且 PowerShell 探测（`[Environment]::OSVersion.Platform` = `Win32NT`）也不成立。只支持 POSIX sh 与 Windows PowerShell，不会把值拼进命令明文降级执行。 |
| `SECRET_ENV_RESERVED_NAME` | 是 | 变量名会改变远端 shell 行为（`IFS`、`ENV`、`BASH_ENV`、`LD_PRELOAD` 等，见 `REMOTE_RESERVED_NAMES`），不能送往远端；设置页加入白名单时同样拒绝。 |

命名分组（0.4.5 Q-84）的错误码集中在 `src-tauri/src/security/secret_env/codes.rs`，消息以 `CODE: ` 开头；前端命令层经 `group_code` 提成结构化错误码，网关原样交给 sidecar。上限 `SECRET_ENV_GROUP_MAX`（6）与组名长度 `SECRET_ENV_GROUP_NAME_MAX_CHARS`（64）来自协议 `protocol/secret-env-v1` 的 x-constants，三端共用。组表结构与旧组串转换见 `docs/data-lifecycle.md`「密钥变量命名组」。

| code | 给模型 | 说明 |
| --- | --- | --- |
| `SECRET_ENV_GROUP_FULL` | 是 | 目标组放进本批变量后会超过 6 个，整批拒绝：录入时钥匙串与索引都不写，设置页移动时组表不变。三层拦截：sidecar `secret_env(action="request", group=...)` 先按列表预检、不弹卡直接回给模型；录入卡在组已满时禁用保存；宿主写入前只读预检、入组事务里再复检。跨进程极端并发下复检才报满时，值已保存、变量留在未分组。模型应换一个组名或先请用户整理分组。 |
| `SECRET_ENV_GROUP_NOT_FOUND` | 是 | 按名或 id 找不到组：`terminal(secret_group=[...])` 展开时任一组不存在整条拒绝（命令未执行），设置页改名 / 解散时组已被别处删掉。组名大小写不敏感；模型应先 `secret_env(action="list")` 看现有组。 |
| `SECRET_ENV_GROUP_NAME_INVALID` | 是 | 组名去首尾空白后为空、含控制字符或超过 64 个字符。sidecar 在弹卡前预检。 |
| `SECRET_ENV_GROUP_NAME_TAKEN` | 否 | 改名时新名字与本作用域另一个组重名（大小写不敏感）；设置页提示用户换名。 |

`secret_group` 展开后（与 `secret_env` 合并去重）超过单条命令的注入上限时按既有的 `SECRET_ENV_BATCH` 拒绝；`secret_env(action="request")` 同时给 `token` 与 `group` 时 sidecar 直接拒绝（代码托管令牌不参与分组）。

### 9.9.1 oneshot 超时与常驻会话已不存在（terminal，#5 / #6 / #19）

本地 oneshot（`/secure/shell/execute`，`mode="oneshot"`）超过 `timeout` 时，宿主回收进程，返回 HTTP 504。错误类型是 `SecurityError::ShellTimeout`，统一错误体里的 `type` 仍为 `SandboxTimeout`，旧消费方不用改。另加以下字段：

`code`、`timeout_secs`、`partial_stdout`、`partial_stderr`、`partial_truncated`

- 部分输出指回收前已读到的 stdout 和 stderr，先经 `secret_env` 打码再截断。每条流保留末尾 `SHELL_TIMEOUT_PARTIAL_MAX_BYTES`（8192）字节，被截掉时前面加 `... [earlier output truncated]`。
- 字段名常量在 `src-tauri/src/security/shell_timeout.rs`，sidecar 侧同名常量在 `python/app/tools/shell_timeout.py`，由 `test_shell_timeout.py::test_contract_constants_match_rust` 校验两边一致。
- 宿主日志写一行 `shell_execute timeout`，只记秒数、耗时和部分输出的字节数，不记内容。
- SSH 远端 oneshot 和白名单短读路由的超时仍是不带部分输出的 `SandboxTimeout`（白名单路由见 §10 末尾的 504 说明）。

| code | 给模型 | 说明 |
| --- | --- | --- |
| `SHELL_TIMEOUT` | 是 | 504 且 `code=SHELL_TIMEOUT`（或旧体 `type=SandboxTimeout`）时，sidecar 返回英文回执，开头是 `[error] [timeout] The command was terminated by the host after Ns...`。回执说明退出码未知、命令可能已部分执行，提示先检查产物和残留进程再决定是否重跑，长任务改用 `persistent` + `wait`；有部分输出时附 `[partial output before timeout]` 及 `[stdout]` / `[stderr]` 段。其它 5xx 仍用 `[副作用：未知…]` 文案。不自动重试。 |
| （无码）`terminal session not found` | 是 | 宿主 `terminal::manager::not_found` 返回 400 `Validation`。`kill` 遇到时回执 `[already gone] <shell_id>…`，算成功并清掉 cursor。`wait` 遇到时回执 `[error] [session gone] <shell_id>…`，提示会话已结束、请重新 `execute`。识别串常量为 `TERMINAL_SESSION_NOT_FOUND`，由 `test_not_found_marker_matches_terminal_manager` 校验它和宿主文案一致。 |

### 9.10 同事转发（shares，sidecar 侧）

sidecar 只负责摘要生成与 Agent 出确认卡，真正创建转发由宿主 `colleague_share_*` 命令调 UB（UB 业务码 5620～5641 见 shares 契约，宿主映射在 `codes.rs`）。协议字符串（含本节全部错误码）只在 `python/app/agent/share_context/constants.py` 定义，其他模块 import。

摘要路由 `POST /api/v1/share/summary` 以 `ApiError` 信封返回（HTTP 200，`success=false`），由宿主转给发送面板，面板提示后允许用户手写摘要：

| code | retryable | 说明 |
| --- | --- | --- |
| `SHARE_SUMMARY_INVALID_REQUEST` | — | `thread_id` 为空，或 `history` 里没有任何用户 / 助手文字轮次；不调用模型。 |
| `SHARE_SUMMARY_NO_MODEL` | — | agent 槽位、兜底模型链、当前账号可用清单都取不到模型（`app/llm/background_model.py`）；不调用模型。 |
| `SHARE_SUMMARY_CREDENTIALS` | 是 | 拿不到 desktopAgentBackend 凭据租约（未登录 / 租约失效）。 |
| `SHARE_SUMMARY_UPSTREAM` | 是 | 经 DAB `/llm/chat` 调模型时网络异常或返回非 2xx；错误文本只带异常类型 / 状态码。 |
| `SHARE_SUMMARY_EMPTY` | 是 | 模型返回空文本或响应不可解析。 |

成功时 `text` 按 UTF-8 截到 8KB（契约 summary 上限），截断时 `truncated=true`。请求被取消时不写任何状态，无需回滚。

Agent 工具 `share_with_colleague`（只出确认卡，见 `docs/events.md` §2.1.1 的同事转发确认卡）以 `{"ok": false, "error": {"code", "message"}}` 回给模型：

| code | 给模型 | 说明 |
| --- | --- | --- |
| `SHARE_AGENT_NEEDS_CONFIRMATION` | 是 | 没有在场用户能确认卡片：无人值守（任务中心 agent 节点、远程渠道都带 `unattended`）、`surface=remote`、任务画布。不出卡、不发送，模型不应重试。宿主 `codes.rs` 同名码由 H1 登记。 |
| `SHARE_AGENT_ARGUMENT_INVALID` | 是 | 参数不合法：收件人去空白后为空或超过 20 个、单个名字超过 64 字、`content_scope` 不在 `last_turn` / `selected` / `summary` / `message` 内、`note` 超过 500 字、`content_scope=message` 时 `note` 为空。改参数后可重试。 |

用户在卡上取消或超时都不是错误：工具返回 `ok=true` 与 `status=cancelled|timeout`，什么也没有发送。

同事请我的 Agent 处理（F1b-4）：请求带 `colleague_request`，或 `trigger_ref` 声明了白名单 `trigger_type=colleague_share` 时（即使 id 不合规、trigger_ref 因 DAB 严格校验被丢弃不透传），本轮工具权限上限为「本地提交」，越档调用在 `tool_execution` 执行前直接拒绝（不弹审批、不执行），回给模型 `Error: [SHARE_COLLEAGUE_TOOL_FORBIDDEN] ...`：

| code | 给模型 | 说明 |
| --- | --- | --- |
| `SHARE_COLLEAGUE_TOOL_FORBIDDEN` | 是 | 同事触发的轮次里调用超出本地提交：terminal 推送 / PR / 合并请求 / 发布 / 远程主机 / 集群命令、`script_path` 与 `secret_env`；对外发消息（conversation send / reply / create、cicd 写动作、issue 写动作、knowledge 写、browser 非只读）；长期记忆、`rule_proposal`、`secret_env`；MCP 与插件 Worker（无法核对）；无在场用户时的 `share_with_colleague`。判定在 `app/agent/share_context/colleague_policy.py`。模型应改用只读 / 本地修改，或在草稿里写明需要用户本人做的步骤。 |

### 9.11 定时唤醒（sleep 工具，sidecar 侧）

常驻工具 `sleep(seconds, reason)`（0.4.5）以 `{"error": {"code", "message"}}` 结构化回给模型，不抛异常。码与上下限只在 `python/app/tools/sleep_constants.py` 定义（最短 10 秒、最长 3600 秒、每个对话最多 3 个），由 `python/app/tools/test_sleep_tool.py` 覆盖。成功回执是 `{"ok": true, "status": "running", "background": true, "worker_id", "seconds", "reason", "wake_at", "wake_at_ms", "note"}`。

| code | 给模型 | 说明 |
| --- | --- | --- |
| `reason_required` | 是 | `reason` 去空白后为空。原因会原样带回唤醒正文，必须写清到点后做什么。 |
| `sleep_too_short` | 是 | `seconds` < 10。更短的等待不需要挂到后台。 |
| `sleep_too_long` | 是 | `seconds` > 3600。message 提示「超过 60 分钟请分段，到点后再挂一次」。 |
| `background_unavailable` | 是 | 当前会话没有唤醒回路（无人值守、远程渠道等，判定复用 `delegate_background_launch.background_allowed`），到点没人接收，不登记。 |
| `background_limit` | 是 | 本对话已有 3 个 sleep 在计时；等其中一个到点后再挂。 |

用户点 ✕、对话被删除都不是错误：登记撤回（`delegate_background.withdraw`），到点不送达。登记只在 sidecar 内存里，应用重启后挂起的 sleep 会丢失，不报错。

### 9.12 对话定时（thread_schedule，宿主 + sidecar）

常量真相源是 `src-tauri/src/task_sched/thread/codes.rs`，sidecar `schedule_constants.py`（S1）镜像同值；数值上下限在 `task_sched/thread/constants.rs`。`/secure/schedule/preview|create|list|delete` 的业务拒绝以 HTTP 200 + `{"ok": false, "error": {"code", "message", "retryable"}}` 返回，sidecar 原样回给模型；Tauri 命令 `thread_schedule_*` 以 `SerializableError` 返回同一组码。只有 `SCHEDULE_STORE_FAILED` 可重试。

| code | 给模型 | 说明 |
| --- | --- | --- |
| `SCHEDULE_RULE_INVALID` | 是 | `when` 不是 `in_minutes / at / every_minutes / hourly / daily / weekly / monthly / yearly` 之一，或字段非法：时刻不是 `HH:MM`、星期不在 `mon..sun`、日期不存在、`hourly.every_hours` 不在 1～23、时区名不是 IANA 名。 |
| `SCHEDULE_IN_PAST` | 是 | 单次任务的时刻不晚于现在。 |
| `SCHEDULE_TOO_FAR` | 是 | 单次任务晚于「登记时本地日期 + `THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS`（15）年」的同一墙钟时刻；恰好 15 年可以，多一分钟就拒。 |
| `SCHEDULE_INTERVAL_TOO_SHORT` | 是 | 重复间隔小于 `THREAD_SCHEDULE_MIN_INTERVAL_MINUTES`（1 分钟）。间隔小于 `THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES`（15）只在预览 / Dto 上带 `high_frequency = true`，不是错误。 |
| `SCHEDULE_LIMIT_THREAD` | 是 | 本对话活跃定时项已有 `THREAD_SCHEDULE_MAX_PER_THREAD`（10）个。 |
| `SCHEDULE_LIMIT_USER` | 是 | 当前账号活跃定时项已有 `THREAD_SCHEDULE_MAX_PER_USER`（50）个。 |
| `SCHEDULE_NOT_FOUND` | 是 | 定时项 / 运行记录不存在（`thread_schedule_set_paused` 对已取消的项也返回它）；删除别的对话名下的项也返回它，不暴露存在性。 |
| `SCHEDULE_DECLINED` | 是 | 用户在确认卡上拒绝登记（sidecar 产生，宿主只登记同值）。 |
| `SCHEDULE_UNATTENDED_FORBIDDEN` | 是 | 无人值守轮（含定时任务自己发起的轮次）里调用 `schedule_create`；sidecar 先拦，宿主 `unattended = true` 时再拦一次。 |
| `SCHEDULE_ARGUMENT_INVALID` | 是 | 标题为空或超过 `THREAD_SCHEDULE_TITLE_MAX_CHARS`（40）、prompt 为空或超过 `THREAD_SCHEDULE_PROMPT_MAX_CHARS`（2000）、`target` / `permission_profile` / `scope` 取值不在词表内。 |
| `SCHEDULE_STORE_FAILED` | 是（可重试） | 读写 user.db 失败；message 只带脱敏后的 SQLite 错误类别。 |
| `SCHEDULE_SCOPE_DENIED` | 否 | `/secure/schedule/*` 的 sidecar token 不匹配，HTTP 401。 |

运行记录（`thread_schedule_run.error_code`，前端 `thread_schedule_settle` 写入或宿主自己写）：

| code | 说明 |
| --- | --- |
| `THREAD_SCHEDULE_RUN_TIMEOUT` | 单次运行超过 `THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES`（30），前端中止后 settle 为 `failed`。 |
| `THREAD_SCHEDULE_RUN_INTERRUPTED` | 应用退出时运行仍在 `claimed` / `running`（下次启动记 `failed`），或认领租约（`THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES` + `THREAD_SCHEDULE_CLAIM_LEASE_GRACE_MINUTES`，35 分钟）过期仍未结算（tick 记 `failed`）；都不重跑。 |
| `THREAD_SCHEDULE_TARGET_MISSING` | 投递目标对话已不存在（原对话被删，或 `new_thread` 没建成）。 |
| `UNATTENDED_HARD_EXCEPTION_BLOCKED` | 无人值守轮里被拦下的硬例外（sidecar 工具结果返回，附 kind）；运行记 `needs_attention`。宿主只登记同值，sidecar 侧常量由 S2 落地。 |

投递与结算的调用错误（`agent_send_message` / `thread_schedule_settle` 以 `SerializableError` 返回，不可重试，不写进运行记录）：

| code | 说明 |
| --- | --- |
| `THREAD_SCHEDULE_RUN_NOT_CLAIMED` | 调用方没有持有这条运行的认领：`agent_send_message` 带 `schedule_run_id` 时运行不在 `claimed`、租约不归本进程或 `thread_id` 不是认领时定下的 `exec_thread_id`；`thread_schedule_settle` 时运行还在 `queued`（认领已被回收），或 `released` 时认领不归本进程。前端丢掉本地认领，不再结算。 |
| `THREAD_SCHEDULE_RUN_TRANSITION_INVALID` | 结局与当前状态不相容，见下表；运行记录不改。 |

`agent_send_message` 的定时轮还要求 `system_origin = scheduled_task` 与非空 `schedule_run_id` 成对出现、`unattended = true`，不满足报 `VALIDATION_FAILED`；核对通过后宿主把本轮的权限档改成定时项登记的 `permission_profile`。

`thread_schedule_settle` 的合法转移（真相源 `task_sched/thread/settle.rs`）：

| 当前状态 | 允许的 `outcome` | 其余 |
| --- | --- | --- |
| `claimed`（认领了、这一轮还没发出） | `failed` / `cancelled` / `released`（放回 `queued`，清租约，`exec_thread_id` 保留） | `THREAD_SCHEDULE_RUN_TRANSITION_INVALID` |
| `running`（`agent_send_message` 单飞登记成功后由宿主转入） | `succeeded` / `needs_attention` / `failed` / `cancelled` | `THREAD_SCHEDULE_RUN_TRANSITION_INVALID` |
| `queued` | `released` 为空操作 | `THREAD_SCHEDULE_RUN_NOT_CLAIMED` |
| 终态 / 不存在 | 全部为空操作（幂等） | — |

入参：`failed` 必须带非空 `error_code`，`needs_attention` 必须带非空 `attention_reason`，否则 `SCHEDULE_ARGUMENT_INVALID`。`running` 报 `succeeded`、但执行对话这一轮在开跑后以 `user_stop` / `user_insert` 中断收尾的，宿主改记 `cancelled`（不计未读）。

sidecar 侧（S1，`python/app/tools/schedule_constants.py` 镜像上面 17 个码，`UNATTENDED_HARD_EXCEPTION_BLOCKED` 由 S2 定义在 `unattended_policy`；锁值测试 `test_schedule_constants_parity.py` 逐项读 `codes.rs` 对拍）。三个工具与确认门都以 `{"ok": false, "error": {"code", "message"}}` JSON 回给模型，另有一个 sidecar 自有码：

| code | 给模型 | 说明 |
| --- | --- | --- |
| `SCHEDULE_GATEWAY_FAILED` | 是 | 只在 sidecar：Security Gateway 不可达、`RustSecurityProxy` 缺 `schedule_*` 方法，或宿主回了不是 `{ok: bool, ...}` 的响应。宿主没有这个码。 |

sidecar 复用的宿主码：`SCHEDULE_DECLINED`（确认卡被拒绝 / 未作答，或工具执行时没有与本次参数指纹一致的批准证明）、`SCHEDULE_UNATTENDED_FORBIDDEN`（确认门与工具本体各拦一次）、`SCHEDULE_ARGUMENT_INVALID` / `SCHEDULE_RULE_INVALID`（出卡前的本地校验，口径同宿主；卡上回传的去处 / 权限档不在词表内也回 `SCHEDULE_ARGUMENT_INVALID`）、`THREAD_SCHEDULE_TARGET_MISSING`（当前轮拿不到对话 id）。宿主 scope 未下发时回通用的 `SCOPE_NOT_PUSHED`，不发请求。

## 10. Git 写链（git_ops）

常量定义在 `src-tauri/src/git_ops/codes.rs`，前端镜像在 `src/platform/gitErrorCodes.ts`（由 `errorCodes.ts` 展开进 `ERROR_CODE`），文案键为 `workspace:gitActions.error.<code>`。全部经 Tauri command 的 `SerializableError` 返回，tier 均为 warn；`message` 只带宿主脱敏后的 git 输出，不含凭据。设计见 `docs/ability/Git状态栏分支切换与提交推送方案.md` §7、§4.7。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `GIT_OPS_INIT_FAILED` | 否 | `git init` 失败。 |
| `GIT_OPS_EXISTING_REPO_UNREADABLE` | 否 | 目录已有 `.git` 但读不出状态。 |
| `GIT_OPS_CONFIG_FAILED` | 否 | 读取或写入提交身份（`user.name / user.email`，全局或仓库级）失败。 |
| `GIT_OPS_IDENTITY_MISSING` | 否 | 启用版本管理时没有可用的提交身份，或用户填写的姓名 / 邮箱无效。在 `git init` 之前返回，不创建 `.git`；前端弹出 §4.6 身份引导后带 `identity` 重发。 |
| `GIT_OPS_ADD_FAILED` | 否 | `git add` 失败。 |
| `GIT_OPS_COMMIT_FAILED` | 否 | 提交失败（含首提）。 |
| `GIT_OPS_TIMEOUT` | 是 | git 子进程超时被终止。 |
| `GIT_OPS_GIT_NOT_FOUND` | 否 | 找不到 git 可执行文件。 |
| `GIT_OPS_NOT_A_REPO` | 否 | 目标目录不是 git 仓库。 |
| `GIT_OPS_BUSY` | 是 | 同一仓库已有写操作在执行（`repo_lock`，不排队，直接返回）。 |
| `GIT_OPS_INVALID_REF` | 否 | 分支名不合法（`check-ref-format` 不通过），或引用不存在。 |
| `GIT_OPS_BRANCH_IN_USE` | 否 | 目标分支已被另一个工作树检出；前端提示改用该工作树。 |
| `GIT_OPS_SWITCH_BLOCKED` | 否 | 带着改动切换时与目标分支冲突，git 拒绝切换；工作区未被改动。 |
| `GIT_OPS_SWITCH_FAILED` | 否 | 其余切换失败。 |
| `GIT_OPS_STASH_FAILED` | 否 | 自动暂存或恢复暂存失败。 |
| `GIT_OPS_BRANCHES_FAILED` | 否 | 列分支失败。 |
| `GIT_OPS_NO_UPSTREAM` | 否 | 当前分支没有上游，不能 pull。 |
| `GIT_OPS_PULL_NOT_FF` | 否 | 本地与上游已分叉，只快进的 pull 被拒；前端询问是否改为 merge。 |
| `GIT_OPS_PULL_BLOCKED` | 否 | 本地未提交改动会被 pull 覆盖。 |
| `GIT_OPS_SYNC_FAILED` | 否 | 其余 fetch / pull 失败。 |
| `GIT_OPS_AUTH_FAILED` | 否 | 远程认证失败。宿主以非交互方式运行 git（`GIT_TERMINAL_PROMPT=0` 等），不会弹出凭据输入。 |
| `GIT_OPS_HOST_KEY_UNKNOWN` | 否 | SSH 主机密钥未知或校验失败。 |
| `GIT_OPS_NETWORK` | 是 | 网络不可达、DNS 或连接中断。 |
| `GIT_OPS_WORKSPACE_ACTIVE` | 否 | 目录里有对话或子代理正在运行，且调用没有带 `confirmed = true`。前端先查 `git_workspace_activity` 列出占用方，用户确认后带 `confirmed = true` 重发。这是确认门禁，不是禁止。 |
| `GIT_OPS_WORKTREE_DIRTY` | 否 | 分支工作树里还有未提交改动，拒绝关闭；宿主不会替用户自动提交。 |
| `GIT_OPS_WORKTREE_NOT_FOUND` | 否 | 分支工作树记录不存在，或已不属于该项目。 |
| `GIT_OPS_WORKTREE_FAILED` | 否 | 分支工作树的创建、移除或登记失败。 |
| `GIT_OPS_CANCELLED` | 否 | 用户经 `git_cancel` 取消了正在执行的操作（提交 / 推送 / 合并）。 |
| `GIT_OPS_NOTHING_TO_COMMIT` | 否 | 没有可提交的改动（勾选为空，或勾选的文件没有变化）。 |
| `GIT_OPS_HOOK_FAILED` | 否 | pre-commit / commit-msg 等钩子拒绝了提交；`message` 带脱敏后的钩子输出末尾。前端提供「让 Agent 处理」。 |
| `GIT_OPS_HOOK_COMMAND_MISSING` | 否 | 钩子依赖的命令（`node` / `python` 等）不在 PATH：环境问题，不是代码问题。 |
| `GIT_OPS_BEHIND_UPSTREAM` | 否 | 推送前 fetch 发现本地落后上游：先拉取再推送。 |
| `GIT_OPS_PUSH_REJECTED` | 否 | 远端拒绝推送（non-fast-forward 等）。 |
| `GIT_OPS_PROTECTED_BRANCH` | 否 | 推送到受保护分支被平台拒绝；前端按推送被拒场景提供「让 Agent 处理」。 |
| `GIT_OPS_PUSH_FAILED` | 否 | 其余推送失败。 |
| `GIT_OPS_DIRTY_TREE` | 否 | 合并前工作区不干净；前端询问是否先自动暂存。 |
| `GIT_OPS_OPERATION_IN_PROGRESS` | 否 | 合并中 / 有冲突 / 外部 rebase 等进行中时执行了被禁止的操作。 |
| `GIT_OPS_MERGE_FAILED` | 否 | 合并、中止合并、标记已解决的其他失败。 |
| `GIT_OPS_INVALID_URL` | 否 | 远端或推送地址非法（无法识别协议，或内嵌了密码）。 |
| `GIT_OPS_REMOTE_FAILED` | 否 | 远端 / 推送地址配置失败。 |
| `GIT_OPS_SUGGEST_FAILED` | 否 | AI 起草提交信息或合并请求描述失败（sidecar / 模型不可用）；不影响手动填写。 |

`git_status` 域（文件树 diff 徽标）的错误码定义在 `src-tauri/src/git_status/codes.rs`，前端镜像同在 `gitErrorCodes.ts`；`git_ops` 与 `forge_*` 命令的路径校验也复用这几个码。git 不存在 / 非仓库是正常业务态（`is_repo = false`），不在此列。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `GIT_STATUS_INVALID_ROOT` | 否 | 入参 `root` 不存在或无法规范化。 |
| `GIT_STATUS_PATH_NOT_ALLOWED` | 否 | `root` 不在允许的工作区 / projects_home 边界内（越权）。 |
| `GIT_STATUS_REPO_ROOT_MISMATCH` | 否 | 请求根解析到成员外层仓库，或成员根自身没有独立 `.git`。 |
| `GIT_STATUS_EXEC_FAILED` | 否 | git 子进程执行异常（无法启动 / 非预期的非零退出）。 |
| `GIT_STATUS_TIMEOUT` | 是 | git 子进程超时。 |

`git_status` 命令经单飞 + 短 TTL 缓存与加载并发上限（`git_status/status_cache.rs`）：上限只排队、不拒绝，排队时间不计入单个 git 子进程的 5s 超时，因此**不新增错误码**，也不会因排队返回 `GIT_STATUS_TIMEOUT`。失败结果不缓存。

Security Gateway 白名单短读路由（`config/scope`、`path/classify`、`cache-boundary/read`、`context-cycle/read`、`project-instructions/read`）超出各自的路由超时时返回 HTTP 504，统一错误体 `{"success":false,"error":{"type":"SandboxTimeout",...}}`，沿用已有的 `SandboxTimeout`，**不新增错误码**；`/secure/search` 的排队时间计入原 20s 总超时，超时同样是 504 `SandboxTimeout`。路由与超时对照见 `docs/security-gateway.md` §2.9。

## 11. 代码托管平台（forge）

常量定义在 `src-tauri/src/forge/codes.rs`，前端镜像在 `src/platform/forgeErrorCodes.ts`（由 `errorCodes.ts` 展开进 `ERROR_CODE`）。覆盖平台账号、创建仓库、合并请求与 CI 状态命令（`forge_*`），全部经 `SerializableError` 返回，tier 均为 warn。令牌只存 OS Keyring，`message` 不含令牌与 Authorization 头。路径越权与非法路径复用 `GIT_STATUS_*`。前端文案键为 `workspace:gitActions.error.<code>`。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `FORGE_ACCOUNT_REQUIRED` | 否 | 当前仓库远端主机没有已连接的账号（或指定账号不存在 / 令牌缺失）；前端提示去设置页连接平台账号；没有对应主机账号时前端不发起 MR / CI 查询。Q334：`skill_thirdparty_install` 没有 github.com 账号、匿名拉取仓库被拒（401 / 403 / 404 / 429）时也返回本码，能力中心第三方库提示去「代码托管账号」连接或导入（文案 `skills:thirdparty.forge.accountRequired`）；该命令不读 `GH_TOKEN` / `GITHUB_TOKEN`、不调 `gh`。 |
| `FORGE_TOKEN_INVALID` | 否 | 令牌无效或已失效（平台返回 401，或添加账号时校验未通过）。Q334：`skill_thirdparty_install` 用代码托管账号令牌拉取仓库被拒（401）时也返回本码（文案 `skills:thirdparty.forge.tokenInvalid`）。 |
| `FORGE_SCOPE_MISSING` | 否 | 令牌权限不足（平台返回 403 且不是限流）。 |
| `FORGE_NOT_SUPPORTED` | 否 | 平台或功能暂不支持（OAuth 未开放、平台不在首批范围）。 |
| `FORGE_INSECURE_HOST` | 否 | `http://` 主机未经用户确认，或地址协议不受支持。 |
| `FORGE_RATE_LIMITED` | 是 | 平台限流；宿主对幂等请求按退避重试后仍被限流。 |
| `FORGE_REPO_EXISTS` | 否 | 同名仓库已存在：可改名或选择使用已有仓库。 |
| `FORGE_API_FAILED` | 否 | 平台接口返回非预期结果（含仓库不存在、响应无法解析）。 |
| `FORGE_NETWORK` | 是 | 网络不可达、超时或连接中断。 |
| `FORGE_STORE_FAILED` | 否 | Keyring 或账号索引文件读写失败。 |
| `FORGE_INVALID_INPUT` | 否 | 入参不合法（主机、仓库名、命名空间、分支名、提交号）。 |
| `FORGE_GH_NOT_INSTALLED` | 否 | Q333「从 GitHub CLI 导入」（`forge_gh_import`，Q-150 起带 `host`，不限 github.com）：本机找不到 `gh`。前端提示改用别的登录办法。 |
| `FORGE_GH_NOT_LOGGED_IN` | 否 | `gh auth token --hostname <主机> --no-refresh` 报未登录（或输出为空）：提示先 `gh auth login --hostname <主机>`。`message` 里写的是实际问的那台主机。 |
| `FORGE_GH_FAILED` | 超时时是 | `gh` 超时（10 秒，结束子进程，可重试）、版本过旧或异常退出。`message` 不含 gh 的 stderr 原文。 |
| `FORGE_GH_TOKEN_EXPIRING` | 否 | gh 返回会被它自己定期轮换的短期令牌（stderr 提示会过期，或 `ghu_` 前缀）：导入的副本很快失效，不导入（「跟随 GitHub CLI 登录」也不收）；前端当场给退路：github.com 改用设备码登录，其他主机改为粘贴个人令牌（Q-151）。 |
| `FORGE_GLAB_NOT_INSTALLED` | 否 | Q-150「从 GitLab CLI 导入」（`forge_glab_import`）：本机找不到 `glab`。前端提示改为粘贴个人令牌。 |
| `FORGE_GLAB_NOT_LOGGED_IN` | 否 | `glab config get token --host <主机>` 没有输出（glab 没有登录这台服务器）：提示先 `glab auth login --hostname <主机>`。 |
| `FORGE_GLAB_FAILED` | 超时时是 | `glab` 超时（10 秒，结束子进程，可重试）、版本过旧或异常退出。`message` 不含 glab 的 stderr 原文。 |
| `FORGE_GLAB_TOKEN_EXPIRING` | 否 | `glab config get is_oauth2 --host <主机>` 为 `true`：glab 是用浏览器（OAuth）登录的，令牌由它定期更换，副本很快失效。不读它的令牌、不导入；前端当场引导改为粘贴个人令牌（Q-151）。 |
| `FORGE_OAUTH_EXPIRED` | 否 | Q335 GitHub 设备码登录（`forge_oauth_poll`）：平台回 `expired_token`，或超过设备码有效期仍未授权。前端提示重新开始。 |
| `FORGE_OAUTH_DENIED` | 否 | 用户在 GitHub 授权页上拒绝（`access_denied`）。 |
| `FORGE_OAUTH_FLOW_NOT_FOUND` | 否 | 找不到这次登录：已 `forge_oauth_cancel`、被同一用户作用域的新登录替换、结果已取走，或切换了 StablEdge 账号。 |
| `FORGE_REAUTH_REQUIRED` | 否 | 账号的登录已失效、宿主自己续不上，两种来源。① 设备码令牌已过期且刷新失败（`bad_refresh_token` / `invalid_grant` / 刷新令牌过期）。② Q-150「跟随 GitHub CLI 登录」的账号（`origin = gh_reference`）使用前向 gh 核对时，gh 明确说没有登录这台服务器、换成了短期令牌、换成了别的账号，或平台不认 gh 的新令牌（gh 跑不起来或平台连不上时不报错，沿用缓存的令牌；gh 连续 3 次或超过 24 小时都跑不起来时，账号列表里该账号带 `cliCheckIssue`（`not_installed` / `timeout` / `failed`），账号卡和总览提示「无法核对 GitHub CLI 的登录状态」，Q-165，不是错误码）。两种都是：宿主删除该账号的 Keyring 槽位、账号索引标记 `reauthRequired`，提示重新连接。刷新时的网络错误报 `FORGE_NETWORK`（可重试，不动存储）。设备码对 GitLab、GitHub Enterprise Server 或平台关闭设备码时返回 `FORGE_NOT_SUPPORTED`。 |

### 11.1 CI/CD（cicd）

常量定义在 `src-tauri/src/cicd/codes.rs`，前端镜像在 `src/platform/cicdErrorCodes.ts`（由 `errorCodes.ts` 展开进 `ERROR_CODE`）。覆盖 `cicd_*` 命令（项目对齐、任务列表、运行、日志、手动运行、运行操作、产物下载、CI/CD 对话绑定），全部经 `SerializableError` 返回，tier 均为 warn。账号 / 令牌 / 限流 / 网络 / 入参类错误沿用上表的 `FORGE_*`，路径越权复用 `GIT_STATUS_*`。`message` 不含令牌，日志片段已脱敏。前端文案键为 `workspace:cicd.error.<code>`。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `CICD_NOT_AVAILABLE` | 否 | 当前项目没有可识别的远端，或远端平台不提供 CI 接口（如 Gitee）；前端隐藏运行入口。 |
| `CICD_ACCOUNT_CHOICE_REQUIRED` | 否 | 同一远端主机有多个账号，需要先为项目选一个；选过后按项目记住（`<user_root>/cicd/bindings.json`）。 |
| `CICD_READ_ONLY` | 否 | 令牌只有只读权限（GitHub 缺 `repo` / `workflow`，GitLab 缺 `api`），只能查看，不能运行 / 取消 / 重跑。 |
| `CICD_NOT_FOUND` | 否 | 运行、任务、workflow 或产物不存在（含已过期的产物）。 |
| `CICD_PRECHECK_FAILED` | 否 | 运行前检查未通过（如分支未发布、游离 HEAD），或有警告项尚未确认（`acknowledged=false`）。 |
| `CICD_NOT_DISPATCHABLE` | 否 | 该任务没有声明手动触发（GitHub 缺 `workflow_dispatch`）。 |
| `CICD_INPUTS_REJECTED` | 否 | 平台拒绝了触发参数（如 GitLab 限制了谁可以传变量、inputs 不合法）。 |
| `CICD_DOWNLOAD_FAILED` | 否 | 产物超过体积上限（4 GB）、下载中断、解压或写入失败；宿主不自动重试，用户可手动重新下载。网络中断本身报 `FORGE_NETWORK`（可重试）。 |
| `CICD_STORE_FAILED` | 否 | 项目绑定 / 跟踪记录 / CI/CD 对话绑定读写失败。 |
| `CICD_AGENT_LIMIT_REACHED` | 否 | Agent 工具 `cicd` 在一个对话里的写操作（运行 / 重跑 / 取消 / 下载，失败的不计）已达 `AGENT_RUN_LIMIT_PER_THREAD`（10 次，应用重启清零）；只经 `/secure/cicd` 以 `"<code>: <message>"` 文本返回给 Agent，界面命令不会返回它。 |
| `CICD_THREAD_NOT_FOUND` | 否 | `cicd_conversation_bind`：对话不存在（尚未落库或已删除）。前端删除刚建的空对话并提示。 |
| `CICD_THREAD_NOT_LOCAL` | 否 | `cicd_conversation_bind`：对话不属于本地项目（全局对话、SSH 项目、联调组，或所属项目已删除）。 |
| `CICD_REPO_OUTSIDE_PROJECT` | 否 | `cicd_conversation_bind`：仓库目录不存在，或不在对话所属项目根之内。 |
| `CICD_NOT_A_REPO` | 否 | `cicd_conversation_bind`：目录本身没有 `.git`（不向上查找父级仓库）。 |
| `CICD_ALREADY_BOUND` | 否 | `cicd_conversation_bind`：对话已绑定仓库；CI/CD 对话不可改绑（方案 §13.1）。 |
| `CICD_CONTEXT_TIMEOUT` | 是 | CI/CD 对话每轮上下文（方案 §13.2）取数超过 `CONTEXT_TIMEOUT`（4 秒）；只写进下发给 sidecar 的 `cicd.facts.error`，不阻塞发送，下一轮重取；界面命令不会返回它。 |
| `CICD_TOKEN_GRANT_REQUIRED` | 否 | 对话第一次向终端命令注入 `GH_TOKEN` / `GITLAB_TOKEN`（方案 §13.3），还没经用户确认；宿主先确认每个令牌都有可用账号（没有时返回 `FORGE_ACCOUNT_REQUIRED` 并提示去「设置 › 远程」连接，不进入授权），有账号才返回本码；`/secure/shell/execute` 返回给 sidecar，terminal 工具弹授权卡，用户确认后经 `secret_env_token_grant` 记录（CI/CD 对话写进绑定 `tokenGrant`，其余对话记在内存）再重试一次。 |
| `CICD_TOKEN_ENV_READONLY` | 否 | `secret_env_reveal` 查看 `GH_TOKEN` / `GITLAB_TOKEN`：值在代码托管账号里，不可查看；替换或删除照常可用。 |

### 11.2 客户端与 UB 双向同步（sync）

常量定义在 `src-tauri/src/sync/error.rs::codes`，覆盖 `sync_*` 与 `notifications_*` 命令，经 `SerializableError` 返回，tier 均为 warn。可重试只看瞬时错误：传输失败，或 UB 返回 5xx / 408 / 425 / 429（`status_retryable`）；调度器按 `sync/constants.rs::RETRY_BACKOFF_MS`（2s / 10s / 30s / 120s）退避，用完即放弃，等下一个版本号提示或对账。`skill_catalog` 域复用旧 `/skills/sync` 链路，其 `ENTERPRISE_SKILL_*` 错误原样透传（`SyncError::Upstream`，可重试性沿用原码）。`message` 不含 token 与 Authorization 头。前端文案键为 `announcements:notifications.error`（通知面板统一一条提示）。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `SYNC_DOMAIN_UNKNOWN` | 否 | `sync_pull_now` 等收到未知域名；已知域见 `sync/constants.rs::KNOWN_DOMAINS`。 |
| `SYNC_REQUEST_INVALID` | 否 | 入参不合法：`notifications_mark` 的 `op` 不是 `read` / `dismiss`。（id 去空白后为空时直接返回当前快照；超过 `PUSH_MAX` 500 条时按批推送，不报错；未登录 / 会话不可用沿用 `ENTERPRISE_SKILL_*`。） |
| `SYNC_UB_UNAVAILABLE` | 是 | 连不上 UB：网络错误、超时、连接中断。 |
| `SYNC_UB_REJECTED` | 视状态 | UB 返回非 2xx 或信封 `success=false`；5xx / 408 / 425 / 429 可重试，其余（含 401 / 403）不重试。统一入口 `POST /api/v1/sync` 返回 404 / 405 时调度器视为「UB 尚未部署统一入口」，对账回退为直接拉 `skill_catalog`，通知域标记不可用。通知 `op=push` 整批失败（UB 400 + 业务码 5913）也以本码返回、不重试；逐项结果里 read / dismiss 的 `updated=false` 视为已是目标状态（不算失败），act 单项失败只记日志、不影响其他项。 |
| `SYNC_UB_CONTRACT_INVALID` | 否 | UB 响应无法解析或缺少必需字段（`revision`、`items` 等）。 |

#### 11.2.1 推送通道（sync push，只写日志）

常量定义在 `src-tauri/src/sync/push/codes.rs`，订阅 UB `GET /api/v1/sync/stream`（SSE）。这些码**只出现在宿主日志**，不经 IPC 返回前端；推送通道断开不影响同步本身（30 分钟对账兜底）。日志不含 token、Authorization 头。重连节奏见 `sync/push/constants.rs` / `sync/push/backoff.rs`（维护者 11-05 定稿）：base 按 1s → 2s → 4s → 8s → 8s… 翻倍、上限 `BACKOFF_MAX_MS`（8s，只管普通断线；replaced / 入口未部署走独立慢档 `BACKOFF_CAPPED_MS` 60s，见下表）；从第一次重试起每次等待在 `[BACKOFF_JITTER_FLOOR_PERCENT% × base, base]`（即 `[0.5×base, base]`）内均匀取值（equal jitter）；收到 hello 或立即重连后清零。服务端 `retry:` 不再参与计算，只记 DEBUG `sync push server retry ignored`。断线后「重连 → hello → 拉到变更」最坏约 `BACKOFF_MAX_MS + HINT_DEBOUNCE_MS + PUSH_JITTER_MAX_MS` = 11.5s（测试锁定 ≤ 8000+3500 ms）。开关：`SYNC_PUSH_ENABLED` 常量或环境变量 `STABLEDGE_DISABLE_SYNC_PUSH=1`，任一关闭即不连接。

| code | 自动重连 | 说明 |
| --- | --- | --- |
| `SYNC_PUSH_UNAVAILABLE` | 是（退避） | 建流失败（网络、超时、非 2xx 且非鉴权 / 未部署类状态），或读流中断。 |
| `SYNC_PUSH_AUTH_REJECTED` | 是（刷新后立即） | 建流返回 401 / 403，或收到 `bye` 且 `reason=token_expired`：先刷新令牌再立即重连一次；刷新后仍被拒则进入退避。 |
| `SYNC_PUSH_REFRESH_FAILED` | 是（退避） | 令牌刷新失败或刷新后令牌未变。未登录 / 不是企业身份 / 会话失效时循环直接退出，不再连接。 |
| `SYNC_PUSH_STREAM_CLOSED` | 是（退避） | 读流时服务端正常关流（没发 `bye` 直接 FIN / EOF，例如停服；收到 `bye` 时会话已按 bye 结束，不会走到这里）；INFO `sync push stream closed by server`（带 `epoch`），用于在停服时直接看到断开时刻，按普通断线退避。 |
| `SYNC_PUSH_HEARTBEAT_TIMEOUT` | 是（退避） | 连续 `3 × heartbeat_sec`（hello 未给时取 15s，即 45s）没收到任何字节，判定断线。 |
| `SYNC_PUSH_CONTRACT_INVALID` | 视情况 | 单条事件 data 不是约定 JSON 时忽略该事件、不断线；单行 / 单事件超出上限时断开并退避。 |
| `SYNC_PUSH_REPLACED` | 否（退出，用户在场时重建） | `bye replaced`：同一用户连接过多（UB 每用户最多 3 条）被服务端踢掉最老一条。**0.4.6-2 起不再定时重连**（原来按慢档 30～60s 重连，多台设备会整天轮流互踢）：循环以 `exit=replaced`（`EXIT_REPLACED`）退出，链路保持 `Unavailable`，调度器自动退回短间隔轮询；看护对同一绑定只在用户在场的触发（`PRESENCE_TRIGGERS`：窗口回前台 `window_focus`、用户发起新一轮 `user_turn`、终端握手 `tui_hello`）且距被挤下线满 `REPLACED_RECONNECT_MIN_INTERVAL_MS`（10 分钟）时重建；其它触发跳过 `reason=replaced`（`SKIP_REPLACED`），在场但未满间隔跳过 `reason=replaced_cooldown`（`SKIP_REPLACED_COOLDOWN`）。网络恢复、拉取成功、本地写入都不重连；换作用域 / 企业照常重建。`user_turn` 只算用户亲自发的轮（非系统唤醒 / 定时 / 无人值守 / 续跑 / 只压缩），手机中继发来的也算（用户确实在场）；发轮与终端握手触发节流 10s。 |
| `SYNC_PUSH_ENDPOINT_MISSING` | 是（上限间隔） | 建流返回 404 / 405：UB 尚未部署推送入口，按慢档 `BACKOFF_CAPPED_MS`（60s，同样带 equal jitter，实际 30～60s）低频重试；之后一直停在慢档，直到下一次 hello 成功。慢档不接受「拉取成功」提前重连，网络恢复（`sync_reconnect`）可以打断。 |
| `SYNC_PUSH_TOKEN_REVOKED` | 否（停止） | Q278-7，`sync/push/revoked.rs`：收到 `bye` 且 `reason=token_revoked`（`BYE_TOKEN_REVOKED`，令牌被服务端拉黑；**UB 端实现尚未合入 domode，客户端按契约预先实现**）。记下被吊销的凭据，绝不再用它建连；每轮建连前先刷新一次：换到新令牌就用它建连；刷新 `Fatal` 或返回的仍是被吊销的令牌，或用新令牌建连又遇到 401 / 403（视为同一次吊销），循环以 `exit=token_revoked`（`EXIT_TOKEN_REVOKED`）退出，不进退避；看护对同一绑定（epoch + scope + 企业）不再重建（`ensure` 跳过 `reason=token_revoked`，`SKIP_TOKEN_REVOKED`），重新登录 / 换作用域 / 换企业后才重建。刷新临时失败（`Transient`）时记 `SYNC_PUSH_REFRESH_FAILED` 正常退避，下一轮仍先刷新。收到 hello 清除吊销标记。会话结束日志 `end=token_revoked`（`END_TOKEN_REVOKED`）。普通 401 与 `token_expired` 的规则不变。 |
| `SYNC_PUSH_PASSWORD_CHANGED` | 否（停止） | 内测问题 0077，`sync/push/password_changed.rs`：`bye` 为 `reason=token_revoked` 且 `revoke_reason` 精确等于 `password_changed`（`BYE_FIELD_REVOKE_REASON` / `REVOKE_REASON_PASSWORD_CHANGED`，用户在别处改密或被管理员重置密码）。与上一行不同，**不刷新、不重连**（refresh 必然返回 `4221`）：循环以 `exit=password_changed`（`EXIT_PASSWORD_CHANGED`）退出，会话结束日志 `end=password_changed`（`END_PASSWORD_CHANGED`）；调用 `on_session_invalidated` 把 broker 当前登录上下文标记为失效，并广播宿主事件 `auth_session_invalidated{reason:"password_changed"}`（`docs/events.md` §2.52，同一上下文只发一次）。看护对同一绑定同样不再重建（`LoopExit::blocks_rebuild`，跳过原因沿用 `SKIP_TOKEN_REVOKED`）。bye 日志的 `reason` 仍记 `token_revoked`。`revoke_reason` 缺失或取值未登记时按上一行旧逻辑处理。 |
| `SYNC_PUSH_PASSWORD_CHANGE_REQUIRED` | 否（挂起，标志清除后重建） | Q-91（§40），`sync/push/password_gate.rs`：建流返回 HTTP 403 且响应体是强制改密门禁（`code=4223` 或 `data.error=PASSWORD_CHANGE_REQUIRED`，`runtime.rs` 读 403 响应体按 `raw_body_requires_password_change` 判定；其余 403 仍按 `SYNC_PUSH_AUTH_REJECTED`）。会话仍然有效，**不刷新、不重连**：调用 `on_password_change_required` 把 broker 的「需要改密」标志置真（翻转时广播 `auth_password_change_required{source:"rejected"}`），循环以 `exit=password_change_required`（`EXIT_PASSWORD_CHANGE_REQUIRED`）退出，会话结束日志 `end=password_change_required`（`END_PASSWORD_CHANGE_REQUIRED`）。不阻止重建：标志被 `op=refresh` 响应清除时以 `trigger=password_change_cleared`（`TRIGGER_PASSWORD_CHANGE_CLEARED`）重新 `ensure`；标志仍在时新循环取企业租约即被 broker 以 `CREDENTIAL_PASSWORD_CHANGE_REQUIRED` 拒绝、立即退出，不发网络请求。 |

**`bye shutdown` 的服务端重连提示（Q278-6，`sync/push/bye.rs`，不新增日志码）**：只有 `reason=shutdown` 认 `retry_after_ms` / `jitter_ms`（字段名常量 `BYE_FIELD_RETRY_AFTER_MS` / `BYE_FIELD_JITTER_MS`）。带了有效值时，本次等待 = `retry_after_ms + uniform[0, jitter_ms]`，夹在 `[BYE_RETRY_MIN_MS, BYE_RETRY_MAX_MS]`（1s～300s），**只对这一次生效**：不推进普通退避计数、不进出慢档，等待期间不接受「拉取成功」提前重连（网络恢复仍可打断）；会话结束日志 `end=server_retry`（`END_SERVER_RETRY`），另打 INFO `sync push bye shutdown with server retry hint`（字段 `epoch` / `retry_after_ms` / `jitter_ms` / `delay_ms`）。字段缺失、类型不对（字符串 / 小数 / null）、负数都当作没带：`retry_after_ms` 无效时按普通断线退避，`jitter_ms` 无效时按 0。`replaced` / `token_expired` 等其它 reason 带了也忽略：`replaced` 照旧退出循环（见上表 `SYNC_PUSH_REPLACED`），`token_expired` 照旧刷新令牌。

**bye 单独记日志与结束标签细分（Q278 追加 A/B，`sync/push/bye.rs`、`sync/push/outcome.rs`，不新增日志码）**：每次收到 `bye` 都先打一行 INFO `sync push bye received`，字段 `epoch` / `reason` / `retry_after_ms` / `jitter_ms`（后两者只在带了有效值时为数字，否则为空）。`reason` 只记已登记的取值（`shutdown` / `replaced` / `token_expired` / `token_revoked`），其余一律记 `other`（`BYE_REASON_OTHER`），不回显服务端任意字符串；不带 token、用户标识。会话结束日志的 `end` 标签细分为：`bye_shutdown`（`END_BYE_SHUTDOWN`，shutdown 未带有效重连提示）、`bye_other`（`END_BYE_OTHER`，未登记的 reason）、`eof`（`END_EOF`，服务端没发 bye 直接关流，见上表 `SYNC_PUSH_STREAM_CLOSED`）；带提示的 shutdown 仍是 `server_retry`。三者之后都按普通断线退避，**只影响日志，不改行为**。`server_retry` 等待窗口内，「服务端可达 / 拉取成功」类 Probe 信号不打断等待；Restart（网络恢复、作用域变更）和停止（退出登录等）仍立即打断；窗口结束后以及没有 bye 的普通退避，Probe 行为不变。

**立即重连（Q257③，`sync/push/nudge.rs`，不新增日志码）**：两种原因可以让推送不等心跳超时 / 退避到期就重连，并把退避计数清零：

- 网络恢复（`sync_reconnect`，`reason=network_restored`）：循环不在跑时照旧 `ensure` 重建；循环在跑时（不论在线、建流中还是退避中）放弃当前连接立即重连。在线也重连，是因为「黑洞」场景下连接看似在线、实际已静默失效。日志：`sync reconnect: pull_now + push restart`（INFO）→ `sync push restart requested`（INFO）→ `sync push disconnected end=restarted`。
- 服务端可达（`reason=server_reachable`）：任一域拉取成功（`trigger=pull_ok`）或对账成功（`trigger=reconcile_ok`）时，只有推送**正处于普通退避等待**才触发；日志 `sync push reconnect triggered: server reachable while push backing off`（INFO）→ `sync push backoff interrupted, reconnecting now`（INFO，`skipped_ms` 为被跳过的退避）。推送在线、建流中、等 hello 时不触发，所以 hello → 拉取成功 → 重连 → hello 不会循环；`SYNC_PUSH_REPLACED` / `SYNC_PUSH_ENDPOINT_MISSING` 的上限退避不接受这一原因（服务端本来就能通，提前重连只会互踢或反复 404）。
- 防抖：同一原因 `NUDGE_MIN_INTERVAL_MS`（5 s）内只放行一次，两个原因各自计时；被判定为不需要重连的请求不占用窗口。

#### 11.2.2 审批就地处理（approval）

常量定义在 `src-tauri/src/sync/approval/codes.rs`，覆盖 `approval_decide`（UB `PATCH /api/v1/notifications/{id}` `{op:"act", action, reason?}` + `Idempotency-Key`）与 `approval_get`（UB `GET /api/v1/approvals/{uuid}?company_uuid=`），经 `SerializableError` 返回，tier 均为 warn。映射先看 UB 业务码、再看 HTTP 状态（`sync/approval/error.rs::api_code_name`）。企业会话打不开（个人上下文、未登录、租约失效）时原样透传 `ENTERPRISE_SKILL_*` / `CREDENTIAL_*`。前端文案键为 `announcements:messages.approval.error.*`（`src/features/messages/approval/approvalErrors.ts`）。重试复用同一个幂等键；新的一次点击换新键。

| code | 可重试 | UB 来源 | 说明 |
| --- | --- | --- | --- |
| `APPROVAL_FORBIDDEN` | 否 | 5901（404）、5903（403）、ABAC 403、其他 403 | 无权限：不是收件人、复判没有资格（含「不能审批自己提交的申请」，Q221 由 UB 判）。 |
| `APPROVAL_ALREADY_HANDLED` | 否 | 5904（结论不是 revoked）、4902 | 已被他人处理 / 已过期 / 已改派。宿主用 `data.details.notification` 就地刷新卡片并广播。 |
| `APPROVAL_REVOKED` | 否 | 5904 且 `resolution.result=revoked` | 已撤回（申请人撤回、单子删除、流程取消），同样刷新卡片。 |
| `APPROVAL_NOT_FOUND` | 否 | 4901、其他 404 | 审批不存在（详情接口）。 |
| `APPROVAL_UNSUPPORTED` | 否 | 5902 | 不是 A 类通知或动作未提供。 |
| `APPROVAL_REASON_REQUIRED` | 否 | 5905，或宿主本地校验 | 驳回或退回（`return`，Q-163）缺理由（宿主不发请求）。 |
| `APPROVAL_IN_PROGRESS` | 否 | 5906、5907 | 同键处理中 / 键与请求体不一致：提示「处理中，请稍候」，不自动换键重发。 |
| `APPROVAL_SEATS_INSUFFICIENT` | 否 | 5911 | 席位不足（入企审批）。 |
| `APPROVAL_DEPT_BUDGET_EXCEEDED` | 否 | 6108（HTTP 400） | 额度扩展终审通过时，申请后部门成员额度合计超过部门总额度（Q-164）。UB 整体回滚，通知仍待处理：审批人可以改为拒绝或退回，也可以调大部门总额度后用同一个幂等键重试。编排的 6106 是通用数据 / 状态校验失败（审批时只在申请数据缺失或损坏时出现），不论 message 都归 `APPROVAL_UB_REJECTED`。 |
| `APPROVAL_REAL_PERSON_REQUIRED` | 否 | 4501、4506 | 未完成实名认证。 |
| `APPROVAL_AUTH_EXPIRED` | 否 | HTTP 401 | 需要重新登录企业账号（不是无权限）。 |
| `APPROVAL_UNAVAILABLE` | 是 | 网络错误、5xx / 408 / 425 / 429 | 服务暂时不可用；重试复用同一个幂等键。 |
| `APPROVAL_REQUEST_INVALID` | 否 | 宿主本地 | id 非法、决定不是 approve / reject / return、幂等键为空或超过 64、理由超过 500 字。 |
| `APPROVAL_INTERNAL` | 否 | 5914（428）、响应不符合契约 | 内部错误（缺幂等键不应发生）。 |
| `APPROVAL_UB_REJECTED` | 否 | 其他非 2xx / `code != 0` | 兜底。 |

#### 11.2.3 派发白名单（dispatch_allowlist）

常量定义在 `src-tauri/src/sync/dispatch_prefs.rs::codes`，覆盖设置页命令 `dispatch_allowlist_set` / `dispatch_allowlist_remove`（`dispatch_allowlist_list` 只会报 11.2 的 `SYNC_*` 与 `ENTERPRISE_SKILL_*`），经 `SerializableError` 返回，tier warn。写操作走 UB REST 镜像 `/api/v1/task-dispatch/allowlist` 在线执行、不进离线队列：离线报 `SYNC_UB_UNAVAILABLE`（可重试），UB 其他拒绝（含形状错 400 + 5913）报 `SYNC_UB_REJECTED`；未登录 / 不在企业沿用 `ENTERPRISE_SKILL_*`；入参 `userUuid` 不是 32 位十六进制（可带连字符）报 `VALIDATION_FAILED`。名额上限不放进错误详情：前端从列表结果的 `maxActive` 取。`message` 不含 token。

| code | 可重试 | UB | 说明 |
| --- | --- | --- | --- |
| `DISPATCH_ALLOWLIST_EXPIRES_INVALID` | 否 | 422 + 5643 | 到期时间无效：宿主先校验 `expiresAt` 晚于当前时间（不满足不请求 UB），并换成带本机时区偏移的 ISO 8601 发出；UB 仍判为无效（缺偏移、格式、不晚于 UB 当前时刻）时同码。 |
| `DISPATCH_ALLOWLIST_SELF` | 否 | 422 + 5644 | 不能把自己加进名单。 |
| `DISPATCH_ALLOWLIST_NOT_MEMBER` | 否 | 422 + 5645 | 对方不是本企业在职成员。 |
| `DISPATCH_ALLOWLIST_FULL` | 否 | 409 + 5646 | 有效条目（未移出，含已到期）已达上限 `maxActive`；先移出再加。续期已在名单里的人不受此限。 |

#### 11.2.4 关键词命中提醒（content_audit，Q-314）

常量定义在 `src-tauri/src/sync/content_audit/codes.rs`，覆盖图形版命令 `notifications_context`（UB `PATCH /api/v1/notifications/{id}` `{op:"context"}`）与 `notifications_act`（同一接口 `{op:"act", action:"resolve"|"ignore", reason?}` + `Idempotency-Key`；宿主的 `note` 即 UB 的 `reason`），经 `SerializableError` 返回，tier warn。UB 契约 `content-audit.md`（UB 642db0e4）。只翻下表五类，其余失败照用 11.2.2 的 `APPROVAL_*`（同一条链路，如 `APPROVAL_UNAVAILABLE` 可重试、`APPROVAL_REQUEST_INVALID` 是本地校验：id 非法、动作不是 resolve / ignore、幂等键为空或超过 64、备注超过 500 字）。终端桥 `notifications.context` / `notifications.act` 前三类加 `TUI_BRIDGE_` 前缀（`tui_bridge/protocol_notify.rs::codes`，文案 `tui:bridge.notice.*`），后两类用同事协作的 `TUI_BRIDGE_COLLAB_NOT_ENTERPRISE` / `TUI_BRIDGE_COLLAB_RATE_LIMITED`。

| code | 桥码 | 可重试 | UB 来源 | 说明 |
| --- | --- | --- | --- | --- |
| `NOTICE_FORBIDDEN` | `TUI_BRIDGE_NOTICE_FORBIDDEN` | 否 | 5903、ABAC 403、其他 403 | 没有 `VIEW` / `UPDATE × content_audit` 权限，或员工部门不在本人管理范围内。 |
| `NOTICE_GONE` | `TUI_BRIDGE_NOTICE_GONE` | 否 | 5901、其他 404 | 不是收件人，或通知已清理。 |
| `NOTICE_CONFLICT` | `TUI_BRIDGE_NOTICE_CONFLICT` | 否 | 5904（409） | 已被他人处理：`details.resolution` 带结论 `{result, by_user_uuid?, by_name?, at?, reason?}`（桥上同时放在错误对象顶层 `resolution`）；宿主已就地刷新通知快照并广播。 |
| `COLLAB_NOT_ENTERPRISE` | `TUI_BRIDGE_COLLAB_NOT_ENTERPRISE` | 否 | 宿主本地（企业会话打不开） | 当前不是企业身份或企业上下文不全（与同事协作同名）。 |
| `COLLAB_RATE_LIMITED` | `TUI_BRIDGE_COLLAB_RATE_LIMITED` | 是 | HTTP 429 | 被 UB 限流（与同事协作同名）。可重试性同审批的 429，但宿主不自动重试，由用户稍后再点（复用同一个幂等键）。 |

### 安装器外壳（installer）

`installer/src/errors.rs` 的 `ErrorCode`（如 `dir_not_writable`、`kernel_aborted`、`restore_in_use`）只是外壳出错页与
`installer/ui/i18n.js` 中 `error.<code>` 的界面契约，不跨进程、不进 `codes.rs`，以 `errors.rs` 为准，此处不逐条登记。

## 12. 文件打开方式（open_with）

覆盖「用系统默认程序打开」类命令（`fs_open_path` / `agent_output_open` / `office_open_external`），经 `SerializableError` 返回，tier 均为 warn。常量定义在 `src-tauri/src/security/exec_guard.rs`，前端镜像在 `src/platform/errorCodes.ts`，文案键为 `common:openWith.error.<code>`。设计见 `docs/mode/默认打开方式设置方案.md` §3.4。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `FS_OPEN_EXECUTABLE_BLOCKED` | 否 | 目标是可执行文件、脚本或快捷方式（exe / msi / bat / cmd / ps1 / vbs / js / py / lnk / url / app 等，清单见 `EXECUTABLE_EXTENSIONS`；Windows 会忽略的文件名末尾点与空格、`:` 备用数据流先规整再判断；macOS / Linux 另拦带执行位的文件），系统打开会直接运行它。宿主兜底拦截，前端只提示「在资源管理器中显示」。远程路径仍先返回 `SSH_LOCAL_ONLY_OPERATION`。 |
| `FS_OPEN_HANDLER_UNAVAILABLE` | 否 | 「选择其他应用…」的 token 已不在该扩展名的候选里（程序被卸载、token 过期或被篡改），或该扩展名不提供选择程序（脚本 / 可执行类、异常扩展名）。宿主打开前重新枚举核对，只接受自己签发的 token。前端提示后回退系统默认程序。 |
| `CLOUD_OPEN_FAILED` | 否 | 用户可再点一次重试。云盘下载后打开失败：未登录 / 凭据租约不可用、网络或服务端错误、对象是目录、写本机缓存失败。 |
| `CLOUD_OPEN_TOO_LARGE` | 否 | 云盘单文件超过下载后打开的上限（200 MiB，`cloud_open::MAX_FILE_BYTES`），下载前即拒绝；前端提示改用云盘网页下载。 |
| `CLOUD_OPEN_CANCELLED` | 否 | 用户取消了下载（`cloud_open_cancel`）；半截的 `.part` 文件已删除，前端静默关闭。 |
| `CLOUD_PREVIEW_UNSUPPORTED` | 否 | `cloud_open_cached` 的 `action: "preview"` 只放行 PDF、视频、音频（按文件名扩展名推断的媒体类型以 `application/pdf`、`video/`、`audio/` 开头），其他类型下载前即拒绝。常量在 `cloud_open::codes`。正常界面不会触发：前端只对 pdf / video / audio 走宿主预览。 |

**云盘预览协议（stabledge-cloud-preview；知识库正文里的 `stabledge-cloud://object/` 链接是另一回事，由前端拦截）。** 云盘预览框里的 PDF、视频、音频不再整块读进内存转 Blob，而是由 `cloud_open_cached(action: "preview")` 下载进本机缓存后返回 `previewUrl`，前端直接把它交给 iframe / video / audio。URL 只带 32 位十六进制的一次性不透明 token，不带路径或 uuid；token 表只在内存里（闲置 10 分钟滑动过期，最多 16 个，记签发时的账号根），仍有活 token 的对象不会被缓存 LRU 淘汰。宿主实现在 `src-tauri/src/commands/file_manager/cloud_open/preview/`：错误码在 `codes.rs`，常量在 `constants.rs`，token 表在 `tokens.rs`，handler 在 `protocol.rs`。不是 Tauri command：拒绝时码放在 HTTP 响应头 `x-stabledge-error`，正文是一行英文原因（`text/plain`，不回显 token 与路径），日志 target `stabledge::cloud_preview`。读文件、Range（单段截短返回 206，越界 416）与 HEAD 复用 `preview_protocol::read_response_with_policy`。

| code | HTTP | 说明 |
| --- | --- | --- |
| `CLOUD_PREVIEW_METHOD` | 405 | 方法不是 GET / HEAD。 |
| `CLOUD_PREVIEW_FORBIDDEN` | 403 | 请求不是来自工作区窗口 webview（主窗口或多窗口的 `workspace-*`；浏览器标签、插件窗口、Agent 浏览器都拒绝）。 |
| `CLOUD_PREVIEW_BAD_TOKEN` | 400 | 路径第一段不是 32 位小写十六进制 token。 |
| `CLOUD_PREVIEW_NOT_FOUND` | 404 | token 不存在或已过期、账号已切换、缓存文件已不在，或 canonicalize 后不在 cloud-open 缓存根下。前端遇到时重新打开预览即可。 |

### 12.1 媒体另存与写图（media）

覆盖 `media_save_copy`（按路径另存一份副本）与 `media_write_image`（把前端转好的 PNG / JPEG 写到对话框选的位置、写进对话附件目录，或「转为 PNG / JPG」时只给 `src_path` 写到原图同目录、重名加序号），经 `SerializableError` 返回，tier 均为 warn。常量定义在 `src-tauri/src/commands/media/codes.rs`，前端镜像在 `src/platform/errorCodes.ts`，文案键为 `chat:mediaViewer.error.<code>`（目前只给用户能自行处理的 `MEDIA_SAVE_DEST_DENIED` / `MEDIA_SAVE_SAME_PATH` / `MEDIA_WRITE_TOO_LARGE` 配了说明，其余只提示「另存失败」）。设计见 `docs/mode/媒体查看与图片编辑方案.md`。

安全取舍：目标路径由系统另存为对话框给出、用户亲自选择，所以**不经 fs_guard 写校验**（否则用户无法存到工作区之外）；宿主只做兜底：目标不能等于源（大小写不敏感，只另存不覆盖原图）、不能是目录、父目录须存在、不能落在应用数据目录或安装目录内。源路径照常过 fs_guard 读校验。给了 `thread_id` 的写图走对话附件存储（`store_in_bytes`），不受上述目标校验约束。只给 `src_path` 的「写到原图同目录」不是用户在对话框里选的路径：原图先过 fs_guard 读校验（不过报 `MEDIA_SAVE_SOURCE_DENIED`），文件名只能是单独一段，目标同样过上述兜底校验，并用 `create_new` 新建、不覆盖任何已有文件；前端遇到 `MEDIA_SAVE_DEST_DENIED` / `MEDIA_SAVE_SOURCE_DENIED` 时退回另存对话框。

终端桥也会返回：`media.save_copy`（终端命令 `/media copy`，支2b）走同一份 `save_copy` 主体，返回同一组 `MEDIA_SAVE_*` / `MEDIA_OP_FAILED`。终端没有另存对话框，目标路径是用户在命令里亲手写的，因此另要绝对路径，并先过账号写保护；目标兜底校验与上面相同。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `MEDIA_SAVE_SOURCE_DENIED` | 否 | 源文件不存在、不是文件，或文件网关拒绝读取。 |
| `MEDIA_SAVE_DEST_DENIED` | 否 | 目标路径不可用：是目录、父目录不存在，或落在应用数据 / 安装目录里。 |
| `MEDIA_SAVE_SAME_PATH` | 否 | 目标就是源文件本身；只另存，不覆盖原图。 |
| `MEDIA_WRITE_TOO_LARGE` | 否 | 写入的图片解码后超过 50 MiB（`MEDIA_WRITE_IMAGE_MAX_BYTES`），解码前按 base64 长度先粗判。 |
| `MEDIA_WRITE_INVALID_IMAGE` | 否 | 数据不是 PNG / JPEG（魔数不符）或 base64 解不开。 |
| `MEDIA_WRITE_NO_TARGET` | 否 | 目标路径、对话 ID、原图路径都没给。 |
| `MEDIA_OP_FAILED` | 否 | 复制 / 写入时的 IO 失败（磁盘满、被占用等）；宿主不自动重试，用户可再点一次。 |

### 12.2 云盘下载（cloud_drive）

`cloud_drive_download` 命令（前端「下载 / 另存为」）与网关 `/secure/cloud-drive/download`（sidecar `drive_download`）共用。常量在 `src-tauri/src/commands/file_manager/cloud_drive/mod.rs::codes`，前端镜像 `src/platform/cloudDriveErrorCodes.ts`，文案键 `kb:cloud.download.error.<code>`（未登记的用 `generic`）。307 白名单见 `cloud_drive/redirect.rs`（默认 `<bucket>.oss-<region>.aliyuncs.com` 按标签匹配，部署覆盖键 `STABLEDGE_CLOUD_DRIVE_REDIRECT_HOSTS`，待后端确认域名清单）。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `CLOUD_DRIVE_DOWNLOAD_FAILED` | 否 | 未登录 / 凭据不可用、网络或服务端错误、对象是目录、写文件失败、签名 URL 403 重取 1 次后仍失败、没有系统下载目录。用户可再点一次。 |
| `CLOUD_DRIVE_REDIRECT_BLOCKED` | 否 | 307 `Location` 不在白名单、带 userinfo，或跳转后又跳转；已拒绝跟随，不带凭据访问任何第三方。 |
| `CLOUD_DRIVE_REDIRECT_INSECURE` | 否 | 307 目标不是 https。 |
| `CLOUD_DRIVE_TOO_LARGE` | 否 | 单文件超过下载上限（与「下载后打开」一致，`cloud_open::MAX_FILE_BYTES`），下载前或写入中超限即拒绝并删除 `.part`。 |
| `CLOUD_DRIVE_CANCELLED` | 否 | 用户取消（复用 `cloud_open_cancel`）；`.part` 已删除，前端不提示。 |

前端传入的 `object_uuid` / `request_id` 格式不对、`dest_path` 不是绝对路径时返回 `VALIDATION_FAILED`。

### 12.3 云盘上传与替换（cloud_drive upload）

`cloud_drive_upload` 命令与网关 `/secure/cloud-drive/upload`（sidecar `drive_upload` / `drive_replace`）共用。常量同在 `src-tauri/src/commands/file_manager/cloud_drive/mod.rs::codes`，前端镜像 `src/platform/cloudDriveErrorCodes.ts`。sidecar 侧对应的 `KNOWLEDGE_DRIVE_UPLOAD_*` / `KNOWLEDGE_DRIVE_SOURCE_DENIED` 见 §9.4。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `CLOUD_DRIVE_UPLOAD_FAILED` | 是 | `cloud_drive_upload` 命令 / 网关 `/secure/cloud-drive/upload`（502）：未登录 / 凭据租约不可用、网络错误、读本机文件失败、分片响应缺 `upload_id`、合并轮询超时。 |
| `CLOUD_DRIVE_UPLOAD_TOO_LARGE` | 否 | 本机文件超过云盘单文件上限 5 GiB（`upload::MAX_UPLOAD_BYTES`），不发起上传；网关返回 413。 |
| `CLOUD_DRIVE_UPLOAD_REJECTED` | 否 | 云盘服务端拒绝（非 2xx 或信封 `code != 0`）。网关 502，错误体 `error.storage_status` / `error.storage_code` 带服务端 HTTP 状态与信封码，sidecar 据此细分为同名 / 容量 / 权限等。 |

### 12.4 二维码画图（qr_code）

`qr_code_render_svg` 把一段文本画成可内联的二维码 SVG（深色 `currentColor`、浅色透明，配前端白纸纸面），目前给个人充值的付款码用；微信扫码接入的取码命令复用同一个画图函数。纯计算，不联网、不碰凭据。常量定义在 `src-tauri/src/commands/qr_code/codes.rs`，前端镜像在 `src/platform/errorCodes.ts`。前端两种都按「付款码生成失败」处理，可以重新下单。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `QR_CONTENT_INVALID` | 否 | 内容为空或超过 2048 字节（`QR_CONTENT_MAX_BYTES`）。 |
| `QR_RENDER_FAILED` | 否 | 内容超出二维码容量，或渲染结果里找不到 `<svg` 起始标签。 |

## 13. 保留给后续切片

| 范围 | 后续切片 |
| --- | --- |
| `RESOURCE_BUNDLED_PYTHON_MISSING` 是否升格 fatal | P9 |
| `sidecar_ready` 完整 UI 订阅和产品化降级 | P10 |
| `PERMISSION_*` / `QUOTA_*` / `TENANT_*` | P11 |
| clippy / lint / 结构门禁自动扫描 | P8 |

## 14. 本地 MCP（local_mcp）

本地 stdio MCP 服务器的设置页命令（`commands/mcp.rs`、`commands/mcp_tools.rs`）和网关 `/secure/mcp/*`（`security/server/routes/mcp.rs`）共用这一组错误码。前缀 `LOCAL_MCP_` 与 DAB 托管 MCP 的 `MCP_*` 区分。常量定义在 `src-tauri/src/mcp/codes.rs`，可重试集合见同文件 `RETRYABLE_CODES`。设计见 `docs/mode/本地MCP接入-完整设计.md` §14。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `LOCAL_MCP_DISABLED` | 否 | 服务器被用户停用，或企业策略关闭了本地 MCP。 |
| `LOCAL_MCP_POLICY_BLOCKED` | 否 | 企业策略不允许该服务器 / 命令；策略文件解析失败时按关闭处理。 |
| `LOCAL_MCP_SERVER_NOT_FOUND` | 否 | 服务器 id 或名字不存在。 |
| `LOCAL_MCP_TOOL_NOT_FOUND` | 否 | 工具不在当前目录里（未同步、已删除或被停用）。 |
| `LOCAL_MCP_UNTRUSTED` | 否 | 启动配置未经信任，或指纹已变化（可执行文件被替换、参数改动），需要用户重新信任。 |
| `LOCAL_MCP_CONFIG_INVALID` | 否 | 配置不合法：命令为空、变量无法解析、缺少必填密钥、工作目录不存在等。 |
| `LOCAL_MCP_START_FAILED` | 否 | 子进程拉起失败或握手被拒。 |
| `LOCAL_MCP_START_TIMEOUT` | 是 | 握手超时。 |
| `LOCAL_MCP_SERVER_EXITED` | 是 | 子进程意外退出，会进入退避后重连。 |
| `LOCAL_MCP_SERVER_FAULTED` | 否 | 连续失败达到上限，进入故障态，需用户手动重启。 |
| `LOCAL_MCP_PROTOCOL_ERROR` | 否 | 服务器返回不合规的 MCP 消息。 |
| `LOCAL_MCP_INVALID_ARGUMENTS` | 否 | 调用参数不符合工具的 inputSchema，或 `call_id` 重复。 |
| `LOCAL_MCP_TOOL_TIMEOUT` | 否 | 单次工具调用超时。 |
| `LOCAL_MCP_CANCELLED` | 否 | 调用被取消（用户停止、账号切换、退出）。 |
| `LOCAL_MCP_APPROVAL_DENIED` | 否 | 用户拒绝，或规则 / 无人值守档位判定为拒绝。 |
| `LOCAL_MCP_APPROVAL_REQUIRED` | 否 | 需要用户审批；网关返回审批票据。票据过期或不匹配也返回此码，需重新审批。 |
| `LOCAL_MCP_RESULT_TOO_LARGE` | 否 | 结果超过上限（P1 以截断为主，无法截断时返回此码）。 |
| `LOCAL_MCP_CAPACITY` | 是 | 同时运行的服务器数已满且没有可回收的空闲连接。 |
| `LOCAL_MCP_TRANSPORT_UNSUPPORTED` | 否 | 未知传输，或 http 回退到旧 HTTP+SSE 后仍不支持。 |
| `LOCAL_MCP_STORAGE_UNAVAILABLE` | 是 | 用户库或钥匙串暂不可用。 |
| `LOCAL_MCP_CLIENT_CERT_UNREADABLE` | 否 | 远程 mTLS 客户端证书 / 私钥文件读不到（保存或连接时）。即拆期方案里的 `CLIENT_CERT_*`。 |
| `LOCAL_MCP_CLIENT_CERT_INVALID` | 否 | 客户端证书不是未加密 PEM、证书与私钥不配对，或文件在保存后被改过（SHA-256 不符）。即拆期方案里的 `CLIENT_CERT_*`。 |
| `LOCAL_MCP_INSTALL_SECRET_PLAINTEXT` | 否 | `/secure/mcp/install/preview`：配置含明文密钥，整批拒绝。 |
| `LOCAL_MCP_INSTALL_TOKEN_EXPIRED` | 否 | `/secure/mcp/install/commit`：一次性票据不存在 / 已消费 / 过期 / 对话不符。 |
| `LOCAL_MCP_INSTALL_UNATTENDED_DENIED` | 否 | commit 请求带 `unattended=true`，在校验票据前拒绝。 |
| `LOCAL_MCP_INSTALL_DENIED` | 否 | commit 的用户选择是 `deny`；票据同时作废。 |
| `LOCAL_MCP_INSTALL_FIELD_FORBIDDEN` | 否 | Q359：`/secure/mcp/install/preview` 的 draft 带了非空 `cwd` / `envFile`，整批拒绝、不签票据；这类字段只能由用户在能力页手工配置。 |
| `LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED` | 否 | Q398（永久规则，不会放开）：请求来自外部任务会话（`gate_thread_id` 缺省用 `thread_id`；只有推导为 Free 才放行，执行封顶已放开、查不清、推导失败一律算外部）。拒绝点有两处：登记审批 `/secure/mcp/install/approval`（弹卡前，403 `GatewayError`，不登记票据，sidecar 据此不弹卡）与 commit（审批核验与兑现预览票据之前，200 业务错误）。不弹卡，审批票据有效也不放行；两张票据都不消费、不写库。给用户的引导：在本机对话里安装，或去「能力中心 › MCP」添加。 |
| `LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED` | 否 | Q400（本地 CLI，见 §32；给模型）：外部任务会话不能安装命令行工具。preview 与 commit 两处都拒，不弹卡；执行封顶放开也不放行。 |

Agent 安装（`security/server/routes/mcp_install.rs` → `mcp/install/`）只接受 sidecar 网关令牌，响应外层为 `{status: "ok" | "error", …}`；写入的服务器 `enabled=false`、`source=import`，不写信任记录。

## 15. 主从对话与问题表

### 15.1 主从对话（thread_link）

主从对话命令（`commands/thread_link.rs`：`thread_link_set` / `_remove` / `_remove_all` / `_promote` / `_reorder` / `_list`）共用这一组错误码。常量定义在 `src-tauri/src/thread_link/codes.rs`，规则在 `thread_link/service.rs`。解除（`_remove` / `_remove_all`）对已不存在的关系是无操作，不报错。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `THREAD_LINK_SELF` | 否 | 把对话设为自己的从对话。 |
| `THREAD_LINK_NOT_FOUND` | 否 | 主对话或从对话不存在，或是隐藏对话（子代理等）。 |
| `THREAD_LINK_DEPTH` | 否 | 超过一层：目标主对话本身是从对话，或要挂的对话自己有从对话。 |
| `THREAD_LINK_LIMIT` | 否 | 主对话名下已有 12 个从对话；改挂到同一主对话不重复计数。 |
| `THREAD_LINK_STATE_CONFLICT` | 否 | 关系已在别处变化：升主的对话已不是从对话，或排序传入的集合与现有从对话不一致。前端重拉 `thread_link_list`。 |
| `THREAD_LINK_STORE_FAILED` | 是 | 打开或读写 user.db 失败。 |

每轮发送时宿主读协作关系（`commands/thread_link.rs` 供 `agent_send_message` 用的查询）失败不报错码、不阻塞发送：`thread_links` 本轮不下发，head 键 `co_conversations` / `lead_conversation` 保持原样；改名前的旧键 `sub_conversations` / `main_conversation` 也要等到取到关系的那一轮才清空，不会出现旧键已清、新键缺席。

### 15.2 问题表（thread_question）

问题表命令（`commands/thread_question.rs`：`thread_question_add` / `_list` / `_answer` / `_answer_batch` / `_void` / `_claim` / `_settle` / `_card_settled`）共用这一组错误码；`_card_settled` 只在 `viaCardId` 为空时返回 `QUESTION_ARGUMENT_INVALID`（见下方 Agent 提问路由表），没有对应记录时返回空列表。常量定义在 `src-tauri/src/thread_question/codes.rs`，规则在 `thread_question/rules.rs` 与 `thread_question/service.rs`。`thread_question_claim` 对不归调用窗口投递或没有可认领的问题返回 `null`，不报错；迟到的 `thread_question_settle`（认领已失效）是无操作。发送请求里 `question_answers` 与 `system_origin` 不匹配时返回通用的 `VALIDATION_FAILED`。`question_answers[].from` 仍传存储值 `source_kind`（`master_agent` 等），sidecar 写 foot 时把 `master_agent` 映射为模型可见的 `lead_agent`、`slave_agent` 映射为 `co_agent`，其余（`user`、`agent_card` 等）原样。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `QUESTION_NOT_FOUND` | 否 | 问题不存在（id 不对，或已随主对话删除）。 |
| `QUESTION_NOT_PERMITTED` | 否 | 不允许在这里记问题：主对话不存在、是隐藏对话（子代理等），或名下没有从对话。 |
| `QUESTION_STATE_CONFLICT` | 否 | 状态已在别处变化：`baseRevision` 与当前版本不一致，或问题已送达 / 已作废。前端重拉 `thread_question_list`。 |
| `QUESTION_BODY_INVALID` | 否 | 标题为空或正文 / 回答超过 4000 字、选项超过 8 个或有空 / 重复项、摘录超过 280 字、作废原因为空；作答时 `answerOption` 不在该问题的 `options` 里，或 `answerText` 与 `answerOption` 都为空（只有选了合法选项时 `answerText` 才可为空串）。 |
| `QUESTION_PENDING_LIMIT` | 否 | 主对话待答（`pending`）问题已满 50 个（普通问题口径，含 ask_user 提问卡）。用户记问题与 ask_user 提问卡入表（`/secure/question/ask` 带 `via_card_id`）都受它约束；后者不作为错误返回，而是 `{ok:true, recorded:false, code, message}`。 |
| `QUESTION_STORE_FAILED` | 是 | 打开或读写 user.db 失败。 |
| `QUESTION_READ_ONLY` | 否 | 对话卡片的只读镜像（`card_kind` 非空，或 `source_kind = agent_confirm`）不能在面板里回答、作废或关闭：`thread_question_answer` / `_answer_batch`（逐条结果）/ `_void` 与 Agent 的 `/secure/question/resolve` 都拒绝，只能回到对话里的卡片上处理。前端对镜像只给「定位」。 |
| `QUESTION_BATCH_INVALID` | 否 | `thread_question_answer_batch` 的入参不合规：0 条、超过 `QUESTION_BATCH_MAX`（20）条或 id 重复。整批拒绝、一条不写；其余错误（`QUESTION_STATE_CONFLICT` / `QUESTION_READ_ONLY` / `QUESTION_NOT_FOUND` / `QUESTION_BODY_INVALID`）都是逐条结果（`results[i].ok = false` 带 `code` / `message`），不影响同批其他条目；只有存储失败（`QUESTION_STORE_FAILED`）整批失败。 |

卡片镜像路由 `/secure/question/card_mirror`（`thread_question/mirror.rs`）只做取值校验：`from_thread_id` / `card_id` 为空、`card_kind` 不认识、`source_kind` 与类别不配、`phase` 与 `outcome` / `void_reason` 不一致时返回 `{ok:false, error}`（`QUESTION_ARGUMENT_INVALID`）；其余入队即回 `{ok:true, queued}`，落库失败只记日志、不回错误码。sidecar 侧镜像遇到任何错误都只记日志，不影响卡片。

Agent 提问路由（`/secure/question/ask` / `list` / `resolve` / `card_answered`，`thread_question/routes.rs`、规则 `thread_question/agent.rs`）复用上表的 `QUESTION_NOT_FOUND` / `QUESTION_STATE_CONFLICT` / `QUESTION_BODY_INVALID` / `QUESTION_STORE_FAILED`，另有下列错误码。业务拒绝走 200 + `{ok:false, error:{code, message, retryable}}`，只有 `QUESTION_SCOPE_DENIED` 是网关 401。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `QUESTION_NOT_ELIGIBLE` | 否 | 调用对话不在适用范围：不可见 / 不存在 / 隐藏、是子代理（`subagent-` 开头），或不在主从结构（`thread_link`）里；只收发过 peer 消息的普通对话也不适用。 |
| `QUESTION_GROUP_OPEN_LIMIT` | 否 | 调用对话所属的组（同一 `master_thread_id`）待答问题已满 8 个；消息提示先处理已有问题。 |
| `QUESTION_TURN_LIMIT` | 否 | 调用对话本轮（同一 `turn_id`；没有轮次时为最近 60 秒）已提 3 个问题（含提问卡镜像），关掉的也算；消息提示先处理已有问题。它与 `QUESTION_GROUP_OPEN_LIMIT` 只约束 `question_ask`；带 `via_card_id` 的 ask_user 提问卡入表不再过这两项限流（用户 11-22 定），只受 `QUESTION_PENDING_LIMIT` 兆底。 |
| `QUESTION_NOT_OWNER` | 否 | `resolve` 的问题不是调用对话自己的 Agent 提的（别的对话的、或用户记的）。 |
| `QUESTION_ARGUMENT_INVALID` | 否 | `from_thread_id` 为空，`list` 的 `status` 不是 `open` / `answered` / `delivered` / `all`，或 `card_answered` 的 `via_card_id` 为空。 |
| `QUESTION_SCOPE_DENIED` | 否 | 网关 401：sidecar token 不匹配（`/secure/question/*`）。 |

下列错误码**由 sidecar 产生**，不经宿主：常量在 `python/app/tools/question_constants.py`，出现在 `question_ask` / `question_list` / `question_resolve` 工具结果的 `{ok:false, error:{code, message}}` 里（宿主返回的错误码原样透传，不在此列）。ask_user 提问卡镜像写表遇到它们只记日志，不回给模型。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `QUESTION_SUBAGENT_FORBIDDEN` | 否 | sidecar 产生。子代理或 Team 成员调用了 question_* 工具：这三个工具只给本轮适用待确定表的主 Agent，执行时守门拒绝。 |
| `QUESTION_GATEWAY_FAILED` | 是 | sidecar 产生。调用 `/secure/question/*` 时网关异常（连接失败、超时、401 等抛出的异常），或 `RustSecurityProxy` 上没有对应方法。 |

## 16. 手机随行中转（mobile_relay）

桌面端经中转服务（`/v1/rv/*`、`/v1/ws/*`）和手机配对、会话时的错误码。常量定义在 `src-tauri/src/mobile/relay/codes.rs`，前端镜像在 `src/platform/errorCodes.ts`。出现在命令返回、`mobile_push_test` 逐台结果，以及 `mobile_relay_state` 事件 / `mobile_relay_state_get` 快照的 `code`（`docs/events.md` §2.31）。协议见 DAB 仓库 `docs/design/relay-service.md`。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `MOBILE_RELAY_URL_INVALID` | 否 | 中转地址不是合法的 https 基础地址，或超过二维码 `r` 字段上限。控制连接 / 注册时地址非法时由 `relay/control.rs`、`relay/register.rs` 报出，见 `mobile_relay_state` 的 `code`。 |
| `MOBILE_RELAY_URL_FIXED` | 否 | `mobile_relay_url_set` 收到非空地址时返回：用户 11-09 定不再支持自定义中转，只走内置地址；`url` 为空时仍只清掉升级前留下的覆盖值。 |
| `MOBILE_RELAY_URL_SAVE_FAILED` | 是 | `mobile_relay_url_set` 校验通过但写账本失败。 |
| `MOBILE_RELAY_ENABLED_SAVE_FAILED` | 是 | `mobile_relay_set_enabled`（中转开关）写账本失败。 |
| `MOBILE_RELAY_REGISTER_FAILED` | 是 | `POST /v1/rv/register` 失败：网络错误、非 2xx、响应缺字段或 `rv_secret` 非法；按退避重试。 |
| `MOBILE_RELAY_UNREACHABLE` | 是 | 控制连接暂时连不上中转，按退避重连。 |
| `MOBILE_RELAY_REVOKED` | 否 | 中转作废了本机 `rv_id`（`{"t":"revoked"}` 或关闭码 4003），已停止重连并清掉本机中转凭据。 |
| `MOBILE_RELAY_REPLACED` | 否 | 另一个进程用同一 `rv_id` 登记了控制连接（关闭码 4009），已停止重连。 |
| `MOBILE_RELAY_BANNED` | 否 | 中转手动封禁了本机（注册或控制连接升级回 HTTP 403 `banned`，或关闭码 4013）：已停止重连，**保留**本机中转凭据（解封后重新打开手机连接即可）；`mobile_relay_state` 为 `error`，面板显示「已被中转停用」。 |
| `MOBILE_RELAY_BAD_SIGNATURE` | 否 | 校时后仍连续 3 次 401 `bad_signature`，`rv_secret` 可能失配，已停止重连。 |
| `MOBILE_RELAY_REVOKE_FAILED` | 是 | 重新注册或换中转地址前作废旧 `rv_id`（`POST /v1/rv/revoke`）失败（网络错误、429/503 超出重试次数、其他非 2xx）：保留旧凭据，按退避重试；连续 `RETIRE_MAX_ATTEMPTS`（6）轮仍失败就放弃作废、清掉旧凭据，去新地址注册（记 warn）。 |
| `MOBILE_RELAY_VAULT_UNAVAILABLE` | 是 | 读不到钥匙串里的中转凭据 / Noise 私钥，本轮不起中转；`mobile_relay_state` 为 `error`，下次启用时重试。 |
| `MOBILE_RELAY_PUSH_GONE` | 否 | `POST /v1/push/send` 回 410 `handle_gone`：已删除本地推送句柄，该设备推送不可用，等手机重新上报 `device.push_token`。出现在 `mobile_push_test` 逐台结果的 `reason`。 |
| `MOBILE_RELAY_PUSH_FAILED` | 否 | 中转推送这一条已放弃：429、`maintenance`、重试一次后仍 5xx、网络错误或加密失败（§2.6，通知过时即无意义，不排队）。出现在 `mobile_push_test` 逐台结果的 `reason`。 |

## 17. 插件联网（plugin host net）

Surface `stabledgePlugin.net.fetch`（`plugin_host_service_invoke` → `host.net_fetch/fetch`）与 Worker `host.net.fetch` 共用的错误码，真源是 `plugin/protocol/v1/registry.json` 的 `errors`，由 `npm run codegen:plugin` 生成 Rust（`plugin::codes`）与 TS（`PLUGIN_ERROR`）常量。Surface 以 `SerializableError.code` 返回；Worker 以 JSON-RPC error（`-32010`）的 `CODE:message` 收到。地址判定实现见 `src-tauri/src/plugin/host_net/address_policy.rs`。本节只登记 0.4.5 新增的码，其余 `PLUGIN_HOST_NET_*` 见 `docs/plugin-developer/delivery-troubleshooting.md`。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_HOST_NET_PRIVATE_TARGET` | 否 | 目标地址不允许：私网 / 回环 / 链路本地 / CGNAT / 组播 / 保留段，`localhost`、`*.localhost`、`*.local`，或 URL 里直接写的 `198.18/15`；域名解析出的任一地址落在这些段也算（解析到 `198.18/15` 视为 Fake-IP 中转放行）。发起方（Host 面或该 Worker）获授敏感权限 `net.local` 后放行这些本地目标；云元数据地址 `169.254.169.254`、`fd00:ec2::254`（含 IPv4 映射 / NAT64 写法）始终返回此码。在建立连接前拒绝，message 不含 URL 与凭据。也适用于 events.connect（插件事件长连接，首连与每次重连前判定，看频道所属 Worker 的 `net.local`；本地开发用的 `ws://127.0.0.1` 等地址同样需要 `net.local`）。 |

## 18. 插件窗口（plugin_window）

插件 Workspace bridge 的 `window.*` / `profile.set_status` 方法返回的错误码，经 bridge 响应的 `error.code` 回给插件，不走 `SerializableError`。插件错误码的真源是 `plugin/protocol/**/registry.json`（这一组在 `plugin/protocol/v2/workspace-bridge.registry.json`），由 `npm run codegen:plugin` 生成 TS（`PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_*`）、Rust（`generated_workspace_protocol::errors`）与 Python 常量，此处只做说明。宿主窗口运行时已落地（`src-tauri/src/plugin/window/codes.rs` 集中构造），宿主命令 `plugin_window_*` 以 `SerializableError` 返回同一组码；设计见 `docs/mode/插件窗口能力方案.md`。

manifest 层面的窗口贡献错误（引用不存在的 workspace、尺寸越界、透明窗口不是无边框、缺 `ui.window` 权限、插件名命中保留名单等）在安装时统一返回 `PLUGIN_MANIFEST_INVALID`，不在此列。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WINDOW_NOT_DECLARED` | 否 | `window.open` 的 `window_id` 不在 manifest `contributions.windows` 里。 |
| `PLUGIN_WINDOW_LIMIT_REACHED` | 否 | 该窗口声明了 `single_instance` 且已打开，或插件同时打开的窗口数达到宿主上限；关闭已有窗口后再试。 |
| `PLUGIN_WINDOW_PERMISSION_DENIED` | 否 | 缺少 `ui.window`，或请求的置顶 / 隐藏任务栏 / 透明 / 自定位能力对应的可选权限未被用户授予。 |
| `PLUGIN_WINDOW_NOT_FOUND` | 否 | `window_handle` 不属于本插件，或窗口已关闭、句柄已过期。 |
| `PLUGIN_WINDOW_LAYOUT_NOT_DECLARED` | 否 | `window.set_layout` 的 `layout_id` 不在当前窗口的 `layouts[]` 里。 |
| `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED` | 否 | `window.open` / `window.focus`，以及用户拖动窗口后 30 秒内的 `window.set_position`，不在用户手势内调用（`user_activated` 不为 true 或宿主判定无近期手势）。`user_activated` 由宿主页面经浏览器核实（消息事件上的 `userActivation`），插件自报不算数；不经注入 SDK、自己 `postMessage` 的请求一律按未激活处理。见 `docs/mode/插件窗口能力方案.md` §5.1。 |
| `PLUGIN_WINDOW_OPEN_FAILED` | 是 | 宿主创建原生窗口失败（系统资源不足、平台不支持该外壳形态等）。 |
| `PLUGIN_WINDOW_RATE_LIMITED` | 是 | `window.set_position` 调用过于频繁（每窗口每秒最多 4 次）；稍后再试。 |
| `PLUGIN_WINDOW_DISPLAY_NOT_FOUND` | 否 | `window.set_position` 的 `display` 序号不在 `window.displays` 返回的列表里（显示器已拔掉或序号越界）。 |
| `PLUGIN_WINDOW_WEB_CONTENT_INVALID` | 否 | 网页窗口（`content` 为 `web_allowlist`）的配置在运行时兜底检查中没通过，比如不是 `chrome: "system"`、置顶或透明、起始地址不是公网 https、`allowed_origins` 无效或不包含起始地址；或者对网页窗口调用了它不支持的 `window.set_title` / `set_layout` / `set_position` / `displays`（标题由宿主写入，网页窗口没有壳页和布局）。正常情况下这类问题在安装校验时就会被拒。 |
| `PLUGIN_WINDOW_WEB_ANY_DISABLED` | 否 | 打开任意网页窗口（`content.kind = "web_any"`）时，「设置 → 插件 → 开发者」里的总开关是关的（UI 偏好 `plugin_window.web_any_enabled` 不为 `"true"`，默认关闭）。白名单网页窗口不受这个开关影响。 |
| `PLUGIN_WINDOW_SIGNED_OUT` | 否 | 未登录时打开插件窗口（用户 11-18 定）。登录闸门在 `src-tauri/src/plugin/window/auth_gate.rs`，所有开窗入口（插件发起、随启动、设为常驻、启用后打开、授权后重开）都先过它。只有宿主确认已登录（有已保存身份、凭据 broker 持有会话、不在强制改密）时才开闸；退出登录、切账号作用域、撤销宿主会话、主窗口显示登录或改密页时关闸，并关掉全部插件窗口。用户重新登录后，常驻主窗口会自动重开。 |
| `PLUGIN_WINDOW_WEB_NAVIGATION_BLOCKED` | 否 | 不作为调用结果返回，只出现在宿主事件 `plugin_window_web_navigated` 的 `blocked_code` 里。网页窗口的主框架或子框架导航、弹窗或下载越出白名单，或者目标是 http、私网、其他协议，或证书出错，宿主因此拦截；窗口标题会临时显示「已拦截」。 |

宿主 IPC 层（不进 bridge registry，常量在 `src-tauri/src/plugin/window/guard.rs`）：

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WINDOW_COMMAND_DENIED` | 否 | 插件窗口（`plugin-window-*`）调用了白名单 `PLUGIN_WINDOW_SHELL_COMMANDS` 之外的命令，或非主窗口调用 `plugin_window_yield_topmost` / `plugin_window_auth_gate`；`plugin_window_listen` 订阅白名单外的事件、或由非插件窗口调用时也返回此码（Q140）。 |

## 19. 对话安全档（thread_safety）

### 19.1 手机随行回执码

手机随行业务帧的 `ack.body.code`（不是 `SerializableError`），手机按 code 显示本地化文案、不显示 `message`。Rust 常量 `src-tauri/src/mobile/thread_safety.rs::code`，前端镜像 `src/features/mobile-companion/bridgeAck.ts::ACK`。完整触发条件与手机端行为见 `docs/mode/手机安全档契约.md` §8。

| code | 出现在 | 说明 |
| --- | --- | --- |
| `safety_disabled` | challenge、set、global_set | 本设备「允许此手机调整安全档」没打开 |
| `key_required` | challenge、set（放宽） | 本机没登记这台手机的审批公钥；手机自动带公钥重新 challenge |
| `key_mismatch` | challenge | 带来的公钥与已登记的不同；先在桌面清除再重试 |
| `key_rejected` | challenge | 公钥确认框被拒 / 60 秒超时 / 已有一个在等 / 拒绝后 5 分钟冷却 |
| `challenge_expired` | set / global_set（放宽） | nonce 不存在、已用、过期（60 s）或与设备 / 对话（全局为 `scope="global"`）/ 档位 / 连接不一致 |
| `bad_signature` | set / global_set（放宽） | 签名不是合法 DER，或用已登记公钥验签失败 |
| `forbidden` | challenge、set（放宽）、`plugin.toggle` | 只用于对话用到了本电脑模式插件，回执带 `reason: "unrestricted_plugin_active"`；`plugin.toggle` 由宿主在转前端前拦截（契约 §7.8.2 第 2 层） |

`not_found`、`bad_request`、`desktop_unavailable`、`internal` 沿用手机随行现有含义；全局 PUT sidecar 失败对手机回 `internal`。

手机终端与新建待办（0.4.6，`docs/手机随行配对方案.md` §6.24、§6.25）另有三个回执码，Rust 常量在 `src-tauri/src/mobile/business/terminal.rs::wire` 与 `todo_create.rs`：

| code | 出现在 | 说明 |
| --- | --- | --- |
| `terminal_exited` | `terminal.write` | 终端已结束（exited / killed / failed），写不进去；`terminal.kill` 遇到已结束的回 `ok` |
| `too_large` | `terminal.write` | `input` 超过 4096 字节；回执不带原文 |
| `rate_limited` | `todo.create` | 这台设备 60 秒内已新建 10 条，本条没入库，稍后再试 |

### 19.2 对话安全档命令错误码

桌面内部命令 `thread_safety_set` / `thread_safety_inherit` / `thread_safety_global_set` / `thread_safety_import` 返回的 `SerializableError.code`。Rust 常量 `src-tauri/src/thread_safety/codes.rs`，契约 `docs/mode/手机安全档契约.md` §8.2。前端失败时提示「没能修改安全确认 / 全局默认，请重试」，镜像不变。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `THREAD_SAFETY_STORAGE_FAILED` | 是 | 写 `user.db` 失败，状态与 revision 都没变；全局写入时 sidecar 可能已改，宿主仍更新缓存，前端调 `thread_safety_snapshot` 对账 |
| `THREAD_SAFETY_NOT_FOUND` | 否 | 对话不存在（已删除）；`inherit` 时任一端不存在 |
| `THREAD_SAFETY_INVALID_LEVEL` | 否 | `level` 不是 `confirm` / `auto_allow` |
| `THREAD_SAFETY_GLOBAL_WRITE_FAILED` | 是 | PUT `/api/v1/settings/general` 失败或超过 5 s，revision 与缓存都没变；前端回滚开关并提示 |

#### 19.2.1 对话访问范围命令错误码（0.4.5）

桌面内部命令 `thread_access_scope_set` / `thread_access_scope_snapshot` / `thread_access_scope_inherit` 返回的 `SerializableError.code`。Rust 常量 `src-tauri/src/thread_access_scope/codes.rs`，事件见 `events.md` §2.61。前端失败时提示「没能修改文件访问范围，请重试」，镜像不变。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `THREAD_ACCESS_SCOPE_STORAGE_FAILED` | 是 | 读写 `user.db` 失败，状态与 revision 都没变。读不出来期间宿主对带对话 id 的调用一律按受限判定（不会因为读失败而放宽），5 秒后再试 |
| `THREAD_ACCESS_SCOPE_NOT_FOUND` | 否 | 对话不存在（已删除），或传来的是新对话草稿键；`inherit` 时任一端不存在 |
| `THREAD_ACCESS_SCOPE_INVALID_VALUE` | 否 | `scope` 不是 `restricted` / `full` |

### 19.3 手机填写密钥类卡片回执码（secret.submit）

手机帧 `secret.submit` 的 `ack.body.code`（`docs/手机随行配对方案.md` §6.22）。Rust 常量 `src-tauri/src/mobile/secret_input.rs::code`。回执的 `message` 是宿主生成的固定说明，`reason` 只给字段名或宿主错误码，**一律不含用户填的值**。

| code | 说明 | 手机怎么处理 |
| --- | --- | --- |
| `secret_input_unsupported` | 本次会话没声明 `caps: ["secret_input"]` | 只显示拒绝按钮 |
| `secret_card_invalid` | `need_id` 没登记，或 `card_token` 对不上 / 已用过 | 关闭表单，等下一次 `snapshot` |
| `need_already_resolved` | 桌面已答，或另一台手机已提交（沿用现有码） | 关闭表单，提示已在别处处理 |
| `need_expired` | 卡片超时（写入前按截止时间留 2 秒余量核对；沿用现有码） | 关闭表单，提示超时 |
| `busy` | 桌面正在提交这张卡（沿用现有码） | 稍后再试；随后会收到 `secret.form.closed` 或重试成功 |
| `secret_fields_invalid` | 变量名与登记的不一致、缺值、空值，或单值超过 8 KiB / 整帧超过 64 KiB；`reason` 给变量名 | 保留表单，标出问题字段 |
| `secret_scope_changed` | 卡片登记后桌面切换了账号 | 关闭表单 |
| `secret_store_failed` | 钥匙串 / 金库写入失败、组已满、令牌校验没通过；`reason` 给宿主错误码（如 `SECRET_ENV_GROUP_FULL`）。锁放回「待答」 | 保留表单，可改后重提 |
| `bad_request` | 字段类型不对（沿用现有码） | — |

桌面命令 `mobile_secret_arm` 登记参数不合规时返回 `VALIDATION_FAILED`（`message` 只给字段名），账号作用域过期时返回 `SCOPE_STALE` 等作用域码；前端只记 warn、桌面卡片照常可用；`mobile_secret_settle` 的了结原因不认识时也返回 `VALIDATION_FAILED`；`mobile_secret_claim` / `mobile_secret_settle` 失败时前端照常处理桌面操作（锁只防两边重复写，不是值的安全边界）。

### 19.4 手机确认同事卡回执码（colleague.submit）

手机帧 `colleague.submit` 的 `ack.body.code`（同事三线接口 §6）。Rust 常量 `src-tauri/src/mobile/colleague_confirm.rs::code`。回执的 `message` 是宿主生成的固定英文说明，**不回显手机发来的留言**。

| code | 说明 | 手机怎么处理 |
| --- | --- | --- |
| `colleague_confirm_unsupported` | 本次会话没声明 `caps: ["colleague_confirm"]`；不转前端 | 只显示取消 |
| `colleague_card_invalid` | `need_id` 没登记（含已了结），或 `card_token` 对不上 | 关闭表单，等下一次 `snapshot` |
| `colleague_recipients_unresolved` | 有同名待挑或找不到的收件人 | 提示回桌面处理 |
| `colleague_send_failed` | 桌面执行没办成（没送达 / 建任务失败 / 网络错），锁放回「待答」 | 保留表单，可再试 |
| `need_already_resolved` | 桌面已答，或另一台手机已确认，或桌面切了账号（沿用现有码） | 关闭表单，提示已在别处处理 |
| `need_expired` | 卡片超时（按截止时间留 2 秒余量核对；沿用现有码） | 关闭表单，提示超时 |
| `busy` | 桌面或另一台手机正在处理这张卡，或桌面正在切换账号（沿用现有码） | 稍后再试 |
| `desktop_unavailable` | 图形版主窗口没准备好，事件发不出去；或纯终端宿主的宿主上下文还没就绪。纯终端宿主里转发卡、派待办卡都由宿主替手机执行，不再因卡类回本码。锁已放回（沿用现有码） | 稍后再试 |
| `TUI_BRIDGE_COLLAB_NOT_ENTERPRISE` / `TUI_BRIDGE_COLLAB_REAL_NAME_REQUIRED` / `TUI_BRIDGE_COLLAB_RATE_LIMITED` | 只在纯终端宿主替手机执行转发卡时出现（派待办卡不经 UB 转发，不会回这三个码）：当前不在企业上下文 / 本人没实名 / 被 UB 限流（同 §89.1，沿用同事三线的码），锁已放回 | 保留表单，按码提示（切到企业账号 / 先实名 / 稍后再试） |
| `bad_request` | 字段类型不对、留言超过 500 字、`action` 与卡片种类不符（转发卡 `send`、派待办卡 `dispatch`），或派待办卡带了留言（沿用现有码） | — |

桌面命令 `mobile_colleague_arm` 登记参数不合规（收件人超过 10 个、派待办卡带留言、字段超长等）时返回 `VALIDATION_FAILED`（`message` 只给字段名），账号作用域过期时返回 `SCOPE_STALE` 等作用域码；`mobile_colleague_settle` 的了结原因不认识时也返回 `VALIDATION_FAILED`。三条命令失败时前端只记 warn，桌面卡片照常可用。

纯终端宿主（没有界面窗口）不走这三条命令：宿主每轮看到转发卡或派待办卡（`confirm_cards::shared`）就按前端同样的口径准备表单、登记给手机（转发卡同 `prepareShare`，派待办卡同 `prepareDispatch`，手机协议不变），一轮结束还没动过的按超时（`need_expired`）收起；手机确认后由宿主执行（转发卡 `confirm_cards::execute_for_phone`、派待办卡 `confirm_cards::execute_dispatch_for_phone`，与终端确认同一条执行路径、同一个执行权；见 `src-tauri/src/mobile/colleague_phone_exec.rs` 文件头的结果映射表）。执行结果沿用上表的码：发出 / 派出（含作答没被收下；派待办卡逐人结果在回执里）回成功；卡已不在、别处（含终端）已了结回 `need_already_resolved`；换了账号回 `need_already_resolved`（了结原因 `scope_changed`）；正在处理回 `busy`；收件人解析不出回 `colleague_recipients_unresolved`；其余字段不对回 `colleague_card_invalid`；企业 / 实名 / 限流回上表三个 `TUI_BRIDGE_COLLAB_*`；其余没发成回 `colleague_send_failed`。

## 20. 插件窗口后续（窗口间通信 / 插件编辑器）

### 20.1 窗口间通信（`surface.post_message`）

同一组码既是 bridge 错误码（registry 真源），也是宿主命令 `plugin_surface_post_message` 的 `SerializableError.code`（`src-tauri/src/plugin/window/codes.rs` 集中构造）。发送方会话无效、调用方不是工作区窗口或插件窗口时沿用 `PLUGIN_WINDOW_PERMISSION_DENIED`。**目标窗口不存在、已关闭或不属于本插件时静默丢弃，不返回错误**（避免借此探测别的插件的窗口）。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_SURFACE_MESSAGE_INVALID` | 否 | `target` 不在 `all / workspace / window / page / topbar / editor` 里；`window_handle` 没有配 `target: "window"`；`data` 缺失或不是可 JSON 往返的值（含 `NaN`、`Date`、函数、`undefined`）；工作区窗口代发时声称发送方是插件窗口。 |
| `PLUGIN_SURFACE_MESSAGE_TOO_LARGE` | 否 | `data` 序列化为 JSON 后超过 64 KiB（`MAX_MESSAGE_BYTES`）；`details.actualBytes` / `details.limitBytes` 给出实际与上限。 |
| `PLUGIN_SURFACE_MESSAGE_RATE_LIMITED` | 是 | 同一插件所有 surface 合计每秒超过 60 条（`MAX_MESSAGES_PER_PLUGIN`）；稍后再试。 |

### 20.2 插件编辑器（plugin_editor）

插件编辑器（方案 `docs/mode/插件窗口能力方案.md` §3.4）。除 `PLUGIN_EDITOR_PATH_DENIED` 外的 5 个码登记在 `plugin/protocol/v2/workspace-bridge.registry.json`（`npm run codegen:plugin` 生成 TS `PLUGIN_WORKSPACE_ERROR.PLUGIN_EDITOR_*`、Rust `generated_workspace_protocol::errors`、Python 常量）；`PLUGIN_EDITOR_PATH_DENIED` 只出现在宿主命令 `plugin_editor_open` 的 `SerializableError`，常量在 `src-tauri/src/plugin/editor/codes.rs`。打开时宿主经 fs_guard 读盘、把文档写成插件 blob，插件只拿到 blob 引用与显示名，永远拿不到路径。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_EDITOR_UNAVAILABLE` | 否 | 插件未启用、manifest 未声明 `ui.workspace` 能力、编辑器未声明或其 workspace 不存在（`editor_surface.rs` 的 `editor_target`）。已声明但该 workspace 的 `ui.workspace` 未获授权时返回的是 `PLUGIN_WORKSPACE_PERMISSION_DENIED`，不是本码。前端回到「用内置编辑器打开」占位。 |
| `PLUGIN_EDITOR_EXTENSION_NOT_DECLARED` | 否 | 文件扩展名不在该编辑器 `extensions[]` 里（扩展名按小写比较）。 |
| `PLUGIN_EDITOR_DOCUMENT_UNSUPPORTED` | 否 | 文件为空，或既不是 UTF-8 文本也不在 blob 媒体白名单里（自定义二进制格式属已知限制）。超过 blob 单项上限时返回 `PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE`。 |
| `PLUGIN_EDITOR_PATH_DENIED` | 否 | 路径未通过 fs_guard、属于 SSH 远程工作区，或不是普通文件；保存时文件已被删除或重新校验后路径不再一致也返回此码。 |
| `PLUGIN_EDITOR_WRITE_DENIED` | 否 | `editor.save_document` / `ui.set_dirty` 被拒：编辑器声明为 `readonly`、插件未获授 `editor.write_document`，或会话不是编辑器 surface。 |
| `PLUGIN_EDITOR_WRITE_CONFLICT` | 否 | 保存时磁盘文件已被外部修改（大小 / 修改时间 / sha256 与打开或上次保存时不一致），宿主不覆盖；用户需重新打开文件后再改。 |

## 21. Office 保存与版本（office）

0.4.5 任务四十五（45-1）补登记。覆盖编辑器人工保存（`office_save_pptx` / `office_save_docx` / `office_save_xlsx`）、解析（`office_*_inspect`）与版本列表 / 恢复（`office_version_list` / `office_version_list_all` / `office_version_restore`），经 `SerializableError` 返回，tier 均为 warn。常量定义在 `src-tauri/src/office_worker/types.rs::codes` 与 `src-tauri/src/commands/office_version.rs::codes`，前端镜像在 `src/platform/officeErrorCodes.ts`（由 `errorCodes.ts` 展开）。保存失败的文案键为 `editor:office.save.error*`，映射在 `src/features/office-save/officeSaveService.ts::describeOfficeSaveError`；文件超过读取上限沿用 `FS_FILE_TOO_LARGE`。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `OFFICE_WORKER_UNAVAILABLE` | 是 | office-worker 进程拉不起来或已退出（运行时缺失 / 启动失败）。前端提示「Office 处理组件暂时不可用」，未保存修改保留，可稍后再存。 |
| `OFFICE_WORKER_REQUEST_FAILED` | 否 | worker 处理请求失败（解析或应用 ChangeSet 出错、超时）。前端同上提示，未保存修改保留。 |
| `OFFICE_INVALID_PAYLOAD` | 否 | 请求体不合法：data URL 解不开、ChangeSet 与文档类型不符等。前端提示「改动内容无法应用到该文件」。 |
| `OFFICE_IO_FAILED` | 否 | 读写原文件失败（被其他程序占用、无写权限、磁盘满）。前端提示「无法写入文件」，未保存修改保留。 |
| `OFFICE_PATH_DENIED` | 否 | xlsx 会话（`office_xlsx_open`，Excel Canvas）：路径被文件安全网关拒绝，且原因只是受限访问范围下不在工作区和白名单内（网关三层决策为 Ask）。私有目录（`.sd` / `.stabledge`）、产品目录、`..`、系统禁区等其余拒绝仍返回 `OFFICE_IO_FAILED`。判定在 `src-tauri/src/office_worker/xlsx_session.rs::open_path_error`。前端静默改用旧编辑器打开，不提示。 |
| `OFFICE_VERSION_FAILED` | 否 | 版本列表 / 恢复失败：版本缓存读写出错、目标版本不存在、恢复前快照（`pre_restore`）失败；或路径被文件安全网关拒绝（与编辑器打开 / 保存同一道门：列表走 `FileSecurityGuard::validate_path`，恢复走 `validate_write_target`，按全局访问范围判定，消息带网关原因）。快照失败时不覆盖原文件。前端在版本下拉里显示原因。终端桥也会返回：`office.versions.list` / `office.versions.restore`（终端命令 `/doc versions` / `/doc restore`，支2b）走同一份主体。 |
| `OFFICE_PRE_WRITE_BASELINE_FAILED` | 否 | Agent 经 office-worker 写 docx / pptx / xlsx 前，记写前基线（`pre_write` 版本）失败（版本缓存目录建不出来、复制快照失败、磁盘满等）。为不丢原内容，本次**不写入**文件，也不进 edit_cache；原因经 `/secure/office/*/save` 的 400 响应回到工具结果（`office_docx error: …`）。常量在 `src-tauri/src/office_version/codes.rs`。 |

**worker 结构化错误码**（45-2 起）：office-worker 失败响应形如 `{id, ok:false, error, code?}`，`code` 由 `office-worker/worker-errors.mjs::OFFICE_WORKER_ERROR`（抛 `OfficeWorkerError`）给出；宿主 `src-tauri/src/office_worker/worker_codes.rs::resolve_worker_error_code` **只透传下表登记的码**，未登记或不带 `code` 一律归为 `OFFICE_WORKER_REQUEST_FAILED`。Agent 经 `/secure/office/*/save` 写入时，这些码随 400 响应回到工具结果；**定位失败不写文件、不记版本，也不会返回 success**。xlsx 由 `office(action="apply_changes", kind="xlsx")` 经 `/secure/office/xlsx/save` 写入，错误码出现在工具结果 `office xlsx apply_changes error: …[CODE]…` 中。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `OFFICE_TARGET_NOT_FOUND` | 否 | ChangeSet 定位目标不存在（PPT 形状 / 段落 / run、Word 段落等）。整批 op 不落盘。 |
| `OFFICE_OP_UNSUPPORTED` | 否 | op.kind 不属于该文档类型或尚未实现。整批 op 不落盘。xlsx 另有 sidecar 预检：op 不在 worker 能力位（`/secure/office/xlsx/caps` → `xlsx.capabilities` 的 `ops`，附录 A.8；问不到按旧路径 5 种）里时，`office_xlsx_tool` 不调宿主，直接返回 `[OFFICE_OP_UNSUPPORTED]`。 |
| `OFFICE_SHEET_NOT_FOUND` | 否 | xlsx：`sheet_id` / `sheet_name` 对应的工作表不存在。 |
| `OFFICE_CELL_REF_INVALID` | 否 | xlsx：单元格地址不合法（应形如 `B3`，列 ≤ XFD、行 ≤ 1048576）。 |
| `OFFICE_SHEET_NAME_INVALID` | 否 | xlsx：新增工作表名为空、超过 31 字符、含 `\ / ? * [ ] :` 或与现有工作表重名（不区分大小写）。 |
| `OFFICE_SHEET_DELETE_LAST` | 否 | xlsx：工作簿只剩一张工作表时不能删除。 |
| `OFFICE_OP_INVALID` | 否 | op 参数不合法（缺必填字段、空公式等）。整批 op 不落盘。 |
| `OFFICE_REVISION_MISMATCH` | 否 | docx：逐条接受 / 拒绝修订（`docx_accept_revision` / `docx_reject_revision`）时，传入的修订（key / 位置 / 类型 / 作者 / 日期 / w:id）与重新扫描的结果对不上，需重新 inspect 后再操作。整批 op 不落盘。 |
| `OFFICE_WRITE_VALIDATION_FAILED` | 否 | docx：批注 / 修订写入后自检不通过（XML 不良构或含非法字符、w:id 重复、批注锚点或移动区间不成对）。只报本次写入新引入的问题；整批 op 不落盘。 |
| `OFFICE_XLSX_SESSION_GONE` | 是 | xlsx 会话（`office_xlsx_*` 命令，0.4.5 Excel Canvas）：sessionId 不在 worker 会话表里（空闲超时被关、worker 重启）。前端自动重开会话并重放草稿日志，用户无感。 |
| `OFFICE_XLSX_TOO_LARGE` | 否 | xlsx 会话：工作表大到无法在应用内打开（行索引超过 2^32−1 字节偏移等）。超过 1 GB 的表本身不再报这个码，改为落盘副本按需读（批 4）。前端提示用外部程序打开。 |
| `OFFICE_XLSX_ZIP_CORRUPT` | 否 | xlsx 会话：zip 结构损坏（找不到中央目录、签名不对、条目越界），或条目解压后 CRC / 长度和目录记录不符。worker `zip-read.mjs` 抛：`read()` 当场抛，`readStream()` 在最后一块之后抛（已吐出的块调用方要作废）。前端提示文件已损坏，不重试。 |
| `OFFICE_XLSX_NOT_IMPLEMENTED` | 否 | xlsx 会话：请求的 query kind 或会话能力还没有登记处理器（分批合入期间出现）。前端按「暂不支持」处理，不重试。 |
| `OFFICE_DOC_PROTECTED` | 否 | docx：跨段替换（`docx_replace_range`）时文档开了强制编辑保护（`word/settings.xml` 的 `w:documentProtection`，`w:enforcement` 为 1 / true / on 且 `w:edit` 不是 none）。只有保护类型是 `trackedChanges` 且本次写成修订时放行，其余（只读、仅批注、仅窗体等）一律拒绝，整批 op 不落盘。 |
| `OFFICE_OP_REQUIRES_APPROVAL` | 否 | docx：Agent 经 `/secure/office/docx/save` 发了需要用户单独审批的 op（`docx_accept_all_revisions` / `docx_reject_all_revisions` / `docx_delete_comment`，用户 Q-44）。宿主在 Agent 入口自产（不经 worker，不在透传表里），混有一个就整批拒绝、不读写文件；集合是 `security/server/routes/office_agent_policy.rs::AGENT_APPROVAL_REQUIRED_DOCX_OPS`。第 5 期起 sidecar 先经 `/secure/office/docx/approval` 登记一次性票据（`security/approval_ticket/office_docx.rs`）并弹单次审批卡，保存时带 `approval{approval_id, thread_id}` 核销；票据缺失 / 待答 / 被拒 / 过期 / 已用 / 对话、路径或 ChangeSet 摘要不符时同样出此码，message 带 `reason=approval_*`。sidecar 在用户拒绝、超时、无人值守时也以 `Error: [OFFICE_OP_REQUIRES_APPROVAL]` 开头回给模型（不发保存请求）。用户经 `office_save_docx` 保存不受影响。 |
| `OFFICE_XLSX_BASE_CHANGED` | 否 | xlsx：编辑器保存（`office_save_xlsx`）带的底稿指纹 `base_hash`（打开时整份文件的 SHA-256，小写十六进制）和磁盘当前内容不一致，说明打开后文件被 Agent 或别的程序改过（文件被删也算）。宿主自产（`office_worker/xlsx_save_output.rs`，不经 worker，不在透传表里）：调 worker 前核一次、写盘前再核一次，不一致整批不写、不记基线和版本。前端显示 Agent 改动横幅（合并 / 放弃 / 查看冲突），未保存修改保留。Agent 保存不传 `base_hash`，不受影响。 |

## 22. IM 渠道 provider 错误码（channel connector）

远端控制各 IM 渠道（Discord、QQ、企业微信、Slack 等）的 provider 错误码统一登记在本节，后续渠道按小节追加。目前收录 0.4.5 任务三十（Discord）与任务三十二（QQ 见 §22.1，企业微信见 §22.2）以及 Slack（§22.3）新增的码；既有的 `CHANNEL_CONFIG_INVALID`、`CHANNEL_SEND_*` 等仍以 `src-tauri/src/channel/` 各模块常量为准。

前三个 `CHANNEL_PROVIDER_*` 是**通用**码（不带渠道名），由连接器在 `degrade` 状态帧的 `error_code` 上报，宿主经 `channel_connector_status` 原样带给前端；设置页「最近错误」按 `src/features/remote-control/channelErrors.ts` 映射为可读文案。同一个码连接器只上报一次，恢复后清零。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `CHANNEL_PROXY_URL_INVALID` | 宿主命令 `channel_config_set` / `channel_account_create`（`channel/proxy_url.rs`）；连接器 `degrade`（`connector_app/net_proxy.py`） | 否 | 账号 `proxy_url` 不可用：scheme 不是 http / https / socks5、缺主机、URL 里带用户名或密码、超过 512 字符；或 socks5 地址但连接器缺 SOCKS 依赖（`socksio` / `python-socks`）。宿主保存时拒绝；连接器侧该账号被跳过，其余账号照常启动。 |
| `CHANNEL_PROVIDER_AUTH_FAILED` | 连接器 `degrade`；出站 ACK `error_code` | 否 | 平台拒绝凭据（Discord：`GET /gateway/bot` 401 或 Gateway 关闭码 4004）。连接器按 10 分钟间隔低频重试，用户换令牌后重启连接器即恢复。发文件时映射为 `SEND_FILE_AUTH_EXPIRED`。 |
| `CHANNEL_PROVIDER_NETWORK_UNREACHABLE` | 连接器 `degrade` | 是 | 连不上平台（DNS / TCP / TLS / 代理握手失败或超时）。与凭据错误区分开，提示检查网络或代理；连接器指数退避（1s 起，上限 60s）自动重连。 |
| `CHANNEL_PROVIDER_INTENT_MISSING` | 连接器 `degrade` | 否 | 平台后台未开启所需特权权限（Discord：Gateway 关闭码 4014，Message Content Intent 未开）。连接器降级为不含该 intent 继续在线，但读不到消息正文。 |
| `CHANNEL_PROVIDER_DISCORD_ERROR` | 出站 ACK `error_code` | 视情况 | Discord REST 发送 / 编辑失败（非 401、非限流耗尽的 4xx/5xx）。 |
| `CHANNEL_PROVIDER_DISCORD_UPLOAD_FAILED` | 出站 ACK `error_code` | 否 | 附件上传失败或超过 10 MiB 上限；宿主映射为 `SEND_FILE_UPLOAD_REJECTED`。 |
| `CHANNEL_PROVIDER_DISCORD_DOWNLOAD_FAILED` | 入站附件 | 是 | 下载入站附件（`cdn.discordapp.com`）失败；该附件转成 `unsupported` 说明交给 agent。 |

### 22.1 QQ（0.4.5 任务三十二）

常量分别在 `python/connector_app/providers/qq_api.py`、`providers/qq.py`。宿主 `src-tauri/src/channel/outbound_attachment/send_file_failure.rs` 把其中三个映射为 `send_file` 的通用失败原因；`channel/delivery_notice.rs::NOTICE_CODES` 决定哪些码会弹投递提示（`docs/events.md` §2.45 `channel_delivery_notice`）。设置页「最近错误」先按 `channelErrors.ts` 的通用码映射，其余按 `kb:channel.errorCode.<CODE>` 显示文案（`settings/tabs/remote-control/channelErrorText.ts`），没登记文案时显示原码。末三行是不带渠道名的通用码，由 QQ 首先使用。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `CHANNEL_PROVIDER_QQ_AUTH` | 连接器 `degrade`；出站 ACK `error_code` | 否 | 用 AppID / AppSecret 换 access token 被拒（凭据错误或 AppSecret 已重置）；网关侧以 `degraded` 上报并停止重连。发文件时映射为 `SEND_FILE_AUTH_EXPIRED`。 |
| `CHANNEL_PROVIDER_QQ_ERROR` | 出站 ACK `error_code` | 否 | QQ OpenAPI 返回其他业务错误（含审核拦截、频率限制以外的 4xx）。 |
| `CHANNEL_PROVIDER_QQ_UPLOAD_FAILED` | 出站 ACK `error_code` | 否 | 富媒体上传（`/v2/{users,groups}/{openid}/files`）失败。宿主映射为 `SEND_FILE_UPLOAD_REJECTED`。 |
| `CHANNEL_PROVIDER_QQ_MEDIA_TOO_LARGE` | 出站 ACK `error_code` | 否 | 附件超过单次上传上限 5 MB（不做分片上传）。宿主映射为 `SEND_FILE_TOO_LARGE`；`outbound_attachment/limits.rs` 的 `QQ_MAX_MEDIA_BYTES` 也会提前拦截。 |
| `CHANNEL_PROVIDER_QQ_DOWNLOAD_FAILED` | 入站附件 | 是 | 入站附件从 QQ CDN 下载失败；消息正文照常转发，附件丢弃。 |
| `CHANNEL_REPLY_WINDOW_EXPIRED` | 出站 ACK `error_code` | 否 | 通用码：平台只允许在对方消息后一段时间内被动回复，窗口已过（QQ 单聊 60 分钟、群 / 频道 5 分钟，留 10 秒余量）。触发投递提示。 |
| `CHANNEL_REPLY_QUOTA_EXHAUSTED` | 出站 ACK `error_code` | 否 | 通用码：同一条入站消息可被动回复的次数已用完（QQ 单聊 4 次、群 5 次）。触发投递提示。 |
| `CHANNEL_ATTACHMENT_UNSUPPORTED` | 出站 ACK `error_code` | 否 | 渠道或该会话类型不支持这种附件（如 QQ 频道发文件、Telegram 未实现附件）。基类 `providers/base.py` 已有，此处补登记。 |

### 22.2 企业微信（0.4.5 任务三十二）

常量在 `python/connector_app/providers/wecom_constants.py`。状态类码出现在连接器 `degrade` 状态帧（`status.error_code`，设置页远端控制卡片显示），回执类码出现在出站 ACK `error_code`（宿主经 `send_file_failure.rs` / `outbound_text.rs` 收敛成静态码）。长连接与代理拨号见 `python/connector_app/wecom_stream.py`、`net_proxy.py`；连上后连接器发 `healthy` 清掉旧错误（`registry.make_context` 的 `recover`）。前三行是 §22 已登记的通用码在企业微信上的具体含义。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `CHANNEL_PROVIDER_AUTH_FAILED` | 连接器 `degrade` | 否（改凭据后重启连接器） | 通用码。企业微信是 `aibot_subscribe` 回执 `errcode != 0`（Bot ID / Secret 错或机器人没开 API 长连接）。连接器按 1s→30s 指数退避重试，连续 5 次后暂停 1 小时。 |
| `CHANNEL_PROVIDER_NETWORK_UNREACHABLE` | 连接器 `degrade` | 是（自动重连） | 通用码。连不到平台（DNS、TLS、拒绝连接、超时，或订阅回执前连接就断了）。按 1s→30s 指数退避重连。连接走账号的 `proxy_url`，未配置时跟随系统代理（环境变量与 Windows 注册表）。 |
| `CHANNEL_PROVIDER_TRANSPORT_FAILED` | 连接器 `degrade`；出站 ACK `error_code` | 是 | 通用码：连接器本地故障，既不是凭据被拒也不是网络不可达（拨号时抛出非网络类异常，或投递时 adapter 意外抛错）。企业微信用它把本地 bug 与 `NETWORK_UNREACHABLE` 区分开。 |
| `CHANNEL_PROVIDER_WECOM_SUPERSEDED` | 连接器 `degrade` | 否 | 同一个企业微信机器人在别处建立了新的长连接，平台推送 `disconnected_event` 把本机踢下线。连接器不再重连（重连只会把对方再踢掉，两边轮流掉线）；停掉另一处后在设置页重启连接器。 |
| `CHANNEL_PROVIDER_WECOM_RATE_LIMITED` | 出站 ACK `error_code` | 是 | 该会话超过平台限额（回复 + 推送合计每会话 30 条/分钟），本地计数拦下或平台回 `45009` / `45033`。中途的流式刷新帧在额度紧张时直接跳过并回 delivered，不报此码。 |
| `CHANNEL_PROVIDER_WECOM_UPLOAD_FAILED` | 出站 ACK `error_code` | 否 | 出站附件上传失败：超过 50 MB（512 KB × 100 片）、`aibot_upload_media_*` 任一步被拒、或没拿到 `media_id`。宿主映射成 `SEND_FILE_UPLOAD_REJECTED`；`outbound_attachment/limits.rs` 按图片 10 MB / 文件 20 MB 先行拦截。 |
| `CHANNEL_PROVIDER_WECOM_DOWNLOAD_FAILED` | 入站附件（连接器 stderr） | 否 | 入站图片 / 文件下载失败（URL 5 分钟有效，过期或非 2xx）。附件从事件里摘掉，其余照常上送。 |
| `CHANNEL_PROVIDER_WECOM_ERROR` | 出站 ACK `error_code` | 否 | 平台拒收了一条消息（非限速类 `errcode`）。用回调 `req_id` 回复被拒时连接器先改走 `aibot_send_msg` 主动推送，推送也被拒才报此码。 |

### 22.3 Slack（0.4.5 任务三十）

常量在 `python/connector_app/providers/slack_api.py`（调用结果分类 `classify_failure`）、`providers/slack.py`（入站过滤）；宿主侧凭据形状校验在 `src-tauri/src/channel/secret_shape.rs`。Socket Mode 长连接见 `providers/slack_socket.py`，账号由 `registry.BUILDERS["slack"]` → `slack_account.from_context` 装配；断线后再收到 `hello` 时经 `registry.make_context` 的 `recover` 发 `healthy` 清掉旧错误。Slack 的码一律不带渠道名：前四行是 §22 已登记的通用码在 Slack 上的具体含义，其余是 Slack 首先使用的新通用码。设置页「最近错误」先按 `channelErrors.ts` 映射，再按 `src/features/remote-control/channelErrorLabel.ts`（`kb:channel.errorCode.<camelCase>`，括号里保留原码），最后按 `channelErrorText.ts` 的 `kb:channel.errorCode.<CODE>`，都没有时显示原码。宿主 `send_file_failure.rs` 把 `CHANNEL_PROVIDER_UPLOAD_FAILED` 映射为 `SEND_FILE_UPLOAD_REJECTED`。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `CHANNEL_PROXY_URL_INVALID` | 宿主命令；连接器 `degrade`（`connector_app/net_proxy.py`） | 否 | 通用码，含义同 §22。Slack 账号同样不会在代理不可用时悄悄改成直连：该账号被跳过，其余账号照常启动。 |
| `CHANNEL_PROVIDER_AUTH_FAILED` | 连接器 `degrade`；出站 ACK | 否 | 通用码。Slack：`invalid_auth` / `not_authed` / `token_revoked` / `account_inactive`。连接器低频重试（15 分钟），换令牌后重启连接器即恢复。发文件时映射为 `SEND_FILE_AUTH_EXPIRED`。 |
| `CHANNEL_PROVIDER_NETWORK_UNREACHABLE` | 连接器 `degrade` | 是 | 通用码。连不上 Slack（DNS / TCP / TLS / 代理握手失败或超时）；指数退避（1s 起，上限 60s）自动重连。 |
| `CHANNEL_PROVIDER_TRANSPORT_FAILED` | 连接器 `degrade` | 是 | 通用码。连上了但连接异常中断或握手响应不合规（非网络、非凭据）；按退避重连。 |
| `CHANNEL_SECRET_INVALID` | 宿主命令 `channel_secret_set` / `channel_account_create`（`channel/secret_shape.rs`） | 否 | 凭据形状不对。Slack 槽位必须是 JSON 对象 `{"app_token": "xapp-…", "bot_token": "xoxb-…"}`；其余渠道不做形状校验。空串表示清除凭据，直接放行。 |
| `CHANNEL_PROVIDER_CREDENTIAL_INVALID` | 连接器 `degrade` | 否 | 连接器拿到的凭据解析不出所需字段（Slack：缺 `app_token` / `bot_token` 或前缀不对）。宿主保存时已校验，出现它说明钥匙串内容被外部改坏；该账号不启动。 |
| `CHANNEL_PROVIDER_SCOPE_MISSING` | 出站 ACK；连接器 `degrade` | 否 | 平台应用缺少所需权限（Slack：`missing_scope`，常见于令牌缺 `connections:write` 或 bot 缺 `chat:write` / `files:write`）。需在平台后台补权限并重装应用。 |
| `CHANNEL_PROVIDER_NOT_IN_CHANNEL` | 出站 ACK | 否 | 机器人不在目标会话里（Slack：`not_in_channel` / `channel_not_found` / `is_archived`）。需先把机器人邀请进频道。 |
| `CHANNEL_PROVIDER_RATE_LIMITED` | 出站 ACK | 是 | 平台限流。`Retry-After` ≤ 10 秒时连接器原地等一次重试；更长则本次投递失败，交宿主 outbox 稍后重试。 |
| `CHANNEL_PROVIDER_REJECTED` | 出站 ACK | 视情况 | 平台拒绝本次调用的其余情况（非 2xx 或 `ok: false` 且不属于上面几类），`retryable` 随 HTTP 状态。 |
| `CHANNEL_PROVIDER_UPLOAD_FAILED` | 出站 ACK | 否 | 附件上传失败（Slack 两段式上传任一步失败）或超过平台上限（30 MB，`outbound_attachment/limits.rs` 的 `SLACK_MAX_FILE_BYTES` 先行拦截）；宿主映射为 `SEND_FILE_UPLOAD_REJECTED`。 |
| `CHANNEL_PROVIDER_DOWNLOAD_FAILED` | 入站附件 | 是 | 下载入站附件失败（Slack `url_private`，带 bot 令牌，且只认 `https://`）；该附件转成 `unsupported` 说明交给 agent。 |
| `CHANNEL_PROVIDER_SELF_MESSAGE` | 连接器内部（不上报） | — | 入站事件是本机器人自己发的，丢弃，防止自问自答。 |
| `CHANNEL_PROVIDER_EVENT_IGNORED` | 连接器内部（不上报） | — | 不关心的事件类型或子类型（编辑、入群等），确认 envelope 后丢弃。 |
| `CHANNEL_PROVIDER_PAYLOAD_INVALID` | 连接器内部（不上报） | — | 平台事件缺必需字段，确认 envelope 后丢弃，记一条脱敏日志。 |

### 22.4 飞书（Q148 多账号收消息、Q118 历史补拉）

飞书收消息走官方 SDK `lark-oapi` 的长连接。SDK 把事件循环放在模块级全局变量里，一个解释器只能跑一条长连接，所以连接器给**每个飞书账号起一个收消息子进程**（`python/connector_app/lark_worker.py`，由 `lark_supervisor.py` 管理）。子进程只通过私有管道把事件交回连接器，宿主 stdout 上的帧仍只有连接器一个写者；`normalize`（含 `mentioned` 判断）、补拉与发送都在连接器进程里按账号的 `LarkAdapter` 完成。子进程相关的状态帧额外带 `provider: "lark"` 和 `account_id`，宿主据此按账号记录（`channel_account_inbound_status`），设置页在对应账号卡片上显示「该飞书账号未建立收消息连接」。账号连上后发 `healthy`（同样带 `account_id`）清掉该账号的错误。出站是普通 REST，不受子进程相关的码影响。

常量在 `python/connector_app/providers/lark_constants.py`（飞书）、`providers/base.py` 与 `connector_app/backfill.py`（补拉通用码）。补拉相关的码出现在 `kind=backfill` 结果帧的 `error_code`（协议 `protocol/channel-v1/backfill-result.schema.json`），`retryable` 由连接器给出；宿主对**任何** provider 的补拉都按失败关闭处理：结果不是 `completed` 就不推进游标。`CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED` 走现有 `degrade` 状态帧（设置页账号状态「最近错误」），取到机器人身份后连接器发 `healthy` 清掉（只清自己报过的）。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `CHANNEL_PROVIDER_LARK_CONNECT_FAILED` | 子进程（经连接器 `degraded`，带 `account_id`） | 是（有限次） | SDK 建连失败：App ID / App Secret 错、应用没开长连接权限或网络不通。连接器按 5s / 30s / 120s 退避重启该账号的子进程，最多 3 次；曾经连上过则重新计数。只影响这一个账号。 |
| `CHANNEL_PROVIDER_LARK_SDK_MISSING` | 子进程（经连接器 `degraded`，带 `account_id`） | 否 | 子进程里导不进 `lark_oapi`（打包漏依赖）。不重启，重启也装不上包；`--self-check` 会在打包时拦下这种情况。 |
| `CHANNEL_PROVIDER_LARK_INBOUND_FAILED` | 连接器 `degraded`（带 `account_id`） | 是（有限次） | 该账号的收消息子进程起不来、读不到凭据、无故退出或报了无法识别的码。退避与次数同 `LARK_CONNECT_FAILED`。 |
| `CHANNEL_PROVIDER_LARK_SINGLE_ACCOUNT` | 旧版连接器 `degraded` | 否 | **已废弃（Q148）**：旧版连接器每进程只允许一个飞书长连接，第二个起的飞书账号报此码、只能发不能收。新版不再产生；保留登记是因为旧版连接器仍可能上报。 |
| `CHANNEL_PROVIDER_LARK_AUTH_FAILED` | 连接器 `degrade`；出站 ACK；补拉结果帧 | 否 | 取 tenant_access_token 被拒（App ID / App Secret 错或应用已停用）。补拉时连 token 都拿不到也报此码。 |
| `CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED` | 连接器 `degrade` | 是（自动） | `GET /bot/v3/info` 取不到机器人 open_id。此时群消息**不带** `message.mentioned`，宿主对 Lark（`reports_mention` 能力由宿主静态表判定）按失败关闭：群里不跑远端对话，私聊不受影响。连接器按 1s / 5s / 30s 后转 10 分钟低频重试，只报一次。 |
| `CHANNEL_PROVIDER_LARK_BACKFILL_SCOPE_MISSING` | 补拉结果帧 | 否 | 列表接口缺权限（业务码 99991672 / 99991679 / 230027）。群消息补拉需要 `im:message.group_msg`；需在开放平台补权限并发布版本。 |
| `CHANNEL_PROVIDER_LARK_BACKFILL_RATE_LIMITED` | 补拉结果帧 | 是 | 被限流（HTTP 429，或 HTTP 400 带业务码 230020 / 99991400）。已上送的消息照常计数，宿主稍后从原 `since_ms` 重拉。 |
| `CHANNEL_PROVIDER_LARK_BACKFILL_SECRET_CHAT` | 补拉结果帧 | 否 | 保密群不允许读历史（业务码 231203）。该会话只能靠实时推送。 |
| `CHANNEL_PROVIDER_LARK_BACKFILL_BOT_NOT_IN_CHAT` | 补拉结果帧 | 否 | 补拉的会话里没有本机器人（飞书业务码 230002）。需先把机器人拉进群；重试无用。设置页文案由宿主（A 线）给出。 |
| `CHANNEL_PROVIDER_LARK_BACKFILL_FAILED` | 补拉结果帧 | 视情况（5xx 是） | 列表接口的其他失败。 |
| `CHANNEL_PROVIDER_LARK_ERROR_<code>` / `_HTTP_<status>` | 出站 ACK | 视情况（限流、5xx 是） | 发送 / 回复 / 编辑被拒，后缀是飞书业务码或 HTTP 状态。限流（HTTP 429，或 HTTP 400 带 230020 / 99991400）时连接器先原地等 `SEND_RATE_LIMIT_BACKOFF_SECONDS`（1 秒）重试一次（带同一个 `uuid`，不会重复），仍被限流才回 `retryable=true`，交宿主 outbox 稍后重试。挂在原消息下回复（`/reply`）遇到原消息回复不了（230011 已撤回 / 230110 已删除 / 230050 不可见 / 230111 定时删除；以及只在话题回复时出现、当前实现不会触发的 230071 / 230072）时连接器先改发到会话（同一个 `uuid`），改发也失败才报此码。 |
| `CHANNEL_PROVIDER_LARK_BOT_SENDER_UNMAPPED` | 连接器内部（不上报） | — | 机器人发来的消息里找不到 app_id，无法排除是本机器人自己：丢弃（防自问自答）。 |
| `CHANNEL_PROVIDER_LARK_BOT_SENDER_TAP_UNAVAILABLE` | 子进程（经连接器 `degraded`，带 `account_id`） | 否 | 机器人消息识别不可用：当前 lark-oapi 里找不到连接器包住的分发入口（`EventDispatcherHandler._do_without_validation`），长连接拿不到原始 JSON，机器人发送者的 app_id 补不回来。此时所有机器人发来的消息都按 `BOT_SENDER_UNMAPPED` 保守丢弃，用户消息照常处理（子进程不退出，连上后该账号仍保持这条降级）。每个账号只报一次；需按 `python/requirements*.txt` 里锁定的 lark-oapi 版本重新打包连接器。 |
| `CHANNEL_BACKFILL_UNSUPPORTED` | 补拉结果帧 | 否 | 通用码：该 provider 没有历史补拉（目前只有 Lark 实现）。 |
| `CHANNEL_BACKFILL_INVALID` | 补拉结果帧 | 否 | 通用码：`backfill` 控制帧 payload 不符合 `ChannelBackfillRequest`（`schema_version`、空 id、负数、`max_pages < 1` 等）。结果帧尽量带回原 `request_id`。 |
| `CHANNEL_ACCOUNT_UNKNOWN` | 补拉结果帧 | 否 | 请求里的 `account_id` 不是本连接器已启动的账号。 |
| `CHANNEL_PROVIDER_TRANSPORT_FAILED` | 补拉结果帧 | 是 | 通用码（§22.2）：补拉过程中 adapter 意外抛错（本地故障）。 |

### 22.5 账号这次没跑起来的原因（远端控制页 UI 稿 v4，0.4.5）

常量在 `src-tauri/src/channel/codes.rs`，由 `channel/account_skip.rs` 记账：`commands/connector.rs::start_payload` 拼启动帧时把没带上的启用账号连同原因整份替换进账本。原因在 `accounts_with_credentials` 里、`load_scoped_channel_secret` 回退读旧键并迁移**之后**才判定（企业身份按 `keyring_channel.rs::legacy_channel_keys` 的条件回退），回退能读到的账号照常进启动帧、不记账；`autostart` / `channel_connector_start` 启动连接器失败时，给带进启动帧的账号补记 `START_FAILED`（已有更具体原因的不覆盖）；总开关关闭（`autostart` 或 `persist_config`）时清空。账本经 `channel_account_inbound_status` 与 §22.4 的按账号收消息状态一并返回，结构仍是 `AccountInboundStatus`，原因放在 `error_code`。前端镜像在 `src/platform/channelAccountErrorCodes.ts`，`src/features/remote-control/accountHealth.ts` 按码给账号卡片标「要处理 / 连不上」并配处理按钮，状态条据此显示「启动失败 · N 个账号要处理」。这些码只用于展示，不进 `SerializableError`，也不参与放行判断。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `CHANNEL_ACCOUNT_CREDENTIAL_MISSING` | 宿主 `account_skip`（经 `channel_account_inbound_status`） | 否（录入凭据后重启连接器） | 账号已启用，回退读旧键之后系统钥匙串里仍没有它的凭据（从没录过或已被清除），启动帧没带它。卡片标「要处理」，按钮「更新凭据」（扫码渠道为「重新扫码」）。前端在凭据存在性已变为「有」时以现状为准，不再显示该码。 |
| `CHANNEL_ACCOUNT_NEEDS_REAUTH` | 宿主 `account_skip`（经 `channel_account_inbound_status`） | 否（重新录入 / 重新扫码） | 凭据录过，但当前身份读不到：回退读旧键之后凭据登记表（`security/credential_registry.rs`）仍把该账号标为 `needs_reauth`，或读钥匙串出错。卡片标「要处理」，按钮同上。 |
| `CHANNEL_ACCOUNT_START_FAILED` | 宿主 `account_skip`（经 `channel_account_inbound_status`） | 是（状态条「立即重试」） | 凭据齐全、已带进启动帧，但连接器进程没能启动（`lifecycle.start` 返回错误，整体码见 `CHANNEL_CONNECTOR_START_FAILED`）。卡片标「连不上」，不配按钮；下一次成功拼启动帧时清掉。 |

### 22.6 微信重新扫码（命令错误码）

0.4.5 新增。`channel_wechat_account_reauthorize`（`src-tauri/src/channel/wechat_reauth.rs`）从已有微信卡片重新扫码时，按卡片的 `account_id` 原位换凭据，经 `SerializableError` 返回。常量定义在 `src-tauri/src/channel/codes.rs`，前端镜像在 `src/features/remote-control/WechatReauthDialog.tsx`（`REAUTH_IDENTITY_CHANGED`，旧名 `LEGACY_WECHAT_REAUTH_IDENTITY_CHANGED`）。其余失败沿用 `CHANNEL_WECHAT_NO_SESSION`、`CHANNEL_SECRET_SAVE_FAILED`、`CHANNEL_CONFIG_SAVE_FAILED`、`CHANNEL_ACCOUNT_UNKNOWN`：新凭据写不进钥匙串时配置和旧凭据都不变；配置落盘失败时写回旧凭据。

| 错误码 | 来源 | 可重试 | 语义与处理 |
| --- | --- | --- | --- |
| `CHANNEL_WECHAT_REAUTH_IDENTITY_CHANGED` | — | — | **旧名**：0.4.6 起宿主改发 `CHANNEL_REAUTH_IDENTITY_CHANGED`，不再产生这个码；图形版和终端客户端仍认一个版本，含义同下一行。 |
| `CHANNEL_REAUTH_IDENTITY_CHANGED` | 宿主 `wechat_reauth`、`qr_login_core` | 否（由用户二选一） | 0.4.6 起的通用码名（不带渠道名）。扫码人与原账号不是同一个微信号（先比旧凭据 JSON 里记下的 `user_id`；旧凭据没记时看原账号会话名单里有没有扫码人）。这次扫到的凭据暂存在扫码会话里，有效期 `WECHAT_CONFIRMED_HOLD_TTL`（10 分钟），且只给发起扫码的那张卡片用。前端给「替换这张卡片」（以 `confirm_identity_change = true` 重调）或「新增一张」（改调 `channel_wechat_account_create`，不再扫码）；取消即调 `channel_wechat_qr_cancel` 丢掉暂存凭据。 |

## 23. HTML 预览注释（html_annotation）

0.4.5 §2.28 新增。覆盖 `html_annotation_capture`（对主 WebView 做原生快照，按注释元素的视口坐标裁切、缩放、编 JPEG，存进 `{thread_id}/in/`），经 `SerializableError` 返回，tier 均为 warn。常量定义在 `src-tauri/src/html_annotation/mod.rs`，前端镜像在 `src/platform/htmlAnnotationErrorCodes.ts`。截图只是注释的附带信息：前端遇到下列任一错误码都**不弹错**，只是不带截图，注释照常发出（`_TOO_LARGE` 先降质量重试一次）。单张上限 `HTML_ANNOTATION_SHOT_MAX_BYTES`（512 KiB）、长边上限 `HTML_ANNOTATION_SHOT_MAX_EDGE_PX`（1600）由 `protocol/html-annotation-v1` 生成。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `HTML_ANNOTATION_CAPTURE_UNSUPPORTED` | 否 | 当前平台没有 WebView 原生快照（非 Windows）。前端静默跳过截图。 |
| `HTML_ANNOTATION_CAPTURE_FAILED` | 快照超时为是，其余否 | 快照、PNG 解码、JPEG 编码或写附件失败。前端跳过截图。 |
| `HTML_ANNOTATION_CAPTURE_TOO_LARGE` | 否 | 编码后超过单张上限。前端用更低质量重试一次，仍超限则不带截图。 |
| `HTML_ANNOTATION_INVALID_REGION` | 否 | `thread_id` 含路径分隔符或为空，或截图区域尺寸非正、非有限数、整块落在画面外。 |

## 24. e2e 数据根覆盖（data_root）

覆盖变量 `STABLEDGE_E2E_DATA_DIR` 的启动期判定（`src-tauri/src/storage/data_root.rs`），常量在 `src-tauri/src/storage/data_root/codes.rs`。两个码都发生在 Tauri 启动之前，不进 IPC envelope，也没有前端镜像。说明见 `e2e/README.md`「独立数据目录」。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `E2E_DATA_DIR_REJECTED` | warn | 结构化日志（host.log） | 设了变量但当前构建不允许覆盖：release 构建、release 渠道，或非 dev 渠道且未带 e2e 标记。变量被忽略，继续用正式数据根。 |
| `E2E_DATA_DIR_INVALID` | fatal | stderr + 进程退出码 78 | 允许覆盖但值不可用：空、相对路径、上级目录不存在、指向文件或文件系统根。拒绝启动，不回落到正式数据根。 |

## 25. 项目文件监听（fs_watch）

0.4.5 任务 34-4 新增，常量在 `src-tauri/src/fs_watch/codes.rs`。监听本身失败（路径不存在、越界、句柄耗尽、超出数量上限、notify 报错）**不报错**，只把根放进 `fs_watch_track_roots` 返回的 `skipped`，或推一条 `stopped` 事件（见 `docs/events.md` §2.46），前端照原方式刷新。下表只有命令执行层面的失败，前端不弹错，没有前端镜像。

| code | tier | 可重试 | 说明 |
| --- | --- | --- | --- |
| `FS_WATCH_TRACK_FAILED` | warn | 是（下次工作区切换自然重试） | 建立监听的后台任务没能跑完（`spawn_blocking` join 失败）。前端记日志后忽略。 |

## 26. 压缩包解包上限（archive_extract，Q136-A7）

共享解包核心 `src-tauri/src/security/archive_extract/` 本身不对外出码，`ArchiveExtractError` 由各调用方映射成已有错误码。只新增一个码：

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `SKILL_INSTALL_COMPRESSION_RATIO_TOO_HIGH` | 宿主 `security/skill_install/error.rs` | 否 | Skill 本地安装 / 市场 / 第三方安装：大于 1 MiB 的条目解压后与压缩字节之比超过 200:1（疑似 zip bomb）。企业同步预设不检查压缩比。 |

其余映射：Skill 侧复用 `SKILL_INSTALL_*`（见 `docs/ability/Skill/Skill安装与热同步生命周期.md` §6）；插件包超限（含压缩比）复用 `PLUGIN_PACKAGE_TOO_LARGE`，路径 / 符号链接 / 解析失败复用 `PLUGIN_PACKAGE_UNREADABLE`；全局 Worker 复用 `GLOBAL_WORKER_PACKAGE_TOO_LARGE` / `GLOBAL_WORKER_TOO_MANY_FILES` / `GLOBAL_WORKER_EXPANDED_TOO_LARGE` / `GLOBAL_WORKER_CLOSED_FILE_SET_VIOLATION`。

## 27. 同事转发（colleague_share，前端侧）

0.4.5 @同事（shares）新增。UB 业务码 5620～5641（`SHARE_RECIPIENT_UNAVAILABLE` … `COLLAB_AUDIT_OUT_OF_SCOPE`，含 5633 `SHARE_AGENT_CHAIN_LIMIT`、5634 `SHARE_AGENT_REQUEST_STATE_INVALID`、5635 `SHARE_AGENT_REQUEST_FORBIDDEN`、5636 `SHARE_ATTACHMENTS_NOT_SUPPORTED`；冻结契约 R4 把 5640 / 5641 改名为 `COLLAB_AUDIT_POLICY_RESTRICTED` / `COLLAB_AUDIT_OUT_OF_SCOPE`）以 UB shares 契约为准，前端码名镜像集中在 `src/features/collab/colleague-share/protocol.ts`，由 `errors.ts` 统一映射为 `ShareErrorKind` 与 `colleagueShare:errors.*` 文案，未知码兜底 `generic`。宿主码表在 `src-tauri/src/collab/share/codes.rs`（`UB_CODE_NAMES`），`SerializableError.code` 一律给码名。下表是不来自 UB 码表的码。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `SHARE_CLIENT_UNAVAILABLE` | 前端 gateway（H1 宿主侧同名） | 是 | 宿主命令未注册、非 Tauri 运行时、invoke 非结构化失败，或宿主报租约 / 网络不可用。前端提示稍后重试。 |
| `SHARE_ACCOUNT_SCOPE_MISSING` | 前端 gateway（仅前端） | 是 | 写命令（create / reply / mark / agent_request_status / intake_submit）取不到账号 scope token（未登录、账号切换冻结），请求没有发给宿主。归入 clientUnavailable 文案。 |
| `SHARE_AGENT_NEEDS_CONFIRMATION` | 宿主 / sidecar（H1 宿主侧同名） | 否 | Agent 代发转发需要用户确认（无人值守、远程渠道、任务中心一律拒绝）。 |
| `SHARE_REQUEST_INVALID` | 宿主 `collab/share/validate.rs` | 否 | 入参没通过宿主校验（uuid、box、op、分页、字段互斥等），请求没有发给 UB。 |
| `SHARE_UB_REJECTED` | 宿主 `collab/share/error.rs` | 否 | UB 返回非 2xx，业务码不在 `UB_CODE_NAMES` 里；`details` 带原始 HTTP 状态与业务码。 |
| `SHARE_CONTRACT_INVALID` | 宿主 `collab/share/client.rs` | 否 | UB 响应形状不符合冻结契约（缺字段、类型不对）。 |
| `COLLEAGUES_NOT_AVAILABLE_PERSONAL` | 宿主 `commands/colleague_share_core.rs`（码在 `collab/share/codes.rs`） | 否 | 0.4.6 起（Q-305）：个人身份（一家企业都没有）查同事目录，不打 UB 直接回。门槛仍算「不在企业上下文」（`ShareError::gate` 为 `NotEnterprise`），终端桥照旧回不在企业的门槛错误；前端只显示成现有的「没有企业同事可选」，不另加文案。 |
| `SHARE_INTAKE_NOT_RECIPIENT` | 宿主 `collab/share/intake.rs` | 否 | `colleague_share_intake_submit`：这条转发不是发给我的（我是发送方或不在收件人里），不入列。 |
| `SHARE_INTAKE_CONTENT_PURGED` | 宿主 `collab/share/intake.rs` | 否 | `colleague_share_intake_submit`：正文已过保留期，没有可研判的内容，不入列。 |
| `SHARE_SUMMARY_UNAVAILABLE` | 宿主 `collab/share/summary.rs` | 是 | `colleague_share_summary`：sidecar 未就绪或连不上，前端改走手写摘要。 |
| `SHARE_SUMMARY_TIMEOUT` | 宿主 `collab/share/summary.rs` | 是 | `colleague_share_summary`：sidecar 超时。 |
| `SHARE_SUMMARY_FAILED` | 宿主 `collab/share/summary.rs` | 否 | `colleague_share_summary`：sidecar 非 2xx 或信封无法解析，且没给已知码。sidecar 自带的 `SHARE_SUMMARY_*`（见 §9.10）原样透传。 |
| `SHARE_AGENT_TAKEOVER_DISABLED` | 前端 `agent/agentRequestFlow.ts` | 否 | 「接手执行」开关 `COLLEAGUE_AGENT_TAKEOVER_ENABLED` 关闭（0.4.5 默认）时 `acceptAgentRequest` 直接拒绝，不提交准入、不改 agent_request 状态；UI 本就不渲染入口，映射到 kind `agentRequestForbidden`。「加入待办」不受影响。 |
| `NOTIFICATION_REQUEST_INVALID` | UB 5902 → 宿主 `collab/share/read_all.rs` | 否 | `notifications_read_all`：UB 拒绝批量请求（`before_revision` 缺失或为负）。宿主本地先拒绝负数，同样给这个码，不发请求。 |

5636 `SHARE_ATTACHMENTS_NOT_SUPPORTED`（UB，契约 E978CCC712AD）：create 带非空 `attachments` 时返回，不可重试。0.4.5 发送侧从不带附件，前端映射为 kind `attachmentsNotSupported`，文案键例外放在 `colleagueShare:send.errors.attachmentsNotSupported`。

派任务（Q175-D6）的 UB 业务码：契约里写作 `TASK_*`，宿主码名沿用本节的 `SHARE_` 前缀（`UB_CODE_NAMES`），前端镜像在 `src/features/issues/colleague/taskCodes.ts`（`colleague-share/errors.ts` 已到行数上限，接收 UI 做的时候再并入归一；在此之前前端按 `generic` 兜底）。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `SHARE_TASK_FORWARD_FORBIDDEN` | UB 5637 | 否 | 派任务不能再转发（或带了 `parent_share_uuid`）。 |
| `SHARE_TASK_STATE_INVALID` | UB 5638 | 否 | 当前状态不允许这次改状态（宿主已先按迁移表拦，到这里多半是两端并发）；前端应重拉状态。 |
| `SHARE_TASK_ACTOR_FORBIDDEN` | UB 5639 | 否 | 这个动作不该由当前用户做（派出方 / 接收方弄反）。 |
| `SHARE_TASK_NUDGE_TOO_SOON` | UB 5642（HTTP 429） | 是（窗口过后） | 催一下太频繁。 |
| `SHARE_TASK_UNSUPPORTED` | 宿主 `collab/share/task_client.rs` | 否 | create 响应没回显 `task`（老版 UB 会静默建成普通转发），宿主已撤回这条转发；本机任务不改负责人。 |

## 28. 对话附件读写越权防护（Q161⑧）

0.4.5 安全修复，不新增附件功能。sidecar 常量在 `python/app/api/agent/image_path_guard.py`，宿主校验在 `src-tauri/src/commands/file_manager/attachment_guard.rs`。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `IMAGE_PATH_OUTSIDE_SCOPE` | warn | sidecar 结构化日志（只记码不记路径）；`llm_image_payload.skip_reason=outside_scope` | 图片附件路径 resolve（跟随 `..`、符号链接、junction）后不在宿主下发的合法根（`conversations_dir`、非空的 `workspace_root`）之下，拒读原图，也不查按原路径登记的压缩缓存。scope 未下发时所有根都为空，一律拒读（fail-closed）。不进 HTTP envelope：当前轮图片照旧走 `image_attachment_recovery_required`（422），工具注入的图片照旧记 `over_budget` 软跳过。路径不存在或不是普通文件时仍记 `not_a_file`。 |
| `VALIDATION_FAILED` | warn | Tauri IPC `SerializableError` | `chat_attachment_copy_local`、`chat_attachment_save_paste` 以及共用 `store_in_bytes` 的入口（专注截图、HTML 注释截图、`media_write_image`）的 `thread_id` 不合法：非空时必须是 `[A-Za-z0-9_-]{1,128}`，且不是 Windows 保留设备名。只放行完全为空的串（新对话草稿，落在 `conversations/in/`）。消息不回显原值。 |
| `SCOPE_STALE` / `SCOPE_WRITE_FROZEN` / `MAINTENANCE_ACTIVE` | warn | Tauri IPC `SerializableError` | `chat_attachment_copy_local` 补上 `scope_token` 后的写入守卫，语义同其他账号作用域写命令（`commands/scope_guard.rs`）：token 缺失或过期 → `SCOPE_STALE`；账号切换中 → `SCOPE_WRITE_FROZEN`（可重试）；数据维护中 → `MAINTENANCE_ACTIVE`（可重试）。 |

## 29. 浏览器标签预览协议大文件（stabledge-preview，Q186-A3）

宿主 `src-tauri/src/commands/browser_tab/preview_protocol/`：错误码在 `codes.rs`，上限常量在 `constants.rs`，判定与文案在 `size_policy.rs`，在途字节预算在 `read_budget.rs`，响应在 `serve.rs`。不是 Tauri command：码放在预览协议 HTTP 响应头 `x-stabledge-preview-error`，正文为中英双语原因（`text/plain`，不回显路径）。浏览器标签直接打开该文件时用户看到的就是这段正文；页面内 `fetch` / three.js loader 失败时可在开发者工具里看到状态码、响应头与正文。带 Range 的请求不受下列整块上限影响（单段截短 8 MiB 返回 206，越界 416）。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `PREVIEW_PAGE_TOO_LARGE` | warn | 预览协议 413 | HTML 页面本身（html / htm / xhtml）超过 64 MiB（`MAX_FULL_RESPONSE_BYTES`）。提示把大段内联数据移到单独文件。 |
| `PREVIEW_FILE_TOO_LARGE` | warn | 预览协议 413 | 子资源白名单外的类型（如 txt、zip）不带 Range 且超过 64 MiB，只能分段读取。 |
| `PREVIEW_SUBRESOURCE_TOO_LARGE` | warn | 预览协议 413 | 子资源白名单（`PREVIEW_SUBRESOURCE_EXTENSIONS`：js / mjs / wasm / json / css / 图片 / 字体 / 音视频 / gltf / glb / bin / hdr / ktx2）不带 Range 且超过 512 MiB（`PREVIEW_SUBRESOURCE_MAX_BYTES`）。提示拆分或压缩模型 / 纹理。 |
| `PREVIEW_READ_BUFFER_UNAVAILABLE` | warn | 预览协议 503 | 整块读取时申请不到与文件等大的缓冲区（`try_reserve_exact` 失败），提示释放内存后刷新；或进程级在途字节预算（`PREVIEW_INFLIGHT_READ_BUDGET_BYTES`，1 GiB，只管不带 Range 的整块读取）已满，提示稍后刷新。 |

已知限制：Tauri 2 / wry 的自定义协议响应体只能一次性交出（`UriSchemeResponder::respond` 接收完整 `Cow<[u8]>`，Windows 下 wry 再拷进 `SHCreateMemStream`），所以子资源不带 Range 时是按 `PREVIEW_READ_CHUNK_BYTES`（1 MiB）分块读进预分配缓冲区后整体返回，内存峰值约等于文件大小（Windows 约 2 倍），不是真流式。

## 30. Skill 合集（skill_bundle）

宿主 `src-tauri/src/security/skill_install/error.rs`（`SkillInstallError` 新变体），经 Tauri command `skill_install_commit_many` / `skill_bundle_list` / `skill_bundle_set_enabled` / `skill_bundle_uninstall`、手动合集（Q403）`skill_bundle_create` / `skill_bundle_add_members` / `skill_bundle_rename` / `skill_bundle_remove_members` / `skill_bundle_dissolve` 与 sidecar 网关 `/secure/skills/install/commit-many` 出码。前端常量在 `src/platform/errorCodes.ts`，文案键 `skills:install.errorCode.<CODE>`（zh-CN / en-US）。

| code | 可重试 | 网关状态 | 说明 |
| --- | --- | --- | --- |
| `SKILL_INSTALL_BATCH_INVALID` | 否 | 400 | 批量提交的候选为空、重复、超过 200 个、多个候选映射到同一目录名，或合集名为空 / 超过 80 字符。 |
| `SKILL_INSTALL_BATCH_ROLLED_BACK` | 是 | 500 | 批量安装或整组卸载在 reload / 注册表事务阶段失败，目录与注册表已整体恢复到操作前。还原本身不完整时改报 `SKILL_INSTALL_ROLLBACK_FAILED`。 |
| `SKILL_BUNDLE_NOT_FOUND` | 否 | 404 | 合集 id 不存在（已被删除或成员全部单独卸载后自动删除）。 |
| `SKILL_BUNDLE_ENTERPRISE_PUBLISHED` | 否 | —（仅 Tauri command） | 整组卸载时合集里有成员已发布到部门或企业；整组拒绝，提示用户回到单个卸载逐个选择处理方式。手动合集「连成员一起卸载」走同一命令、同一检查。 |
| `SKILL_BUNDLE_REQUEST_INVALID` | 否 | —（仅 Tauri command） | 手动合集的合集名为空 / 超过 80 字符，或成员列表为空、有空串、重复、超过 200 个。 |
| `SKILL_BUNDLE_NOT_MANUAL` | 否 | —（仅 Tauri command） | `skill_bundle_dissolve` 只解散手动合集（`kind=manual`）；安装生成的合集用整组卸载或逐个移出成员。 |
| `SKILL_BUNDLE_MEMBER_INELIGIBLE` | 否 | —（仅 Tauri command） | 要并入合集的 Skill 在注册表里不存在（如刚被卸载）；整批拒绝、不做部分写入。任何来源都能归进合集（用户 11-18），「能不能删」由整组卸载另行判定，不在这里拒绝。 |

手动合集并入 Skill 时不报「已在合集中」冲突：按契约行为 #3，已属于别的合集的 Skill 离开原合集（原合集变空则删除），前端在确认处写明离开的数量与原合集名。

软链接拒绝沿用 `SKILL_INSTALL_SYMLINK_REJECTED`，文案改为提示选择主副本目录（如 `~/.agents/skills`）。

### 30.1 Agent 发起安装的宿主审批核验（approval_ticket）

常量集中在 `src-tauri/src/security/approval_ticket/codes.rs`，只由 sidecar 网关 `/secure/skills/install/approval`、`/secure/skills/install/commit`、`/secure/skills/install/commit-many` 出码（HTTP 403，`FIELD_REQUIRED` 为 400；均不可重试）；设置页 Tauri 命令 `skill_install_commit` / `skill_install_commit_many` 不经过核验，不会出这些码。提交被拒时响应体另带 `reason`（`decide()` 原因码：`forced_confirm_prerequisites` / `forced_confirm_admin` / `state_unknown` / `turn_mismatch` / `safety_on` / `profile_insufficient` / `external_session`），sidecar 按原因码给模型下一步提示（`python/app/skills/install_approval.py`）。

Q359 起 cli / mcp 安装复用同一组码（不另起前缀，sidecar 按码名含 `INSTALL_APPROVAL_` 识别）：登记路由 `/secure/cli/install/approval`、`/secure/mcp/install/approval`（请求体 `{approval_id, thread_id, preview_token, gate_thread_id?}`，`gate_thread_id` 只有 mcp 登记用来判来源，审批编号工具段分别为 `cli_install` / `mcp_install`；绑定由宿主按预览令牌推导：CLI 为 `{id=登记名, hash=冻结计划 SHA-256}`，MCP 为整批服务器名），以及 `/secure/cli/install/commit`、`/secure/mcp/install/commit`（`decision=once` 时在兑现预览令牌前核销；`deny` 照旧返回 200 业务错误）。对 cli 来说执行封顶 `ISSUE_EXEC_CAP_DENIED`、对 mcp 来说来源拒绝 `LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED`（Q398，永久规则）都在核验之前，不消费票据；mcp 的来源拒绝在登记审批时就先拦一次（403，不登记、不弹卡）。Tauri 设置命令不经过核验。

| code | 说明 |
| --- | --- |
| `SKILL_INSTALL_APPROVAL_MISSING` | 需要用户审批，但请求没带审批编号或 thread（空串、纯空白也算没带，`reason=state_unknown`），或宿主没有该票据（未登记、已切账号）。无人值守且权限档不够时也是这个码，`reason=profile_insufficient`。外部任务会话（宿主推导会话来源不是 Free，含已放开、查不清、推导失败）时跳过全部免确认路径，没有票据也是这个码，`reason=external_session`（优先级仅次于强制确认 `forced_confirm_*`）。 |
| `SKILL_INSTALL_APPROVAL_FIELD_REQUIRED` | 登记请求的 `approval_id` / `thread_id` / `preview_token` 有空项（trim 后为空也算）。HTTP 400。 |
| `SKILL_INSTALL_APPROVAL_SCOPE_MISMATCH` | 登记时审批编号的对话段既不是 `thread_id`，也不是它的子代理作用域（`subagent-{thread_id}:…`）。 |
| `SKILL_INSTALL_APPROVAL_INVALID` | 审批编号不是 `{对话}:skill_install:{调用}`，或登记请求的候选字段组合不对。 |
| `SKILL_INSTALL_APPROVAL_DUPLICATE` | 同一审批编号重复登记。 |
| `SKILL_INSTALL_APPROVAL_PENDING` | 用户还没作答。 |
| `SKILL_INSTALL_APPROVAL_DENIED` | 用户已拒绝。 |
| `SKILL_INSTALL_APPROVAL_REPLAYED` | 票据已核销过一次（含核对失败作废、sidecar 拒收作答后作废），或重复作答。 |
| `SKILL_INSTALL_APPROVAL_EXPIRED` | 票据过期（10 分钟，与预览同长）。 |
| `SKILL_INSTALL_APPROVAL_THREAD_MISMATCH` | 提交的对话与登记时不同。 |
| `SKILL_INSTALL_APPROVAL_TOKEN_MISMATCH` | 提交的预览令牌与登记时不同。 |
| `SKILL_INSTALL_APPROVAL_CANDIDATES_MISMATCH` | 提交的候选 id / 哈希（批量为 id 集合）与用户审批时看到的不同。 |
| `SKILL_INSTALL_APPROVAL_PREVIEW_MISSING` | 登记时宿主找不到预览，或候选 / 哈希不在预览里。 |

### 30.2 Skill 不可用原因（skill_registry.sync_error）

不是命令错误：sidecar `GET /api/v1/skills/diagnostics` 回报「目录 → `code` + `message`」，宿主 `src-tauri/src/commands/skills/db/stale.rs` 对目录仍在、本轮没被加载的行写 `sync_error = "<code>: <message>"`（没有诊断时缺省 `SKILL_MD_NOT_DISCOVERED`），前端卡片标「不可用」。sidecar 常量在 `python/app/skills/loader.py`（`SKILL_DIAG_*`）。

| code | 说明 |
| --- | --- |
| `SKILL_PLUGIN_DISABLED` | 插件携带的 Skill（`skills/plugins/<pluginId>/SKILL.md`）因所属插件未启用（缺 Host 激活标记 `.<pluginId>.enabled`）被跳过，SKILL.md 本身没问题。sidecar 常量 `SKILL_DIAG_PLUGIN_DISABLED`，前端常量 `ERROR_CODE.SKILL_PLUGIN_DISABLED`（`src/platform/errorCodes.ts`）。卡片文案 `skills:status.pluginDisabled`（「所属插件未启用」），把「禁用」按钮换成「去启用插件」（`skills:action.enablePlugin`），点击后跳到能力 › 已装载 › 插件并高亮该插件。插件启用后 sidecar 重新发现该 Skill，`upsert_skill` 清空 `sync_error`。安装 / 卸载中的隔离目录（点开头）不报。 |

## 31. 插件宿主专用方法与对话内「继续」卡片（plugin_control，Q312 / Q319）

常量集中在 `src-tauri/src/plugin_worker/codes.rs`。`PLUGIN_WORKER_HOST_ONLY_METHOD` 由 broker 唯一入口 `validate_declaration` 返回，经 Agent 网关（403）、`plugin_worker_invoke` 命令或渠道 `!call` 原样带出；sidecar `plugin_worker_tool.py` 收到时补一句"不要重试"的提示。`PLUGIN_CONTROL_*` 由 Tauri 命令 `plugin_control_resume` 以 `SerializableError.code` 返回。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WORKER_HOST_ONLY_METHOD` | 否 | 方法列在 manifest `workers[].host_only_methods` 里，但调用来源 `WorkerCaller.origin` 不是 `host`（Agent、界面、渠道、事件、触发器一律拒绝）。在拉起 Worker 进程之前拒绝。 |
| `PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH` | 否 | Worker 在 manifest 声明的 `isolation` 与请求档位对不上：`dev_unrestricted` 只接受 `unrestricted`，`sandboxed_plugin` 不接受 `unrestricted`。broker（`broker/validation.rs` 的 `ensure_isolation_policy`）在拉起插件 Worker 进程之前拒绝，返回时带 `:detail`，写明声明的 isolation、要求的档位和实际请求的档位，经 Agent 网关为 403；用户授予本电脑模式时（`plugin/worker_policy_grants.rs`）返回裸码。 |
| `PLUGIN_WORKER_NOT_RUNNING` | 是 | 宿主通知类调用（`control.*`，经 `invoke_if_running`）发现 Worker 进程没在运行、已退出或尚未握手；宿主不为此拉起进程。只在宿主内部出现，不回给 Agent。 |
| `PLUGIN_WORKER_SLOT_BUSY` | 否 | 宿主通知类调用（如 `control.turn_end`）等 Worker 槽位锁超过 `TURN_END_LOCK_TIMEOUT`（3 秒）时放弃本次通知，打 warn，不重试。只在宿主内部出现，不回给 Agent。出处：`src-tauri/src/plugin_worker/codes.rs`、`src-tauri/src/global_worker/manager/invoke_running.rs`。 |
| `PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED` | 否 | 带 `service_id` 的调用传入的 `policy` 高于全局服务 manifest 声明的 `execution_policy`（未声明按 `sandbox`，档位 sandbox < trusted < unrestricted）。broker（`broker/service_policy.rs` 的 `decide_service_policy`）在拉起或复用服务进程之前拒绝，带 `:detail` 写明服务、声明档与请求档，经 Agent 网关为 403。不传 `policy` 即按声明运行。 |
| `PLUGIN_SERVICE_POLICY_NOT_GRANTED` | 否 | 全局服务声明了 `unrestricted`（本电脑模式），但用户没有给「调用方插件 Worker + 该服务」授权（`plugin_worker_grant` 的 `permission='service_policy'`、`scope_id=<service_id>`），或授权已撤销；A 插件的授权不覆盖 B 插件。带 `:detail` 写明服务与调用方，经 Agent 网关为 403；Worker 内 `host.service.invoke` 同样返回。由用户在界面授予（`plugin_worker_grant_service_policy`）后重试。 |
| `PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH` | 否 | 宿主自检：即将拉起或复用的全局服务进程档位与服务声明对应的运行档不一致（例如判定后服务被换成另一版本）。`global_worker/manager/service_tier.rs` 拒绝并记 error 日志，带 `:detail`；正常流程不应出现，出现即宿主缺陷。 |
| `PLUGIN_CONTROL_THREAD_BUSY` | 是 | 点「继续」时这条对话还有一轮在跑；等它结束后再点。卡片仍有效。 |
| `PLUGIN_CONTROL_RESUME_EXPIRED` | 否 | 卡片已失效：宿主表里没有（应用重启、超过 2 小时 TTL、已继续过一次），插件答复不可继续（`RESUME_EXPIRED` / `ok:false`），或这次拿不到插件答复（Worker 没在运行、超时）。后两种里只有"插件明确答复"会删表项。 |
| `PLUGIN_CONTROL_CARD_THREAD_MISMATCH` | 否 | 卡片不属于请求里的对话（跨对话点卡片）。 |

### 31.1 对话内「接入本对话」卡片（Q314，B 方案）

常量集中在 `src-tauri/src/plugin/codes.rs`，判定在 `src-tauri/src/plugin/thread_activation.rs`。
sidecar 在 `plugin_worker` 带了 `plugin_id`、目标插件不在本轮绑定时调 `/secure/plugin/activation/check`
拿只读判定，再弹 `input_kind=plugin_activation` 卡片；卡片上的「接入」经 Tauri 命令
`plugin_thread_activate` 重复校验后写对话登记表，**从下一条消息开始生效**（本轮不补发绑定、不重试）。
无人值守与 IM 渠道不弹卡（IM 保留 `!p`）；卡片超时沿用 ask_user 的分类。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_ACTIVATION_NOT_ACTIVATABLE` | 否 | 插件未安装、未启用，或没有可供 Agent 使用的 Worker 与 Skill（Skill 被关闭也算）。check 路由以 `status="not_activatable"` 返回，命令以 `SerializableError` 返回。 |
| `PLUGIN_ACTIVATION_LOCAL_GRANT_REQUIRED` | 授权后重试 | 插件声明了本电脑模式（`dev_unrestricted`）但用户尚未授予；不接入。check 返回 `status="needs_local_grant"`，卡片主按钮改为「去设置授权」。 |
| `PLUGIN_ACTIVATION_MOBILE_RELAXED` | 取消手机放宽后重试 | 对话处于手机放宽档且插件已有 unrestricted 授权：拒绝接入（与 `plugin.toggle` 第 2 层拦截同口径）。check 返回 `status="mobile_relaxed"`，不弹卡。 |

## 32. 本地 CLI 登记（local_cli，0.4.5 W4a）

能力页「CLI」的 8 个 Tauri 命令（`commands/cli.rs`）和网关 `/secure/cli/index`（`security/server/routes/cli.rs`）共用。常量三端一致：宿主 `src-tauri/src/cli/codes.rs`、sidecar `python/app/cli/errors.py`、前端 `src/features/abilities/cli/constantsErrors.ts`。前缀 `LOCAL_CLI_` 与本地 MCP 的 `LOCAL_MCP_*` 区分。

| code | 可重试 | 通道 | 说明 |
| --- | --- | --- | --- |
| `LOCAL_CLI_NOT_FOUND` | 否 | Tauri IPC `SerializableError` | 登记表里没有这个名字（`cli_update` / `cli_set_enabled` / `cli_remove` / `cli_redetect` 指定了名字）。 |
| `LOCAL_CLI_DETECT_FAILED` | 是 | Tauri IPC `SerializableError`；网关回 `SandboxExecution`（`LOCAL_CLI_DETECT_FAILED: …`） | 登记表 `<user_root>/cli_tools.json` 读写失败（含解析失败，不静默清空）。原文只进日志，对外只给稳定码。单个 CLI 的 `--version` / `npm view` 失败或超时**不报错**，记在条目的 `status=error` 上。 |
| `VALIDATION_FAILED` | 否 | Tauri IPC `SerializableError` | 复用宿主通用校验码（`SerializableError::validation`），不另起码：名称不符合 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`、密钥环境变量名不符合 `secret_env` 规则（含保留名、超过 16 个）、用途说明超过 200 字、路径不是绝对路径、`npxSpec` 不是 `<包名>@<x.y.z[-pre]>`、`path` 与 `npxSpec` 同时给出、添加时名字重复；修改时跨来源传值（本机路径条目传非空 `npxSpec`、npx 条目传非空 `path`）或清空 npx 条目的 `npxSpec`（来源创建后不能改）。 |
| `LOCAL_CLI_INSTALL_FAILED` | 视情况 | 网关 `/secure/cli/install/{preview,commit}` 回 `{"status":"error","error_code":…}`；sidecar `cli_install` 回 `Error: LOCAL_CLI_INSTALL_FAILED: …` | W4b `cli_install`：名称 / 包名校验不过、来源与 `npm_mode` 不匹配、安装器（winget / npm / python）找不到、安装器退出码非成功、超过 600 秒被停止（此时响应带 `partial_install_hint: true`，sidecar 失败文本末尾加 `partial_install_hint: true` 行，结果卡显示「可能留下没装完的文件」）、另一个安装正在进行、复核时安装计划变了、同名 npx 条目冲突、宿主不可用；npm 全局安装固定带的 `--prefix <user_root>/runtime/npm-global` 含批处理不安全字符（`"` `%` `!` 换行）时也在 preview 报本码（npm 是 `.cmd`，这些字符没法安全转义）。sidecar 遇到未知码也折成本码。 |
| `LOCAL_CLI_INSTALL_TOKEN_EXPIRED` | 否（重新 preview） | 同上 | 预览票据未知、已用过、过期或不属于本对话。 |
| `LOCAL_CLI_INSTALL_UNATTENDED_DENIED` | 否 | 同上 | 无人值守运行不允许安装 CLI：sidecar 先拒、不发请求；请求里带了 `unattended` 时宿主 preview / commit 也一律拒（`CLI_INSTALLER_ALLOWLIST` 只是安装器白名单，不是无人值守放行名单）。 |
| `LOCAL_CLI_INSTALL_DENIED` | 否 | 同上 | 用户在安装审批卡（`ability_install` / `subject=cli`）上拒绝或超时未答。 |
| `LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED` | 否 | 同上；给模型，sidecar 附「不要重试」提示 | Q400：外部任务会话不能安装命令行工具。preview 与 commit 两处都拒，不弹卡；执行封顶放开也不放行（`gate_thread_id` 缺省用 `thread_id`，只有推导为 Free 才放行，查不清、推导失败一律算外部）。preview 被拒不签发票据；commit 在执行封顶与审批核验之前拒绝，不消费票据。 |
| `LOCAL_CLI_EXTERNAL_SESSION_DENIED` | 否（回本机对话使用） | shell / terminal 网关回 `Unauthorized`（`LOCAL_CLI_EXTERNAL_SESSION_DENIED: …`）；`/secure/mcp/call` 回 `{"status":"error","error_code":…}`；给模型 | 0.4.7 P3 §3.2：带本人身份（identity_bearing）的平台 CLI / 远程 MCP 在外部会话里一律不可用，不论执行封顶放没放开。外部会话 = 外部任务会话（`exec_cap::external_session_blocking`）或归属链上有 IM 渠道 / 远程控制会话（`channel-` 前缀或本轮由渠道无人值守登记），没带 thread、归属链查不清（库打不开、父链断、成环、超层数）也算。判定入口 `cli::identity_gate`；规则表 `src-tauri/src/cli/identity_rules.json`（sidecar 镜像 `python/app/cli/identity_rules.py`）。同一口径下 `/secure/cli/index`、`/secure/mcp/{index,search,describe}` 不返回这类条目；`/secure/cli/install/approval` 装这类 CLI 时回 403 `LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED`。 |
| `LOCAL_CLI_SUBCOMMAND_DENIED` | 否（请用户自己在终端操作） | shell / terminal 网关回 `Unauthorized`（`LOCAL_CLI_SUBCOMMAND_DENIED: …`）；sidecar 确认门回 `Error: LOCAL_CLI_SUBCOMMAND_DENIED: …`，不弹卡 | 0.4.7 P3 §3.3：本机会话里命中带本人身份 CLI 的禁用子命令（如 `auth logout`、`config set`、`glab auth login --insecure-storage`，以及 Agent 自加 `--yes` / `-y` 跳过 CLI 自己的确认）。无人值守运行里这类 CLI 的写操作（没有人能点确认卡）也由 sidecar 用本码拒。 |
| `LOCAL_ABILITY_MODE_BLOCKED` | 否（切到 Agent 模式） | sidecar 工具结果 `Error: LOCAL_ABILITY_MODE_BLOCKED: …`（宿主不产出） | CLI 与 MCP 共用：当前会话模式不允许使用本地 CLI / MCP。三处产出，都不请求宿主、不弹卡：专注模式里调 `cli_install`、专注模式里调 `mcp_install`、非 Agent Lite / Complex 模式（Chat / Plan / 专注 / 团队 / Task Builder）凭名字调 `mcp__…`。常量：宿主 `src-tauri/src/cli/codes.rs`、sidecar `python/app/agent/services/ability_visibility.py`、前端 `src/features/abilities/mcp/constantsErrors.ts`（MCP 工具卡认得它）；文案键 `skills:mcp.error.*` / `skills:cli.error.*`。 |
| `LOCAL_CLI_CATALOG_NOT_FOUND` | 否 | Tauri IPC `SerializableError`（`cli_catalog_*`，0.4.7 P2） | 推荐目录里没有这个 `catalogId`；或对远程 MCP 条目（`kind=remote_mcp`）调了只给 CLI 用的 `cli_catalog_plan` / `cli_catalog_install`（远程 MCP 走 P2b 的 MCP OAuth）。只在宿主与前端登记，不经 sidecar。 |
| `LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED` | 否（换版本后重装） | 同上 | 一键安装后检测到的版本不在条目 `supported` 范围（条目照样登记，但 `enabled=false`、记 `catalogId`）；或登录时登记的版本不受支持。 |
| `LOCAL_CLI_CATALOG_LOGIN_FAILED` | 是 | 同上 | `cli_catalog_login` 起不来：同一条目已有登录在进行、设备码第一步退出码非 0 / 输出不是 JSON / 没给 https 授权链接或设备码（消息不带输出原文，设备码不外露）、可见终端窗口打不开、请求了条目没有的 `setup` 步骤、对远程 MCP 条目调用。没装或没登记报 `LOCAL_CLI_NOT_FOUND`；安装失败沿用 `LOCAL_CLI_INSTALL_FAILED`。 |

## 33. Agent 操作用户浏览器标签（browser_tool target="user"）

常量集中在 `src-tauri/src/agent_browser/user_tab/codes.rs`。消息格式统一为 `CODE: 说明`（`codes::coded`），经 Security Gateway `/secure/browser_tool/{click,type,js,navigate,press_key,text,screenshot}` 以结构化错误返回；sidecar `app/tools/browser_user_write.py::failure` 在 `target="user"` 时**原样**交给模型，不加前缀。写动作只在工作区形态开放，处理顺序：形态 → 解析标签 → 写闸门（`write_guard`）→ 停止 / 接手 / 页面变化 → CDP 执行。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `BROWSER_USER_TAB_MISSING` | 否 | 没有可读写的用户标签：`last_used_browser_tab` 与 `active_browser_tab` 都取不到（或只有 `agent-` 前缀的标签、标签已关闭），或标签还在但 WebView 不在。码不变，说明文字按 `user_tab::target::MissingCase` 分三种，都让 Agent 转告用户并给出 `target=agent` 的 open 退路：①工作台形态、编辑区没有网页标签（最近一次 `browser_tab_reconcile` 报来的标签里没有非 `agent-` 的）→ 请用户在编辑区标签栏右侧点「+」（新建网页）或在首页点「空白网页标签」打开网址；②工作台形态、标签还在但已休眠（超过热标签上限被降冷、重启后还没点开，或解析到的标签取不到 WebView）→ 请用户点一下那个网页标签恢复；③岛形态（`user_page::current_user_surface` 为 `system_browser`）→ 请用户双击岛小球回到工作区。 |
| `BROWSER_USER_TAB_READONLY_SURFACE` | 否 | 当前是岛形态，用户页面只读；click / type / js / press_key / navigate 带 `target="user"` 一律拒绝。读动作不受影响。Linux 上两种形态都只读（`target::user_page_writable_on` 为假），同一个码、说明不同（不提「回到工作区」，只给「在 agent 浏览器里 open」这条退路），在解析标签和记步骤之前就返回，界面不会出现「Agent 正在操作」。 |
| `BROWSER_USER_TAB_LOGIN_DENIED` | 否 | `login` / `fill_generated_password` 带了 `target="user"`。保管箱凭据只填进 agent 自己的浏览器。 |
| `BROWSER_USER_TAB_EXTERNAL_DENIED` | 否 | 外部任务会话（Q315 / Q396，判定同 §34 的 `issues::exec_cap::external_session`：含本人已放开、查不清、判定中断；没有 thread 或 user_root 也按外部）不能碰用户标签：text / screenshot 落到用户页面（显式 `target="user"`，或后台浏览器停用被改指）以及用户标签写动作一律拒绝，不降级成 agent 标签。外部任务会话只能用 `target="agent"` 的独立浏览器。判定入口 `user_tab::target::deny_external_user_tab`（读经 `user_read_target`）。 |
| `BROWSER_USER_TAB_HIDDEN` | 是 | 用户标签当前隐藏，宿主临时把它放到主窗口客户区外渲染后再截图（`agent_browser/offscreen_capture.rs`，页面会收到一对 `visibilitychange`（hidden → visible → hidden）），这一步失败时报本码，消息带原因（主窗口最小化、出帧或截图超时、同一标签已有截图在进行等）。写动作不受影响。可改用 text 读取，或等用户切回该标签后再截。 |
| `BROWSER_USER_ELEMENT_NOT_FOUND` | 是 | 选择器在用户页面上没找到元素，或命中点被别的元素遮挡（`elementFromPoint` 校验）。先 text / screenshot 再换选择器。 |
| `BROWSER_USER_CDP_FAILED` | 视情况 | DevTools 协议调用失败（含页面 JS 抛错、URL 不是 http/https）。 |
| `BROWSER_USER_ACTION_TIMEOUT` | 是 | 单次 CDP 调用超过 15 秒（`cdp::CDP_TIMEOUT`）。 |
| `USER_TOOK_OVER` | 否（本轮） | 用户在 Agent 操作的页面里亲手点击或按键（Win32 低级钩子，排除注入事件；切标签不算），已接手。本轮内该标签的写动作都返回此码，新一轮开始时解除。模型应停下询问用户。 |
| `AGENT_STOPPED_BY_USER` | 否（本轮） | 用户点了指示条的「停止」（`browser_tab_agent_stop`）。解除时机与模型处理同上。 |
| `PAGE_CHANGED` | 是 | 写之前比对页面 URL，和 Agent 上次已知的 URL（上次写后或上次读取时记下的）不一致，比如用户导航走了或上一步触发了跳转。报错后已知 URL 更新为当前 URL，所以重新 text / screenshot(`target="user"`) 读一遍再写即可。 |

<!-- §32 已为 CLI 预留、§33 已分给 user-operate（Agent 操作用户浏览器标签），本节为 §34。 -->

## 34. 外部任务会话不共享登录态（agent 浏览器，Q315 / Q396）

常量集中在 `src-tauri/src/agent_browser/cookies/notes.rs`。会话来源复用 Q315「外部任务会话一律不注入密钥」的同一判定 `issues::exec_cap::external_session`（异步包装，内部是 `external_session_blocking`；cicd / secret_env 路由同用它）：推导出任何封顶都算外部，包括本人已放开（`local_edit`）、查不清，判定任务中断也按外部（fail closed）。现在没有开关能放开这条限制。入口在 `src-tauri/src/agent_browser/service/external.rs`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `LOGIN_SKIPPED_EXTERNAL_TASK` | — | `browser_open` 结果的「注意：」行（`[CODE] 句子`），只给模型看 | 有系统 Edge 时外部任务会话照常打开，但用空白独立 profile（`{user_root}/agent_browser/external/edge/<thread>`，每次启动前清空、进程关停时删掉），不读、不注入、不回写内置浏览器的 Cookie，`sync_cookies_back` 返回 0，询问档不弹卡、作答也只回这条提示。每次跳过都带。 |
| `LOGIN_EXTERNAL_NO_ISOLATED_BROWSER` | 否 | `browser_open` 报错（`AgentBrowserError::Unsupported` → 网关 `VALIDATION_FAILED`，message 以 `[CODE]` 开头） | 没有系统 Edge、回落内嵌 WebView2（与用户共用默认身份），外部任务会话（含推导失败）无法隔离，直接拒绝，后端不打开任何页面。工具卡按 code 显示 `chat` 的 `tool.output.browserExternalNoIsolated`。本人会话不受影响。 |
| `LOGIN_EXTERNAL_SESSION_RESET` | 是（重新 `browser_open`） | 浏览器动作报错（同上） | 本 thread 的 agent 浏览器是以本人会话开的（共享 profile 或内嵌标签），之后才成为外部任务会话：关掉旧浏览器，要求重新打开，重开时走隔离。工具卡显示 `tool.output.browserExternalSessionReset`。 |

## 35. 对话正文增量保存撞锁（thread_messages_patch）

大对话整段保存会长时间持有 `user.db` 写锁。增量保存撞锁后若退回整段保存，锁越忙整段保存越多、占锁越久。宿主常量在 `src-tauri/src/commands/storage/codes.rs`，映射在 `commands/storage/thread_db/patch_retry.rs::patch_error`；前端镜像 `THREAD_ERROR`（`src/platform/threadErrorCodes.ts`，未展开进 `ERROR_CODE`），重试逻辑在 `src/stores/chatPatchRetry.ts`。

| code | 可重试 | 通道 | 说明 |
| --- | --- | --- | --- |
| `THREAD_MESSAGES_BUSY` | 是（`retryable = true`） | Tauri command（`thread_messages_patch`） | 宿主 `retry_on_busy` 退避用尽仍拿不到写锁（`SQLITE_BUSY` / `SQLITE_LOCKED`）。事务已回滚、正文版本没动。前端保留增量基线，按 `PATCH_BUSY_BASE_DELAY_MS` 翻倍退避重发同一份增量，最多 `PATCH_BUSY_MAX_RETRIES` 次，用尽后才按原逻辑退回整段保存。其他 SQL 错误仍是 `THREAD_OP_FAILED`；`THREAD_MESSAGES_PATCH_UNSUPPORTED` 与 revision 冲突照旧退回整段保存。 |

## 36. 他处改密导致会话失效（password_changed，内测问题 0077）

用户在一台设备上改密码（或管理员重置成员密码）后，userbackend 撤销该账号的其他会话；其他设备要立即退出登录，并提示「密码已修改，请重新登录」（`auth.error.passwordChanged`）。退出流程完全复用 4219 / 4220 的单飞登出（`src/features/auth/credentialSessionLogout.ts`：本地撤销、不通知服务端、同一会话只登出一次），只有提示文案不同。

识别规则只认**精确值**，其余 401 / 未登记的 `revoke_reason` 一律保持原有行为。三端常量同源，改动需同步：Rust `src-tauri/src/credentials/password_changed.rs`、前端 `src/api/auth/passwordChanged.ts`、Sidecar `python/app/credentials/password_changed.py`。

| 信号 | 形状 | 出处 / 处理 |
| --- | --- | --- |
| UB 业务码 `4221` | `op=refresh` 返回 `{"code":4221,"data":{"error":"PASSWORD_CHANGED"}}` | 宿主 `credentials/userbackend.rs::code::REFRESH_PASSWORD_CHANGED`，并入 `is_refresh_rejected`（与 4219 / 4220 同属「refresh 已死」）；前端 `src/api/auth/userBackend.ts::USER_BACKEND_CODE.REFRESH_PASSWORD_CHANGED`，`DEAD_REFRESH_BUSINESS_CODES` 加入 4221。 |
| `PASSWORD_CHANGED`（`data.error` / `detail.error`） | UB 直连 401：`{"code":401,"data":{"error":"PASSWORD_CHANGED"}}`；经 DAB 透传 401：`{"detail":{"code":401,"message":"token revoked","error":"PASSWORD_CHANGED"}}` | 只在 HTTP 401 且字段值精确等于 `PASSWORD_CHANGED` 时命中。前端：UB 直连（`userBackend.ts` 的 callOp 调 `reportIfPasswordChanged(status, body)`）与经 DAB 的请求（`src/api/storageClient.ts` 调 `reportIfPasswordChangedResponse(response)`，命中时不再走 401 续期重试）；Sidecar：推理（`app/llm/proxy`）与工具直连 DAB（`image_analysis`、`creative_image`）。 |
| `CREDENTIAL_SESSION_INVALID` + `error=PASSWORD_CHANGED` 标记 | 宿主租约 / 命令失败：message 形如 `credential session is no longer valid: code=401 status=401: error=PASSWORD_CHANGED: password changed, please log in again` | 宿主遇到带 `data.error=PASSWORD_CHANGED` 的 UB 包络时给失败消息加 `error=PASSWORD_CHANGED: ` 前缀（`password_changed::tag_message`）；broker 被标记失效后，后续租约与切企业一律返回 `invalidated_detail()`。前端 `credentialSessionInvalid.ts::isDeadRefreshSessionError` 命中 `code=4219/4220/4221` 或 `error=PASSWORD_CHANGED` 都算会话已死，`deadSessionReason` 对 `4221` 与标记返回改密原因。Sidecar 推理遇到 DAB 改密 401 时抛出同形错误（`password_changed_error()`，`requires_reauth=true`、不可重试、不走非流式回退）。 |
| `SYNC_PUSH_PASSWORD_CHANGED` | 同步长连接 `bye{reason:"token_revoked", revoke_reason:"password_changed"}` | 见 §11.2.1；宿主标记会话失效并广播 `auth_session_invalidated`（`docs/events.md` §2.52）。 |

**Sidecar 侧**（`python/app/credentials/password_changed.py`、`provider.py`、`app/llm/proxy/auth_revoked.py`）：

- 推理四条路径（`_generate` / `_stream_impl` / `_agenerate` / `_astream_impl`）由 `password_changed_guard` 包住：异常链里有 401 + `code=PASSWORD_CHANGED` 的 `BackendProxyHttpError`（由 `auth_revoked.http_error_from_response` 改判：先调用 `errors.error_from_response`，再只把改密 401 的 `code` 改为 `PASSWORD_CHANGED`，其余 401 的 `code` 不变；`stream.py` 的 4 处 HTTP 错误抛出点都调用它，`errors.py` 本身不再参与）时，标记 provider 并抛出上面的 `CREDENTIAL_SESSION_INVALID`，前端据此登出。
- 工具直连 DAB 遇到改密 401 时，先标记 provider，再返回错误文本。`image_analysis` 视觉调用走 `credential_provider().raise_for_dab_status(response, auth_context_id)`：内部调 `mark_if_password_changed` 标记，再以 `PASSWORD_CHANGED_TOOL_MESSAGE` 抛出 `httpx.HTTPStatusError`，工具返回「Vision model error: 登录已失效（密码已修改），请重新登录后再试」。`creative_image` 的 `_dab_request` 直接调 `credential_provider().mark_if_password_changed(response, auth_context_id)` 标记，再抛出 `CreativeImageError(PASSWORD_CHANGED_TOOL_MESSAGE)`，错误文本为「登录已失效（密码已修改），请重新登录后再试」。工具调用本身不直接触发登出；provider 被标记后，同一登录上下文的下一次取租约（下一轮模型调用）直接抛出带标记的 `CREDENTIAL_SESSION_INVALID`，由前端单飞登出。换了新的登录上下文（重新登录）后标记自动清除。

**前端提示**：会话结束原因 `SESSION_END_REASON.PASSWORD_CHANGED = "password_changed"` 随 `onAuthChange(false, reason)` 与 `auth_logout{reason}`（`docs/events.md` §3.2）传到各窗口，`src/stores/authStoreSupport.ts::sessionEndMessage` 选 `auth.error.passwordChanged`；本机钥匙串清理失败时改用 `auth.error.passwordChangedKeyringFailed`（提示下次启动不会恢复旧会话）。

**改密 / 重置结果提示**（`src/features/auth/passwordChangeResult.ts`，纯解析 + `passwordChangeHintText` 渲染，桌面目前没有改密和重置密码入口）：

| 场景 | UB 字段 | 提示 key |
| --- | --- | --- |
| 本人改密 `op=change_password` | `revoked_other_sessions` 为正整数 | `auth.passwordChange.success.signedOutOtherSessions`「密码已修改，已退出其他 N 处登录」（`{{count}}` 为登录会话数，不是设备数） |
| 同上 | `revoked_other_sessions` 为 0、缺失或不是非负整数 | `auth.passwordChange.success.generic`「密码已修改」 |
| 同上 | `current_session_kept=false` | 当前会话也被撤销：按改密原因登出，提示 `auth.error.passwordChanged` |
| 管理员重置成员密码（`PATCH /members/{user_uuid}` `op=reset_password`） | `revoked_other_sessions` 为非负整数 | 在原提示后追加 `auth.memberReset.signedOutSessions`「该成员的 N 处登录已下线」（`resetPasswordExtraHint`） |
| 同上 | 字段缺失或非法 | 保持原提示 |

| 相关 code | 端 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `4221`（UB 业务码） | UB → 宿主 / 前端 | 否 | refresh 遇改密，会话已死，必须重新登录。 |
| `PASSWORD_CHANGED`（`data.error` / `detail.error`） | UB / DAB → 前端 / Sidecar | 否 | 被撤销的 access token 访问时的 401 原因。 |
| `CREDENTIAL_SESSION_INVALID`（message 含 `error=PASSWORD_CHANGED`） | 宿主 / Sidecar → 前端 | 否 | 见上表；前端单飞登出并提示「密码已修改，请重新登录」。 |
| `SYNC_PUSH_PASSWORD_CHANGED` | 宿主日志 | 否 | 见 §11.2.1。 |

**creative_image 轮询退避**（同批改动，`python/app/tools/creative_image_http.py`）：轮询任务状态时，DAB 返回 503 且响应体（根或 `detail`）声明 `retryable: true` 视为暂时不可用（`CreativeImageRetryableError`），按 1s 起、每次 +0.5s、封顶 5s 退避后继续轮询，整体仍受 1200s 总超时约束（`POLL_TIMEOUT_SECONDS`）。取 1200s 的理由：上游单次调用最多 900s，整个任务在 worker 层最多 1020s（含连接、429、5xx 重试），排队时间另算，所以和网关任务锁 TTL 对齐，保证先拿到网关的终态（如 `PROVIDER_TIMEOUT`），而不是客户端先放弃。轮询超时照旧请求取消，并返回统一文案 `IMAGE_TIMEOUT_ERROR`：「图片生成超时，请稍后重试。请勿自动再次调用 creative_image，请告知用户本次生成超时，由用户决定是否重试。」参数见 `creative_image_constants.py` 的 `POLL_*`。非轮询请求（提交、上传、查能力）不自动重试；其余 503 / 5xx 照旧直接失败。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `PROVIDER_TIMEOUT`（任务顶层 `error_code`，`http_status_code=504`） | 模型网关 → DAB → Sidecar（`creative_image`） | 否（客户端不得自动重试） | 网关单次生图超过 900s 上限，任务 `status=failed`。这次失败**不计费**，但请求可能已经到了上游，所以客户端不得自动重试。Sidecar 不透传上游 `error_message`，返回给模型的是 `Error: 生图失败: ` 加 `IMAGE_TIMEOUT_ERROR`（与桌面端轮询超时同一份文案，不再加「生图任务失败:」前缀），提示模型不要自动再次调用 `creative_image`、由用户决定是否重试。常量 `PROVIDER_TIMEOUT` / `PROVIDER_TIMEOUT_MESSAGE` / `PROVIDER_TIMEOUT_NO_RETRY_HINT` / `IMAGE_TIMEOUT_ERROR` 在 `python/app/tools/creative_image_constants.py`，由 `python/app/tools/test_creative_image.py` 覆盖。其他 `failed` / `canceled` 仍报「生图任务失败: {error_message 或 error_code 或 status}」。 |

## 37. DAB 推理透传码：上游无效工具调用（UPSTREAM_TOOL_CALL_INVALID，0.4.5）

DAB（契约 efc0f44，DAB 仓库 `docs/api/llm-chat.md`）在上游模型吐出无效的工具调用（如 `tool_use` 名字为空）时，以本码结束这次 `/llm/chat`：流式是 `error` 帧（`type` / `error` / `code` / `message` / `retryable=true` / `upstream_service` / `details{reason, block_index}` / `request_id` / `attempt_id` / `revisions`），非流式是 HTTP 502 的 `detail`（字段相同，没有 `type` / `error`）。两条入口经 `app/llm/proxy/errors.py`（`error_from_event` / `error_from_response`）解析成同一份 `BackendProxyHttpError`。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `UPSTREAM_TOOL_CALL_INVALID` | DAB → Sidecar → 前端（SSE `error` 帧） | 是（`retryable=true`） | 这一轮模型输出无效、没有生效。Sidecar：`ainvoke_with_retry` 自动重试**一次**（`llm_retry_codes.DAB_CODE_RETRY_CAPS`，低于常规 3 次退避预算），不切兜底模型（`model_failover_constants.NO_FAILOVER_CODES`）；每次失败先发 `token_retract(scope=attempt)` 撤回这次尝试已外发的正文 / 思考 / 半截工具调用（`docs/events.md` 正文撤回条），所以重试前与最终失败后都不会有残段落盘，用户气泡保留。重试仍失败原样抛出，`error` 帧带 code 与 `retryable=true`。前端目录 `dabErrorCatalog.ts`：`retryMode=bounded`、actions 含 retry ⇒ `canRetry=true`，`pausesQueue=true`；文案 `errors.codes.upstreamToolCallInvalid`（「模型返回了无效的工具调用，这一轮没有生效，可以重试。」）。 |

判定只看 `code`，不依赖 `details.reason`、`block_index` 或 `upstream_service` 的取值（DAB 以后新增 reason 不用改桌面端）。`details` 不进结构化信封（`structured_error_payload` 不带它），不展示、不进模型上下文；`request_id` / `attempt_id` 随信封只进日志与用户主动复制的错误详情；`revisions` 走 sidecar 原有的版本记录（`stream_events.py` 对 error 帧同样 `note_revisions`），不参与判定、不报错。已知范围：撤回帧只发给带 `retractable_text` 的消费方（桌面会话）；子代理（`worker_*`）与 Plan 规划调用照常重试一次，但没有撤回帧。

## 38. 插件 Workspace bridge：请求必须有回应（plugin_workspace_bridge）

插件界面经注入 SDK（`window.stabledgePlugin`）向宿主 `PluginSurfaceHost` 发桥请求，错误经 bridge 响应的 `error.code` 回给插件，不走 `SerializableError`。码的真源是 `plugin/protocol/v2/workspace-bridge.registry.json`（TS `PLUGIN_WORKSPACE_ERROR`、Rust `generated_workspace_protocol::errors`）。本节只登记「插件的请求 Promise 一定结束」相关的触发条件；身份字段（`protocol_version` / `instance_id` / `nonce` / `request_id`）不合法、来源窗口不对、身份核对不过或 surface 已注销的报文仍一律静默丢弃，绝不给不可信来源回包。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WORKSPACE_INVALID_REQUEST` | 否 | 原有：参数校验失败、重复 `request_id`、宿主未处理的 routed 方法（入站闸门限流是另一个码 `PLUGIN_WORKSPACE_RATE_LIMITED`，见 §42）。另有两种触发：(1) 宿主：身份合法且核对可信的请求无法序列化（循环引用、BigInt 等）、`method` 不是 3–80 字符的字符串、或 `params` 不是普通对象（`bridgeValidation.ts` 的 `BRIDGE_PARSE_STATUS.MALFORMED`，message 取固定英文原因 `BRIDGE_MALFORMED_REASON`），与超限请求一样先过去重 / 限流闸门再回包；(2) SDK：`window.parent.postMessage` 同步抛错（结构化克隆失败，如参数含函数、DOM 节点）时，SDK 清掉 pending 条目并以此码拒绝，插件拿到的不再是 DOMException，请求也不会到达宿主。 |
| `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT` | 否 | 原有：宿主 bridge deadline 到期（`bridgeMessaging.ts` 的 `bridgeDeadlineMs`：默认 30 s；`worker.invoke` 为 clamp(`timeout_ms`, 100, 120000) + 5 s；`runtime.*` 15 分钟）。另有 SDK 兜底：SDK 按同一算法再加 5 s 余量（`src-tauri/src/plugin/workspace/sdk_request_script.rs` 的 `SDK_TIMEOUT_SLACK_MS`，与前端常量的一致性由 `sdkBridgeRequest.test.ts` 校验）计时，宿主完全没回包（宿主页面卡死、已卸载）时以此码拒绝，message 为 `Bridge request timed out: the host never answered`；宿主活着时总是宿主的回包先到。兜底之后迟到的回包被忽略。 |
| `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND` | 否 | Q459：`agent.lite.send` 的 `thread={"kind":"id"}` 指定的对话不存在。读别人的对话（`agent.lite.threads.get` 非本插件所建）不是本码，而是 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。 |
| `PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND` | 否 | Q459：`agent.lite.send` 的 `thread={"kind":"new","project_id"}` 指定的项目不存在；省略 `project_id` 落在全局，不报此码。 |
| `PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED` | 否 | Q459：`agent.lite.send` 的 `model_key` 不是用户有权用的模型（可用列表见 `agent.lite.models.list`）。 |
| `PLUGIN_AGENT_LITE_REJECTED` | 视原因 | Q459：宿主拒绝这一轮（模型闸门等），`error.details.reason` 带宿主原因码；排队后发出时被拒走 `agent.lite.run` 事件的 `phase="rejected"`，同样带 `code`、`message`。不再有假成功。 |
| `PLUGIN_AGENT_LITE_UNAVAILABLE` | 是 | Q459：独立窗口或悬浮窗经宿主转主窗口代发 `agent.lite.*`、`agent.trigger`、`account.*` 时主窗口不可用（`account.*` 这时不返回 `status: "unavailable"`）。 |

## 39. 插件 Worker、后台调度与宿主服务（插件手册引用的宿主码）

插件开发手册（`python/app/skills/builtin/plugin-creator/`）引用、但只在宿主实现里以字面量出现的错误码，在此补登记（`npm run check:plugin-creator-docs` 的 R3 反查以本文为准）。这些码不进 `plugin/protocol/**/registry.json`，没有生成常量。宿主内部以 `CODE[:detail]` 文本上抛：经 Tauri 命令时由 `commands/plugins/workers/support.rs` 的 `worker_error` 取首个冒号前的稳定码作 `SerializableError.code`，`message` 保留全文；经 Agent 网关 `/secure/plugin/worker/invoke` 时按 `routes/plugin_worker.rs` 的 `worker_status` 映射 HTTP 状态（含 `DENIED` → 403、`NOT_FOUND` → 404、`INVALID` → 400，其余 422）；Worker 调宿主方法（`host.*`）失败时以 JSON-RPC error `-32010` 收到同一文本。

### 39.1 Worker 调用与生命周期

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WORKER_BINDING_DENIED` | 否 | Agent 经 `/secure/plugin/worker/invoke` 调插件 Worker 且请求带齐 `workspace_id` / `workspace_instance_id` / `snapshot_version` / `skill_name` 时，`PluginWorkspaceContext::validate_agent_binding` 核对不过：会话不是该插件 / 工作区、`skill_name` 不是 `plugin.<plugin_id>`、上下文快照版本比请求旧、插件不存在或没有 Skill 入口。在调用 broker 之前拒绝，经网关为 403。出处：`src-tauri/src/security/server/routes/plugin_worker.rs` 的 `invoke`。 |
| `PLUGIN_WORKER_CANCELLED` | 是 | 调用进行中被 `plugin_worker_cancel` 取消：broker 中止在途 future 并结束对应 Worker 进程（插件 Worker 或全局服务），审计记为 `cancelled`；Worker 侧收不到 `$/cancelRequest`。下次调用会重新拉起进程。出处：`src-tauri/src/plugin_worker/broker.rs` 的 `invoke`（`Abortable` 被中止时的兜底值）。 |
| `PLUGIN_WORKER_METHOD_NOT_DECLARED` | 否 | 调用的 operation 不在 Worker 握手（initialize）返回的 `methods` 里；宿主直接拒绝，不发给 Worker。按需拉起的调用（`invoke_plugin`）和只通知运行中进程的调用（`invoke_if_running`）都会返回，经网关为 422。出处：`src-tauri/src/global_worker/manager/invoke.rs`、`invoke_running.rs`。 |
| `PLUGIN_WORKER_HEALTH_INVALID` | 否 | `activation: on_startup` 的 Worker 由 `start_plugin` 拉起并握手后，`health` 返回的 `status` 不是 `ready` / `degraded`（`HEALTH_READY_STATUSES`）；宿主结束该进程，返回 `PLUGIN_WORKER_HEALTH_INVALID:<status>`，下一次启动重新拉起。出处：`src-tauri/src/global_worker/manager/invoke.rs` 的 `start_plugin`。 |
| `PLUGIN_WORKER_RUNTIME_UNSUPPORTED` | 否 | 插件 Worker 的 `entrypoint` 按后缀选不出运行时：只认 `.py`（Python）、`.js` / `.mjs`（Node）、`.exe` 以及整条路径不含 `.` 的可执行文件，后缀比较区分大小写，其余（`.cjs`、`.ts`、`.PY` 等）一律返回本码。在拉起进程之前判定，不创建进程、不计入崩溃预算；打包和安装都不查入口后缀，所以要到第一次运行才暴露。两条路径：按需拉起的调用（`invoke_plugin`）直接返回本码（Tauri 命令经 `worker_error` 作 `code`，经网关为 422）；启用插件时拉起 `activation: on_startup` 的 Worker（`start_plugin`）返回本码，被包成 `PLUGIN_WORKER_START_FAILED`，本码在 message 里（见 §39.6）。只通知运行中进程的调用（`only_if_running`）不走这里。全局服务按服务清单的 `runtime` 选运行时，选不出时是 `GLOBAL_WORKER_RUNTIME_UNSUPPORTED`，不是本码。出处：`src-tauri/src/global_worker/manager/spawn.rs` 的 `runtime_from_entrypoint`（由 `global_worker/manager/invoke.rs` 的 `invoke_plugin`、`start_plugin` 调用）。 |
| `PLUGIN_WORKER_EXITED` | 是 | Worker JSON-RPC 传输层码（本行到 `PLUGIN_WORKER_QUARANTINED` 共 11 个，常量与注释在 `src-tauri/src/global_worker/codes.rs`；命令层都经 `worker_error` 切出 `code`，`retryable` 字段为 false，本列是语义上能否重试）。Worker 在应答前关闭了 stdout（启动即崩、主动退出、被结束）：`worker.initialize`、`worker.health`、`worker.invoke` 任一请求在 `exchange_inner` 里读到 EOF。属于传输层错误，宿主随即结束该进程；下一次按需调用（`invoke` / `invoke_plugin`）发现进程已退出，先计一次崩溃预算再重拉（预算见 `PLUGIN_WORKER_QUARANTINED`）。两次调用之间退出的进程由下一次调用在发请求前发现，直接计预算并重拉，不返回本码。detail 是该进程 stderr 的尾部：最近 8 行（`STDERR_TAIL_LINES`），每行截 240 字符（`STDERR_LINE_MAX_CHARS`），以竖线分隔拼接；是 Worker 写的原文，不脱敏（host.log 里那份是脱敏的），宿主不往 detail 里加路径。Worker 没往 stderr 写任何东西时只回裸码，不带退出码或信号。经网关通常为 422；`worker_status` 对整段文本做关键字匹配，stderr 里含 `DENIED`、`NOT_FOUND`、`TIMEOUT`、`INVALID` 等字样时会落到别的状态。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `exchange_inner`；尾部缓冲是 `manager/process.rs` 的 `StderrTail`，由 `manager/spawn.rs` 的 `forward_stderr` 写入。 |
| `PLUGIN_WORKER_INVALID_RESPONSE` | 否 | Worker 回的帧不合规，裸码，不带 detail。三种情况：(1) 一行 stdout 不是合法 JSON，或不带 `method` 的帧按 JSON-RPC 响应解析不了（缺 `jsonrpc` / `id`、`id` 不是字符串、有多余字段，响应结构为 `deny_unknown_fields`）：传输层错误，宿主结束进程，下一次按需调用计崩溃预算再重拉；(2) id 匹配的响应 `result` 和 `error` 同时有或同时缺：只让本次调用失败，进程保留；(3) `worker.invoke` 的 `result` 里没有 `output`：只让本次调用失败（`manager/invoke.rs` 的 `invoke_response`）。宿主 control 通知（`plugin_worker/control/notify.rs` 的 `invoke_host`）拿到的结果解析不成 JSON 时也用本码。经网关为 400。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `exchange_inner`。 |
| `PLUGIN_WORKER_INVALID_REQUEST` | 否 | 调用进行中 Worker 发来带 `method` 的帧（`worker.progress` 进度通知除外），但按宿主请求解析不了（`id` 不是字符串、有多余字段等，`WorkerHostRequest` 为 `deny_unknown_fields`），或 `jsonrpc` 不是 `2.0`。传输层错误：宿主结束进程，下一次按需调用计崩溃预算再重拉。裸码。经网关为 400。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `exchange_inner`。 |
| `PLUGIN_WORKER_RESPONSE_MISMATCH` | 否 | 响应帧能解析，但 `jsonrpc` 字段不是 `"2.0"`。传输层错误：宿主结束进程，下一次按需调用计崩溃预算再重拉。id 对不上的响应（上一次超时或取消后迟到的应答）不报本码，记 debug 日志后跳过。裸码。经网关为 422。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `exchange_inner`。 |
| `PLUGIN_WORKER_FRAME_TOO_LARGE` | 否 | 单帧超过 `MAX_FRAME_BYTES`（32 MiB，取自 `plugin/generated_worker_protocol.rs`）。两种情况：(1) 宿主要发的请求序列化后超限：不发给 Worker，不动进程；(2) Worker 回的一行超限：已读到换行符、帧边界仍同步，只让本次调用失败，进程保留，不计崩溃预算。`write_frame` 里另有同一检查兜底，命中时按传输层错误结束进程。宿主回给 Worker 的 `host.*` 应答超限时不报本码，改给 Worker 发 JSON-RPC error `-32004`（`WORKER_PAYLOAD_TOO_LARGE`）。裸码。经网关为 422。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `request`、`exchange_inner`、`write_frame`、`encode_host_response`。 |
| `PLUGIN_WORKER_TIMEOUT` | 是 | 请求超时内没收到 id 匹配的响应。超时时长：`worker.invoke` 默认 `DEFAULT_TIMEOUT_MS` 30 秒，调用方传的值夹在 100 ms～120 秒；`worker.initialize` 30 秒；`start_plugin` 拉起后的 `worker.health` 5 秒（`HEALTH_TIMEOUT_MS`）。超时本身不结束进程，迟到的应答在下一次请求里按 id 跳过。`worker.invoke` 超时后宿主再发一次 `worker.health`，等 `LIVENESS_TIMEOUT_MS`（3 秒）：有正常应答就维持本码、保留进程；否则升级为 `PLUGIN_WORKER_UNRESPONSIVE`。握手和 `start_plugin` 的 health 超时不做这一步，直接返回本码。裸码。经网关为 504。starter 卡把本码和 `PLUGIN_WORKER_UNRESPONSIVE` 都归为 `PLUGIN_STARTER_INVOKE_TIMEOUT`。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `request`、`manager/invoke.rs` 的 `invoke_response` / `settle_timeout`。 |
| `PLUGIN_WORKER_UNRESPONSIVE` | 是 | `worker.invoke` 超时后，`LIVENESS_TIMEOUT_MS`（3 秒）内 `worker.health` 也没有正常应答（超时、回 JSON-RPC error、传输层错误都算），说明事件循环已冻死（典型是沙箱内永不返回的同步系统调用、死循环）。Host 结束进程；下一次按需调用发现进程已退出，计一次崩溃预算再重拉。和 `PLUGIN_WORKER_TIMEOUT` 的区别：TIMEOUT 时进程还能应答 health，进程保留；本码时进程已被结束。只出现在 `worker.invoke`（`invoke`、`invoke_plugin`、`invoke_running_plugin`）。裸码。经网关为 422（文本不含 `TIMEOUT`，不是 504）。出处：`src-tauri/src/global_worker/manager/invoke.rs` 的 `settle_timeout`。 |
| `PLUGIN_WORKER_IO` | 是 | 往 Worker stdin 写请求或 `host.*` 应答、从 stdout 读帧时 IO 失败，通常是管道已断。detail 是 OS 错误文本（`std::io::Error` 的显示文本，Windows 上管道关闭带 `(os error 232)`），宿主不往 detail 里加路径。传输层错误：宿主结束进程，下一次按需调用计崩溃预算再重拉。经网关通常为 422。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `io_error`（由 `write_frame`、`exchange_inner` 调用）。 |
| `PLUGIN_WORKER_REMOTE_ERROR` | 视 detail | Worker 对本次请求回了 JSON-RPC error。message 为 `PLUGIN_WORKER_REMOTE_ERROR:<code>:<message>:<data>`，三段都是 Worker 自己给的：`code` 是整数，`data` 是 JSON 序列化文本，没有 `data` 时为空串（末尾留一个冒号）。只让本次调用失败，进程保留，不计崩溃预算。经网关固定为 422，不按 detail 里的 `DENIED`、`NOT_FOUND` 等字样归类（Worker 文本不受宿主控制）；sidecar 侧怎么处理见本表 `PLUGIN_WORKER_INVOKE_FAILED`。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `exchange_inner`；网关映射在 `security/server/routes/plugin_worker.rs` 的 `worker_status`。 |
| `PLUGIN_WORKER_HANDSHAKE_INVALID` | 否 | `worker.initialize` 的应答校验不过，detail 是按顺序检查到的第一个不合格字段：`protocol_version`（不是 `"2.0"`）、`plugin_id`、`worker_id`（与请求不符；全局服务期望 `service:<service_id>` 和 `<service_id>`）、`features`（不是数组）、`methods`（不是数组，或有空串、非字符串项）。宿主结束进程；下一次按需调用计崩溃预算后重拉并重新握手。启用插件时经 `PLUGIN_WORKER_START_FAILED` 带出（见 §39.6）。经网关为 400。出处：`src-tauri/src/global_worker/manager/rpc.rs` 的 `ensure_initialized`、`validate_handshake`。 |
| `PLUGIN_WORKER_QUARANTINED` | 否 | 同一 Worker 进程槽位在 `CRASH_WINDOW_SECS`（300 秒）内被记满 `CRASH_BUDGET`（3）次退出。只在按需调用（`invoke`、`invoke_plugin`）发请求前发现进程已退出时记一次（`manager/crash_revive.rs` 的 `revive_if_exited` → `record_crash`），同一个已退出的进程只记一次：重拉失败时死进程留在槽位里，之后的调用只再试重拉、返回重拉的错误，不再记账；`start_plugin` 和只通知运行中进程的调用不记。未满预算时先退避 `CRASH_BACKOFF_BASE_MS` × 2^(n−1)（第 1 次 250 ms、第 2 次 500 ms）再重拉；满预算即返回本码，不再重拉。隔离期间每次调用都会再记一次并返回本码，记录满 300 秒才滚出窗口。detail 是最后退出那个进程的 stderr 尾部（规则同 `PLUGIN_WORKER_EXITED`）。全局服务隔离时还会把 `global_worker_service` 对应行的 status 改成 `quarantined`，此后 `resolve` 只认 `enabled` 行，调用返回 `GLOBAL_WORKER_DEPENDENCY_MISSING`，要重新启用服务。清零计数：插件停用 / 卸载（`HostWorkerBroker::stop_plugin` → `stop_key_and_reset_budget`）、安装或覆盖安装后（`stop_plugin_workers_after_install`）、停工作室预览（`stop_preview_workers`）、全局服务设为启用（`global_worker_set_enabled` → `apply_enabled`，先停掉两档进程并清零、再写库），以及 `stop_all`（应用退出、切换账号）。`plugin_worker_cancel` 取消走 `stop_key`，**不**清零，防止反复取消把隔离清掉。插件 Worker 运行状态记为 `quarantined`（`plugin_worker/lifecycle_notify.rs` 的 `runtime_state_for`）。经网关通常为 422。出处：`src-tauri/src/global_worker/manager/lifecycle.rs` 的 `record_crash`。 |
| `PLUGIN_WORKER_FAILED` | 视 message | 命令层兜底码：上抛文本不是 `CODE[:detail]` 形状（OS 错误原文、空串、小写文本等）时 `worker_error` 用它作 `code`，原文留在 `message`。先看 message，再看宿主日志。出处：`src-tauri/src/commands/plugins/workers/support.rs` 的 `PLUGIN_WORKER_FAILED` 常量与 `worker_error`。 |
| `PLUGIN_WORKER_INVOKE_FAILED` | 视 summary | Python sidecar 的 `plugin_worker` 工具经网关 `/secure/plugin/worker/invoke` 调 Worker 失败、又解析不出稳定码时的兜底码；不是宿主返回的码，只出现在交给模型的那行 `Error: plugin worker invocation failed: {"code", "category", "status", "rpc_code", "summary"}` 和 sidecar 的 warning 日志里。两种情况：(1) 调用抛出的异常不是 `httpx.HTTPStatusError`（连不上网关、请求超时等，没有响应体可解析）：`category` 为 `transport`，`status`、`rpc_code` 为 null，`summary` 由「异常类名: 异常文本」生成；(2) 网关回了 HTTP 错误状态，但响应体没有 `code` 字段，`error` 文本（响应体不是 JSON 对象时取响应原文）首个冒号前也不是大写稳定码（`^[A-Z][A-Z0-9_]+$`）或 `PLUGIN_WORKER_REMOTE_ERROR`：`category` 按 HTTP 状态取（400 `invalid_request`、401 `unauthorized`、403 `denied`、404 `not_found`、504 `timeout`，其余 `host_error`），`status` 为该状态，`summary` 由整段 `error` 文本生成。`summary` 一律先截前 8192 字符再脱敏（JWT、cookie / Authorization 头、凭据键值、邮箱、路径、手机号、32 字符以上的高熵串）、压空白，超过 300 字符截断并加「…」。宿主命令层的兜底码是 `PLUGIN_WORKER_FAILED`，不是本码。出处：`python/app/tools/plugin_worker_errors.py` 的 `summarize_worker_exception`、`summarize_error_string`（码常量在 `python/app/tools/plugin_worker_constants.py`）。 |

**`worker.progress` 进度通知不新增错误码**（0.4.5）：Worker 在一次调用中发的进度帧（`request_id` 与当前 JSON-RPC id 不符、`progress` 越界或非有限数、`message` 超 1024 字符、多余字段、整帧超 65536 字节、非界面实例发起的调用、全局服务进程发的进度、被 100 ms 限频窗口丢掉的帧）一律只记 `tracing::debug!` 后丢弃，不回 JSON-RPC error、不让本次调用失败、不终止进程、不计崩溃预算，因此本节没有也不应有对应的码。原因是进度是纯通知：老 Worker 多发一帧、或在握手 / health 期间发一帧，都不应被判成调用失败；要诊断进度没送达，看宿主 debug 日志里的丢弃原因，而不是错误码。事件载荷与投递链路见 `docs/events.md` §2.59，实现见 `src-tauri/src/plugin_worker/progress.rs`（帧校验与丢弃原因在 `progress/frame.rs`）。

### 39.2 Worker 调用宿主方法（host.*）与后台调度

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WORKER_PERMISSION_DENIED` | 否 | Worker 缺少对应 grant（`plugin_worker_grant` 里未授予、已撤销，或插件未启用）：`host.net.fetch` 缺 `net.fetch`；`response_type: "blob"` 的 `host.net.fetch`、`host.blob.read`、`host.blob.delete` 缺 `storage.blob`（安装时不自动授给 Worker）；`host.kv.get` / `set` / `delete` / `list` 缺 `storage.kv`（同样不自动授给 Worker，预览按登记判）；`host.agent.context.get` 缺 Worker 自己的 `agent.context`；`host.service.invoke` 缺 `service.invoke`；命令 `plugin_worker_issue_file_token` 申请的根路径不在 `fs.source.read` 授权范围内；Blob 存储层判定越权时也映射为此码。出处：`src-tauri/src/global_worker/manager/host_calls.rs` 的 `ensure_worker_permission` / `worker_blob_error`、`global_worker/manager/lifecycle.rs`、`commands/plugins/workers/support.rs` 的 `ensure_permission_grant`。 |
| `PLUGIN_WORKER_FILE_TOKEN_EXPIRED` | 否 | 文件令牌已过期（TTL 上限 `MAX_TOKEN_TTL` 15 分钟）或不属于当前调用方：`host.fs.read` / `host.fs.stat` 时令牌被移除；Worker 把令牌转交给全局服务（`transfer_tokens`）时令牌已过期或不属于源调用方。需重新申请令牌。令牌根本不存在时是 `PLUGIN_WORKER_FILE_TOKEN_INVALID`。出处：`src-tauri/src/plugin_worker/token.rs`。 |
| `PLUGIN_WORKER_BLOB_NOT_FOUND` | 否 | `host.blob.read` / `host.blob.delete` 的 `blob_id` 不在该 Worker 可见范围内：不存在，或属于同插件其他 Worker、编辑器会话、其他插件（不区分是否存在）；对界面 `storage.blob.put` 存的 Blob 调 `host.blob.delete` 也返回此码，Blob 保留。返回带 `:detail`。出处：`src-tauri/src/global_worker/manager/host_calls.rs` 的 `worker_blob_error`（`PluginWorkspaceError::NotFound`）。 |
| `PLUGIN_WORKER_KV_KEY_INVALID` | 否 | `host.kv.*` 的 `key`、`cursor` 不是 1–128 字节的 `[A-Za-z0-9._-]`，或 `host.kv.list` 的 `prefix` 非空且不合此规则。返回带 `:detail`。值过大、插件 KV 总量超限沿用界面 KV 的 `PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE`（单项 8 MiB）/ `PLUGIN_WORKSPACE_KV_TOTAL_QUOTA_EXCEEDED`（每插件 256 MiB，与界面 KV 合计），同样带 `:detail`。出处：`src-tauri/src/global_worker/manager/kv_host_calls.rs` 的 `kv_error`。 |
| `PLUGIN_WORKER_KV_STORAGE_FAILED` | 是 | `host.kv.*` 读写本地库失败，或库里存的值不是合法 JSON。返回带 `:detail`。出处：`src-tauri/src/global_worker/manager/kv_host_calls.rs`。 |
| `PLUGIN_WORKER_CONTEXT_UNAVAILABLE` | 否 | `host.agent.context.get` 拿不到上下文，`:detail` 为：`not_agent_binding`（本次调用不是 Agent 发起，或 Agent 没带齐 workspace_id / workspace_instance_id / snapshot_version / skill_name；预览里总是如此）、`session_expired`（绑定的界面会话已关闭或过期）、`binding_revoked`（界面不再获授 `agent.context`、插件或 workspace 对不上，或界面重开后快照从头计数）、`storage`（读快照时宿主内部失败）。读得太频繁不用此码，返回 `PLUGIN_WORKSPACE_RATE_LIMITED:<detail>`（与界面 `context.get` 共用每会话读限流）。出处：`src-tauri/src/global_worker/manager/context_host_calls.rs` 的 `context_error`。 |
| `PLUGIN_WORKER_HOST_CALL_NOT_AVAILABLE` | 否 | Worker 在宿主没有给调用上下文的请求期间发 `host.*` 请求，返回裸码，不带 `:detail`。只有 `worker.invoke`（全局服务的 `invoke`、插件 Worker 的 `invoke_plugin` / `invoke_running_plugin`）带上下文；`worker.initialize` 握手（`rpc.rs` 的 `ensure_initialized`）和 `worker.health`（`start_plugin` 拉起后的健康检查、`invoke.rs` 的 `settle_timeout` 超时后的活性判定）都不带，这期间收到的任何 `host.*` 请求在匹配方法名之前就以本码拒绝。宿主调用要放在处理 `worker.invoke` 时发。出处：`src-tauri/src/global_worker/manager/host_calls.rs` 的 `dispatch_host_request`。 |
| `PLUGIN_WORKER_HOST_METHOD_NOT_ALLOWED` | 否 | Worker 调了宿主不认的 `host.*` 方法，返回裸码，不带 `:detail`。`dispatch_host_request` 先匹配 `host.fs.stat` / `host.fs.read`、`host.net.fetch`、`host.blob.read` / `host.blob.delete`、`host.schedule.upsert` / `remove` / `pause` 和 `host.service.invoke`，其余交给 `extension_host_calls.rs` 的 `dispatch`：它只认 `host.agent.context.get` 和 `host.kv.` 前缀，别的方法名都返回本码；`host.kv.` 前缀下只认 `get` / `set` / `delete` / `list`，其余后缀在查 `storage.kv` 授权之前返回本码。`host.service.invoke` 只在插件 Worker 的调用里放行，全局服务进程（`invoke` 传 `allow_service=false`）调它会落到兜底分支，同样返回本码。老宿主对后加的方法也返回这个码。出处：`src-tauri/src/global_worker/manager/extension_host_calls.rs` 的 `HOST_METHOD_NOT_ALLOWED`（`kv_host_calls.rs` 的 `dispatch` 复用）、`host_calls.rs` 的 `dispatch_host_request`。 |
| `PLUGIN_WORKER_PARAM_REQUIRED` | 否 | Worker 调 `host.*` 时必填参数缺失或类型不对，总是带 `:detail`，形如 `PLUGIN_WORKER_PARAM_REQUIRED:<参数名>`。字符串参数要是字符串，`offset` / `length` 要是非负整数；可选参数（`host.kv.list` 的 `prefix`、`cursor`）可以不传或传 `null`，传了别的类型也报本码。涉及：`host.fs.stat` / `host.fs.read` 的 `file_token`、`path`（`read` 另有 `offset`、`length`），`host.blob.read` 的 `blob_id`、`offset`、`length`，`host.blob.delete` 的 `blob_id`，`host.service.invoke` 的 `service_id`、`method`，`host.kv.get` / `set` / `delete` 的 `key`，`host.kv.set` 的 `value`（缺这个键，或值无法序列化）。`host.blob.*` 和 `host.kv.*` 先查授权再取参。`host.schedule.*` 缺参数报的是 `PLUGIN_SCHEDULE_PARAM_REQUIRED:<参数名>`（`src-tauri/src/plugin_scheduler/worker_api.rs`），不是本码。出处：`src-tauri/src/global_worker/manager/host_params.rs` 的 `value_text`、`value_u64`、`optional_text`、`param_required`（由 `host_calls.rs`、`kv_host_calls.rs` 调用）。 |
| `PLUGIN_WORKER_NET_REQUEST_INVALID` | 否 | `host.net.fetch` 的请求形状不对，返回裸码，不带 `:detail`：`params` 不是 JSON 对象；没有 `url`，或 `url` 不是字符串；整理后的参数重新序列化失败。宿主先查 `net.fetch` 授权，所以缺授权时报的是 `PLUGIN_WORKER_PERMISSION_DENIED`；`url` 检查排在 `credential_refs`（`PLUGIN_CREDENTIAL_REFS_INVALID`）、`file_name`（`PLUGIN_WORKER_NET_FILE_NAME_INVALID`）校验和 `response_type: "blob"` 的 `storage.blob` 授权检查之后。都在发起请求之前拒绝。出处：`src-tauri/src/global_worker/manager/host_calls.rs` 的 `dispatch_host_request`（`host.net.fetch` 分支）。 |
| `PLUGIN_CREDENTIAL_ORIGIN_DENIED` | 否 | 带 `credential_refs` 的 `host.net.fetch`：目标 URL 不是 https、带用户名或密码、没有主机名，或目标 origin 不在所引用凭据声明的 `allowed_origins` 里（大小写不敏感）。在注入凭据、发起请求之前拒绝。出处：`src-tauri/src/plugin/credentials.rs` 的 `resolve_for_fetch`。 |
| `PLUGIN_CREDENTIAL_PLUGIN_DISABLED` | 否 | 宿主要解析插件凭据时，按调用方的插件 id 和版本找不到 status 为 `enabled` 的注册表行：插件已停用或已卸载，或运行中的版本与注册表当前版本不符；创作模式预览也属于这种情况（预览在注册表里只有一条 `uninstalled` 状态的锚点行）。三个入口：(1) Worker 带 `credential_refs` 调 `host.net.fetch`，在注入凭据、发起请求之前拒绝，OAuth 凭据遇 401 强制刷新重试时每一轮都重新核对；(2) 事件通道建连时解析 `credential_refs`，失败后通道进入退避重连，`plugin_event_channel.last_error_code` 记为本码；(3) OAuth 授权回调在兑换授权码之前重查凭据声明，本码放在 `PLUGIN_OAUTH_CONTEXT_CHANGED` 的 message 里，不作为 code 返回。启用对应版本的插件后重新调用。出处：`src-tauri/src/plugin/credentials.rs` 的 `resolve_for_fetch`（由 `global_worker/manager/host_calls.rs` 的 `host.net.fetch` 处理和 `plugin_events/transport.rs` 的 `connection_auth` 调用）与 `declaration_for_enabled_version`（由 `plugin/oauth/authorize.rs` 的 `handle_callback_url` 调用）。 |
| `PLUGIN_SCHEDULE_TRIGGER_NOT_DECLARED` | 否 | `host.schedule.upsert` / `remove` / `pause` 的 `trigger_id` 不在已启用插件 manifest 的 `triggers` 里，或该 trigger 的 `worker` 不是调用方 Worker。Worker 不能创建清单外的 trigger。出处：`src-tauri/src/plugin_scheduler/worker_api.rs` 的 `declared_trigger`。 |
| `PLUGIN_SCHEDULE_INTERVAL_INVALID` | 否 | `host.schedule.upsert`：`interval` 类 trigger 请求的 `interval_seconds` 小于 manifest 的 `minimum_interval_seconds`（未声明时 60 秒）或大于 7 天；`startup` / `resume` 类 trigger 传了 `interval_seconds`。出处：`src-tauri/src/plugin_scheduler/worker_api.rs` 的 `upsert_from_worker`。 |

### 39.3 Surface 宿主服务（plugin_host_service_invoke）

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_HOST_SERVICE_DENIED` | 否 | 插件界面经 `services.invoke` / `net.fetch` 调宿主服务被拒：插件未启用；`host.system_metrics/sample` 未以 `worker: "host"` 声明 `system.metrics.read` 或未获授；`host.net_fetch/fetch` 未以 `worker: "host"` 声明 `net.fetch`，或 Host grant 被拒。以 `SerializableError.code` 返回（`retryable=false`），应展示启用 / 授权指引。出处：`src-tauri/src/commands/system_metrics.rs` 的 `plugin_host_service_invoke`。 |

### 39.4 插件工作区命令（plugin_workspace_*）

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WORKSPACE_DISABLED` | 否 | 插件工作区的 Tauri 命令在注册表里找不到可用的插件，以 `SerializableError.code` 返回，message 为「插件工作区未启用」。触发：(1) `plugin_workspace_open`：插件存在但 status 不是 `enabled`，或清单没有声明 `ui.workspace`（插件不存在时是 `PLUGIN_WORKSPACE_NOT_FOUND`）；(2) 已打开的正式界面会话再调 `plugin_workspace_publish_context`、`plugin_workspace_kv_*`、`plugin_workspace_storage_usage`、`plugin_workspace_blob_*`、`plugin_workspace_export_blob`、`plugin_workspace_open_file`、`plugin_workspace_open_external`、`plugin_workspace_capture_attachment`、`plugin_workspace_agent_trigger_audit` 或 `plugin_editor_save` 时，插件已停用、已卸载，或注册表里的版本与会话打开时的版本不符；(3) `plugin_workspace_drop_ingest`：会话校验通过后插件已不在注册表里。界面经 bridge 发起的请求落到这些命令失败时，宿主前端把命令的 code 原样放进 bridge 响应的 `error.code`，所以插件也可能收到本码；本码不在 bridge registry 里，不归 §38。重新启用插件，升级后重新打开工作区。同一类拒绝走其他路径时码不同：Agent 网关 `/secure/plugin/workspace/action`（emit、invoke_action、附加文件等）统一返回 `PLUGIN_WORKSPACE_REQUEST_FAILED`（HTTP 403）；打开插件窗口时为 `PLUGIN_WINDOW_PERMISSION_DENIED`；打开顶部栏 surface 时为 `PLUGIN_TOPBAR_SURFACE_OPEN_FAILED`；插件资源请求只回 HTTP 状态。创作模式预览拿不到本码：预览界面会话的授权按宿主内存里的预览登记判定，不经过上面的注册表检查；预览清单没有 `ui.workspace` 时宿主不开界面会话；Agent 经网关给预览插件发事件、调动作时宿主内部同样判为未启用，但返回的是 `PLUGIN_WORKSPACE_REQUEST_FAILED`（HTTP 403，message 为 `plugin workspace is disabled`）。出处：`src-tauri/src/commands/plugins/workspace.rs` 的 `workspace_error`（`plugin_editor_save` 经 `commands/plugins/editor.rs` 的 `editor_error` 转交）；产生点为 `plugin/workspace/lifecycle.rs` 的 `open`、`plugin/workspace/storage.rs` 的 `authorized_session`、`plugin/workspace/drop_ingest.rs` 的 `ingest_dropped_files`。 |
| `PLUGIN_WORKSPACE_ASSET_INVALID` | 否 | 插件工作区的 Tauri 命令以 `SerializableError.code` 返回（`retryable=false`，没有 `details`），message 固定为「插件工作区资源无效」，不带 `:detail`。`PluginWorkspaceError::UnsafePath` 和 `AssetInvalid` 两个变体都映射到本码。常见触发：(1) `plugin_workspace_blob_begin`：`media_type` 不在 `ALLOWED_MEDIA_TYPES` 里，或 `filename` 超过 255 字节；(2) `plugin_workspace_blob_commit`：上传内容为空，或内容判定出的类型和声明的 `media_type` 对不上；(3) `plugin_workspace_publish_context`：`context_json` 解析不成 JSON、不是对象，或嵌套深度超过 16（`MAX_CONTEXT_DEPTH`）；(4) `plugin_workspace_open_file`：文件没有扩展名、扩展名不在这次传的 `extensions` 里或推不出类型，或内容和按扩展名推出的类型对不上；(5) `plugin_workspace_drop_ingest`：拖入文件的扩展名不在工作区 `drops` 声明里、不是普通文件，或内容和类型对不上，整批拒绝；(6) `plugin_workspace_export_blob`：导出目标路径为空、文件名是 `.` / `..`，或指向已有目录；(7) `plugin_workspace_open_external`：URL 解析不了、不是 http / https、没有主机名，或带用户名、密码。改输入后再调，原样重试仍会失败。同一变体走其他路径时码不同：Agent 网关 `/secure/plugin/workspace/action` 返回 `PLUGIN_WORKSPACE_REQUEST_FAILED`（`UnsafePath` 为 HTTP 400，`AssetInvalid` 为 422）；插件资源请求（界面文件按清单哈希校验，缺失或被改动时是 `AssetInvalid`）只回 HTTP 状态；Worker 的 `host.blob.*`、`host.net.fetch`（`response_type: "blob"`）遇到 `UnsafePath` 时是 `PLUGIN_WORKER_BLOB_MEDIA_INVALID`，`host.kv.*` 时是 `PLUGIN_WORKER_KV_KEY_INVALID`。出处：`src-tauri/src/commands/plugins/workspace_error.rs` 的 `workspace_error`；产生点为 `plugin/workspace/blob.rs` 的 `blob_begin` / `blob_commit`、`context.rs` 的 `validate_context_json`、`files_dialog.rs`、`drop_ingest.rs`、`external.rs` 的 `validate_external_url`、`blob_host.rs`。 |
| `PLUGIN_PACKAGE_FILES_MISSING` | 否 | 打开已安装插件的界面之前，宿主核对包文件没通过：入口 html 不在或和清单哈希对不上，清单登记的其余 `payload/ui/*` 文件有缺失，或插件版本目录整个不在（杀毒软件删了文件、数据目录被误删、包损坏）。以前这时照样发 token，iframe 拿到空 body 的 422，界面一片空白（0.4.5 修）。Tauri 命令以 `SerializableError.code` 返回（`retryable=false`，没有 `details`），message 为「插件文件缺失或已损坏，请重新安装」；Agent 网关 `/secure/plugin/workspace/action` 的 open 返回本码（HTTP 422，`details.recovery` 为 `reinstall_plugin`）。触发：`plugin_workspace_open`、`plugin_editor_open`，宿主内部打开插件窗口和顶部栏 surface 时也做同样核对，但那两条路径分别以 `PLUGIN_WINDOW_OPEN_FAILED`、`PLUGIN_TOPBAR_SURFACE_OPEN_FAILED` 返回，message 里带本错误的英文描述。重试不会好转：前端在插件面板里提示「插件文件缺失或已损坏」，给出「重新安装」和「卸载（保留数据）」。宿主不会自动删除登记。每次失败记一条 `plugin_package_files_missing` warn（插件 id、版本、包内相对路径、原因 `entry_not_listed` / `entry_missing_or_changed` / `file_missing` / `unsafe_path`，不含绝对路径）。工作室预览不做这项核对，预览包每次启动都刚解包并按清单校验过。出处：`src-tauri/src/plugin/workspace/package_check.rs`；映射在 `commands/plugins/workspace_error.rs` 和 `security/server/routes/plugin_workspace/action_error.rs`。 |

### 39.5 Agent 调插件动作的上限（invoke_action / emit，插件平台 #11）

Agent 网关 `/secure/plugin/workspace/action` 的 `invoke_action`、`emit` 共用 `plugin/workspace/lifecycle.rs` 的 `request_emit`，上限检查在查注册表之前。码在 bridge registry 里（插件手册 `storage-files.md` 错误码表也列了），但只有 Agent 一侧会拿到，插件界面收不到。以前事件名不合法报 `UnsafePath`，经网关成了 `PLUGIN_WORKSPACE_REQUEST_FAILED`「plugin workspace asset path is invalid」；payload 超限报 `QuotaExceeded`，成了「插件工作区存储额度已用完」，两种提示都把人引错方向。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WORKSPACE_ACTION_EVENT_INVALID` | 否 | HTTP 400。事件名为空或超过 `MAX_ACTION_EVENT_BYTES` 80 字节（按 UTF-8 字节，恰好 80 放行）。`details.actualBytes` / `details.limitBytes`。变体 `PluginWorkspaceError::ActionEventInvalid`，网关映射在 `security/server/routes/plugin_workspace/action_error.rs`，Tauri 命令映射在 `commands/plugins/workspace_error.rs`。 |
| `PLUGIN_WORKSPACE_ACTION_PAYLOAD_TOO_LARGE` | 否 | HTTP 413。payload 序列化后超过 `MAX_BRIDGE_MESSAGE_BYTES` 1 MiB。`details.actualBytes` / `details.limitBytes`。变体 `PluginWorkspaceError::ActionPayloadTooLarge`，映射位置同上。与界面发往宿主的 `PLUGIN_WORKSPACE_PAYLOAD_TOO_LARGE`（Bridge 入站闸门）是两条路径。 |

### 39.6 启用插件（plugin_enable）

插件手册 `delivery-troubleshooting.md`「启用失败」表引用的码。启用流程在 `src-tauri/src/plugin/enable_flow.rs` 的 `enable`，两个入口共用：桌面端 Tauri 命令 `plugin_enable`（能力中心开关、安装确认页「安装并启用」），以及 IM 渠道聊天命令 `!plugin on` / `!plugin use`（`src-tauri/src/channel/cli_plugin.rs` 的 `try_enable`）。Tauri 命令以 `SerializableError` 返回，`retryable` 按下表；IM 渠道不透出码，只把 `PLUGIN_NOT_FOUND`、`PLUGIN_DEPENDENCY_BLOCKED` 换成专门的中文回复，其余一律回「进程或 Worker 启动失败」。流程顺序：顶栏分区冲突（只有 Tauri 命令查）→ 读注册表 → 必需服务依赖 → 恢复停用时暂停的授权 → 状态置 `enabling` → 拉起插件进程 → 拉起 `on_startup` Worker → 打开包内 Skill → 同步 sidecar 的 Skill 视图 → 状态置 `enabled`。恢复授权之后任何一步失败，`enable` 都会把授权重新暂停。前端码表镜像在 `src/platform/errorCodes.ts`（`PLUGIN_REGISTRY_FAILED`、`PLUGIN_TOPBAR_CONFLICT`）。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_TOPBAR_CONFLICT` | 否 | 只在 Tauri 命令 `plugin_enable` 里、进入启用流程之前判定：要启用的插件声明了 `contributions.topbar_items`，且其分区（`left` / `center` / `right` / `full`）和另一个状态为 `enabled` 的插件重叠；`full` 和任何分区都冲突。message 为「插件顶部栏分区已被占用」，占用者列在 `details.conflictingPluginIds`（`SerializableErrorDetails` 按 camelCase 序列化）。前端（`PluginManagerSection.tsx`、`PluginFileInstallHost.tsx`）据此弹确认框，用户确认后带 `replace_conflicts: true` 重调：宿主先逐个停用占用者（任一停用失败即返回那次的错误，目标插件不启用），再启用目标插件。IM 渠道的 `!plugin on` / `!plugin use` 不经过这一步，不会返回本码。出处：`src-tauri/src/commands/plugins/lifecycle.rs` 的 `plugin_enable`、`lifecycle/topbar_conflict.rs` 的 `topbar_conflicts`。 |
| `PLUGIN_REGISTRY_FAILED` | 是 | 读写本机插件注册表（SQLite）失败，和插件包内容无关。message 固定为 `plugin registry operation failed`，原始 rusqlite 错误（路径脱敏、带 SQLite 主码与是否 busy）只写本地日志，`op=registry`。插件类 Tauri 命令共用：启用、停用、卸载、目录、图标、词表、凭据、顶栏、工作区授权等命令读写注册表失败时都返回本码；安装时查已装记录失败也是本码（安装事务本身失败是 `PLUGIN_INSTALL_FAILED`）。启用流程中最后一步把状态写成 `enabled` 失败时同样返回本码，这时 Worker、Skill 已经打开，`enable` 只把授权重新暂停，不回滚其余步骤。出处：`src-tauri/src/commands/plugins/mod.rs` 的 `registry_error`、`src-tauri/src/plugin/enable_flow.rs` 的 `registry_error`，日志在 `src-tauri/src/plugin/registry_log.rs`。 |
| `PLUGIN_DEPENDENCY_BLOCKED` | 否 | 启用前核对 `required_services` 里必需（`optional` 不为 `true`）的服务：解析表 `plugin_worker_resolution` 里该插件当前版本的行不是 `resolved`（没装或已装版本都不满足要求），或已解析但 `global_worker_service` 里同 `service_id`、同主版本没有 `status='enabled'` 的行（装了没启用）。与调用时 `GlobalWorkerManager::resolve` 同口径。安装时不拦，启用时才报；此时尚未改动任何状态。message 列出服务，形如「必需服务未安装或版本不满足：a、b；必需服务已安装但未启用：c 1.2.0，请先启用该服务」。读 user.db 本身失败时，数据库错误文本也以本码返回（不可重试）。IM 渠道回「依赖没就绪，需要在桌面端处理」。出处：`src-tauri/src/plugin/enable_flow.rs` 的 `enable`、`src-tauri/src/plugin_worker/resolver.rs` 的 `required_services_ready`。 |
| `PLUGIN_WORKER_GRANT_RESUME_FAILED` | 是 | 恢复停用时暂停的授权失败：`plugin_worker_grant` 里 `granted=1` 且 `revoked_at` 非空的行清掉 `revoked_at`，并把清单中必需的 `worker: "host"` 宿主权限补回已授予（自愈旧版停用留下的 `granted=0`）。在一个 IMMEDIATE 事务里完成（`immediate_with_retry`，撞 SQLITE_BUSY 时整体重做），失败整体回滚；发生在改注册表状态、拉起 Worker 之前，所以注册表状态不变，授权仍是暂停的。message 为数据库错误文本。重新启用即可。出处：`src-tauri/src/plugin_worker/grant_suspension.rs` 的 `resume_plugin_grants`（码常量同文件），由 `src-tauri/src/plugin/enable_flow.rs` 的 `enable` 抛出。 |
| `PLUGIN_WORKER_START_FAILED` | 是 | 插件进程已起来后，按清单顺序拉起 `activation: on_startup` 的 Worker（`HostWorkerBroker::start_on_startup`）失败。message 是失败那一步的原文（`CODE[:detail]`，不拆成 `code`），常见的有：`PLUGIN_WORKER_POLICY_DENIED`（`isolation: "dev_unrestricted"` 的 Worker 没有本电脑模式授权）、`PLUGIN_WORKER_RUNTIME_UNSUPPORTED`（入口后缀，见 §39.1）、`PLUGIN_WORKER_HANDSHAKE_INVALID:<字段>`、`PLUGIN_WORKER_TIMEOUT`（`health` 5 秒 `HEALTH_TIMEOUT_MS` 内没应答）、`PLUGIN_WORKER_HEALTH_INVALID:<status>`，以及注册表里没有这一版本（`PLUGIN_WORKER_BINDING_INVALID`）、清单读不出（`PLUGIN_WORKER_INVALID_MANIFEST`）。失败的 Worker 运行状态连同错误记入运行状态表。回滚：停插件进程、注册表状态置 `failed`（不是 `disabled`）、授权重新暂停；这条回滚不调 `worker_broker.stop_plugin`，同一插件里排在前面、已经拉起的 `on_startup` Worker 不会随之停掉。修好 Worker 后重新启用。出处：`src-tauri/src/plugin/enable_flow.rs` 的 `start_enabled`、`src-tauri/src/plugin_worker/broker.rs` 的 `start_on_startup`。 |
| `PLUGIN_SKILL_LIFECYCLE_FAILED` | 是 | 打开 / 关闭包内 Skill，或让 sidecar 重新加载并拉取 Skill 视图失败（sidecar 还没起来时跳过同步）。启用：写 Skill 开关失败或同步失败都回滚——关回 Skill 开关（同步失败时）、停 Worker、停插件进程、状态置 `disabled`，同步失败的还会再同步一次。停用：关 Skill 开关失败直接返回，此前已停的 Worker 和插件进程不恢复，状态停在 `disabling`；同步失败则恢复授权、状态回 `enabled` 并重新拉起插件进程和 `on_startup` Worker。卸载：同步失败时恢复注册表行、包目录和 Skill，状态回卸载前。message 为底层错误文本。出处：`src-tauri/src/plugin/enable_flow.rs` 的 `start_enabled`、`src-tauri/src/commands/plugins/lifecycle.rs` 的 `disable_steps`、`uninstall_steps`。 |

### 39.7 插件 OAuth 中转回调（callback_mode: https_relay）

插件凭据声明 `callback_mode: "https_relay"` 时，授权回调落在 UserBackend（UB）的固定 https 地址上，桌面端经 `credential_broker.ensure_lease(UserFirst)` 取登录令牌，调 UB 的 `/api/v1/plugin-oauth/relay/{config,begin,exchange,refresh}`：`config` 取 `client_id` / `redirect_uri` / `pkce`，`begin` 登记 `sha256(state)`，之后每 2 秒 `exchange` 轮询一次，直到 `done` / `expired` / `error` 或本机等满 `min(expires_in, 900)` 秒；令牌续期走 `refresh`，`client_secret` 只在 UB。下面三个码只在宿主字面量里出现，以 `PluginOAuthError.code` 返回（经 Tauri 命令、桥 `plugin.oauth.*` 与插件界面看到的 OAuth 状态同一个码）；其余情况沿用已有的 `PLUGIN_OAUTH_*` 码：UB 6404 限流按 `Retry-After`（或 `details.retry_after_seconds`，夹在 2～60 秒）退避后继续轮询，网络错误、5xx、401、6405、6407 按 2 秒递增退避（最多 10 秒）继续轮询，本机等满或 UB 回 `expired` 为 `PLUGIN_OAUTH_STATE_EXPIRED`，UB `error` 状态的 `error_code` 为 `access_denied` → `PLUGIN_OAUTH_AUTHORIZATION_REJECTED`、`upstream_unreachable` → `PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE`、`upstream_invalid_response` → `PLUGIN_OAUTH_RESPONSE_INVALID`、其余 → `PLUGIN_OAUTH_TOKEN_REJECTED`；刷新时 UB 6406（供应商拒绝刷新令牌）→ `PLUGIN_OAUTH_REAUTH_REQUIRED`，会话标记 `reauth_required`；登录账号要求先改密码（403 + 强制改密）时停下，返回 `CREDENTIAL_PASSWORD_CHANGE_REQUIRED`（见 §40）。中转流程不支持手动粘贴回调地址：凭据状态里 `manual_paste` 为 false，桥 `plugin.oauth.complete_manual` 对中转流程回 `TUI_BRIDGE_OAUTH_CALLBACK_UNSUPPORTED`。出处：`src-tauri/src/plugin/oauth/relay/`（码常量在 `relay/mod.rs`，UB 码归类在 `relay/wire.rs`）。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_OAUTH_RELAY_FORBIDDEN` | 否 | UB 回 6408：当前登录方式不能授权第三方。发起授权（`begin`）、轮询（`exchange`）、刷新（`refresh`）都可能拿到；轮询中拿到立即结束流程，刷新时不重试、不进退避。终端版文案 `tui:bridge.oauth.relayForbidden`（「当前登录方式不能授权第三方」）。换用允许授权第三方的账号登录后重试。 |
| `PLUGIN_OAUTH_RELAY_NOT_CONFIGURED` | 否 | 中转条件不满足，没有发起授权：UB 回 6400（中转未开启）或 6401（没有该插件凭据的中转条目）；`config` 里 `enabled` 为 false、`client_id` 为空或超过 512 字符、`redirect_uri` 不是 https（仅调试构建允许 http）；`config.authorization_endpoint` 与清单声明的 `authorization_endpoint` 不一致（忽略末尾 `/`）；登录租约里没有 UB 地址。由 UB 管理员补齐 clients 配置，或修正插件清单。终端版文案 `tui:bridge.oauth.relayNotConfigured`。 |
| `PLUGIN_OAUTH_RELAY_FAILED` | 否 | UB 返回了宿主看不懂的结果：6402 / 6403（参数或 state 被拒）及其他未登记的码、2xx 但 `data` 解析不了、`exchange` 的 `status` 不是 `pending` / `done` / `expired` / `error`，或登录令牌放不进请求头。message 带 HTTP 状态和 UB 码。终端版文案 `tui:bridge.oauth.relayFailed`。 |

## 40. 首次登录强制改密（PASSWORD_CHANGE_REQUIRED，Q-91，0.4.5）

UB 新增「首次登录强制改密」门禁，由 UB 配置开关控制，默认关闭，桌面带识别逻辑的版本发布后才打开。服务端下发的 `must_change_password` = 库内标志 AND 服务端开关：开关关闭时字段恒为 false、access token 不带 `pcr` claim、也不会出现 4223。**桌面只认 `must_change_password` 字段与 4223，不读、不缓存服务端开关。**

**403 不是 401：会话仍然有效。** 命中时不得走 refresh 重试、不得登出、不得清 keyring、不得把租约判为 `SessionInvalid`；只能把用户挡在强制改密页，改密成功后恢复。这与 §36 `PASSWORD_CHANGED`（401，会话已被撤销，必须重新登录）是两回事，两者的识别互不放宽：`PASSWORD_CHANGED` 仍只认 401 + 精确值，前端正则带 `\b`，`PASSWORD_CHANGED` 与 `PASSWORD_CHANGE_REQUIRED` 不会互相误匹配。

三端常量同源，改动需三处同改：Rust `src-tauri/src/credentials/userbackend.rs` 业务码常量区与 `credentials/password_change_required.rs`（随宿主识别一并落地）、前端 TS 常量、Sidecar `python/app/credentials/password_change_required.py`。

| 信号 | 形状 | 判定 |
| --- | --- | --- |
| 登录 / 会话标志 | `op=login` / `sms_login` / `login_join` 响应新增 `must_change_password: bool` 与 `login_method`；`op=me` / `op=refresh` 响应带 `must_change_password`；为 true 时 access token 带 claim `pcr: true` | 只认响应字段；桌面不解析 `pcr`。标志由宿主持有（`CredentialSessionPayload/View.mustChangePassword`、keyring `AuthSession.mustChangePassword`，缺省 false），变化时广播 `auth_password_change_required` / `auth_password_change_cleared`（`docs/events.md` §2.55）。 |
| UB 直连拒绝 | HTTP 403 `{"code":4223,"message":"password change required","data":{"error":"PASSWORD_CHANGE_REQUIRED","request_id":"…","details":{"allowed_ops":[…]}}}` | HTTP 403 且 `code == 4223` 或 `data.error == "PASSWORD_CHANGE_REQUIRED"`，满足其一即命中，以 `code` 为主。覆盖 companies、switch_company、`/desktop-entitlement`、sync push 建连（HTTP 层直接 403）、storage、skills 等；放行 `change_password` / `refresh` / `logout` / `me` / `send_phone_code`。 |
| 经 DAB 转发 | HTTP 403 `{"detail":{"code":4223,"message":"password change required","retryable":false,"error":"PASSWORD_CHANGE_REQUIRED","dab_code":"ENTITLEMENT_UNAVAILABLE","upstream_service":"userbackend","upstream_http_status":403}}` | HTTP 403 且 `detail.code == 4223` 或 `detail.error == "PASSWORD_CHANGE_REQUIRED"`，满足其一即命中，以 `code` 为主（生产 DAB 只带 `code`，可能没有 `error`）。**不看 `dab_code`**（固定 `ENTITLEMENT_UNAVAILABLE`），不得归为「额度不可用」或「登录过期」。`/llm/chat/stream` 在建立 SSE 之前就返回这个普通 403 JSON，不是 SSE `error` 帧。DAB 不读 `pcr`，桌面不加 DAB 侧开关。 |

| 相关 code | 端 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `4223`（UB 业务码） | UB / DAB → 宿主 / 前端 / Sidecar | 否（改密前） | 需要先修改密码。改密走前端 `op=change_password`（接受 user-first token，不需要企业上下文）；成功后保留当前设备（`current_session_kept`）并把标志清为 false，当前 access token 立即可用，refresh 照常轮转，新签发的 token 不再带 `pcr`。前端改密成功后调用 `credential_session_refresh` 触发宿主强制 refresh，以 refresh 响应的 `must_change_password=false` 清除宿主标志（命令返回刷新后的 `CredentialSessionView`）。 |
| `PASSWORD_CHANGE_REQUIRED`（`data.error` / `detail.error`） | UB / DAB → 宿主 / 前端 / Sidecar | 否（改密前） | 4223 的原因标记，作为 `code` 缺失时的补充判定。 |
| `4222`（UB 业务码，HTTP 429） | UB → 前端 | 视提示 | 只出现在 `op=login` / `login_join` 的限频，由前端处理，宿主不处理。前端口径见下文「登录锁定与短信日限（前端）」。 |
| `4501`（UB 业务码，HTTP 403） | UB / DAB → 前端 | 否 | Storage / 企业能力 Router 的实名门禁（`require_real_person_verified`）。前端并入 `UserBackendError.isRealNameRequired`（与旧登录门禁 `4506` 同文案 `auth.error.realNameRequired`）。选企前的实名分支点 `stores/authStoreSupport.ts::realNameGateBeforeSwitch` 读登录响应 `auth_status.real_person_verified`，缺失按未知处理、不拦；实名引导等用户定（Q-91，11-13），目前一律放行。 |

**对外错误码与出处**：

| 对外 code | 端 | 可重试 | 出处与说明 |
| --- | --- | --- | --- |
| `CREDENTIAL_PASSWORD_CHANGE_REQUIRED` | 宿主 → 前端 / Sidecar | 否 | `LeaseError::PasswordChangeRequired`（`src-tauri/src/credentials/lease.rs`，`requires_reauth=false`）。判定在 `credentials/password_change_required.rs`（`body_requires_password_change` / `raw_body_requires_password_change` / `envelope_requires_password_change`）。标志为真时 broker 直接拒签 `Effective` 租约（`broker/password_gate.rs::check_password_gate`，`UserFirst` 照签）；宿主还不知道标志却收到 403 + 4223 时，各客户端经 `credentials/password_change_report.rs::rejected` 把标志置真（`mark_password_change_required`，源 `rejected`）并改报本码。接入点：用户后端 `op` 客户端（`classify_op_error`）、Security Gateway `/secure/agent/credential-lease`（HTTP 403）、企业 Skill `ub_client/envelope.rs::decode_api_error`（`inventory.rs::is_not_applicable` 把它视同不适用）、统一同步 `sync/ub_sync_client.rs`（`SyncError::password_change_required`）、协作分享 `collab/share/client.rs::decode`（`ShareError::password_change_required`，会话打开失败同样保留）、云盘 `cloud_open/fetch.rs`（租约、元数据、下载）与 `cloud_drive/session.rs` / `download.rs` / `upload.rs` / `upload/transfer.rs`（上传错误 `code` 为本码、`storage_status=403`）、UB 待办同步 `issues/sync/stabledge_envelope.rs`（不归为 `ISSUE_SYNC_PERMISSION_MISSING`）、Skill 市场 `commands/skills/helpers.rs` + `types.rs`（经 `tag_message` / `is_tagged` 保留本码，不报 `SKILL_*_OP_FAILED`；租约拒签之外，浏览 / 安装 / 下载 / 卸载的 403 + 4223 响应经 `marketplace_status.rs::status_err` 交 `rejected` 上报并报本码）。 |
| `SYNC_PUSH_PASSWORD_CHANGE_REQUIRED` | 宿主日志 | — | 统一同步推送建流被 403 + 4223 拒绝：循环以 `LoopExit::PasswordChangeRequired` 退出、不退避不刷新，标志置真（见 §11.2.1）。标志为真期间同步 worker 与 UB 待办同步跳过 tick，清除后由 `sync::password_gate::on_password_change_cleared` 唤醒 worker 并重建推送。 |
| `CREDENTIAL_PASSWORD_CHANGE_REQUIRED`（Sidecar） | Sidecar → 前端 | 否 | 推理流：`python/app/llm/proxy/auth_revoked.py::http_error_from_response` 遇 DAB 403 + 4223 把 `code` 记为本码、`retryable=false`（不看 `dab_code`，不归为 `ENTITLEMENT_UNAVAILABLE` 或登录过期，不标记凭据提供器）。宿主拒签的租约错误经 `CredentialLeaseError.from_payload` 原样透传（`python/app/credentials/lease.py::CODE_PASSWORD_CHANGE_REQUIRED`）。直连 DAB 的工具（`credentials/provider.py::raise_for_dab_status`，image_analysis 经此；`tools/creative_image_http.py`）以 `PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE` 失败。判定在 `python/app/credentials/password_change_required.py::is_password_change_required_http_response`。 |
| `KNOWLEDGE_PASSWORD_CHANGE_REQUIRED` | Sidecar → 模型 | 否 | `knowledge` 工具（见 §9.4）：`StorageClient` 租约被拒签或响应 403 + 4223；云盘网关上传与下载都只看结构化的 `error.code == CREDENTIAL_PASSWORD_CHANGE_REQUIRED`（`knowledge/drive_client.py::is_password_change_gateway_error`，字段常量 `drive_write_constants.GATEWAY_ERROR_CODE`），不解析 `error.message`。下载路由 `security/server/routes/cloud_drive.rs::download_error_parts` 在 `SecurityError` 统一错误体（状态与 `{type, message}` 不变）之外补上宿主命令错误码 `error.code`（`GATEWAY_ERROR_CODE_FIELD`，与上传同字段）。 |

**前端识别与改密页**（`src/`）：

- 常量：`api/auth/constants.ts`（`USER_BACKEND_CODE.PASSWORD_CHANGE_REQUIRED`、`PASSWORD_CHANGE_REQUIRED_ERROR`、`PASSWORD_CHANGE_REQUIRED_CODE.CREDENTIAL / KNOWLEDGE`、`USER_BACKEND_FIELD.MUST_CHANGE_PASSWORD`）。
- 判定：`api/auth/passwordChangeRequired.ts::isPasswordChangeRequiredResponse`（403 + UB 顶层 `code` / `data.error`，或 DAB `detail.code` / `detail.error`；不看 `dab_code`）与 `UserBackendError.isPasswordChangeRequired`。接入点：`userBackend.ts::callOp`、`AuthManagerRefresh.ts::responseWithRetry`（企业上下文 403 重建之前）、`storageClient.ts`、宿主事件（`AuthManagerRuntime.ts`）、宿主 / Sidecar 错误码（`features/auth/credentialSessionLogout.ts::takeOverCredentialError`，本轮静默，先调 `credential_session_refresh` 重判再进改密页）、sidecar HTTP 错误（`platform/sidecar.ts::sidecarFetch` 抛 `SidecarHttpError` 前经 `platform/sidecarErrorObserver.ts::notifySidecarHttpError` 广播，`AuthManagerRuntime.ts` 订阅并按 `code` 交 `reportIfPasswordChangeRequiredCode`；观察器只做注册 / 通知，监听器异常只记日志、不影响原抛错）。两条错误码入口的 refresh 重判在 `stores/authPasswordChange.ts::handleRequired` 单飞（`recheckInFlight`）：同一时间只飞一个，结束后才允许下一次。SSE `tool_result` 事件暂无结构化错误码，前端不解析工具结果文本（0.4.7 候选：事件加 `error_code` 走协议 codegen）。
- 流程：`stores/authPasswordChange.ts`（宿主模式：改密后调 `credential_session_refresh`，只认视图 `mustChangePassword`，NotAuthenticated 按登出）与 `stores/authPasswordChangePending.ts`（登录阶段：pending token 只在内存；先看 `change_password` 响应的标志 / 新 token，没有标志时用 pending RT 调 `op=refresh`；refresh 返回 401 或 `4221` 是正常结果，清 pending、回登录页并以提示样式显示 `auth.passwordChange.notice.reloginWithNewPassword`，不重试）。文案 key 与判定码见 `stores/authPasswordChangeSupport.ts`（`PASSWORD_CHANGE_TEXT_KEY`、`REVOKED_AFTER_PASSWORD_CHANGE`）。页面：`components/Auth/PasswordChangePage.tsx`（由 `AuthEntryPage.tsx` 切换）。
- `op=change_password` 失败：`4201` → 旧密码错误（UB 契约为 HTTP 401；`authPasswordChangeSupport.ts::isOldPasswordWrong` 只看业务码，登录阶段先于 `isPendingExpired` 的「401 即过期」分流，留在改密页、不丢 pending、不清 keyring；宿主模式 `callOp` 不经 401 自动重试，`PASSWORD_CHANGED` 只认精确值，也不会登出），`4209` → 缺字段，`code=0` → 网络失败，其余为通用失败加诊断细节。

**登录锁定与短信日限（前端，`src/stores/authRateLimit.ts`）**：

| code | HTTP | 前端处理 |
| --- | --- | --- |
| `4222`（Q-92 登录锁定，`data.error = "LOGIN_TOO_MANY_ATTEMPTS"`） | 429 | 判定以 `code` 为主、`error`（常量 `LOGIN_LOCKED_ERROR`）为辅（`UserBackendError.isLoginLocked`）。剩余秒数依次取 `data.details.retry_after_seconds` → `Retry-After` 头（整数秒或 HTTP 日期）→ 具名常量 `LOGIN_LOCK_FALLBACK_SECONDS = 60`（`retryAfterSecondsOf`；`unwrapEnvelope` 保留 `details` 与头）。UB 默认锁 900s。锁定期间密码正确也会被拒：`authStore.loginLockedUntil` 非空时登录按钮禁用、`submitCredentials` 不发请求；`components/Auth/LoginAlerts.tsx` 用 `useFocusedInterval` 每秒刷新倒计时（`auth.error.loginLocked`），归零后 `clearLoginLock`。与 401 / `4201`（「用户名或密码错误」）分开提示。 |
| `4610`（短信验证码按手机号日限） | 429 | `smsDailyLimitMessage`：`details.retry_after_seconds` ≥ 3600 时「约 N 小时后」（四舍五入），不足 1 小时「预计 1 小时内恢复，请稍后再试」，缺 `details` 回落到不带时长的文案（`auth.error.smsDailyLimit.phone.*`）。不进 4222 倒计时，不按 401 处理；在 `loginErrorMessage` 里优先分流。**桌面暂无触发入口，等短信入口上线时接入。** |
| `4611`（短信验证码按 IP 日限） | 429 | 同 `4610`，文案 `auth.error.smsDailyLimit.ip.*`。**桌面暂无触发入口，等短信入口上线时接入。** |

前端测试：`src/api/auth/passwordChangeRequired.test.ts`、`src/api/auth/AuthManagerRuntime.test.ts`（sidecar 错误码观察）、`src/platform/sidecarErrorObserver.test.ts`、`src/platform/sidecar.test.ts`、`src/stores/authStore.passwordChangeLogin.test.ts`、`src/stores/authStore.passwordChangeHost.test.ts`、`src/stores/authRateLimit.test.ts`、`src/stores/authStore.loginRateLimit.test.ts`、`src/components/Auth/LoginAlerts.test.tsx`、`src/components/Auth/PasswordChangePage.test.tsx`；store 测试共用数据替身 `src/test/authFixtures.ts`。

测试：Rust `credentials/password_change_required.rs`、`password_change_report.rs`、`broker/tests/password_change.rs`、`enterprise_skills/ub_client/envelope.rs`、`sync/error.rs`、`collab/share/error.rs`、`issues/sync/stabledge_envelope.rs`、`commands/skills/marketplace_status.rs`、`security/server/routes/cloud_drive.rs`（下载错误体带 `error.code`）、`sync/push/tests/password_gate_tests.rs` 的内联用例；Sidecar `python/app/credentials/test_password_change_required.py`（三种信封参数化；云盘网关按 `error.code` 判定、只有 message 前缀不算命中）。

## 41. Skill 脚本运行快照（skill_script snapshot，Q-87）

本地 Skill 的 `run_script`（`/secure/skills/script/execute`）经已校验的运行快照缓存（`src-tauri/src/security/skill_script/snapshot_cache/`）取得要运行的那份字节。内置 Skill 授权（`/secure/skills/script/grant`）只在命中本进程已锁住的快照时复用它；未命中就对源目录现算哈希，不建快照，所以授权不会报下表中的两个「快照超限」码。错误经 Security Gateway 的 `GatewayError { code, message, retryable }` 返回，HTTP 状态见 `SkillScriptError::status`。下表只登记与快照相关的码及其新增触发条件，其余 `SKILL_SCRIPT_*` 码的语义不变。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `SKILL_SCRIPT_SNAPSHOT_TOO_LARGE` | 否 | Q-87 新增，HTTP 422。Skill 目录超过运行快照上限：文件数（目录另按同一上限计）超过 `SKILL_MAX_FILES` 50000、单文件超过 `SKILL_MAX_SINGLE_FILE_BYTES` 128 MiB、合计超过 `SKILL_MAX_EXPANDED_BYTES` 1 GiB（与 Skill 安装同档，`StagingLimits::LOCAL_INSTALL`；恰好等于上限放行）。元数据先查一遍、复制时再按实际读到的字节复核。旧实现的快照上限是 1 万个文件 / 256 MiB，超限时返回 `SKILL_SCRIPT_REQUEST_INVALID`；现在改为此码。出处：`snapshot_cache/build.rs` 的 `copy_tree_hashed`、`snapshot_cache/fill.rs` 的 `build`。Sidecar 给模型的提示是「这个 Skill 太大，无法运行」（`python/app/tools/skill_script_action.py` 的 `_GATEWAY_ERROR_HINTS`）。 |
| `SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT` | 是（后台构建继续） | Q-94 新增，HTTP 504，`GatewayError.retryable = true`。准备阶段（查注册表、校验源目录、取得或构建快照、在快照里解析脚本）单独计时，超过 `SNAPSHOT_PREPARE_DEADLINE` 25 秒返回此码，与脚本自身超时 `SKILL_SCRIPT_TIMEOUT` 区分。超时只是网关不再等：已进阻塞线程池的构建照常跑完、留在缓存里，稍后重试即命中，不再复制。时间预算：网关总超时 = 脚本上限 + 快照准备预算。两个数是 `protocol/skill-script-v1` 的 `x-constants`：`SKILL_SCRIPT_MAX_TIMEOUT_SECONDS` 300、`SKILL_SCRIPT_SNAPSHOT_PREPARE_BUDGET_SECONDS` 30，生成到宿主 `security/skill_script/generated_contract.rs`（`sandbox/policy.rs` 的 `SANDBOX_MAX_TIMEOUT_SECS`、`prepare.rs` 的 `SNAPSHOT_PREPARE_BUDGET_SECS` 取自它）和 Sidecar `python/app/skills/generated_skill_script.py`（`app/skills/constants.py` 按原名再导出，`SKILL_SCRIPT_GATEWAY_TIMEOUT_SECONDS` = 两者之和 330，即 Sidecar 调网关的 HTTP 客户端超时），两端一致性由 `check:codegen` 保证。准备计时 = 预算 − `SNAPSHOT_FINISH_RESERVE_SECS` 5，余下 5 秒留给运行后归还快照与 HTTP 往返，保证此码先于 Sidecar 断开返回。只作用于本地 Skill 的执行；内置授权与 sealed 脚本不经此计时。Sidecar 给模型的提示是「快照准备超时，后台仍在准备，稍后重试同一调用」。出处：`prepare.rs` 的 `within_deadline`、`service.rs` 的 `execute`。 |
| `SKILL_SCRIPT_SNAPSHOT_PATH_TOO_LONG` | 否 | Q-87 新增，HTTP 422。快照内有路径超长，和体积超限是两回事。触发条件有三种：(1) 含 `\\?\` 前缀的完整路径的 UTF-16 长度超过 `MAX_SNAPSHOT_PATH_UNITS` 32000（Windows extended-length 上限是 32767，这里留了余量；按构建临时目录计算，Q-94 起它的名字 `.building-<h12>-<32 位>` 比正式快照 `<h12>` / `<h12>-NN` 长 40～43 个字符）；(2) 单个路径段超过 `MAX_PATH_COMPONENT_UNITS` 255；(3) 系统报 `ERROR_FILENAME_EXCED_RANGE`（206）。恰好等于上限的放行。Skill 安装侧没有路径长度或深度上限。Windows 上，缓存根和源目录在入口处转成 `\\?\` 绝对路径（`security/path_norm.rs` 的 `to_verbatim`），宿主的复制、加锁、淘汰、删除都不受 MAX_PATH 限制。Sidecar 给模型的提示是「路径过长，需缩短目录层级或文件名」。出处：`snapshot_cache/build.rs` 的 `check_path_len` / `copy_tree_hashed`。 |
| `SKILL_SCRIPT_HASH_MISMATCH` | 否 | 原有，HTTP 409。快照相关的触发：(0) 内置授权未命中快照，对源目录现算的哈希不等于 `expected_dir_hash`（与 Q-87 之前相同）；(1) 首次构建时复制出的内容哈希不等于请求的 `expected_dir_hash`（源目录已变，临时构建目录随即删除）；(2) `expected_dir_hash` 不是 64 位小写十六进制；(3) 脚本运行结束后核对快照目录清单，发现运行期间被塞进了新文件 / 目录：本次运行结果作废，快照丢弃，下次重建。应重新加载 Skill 再运行。 |
| `SKILL_SCRIPT_EXECUTION_FAILED` | 视情况 | 原有，HTTP 500。快照相关的触发：取不到本机应用目录（快照基目录 `ss` 为空，fail-closed）；缓存根（Q-94 起是 `%LOCALAPPDATA%\<渠道应用目录>\ss\<u8>`）无法创建、不是真实目录，或 `<u8>` 与 `<u8>-1` … `<u8>-15` 全被别的账号占着；快照目录被替换成链接；构建后加锁复核不过；被篡改的快照仍被另一次运行占用、删不掉（那次运行结束后自愈）；同一 `<h12>`（`dir_hash` 前 12 位）的 `<h12>` 与 `<h12>-1` … `<h12>-15` 全被别的内容或别的账号占着。前 12 位相同而完整值不同本身不再报错：旁置清单 `<h12>.manifest` 记完整哈希与账号，对不上就换带后缀的名字重建。先看宿主日志里的 `skill snapshot` 告警。 |

缓存命中时不复制、不扫哈希；重启后首次复用先锁住全部目录和文件、再通过锁句柄流式全量校验，不过就删掉重建。快照的生命周期与清理见 `docs/data-lifecycle.md` 的 `user.skill_snapshot_cache`。

## 42. 插件 Workspace 限流（PLUGIN_WORKSPACE_RATE_LIMITED）

码的真源是 `plugin/protocol/v2/workspace-bridge.registry.json`（TS `PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_RATE_LIMITED`，Rust `generated_workspace_protocol::errors`）。宿主 Rust 侧有两个变体：写侧 `PluginWorkspaceError::RateLimited`、读侧 `ReadRateLimited`（`src-tauri/src/plugin/workspace/types.rs`），对外是同一个码。经 Tauri 命令返回时由 `src-tauri/src/commands/plugins/workspace.rs` 映射为 `SerializableError::retryable`：写侧 message「插件工作区请求过于频繁，请稍后再试」，读侧「插件工作区上下文读取过于频繁」。经 Agent 网关返回时由 `src-tauri/src/security/server/routes/plugin_workspace/action_error.rs` 映射为 HTTP 429、`retryable=true`，`details.scope` 为 `publish` 或 `read`。窗口 API 的限流是另一个码 `PLUGIN_WINDOW_RATE_LIMITED`，不在本节。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WORKSPACE_RATE_LIMITED` | 视触发点 | 以下触发点按代码核实（数值以常量所在文件为准）：(1) 发布上下文 `context.publish`（命令 `plugin_workspace_publish_context`）：每实例每 `CONTEXT_RATE_WINDOW_SECS`（60 s）最多 `MAX_CONTEXT_PUBLISHES_PER_WINDOW`（240）次，超出为写侧 `RateLimited`，可重试；常量与判定在 `src-tauri/src/plugin/workspace/context.rs`。(2) Agent 读上下文 `get_context`（只经网关 `security/server/routes/plugin_workspace/context.rs` 调用）：每实例每 60 s 最多 `MAX_CONTEXT_READS_PER_WINDOW`（600）次，超出为读侧 `ReadRateLimited`，HTTP 429、`details.scope=read`，可重试；同在 `context.rs`。(3) 上传文件 `storage.blob.put`（命令 `plugin_workspace_blob_begin`）：同一实例进行中的上传达到 `MAX_UPLOADS_PER_INSTANCE`（4）个时拒绝新的上传，未完成的上传 `UPLOAD_TTL_SECS`（120 s）后过期；常量在 `src-tauri/src/plugin/workspace.rs`，判定在 `plugin/workspace/blob.rs`，可重试。(4) 打开外部链接 `ui.openExternal`：每实例 `OPEN_EXTERNAL_RATE_WINDOW`（10 s）内最多 `MAX_OPEN_EXTERNAL_PER_WINDOW`（5）次，滑动窗口，常量与计数在 `src-tauri/src/plugin/workspace/external_rate.rs`；只给通过授权、URL 校验和 http 分支、即将交给系统打开的请求计数（`plugin/workspace/external.rs`），超限记 warn 事件 `plugin_workspace_external_rate_limited`（插件 id、工作区 id，不带 URL），预览会话共用同一计数器，可重试。(5) 前端 bridge 入站闸门：同一 surface 实例在 `PLUGIN_BRIDGE_RATE_WINDOW_MS`（1000 ms）内超过 `MAX_PLUGIN_BRIDGE_REQUESTS_PER_WINDOW`（60）个请求时拒绝，常量在 `src/features/plugin-workspace/bridgeConstants.ts`，判定在 `surface/bridgeRequestGate.ts`，经 `bridgeError` 回包、`retryable=false`；重复 `request_id` 不是本码，而是 `PLUGIN_WORKSPACE_INVALID_REQUEST`。(6) 个人信息条 `profile.set_status`：同一条目在 `PLUGIN_PROFILE_STATUS_MIN_INTERVAL_MS`（500 ms，`src/features/plugin-pages/constants.ts`）内再次写入时拒绝，判定在 `src/features/plugin-pages/profileStatus.ts`，`retryable=false`。`agent.trigger` 自 0.4.5（Q459）起不再限频、不返回本码（之前每实例每分钟 3 次、每小时 20 次的限制已删除，对话忙时改为排队）；它和 `agent.lite.*` 仍受第 (5) 项入站闸门约束。插件收到本码时应合并或推迟请求，不要立即原样重发。 |

## 43. 凭证请求源站白名单（CREDENTIAL_ORIGIN_NOT_REGISTERED，Q-104）

宿主带着 keyring 凭证发出的请求只许去服务器表里已登记的 UB 源站。名单 `src-tauri/src/credentials/registered_origins.rs` 由 `scripts/encrypt-servers.mjs` 与 `serverRegistry.ts` 同时生成，判定在 `src-tauri/src/credentials/origin_allowlist.rs`（规则见 `docs/security-gateway.md` §5.2）。常量在 `src-tauri/src/credentials/codes.rs`。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `CREDENTIAL_ORIGIN_NOT_REGISTERED` | 否 | `credential_session_install` 的 `baseUrl` 不是已登记的 UB 源站（未登记、只差端口或 scheme、带 userinfo、非 http(s)、无法解析）：宿主不撤销旧会话、不安装新会话，经 `SerializableError` 返回，message 不回显地址。空 `baseUrl` 仍报 `CREDENTIAL_SESSION_INVALID_ARGUMENT`。`credential_device_trust_op` 不用本码：同样情况下返回 `httpStatus=0`、`networkError="backend route unavailable"`（与 base URL 解析失败同一句），不读 keyring、不发请求，前端按网络失败处理。 |

## 44. 插件发起 Agent 的宿主来源校验（plugin_origin，Q459）

`agent_send_message` 的请求带 `plugin_origin` 时，宿主在发送前核对来源（入口 `src-tauri/src/commands/agent/plugin_origin.rs`，判定与审计在 `src-tauri/src/plugin/workspace/agent_origin.rs` 的 `admit_agent_run`）。拒绝时这一轮不发，经 `SerializableError` 返回下表的码，`message` 是固定英文、不带插件 id、实例 id 或字段名；通过和拒绝都写一行 `plugin_agent_run` 审计（保留规则见 `docs/data-lifecycle.md`「插件发起 Agent 的审计」）。四个码都复用 bridge registry 里已有的 `PLUGIN_WORKSPACE_*`（真源 `plugin/protocol/v2/workspace-bridge.registry.json`），没有新增码。不带 `plugin_origin` 的请求不经这里。判定顺序：先按 `instance_id` 找会话，再看 `run_id`，再看授权，再看请求字段，最后看界面类型。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `PLUGIN_WORKSPACE_SESSION_EXPIRED` | 否 | 当前账号下找不到 `plugin_origin.instance_id` 对应的界面会话（界面已关闭、插件已停用或卸载、换了账号），或找到后会话在授权核对时已失效。message `plugin surface session is invalid or expired`。找不到会话时，审计行的插件 id 记前端自报的值（截到 128 字），界面类型记 `unknown`。 |
| `PLUGIN_WORKSPACE_PERMISSION_DENIED` | 否 | (1) 会话既没有 `agent.lite` 也没有 `agent.trigger`；开发预览只认 `agent.trigger`，有 `agent.lite` 也不算。(2) 界面类型不允许发起 Agent：编辑器、标题栏的会话在授权表之前就被 `src-tauri/src/plugin/workspace/surface_capability.rs` 的 `surface_denies` 拦掉，授予了也不放行。(3) 授权核对返回会话失效和存储失败以外的任何错误（如插件已停用）。(4) 会话的界面类型不是 workspace、开发预览或 window。message `plugin surface may not start an Agent turn`。 |
| `PLUGIN_WORKSPACE_INVALID_REQUEST` | 否 | (1) `plugin_origin.run_id` 为空或超过 128 字（审计行另生成一个 id）。(2) 这一轮不是普通的 Agent Lite：请求带了 `system_origin`、`unattended`、非 null 的 `plan_context`、`unattended_profile`、`allowed_tools`、`schedule_run_id`、`team`、`resume`、`harness_resume`、`compact_only`、`task_builder`、`focus`、`harness`，或 `chat_mode` 不是 `agent`，或模式签名不是 Agent Lite（判定在 `src-tauri/src/commands/agent/request/plugin_refs.rs` 的 `plugin_origin_violation`，取第一个命中的字段）。命中的字段名只写进宿主告警日志事件 `plugin_agent_run_ineligible`，不回给插件、不进审计行。授权不过时先报 `PLUGIN_WORKSPACE_PERMISSION_DENIED`，不报本码。message `plugin agent run is not a plain Agent Lite turn`。 |
| `PLUGIN_WORKSPACE_REQUEST_FAILED` | 是 | 宿主核对不了：会话表的锁中毒，或授权核对时存储读取失败（`PluginWorkspaceError::Storage`）。message `plugin agent run could not be verified`。审计写入本身失败不影响判定结果，不报本码。 |

## 45. 连接与账号中心（connect_hub，Q-146）

本节现在没有自己的错误码。连接与账号中心只有一条只读命令 `connect_hub_overview`：某一处读不出来时只在对应平台卡片标 `readFailed`，命令本身只在任务库打不开时返回 `ISSUE_STORE_FAILED`。账号的增删改仍走各自原来的命令，报原来的 `FORGE_*`（§11）和 `ISSUE_SYNC_*`。

0.4.5 开发期间曾有 `CONNECT_HUB_LEGACY_TOKEN_MISSING`、`CONNECT_HUB_LEGACY_TOKEN_IN_USE` 两个码，用于把任务同步里单独保存的 GitHub 令牌转成代码托管账号、转完后删除。Q-159 定下任务同步和接单只认代码托管账号、不再读这枚令牌，那两条命令和这两个码随之删除，没有随任何版本发布过。GitHub 相关的变化：`issue_sync_credentials_save` 对 GitHub 返回 `ISSUE_SYNC_UNAVAILABLE`（凭据在代码托管账号里管理）；`issue_sync_disconnect` 对 GitHub 只停用同步，不删任何凭据。

## 46. 语音输入（voice_input，0.4.5）

0.4.5 只有输入框听写（宿主录音，转写经公共 `asr_client` 走 DAB）；唤醒词和命令词在 0.4.7 再做。听写会话的常量在 `src-tauri/src/commands/voice_input/codes.rs`，转写服务的常量在 `src-tauri/src/asr_client/codes.rs`；前端镜像都在 `src/platform/voiceErrorCodes.ts`，经 `errorCodes.ts` 展开进 `ERROR_CODE`。

码的传递方式有两种：
- 命令同步返回：走 `SerializableError`。
- 会话线程里出错：拼成 `CODE:说明`，再拆进 `voice_input_event`（`kind=error`）的 `code` 和 `text`，拆分逻辑见 `engine::emit::split_error`。没带码的错误用兜底码 `VOICE_INPUT_FAILED`。

`message` 里不会出现录音内容。都不可自动重试（`retryable=false`），由用户重新点麦克风。

### 46.1 会话与麦克风

| code | 说明 |
| --- | --- |
| `VOICE_INPUT_ALREADY_ACTIVE` | 已有听写会话在进行（含等转写结果）。 |
| `VOICE_INPUT_STATE_POISONED` | 会话状态锁中毒（宿主内部错误）。 |
| `VOICE_INPUT_SESSION_STALE` | 会话已结束，或已被新会话替换。 |
| `VOICE_INPUT_SESSION_CLOSED` | 会话线程已退出，停止 / 取消指令送不到。 |
| `VOICE_INPUT_THREAD_START_FAILED` | 会话线程起不来。 |
| `VOICE_INPUT_FAILED` | 引擎错误没带码时的兜底。 |
| `VOICE_INPUT_NO_SPEECH` | 整个听写会话都没有检测到说话声（开麦后一直没开口，空闲 60 秒退出或用户停止）。没有提交任何识别（转写服务对纯静音会直接失败）。 |
| `VOICE_INPUT_NO_AUDIO` | 开麦后 `NO_AUDIO_ALERT_MS`（5 s）内一帧音频都没收到（设备被占用、驱动不出声等），与「没人说话」区分开。 |
| `VOICE_INPUT_DEVICE_MISSING` | 系统没有默认麦克风。 |
| `VOICE_INPUT_DEVICE_CONFIG_FAILED` | 读取麦克风默认格式失败。 |
| `VOICE_INPUT_DEVICE_START_FAILED` | 打开或启动麦克风流失败，包括系统隐私设置禁止应用使用麦克风。 |
| `VOICE_INPUT_DEVICE_STREAM_FAILED` | 采集中设备流报错（拔出、被其他程序独占等）。 |
| `VOICE_INPUT_DEVICE_CLOSED` | 麦克风输入通道意外关闭。 |
| `VOICE_INPUT_SAMPLE_FORMAT_UNSUPPORTED` | 麦克风采样格式不是 f32 / i16 / u16。 |
| `VOICE_INPUT_BUFFER_OVERFLOW` | 处理跟不上采集，为免上传一段中间缺音的录音已停止。 |
| `VOICE_ASR_AUDIO_ENCODE_FAILED` | 录音编码成上传格式（16 kHz 单声道 WAV）失败。 |

`voice_input_event` 中以下 `code` 不是错误码：
- `kind=final`：这一段为什么切出。`AUTO_STOP` = 说完停顿自动切段，`MAX_DURATION` = 到了单段时长上限，空 = 用户停止或会话收尾。前端常量 `VOICE_FINAL_CODE`（宿主 `FINAL_CODE_*`）。
- `kind=countdown / finishing / ended`：听写为什么（将要）自动结束。`IDLE` = 最后一次说话或打字后 60 秒，`SESSION_LIMIT` = 整场 10 分钟上限，空 = 用户停止。前端常量 `VOICE_END_CODE`（宿主 `END_CODE_*`）。
- `kind=transcribing`：转写阶段 `UPLOADING` / `WAITING` / `PROCESSING`，空 = 刚切出排队中。前端常量 `VOICE_TRANSCRIBING_CODE`。

单段转写失败走 `kind=segment_failed`，`code` 是下表或 46.2 的错误码，听写不中断。

### 46.2 转写服务（asr_client，宿主 → DAB）

听写和 Agent 转写音视频工具共用。与 `AsrErrorKind` 一一对应；听写里经 `voice_input_event`（`kind=error`）或 `voice_input_start` 的同步错误报出。宿主已在客户端内做过退避重试（队列满、上传中断等），报到前端时一律 `retryable=false`。`voice_input_start` 开麦前先查能力声明，不可用时直接报对应的码、不开麦。

| code | 说明 |
| --- | --- |
| `VOICE_ASR_UNAVAILABLE` | 转写服务不可用（兜底）：5xx、服务端说上游不可用、登录租约里没有服务地址、没有支持所需模式的模型。 |
| `VOICE_ASR_NETWORK_FAILED` | 连不上转写服务：网络错误、请求超时、租约临时取不到。 |
| `VOICE_ASR_UNAUTHORIZED` | 没有登录、登录已失效。需要先改密时保留凭据域的 `CREDENTIAL_PASSWORD_CHANGE_REQUIRED`。 |
| `VOICE_ASR_DISABLED` | 转写服务没有开启：能力声明 `enabled=false`，或服务端返回 `ASR_DISABLED`。 |
| `VOICE_ASR_ENTERPRISE_IDENTITY_REQUIRED` | 需要企业身份才能使用。 |
| `VOICE_ASR_COMPANY_SCOPE_FAILED` | 公司作用域校验失败（502 `COMPANY_SCOPE_*`）；不刷新登录，也不登出。 |
| `VOICE_ASR_MODEL_NOT_FOUND` | 指定的模型不存在（已强制刷新能力声明后仍找不到）。 |
| `VOICE_ASR_QUEUE_FULL` | 识别队列已满，退避重提后仍满。 |
| `VOICE_ASR_AUDIO_TOO_LARGE` | 音频大小或时长超过模型声明的上限（本机预检或服务端 413）。 |
| `VOICE_ASR_FORMAT_UNSUPPORTED` | 音频格式不支持：扩展名不在模型声明的列表里，或服务端返回 415。 |
| `VOICE_ASR_AUDIO_EMPTY` | 音频为空。 |
| `VOICE_ASR_UPLOAD_FAILED` | 上传被中断或长度不符，重提后仍失败。 |
| `VOICE_ASR_FILE_UNREADABLE` | 本机音频文件读不出来（只有转写文件时会出现；日志不写路径）。 |
| `VOICE_ASR_TASK_NOT_FOUND` | 识别任务不存在或已过期（任务结束 30 分钟后再查即 404）。 |
| `VOICE_ASR_TASK_FAILED` | 识别失败，`message` 是服务端原文。 |
| `VOICE_ASR_CANCELLED` | 调用方取消了转写。听写里取消走 `kind=cancelled`，不会以错误形式出现。 |
| `VOICE_ASR_TIMEOUT` | 等识别结果超时（听写为 90 秒）。 |
| `VOICE_ASR_PROTOCOL_FAILED` | 服务端响应不符合契约（解析失败、模式非法等）。 |
| `VOICE_ASR_ORIGIN_NOT_TRUSTED` | 仅 Me：本地模型核心回 503 `ORIGIN_NOT_TRUSTED`，语音供应商的地址还没被用户信任；不重试，提示去「模型与供应商」信任该地址。 |

设置页与输入框不直接看这些码：`voice_asr_capability` 只返回 `{ available, reason }`，`reason` 取 `disabled` / `enterprise_identity_required` / `no_models` / `upstream_unavailable` / `not_signed_in` / `unreachable` / `other`，该命令本身不报错。

## 47. 音视频转写（media_transcribe，Agent 工具 transcribe_media，0.4.5）

Agent 工具 `transcribe_media`（sidecar `python/app/tools/transcribe_media_tool.py`）经网关 `/secure/media/transcribe` 调宿主。宿主按对话工作区校验文件，再用随包 ffmpeg 探测、转码、切段，经公共 `asr_client` 逐段识别，只把文字交回 sidecar。常量在 `src-tauri/src/media_transcribe/codes.rs`。

错误体为 `{success: false, error: {code, message, asr_code?, retryable}}`：
- 识别阶段的失败一律报 `MEDIA_TRANSCRIBE_ASR_FAILED`，`asr_client` 的原码（§46.2 的 `VOICE_ASR_*`，或凭据域的改密码）放在 `asr_code`，不另起别名。
- 未开通时报 `MEDIA_TRANSCRIBE_DISABLED`，原因码同样放在 `asr_code`。
- 越出工作区等安全裁决沿用网关统一错误体 `{type, message}`，例如 403 `PathTraversal`，没有 `code`。

终端桥也会返回：`media.transcribe`（终端命令 `/media transcribe`，支2b）走同一条链（参数解析、源文件裁决、后台任务、交回都同网关）。参数或源文件不对时作为请求错误直接返回（越出对话访问范围报 `MEDIA_SAVE_SOURCE_DENIED`）；转写本身的失败经推送 `media.transcribe_progress` 的 `stage: failed` 交回，字段 `code`、`message`、`retryable`、`asr_code` 同上。

sidecar 把这些错误原样转成 `[error] CODE (asr_code): message` 交给模型；`retryable=true` 时附「可稍后重试」。`message` 里不带本机路径、文件名或识别出的文字，宿主日志只记 `code` 与 `asr_code`。

### 47.1 前置条件与参数

| code | HTTP | 可重试 | 说明 |
| --- | --- | --- | --- |
| `MEDIA_TRANSCRIBE_DISABLED` | 403 | 视原因 | 语音识别未开通：能力声明为关闭（`asr_code=VOICE_ASR_DISABLED`），或需要企业身份（`VOICE_ASR_ENTERPRISE_IDENTITY_REQUIRED`）。这两种不可重试。暂时取不到能力声明（未登录、服务不可用）时也报这个码，此时可重试，`asr_code` 是对应原因。查能力声明在一切处理之前，不跑 ffmpeg。 |
| `MEDIA_TRANSCRIBE_DIARIZATION_UNSUPPORTED` | 403 | 否 | 要了 `speakers`，但没有任何模型在能力声明里声明 `features.diarization=true`（只看声明，不看模型名；`modes` 里有 `text-spk` 也不算）。在转码、上传之前就失败。 |
| `MEDIA_TRANSCRIBE_TIMESTAMPS_UNSUPPORTED` | 403 | 否 | 要了 `timestamps`，或 `formats` 里有 srt / vtt / json，但没有任何模型声明 `features.segment_timestamps=true`。在转码、上传之前就失败。 |
| `MEDIA_TRANSCRIBE_MODE_UNSUPPORTED` | 403 | 否 | 已开通，单项能力也都有模型声明，但没有一个模型同时支持所需的组合（如说话人与时间戳分属两个模型），或服务没声明对应的模式；可减少要求后重试。 |
| `MEDIA_TRANSCRIBE_INVALID_ARGUMENT` | 400 | 否 | 参数不合法：路径为空、`formats` 里有 txt / md / srt / vtt / json 以外的值、`start` / `end` 不是秒数或 `hh:mm:ss(.ms)` / `mm:ss`、`end` 不晚于 `start`、已过时的 `output` 不是 `text` / `speakers` / `timestamps`、`language` 超过 16 个字符或含非法字符、`save_to` 指向源文件本身或已有文件夹、`save_to` 与 `formats` 同时给。 |
| `MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE` | 422 | 否 | `start` 不小于媒体时长（探测后才知道，不上传）。`end` 超过时长不报错，截到结尾并在结果 `warnings` 里给 `trim_clamped`。 |
| `MEDIA_TRANSCRIBE_FILE_NOT_FOUND` | 404 | 否 | 源文件不存在。 |
| `MEDIA_TRANSCRIBE_NOT_A_FILE` | 422 | 否 | 源路径不是普通文件（文件夹等）。 |

### 47.2 媒体处理（随包 ffmpeg）

| code | HTTP | 可重试 | 说明 |
| --- | --- | --- | --- |
| `MEDIA_TRANSCRIBE_FFMPEG_MISSING` | 500 | 否 | 安装目录里找不到随包的 ffmpeg（安装不完整）。 |
| `MEDIA_TRANSCRIBE_UNREADABLE` | 422 | 否 | 文件读不出来、格式无法识别或已损坏（ffmpeg 认不出任何流，或读不出时长）。 |
| `MEDIA_TRANSCRIBE_NO_AUDIO` | 422 | 否 | 文件里没有音轨（如纯画面视频）。 |
| `MEDIA_TRANSCRIBE_NO_SPEECH` | 422 | 否 | 整段几乎没有声音（峰值低于 −50 dB），不提交识别；或识别完成但没有文字。 |
| `MEDIA_TRANSCRIBE_TOO_LONG` | 422 | 否 | 时长超过单次转写上限（4 小时）。 |
| `MEDIA_TRANSCRIBE_FORMAT_UNSUPPORTED` | 422 | 否 | 模型声明的上传格式里没有宿主能产出的格式（Opus / WAV）。 |
| `MEDIA_TRANSCRIBE_SEGMENT_TOO_LARGE` | 422 | 否 | 转码后的分段仍超过模型或服务的单文件上限。 |
| `MEDIA_TRANSCRIBE_FFMPEG_FAILED` | 500 | 否 | ffmpeg 启动失败或异常退出。 |
| `MEDIA_TRANSCRIBE_FFMPEG_TIMEOUT` | 504 | 否 | ffmpeg 90 秒没有进度，或超过按时长算的时限（120 秒 + 媒体时长 × 0.5）。 |
| `MEDIA_TRANSCRIBE_TEMP_FAILED` | 500 | 否 | 宿主临时目录（系统临时目录下 `stabledge-media-transcribe/`）建不起来或写不进去。 |

### 47.3 识别、结果与总控

| code | HTTP | 可重试 | 说明 |
| --- | --- | --- | --- |
| `MEDIA_TRANSCRIBE_ASR_FAILED` | 502 | 视 `asr_code` | 某一段识别失败；`asr_code` 为 §46.2 的原码，`message` 是 `asr_client` 的原文案。整次转写按失败处理，不返回部分结果。 |
| `MEDIA_TRANSCRIBE_CANCELLED` | 499 | 否 | 用户停止了本轮（sidecar 断开请求）。宿主会停掉 ffmpeg，并向转写服务发出取消，再清理临时目录。 |
| `MEDIA_TRANSCRIBE_TIMEOUT` | 504 | 是 | 整次转写超过总时限 3 小时（`JOB_TOTAL_TIMEOUT`），已取消。sidecar 的 HTTP 等待比它多 5 分钟。 |
| `MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED` | — | 否 | 不作为失败返回。识别结果写进文件失败（磁盘满、只读、同名序号被占满、没有可写的保存位置）时，正文文件的失败放在**成功**结果的 `save_error` 里并把全文直接交回；导出文件的失败放在 `export_errors[{format, code, message}]` 里。识别结果不丢。 |
| `MEDIA_TRANSCRIBE_EXPORT_UNAVAILABLE` | — | 否 | 不作为失败返回，只出现在成功结果的 `export_errors` 里：识别结果缺少某个导出格式必需的信息（srt / vtt 只出带 `start_ms` / `end_ms` 的句子，一句都没有时才报这个）。正文和其他格式照常返回。 |
| `MEDIA_TRANSCRIBE_INTERNAL` | 500 | 是 | 宿主内部错误：应用尚未就绪、后台任务异常退出。 |

sidecar 独有：`MEDIA_TRANSCRIBE_GATEWAY_UNAVAILABLE` 表示连不上宿主网关（没有结构化错误体），可稍后重试。网关返回无法解析的错误体时，工具回 `[error] HTTP <状态码>`。

### 47.4 成功结果里的提醒（`warnings`）

不是错误码，不影响成功；sidecar 把它们转成 `note:` 行交给模型。常量在 `media_transcribe/constants.rs` 的 `WARNING_*`，sidecar `media_transcribe_constants.WARNING_NOTES` 同步。

| 值 | 含义 |
| --- | --- |
| `speaker_missing` | 要了说话人，模型也声明支持，但结果里一个说话人标签都没有。 |
| `speakers_per_segment` | 媒体分段识别且带了说话人：编号逐段独立，标签带段号（`P2-SPK0`）。 |
| `speakers_dropped` | 只要时间戳。上游的时间戳和说话人出自同一条流水线（没有「只带时间」模式），按 `text-spk-time` 识别后由宿主按要求不输出说话人；计费按时长，和只转文字一样。 |
| `timestamps_missing` | 需要时间，但有的句子 `start_ms` / `end_ms` 是 null（如旧任务）。正文里这些句子不带时间范围，srt / vtt 跳过它们，不编时间。 |
| `trim_clamped` | `end` 超过媒体时长，已截到结尾。 |

## 48. 本地额度账本撞锁（quota_request_ledger，0.4.5）

每轮发流前，宿主先在 `user.db` 的 `quota_request_ledger` 登记一条 pending。原来这一步在异步命令里直接同步写库、撞锁不重试，别的写入（如大对话整段保存）占锁超过 `busy_timeout` 时整轮发送失败，报的是笼统的 `QUOTA_LEDGER_ERROR`。现在登记在 blocking 线程池里跑，查重与写入同在一个 IMMEDIATE 事务里，撞锁按 `BUSY_RETRY_MAX_ATTEMPTS` / `BUSY_RETRY_BASE_DELAY` 整体退避重做，用尽才返回专门的 `QUOTA_LEDGER_BUSY`。

宿主常量在 `src-tauri/src/governance/codes.rs`，登记逻辑在 `governance/quota_begin.rs`，命令错误映射在 `commands/agent/stream_quota.rs`（会话发送 `agent_send_message` 与渠道轮次共用）；前端镜像 `QUOTA_ERROR`（`src/platform/quotaErrorCodes.ts`，未展开进 `ERROR_CODE`），自动重发在 `src/api/agent/startAgentStream.ts`，横幅文案键 `chat:errors.codes.quotaLedgerBusy`。

| code | 可重试 | 通道 | 说明 |
| --- | --- | --- | --- |
| `QUOTA_LEDGER_BUSY` | 是（`retryable = true`） | Tauri command（`agent_send_message`；渠道轮次写进轮次失败原因） | 登记本轮账本记录时退避用尽仍拿不到写锁（`SQLITE_BUSY` / `SQLITE_LOCKED` 及扩展码）。事务已回滚、账本没有写入、本轮没有发出、不计费。按 request_id 幂等，整体重发安全：发流入口等 `QUOTA_LEDGER_BUSY_RETRY_DELAY_MS` 后自动重发同一请求一次，仍失败才按普通发送失败收尾（用户段保留），横幅用专门文案「本地数据库正忙，已自动重试仍未发出，请稍后重发」，诊断报告标为已知（`HOST_KNOWN_ERROR_CODES`）。 |
| `QUOTA_LEDGER_ERROR` | 否 | 同上 | 账本其他失败（开库、非撞锁的 SQL 错误、blocking 线程任务失败），错误文本没有码前缀时的兜底码。 |
| `QUOTA_REQUEST_INVALID` | 否 | 同上 | `quota_request_id` 不是 UUID，或额度项 / 单位非法。 |
| `IDEMPOTENCY_KEY_REUSED` | 否 | 同上 | 同一 `quota_request_id` 已登记但载荷变了；不自动换 key。 |

## 49. 新对话示例卡（plugin_starter，0.4.5）

插件在清单 `contributions.starter_cards` / `starter_provider` 里贡献新对话空白页的示例卡（方案 `uiux-1118/example-cards-v2/示例卡v2方案.md` §4，作者文档 `docs/plugin-developer/contracts.md`「新对话示例卡」）。清单校验在 `src-tauri/src/plugin/manifest/validate_v3_starter.rs`（字段不合规报既有的 `PLUGIN_MANIFEST_INVALID`，`message` 带 `contributions.starter_cards` / `.background` / `contributions.starter_provider`；卡片文字翻译不合规报既有的 `PLUGIN_I18N_INVALID`），背景图字节检查在 `src-tauri/src/plugin/starter/image.rs`，命令在 `src-tauri/src/commands/plugins/starter.rs`。

列表命令 `plugin_starter_cards_list` 不报插件级错误：图片读不出来只丢背景，`starter.list` 失败、超时（1.5 秒）、返回不合规都保留上一次的缓存，只写 `tracing::warn`。`locale` 不合规（非 `zh-CN` / `en` / `zh-Hant-TW` 这类写法，或超过 35 字符）时两条命令都报既有的 `PLUGIN_INVALID_REQUEST`。

| code | 可重试 | 通道 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_STARTER_IMAGE_INVALID` | 否 | 安装（`plugin_install` 等，经 `map_manifest_error`）；桌面端创作者打包（`plugin/pack/mod.rs` 的 `build`，包在 `PackError::Manifest` 里） | 清单静态卡背景引用的图片不在包里，或文件头不是 PNG / JPEG / 静态 WebP、超过 256KB、宽或高超过 1440、是 APNG / 动画 WebP。`message` 为 `<路径>: <原因>`。登记在 `plugin/protocol/v1/registry.json`，生成常量 `codes::PLUGIN_STARTER_IMAGE_INVALID`。动态卡的背景图不在安装时检查，展示时不合规只丢背景。 |
| `PLUGIN_STARTER_CARD_NOT_FOUND` | 否 | Tauri command `plugin_starter_card_invoke`（前端每次点卡都调，fill 只记使用时间，send 复核授权后交回 `sendPrompt`） | 插件未安装或不是 `enabled`；或找不到这张卡（先查动态卡缓存，再查清单静态卡）；或 invoke 卡缺 worker / method；或 send 卡已不在当前列表里（`message` 为 `starter card is not shown`）。前端应重新拉一次列表。 |
| `PLUGIN_STARTER_INVOKE_TIMEOUT` | 是 | 同上 | invoke 卡调 Worker `starter.*` 方法超时（10 秒），broker 返回 `PLUGIN_WORKER_TIMEOUT` 或 `PLUGIN_WORKER_UNRESPONSIVE`，原错误在 `message` 文本里。 |
| `PLUGIN_STARTER_INVOKE_FAILED` | 视原因 | 同上 | 调 Worker `starter.*` 方法的其他失败（Worker 起不来、方法报错等），`message` 为 `starter invoke failed: <broker 错误>`。Worker 返回里的 `opens` 引用没声明的界面不算失败，宿主忽略该字段。0.4.6 起 Worker 可返回 `insert`（对话包裹，见 §58）：`insert` 形状不对、chip 未声明、overrides 超限或路径不合规，或与 `opens` 同时给出，都报这个码（`message` 以 `starter invoke failed: insert:` 开头）。 |
| `PLUGIN_STARTER_SEND_NOT_GRANTED` | 否 | 同上 | send 卡被点时插件没有请求 `agent.trigger`，或插件有工作区而用户在所有工作区都没授予（列表发出后授权被收回）；没有工作区的插件只看清单有没有请求（`plugin/starter/resolve.rs` 的 `starter_send_allowed`）。不发送、不退成填入；前端提示后重新拉列表，这张卡会消失。 |

## 50. 能力合集（power_pack，0.4.5）

能力合集（界面显示名，原名「功力包」；代码标识仍是 power_pack）是用户起名的能力点名清单，存在 `user.db` v68 的 `power_pack` / `power_pack_member`（见 `docs/data-lifecycle.md`「能力合集」）。宿主常量在 `src-tauri/src/commands/power_pack/codes.rs`，命令在同目录 `crud.rs`（`power_pack_list` / `_save` / `_set_pinned` / `_delete` / `_duplicate`）与 `transfer.rs`（`power_pack_export_build` / `_import_preview` / `_import_commit`）；前端常量 `ERROR_CODE.POWER_PACK_*`（`src/platform/errorCodes.ts`），文案键 `skills:powerPack.errors.<CODE>`（zh-CN / en-US）。

| code | 可重试 | 通道 | 说明 |
| --- | --- | --- | --- |
| `POWER_PACK_NOT_FOUND` | 否 | Tauri command | 包 id 不存在（已被删除）。 |
| `POWER_PACK_INVALID` | 否 | 同上 | 草稿不合法：名字为空、超过 40 字符或含控制字符；说明超过 200 字符；图标超过 16 字符；成员种类不在白名单（`skill` / `skill_bundle` / `plugin` / `mcp_server` / `mcp_tool` / `cli` / `kb_folder`）、身份为空或超过 256 字符；去重后超过 12 项。整包拒绝、不写库。 |
| `POWER_PACK_NAME_TAKEN` | 否 | 同上 | 保存或复制时新名字与另一个包重名（去首尾空白、不区分 ASCII 大小写）；导入时自动加 ` (2)`…` (99)` 序号，全被占用才报。 |
| `POWER_PACK_IMPORT_INVALID` | 否 | 同上 | 导入文本超过 64 KB、不是 JSON、`format` 不是 `stabledge.power-pack` 或 `formatVersion` 不是 1、包内容按上面 `POWER_PACK_INVALID` 的口径不合法。预览与提交都会重新解析，不写库。 |
| `POWER_PACK_STORE_FAILED` | 否 | 同上 | 读写 `user.db` 失败（开库、SQL、后台线程任务失败）。 |

## 51. HTML 脚本预览（html_preview，0.4.5）

`html_preview_session_open`（`src-tauri/src/commands/html_preview.rs`）给本地 HTML 开脚本预览会话，经 `SerializableError` 返回，tier 均为 warn。常量定义在 `src-tauri/src/html_preview/constants.rs`，前端镜像在 `src/platform/htmlPreviewErrorCodes.ts`。前端遇到下列任一错误码都**不弹错**：退回静态预览，预览条上给出原因和「重试」。远程工作区路径沿用 `SSH_LOCAL_ONLY_OPERATION`，文件不存在沿用 `VALIDATION_FAILED`。`html_preview_session_close` 幂等，不报错。

预览端口上的单个资源请求不走 IPC，失败只有 HTTP 状态码：400 路径段非法（`.`、`..`、含 `/` `\` `:` NUL）；403 类型不在白名单、逃出文件所在目录、`fs_guard` 拒绝或落在受保护目录；404 令牌无效 / 过期或文件不存在；421 `Host` 不是 `127.0.0.1:<预览端口>`；413 / 503 与浏览器标签预览协议相同（见第 29 节，响应头 `x-stabledge-preview-error`）。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `HTML_PREVIEW_UNAVAILABLE` | 是 | 预览端口还没绑好（Security Gateway 未就绪）。前端稍后自动重试一次，仍失败显示静态预览。 |
| `HTML_PREVIEW_NOT_HTML` | 否 | 不是 `.html` / `.htm` 文件。正常调用不会出现。 |
| `HTML_PREVIEW_PATH_DENIED` | 否 | 文件在受保护目录（应用自身数据等），或直接放在盘符根下（根目录会变成整个盘）。只能静态预览。 |

## 52. Agent 处理同事待办（issue 工具 list_inbox / list_doing / list_review / accept / decline / approve / return，同事三线 ②；另有 0.4.7 P7 的待办计数与 lookup_person）

宿主码在 `src-tauri/src/issues/codes.rs`，由 `/secure/issue/inbox`（及 `inbox/summary`、`person/lookup`）返回；sidecar 码在
`python/app/tools/issue_inbox_constants.py`；前端执行确认卡时自己判出的码在
`src/features/issues/agent-task-action/taskActionErrors.ts`，经 `task_action_failed` 的 free_text（`CODE: 说明`）
回给 sidecar，命令抛的 `CommandError` 照用它自己的码。

| code | 来源 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `ISSUE_ITEM_NOT_FOUND` | 宿主 | 否 | `item_key` 不在本人当前的「待接受」里（已处理、已撤回、写错）。重新 `list_inbox` 再取。 |
| `ISSUE_ITEM_NOT_PENDING` | 宿主 / 前端 | 否 | 这条已经不在等本人处理：宿主侧是已自动接收（`details.key` 是建成的任务 id）；前端执行时在待办页的 store 里刷新后仍找不到也回这个码，卡片收成「已被处理（可能已自动接收）」。 |
| `ISSUE_ITEM_UNSUPPORTED` | 宿主 | 否 | 这种条目不能由 Agent 做这个动作（如被拒回到我手上的任务不能「拒绝」），去待办页处理。 |
| `ISSUE_REVIEW_NOT_PENDING` | 宿主 | 否 | `issue_id` 不在本人「等我验收」的列表里，不能批准或打回。 |
| `ISSUE_AGENT_INBOX_DENIED` | 宿主 / sidecar | 否 | 外部任务的会话（含查不清）不能读本人的待办列表与待办计数（`/secure/issue/inbox/summary`，head `inbox` 键），也不能查人（`/secure/issue/person/lookup`）；不让外部正文借 Agent 看到别的任务或通讯录。sidecar 在远端渠道、无人值守、任务画布调 `lookup_person` 时也回这个码。不要重试。 |
| `ISSUE_PERSON_LOOKUP_UNSUPPORTED` | 宿主 | 否 | `lookup_person`（0.4.7 P7）：这个来源没有查人能力，或它的 CLI / MCP 适配器还没落地；平台表里没有的来源也回这个码。P4 起 CLI 来源的规格声明了查人命令（`ops.person`）时走通用 CLI 适配器，失败码见 §65。 |
| `ISSUE_ACTION_NEEDS_CONFIRMATION` | sidecar / 宿主 | 否 | 没有在场用户能点确认卡（无人值守、远程渠道、任务画布），四个动手动作一律拒绝；不要重试。0.4.7 P6 起宿主也回这个码：`/secure/issue/ext/decide`（`decide_external`）按真值表拒绝外部任务 / 渠道 / 远端控制会话、宿主没有本轮记录的调用、权限档不允许写的无人值守（`platform/ext_decide_gate.rs`，方案 §5.4）；sidecar 在远端渠道、任务画布调 `decide_external` 时不打宿主直接回。 |
| `ISSUE_ACTION_ARGUMENT_INVALID` | sidecar | 否 | 参数不对（缺 item_key / issue_id、to_thread 不认识、理由超长、decline / return 缺理由、lookup_person 缺 source / query 或关键词超过 100 字等），改了再调。 |
| `ISSUE_ACTION_HOST_UNAVAILABLE` | sidecar | 是 | 任务服务（宿主 `/secure/issue/inbox`）暂时不可用或超时。 |
| `ISSUE_ACTION_TARGET_MISSING` | 前端 | 否 | 确认卡题面里的 `item_key` 认不出来（格式不是 `<来源>:<原始 id>`）。正常不会出现。 |
| `ISSUE_ACTION_ACCEPTED_WITHOUT_ISSUE` | 前端 | 否 | 同事任务已替本人接受，但本机待办没建好；待办页「去看看」可补建。 |
| `ISSUE_ACTION_EXEC_FAILED` | 前端 | 视情况 | 执行失败且没有错误码（如按需加载执行模块失败）。到待办页再试。 |

## 53. 宿主安全网关补登记（`src-tauri/src/security/`）

逐个核对 `security/` 下的错误码常量和字面量后补登记的码。宿主 Security Gateway 的错误有两种形状：

- 带码信封 `{ code, message, retryable }`：Skill 脚本、Skill 安装、凭证租约等路由用各自的 `GatewayError` / `CredentialLeaseError`。
- 统一错误体 `{ success: false, error: { type, message } }`：其他路由返回 `SecurityError`（`security/error.rs`）。这种形状下码写在 `error.message` 开头，格式为 `<CODE>: <说明>` 或只有 `<CODE>`。HTTP 状态按变体决定：`Validation` 400、`Unauthorized` 401、`Conflict` 409、`SandboxExecution` 500。

### 53.1 Skill 脚本执行（skill_script，`/secure/skills/script/*`）

码在 `security/skill_script/error.rs` 的 `SkillScriptError::code()`，HTTP 状态见 `status()`。是否可重试由 `routes/skill_script.rs` 的 `route_error` 决定：只有 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE`、`SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT`（§41）、`SKILL_SCRIPT_SANDBOX_PREPARING`、`SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING`、`SKILL_SCRIPT_SANDBOX_NETWORK_BUSY` 和 sealed 路径的钥匙串不可用为 `true`。与快照有关的码（`SNAPSHOT_*`、`HASH_MISMATCH`、`EXECUTION_FAILED`）见 §41。sidecar 给模型的提示在 `python/app/tools/skill_script_action.py` 的 `_GATEWAY_ERROR_HINTS`。

| code | 可重试 | HTTP | 说明 |
| --- | --- | --- | --- |
| `SKILL_SCRIPT_UNAUTHORIZED` | 否 | 401 | 路由内的 token 二次校验失败（`authorize`）。正常情况下全局中间件会先返回 `GATEWAY_UNAUTHORIZED`（§53.4），这个码只在中间件失效时作兜底。 |
| `SKILL_SCRIPT_REQUEST_INVALID` | 否 | 422 | 请求参数不合法：`thread_id` / `skill_name` 为空，`expected_dir_hash` 不是 64 位，`tool_call_id` 为空，`timeout_seconds` 为 0 或超过 `SANDBOX_MAX_TIMEOUT_SECS`，`argv` 超过 64 项、单项超过 8 KiB 或合计超过 64 KiB（`validation.rs`）。 |
| `SKILL_SCRIPT_VERSION_MISMATCH` | 否 | 409 | 仅 sealed 路径：请求的版本不是本机已安装的版本（`sealed.rs`）。重新加载该 Skill。 |
| `SKILL_SCRIPT_NOT_FOUND` | 否 | 404 | 注册表里没有这个 Skill，或查询注册表失败（`validation.rs::find_skill`）。sealed 路径下本机没有该 Skill 的 sealed 运行记录时，也返回这个码。 |
| `SKILL_SCRIPT_DISABLED` | 否 | 403 | Skill 已停用（执行与内置授权两条路径都会检查）。 |
| `SKILL_SCRIPT_PATH_INVALID` | 否 | 422 | 路径不合法。触发情况：Skill 源目录无法规范化；非内置 Skill 不在 `skills/user` 或 `skills/plugins` 下；脚本路径为空、是绝对路径、以 `~` 开头、含 `:`、`.`、`..` 或空段；脚本不存在、是符号链接或不是普通文件；内置授权时 SKILL.md 的 `name` 与注册表不一致。 |
| `SKILL_SCRIPT_OUTSIDE_SCRIPTS` | 否 | 422 | 脚本不在 Skill 的 `scripts/` 目录内，或该 Skill 根本没有 `scripts/`。 |
| `SKILL_SCRIPT_BUILTIN_GRANT_REQUIRED` | 否 | 403 | 运行内置 Skill 的脚本时，本次 thread、Skill 名、目录哈希、源目录在本进程里没有可用的授权：从没授权过，或闲置超过 30 分钟（`BUILTIN_GRANT_IDLE_TTL`，`grants.rs`）后被清掉。重新加载 Skill，sidecar 会再向 `/secure/skills/script/grant` 取授权。 |
| `SKILL_SCRIPT_UNSUPPORTED_RUNTIME` | 否 | 422 | 扩展名对应不到 Python / Node / TypeScript / Bash；或随包运行时（python / node / tsx 入口）找不到；或拼 PATH 失败；或运行时为预留的 `Native`（`runtime.rs`）。 |
| `SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND` | 否 | 422 | 运行 `.sh` 脚本时本机找不到 Git Bash（`runtime_bin::bash_exe`）。需要安装 Git for Windows。 |
| `SKILL_SCRIPT_NETWORK_HOST_INVALID` | 否 | 422 | `network_hosts` 超过 16 个，或某一项超过 253 字节（只剩请求体积上限；声明不再限制联网目标，也不再按 IP、端口、`localhost` 等形状拒收）。sealed 路径声明里的空项 / 超长项只丢弃该项，超过 16 个只取前 16 个，不报错（`sanitize_declared_hosts`）。 |
| `SKILL_SCRIPT_WORKSPACE_UNAVAILABLE` | 否 | 422 | 对话没有绑定本地项目（SSH 项目、未配置全局项目目录的全局对话、远端优先的联调组都算），或项目目录无法规范化、不是目录。脚本只能在本地项目里运行。 |
| `SKILL_SCRIPT_WORKSPACE_PROTECTED` | 否 | 422 | 脚本的可写根（对话绑定的本地项目目录；全局对话为全局项目目录）等于受保护目录，或落在受保护目录里且不在豁免子树内。可写根包住受保护目录（例如项目绑在用户主目录上）时不报这个码：Windows 后端把被包住的目录遮挡在可写范围外后照常执行（断开它的继承，不再继承可写根授给 AppContainer 的允许：应用数据类拒读拒写、安装目录只拒写；授权掩码都不含删除权，脚本改不了它和各级上级的名；结束后恢复继承，见 `sandbox/NOTES.md`）；Linux 后端让启动器把被包住的应用数据类目录遮住（`--mask`，见 §190：脚本看到的是空目录，写不进、改不了名）后照常执行，被包住的是安装目录时做不到只拒写、仍按此拒绝（装出来的包在系统目录里，工作区包不住；开发构建把仓库当工作区时会碰到）；还不会遮挡的 macOS 仍按此拒绝。受保护目录 = `DataRoot::protected_app_data_roots()` 的全部条目 + setup 登记的以应用标识命名的目录（Tauri `app_local_data_dir` / `app_data_dir` / `app_cache_dir` / `app_config_dir` / `app_log_dir`，含 WebView2 登录态）+ 插件数据根（应用数据类）+ 安装目录（可执行文件所在目录）；豁免子树与文件通道同源（`FileSecurityGuard::product_exempt_subtrees`：对话产出目录、子代理工作树、当前账号默认知识库）。由 §53.2 的 `SANDBOX_WORKSPACE_PROTECTED` 映射而来，本地与 sealed 两条路径都会返回。处理方式：把项目绑定到应用数据与安装目录以外的普通文件夹（macOS 上包住时、Linux 上包住安装目录时改绑到更具体的子目录）。sidecar 提示见 `_GATEWAY_ERROR_HINTS`。 |
| `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` | 是（Linux 上否） | 503 | OS 沙箱当前不可用。由 §53.2 的 `SANDBOX_UNAVAILABLE`、`SANDBOX_WFP_SETUP_FAILED`、`SANDBOX_SETUP_FAILED` 映射而来（`map_sandbox_error`）；本次 CONNECT 代理没能启动时也返回这个码（`runtime.rs::attach_network`，每次调用都会启动）。Linux 例外：`retryable` 为否（缺的是系统能力，重试无效，`routes/skill_script.rs::route_error`）。信封可带可选字段 `reason`（仅 Linux、仅本地 Skill 的 `execute`；没有原因时字段不出现，别的平台和 `execute-sealed` 永远不带），取值见 §190.3（除 `UNRECOGNIZED`、`NOT_APPLICABLE`），字段说明见 §190 映射表后。 |
| `SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED` | 否 | 503 | 脚本声明了 `network_hosts`（明确要联网），但 Windows 沙箱联网服务没有就绪：正式包里 WFP 服务未安装；调试构建没有用 `STABLEDGE_WFP_DEV_HELPER=1` 启动。未声明的脚本遇到同样情况不报这个码，而是断网继续跑，stderr 第一行为 `[stabledge] SANDBOX_NETWORK_OFFLINE: WFP_HELPER_NOT_INSTALLED` 或 `…: WFP_DEV_HELPER_DISABLED`（`sandbox/windows_network.rs`）。由 `SANDBOX_NETWORK_SETUP_REQUIRED` 映射而来。处理方式：正式包到「设置 › Agent › Windows Skill 沙箱联网」安装；调试构建带上这个环境变量重启。 |
| `SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED` | 否 | 503 | 脚本声明了 `network_hosts`，但本机 WFP 联网服务是老协议版本（升级后仍是 v1 助手）。未声明的脚本断网继续跑，stderr 第一行为 `[stabledge] SANDBOX_NETWORK_OFFLINE: WFP_HELPER_NEEDS_REPAIR`。由 `SANDBOX_NETWORK_HELPER_OUTDATED` 映射而来。处理方式：到「设置 › Agent › Windows Skill 沙箱联网」点「修复」（需要 UAC）。 |
| `SKILL_SCRIPT_SANDBOX_RESTORE_FAILED` | 否 | 500 | 脚本已运行（或超时 / 启动失败），但 Windows 遮挡结束后没能把受保护目录的继承恢复原样，由 §53.2 的 `SANDBOX_ACL_RESTORE_FAILED` 映射而来；优先于运行结果上报。算「可能已启动」（`SkillScriptError::may_have_started`），sealed 路径会进失败账本、不允许当作没跑过而重放。断开的目录里用户、SYSTEM、管理员的权限一条不少，应用自身读写不受影响；残留标记留在数据根 `sandbox-detach/` 下，下次启动自动再恢复，下次运行脚本遇到时也会接管并在结束时恢复。sidecar 提示见 `_GATEWAY_ERROR_HINTS`（提示「下次启动」会自动恢复）。 |
| `SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE` | 否 | 500 | 0.4.5，仅 Windows：启动脚本前核验遮挡没通过，脚本没有启动（fail closed）。核验（`sandbox/windows_mask_verify.rs`）查应用数据类受保护目录 P 本身和它的直接子项（运行根除外）：本次进程令牌里的 SID（工作区固定 SID、ALL APPLICATION PACKAGES `S-1-15-2-1`、ALL RESTRICTED APPLICATION PACKAGES `S-1-15-2-2`、能力 SID，联网时加 internetClient）有超出通道权限的显式允许就报本码，宿主不替用户改显式 ACE；继承来的越权允许先在 P 的子树里清掉再复查，清不掉也报本码；读不到 DACL 一律当越权。由 §53.2 的 `SANDBOX_MASK_INCOMPLETE` 映射而来。不算「可能已启动」，sealed 账本允许同一 `tool_call_id` 重试，但重试结果不变。处理方式：去掉应用数据目录里对上述 SID 的显式授权（多为手工 `icacls` 或第三方工具所加，见 `sandbox/NOTES.md`「残留面与手动清理」）。sidecar 提示见 `_GATEWAY_ERROR_HINTS`。 |
| `SKILL_SCRIPT_SANDBOX_PREPARING` | 是 | 503 | 0.4.5，仅 Windows：首次在这个工作区运行脚本，持久授权还在后台铺（`sandbox/windows_grant_job.rs`），宿主等了 `SKILL_SCRIPT_SANDBOX_PREPARE_WAIT_SECONDS`（15 秒，`protocol/skill-script-v1` 常量）还没铺完。信封多一个字段 `progress`（已处理对象数，只有本码带）。脚本没有启动，不算「可能已启动」。sidecar 收到后发状态帧 `@i18n:status.sandboxPreparing:<progress>` 并重试同一调用（`app/tools/skill_script_prepare_wait.py`），累计不超过 `SKILL_SCRIPT_SANDBOX_PREPARE_MAX_SECONDS`（1800 秒），超过后才把本码交给模型；重试接上同一个后台任务，不重铺。用户停止工具调用后 sidecar 不再重试，后台任务没有等待者 30 秒后自行停下，登记保持 `Pending`，下次续铺。由 §53.2 的 `SANDBOX_PREPARING` 映射而来。网关单次请求的 HTTP 超时 = 脚本上限 + 快照准备预算 + 本等待（`SKILL_SCRIPT_GATEWAY_TIMEOUT_SECONDS` = 345）。 |
| `SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING` | 是 | 503 | 0.4.5，仅 Windows：同 `SKILL_SCRIPT_SANDBOX_PREPARING`，但登记是上次中断留下的 `Pending`（同一目录、同一 SID，`windows_grant_store.rs::GrantRecord::interrupted`）——上次铺到一半被停止、宿主被杀或断电，这次运行正接着铺。Pending 期间脚本一律不启动，不会静默失败：消息为 "…not ready yet: the previous preparation was interrupted and is resuming now (N items checked so far); the script has not started, retry the same call shortly"。信封同样带 `progress`（本轮已检查的对象数，已铺过的只读不写）。sidecar 同样自动重试，状态帧换成 `@i18n:status.sandboxResuming:<progress>`（中文「Skill 脚本沙盒权限还没准备好：上次准备中断了，正在接着准备（已处理 N 项）」）；超过 1800 秒后交给模型的提示写明「上次中断了、正在接着准备、脚本没跑、稍后重试」。续铺只在真要在该工作区跑脚本时发生，启动时不自动续铺。不算「可能已启动」。由 §53.2 的 `SANDBOX_PREPARE_RESUMING` 映射而来。 |
| `SKILL_SCRIPT_SANDBOX_NETWORK_BUSY` | 是 | 409 | 0.4.5，仅 Windows：同一工作区（同一固定 SID）正有联网方式不同的脚本在跑（一个联网、一个断网）。WFP 过滤按 SID 装，联网租约存续期间断网运行也能连上本机回环，会破坏它的断网承诺，所以后来者返回本码（`sandbox/windows_network_share.rs`）；都联网时共用一份租约、都断网时互不相干。脚本没有启动。由 §53.2 的 `SANDBOX_NETWORK_MODE_CONFLICT` 映射而来。处理方式：等另一个脚本结束后重试。 |
| `SKILL_SCRIPT_TIMEOUT` | 否 | 504 | 脚本运行超过 `timeout_seconds`，已被宿主终止（由 `SANDBOX_TIMEOUT` 映射而来）。注意与快照准备超时 `SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT`（§41）区分。 |
| `SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED` | 否 | 422 | Linux 沙箱新增；码本身不分平台，现在只有 Linux 的沙箱后端会报。这次调用里所有进程加起来用的内存超过了沙箱的整组内存上限，整组已被宿主结束（由 §53.2 的 `SANDBOX_MEMORY_LIMIT_EXCEEDED` 映射而来）。上限由每进程上限推出来（`sandbox/policy.rs::group_memory_bytes`：每进程上限 × 4 ＋ 64 MiB；Skill 脚本的每进程上限是 512 MiB，整组即 2112 MiB）。HTTP 422：请求本身没问题，但在现有限制下处理不了，和 `SKILL_SCRIPT_SNAPSHOT_TOO_LARGE` 同一类；原样重跑结果相同，所以不可重试。**和超时一样不交回已产生的输出**（里面有进程是半路被结束的，输出不完整），不管主进程的退出码是几。算「可能已启动」（`SkillScriptError::may_have_started`），sealed 路径会进失败账本、不允许当作没跑过而重放。确认不了这一组已经没有进程时不报本码，报 `SKILL_SCRIPT_EXECUTION_FAILED`（由 `SANDBOX_WAIT_FAILED` 映射），真实原因只记进本机日志。已知限制：退出后读不出内存计数时判不了超没超限，报的是脚本自己的结果（见 190.4）；长驻插件 Worker 超限不报本码（见 190.4）。 |

沙箱的其他失败（`SANDBOX_SPAWN_FAILED`、`SANDBOX_WAIT_FAILED`、策略校验失败）一律映射为 `SKILL_SCRIPT_EXECUTION_FAILED`（§41，HTTP 500）。

### 53.2 OS 沙箱（sandbox，`security/sandbox/`）

`SandboxError`（`security/sandbox/error.rs`）是宿主内部错误。它的 `Display` 文本就是下表的码，但**不会原样出现在网关或命令的返回里**。对外有两个出口：

- Skill 脚本：按 §53.1 映射成 `SKILL_SCRIPT_*`。日志事件 `skill script sandbox failed` 的 `sandbox_error` 字段记一个短码（`skill_script/error.rs::sandbox_error_code`）：`POLICY_REJECTED`、`WORKSPACE_PROTECTED`、`UNAVAILABLE`、`NETWORK_SETUP_REQUIRED`、`NETWORK_HELPER_OUTDATED`、`WFP_SETUP_FAILED`、`SETUP_FAILED`、`SPAWN_FAILED`、`WAIT_FAILED`、`TIMEOUT`、`MEMORY_LIMIT_EXCEEDED`、`ACL_RESTORE_FAILED`、`MASK_INCOMPLETE`、`PREPARING`、`PREPARE_RESUMING`、`NETWORK_MODE_CONFLICT`。
- 设置页 Tauri 命令 `sandbox_network_configure`（`commands/sandbox_network.rs`）：任何 `SandboxError` 都统一返回 `SANDBOX_NETWORK_SETUP_FAILED`（`SerializableError::unavailable`），见表末行。

| code | 日志短码 | 对外映射 | 说明 |
| --- | --- | --- | --- |
| `SANDBOX_WORKSPACE_PROTECTED` | `WORKSPACE_PROTECTED` | `SKILL_SCRIPT_WORKSPACE_PROTECTED` | `SandboxPolicy::validate(protected)`（`sandbox/policy.rs`）发现某个可写根等于受保护目录、或落在里面且不在豁免子树内，判定在 `sandbox/protected.rs` 的 `ProtectedRoots::rejects`；包住受保护目录时 `validate` 返回 `ProtectedRoots::contained_in` 的结果交给后端遮挡（Windows：`sandbox/windows_acl_deny.rs`，断开受保护目录的继承，见 `windows_acl_detach.rs`；Linux：`sandbox/linux_protected.rs` 的 `with_contained` 把应用数据类的并进自己的名单让启动器遮，安装目录类的返回本码），不会遮挡的后端（macOS）在 `sandbox/executor.rs` 的 `platform_execute` 里仍返回本码。比较前统一规范化：存在的路径 canonicalize（解开 junction / 符号链接），不存在的部分按词法规范化后拼到最深的已存在祖先上；去掉 `\\?\` 前缀与结尾分隔符；按路径组件、不分大小写比较。三个平台共用。 |
| `SANDBOX_UNAVAILABLE` | `UNAVAILABLE` | `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` | 本平台没有可用的 OS 沙箱。触发情况：既不是 Windows 也不是 macOS；macOS 上没有 `/usr/bin/sandbox-exec`；在非 Windows 平台配置联网服务。Windows 联网（WFP helper）这一侧的触发：找不到 `stabledge-wfp-helper.exe`，或它不受信任；提权启动 helper 失败（包括用户在 UAC 里点了取消），或提权执行的安装 / 修复 / 卸载命令以非零退出；与 helper 的命名管道在 45 秒（`HANDSHAKE_TIMEOUT`）内没有连上；对端进程校验不过；管道读写或回包解析失败；服务拒绝租约，但回包里没有 `stage` / `os_code`。 |
| `SANDBOX_NETWORK_SETUP_REQUIRED` | `NETWORK_SETUP_REQUIRED` | `SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED` | 申请联网租约时，正式包里 WFP 服务未安装，或调试构建没有设置 `STABLEDGE_WFP_DEV_HELPER=1`（`windows_wfp.rs::NetworkLease::acquire`）。未声明 `network_hosts` 的脚本遇到它时降级为断网运行，不对外报错（`windows_network.rs`）。 |
| `SANDBOX_NETWORK_HELPER_OUTDATED` | `NETWORK_HELPER_OUTDATED` | `SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED` | WFP 联网服务协议版本与宿主不一致：v2 助手回了 `UNSUPPORTED_PROTOCOL` 错误帧或别的协议版本；或对 v2 请求不回帧、但用 v1 `Health` 探测时回了 `Healthy`（v1 老助手，`windows_wfp/probe.rs`）。未声明 `network_hosts` 的脚本降级为断网运行。设置页状态 `sandbox_network_status.outdated` 同源。 |
| `SANDBOX_WFP_SETUP_FAILED` | `WFP_SETUP_FAILED` | `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` | WFP 服务拒绝租约，并在回包里给出失败阶段和系统错误码。`Display` 为 `SANDBOX_WFP_SETUP_FAILED at {stage}: {os_code}`，只出现在宿主日志里。 |
| `SANDBOX_SETUP_FAILED` | `SETUP_FAILED` | `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` | 沙箱准备失败：Windows 上创建或打开工作区的固定 AppContainer 配置文件（0.4.5 起不再每次新建）、构建能力集、设置目录 ACL、写持久授权登记失败；创建命名管道失败；序列化发给 helper 的请求失败；后台线程异常退出；联网服务的 `action` 不是 `install` / `repair` / `remove`。 |
| `SANDBOX_ACL_RESTORE_FAILED` | `ACL_RESTORE_FAILED` | `SKILL_SCRIPT_SANDBOX_RESTORE_FAILED` | 仅 Windows：遮挡结束后恢复受保护目录继承失败（`sandbox/windows_acl_detach.rs::release`）。两种情况：写回 DACL 失败（`SetNamedSecurityInfoW` 等报错）——残留标记留着，下次启动（`spawn_detach_recovery`）或下次运行再恢复；运行期间有人改过该目录的 DACL（复制出来的 ACE 缺了）——不碰它、删掉标记。日志 `code=SANDBOX_ACL_RESTORE_FAILED`，只带底层错误码，不写路径。优先于运行结果返回。 |
| `SANDBOX_MASK_INCOMPLETE` | `MASK_INCOMPLETE` | `SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE` | 0.4.5，仅 Windows：启动前核验遮挡不通过（`sandbox/windows_mask_verify.rs::verify`），脚本不启动；已加的临时授权与遮挡照常撤回 / 恢复。 |
| `SANDBOX_PREPARING` | `PREPARING` | `SKILL_SCRIPT_SANDBOX_PREPARING` | 0.4.5，仅 Windows：工作区的持久授权还在后台铺，`Preparing { processed }`（`sandbox/windows_grant_job.rs::ensure`）；后台任务被取消时等待者也拿到本码，重试会启动新任务续铺。铺授权失败（写不动登记、断开 P 失败）报 `SANDBOX_SETUP_FAILED`；个别对象铺不上只记 warn、不阻断（少授方向，脚本只是访问不到它们）。 |
| `SANDBOX_PREPARE_RESUMING` | `PREPARE_RESUMING` | `SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING` | 0.4.5，仅 Windows：同上，但任务启动时登记是同目录、同 SID 的 `Pending`（上次中断），`PrepareResuming { processed }`（`windows_grant_job.rs::preparing`）。 |
| `SANDBOX_NETWORK_MODE_CONFLICT` | `NETWORK_MODE_CONFLICT` | `SKILL_SCRIPT_SANDBOX_NETWORK_BUSY` | 0.4.5，仅 Windows：同 SID 已有联网方式不同的运行（`sandbox/windows_network_share.rs`）。 |
| `SANDBOX_SPAWN_FAILED` | `SPAWN_FAILED` | `SKILL_SCRIPT_EXECUTION_FAILED` | 沙箱里的进程启动失败，或拿不到 pid、stdout、stderr。 |
| `SANDBOX_WAIT_FAILED` | `WAIT_FAILED` | `SKILL_SCRIPT_EXECUTION_FAILED` | 等待进程结束或读取输出失败（超时另报下一行）。 |
| `SANDBOX_TIMEOUT` | `TIMEOUT` | `SKILL_SCRIPT_TIMEOUT` | 进程运行超过 `policy.timeout_secs`。 |
| `SANDBOX_MEMORY_LIMIT_EXCEEDED` | `MEMORY_LIMIT_EXCEEDED` | `SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED` | Linux 沙箱新增；变体不分平台（`SandboxError::MemoryLimitExceeded`，不带数据），现在只有 Linux 后端会造。一次调用的所有进程加起来超了整组内存上限：运行期间盯到就立刻结束，退出后再读一遍（`sandbox/linux_cgroup_run.rs`）。长驻 Worker 超限只把这个码记进本机日志、收掉整组，不往调用方带。 |
| `SANDBOX_READONLY_ROOT_REQUIRED` 等策略码 | `POLICY_REJECTED` | `SKILL_SCRIPT_EXECUTION_FAILED` | `SandboxPolicy::validate`（`sandbox/policy.rs`）的形状校验（`validate_shape`）拒绝了策略，返回 `SandboxError::Policy(码)`。共 7 个码：`SANDBOX_READONLY_ROOT_REQUIRED`（只读根为空）、`SANDBOX_EXECUTABLE_ROOT_REQUIRED`（可执行根为空）、`SANDBOX_WRITABLE_ROOT_REQUIRED`（可写根为空）、`SANDBOX_TIMEOUT_INVALID`（超时为 0 或超过上限）、`SANDBOX_OUTPUT_LIMIT_INVALID`（输出上限为 0）、`SANDBOX_RESOURCE_LIMIT_INVALID`（内存为 0，或 CPU 百分比为 0 或超过 100）、`SANDBOX_PROXY_POLICY_INVALID`（代理联网但端口为 0 或代理 token 为空）。这些策略都由宿主自己拼出来，出现就说明宿主有 bug，不是用户输入的问题。 |
| `SANDBOX_NETWORK_SETUP_FAILED` | — | 设置页命令 | `sandbox_network_configure` 安装 / 修复 / 卸载 WFP 联网服务失败（底层是上面哪个 `SandboxError` 都一样，包括用户取消 UAC）。`action` 非法时返回通用校验错误，不是这个码。 |

### 53.3 项目规则：规则提案、规则管理、规则链读取

三条入口共用同一组规则文件名和 32 KiB 上限（`rule_proposal/constants.rs` 的 `FORMAL_FILE_NAMES`、`MAX_CONTENT_BYTES`），各用各的错误码。

**规则提案（`/secure/rule-proposal/{preview,inspect,decide,timeout}`）。** 这是 Agent 写 AGENTS.md 的唯一通道。码在 `rule_proposal/constants.rs`，以 `SecurityError` 统一错误体返回，`error.message` 以码开头。sidecar 侧的映射在 `python/app/tools/public_errors.py`。

| code | HTTP | 说明 |
| --- | --- | --- |
| `RULE_PROPOSAL_NOT_FOUND` | 400 | `proposal_id` 不存在（inspect / decide / timeout），或更新提案状态时没有命中任何行。 |
| `RULE_PROPOSAL_STALE` | 400 | 提案已过期（`PROPOSAL_TTL_MS` 7 分钟），或决定时规则链修订号（`chain_revision`）变了，或目标文件当前内容的哈希与提案时不一致。后两种情况下，提案在返回前会被标记为 `stale`。 |
| `RULE_PROPOSAL_ALREADY_DECIDED` | 400 | 状态与决定不匹配：只有 `pending` 能 apply / deny，只有 `applied` 能 revert；timeout 只接受 `pending` / `expired`；并发决定时状态更新没有命中行。 |
| `RULE_PROPOSAL_SCOPE_INVALID` | 400 | 目标或归属不合法。目标路径不是规范相对路径，文件名不是 `AGENTS.md` / `AGENTS.override.md`，位于受保护目录，逃出工作区，父目录不存在或不是普通目录，目标不是普通文件，内容不是 UTF-8，候选内容超过 32 KiB，或缺 `tool_call_id`；远端还包括 SSH / SFTP 不可用、主机不是 POSIX。另外，提案的 thread / `tool_call_id` 与请求不符，或提案绑定的工作区、成员、目标变了，也返回这个码。 |
| `RULE_PROPOSAL_APPLY_FAILED` | 400 / 500 | 写入失败：本地或远端临时写、发布、回滚失败；提案没有实际改动（apply 时前后哈希相同）；应用后刷新规则链失败。写入已自动回滚时，说明是 `write was reverted; retry after refreshing the proposal`。宿主内部任务失败时为 500（`SandboxExecution`）。 |
| `RULE_PROPOSAL_RECEIPT_INVALID` | 400 | 审批回执和提案对不上：决定、目标、修订号、前后哈希、thread、`tool_call_id`、策略版本有任何一项不同；或签发时间晚于当前时间、回执已过期、有效期超出提案（`store.rs`）。另一种情况是审批票据有问题：缺 `approval_id`、找不到、批准 / 拒绝与本次决定不一致、已过期（`approval_grant.rs`，票据有效期 2 分钟）。 |
| `RULE_PROPOSAL_RECEIPT_REPLAYED` | 400 | 回执或审批票据已经用过（写入时撞了唯一约束，或已核销）。 |
| `RULE_PROPOSAL_STORAGE_UNAVAILABLE` | 400 | 打开或读写 `user.db` 失败。 |
| `RULE_PROPOSAL_BYPASS_DENIED` | 401 | 有人想用通用文件写入 `/secure/file/write` 直接改规则文件（`routes/file.rs`）。规则文件只能走规则提案。 |

**规则管理（设置 › 记忆与提示词 › 项目规则）。** Tauri 命令 `project_rules_list` / `project_rules_read` / `project_rules_write`（`commands/project_rules.rs`），码在 `security/rule_admin/mod.rs`。只有 `CONFLICT` / `READONLY` / `UNAVAILABLE` 三个前缀会原样作为 `SerializableError.code` 返回；`PROJECT_RULES_INVALID` 走通用校验错误，码只出现在 message 开头。前端目前只特判 `PROJECT_RULES_CONFLICT`（`RuleFileEditor.tsx`）。

| code | 说明 |
| --- | --- |
| `PROJECT_RULES_CONFLICT` | 保存时文件已被别处改过：当前内容哈希与读取时的 `expected_hash` 不一致（本地与 SSH 都会检查）。需要重新读取后再改。 |
| `PROJECT_RULES_READONLY` | 只能编辑规范拼写的 `AGENTS.md` / `AGENTS.override.md`，而且不能在 `.git/`、`.stabledge/` 里。旧名、非规范拼写的文件只能查看。 |
| `PROJECT_RULES_INVALID` | 请求不合法：不是规则文件、路径不规范，文件超过 32 KiB、不是普通文件或逃出项目，项目或成员不存在，SSH 项目没有连接配置。 |
| `PROJECT_RULES_UNAVAILABLE` | 读不了 `user.db`，或远端 SSH / SFTP 不可用，或远端主机不是 POSIX，或后台任务失败。 |

**规则链读取（`/secure/project-instructions/read`）。** 这是 sidecar 装配层用的路由，按 thread、成员和目标路径解析 AGENTS.md 层级；它不是 Agent 工具。码在 `routes/project_instructions/contracts.rs`，以 `SecurityError::Validation`（HTTP 400）返回，`error.message` 以码开头。sidecar 侧见 `python/app/agent/context/project_instructions.py`。

| code | 说明 |
| --- | --- |
| `PROJECT_INSTRUCTIONS_TARGET_INVALID` | `target_path` 不是工作区相对路径（以 `/` 开头、带盘符、含 NUL），含 `..`，某一段含 `:`（联调成员要用 `member_id` 指定，不能写别名），或某级祖先不是目录。 |
| `PROJECT_INSTRUCTIONS_MEMBER_UNKNOWN` | 工作区没有成员，`member_id` 不认识，或 `member_id` 与工具路径里的成员别名、绝对路径对不上。 |
| `PROJECT_INSTRUCTIONS_MEMBER_INVALID` | SSH 成员缺连接配置；或联调组的提案没带 `member_id`。 |
| `PROJECT_INSTRUCTIONS_FILE_TOO_LARGE` | 链上某个规则文件超过 32 KiB（`MAX_BYTES`）。 |
| `PROJECT_INSTRUCTIONS_CHAIN_TOO_LARGE` | 整条链拼接后（层与层之间用空行分隔）超过 32 KiB。 |

### 53.4 网关鉴权与其他路由码

| code | 通道 | 可重试 | 说明 |
| --- | --- | --- | --- |
| `GATEWAY_UNAUTHORIZED` | 全局中间件，HTTP 401 `{code, message, retryable:false}` | 否 | 主端口的所有路由（含 `/health` 和 fallback）都先经 `auth::require_security_token` 校验 sidecar 运行期 token，缺失或不匹配就返回这个码（`security/server/auth.rs`）。通常说明 sidecar 与宿主的 token 不同步，比如宿主重启而 sidecar 还拿着旧 token。 |
| `SKILL_INSTALL_UNAUTHORIZED` / `CREDENTIAL_LEASE_UNAUTHORIZED` | 各自路由内的二次校验，HTTP 401 | 否 | 与 `SKILL_SCRIPT_UNAUTHORIZED` 同理：全局中间件会先拦下，这两个码只是兜底。 |
| `WORKSPACE_ALIAS_UNKNOWN` | `SecurityError::Validation`，HTTP 400 | 否 | 联调组对话里，文件类路由的路径写成 `成员名:/相对路径`，但组里没有这个成员（`security/server/extractors.rs`，常量在 `thread_scope.rs`）。message 为 `WORKSPACE_ALIAS_UNKNOWN: 联调组内没有名为 '<别名>' 的成员项目`，Agent 可以据此改用正确的成员名。 |
| `MEMORY_IMPORT_FAILED` | `SecurityError::Validation`，HTTP 400 | 否 | 记忆路由在操作前先导入旧版 Markdown 记忆，导入失败时返回（`routes/memory.rs`）。打开 `user.db` 失败另报 `MEMORY_STORAGE_UNAVAILABLE`（§9.6）。 |
| `MEMORY_INTERNAL_TASK_FAILED` | `SecurityError::SandboxExecution`，HTTP 500 | 视情况 | 记忆路由的后台阻塞任务异常退出。 |
| `CREDENTIAL_REAUTH_REQUIRED` | 凭据登记表 `last_error_code` | 否 | 不是请求返回的错误，而是写进凭据登记表的原因码：按新键读不到凭据，又没有旧键可以迁移时，`credential_registry.rs::load_with_legacy` 把该凭据标为 `needs_reauth`，并记下这个码。IM 渠道账号处于这个状态时，远端控制页显示「要处理」，见 §22.5 的 `CHANNEL_ACCOUNT_NEEDS_REAUTH`（`channel/account_skip.rs`）。 |

### 53.5 Skill 安装（skill_install，单个安装与预览）

码在 `security/skill_install/error.rs` 的 `SkillInstallError::code()`。sidecar 网关 `/secure/skills/install/{preview,commit}` 返回 `GatewayError { code, message, retryable, reason }`；设置页 Tauri 命令 `skill_install_preview` / `skill_install_commit` / `skill_install_uninstall` / `skill_install_rescan` 经 `commands/skills/install.rs::map_install_error` 返回同一组码（`SerializableError`，`retryable` 同网关）。HTTP 状态见 `routes/skill_install.rs::route_error`，`retryable` 见 `SkillInstallError::retryable()`。合集与批量的码见 §30，审批票据的码见 §30.1；`SKILL_INSTALL_COMPRESSION_RATIO_TOO_HIGH` 见 §26，`SKILL_INSTALL_SYMLINK_REJECTED` / `SKILL_INSTALL_ROLLBACK_FAILED` 见 §30。前端 `src/platform/skillInstall.ts::toSkillInstallError` 原样取 `code` / `message` / `retryable`；命令错误不是这个结构时，前端兜底记为 `SKILL_INSTALL_UNKNOWN`（不可重试，只存在于前端）。生命周期说明见 `docs/ability/Skill/Skill安装与热同步生命周期.md`。

| code | 可重试 | 网关状态 | 说明 |
| --- | --- | --- | --- |
| `SKILL_INSTALL_SOURCE_INVALID` | 否 | 400 | 安装来源无效，包括压缩包格式不对。 |
| `SKILL_INSTALL_HTTPS_REQUIRED` | 否 | 400 | 远程下载来源不是 HTTPS。 |
| `SKILL_INSTALL_SOURCE_UNSUPPORTED` | 否 | 400 | 不支持这种远程来源。 |
| `SKILL_INSTALL_SOURCE_UNAVAILABLE` | 是 | 502 | 来源不存在或访问不了。 |
| `SKILL_INSTALL_ARCHIVE_TOO_LARGE` | 否 | 400 | 安装包超过允许的大小。 |
| `SKILL_INSTALL_TOO_MANY_FILES` | 否 | 400 | 安装包里的文件太多。 |
| `SKILL_INSTALL_FILE_TOO_LARGE` | 否 | 400 | 安装包里有单个文件超过允许的大小。 |
| `SKILL_INSTALL_EXPANDED_TOO_LARGE` | 否 | 400 | 解压后的总大小超过上限。 |
| `SKILL_INSTALL_UNSAFE_PATH` | 否 | 400 | 安装包里有不安全的路径（解包规则见 §26 `archive_extract`）。 |
| `SKILL_INSTALL_MANIFEST_MISSING` | 否 | 400 | 没有找到 `SKILL.md`。 |
| `SKILL_INSTALL_MANIFEST_AMBIGUOUS` | 否 | 400 | 同一个 Skill 目录里有不止一个 `SKILL.md`，无法确定用哪个。 |
| `SKILL_INSTALL_CANDIDATE_INVALID` | 否 | 400 | 候选无效，比如提交时在预览里找不到对应候选，或卸载目标不合法。 |
| `SKILL_INSTALL_SIDECAR_UNAVAILABLE` | 是 | 503 | sidecar 还没就绪，无法校验或重载。 |
| `SKILL_INSTALL_SCOPE_UNAVAILABLE` | 是 | 400 | 账号作用域正在切换，或还没绑定。 |
| `SKILL_INSTALL_VALIDATION_FAILED` | 否 | 400 | sidecar 校验 Skill 没通过。 |
| `SKILL_INSTALL_TOKEN_INVALID` | 否 | 400 | 预览令牌无效、已经用过或已过期，需要重新预览。 |
| `SKILL_INSTALL_SOURCE_CHANGED` | 否 | 400 | 预览之后来源内容变了，需要重新预览。 |
| `SKILL_INSTALL_NAME_INVALID` | 否 | 400 | Skill 名称不合法。 |
| `SKILL_INSTALL_IO_FAILED` | 是 | 500 | 安装过程中的文件操作失败。 |
| `SKILL_INSTALL_DOWNLOAD_FAILED` | 是 | 502 | 下载 Skill 失败。 |
| `SKILL_INSTALL_RELOAD_FAILED` | 是 | 503 | 安装后 sidecar 运行时重载失败。 |
| `SKILL_INSTALL_REGISTRY_SYNC_FAILED` | 是 | 503 | 安装后注册表同步失败。手动合集的 SQL 失败也报这个码，具体原因只记在日志里（`SKILL_BUNDLE_MANUAL_SQL_FAILED`，§53.6）。 |

预览结果里的风险项（`SkillInstallRisk.code`，不是错误）：`SKILL_INSTALL_EXECUTABLE_CONTENT`，等级 `High`，表示候选里有可执行文件或脚本文件，说明写明数量（`staging.rs`）。预览时宿主把风险码冻结下来（`approval::frozen_risk_codes`），作为 `host_risk_codes` 参与 §30.1 的审批判定。

### 53.6 结构化日志码（只写日志，不返回给调用方）

这些码只出现在宿主日志的 `code` 字段里，用来检索和统计，不会出现在任何响应里。

| code | 级别 | 出处 | 说明 |
| --- | --- | --- | --- |
| `INSTALL_DECISION_AUTO_ALLOW` | info | `approval_ticket/decide.rs` | Agent 发起的安装按宿主状态免确认放行；字段 `kind` / `basis` / `source` / `thread_id`。 |
| `INSTALL_DECISION_REQUIRE_APPROVAL` | info | 同上 | 需要用户审批；字段 `reason`（`decide()` 的原因码，见 §30.1）/ `source` / `thread_id`。 |
| `SKILL_INSTALL_PREVIEW_READY` | info | `skill_install/preview.rs` | 安装预览已生成；字段为来源类型、候选数和来源哈希前缀。 |
| `SKILL_INSTALL_COMMIT_SUCCEEDED` | info | `skill_install/mod.rs` | 单个安装事务已提交。 |
| `SKILL_INSTALL_BATCH_COMMITTED` | info | `skill_install/batch.rs` | 批量安装已提交；字段为安装数量、是否建了合集。 |
| `SKILL_BUNDLE_UNINSTALLED` | info | `skill_install/bundle.rs` | 整组卸载完成；字段为删除数、保留数。 |
| `SKILL_BUNDLE_NOTIFY_FAILED` | warn | 同上 | 合集启用状态推送给 sidecar 失败；不影响返回结果。 |
| `SKILL_BUNDLE_NOTIFY_SKIPPED` | warn | 同上 | sidecar 未就绪，没有推送启用状态，下次就绪时会同步。 |
| `SKILL_BUNDLE_MANUAL_SQL_FAILED` | warn | `skill_install/bundle_manual_store.rs` | 手动合集的 SQL 失败；对外返回 `SKILL_INSTALL_REGISTRY_SYNC_FAILED`。 |
| `SCOPE_ALIAS_CROSS_TENANT_DROPPED` | warn | `security/identity_scope.rs` | 删除 0.4.0 首版留下的跨租户同 ID 别名，让本次登录重新解析。 |
| `SCOPE_CLAIM_OWNED_BY_OTHER_ACCOUNT` | warn | 同上 | 候选存储目录已经关联到别的后端账号，不认领。 |
| `SCOPE_CLAIM_AMBIGUOUS` | warn | 同上 | 有多个旧存储目录匹配这个登录名，不猜，一个都不认领。 |

## 54. Agent 浏览器本地文件（file:// 守卫，0.4.5）

常量在 `src-tauri/src/agent_browser/file_access/codes.rs`，机制见 `docs/agent-browser-edge-cdp.md` §7.1。路径被拒时**不另起码**：入口（`/secure/browser_tool/open`、`navigate` 的 agent 分支，`routes/browser_tool/file_gate.rs`）调 `security::fs_guard::browser::check_browser_file_url`，判定复用 text_file 读文件的 `FileSecurityGuard::validate_read_path_for_thread`，返回与 `/secure/file/read` 逐字相同的 `SecurityError`（403，`type: PathTraversal`，`Path '…' is outside allowed directories` / `is inside a protected private data directory` 等）。唯一的差异：terminal 日志子树对 text_file 只读开放（读时脱敏），对浏览器按私有目录拒绝（浏览器无法脱敏）。页面内的后续请求被拒时，页面只看到 `net::ERR_ACCESS_DENIED`；`browser_open` 直接打开被拒文件时报 `导航失败: net::ERR_ACCESS_DENIED (…)`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `BROWSER_FILE_URL_REJECTED` | 否 | 入口：403 `PathTraversal`，message 为 `Path traversal blocked: BROWSER_FILE_URL_REJECTED: <原因>`；页面内：只记 debug 日志 | `file://` URL 本身不合规，未进入路径判定：带主机名（UNC / 网络共享，判定时 canonicalize 会去连远端）、`\\?\` / `\\.\` 设备路径、只有盘符没有根（`file:///C:`）、编码后的分隔符或 NUL（`%5c` `%2f` `%00`）、路径段含 `:`（备用数据流）/ 通配 / 控制字符、段尾是点或空格、保留设备名（`CON`、`NUL`、`COM1` 等）。改用规范的 `file:///C:/…` 绝对路径。Linux、macOS 上没有盘符：主机名、多出来的斜杠、编码后的分隔符或 NUL 照样拒，路径要从根 `/` 起头，段名里只拒控制字符（设备名、`:`、段尾的点和空格在这类系统上是普通名字）；规范写法是 `file:///home/…`。 |
| `BROWSER_FILE_GUARD_UNAVAILABLE` | 否（后端拦不住）/ 是（守卫没就绪，重新 `browser_open`） | `browser_open` / `navigate` 报错（`AgentBrowserError::Unsupported` → 网关 `VALIDATION_FAILED`，message 以码开头） | 当前后端拦不住页面内的 `file://` 请求（没有系统 Edge、回落内嵌 WebView2，或被环境变量强制 WebView2），入口一律拒绝 `file:` URL，后端不打开任何页面，模型应改用 text_file 读本地文件；或 Edge 会话启动时守卫没能就绪（守卫事件通道取不到、浏览器级自动附加失败、下载禁不掉、列不出 target、启动前已存在的 target 10 秒内没挂好又关不掉），进程已杀掉、会话没登记，任何 URL 都没有导航。 |
| `BROWSER_FILE_GUARD_NOT_ARMED` | 是（重新 `browser_open`） | 浏览器动作报错（`AgentBrowserError::Internal` → 网关 `SandboxExecution`，message 以码开头） | `file://` 守卫没挂到某个标签上：新标签 `Fetch.enable` 失败（标签已关闭、从未放行）或 10 秒内没等到附加（`TARGET_ARM_TIMEOUT`，标签已关闭）。fail closed：不会在没有拦截的情况下导航。 |

## 55. Agent 浏览器系统 Edge 启动失败（Edge 更新挂起）

常量与文案在 `src-tauri/src/agent_browser/edge/codes.rs`，分支选择见 `edge/launch_plan.rs`，机制见 `docs/agent-browser-edge-cdp.md` §3。宿主没有 i18n，报错是中文句子，原样进工具结果（`browser_open` 回执 `Error: 打开失败: Sandbox execution failed: …`）。browser 工具整个调用失败时回执一律带失败前缀 `Error: `（`python/app/tools/browser_constants.py::BROWSER_FAILURE_PREFIX`，中文原句接在后面，见 `python/app/tools/browser_tool.py`），前端按 `TOOL_ERROR_PREFIX` 判失败，工具卡显示为失败；前端工具卡再按码换成界面文案（`TOOL_ERROR_CODE_KEYS` → `chat:tool.output.browserEdgeUpdatePending`，见 `src/features/chat/tool-output/constants.ts`），模型仍看到原句。按码换文案本身不依赖失败前缀。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `EDGE_UPDATE_PENDING` | 可重试；仍失败需用户退出 Edge 或重启 | `browser_open` 等首次拉起 Edge 的动作报错（`AgentBrowserError::Internal` → 网关 `SandboxExecution`，message 以 `[EDGE_UPDATE_PENDING]` 开头） | Microsoft Edge 有一个未完成的更新（`Application\new_msedge.exe` 存在、EdgeUpdate `Clients\{56EB18F8-B008-4CBD-B6D2-8C97FE7E9062}` 下 `opv` 非空、`cmd` 含 `--rename-msedge-exe`，任一成立；只有 `*.deleting` 版本目录不算），且首次启动管道断开、退出码 0 / 21。挂起只是最可能的解释：11-24 本机实测挂起状态下旧壳照样能起，失败更像某个瞬时窗口。宿主已结束首次启动的 Job（最多等 `REAP_TIMEOUT` 2 秒）、跳过 `.retry`，用原 profile 直接启动 `Application\<pv>\msedge.exe`；该 exe 不存在或仍失败时报本码，文案带新旧版本号，并提示「如果重试仍然失败，请完全退出 Edge（包括任务栏托盘里的后台进程）或重启电脑后再试」。模型可以再试一次，不应反复重试。 |

没有检测到更新挂起时，启动失败仍按原样换 `.retry` 干净目录重试一次；两次都失败的报错（不带码）末尾固定附「请完全退出 Edge（包括任务栏托盘里的后台进程）后重试；如果仍然失败，可以重启电脑。」。每次失败都在 host.log 记一行 `Edge launch failure diagnosis`（`exit_code`、`handoff`、`pending`、`pv`、`opv`、`cmd_has_rename`、`new_exe_present`、`deleting_dir_present`（只作诊断）、`versioned_exe_available`、`exe`、`exe_version`；移交类失败再加进程现场：`edge_tree`（Toolhelp32 按父 PID 追的后代，`pid= ppid= exe路径`）、`job_active_processes`、`updaters_running`、`updaters`（当时在跑的 `setup.exe` / `MicrosoftEdgeUpdate.exe`）；拿不到的字段省略，快照限时 1 秒、失败不影响启动）。Edge 以 `--enable-logging=stderr --v=0` 启动，自身日志落在 profile 目录的 `edge-stderr.log`，尾部会带进上面的报错。

## 56. 角色模型指派写入（sidecar `PUT /api/v1/settings/models`）

常量与校验在 `python/app/api/settings_models.py`（`validate_catalog_membership`），路由在 `settings_routes.py::update_models`。失败一律是 HTTP 200 + `success:false` 信封，宿主 `validate_assignment_envelope`（`src-tauri/src/commands/agent/models.rs`）把 `code` 原样透给前端的 IPC reject。sidecar 对整份补丁做「全有或全无」校验：任一要写入的 key 不合格就整笔拒绝，不做部分写入；只清槽（显式 `null`）不查目录。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `MODEL_NOT_FOUND` | 否 | `update_models`，`error` 为 `Model '<key>' not found or disabled` | 要写入的模型不在当前账号的授权目录里（已下架或未开通）。前端在发请求前已按目录先拒（`src/stores/modelAssignmentCommit.ts` 的 `ModelNotListedError`，同码），并在改选一个槽时把其余引用已下架模型的槽清成 `null`（跟随默认），所以正常只会在目录刚变、前端还没刷新时见到。设置页和下架弹窗按码显示 `chat:errors.codes.modelNotFound`（`assignmentSaveErrorKey`，`src/features/model-delisting/delistedSlotNotice.ts`），其余失败显示通用的保存失败文案。宿主恢复推送（`model_assignments_store.rs::push_stored_assignments`）推之前已按 `/api/v1/settings/model-keys` 剔掉下架的槽，不会因此整份被拒。 |
| `MODEL_POLICY_UNAVAILABLE` | 是 | 同上，`error` 为 `model authorization catalog is unavailable or empty` | 取不到授权目录或目录为空（未登录、DAB 不可达）：无法校验，fail-closed 整笔拒绝。宿主恢复推送在这种情况下不剔槽、原样推，由这里拒绝，凭据会话建立后会再推一次。 |

## 57. Agent 浏览器按键（press_key）

常量与文案在 `src-tauri/src/agent_browser/edge/codes.rs`，按键表在 `edge/keys.rs`（agent 标签 `edge/actions.rs::press_key` 与用户标签 `user_tab/actions.rs::key_params` 共用）。支持的键：Enter、Tab、Escape、Backspace、Delete、ArrowLeft / ArrowUp / ArrowRight / ArrowDown、Home、End、PageUp、PageDown、Space（多字符键名不区分大小写，另认 Return、Esc、Del、Left / Up / Right / Down、Spacebar），以及单个字符：可打印 ASCII 按美式键盘给 `code`（`KeyX`、`Digit1`、`Semicolon` 等）与虚拟键码，需要 Shift 的字符带 Shift 修饰位；非 ASCII 字符（中文等）走 `Input.insertText`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `BROWSER_KEY_UNSUPPORTED` | 否（换支持的键） | `/secure/browser_tool/press_key`（`AgentBrowserError::Validation` → 网关 `VALIDATION_FAILED`）；agent 标签 message 以 `[BROWSER_KEY_UNSUPPORTED]` 开头，`target="user"` 以 `BROWSER_KEY_UNSUPPORTED: ` 开头 | 键名不在按键表里，也不是单个可输入字符：空串、组合键（`Control+A`）、F1 等功能键、多个字符、控制字符。agent 标签在取会话前、用户标签在发 CDP 前查表，不发任何按键事件（以前会静默发一个键码为 0、页面不起作用的事件）。文案列出支持的键，并提示输入一段文字用 `type`。 |

## 58. 对话包裹（plugin_chat_chip，0.4.6）

插件在清单 `contributions.chat_chips` 里声明可以放进输入框的包裹（草案 `uiux-1125/plugin-chip/插件包裹-字段与接口草案.md`）。清单校验在 `src-tauri/src/plugin/manifest/validate_v3_chat_chips.rs`：id、标题、说明、`content.text` 长度或个数不合规、`open` 指向不存在的 workspace / window / page（或 `kind: "none"` 带了 `id`）报既有的 `PLUGIN_MANIFEST_INVALID`（`message` 带 `contributions.chat_chips` / `.open`）；`i18n.languages[].chat_chips` 翻译了未声明的包裹或文字不合规报既有的 `PLUGIN_I18N_INVALID`；`action: "insert"` 的示例卡没带 `chip`、`chip` 未声明，或其他动作带了 `chip`，报既有的 `PLUGIN_MANIFEST_INVALID`（`contributions.starter_cards`）。包内资源的文件头和大小检查在 `src-tauri/src/plugin/chat_chip/package.rs`，命令在 `src-tauri/src/commands/plugins/chat_chip.rs`。四个宿主码和 `PLUGIN_CHAT_CHIP_NO_COMPOSER` 都登记在 `plugin/protocol/v1/registry.json`，生成常量 `codes::PLUGIN_CHAT_CHIP_*`（前端 `src/generated/pluginProtocol.ts`）。

`plugin_chat_chip_list` 不报插件级错误：图标读不出来回退插件图标（再没有给 `null`），停用、卸载的插件不出现。两条命令的 `locale` 不合规时报既有的 `PLUGIN_INVALID_REQUEST`；`plugin_chat_chip_resolve` 的 `threadId` 不合规报既有的 `VALIDATION_FAILED`（与 `chat_attachment_copy_local` 同一校验，草稿传空串），`scopeToken` 失效报既有的 `SCOPE_STALE` / `SCOPE_WRITE_FROZEN`。

| code | 可重试 | 通道 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_CHAT_CHIP_NOT_DECLARED` | 否 | Tauri command `plugin_chat_chip_resolve` | 插件没装，或清单里没有这个 `chipId`。前端应重新拉 `plugin_chat_chip_list`，把输入框里的包裹按「插件已卸载」显示。 |
| `PLUGIN_CHAT_CHIP_PLUGIN_DISABLED` | 否 | 同上 | 插件已安装但不是 `enabled`。前端把包裹按「插件已停用」显示，不放入。 |
| `PLUGIN_CHAT_CHIP_RESOURCE_INVALID` | 否 | 安装（`plugin_install` 等，经 `map_manifest_error`）；桌面端创作者打包（`plugin/pack/mod.rs` 的 `build`）；`plugin_chat_chip_resolve` | 安装 / 打包：`icon` 或 `content.files` 不是 `payload/` 下的 `/` 分隔路径、带 `..` / `\` / `:`、没列入 `files`、文件不在包里，或图标文件头不是 PNG / JPEG / WebP / GIF / SVG（SVG 只查是 UTF-8 XML 且根元素是 `svg`），`message` 为 `<chip id>: <路径>: <原因>`。放入时：`overrides.files` 同样不合规，或包内文件已不在、sha256 与签名清单不符，`message` 为 `<路径>: <原因>`；任何一个文件不过就整次拒绝，一个都不复制。 |
| `PLUGIN_CHAT_CHIP_TOO_LARGE` | 否 | 同上 | 图标超过 1MB、单个附件超过 32MB、一个包裹的附件合计超过 64MB；放入时 `overrides.label` 超过 40 字、`ref` 超过 256 字、`text` 超过 2000 字或 `files` 超过 10 个。超限拒绝，不截断（上限常量在 `src-tauri/src/plugin/manifest/limits.rs`）。overrides 的空串、控制字符、重复文件报既有的 `PLUGIN_INVALID_REQUEST`。 |
| `PLUGIN_CHAT_CHIP_NO_COMPOSER` | 否 | 插件界面桥方法 `chat.insert_chip`（前端处理器返回，宿主命令不报） | 插件面板对应的对话栏和当前聚焦栏都没有输入框，包裹无处可放；不悄悄丢弃。 |

## 59. 插件包裹拖拽（plugin_chip_drag，0.4.6）

桥方法 `chat.chip_drag`（SDK `stabledgePlugin.chat.startChipDrag`）把插件界面里的一次按下变成宿主拖拽会话，松手落进主窗口输入框，有两种路径：**主窗口内**（工作区面板 / 插件页面里的界面）由主窗口直接起 `chat.chip_drag` 会话，处理器在 `src/features/chat/plugin-chip-drag/chipDragBridgeHandler.ts`，会话在 `pluginChipDragSession.ts`；**独立插件窗口**里的 `chat.chip_drag` 走窗口中继 `plugin_window_relay_invoke`（`flow::stamp_relay` 在转主窗口前核对并报错），另由宿主开一个拖拽会话（`src-tauri/src/plugin/window/chip_drag/`），壳页用命令 `plugin_chip_drag_poll` / `plugin_chip_drag_signal`（只许插件窗口壳页调）读系统光标、报告松手，release 由宿主核对后代为落下。单次拖拽总时长上限两条路径都是 **20 秒**：主窗口会话用 `PLUGIN_CHIP_DRAG_MAX_MS`（`src/features/chat/plugin-chip-drag/constants.ts`），独立窗口的宿主会话用 `CHIP_DRAG_MAX_DURATION`（`chip_drag/mod.rs`），两处必须相等：跨窗口松手落在主窗口同一个会话上，不相等就会出现一边已过期、一边还活着。方法登记在 `plugin/protocol/v2/workspace-bridge.registry.json`；独立窗口的宿主码集中在 `src-tauri/src/plugin/codes.rs`（`PLUGIN_CHIP_DRAG_*`），错误构造在 `src-tauri/src/plugin/window/chip_drag/errors.rs`，前端常量 `src/features/plugin-window/chipDrag/constants.ts::CHIP_DRAG_ERROR`（拖拽契约 §5）。壳页收到任一错误都只取消、不重试；中继方法的错误原样回给插件，SDK 据此提示插件改用「引用」按钮。开始时没带用户手势沿用 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`（第 18 节），包裹未声明 / 插件已停用沿用 `PLUGIN_CHAT_CHIP_*`（`CHAT_CHIP` 系列见 §58「对话包裹」），入参形状不对沿用 `PLUGIN_WORKSPACE_INVALID_REQUEST`；本节只登记拖拽自己的码。

独立窗口松手有两条路，规则相同、谁先结束宿主会话算谁：插件发来的 `chat.chip_drag` end（走中继），以及壳页轮询发现主键由按下变松开后调 `plugin_chip_drag_signal` 的 `release`（宿主再读一次主键与光标，落在主窗口内就以 `chip_drag::relay_hook::deliver_chip_drop` 代发一条 end 给主窗口）。后到的一方：信号回 `{ delivered: false, inserted: false }`，壳页对插件的 end 回 `{ inserted: false, delivered: false }`，都不报错。插件 `startChipDrag` 的结果两条路径一致：拖拽结束才完成，`inserted` 表示最终是否放入；本节的错误都让这次拖拽以 `inserted: false` 收尾（start 自身被拒时 Promise 直接以该错误失败）。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_CHIP_DRAG_NOT_ACTIVE` | 否 | 主窗口内路径：`chat.chip_drag` 的 `move` / `end` / `cancel` | 这次拖拽已经结束、超过总时长（`PLUGIN_CHIP_DRAG_MAX_MS`，20 秒）、被取消（Esc、窗口失焦或隐藏、来源界面卸载、同一界面开了新拖拽），或者 `drag_id` / 界面实例对不上。`move` / `end` / `cancel` 不看手势，只核对会话，所以拖得慢（超过浏览器约 5 秒的瞬时激活）也不会因此被拒。SDK 内部吞掉这个错误，插件看到的是 `startChipDrag` 返回 `{ inserted: false }`。 |
| `PLUGIN_CHIP_DRAG_POINTER_UNAVAILABLE` | 否（本次拖拽取消；改用按钮） | `plugin_chip_drag_poll` / `_signal`（release）；`chat.chip_drag` start / end | 宿主读不到可信的系统光标：`GetCursorPos` 失败、取不到主窗口或本窗口的句柄 / 客户区几何。poll 失败时宿主顺带结束会话，给主窗口投 `cancel`（reason `pointer_unavailable`）；end、release 时同样处理。光标下的窗口判断不了一律按「不在主窗口上」，不报本码。 |
| `PLUGIN_CHIP_DRAG_SESSION_EXPIRED` | 否 | `plugin_chip_drag_poll`；`chat.chip_drag` end | 没有进行中的拖拽会话：超过总时长上限 `CHIP_DRAG_MAX_DURATION`（20 秒，看门狗再给主窗口投 `cancel`/`timeout`）、已被取消或被新的 start 取代（取代时给主窗口投 `cancel`/`superseded`）。`plugin_chip_drag_signal` 遇到这种情况不报错，回 `{ delivered: false }`。 |
| `PLUGIN_CHIP_DRAG_SESSION_MISMATCH` | 否 | `plugin_chip_drag_poll` / `_signal`；`chat.chip_drag` end | 调用方窗口 label、`instance_id` 或 `drag_id` 与宿主会话对不上（别的窗口冒用、`drag_id` 不是 64 字符以内的 `[A-Za-z0-9_.-]`）。不结束对方的会话。 |
| `PLUGIN_CHIP_DRAG_END_REJECTED` | 否 | `chat.chip_drag` end；`plugin_chip_drag_signal` release | 收到 end 或 release 时系统主键（按 `SM_SWAPBUTTON` 取左或右键）仍按着：不是真松手，按伪造的结束处理。宿主结束会话、给主窗口投 `cancel`（reason `forged_end`），不插入。release 时主键已松开但光标不在主窗口内不报错：宿主投 `cancel`（reason `released_outside`），信号照常回 `delivered: true`。 |
| `PLUGIN_CHIP_DRAG_UNSUPPORTED` | 否 | 两条命令；`chat.chip_drag` start / end | 只在非 Windows 编译时存在：domode 只做 Windows，读系统光标与窗口层叠的实现在 macOS / Linux 分支上补。 |
| `PLUGIN_CHIP_DRAG_RELAY_UNAVAILABLE` | 否（取消，不重试） | 只在前端产生（壳页 `chipDragController.ts`） | `chat.chip_drag` 中继拿到宿主的 `PLUGIN_AGENT_LITE_UNAVAILABLE`（主窗口未就绪、已重载或超过 `CHIP_DRAG_RELAY_TIMEOUT` 3 秒没应答）时换成本码回给插件；壳页同时发 `cancel`（reason `relay_unavailable`）。宿主代发的落点（release）主窗口没应答时，`plugin_chip_drag_signal` 直接回 `PLUGIN_AGENT_LITE_UNAVAILABLE`，宿主自己给主窗口投 `cancel`（reason `relay_unavailable`）。 |

## 60. 终端版启动（已下线，Q-296）

0.4.6 起图形版和终端版分开发：图形版安装包不再带终端版，标题栏「文件」菜单的「打开 TUI」和宿主命令 `tui_launch` 一并删掉，原来的 `TUI_NOT_FOUND` / `TUI_LAUNCH_FAILED` / `TUI_LAUNCH_UNSUPPORTED` 三个码不再产生。本节编号保留，不复用。

## 61. 智能应用控制（SAC）拦截（0.4.6）

Windows 11 的智能应用控制开着时，没有可信签名的 `.pyd` / `.dll` / `.node` 加载会被拦。宿主启动 sidecar 时读一次注册表 `HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy` 的 `VerifiedAndReputablePolicyState`（0 关、1 开、2 评估；没有这个值或非 Windows 为不适用），经环境变量 `STABLEDGE_SAC_STATE`（`off` / `on` / `evaluation` / `unknown` / `not_applicable`）传给 sidecar（`src-tauri/src/sac/mod.rs`、`python/app/runtime/sac.py`）。只有 `on` 视为会拦；评估模式暂不拦截。内置技能要用的包在发版时预装并签名，见 `docs/builtin-skill-python-deps.md`。

SAC 关掉后不重装 Windows 就打不开，所以所有说明都不得引导用户关掉它。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `SAC_MODULE_BLOCKED` | 否 | sidecar 终端工具结果（`app/tools/shell_outcome.py::append_shell_end`） | 命令输出里有 SAC 拦截加载的特征：带 `Application Control policy has blocked this file`，或 winerror 4551（`ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION`，本地化系统上消息是译文时靠它识别）；SAC 为 `on` 时，`DLL load failed` / `ERR_DLOPEN_FAILED` 也算。结果末尾（`[shell_end …]` 之前）追加一行 `Error: SAC_MODULE_BLOCKED: …`，告诉模型改用随应用预装的包，或向用户说明是系统的智能应用控制拦了新装的扩展模块，并且不要建议关掉 SAC。宿主常量 `src-tauri/src/sac/codes.rs`。 |
| `SAC_RUNTIME_INSTALL_BLOCKED` | 否 | `plugin_ai_runtime_invoke` 的 `runtime.install`（`src-tauri/src/sac/runtime_gate.rs::ensure_runtime_installable`，调用点 `commands/plugins/ai_runtime.rs`） | SAC 为 `on` 时，凡是声明了 `ai_runtime` 的插件都拒绝安装运行时：安装流程（`ai_runtime/install.rs`，venv → uv → uv python → uv sync / pip）要在本机现装 Python 环境和第三方扩展模块，装完加载也会被拦，所以在流程开始前就失败，不下载任何东西。`evaluation` / `off` / `not_applicable` 照常装。插件桥（`src/features/plugin-workspace/runtimeErrors.ts`）把 `message` 换成 `workspace:pluginWorkspace.aiRuntime.sacInstallBlocked`：「本机开启了智能应用控制，这类运行时装不了」，并写明不要关掉 SAC。前端常量 `src/platform/sacErrorCodes.ts::SAC_ERROR`。 |

相关的审批卡风险码 `sac_blocks_new_modules`（不是错误码）：SAC 为 `on` 时，`cli_install` 的 pip / npm 全局 / npx 方式和 `mcp_install` 中由 `npx` / `uvx` 启动的服务器在预览卡上多一条提示（`src-tauri/src/cli/install/preview.rs`、`src-tauri/src/mcp/install/risk.rs`），文案 `chat:abilityInstall.risk.sac_blocks_new_modules`。同一状态下提示词里「缺模块就 `pip install`」的规则换成「用预装的包，需要别的包时告诉用户 SAC 会拦」（`app/agent/prompts/shell_runtime_rules.py`）。

## 62. 项目与对话归档（0.4.7）

宿主命令 `workspace_set_archived`（`src-tauri/src/commands/workspace/archive.rs`）、`thread_set_archived` / `thread_purge`（`src-tauri/src/commands/storage/thread_archive.rs`）。宿主码在 `src-tauri/src/commands/archive.rs::codes`，前端常量 `src/platform/archiveErrorCodes.ts::ARCHIVE_ERROR`（经 `ERROR_CODE.*` 引用）。「正在运行」由宿主同时查 turn 表（`security::approval_ticket::turns::global()`）与流注册表（`state.stream_abort`，含取消中的流），任意一张有就算（`commands/storage/thread_running.rs`）。读写库失败沿用 `WORKSPACE_OP_FAILED` / `THREAD_OP_FAILED`。字段与回滚语义见 `docs/data-lifecycle.md`「归档（0.4.7）」。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `ARCHIVE_THREAD_RUNNING` | 否 | `workspace_set_archived`、`thread_set_archived`、`thread_purge` | 有对话正在运行，拒绝。`details.runningThreadIds: string[]` 列出运行中的对话 id（`SerializableErrorDetails.running_thread_ids`，序列化为 camelCase）。归档项目时查的是项目名下全部对话；批量归档对话时只要有一条在跑就整批拒绝、不写库；恢复不检查。`thread_purge` 是兜底检查，正常情况下运行中的对话没法归档。前端提示「N 个对话正在运行，结束后再归档」，N 取 `runningThreadIds.length`。 |
| `THREAD_NOT_ARCHIVED` | 否 | `thread_purge` | 目标对话没有归档（`archived_at` 为 null）。不受这个限制的删除继续用 `thread_delete`。 |
| `ARCHIVE_TARGET_NOT_FOUND` | 否 | `workspace_set_archived`、`thread_purge` | 项目 uuid 或对话 id 不存在。`thread_set_archived` 批量时不报这个错，不存在的 id 与隐藏线程直接跳过。`thread_purge` 的校验顺序：不存在 → 本码，未归档 → `THREAD_NOT_ARCHIVED`，正在运行 → `ARCHIVE_THREAD_RUNNING`。 |

## 63. 多窗口：对话归窗口（0.4.7）

项目不互斥，一个对话同一时间只在一个工作区窗口里打开（`docs/多窗口与岛独立窗口方案.md` §3.2）。两码都以 `SerializableError.code` 返回，宿主常量在 `src-tauri/src/commands/window_threads.rs`。

| code | 可重试 | 出处 | 说明 / 前端处理 |
| --- | --- | --- | --- |
| `THREAD_IN_OTHER_WINDOW` | 否 | `thread_open_in_new_window` | 要在新窗口打开的对话已在别的窗口打开着，不建窗口；`message` 为 `thread <id> is already open in window <label>`。前端改调 `thread_focus_owner_window`（`openThreadInNewWindow` 内部已处理）。 |
| `THREAD_NOT_IN_OTHER_WINDOW` | 否 | `thread_focus_owner_window` | 没有别的窗口打开该对话（含登记的窗口已关闭，宿主随即注销它并广播 `window_thread_owners_changed`）。前端重拉缓存、就地打开（`focusThreadOwnerWindow` 返回 `false`）。 |
| `WORKSPACE_IN_OTHER_WINDOW` | — | 下线（0.4.7，项目不再互斥，改为对话归窗口） | 原为切换项目 / `window_open_workspace` 时项目已被别的窗口占用；宿主已不再返回，常量已删除。 |

建窗口本身失败（`build` / `show`）仍报 `WINDOW_OP_FAILED`，`message` 形如 `thread_open_in_new_window.build: …`；`thread_focus_owner_window` 发事件失败同码。

## 64. 项目重定位（0.4.7）

项目文件夹被移动 / 改名后，把项目改到新目录：新命令 `workspace_relocate_preview(uuid, path, scopeToken)`（带「期望 uuid」的 dry-run），确认沿用 `workspace_reconcile_confirm`（`plan.relocateUuid` 有值即重定位模式）；新建项目入口 `workspace_reconcile_preview` 认出已有项目（action=move）时同样走路径改写。命令在 `src-tauri/src/commands/workspace/reconcile.rs`，判定与落地在 `src-tauri/src/storage/workspace_reconcile/`（`relocate.rs` 判定表、`apply.rs` + `relocate_db.rs` 库内单事务、`relocate_files.rs` 提交后的文件型改写）。宿主码在 `src-tauri/src/commands/workspace/codes.rs`（`WORKSPACE_RELOCATE_*`），前端常量 `src/platform/workspaceRelocateErrorCodes.ts`（经 `ERROR_CODE.*` 引用）。details 字段都在 `SerializableErrorDetails`，序列化为 camelCase。读写库失败沿用 `WORKSPACE_OP_FAILED`；新建入口的计划过期照旧是 `WORKSPACE_OP_FAILED` + `plan is stale` 文本，本节的 `PLAN_STALE` 只在重定位模式用。重定位预览的判定顺序：项目不存在 → 不是本地项目 → 目录不可访问 → `.sd` 是别的项目 → 目录已登记为别的项目 → 正在运行（只在 action=move 时查）。数据语义见 `docs/data-lifecycle.md`「项目重定位（0.4.7）」。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `WORKSPACE_RELOCATE_TARGET_NOT_FOUND` | 否 | `workspace_relocate_preview`；`workspace_reconcile_confirm`（重定位模式） | 期望的项目 uuid 不在库里（可能已在别的窗口删除）。前端提示后刷新项目列表。 |
| `WORKSPACE_RELOCATE_NOT_DIRECTORY` | 否 | `workspace_relocate_preview`；confirm（重定位模式，重跑预览时目录没了） | 选的路径不存在、不是目录或无法规范化。 |
| `WORKSPACE_RELOCATE_KIND_UNSUPPORTED` | 否 | `workspace_relocate_preview`；confirm（重定位模式） | 只支持本地项目。联调组靠逐个重定位成员（成员改路径时联调组的成员路径一起改）；SSH 项目本次不做。 |
| `WORKSPACE_RELOCATE_MARKER_MISMATCH` | 否 | `workspace_relocate_preview`；confirm（重定位模式） | 目录里的 `.sd` 属于别的项目。`details.markerUuid` 是该 uuid；该 uuid 在本账号库里时另给 `details.markerWorkspaceName`。不覆盖别人的 `.sd`。没有 `.sd` 或 `.sd` 损坏不报本码，计划里 `markerStatus` 为 `missing` / `invalid`，确认后写入 `.sd`。 |
| `WORKSPACE_RELOCATE_PATH_CLAIMED` | 否 | `workspace_relocate_preview`；confirm（重定位模式） | 目录已登记为别的本地项目（规范化路径相同）。`details.conflictUuids` 按 uuid 排序。联调组、SSH 项目的 `path` 不算占用。 |
| `WORKSPACE_RELOCATE_THREAD_RUNNING` | 是（等对话停下再试） | `workspace_relocate_preview`（action=move 时）；`workspace_reconcile_confirm`（两种入口的 move，锁内再查一次） | 项目名下有对话正在运行，路径改写会动到它的数据，拒绝。`details.runningThreadIds` 列出运行中的对话（与 §62 `ARCHIVE_THREAD_RUNNING` 同一套判断、同一个字段）。`idempotent_refresh` 不检查。 |
| `WORKSPACE_RELOCATE_PLAN_STALE` | 是（重新预览） | `workspace_reconcile_confirm`（重定位模式） | confirm 按 `plan.relocateUuid` 重跑预览，action、目录、`.sd` 状态、目标项目（uuid、原路径、对话数、归档时间）有任一项与预览时不同。`target.pathExists` 只是提示，不参与比较。前端提示「目录状态变了，请重选」。 |

## 65. 外部平台 CLI 来源（0.4.7 P4）

外部任务平台的 CLI 来源（平台表里 `Adapter::Cli` 的行）由宿主内部的通用适配器驱动：规格在 `src-tauri/src/issues/platform/specs/<id>.json`（格式见同目录 `README.md`，加载校验在 `platform/cli_spec/`），后台执行器在 `platform/cli_exec/`（不挂 `/secure/*`，Agent 调不到），适配器在 `platform/cli_adapter/`。码定义在 `src-tauri/src/issues/codes.rs`，以 `SyncError` / `IssueError` 的 `code` 返回；本期只有 `lookup_person`（§52）经它出到 Agent，拉取、回读、写回的调度在 P5 接上。平台错误码按规格 `errors` 分类到已有的 `ISSUE_SYNC_RATE_LIMITED`（可重试）、`ISSUE_SYNC_NETWORK`（可重试）、`ISSUE_SYNC_AUTH_FAILED`（同时把目录 CLI 的登录态置成「需要重新登录」）、`ISSUE_SYNC_PERMISSION_MISSING`、`ISSUE_SYNC_REMOTE_NOT_FOUND`、`ISSUE_SYNC_CONFLICT` 和下表的 `ISSUE_SYNC_QUOTA_EXHAUSTED`；规格没列的码一律 `ISSUE_EXT_CLI_FAILED`。错误说明只带来源、操作名和平台错误码，不带 stdout / stderr 原文。P5 起，全量比对或增量来源定时对账里**复读**单条返回 `ISSUE_SYNC_REMOTE_NOT_FOUND` / `ISSUE_SYNC_PERMISSION_MISSING` 时不当失败，按「已不归我」处理（快照标 cancelled、待接受作废为过期、已接受的记一条同步冲突，`platform/ext_reconcile.rs::is_gone`）；拉取本身返回这两个码照旧按失败处理。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `ISSUE_SYNC_QUOTA_EXHAUSTED` | 否（等额度恢复） | 适配器（规格 `errors.quota_exhausted`） | 平台的调用额度用完（如开放接口的月度配额），和限流不同，短时间重试没用。 |
| `ISSUE_EXT_SPEC_INVALID` | 否 | `cli_spec::spec_for` | 这个来源的内置规格没通过加载校验（启动后首次用到时记 error 日志），按不可用处理。规格测试保证内置规格都合格，出现即是打包问题。 |
| `ISSUE_EXT_CLI_UNAVAILABLE` | 否 | 执行器 | 本机没法跑这个 CLI：推荐目录里没有、登记表没登记、已停用、没装好；npm 入口脚本解析不出包入口、入口在安装目录之外、要用内置 node 却找不到。到「CLI 工具」里安装或启用后再试。 |
| `ISSUE_EXT_CLI_VERSION_UNSUPPORTED` | 否 | 执行器 | 登记的版本不在推荐目录的 `supported` 与规格的 `supported` 两个范围之内（两者都要满足），换成目录锁定的版本。 |
| `ISSUE_EXT_CLI_ARG_REJECTED` | 否 | 执行器 / 适配器 | 填进命令参数的值没过校验（以 `-` 开头、含控制字符或非法字符、超长、缺值），或写动作的幂等键不合格；不起进程。 |
| `ISSUE_EXT_CLI_FAILED` | 否 | 执行器 / 适配器 | CLI 起不来、等待失败、临时目录建不了；或命令失败且平台错误码不在规格 `errors` 里；或输出不是约定的 JSON 形状（看不懂）。超时按 `ISSUE_SYNC_NETWORK` 可重试。 |
| `ISSUE_EXT_CLI_OUTPUT_TOO_LARGE` | 否 | 执行器 | stdout 超过 4 MiB 或 stderr 超过 64 KiB，整次按失败，不截断着用。 |
| `ISSUE_EXT_ACTION_UNSUPPORTED` | 否 | 适配器 / `ExtDecision::parse` | 规格没声明这个操作（如 GitLab 没有审批、审批没有完成）；或审批结论不是 `approve` / `reject`（外部平台不支持退回）。P5 起回写时也用它：这条任务没有外部映射或快照行（外部平台来源不新建对象），不重试。 |
| `ISSUE_EXT_WRITE_UNCONFIRMED` | 是 | `platform/ext_writeback.rs`（0.4.7 P5） | 外部写动作（完成 / 重开 / 评论）发出后回读确认不了（平台上还不是目标状态，或回读失败）。按出站队列退避重试；次数用完出站项转 failed，并记一条同步冲突让本人到平台核对。不进界面错误文案，只在出站回执与审计里。 |
| `ISSUE_EXT_LOCATOR_INVALID` | 否 | `platform/ext_writeback.rs`（0.4.7 P5） | 外部条目存下的定位字段（`issue_ext_item.locator_json`）不能用：缺键、多键、值不合格或 JSON 坏了。写动作不发命令、出站项直接转 failed；全量比对的回读也跳过这一条（保持原状）。P6 审批决定同样用它（不认领决定行、不发命令）。 |
| `ISSUE_EXT_DECISION_IN_PROGRESS` | 是（稍后看结果） | `platform/ext_decide_store.rs`（0.4.7 P6） | 同一条审批的同一个决定正在执行（决定行 running、没超过 45 秒）。不再发命令；`details.key` / 错误 `key` 是那一行决定 id，结果从 `issue_ext_decision_changed` 事件拿。超时的 running 行按失败处理、可以重试（重试前先回读）。 |
| `ISSUE_EXT_DECISION_CONFLICT` | 否 | `platform/ext_decide_store.rs` / `ext_decide::prepare`（0.4.7 P6） | 一条审批只允许一个决定：`(platform, target, external_id, content_hash)` 已有另一个决定，且那一行执行中 / 已生效 / 已被别人处理；或快照已不是待处理、最近已定的是另一个决定。旧行失败（或执行中超时）时不报这个码，改成新决定重试。不要重试，去平台核对。 |
| `ISSUE_EXT_NOT_DECIDABLE` | 否 | `ext_decide::decide`（0.4.7 P6） | 平台不允许经接口处理这条审批（快照 `decidable=false`）。卡片不出「同意 / 拒绝」，只给平台外链；sidecar 在 check 阶段就回这个码并带 `url`。 |
| `ISSUE_EXT_DECIDE_CARD_REQUIRED` | 否（改走卡） | `/secure/issue/ext/decide`（`ext_decide_gate::require_execute`，0.4.7 P6） | `mode=execute`（无确认执行）但宿主看到本机有人值守且安全确认开着：只能出确认卡由本人点。sidecar 收到后改走 `mode=check` + 确认卡，不回给模型（无人值守时收到按 `ISSUE_ACTION_NEEDS_CONFIRMATION` 回）。 |
| `ISSUE_EXT_CONTEXT_TICKET_INVALID` | 否（下次决定重新 prepare） | `/secure/issue/ext/context` `mode=store`（`platform/ext_context_prepare.rs`，0.4.7 P11，§65） | 上下文包登记时找不到对得上的 prepare 票据：没 prepare 过、票据过了 10 分钟、已经 store 过一次（一张票只能用一次）、`thread_id` 或登录身份（用户 / 企业）和 prepare 时不同。码定义在 `issues/ext_audit_codes.rs`（经 codes 原名转出）。sidecar 只记日志，不挡决定，这次决定的审计行不带上下文。 |
| `ISSUE_EXT_CONTEXT_INVALID` | 否 | `/secure/issue/ext/context` `mode=store`（`platform/ext_context_prepare.rs`，0.4.7 P11，§65） | 上下文包结构不对：不是对象、`schema` 不是 `agent_context.v1`、嵌套超过 64 层、`upto_segment` 为负、序列化失败。不落盘、不记上下文行。sidecar 只记日志，不挡决定。 |

## 66. 模型下架无可接替模型（MODEL_UNAVAILABLE_NO_FALLBACK，0.4.6-2）

所选模型已下架或调不通（兜底原因 `model_unavailable`：404、`MODEL_NOT_*` 等）时，sidecar 按统一回退顺序找接替模型：① 目录后继 `model_successors` → ② 可见模型里显示名相同的 → ③ 设置页「对话」槽 → ④ 兜底模型链（`app/agent/model_failover_hints.py`、`model_failover.py::select_fallback_model`，顺序见 `docs/events.md` 兜底模型切换条）。都没有（或一轮切换次数已用完）时**不再随机挑**，这一轮以本码结束。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `MODEL_UNAVAILABLE_NO_FALLBACK` | 否（`retryable=false`） | Sidecar → 前端（SSE `error` 帧） | Sidecar 码，不是 DAB wire code：`model_failover_hints.no_fallback_error` 在原错误信封上只换 code、标不可重试（request_id、上游状态等关联字段保留）；只剩文本的异常按 404 新建。已列入 `model_failover_constants.NO_FAILOVER_CODES`，不再触发切换。前端目录 `dabErrorCatalog.ts`：`retryMode=none`，actions `pick_model` + `dismiss`，`refreshModels=true`（收尾时刷新目录），`pausesQueue=true`；错误条下方给「换个模型」区（`src/features/model-delisting/ModelFallbackPicker.tsx`：按同一回退顺序列最多 3 个候选按钮，去掉对话当前模型与这一轮已试过的，另附模型选择器，选中即改这条对话的模型并关掉错误条）。文案 `errors.codes.modelUnavailableNoFallback`（「所选模型已下架或不可用，也没有找到可以接替的模型，请换一个模型。」）。 |

## 67. 模型服务额度用尽（PROVIDER_QUOTA_EXHAUSTED，0.4.6-2）

与账号月度额度 `QUOTA_EXHAUSTED`（兜底分类归 rate_limited）不同：这是**某个模型**的服务额度用尽，换模型即可。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `PROVIDER_QUOTA_EXHAUSTED` | 否 | DAB / 网关 → Sidecar → 前端（HTTP 402 / SSE `error` 帧） | Sidecar `app/llm/proxy/errors.py` 稳定状态 402。兜底分类为 `quota_exhausted`（结构化 code 命中 `QUOTA_EXHAUSTED_FAILOVER_CODES`，或纯文本异常含 `provider_quota_exhausted`）：不原样重试，直接按回退顺序换模型（`model_failover` 帧 reason=`quota_exhausted`）；该模型进程内排除出随机兜底池 30 分钟（`QUOTA_EXHAUSTED_EXCLUDE_SECONDS`，表长上限 256），兜底链、后继、同名、对话槽不受排除表影响。换完仍失败时原码抛出。前端目录：`retryMode=none`，actions `pick_model` + `dismiss`（同 §66 的「换个模型」区），`pausesQueue=true`；文案 `errors.codes.providerQuotaExhausted`（「该模型服务额度已用尽，请换一个模型或联系管理员。」）。 |

两码的错误条诊断报告（「复制详情」）在 `model` 行后另有 `responded_model`（这一轮最后在用的模型）与 `fallback_models`（这一轮依次试过的模型，` -> ` 分隔）两行，取自这一轮的 `model_failover` 段（`src/features/chat/model-failover/turnFailoverSummary.ts`）；其它错误码这一轮切换过模型时同样带这两行。
## 68. 用户主题（ui_theme / `.sdt`，0.4.6）

宿主命令 `ui_theme_*` / `ui_login_theme_*`（`src-tauri/src/commands/ui_theme/`）、Skill 网关路由 `/secure/theme/*`（`src-tauri/src/security/server/routes/theme.rs`）与导入报告共用同一组码，集中在 `src-tauri/src/theme/codes.rs`（`ALL` 列全部错误码，提醒码单列）。命令以 `SerializableError.code` 返回；导入前检查（`ui_theme_inspect`）与 Skill 打包（`/secure/theme/pack`）把能定位到字段的问题放进报告的 `errors[]` / `warnings[]`（`ThemeIssue { code, message, field }`），不整体失败。网关错误体是 `{ code, message, retryable }`：调用方能改正的给 400、路径越界给 403、`UI_THEME_IO` / `UI_THEME_TASK_FAILED` 给 500。scope token 与维护期沿用 `SCOPE_*` / `MAINTENANCE_ACTIVE`，`requestId` 不合法沿用 `VALIDATION_FAILED`。前端常量随 P4 补进 `src/platform/errorCodes.ts`。数据语义见 `docs/data-lifecycle.md` 的 `user.ui_theme` / `machine.login_theme`。

**包结构与安全**（导入、导入前检查、打包后的自检都报）

| code | 可重试 | 说明 |
| --- | --- | --- |
| `UI_THEME_PACKAGE_INVALID` | 否 | 不是合法的 zip，或中央目录解析失败。 |
| `UI_THEME_PACKAGE_UNREADABLE` | 否 | 包文件打不开或读不完（被删、被占用、权限不够），`message` 带系统错误。 |
| `UI_THEME_ENTRY_UNSAFE` | 否 | 条目名带 `..`、绝对路径、盘符、反斜杠、控制字符或别的不安全写法。整包拒绝，一个文件都不落盘。 |
| `UI_THEME_ENTRY_DUPLICATE` | 否 | 同名条目（不区分大小写比）出现两次。 |
| `UI_THEME_ENTRY_SYMLINK` | 否 | 条目是软链接。 |
| `UI_THEME_ENTRY_ENCRYPTED` | 否 | 条目加了密。 |
| `UI_THEME_ENTRY_COMPRESSION` | 否 | 压缩方式不是 stored / deflate（如 bzip2、lzma）。 |
| `UI_THEME_COMPRESSION_RATIO` | 否 | 单个条目的压缩比超过上限（防解压炸弹；很小的条目按 `archive_extract::RATIO_EXEMPT_BYTES` 豁免）。 |
| `UI_THEME_TOO_MANY_ENTRIES` | 否 | 条目超过 400 个（打包时是源目录里收的文件超过 400 个）。 |
| `UI_THEME_EXTENSION_REJECTED` | 否 | 条目不在 `manifest.json` / `icon.png` / `preview.png` / `assets/{images,icons,fonts,media}/` 之内，或扩展名不在该目录的白名单里。 |
| `UI_THEME_HEADER_MISMATCH` | 否 | 文件头与扩展名不符（如 `.png` 实为别的格式）。 |
| `UI_THEME_ASSETS_TOO_LARGE` | 否 | 解压后总量超限，或字体和视频以外的资源合计超过 80 MB。 |
| `UI_THEME_ASSET_TOO_LARGE` | 否 | 单个资源超过它那一类的上限。 |
| `UI_THEME_DISK_SPACE` | 否（腾出空间后再试） | 导入前预估所需空间大于剩余空间。`details.projectedBytes` = 需要的字节数，`details.limitBytes` = 剩余字节数（`SerializableErrorDetails`，序列化为 camelCase）。非 Windows 平台跳过检查，见提醒码 `UI_THEME_WARN_DISK_CHECK_SKIPPED`。 |
| `UI_THEME_CANCELLED` | 否 | 用户经 `ui_theme_import_cancel(requestId)` 取消了导入；暂存目录已删，主题库不变。 |

**manifest 与取值**

| code | 可重试 | 说明 |
| --- | --- | --- |
| `UI_THEME_MANIFEST_MISSING` | 否 | 包里（打包时是源目录里）没有 `manifest.json`。 |
| `UI_THEME_MANIFEST_INVALID` | 否 | `manifest.json` 不是合法 JSON、缺必填字段或字段类型不对；`field` 指出位置。 |
| `UI_THEME_MANIFEST_TOO_LARGE` | 否 | `manifest.json` 超过 256 KB。 |
| `UI_THEME_SCHEMA_TOO_NEW` | 否 | `schemaVersion` 比本机支持的新。 |
| `UI_THEME_APP_TOO_OLD` | 否 | `minAppVersion` 高于当前应用版本（按 0.4.6 起算）。前端提示「这个主题需要更新版本的 StablEdge」。 |
| `UI_THEME_TEXT_INVALID` | 否 | 名称、作者、描述等纯文本超过 200 字，或带换行以外的控制字符；`field` 指出字段。 |
| `UI_THEME_EXTERNAL_LINK` | 否 | manifest 里出现外链或内联资源（如 `http(s):`、`data:`），`message` 带命中的片段。主题只能引用包内资源。 |
| `UI_THEME_ID_INVALID` | 否 | 主题 id / 作者 id 不符合命名规则；命令参数里的 `themeId` 不合法也报此码。 |
| `UI_THEME_TOKEN_VALUE_INVALID` | 否 | token 值语法不对，或超出白名单给的范围（颜色、长度、数值、百分比、阴影）。 |
| `UI_THEME_TOKEN_REFERENCE_INVALID` | 否 | token 引用了不存在或不允许引用的变量。 |
| `UI_THEME_TOKEN_CYCLE` | 否 | token 之间循环引用。 |
| `UI_THEME_TOKEN_MONOTONIC` | 否 | 违反单调分组（如 `--radius-sm` 不得大于 `--radius-lg`）。 |
| `UI_THEME_LAYOUT_INVALID` | 否 | 面板布局（`workspace`）结构不合法；导出时当前布局不合法也报此码。 |
| `UI_THEME_LAYOUT_BACKUP_INVALID` | 否 | `ui_theme_apply` 带的 `layoutBackup` 不是 JSON 对象，或超过大小上限（对宿主不透明，只查这两项）。 |

**资源**

| code | 可重试 | 说明 |
| --- | --- | --- |
| `UI_THEME_ASSET_MISSING` | 否 | manifest 引用的资源在包里找不到。 |
| `UI_THEME_ASSET_REF_INVALID` | 否 | 引用的资源放错了目录或格式与用途不符（如把字体当背景图）；`field` 指出引用位置。 |
| `UI_THEME_ASSET_LIMIT` | 否 | 某一类资源的个数超过上限。 |
| `UI_THEME_IMAGE_INVALID` | 否 | 图片解不开、尺寸超限，或重编码失败（位图一律经宿主重编码后落盘）。 |
| `UI_THEME_SVG_INVALID` | 否 | SVG 不是合法 XML，或清洗后不可用（脚本、事件属性、外部引用、`foreignObject` 等一律去掉；去不掉的整个拒）。 |
| `UI_THEME_FONT_INVALID` | 否 | 字体表结构不合法（表目录越界、表数异常等）。 |
| `UI_THEME_VIDEO_INVALID` | 否 | 视频不是允许的格式或文件头不对。 |

**主题库与命令**

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `UI_THEME_NOT_FOUND` | 否 | `ui_theme_load` / `_apply` / `_export` / `_delete` / `_asset_read` / `_window_icon_apply`、`ui_login_theme_set`；`/secure/theme/pack`（源目录不存在） | 主题不在本账号主题库里。`ui_theme_window_icon_apply` 报这个码时已还原默认图标；主题在库里但窗口图标解不开只记 warn、返回 `applied: false`，不报错。 |
| `UI_THEME_REPLACE_MISMATCH` | 否 | `ui_theme_import`（带 `replaceThemeId`） | 要更新的主题与包里的不是同作者同 id。 |
| `UI_THEME_ASSET_NOT_IN_MANIFEST` | 否 | `ui_theme_asset_read`、`ui_login_theme_asset_read` | `assetHash` 不在该主题的资源清单里。 |
| `UI_THEME_READ_RANGE_INVALID` | 否 | 同上 | `length` 不在 1 字节～8 MB，或 `offset` 超出资源长度。 |
| `UI_THEME_EXPORT_PATH_INVALID` | 否 | `ui_theme_export`、`/secure/theme/pack` | 输出路径不是绝对路径、扩展名不是 `.sdt`、目录不存在或目标是目录。 |
| `UI_THEME_STORE_CORRUPT` | 否 | 读主题库的命令 | 主题目录里的 `meta.json` / 资源清单缺项或损坏。前端提示删除该主题后重新导入。 |
| `UI_THEME_IO` | 是 | 全部写盘 / 读盘路径 | 文件系统错误，`message` 带上下文与系统错误。 |
| `UI_THEME_TASK_FAILED` | 是 | 命令层与网关的阻塞任务 | `spawn_blocking` 任务没跑完就被丢弃（运行时关闭等）；网关在宿主未就绪时也回此码。 |
| `UI_THEME_PATH_OUT_OF_SCOPE` | 否 | `/secure/theme/pack` | 源目录或输出路径不存在、或在受保护目录（应用数据目录、安装目录、系统目录）里；授权照 `plugin_pack_scope::authorize_once`，不进文件工具的 allowlist。HTTP 403。 |
| `UI_THEME_OPEN_REQUEST_INVALID` | 否 | `/secure/theme/open_preview` | 预览路径不是存在的 `.sdt` 文件的绝对路径。 |

**导入报告里的提醒**（`warnings[]`，不拦导入）

| code | 说明 |
| --- | --- |
| `UI_THEME_WARN_CONTRAST_LOW` | 前景 / 背景对比度低于建议值；界面在导入确认弹窗里标红。 |
| `UI_THEME_WARN_VIDEO_LARGE` | 视频超过 100 MB，导入和首次播放会慢一些。 |
| `UI_THEME_WARN_TOKEN_DROPPED` | 不在白名单里的 token 被丢弃（`droppedTokens[]` 列出名字）。 |
| `UI_THEME_WARN_FILE_DROPPED` | 包里没被 manifest 引用的文件在导入时丢弃（报告的 `droppedFiles[]` 列出）。 |
| `UI_THEME_WARN_DISK_CHECK_SKIPPED` | 当前平台没有做导入前的剩余空间检查（非 Windows）。 |

**界面字体**（补登，0.4.5 起已在用）

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `UI_FONT_OP_FAILED` | 否 | `ui_font_import` / `ui_font_load`（`src-tauri/src/commands/ui_font.rs::codes`） | 选的文件不是字体、超过单文件 200 MB 或一个家族超过 32 个字重、读不出字体族名，或复制进 `<user_root>/fonts` 失败；`message` 写明原因。前端常量 `src/platform/errorCodes.ts::UI_FONT_OP_FAILED`。 |

## 69. 宿主能力与截屏（方案 C 能力线）

桌面版和纯终端宿主 `stabledge-host` 用同一套能力判断（`src-tauri/src/host/capabilities.rs::HostCapabilities`，字段 `screen_capture` / `agent_browser` / `desktop_notify` / `browser_user_session`，取值 `available` / `no_display` / `no_permission` / `unsupported` / `no_session`）。发给 sidecar 的快照（`commands/agent/request/sidecar_payload.rs::SidecarCapabilities`）再加一项账号层 `enterprise_context`（Q-305）：凭据会话是个人身份（有会话、没有企业）时为 `unavailable`，其余 `available`；它不进终端桥 `runtime_caps`。截屏不再挂在 `focus-screen` 编译门控上，两种宿主都编进 `/secure/screenshot`，能不能截在运行时看 `screen_capture`。

**截屏网关 `/secure/screenshot`**（`src-tauri/src/security/server/routes/screenshot.rs`）

错误体：`{success:false, code, message, error:{type:"ScreenCapture", code, message}}`。缺 `thread_id`、序号越界、落盘失败仍走网关统一错误体。

| code | HTTP | 可重试 | 说明 |
| --- | --- | --- | --- |
| `SCREEN_NO_DISPLAY` | 409 | 否 | 没有屏幕：无交互图形会话（Windows 看 `SESSIONNAME`）、macOS 在 SSH 下、Linux 的 `WAYLAND_DISPLAY` / `DISPLAY` 指的显示服务器连不上，或列出来 0 块显示器。 |
| `SCREEN_NO_PERMISSION` | 403 | 否 | 有屏幕但系统不让截（macOS 屏幕录制权限）。当前版本 macOS 还不探测权限，预留。 |
| `SCREEN_UNSUPPORTED` | 501 | 否 | 有屏幕，但本版宿主在这个平台上没有截屏实现（目前 Linux 有显示时报这个）。 |
| `SCREEN_CAPTURE_FAILED` | 500 | 是 | 列显示器或取帧的系统调用失败，`message` 带系统错误。 |

**sidecar 执行层**

| code | 出处 | 说明 |
| --- | --- | --- |
| `HOST_CAPABILITY_UNAVAILABLE` | `python/app/agent/services/host_capability_policy.py::host_capability_block`，由 `nodes/tool_execution.py` 写进工具结果的 `error_code` | 周期起点冻结的能力快照里工具还在（prompt cache 不变），但本轮实时能力已不可用；工具不执行，结果是 `Error: HOST_CAPABILITY_UNAVAILABLE: <工具/动作> is not available on this host right now: <原因>. Do not retry it; if the task needs it, tell the user.`。经 `call_deferred_tool` 调用的会拆开按内层工具判断。浏览器动作按 `BROWSER_ACTION_REQUIREMENTS` 和 `target="user"` 另判 `browser_user_session`。企业专属工具（`TOOL_REQUIREMENTS` 里要 `enterprise_context` 的，目前只有 `share_with_colleague`）在个人身份下 bind 时就隐藏，周期内身份变成个人时按本码拒绝，原因写明是个人账号。 |

## 71. 手机随行：纯终端宿主（mobile_terminal_host，方案 C）

纯终端宿主（`stabledge-host`，`--no-default-features`）与图形版共用手机随行的配对、监听、中转、鉴权、在线会话与离线推送（`src-tauri/src/mobile/`，宿主上下文走 `crate::host::*`）。业务帧的处理方登记在 `mobile::business`：图形版启动时登记窗口处理方（照旧发 `mobile:inbound` 给前端），纯终端宿主兜底登记拒收处理方。手机原有错误码（§3 的 `MOBILE_LISTENER_UNAVAILABLE`、§16 中转、§19 安全档等）不变，本段只登记纯终端宿主新加的情况。

| code（线上 `ack.code`） | 附带 | 出处 | 说明 |
| --- | --- | --- | --- |
| `desktop_unavailable` | `reason = "terminal_host"` | `src-tauri/src/mobile/business/refusal.rs`（`TerminalHostFrames`） | 纯终端宿主还没接业务层：已鉴权手机发来的业务帧（`protocol::BUSINESS_TYPES` 与云盘下载）当场回 `ok:false` 的回执，`message` 为固定英文说明（这台电脑没开桌面窗口）。沿用手机已认识的 `desktop_unavailable`（手机按「电脑端暂不可用」处理），`reason` 让手机和日志分得清是「纯终端宿主」而不是「窗口还没准备好」。图形版不会回这个 `reason`。第二段业务层（router + HeadlessProvider）接上后，接得住的帧不再回本码。 |
| `desktop_unavailable` | 无 | `src-tauri/src/mobile/colleague_confirm_flow.rs`、`src-tauri/src/mobile/colleague_phone_exec.rs` | 手机交同事卡确认（`colleague.submit`）：本进程没有界面窗口时，转发卡和派待办卡都由宿主替手机执行（`mobile/colleague_phone_exec.rs`），回执见 §19.4，不因卡类回本码。只剩两种情形仍回本码（放回锁，与图形版窗口没准备好时同码同行为）：图形版有窗口但 `mobile_colleague_confirmed` 事件发不出去；纯终端宿主替手机执行时宿主上下文（`host::context`）还没就绪。`need_id` 不是 `q:<提问 id>` 形状的登记也回本码，但宿主自己登记的表单都过了登记校验，正常到不了这里。 |

| `unsupported` | `reason = "terminal_host"` | （已退役，0.4.7 Q-257 4a） | **已退役**：最后一批侧栏分组 `folder.*` 与 `conversation.move` 改由宿主 `mobile/business/organize.rs` 在两种模式下处理（码见 §94），`refusal.rs` 的 `unsupported_on_host` 已删，宿主不再回本行。以下为退役前的说明：业务层接上后，宿主没有的能力当场拒收：只剩侧栏分组 `folder.*` 与 `conversation.move`（已知问题 Q-257乙）。`kb.*`、`file.download.*`（云盘）、`message.edit`、`project.delete`、`project.convert_*` 已由宿主业务层照图形版处理，不再回本码。沿用图形版 `ACK.UNSUPPORTED`，手机按「请在电脑上操作」提示。 |

业务层的内部码（`MOBILE_BIZ_*`，对齐稿方案 B）**只进宿主日志**（`mobile inbound handled on host` / `mobile inbound refused on host` 两条日志的 `internal` 字段），不进回执、不改线上协议：回给手机的仍是下表「线上码」一栏里手机已认识的码。

| 内部码 | 线上码 | 出处 | 什么时候记 |
| --- | --- | --- | --- |
| `MOBILE_BIZ_PROVIDER_UNAVAILABLE` | `desktop_unavailable` | `business/headless/manage.rs`（`models.list`） | 宿主上没有可用的提供方：模型目录没加载（没登录、目录为空）。 |
| `MOBILE_BIZ_UNSUPPORTED_ON_HOST` | `unsupported`（`reason = "terminal_host"`） | （已退役，原 `business/refusal.rs`） | **已退役**（0.4.7 Q-257 4a）：上表那批能力都已由宿主处理，常量与用例已删，日志里不会再出现。编号不复用。 |
| `MOBILE_BIZ_QUEUE_NOT_FOUND` | `not_found` | `business/headless/send.rs`（`queue.edit` / `queue.remove` / `queue.insert`） | 预发送队列里没有这一条（已发出、已删，或宿主重启过：队列只在进程内）。 |
| `MOBILE_BIZ_STATE_STALE` | `rejected` | `business/headless/resume.rs`（`resume.abandon`） | 手机手里的 Complex 方案修订号已过期（别处先改了方案，宿主回 `TUI_BRIDGE_HARNESS_STALE`）。 |
| `MOBILE_BIZ_SCOPE_REJECTED` | `rejected` | `business/headless/project_manage.rs`（`project.delete` / `project.convert_coordination`） | 执行前的账号作用域复核没过：维护期、账号切换中或令牌失效（`scope_guard::require_current_scope` 拒绝）。回执 `message` 是宿主的说明。 |
| `MOBILE_BIZ_BRANCH_FAILED` | `rejected` | `business/headless/edit.rs`（`message.edit`） | 编辑重发截断历史没成（`commands::storage::thread_branch_host::branch_from` 写边界 / 段失败，或那条用户段已不在）；历史未动，可再试。 |

内部码常量在 `business/headless/ack.rs` 的 `mod internal`（退役前 `UNSUPPORTED_ON_HOST` 在 `refusal.rs`），挂在失败回执 `Fail::internal` 上，由 `ack::reply` 记日志。

## 72. 纯终端宿主补齐（plan-c-t1a，0.4.7）

纯终端宿主（`--no-default-features` 编出的 `stabledge-host`）补回原先裁掉的后台能力后新增的码。图形版行为不变，这些码在图形版里不会出现（§72.4 的 `TASK_SCHEDULE_NEEDS_GUI` 例外：图形版在托盘里、一个窗口都没开时也按它记）。桥上的方法与推送见 `docs/桥协议.md` §4.22、§4.23，事件说明见 `docs/events.md` §7A「宿主投递轮与纯终端提示」。

### 72.1 投递环（`host::delivery`，桥 `delivery.*`）

纯终端宿主自己认领来信、任务、子代理结论、对话定时和问题回传，替没人开着的对话起一轮（投递轮）。码定义在 `src-tauri/src/tui_bridge/protocol_delivery.rs::codes`，不带 `TUI_BRIDGE_` 前缀，不进桥协议生成表。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `DELIVERY_TURN_NOT_FOUND` | 否 | 桥方法 `delivery.watch`（`tui_bridge/delivery.rs`） | `stream_id` 不是本宿主起过的投递轮（轮已结束的回 `{attached: false}`，不报这个码）。客户端当作没有这一轮，重拉 `delivery.status`。`message` 目前是英文固定句（`stream_id is not a host delivery turn`），没有 `message_key`。 |
| `DELIVERY_CHAIN_LIMIT` | 否 | 宿主投递环（`host/delivery/mod.rs`），只出现在日志和推送 `delivery_turn_ended.error`（`outcome: "refused"`） | 同一条对话由宿主连续开轮满 8 次（`host/delivery/claimer.rs::MAX_CHAINED_TURNS`，同 `channel/background_wake.rs` 的 `MAX_CHAINED_WAKES`；对话定时轮不计），宿主停下不再替它开轮，防止两条对话互相投递无限循环；到上限只报一次，复位前不重复推。客户端提示「这条对话的自动投递已暂停」；用户自己在这条对话里发一句后计数清零、恢复投递。 |

### 72.2 Agent 后台浏览器（`agent_browser`）

纯终端宿主的 Agent 浏览器只用**系统 Edge 的后台实例**（同图形版的默认后端 `EdgeCdp`；系统 Edge 用不了时的兜底 `backend::fallback()` 在图形版是内嵌 WebView2，在纯终端是只回错误码的 `UnavailableBackend`），登录态是这份后台 Edge 自己的一份（与图形版内置浏览器、与用户日常用的 Edge 都不共享）。**用户自己开的浏览器标签页在纯终端里没有**：`target="user"` 的读写一律回下表的 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`。登录类工具（`login_*`）走 sidecar HITL 或宿主保管箱，不需要单独的 `LOGIN_NEEDS_GUI` 码。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `AGENT_BROWSER_UNAVAILABLE` | 否（装好 Edge 后再试） | `agent_browser/backend/unavailable.rs`（`UnavailableBackend`，每个动作都回） | 纯终端宿主没找到系统 Edge（`edge::locate::locate_edge()` 为空），落到兜底后端。`message` 以码开头，提示安装 Microsoft Edge。能力探测用 `crate::agent_browser::backend_probe()`（找得到 Edge 为 `true`）。这个后端只在纯终端构建里编译，图形版的兜底仍是 WebView2。 |
| `AGENT_BROWSER_USER_TAB_NEEDS_GUI` | 否 | `agent_browser/user_tab/headless.rs`（写动作）、`agent_browser/service/user_page_headless.rs`（快照、截图） | 纯终端宿主里 `target="user"` 的读写：先照常过外部会话判定和参数校验（参数错仍回原来的码），通过后回这个码；`message` 以码开头，告诉模型改用后台标签（`target="agent"`）或请用户到图形版里操作。 |
| `LOGIN_SOURCE_WEBVIEW_UNAVAILABLE` | —（不是错误） | `agent_browser/cookies/notes.rs::CODE_WEBVIEW_UNAVAILABLE`、`cookies/source.rs` | 只是 note：登录模式为 `auto` 时，纯终端宿主每次 `browser_open` 的结果里都带这条说明（取不到 WebView 里的登录态，只用后台 Edge 自己的），只给模型看，前端不展示、不拦截。 |

### 72.3 更新提示 `without_package`（不是错误码）

DAB 应答「低于底线又没有终端包」（`update_available: false` 且 `force_update: true`）时，纯终端宿主给出的更新提示带 `without_package: true`：`force_update` 仍为 `true`，但 `latest_version` 是空串、`download_url` 是说明页（`download_site_url` → `download_page_url` → 内置常量，只收 https），宿主不调 `/artifact`，**不挡** `turn.send`（不回 `TUI_BRIDGE_UPDATE_REQUIRED`），同图形版 `belowFloorWithoutPackage`。平时不写这个字段。代码在 `src-tauri/src/tui_bridge/update_policy.rs::notice_from`；形状见 `docs/桥协议.md` §5.4。

### 72.4 任务中心定时任务（`task_sched::headless_due` / `task_sched::dispatch`）

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TASK_SCHEDULE_NEEDS_GUI` | 否 | `src-tauri/src/task_sched/dispatch.rs::NEEDS_GUI_CODE`；推送 `task_needs_gui`（`tui_bridge/task_notice.rs`） | 到期的任务中心定时任务里有宿主任务引擎（§82）跑不了的节点（预检 `task_engine::preflight` 不过，如还没接上的 agent / llm / code / script / http_request / remote / notify），而此刻又没有图形版窗口能接手。纯终端宿主与图形版在托盘里（一个窗口都没开）时都按这条走；其余节点（start、end、text_input、delay、template、variable_aggregator、condition、iteration、loop、human_review、image_gen / video_gen）由宿主引擎直接跑，不再记这个码。到期看守每 30 秒看一次，每个到期点记一条 `skipped` run，summary 为带键文案 `{"textKey":"hostRun.skipNeedsGui","params":{"nodeType","node"},"code":"TASK_SCHEDULE_NEEDS_GUI"}`（图形版经 `src/features/task/observability/runText.ts` 翻成「[TASK_SCHEDULE_NEEDS_GUI] 任务含宿主任务引擎不支持的「节点」节点（node_id）…」），并向终端推一次 `task_needs_gui`（带 `code`、`node_id`、`node_type`；每个任务在宿主进程里只推到一次，以有连接收到为准）。图形版有窗口时照常交前端图引擎执行，不受影响。对话定时（`thread_schedule`）不在此列，由 §72.1 的投递环执行。 |

其余跳过原因（错过、上次未完、并发满、配置无效）不带码，summary 同样是带键文案（`hostRun.skipMissed` / `skipActiveRun` / `skipCapacity` / `skipInvalidConfig{detail}`）；agent / llm 节点没选明确模型的配置无效带 `TASK_ENGINE_MODEL_REQUIRED`（§82）。旧记录里的中文句子原样显示。

## 73. 纯终端补齐：账号与密钥入口（plan-c-t1b）

终端版（`stabledge-tui`）经 TUI 桥做改密码、填密钥卡、个人令牌连代码托管、改界面语言、往前翻长对话。都是桥错误码，以桥应答的 `error.code` 返回，`message_key` 都在 `tui:bridge.*` 下（`message` 由桥按自己的文案键生成，不转述服务端或下游的原文，不含密码、密钥值、令牌）。宿主常量在 `src-tauri/src/tui_bridge/protocol_account.rs::codes`（经 `protocol.rs` 一行 `pub use` 挂成 `protocol::account`），客户端常量在 `tui/src/protocol/account.rs`。流程见 `docs/桥协议.md` §8.4～§8.8。

| code | 可重试 | 出处 | 说明 / 客户端处理 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_PASSWORD_CHANGE_REQUIRED` | 否 | `auth.login`（只对协议版本低于 `CLIENT_PROTOCOL_SECRET_CARDS` 的客户端） | 账号要先改密码，客户端不认 `needs_password_change` 分支；挂起的会话宿主在后台尽力注销。处理：把 `message` 给用户看（升级终端版，或在图形版里改密码）。 |
| `TUI_BRIDGE_PASSWORD_OLD_WRONG` | 否 | `auth.change_password` | 旧密码不对（服务端业务码 4201，HTTP 401，不是会话过期）。处理：只清空旧密码框，让用户重输。 |
| `TUI_BRIDGE_PASSWORD_FIELDS_REQUIRED` | 否 | `auth.change_password` | 新旧密码有空的（本地校验），或服务端说缺字段（4209）；`params.field` 是缺的那一栏（只有名字）。处理：标出那一栏。 |
| `TUI_BRIDGE_PASSWORD_STILL_REQUIRED` | 否 | `auth.change_password` | 改成功了，但服务端仍要求改密（响应或重新确认会话时标志仍为真）。处理：停在改密页，提示再改一次。 |
| `TUI_BRIDGE_PASSWORD_CHANGE_FAILED` | 看情况 | `auth.change_password` | 其他业务错误，`params.detail` 只放服务端业务码；连不上服务器时也用本码，但 `message_key` 是 `tui:bridge.password.network`，另带 `retryable: true`。处理：显示 `message`，带 `retryable` 时让用户稍后再交。改密被服务端限流照搬 `TUI_BRIDGE_LOGIN_THROTTLED`（带 `retry_after_seconds`）。 |
| `TUI_BRIDGE_NO_PASSWORD_CHANGE_PENDING` | 否 | `auth.change_password` | 本连接没有等着改密的登录，宿主持有的会话也没有改密标志（含挂起的登录已被再次 `auth.login`、`auth.logout` 或断线丢掉）。处理：回登录页。 |
| `TUI_BRIDGE_SECRET_QUESTION_NOT_FOUND` | 否 | `question.secret_submit`、`turn.answer` | 没有登记这道密钥题：已经答过、超时、属于别的连接、手机那边在答，或这一轮已经结束。处理：收起卡片。 |
| `TUI_BRIDGE_SECRET_FIELDS_INVALID` | 否 | `question.secret_submit` | 动作和卡片种类对不上；变量名多了、少了或不认识；值为空或超长；用户名或密码为空。`params.field` 指出是哪一项（只有名字，不带值）。处理：标出那一项，让用户改了再交。 |
| `TUI_BRIDGE_SECRET_SCOPE_CHANGED` | 否 | `question.secret_submit` | 卡片登记之后换过账号：只能拒绝。处理：提示后自动改成拒绝（`action: decline`）。 |
| `TUI_BRIDGE_SECRET_ANSWER_REJECTED` | 否 | `turn.answer`（只对协议版本不低于 `CLIENT_PROTOCOL_SECRET_CARDS` 的客户端） | 想用 `turn.answer` 给已登记的密钥题回成功标记，或带了 `free_text`。登记题经 `turn.answer` 只能回拒绝标记或 `frontend_unsupported`。处理：客户端缺陷，改用 `question.secret_submit`。 |

照搬下游、不新增的码：

- `question.secret_submit` 写入失败：`SECRET_ENV_*`（含组满了的 `SECRET_ENV_GROUP_FULL`）、浏览器凭据写入的码、`SCOPE_*` 原样回 `code`，`message_key` 为 `tui:bridge.secret.storeFailed`（`{{code}}`）。失败时这道题放回待答，可以再交。组容量预检 `action: check_group` 不报错，回 `{members_after, max, fits}`，客户端据此提前提示（同图形版）。
- `forge.token.url` / `forge.account.add`：`FORGE_*`（`forge::codes`）原样回，如 `FORGE_TOKEN_INVALID`、`FORGE_INSECURE_HOST`（明文 http 主机，客户端再确认一次后带 `allow_insecure_http: true` 重交）、`FORGE_INVALID_INPUT`；`message_key` 为 `tui:bridge.forgeToken.failed`（`{{code}}`）。平台名不认识回 `TUI_BRIDGE_BAD_REQUEST`（`params.name = platform`）。
- `ui_locale.set`：写偏好失败回 `UI_PREF_WRITE_FAILED`；语言不合法回 `TUI_BRIDGE_BAD_REQUEST`（`params.name = locale`）；图形版宿主回 `TUI_BRIDGE_UNSUPPORTED`（`message_key` 为 `tui:bridge.localeSetUnsupported`）。
- `settings.ui_pref.set`（界面偏好，两种宿主都支持）：`key` 不在白名单（只认 `expand_process_folds`）或 `value` 不是布尔回 `TUI_BRIDGE_BAD_REQUEST`（`params.name` 为 `key` / `value`）；签不出账号作用域令牌回 `TUI_BRIDGE_NOT_READY`（`message_key` 为 `tui:mobile.error.busy`）；写偏好失败回 `UI_PREF_WRITE_FAILED`（打不开偏好库时为 `UI_PREF_DB_OPEN_FAILED` 等 `UI_PREF_*`）；账号作用域守卫的 `SCOPE_*` 原样回。
- `threads.messages` 的 `before` 游标不合法：`TUI_BRIDGE_BAD_REQUEST`（`message_key` 为 `tui:bridge.badCursor`，`params.name = before`）。

客户端本地提示（不是错误码）：拉起的无窗口宿主拿不到宿主锁（退出码 75）时按 0.5 / 1 / 2 / 4 / 8 秒退避重新拉起，提示 `tui:host.lockRetrying`；连续 5 次仍被挡回停下：锁此刻仍被拿着时提示 `tui:host.lockRetryExhaustedHeld`（保留原来按宿主种类选的 `tui:host.lockedUnreachable` / `lockedUnreachableGui` 那句，再接次数和处理办法），锁已没人拿着时提示 `tui:host.lockRetryExhausted`（`tui/src/bridge/spawn_backoff.rs`，启动阶段和断线重连共用）。

## 74. 终端版能力管理面（方案 C t1c）

终端版桥上的技能 / MCP / CLI 管理方法（`manage.list`、`skill.*`、`mcp.*`、`cli.*`，分派在 `src-tauri/src/tui_bridge/manage/`）。码常量在 `src-tauri/src/tui_bridge/protocol_manage.rs::codes`，与 `protocol.rs::codes` 一样由 `scripts/gen-bridge-protocol-doc.mjs` 生成进 `docs/桥协议.md` 的错误码表。服务层的错误（`MCP_*`、`CLI_*`、`SKILL_DB_OP_FAILED` 等）原样带它们自己的 code 回给客户端，不在这里重复登记；作用域没就绪或账号正在切换时照旧回 `TUI_BRIDGE_NOT_READY`（`message_key` 为 `tui:mobile.error.busy`，与桥上手机随行的写操作一致）；参数不合法回 `TUI_BRIDGE_BAD_REQUEST`，`manage.*` / `mcp.*` / `cli.*` 前缀下不认识的方法回 `TUI_BRIDGE_UNKNOWN_METHOD`。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED` | warn | 终端版桥应答（`mcp.delete`） | 破坏性操作没带 `confirm: true`（没带、为 false 或不是布尔值都算），宿主什么都没做。客户端先让用户确认，再带 `confirm: true` 重调。`message_key` 为 `tui:bridge.manage.confirmRequired`。 |
| `TUI_BRIDGE_CLI_SETUP_UNAVAILABLE` | warn | 终端版桥应答（`cli.login.start` 带 `step: "setup"`） | D3：这个 CLI 条目在目录里没有初始化步骤（`cli::catalog::login::service::setup` 返回 `None`），没有给出要运行的命令。客户端不带 `step` 直接登录。`step` 是别的值回 `TUI_BRIDGE_BAD_REQUEST`。`message_key` 为 `tui:bridge.cli.setupUnavailable`。 |

## 75. 通知 / 截图 / 工具隐藏

<!-- 合并提示：方案 C 的能力探测分支（caps）也会在本节加行；合并时两边的行并到同一张表，标题只留一个。 -->

纯终端宿主 `stabledge-host` 的系统通知（`src-tauri/src/notify/`）。通知是 best-effort 辅助通道：下面两个码**只进日志**（`stabledge::notify` target，结构化字段 `code`），不回给任何调用方、不给用户看；系统通知弹不出来时，提醒照常经终端桥事件 `notify`（`os_delivered: false`）交给终端，由终端响铃 / 显示横幅（见 `docs/桥协议.md` 的「系统通知与终端提醒」）。图形版的 `DESKTOP_NOTIFICATION_FAILED`（`desktop_notify` 命令）不变。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `NOTIFY_NO_SESSION` | 否（进程内不再探） | `notify::os`（日志，info，每个进程只记一次） | 没有能弹系统通知的桌面会话：宿主能力探测 `host::capabilities` 的 `desktop_notify` 不是 `available`（SSH 登录、服务会话、Linux 没有会话总线或没有 `org.freedesktop.Notifications`）。会话能力每个进程只探一次。macOS 不走这条（纯终端宿主在 macOS 上本来就不弹，只走终端桥）。 |
| `NOTIFY_AUMID_UNREGISTERED` | 是（下次启动重试） | `notify::os::aumid`（日志，warn；仅 Windows） | 终端版自己的 AppUserModelID（`<应用标识>.terminal`）两种登记都失败：HKCU `Software\Classes\AppUserModelId\<AUMID>` 写不进，退用的开始菜单快捷方式 `<产品名> Terminal.lnk`（带 `System.AppUserModel.ID`）也建不出来。系统不会显示这个 AUMID 的 toast，本进程的通知只走终端桥。卸载时 NSIS（`StablEdgeRemoveTerminalNotifyAumid`）或 `stabledge-host --unregister` 撤掉这两样登记。 |

## 76. 宿主知识库客户端（kb_client，手机随行知识库帧）

宿主侧 Storage 知识库客户端 `src-tauri/src/kb_client/`（纯终端与图形版都编进去）替前端 `bridgeKb*.ts` 处理手机随行的 `kb.*` 帧（`docs/手机随行配对方案.md` §6.18）。码集中在 `src-tauri/src/kb_client/codes.rs`，分类顺序照抄前端 `classifyStorageError`（`src/api/storageErrors.ts`），回执映射照抄 `kbFailure`（`bridgeKbErrors.ts`）。

**这些码不发给手机**：只写进宿主日志（帧类型、码、HTTP 状态、信封码，不记 message、token、查询串）和 `KbAckError.host_code`。手机收到的仍是协议里的小写回执码（`ack.code`），两句中文是协议沿用的固定兜底文案。

| code | 可重试 | 对应回执（`ack.code` / `message`） | 说明 |
| --- | --- | --- | --- |
| `KB_CLIENT_NOT_SIGNED_IN` | 否 | `desktop_unavailable`「电脑上没有登录云端账号」 | 宿主没有登录会话、会话失效、登录上下文变了；401（续租一次后仍 401，或 401 + `PASSWORD_CHANGED` 不续租直接归这里）；信封码 5501（企业未授权，与前端一致）。 |
| `KB_CLIENT_UNREACHABLE` | 是 | `desktop_unavailable`「云端暂时无法访问」 | 连接失败、超时（单请求 `DEFAULT_REQUEST_TIMEOUT` 20 秒；整帧 `FRAME_DEADLINE` 30 秒由调用方包 `tokio::time::timeout`，超时回 `KbClient::deadline_exceeded()`）、JSON 信封的 HTTP ≥ 500、租约临时失败；`kb.upload` 本机或网络失败（message 可能带路径，不下发）。读写请求都不做 5xx 重试，由手机决定是否重发。 |
| `KB_CLIENT_FORBIDDEN` | 否 | `forbidden`（带云端 message） | 403；信封码 4501 / 4506（需要实名）；403 + 4223 强制改密（同时上报 broker，见 `credentials::password_change_report`）；租约报改密门禁时 message 为 `password change required before this request`。 |
| `KB_CLIENT_NOT_FOUND` | 否 | `not_found`（不带 message） | 404；`kb.upload` 引用的收件箱文件已不在（过期被清掉）。 |
| `KB_CLIENT_BAD_REQUEST` | 否 | `bad_request`（帧参数不合法时不带 message，其余带英文 message） | 未知帧类型（`unsupported`）；帧参数不合法（分页、空 uuid、空查询词）；前置校验失败（`object_uuid must be a 32-character hex uuid`、`q length must be 1-100` 等）；云端 422；`kb.doc` 的对象不是原生文档（`not a text document`）或 offset 越界（`offset out of range`）；下载对象是目录、`object_uuid` 为空（`object_uuid is required`）；写帧的参数与对象种类不符（改名文件或目录、删除目录、保存非文档、名称或正文超长）；`kb.upload` 的 `file.path` 不是收件箱里的普通文件（`attachment is not a received mobile file`）。 |
| `KB_CLIENT_CONFLICT` | 否 | `conflict`（带 message） | 409；`kb.doc.save` 的 `base_updated_at` 与云端不一致（`document was changed elsewhere`）。 |
| `KB_CLIENT_TOO_LARGE` | 否 | `too_large`（带 message） | 413；下载超过 20 MB（`file is larger than 20 MB`）；上传超过云盘单文件上限。 |
| `KB_CLIENT_INVALID_RESPONSE` | 否 | `internal`（带 message） | 响应不是 JSON 信封：2xx 时 message 为 `invalid storage response envelope`，非 2xx（如网关返回的 HTML 502 页）为 `HTTP {status}`；信封 `data` 形状解析失败（`invalid storage response data`）。 |
| `KB_CLIENT_INTERNAL` | 否 | `internal`（带 message） | 其余情况：未归类的 4xx 信封、上传没有返回对象（`upload did not complete`）、宿主内部失败。 |

与 §71（`MOBILE_BIZ_UNSUPPORTED_ON_HOST`，若已合入）的关系：宿主没编进 kb_client、或帧不在 `KB_READ_TYPES` / `KB_WRITE_TYPES` 之内时，由 mobile 路由按 §71 回 `unsupported`，不进 kb_client；进了 kb_client 的帧只会得到上表的码。

## 77. 终端确认卡宿主执行（TUI_BRIDGE_CONFIRM_*，方案 C t1f）

纯终端宿主替前端执行派发卡（`task_dispatch_confirm`）和任务操作卡（`task_action_confirm`，含外部审批 `decide_external`）：终端桥方法 `question.confirm.prepare` / `question.confirm`，常量在 `src-tauri/src/tui_bridge/protocol_confirm.rs`，执行在 `src-tauri/src/confirm_cards/`。宿主在 `hello.host.capabilities` 里列 `question.confirm`、`question.confirm.task_dispatch`、`question.confirm.task_action` 时才有这两个方法。转发卡（`share_confirm`）在宿主另列 `question.confirm.share` 时也走这两个方法（支7a），它专有的码见 §89；老宿主不列这一项时，终端照旧提示到图形版确认。下表的错误是桥方法的失败（`error.code`），文案按宿主界面语言取中文或英文，不带 `message_key`。

| code | 可重试 | 附带字段 | 说明与终端的处理 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_CONFIRM_NOT_FOUND` | 否 | — | 本连接没登记这张卡（不是本连接的轮次、轮次已结束、被挤出登记表，或 id 不对）。收卡，提示已失效。 |
| `TUI_BRIDGE_CONFIRM_UNSUPPORTED_KIND` | 否 | — | 卡里的动作宿主不执行（没见过的 `action`）。提示到图形版确认，卡留着。 |
| `TUI_BRIDGE_CONFIRM_BUSY` | 否 | — | 这张卡正在执行（另一次确认还没回）。保持「执行中」，等先发的那次应答，不重发。 |
| `TUI_BRIDGE_CONFIRM_ALREADY_RESOLVED` | 否 | `marker` | 这张卡已经确认或取消过（与 `BUSY` 区分：已完成）。按 `marker` 收卡。 |
| `TUI_BRIDGE_CONFIRM_BUSY_PHONE` | 是 | — | 手机上正在确认这张派发卡，宿主没执行。提示手机在处理，卡保持可确认，稍后可再点。 |
| `TUI_BRIDGE_CONFIRM_FIELDS_INVALID` | 改后可重试 | `field` | 题面或 `edits` 字段不合法（标题空、没有同事、退回没写原因、类型不对）。定位到 `field` 让用户改后重发。 |
| `TUI_BRIDGE_CONFIRM_SCOPE_CHANGED` | 否 | — | 卡到达后换过账号（或当时没登录），宿主没执行。收卡，提示未执行。 |
| `TUI_BRIDGE_CONFIRM_RECIPIENTS_UNRESOLVED` | 改后可重试 | `unresolved` | 有同事只有名字、没有 `user_uuid`。让用户在 `edits.colleagues` 补 `user_uuid`（或去掉这些人）后重发。 |
| `TUI_BRIDGE_CONFIRM_ANSWER_LATE` | 否 | `marker`、`receipt`、`detail` | 已执行（或已取消），但 sidecar 没收下作答（轮次已结束、提问超时）。收卡，展示 `receipt`，不重试。 |

**写进作答回执的业务码**（不是桥错误：执行失败时作答 `task_action_failed`，`free_text` 以错误码开头；派发卡逐人回执里的失败码）

| code | 出处 | 说明 |
| --- | --- | --- |
| `ISSUE_ITEM_NOT_PENDING` | `confirm_cards/task_action.rs::codes`、`issues/codes.rs` | 待办条目已不在等本人处理（已自动接收、已被处理）。同事任务不在待接时宿主报 `issue_colleague_task_core` 自己的错误码，与图形版报这个码不同。 |
| `ISSUE_ACTION_TARGET_MISSING` | `confirm_cards/task_action.rs::codes` | 题面 `item_key` 认不出来（格式不是 `<来源>:<原始 id>`）。 |
| `ISSUE_ACTION_ACCEPTED_WITHOUT_ISSUE` | `confirm_cards/task_action.rs::codes` | 同事任务已替本人接受，但本机待办没建好；到图形版待办页补建。 |
| `ISSUE_ACTION_EXEC_FAILED` | `confirm_cards/task_action.rs::codes` | 执行失败且命令没给错误码。 |
| `ISSUE_DISPATCH_FAILED` | `confirm_cards/task_dispatch.rs::DISPATCH_FAILED_CODE` | 派发卡某位同事派发失败且命令没给错误码（同图形版 `DISPATCH_FALLBACK_CODE`）。 |

转发卡（`share_confirm`）与同事协作方法（`collab.*`）的码另见 §89。

## 78. 纯终端连接中心、渠道与插件管理（方案 C t1d，对齐稿原列 §74）

终端版桥的 `connect.overview`、`channel.*`（含扫码 `channel.login.*`）、`plugin.*` 方法（常量在 `src-tauri/src/tui_bridge/protocol_connect.rs`，分派在 `src-tauri/src/tui_bridge/manage/connect.rs` 与 `manage/connect/*`）。桥自己的码只有下面三个；方法名、能力串和码里都不出现渠道名，能不能扫码由宿主 `provider_caps::supports_qr_login` 判定，客户端只看 `channel.list` 回的 `providers[].qr_login`。终端客户端的文案键在 `src/i18n/locales/*/tui.json`。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_PLUGIN_PACKAGE_INVALID` | warn | 终端版桥应答（`plugin.install.preview`、`plugin.install`） | 包路径不合法：不是本机绝对路径、不存在、是符号链接（不跟随）、不是普通文件、扩展名不是 `.seplugin` 或读不了；`error` 另带 `path`。超过大小上限（256 MiB）回服务层的 `PLUGIN_PACKAGE_TOO_LARGE`，包本身的格式、签名问题回服务层的 `PLUGIN_*`（同图形版）。客户端把 `message` 给用户看，让用户改路径再试；`message_key` 为 `tui:bridge.plugin.packageInvalid`。 |
| `TUI_BRIDGE_MANAGE_STALE` | warn | 终端版桥应答（`plugin.install`） | `preview_id` 过期或不认识，或预览之后包文件、路径变了（预览时记下的摘要对不上）；什么都没装。客户端重新 `plugin.install.preview`，让用户按新的预览再确认；`message_key` 为 `tui:bridge.manage.stale`。 |
| `TUI_BRIDGE_CHANNEL_LOGIN_UNSUPPORTED` | warn | 终端版桥应答（`channel.login.start`） | 这个渠道不支持扫码登录（`providers[].qr_login` 为假）；`error` 另带 `provider`。客户端改走 `channel.account.create` 填凭据（终端的新建账号向导自动退回填凭据表单）；`message_key` 为 `tui:bridge.channel.loginUnsupported`。 |

服务层的错误照搬原码，不另起桥码：

- `PLUGIN_TOPBAR_CONFLICT`：`plugin.enable` 时顶栏分区被占，`error` 带 `conflicts[]`（占用者插件 id）；用户确认替换后带 `replace_conflicts: true` 重调（同 §插件启用失败表）。
- `CHANNEL_REAUTH_IDENTITY_CHANGED`：`channel.login.finish` 在已有账号上重新扫码、扫码人换了号；用户确认后带 `confirm_identity_change: true` 重调（同 `wechat_reauth`）。旧名 `CHANNEL_WECHAT_REAUTH_IDENTITY_CHANGED` 宿主已不产生，终端仍认一个版本（`tui/src/protocol/connect.rs`）。
- `PLUGIN_PACKAGE_TOO_LARGE`：本机包超过 256 MiB（`src-tauri/src/commands/plugins/install_core.rs`）。
- `PLUGIN_UNSIGNED_INSTALL_DISABLED`：未签名包已带 `developer_mode: true`，但宿主设置没开允许未签名插件（同图形版）。
- 缺 `confirm: true`（`channel.account.delete`、`plugin.uninstall`、`plugin.install`，未签名包缺 `developer_mode: true` 同样，`field` 指明缺哪一项）回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，该码与其文案键归方案 C t1c 登记，本节不重复。

## 79. 终端版桥：任务同步、接单、密钥分组与对话定时（方案 C t1e）

桥方法 `issue_sync.*`、`intake.*`、`ext_source.*`、`secret_env.group.*`、`schedules.*`（`src-tauri/src/tui_bridge/protocol_sync.rs`，实现在 `tui_bridge/manage/sync/`，客户端面板在 `tui/src/sync_panels/`）**不新增错误码**（`protocol_sync::codes` 为空），只复用桥已有的码，并原样透传服务层的码：

| code | 可重试 | 何时出现 |
| --- | --- | --- |
| `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED` | 否（带上 `confirm: true` 再发） | `issue_sync.disconnect`、`secret_env.group.dissolve`、`schedules.delete` 没带 `confirm: true`；什么都不做。码与文案键 `tui:bridge.manage.confirmRequired` 同 §74（t1c 的 `codes::MANAGE_CONFIRM_REQUIRED`）。终端面板先弹确认再发，正常用不到。 |
| `TUI_BRIDGE_NOT_READY` | 是 | 还没登录，或账号正在切换、签不出作用域令牌（所有写操作和 `intake.poll_now`）。 |
| `TUI_BRIDGE_BAD_REQUEST` | 否 | 参数缺失或形状不对（`message` 带字段名），如 `issue_sync.binding.save` 少了 `baseRevision`、`intake.settings.save` 的整份设置解析不了。 |
| `TUI_BRIDGE_UNKNOWN_METHOD` | 否 | 老宿主没有这些方法。客户端按 `hello.host.capabilities` 里的 `issue_sync.manage` / `intake.manage` / `secret_env.groups` / `schedules.manage` 决定列不列命令，老宿主不报清单时当没有，正常用不到。 |
| `SECRET_ENV_GROUP_NOT_FOUND` | 否（重拉后再试） | `secret_env.group.move` 给的 `group_id` 不存在；带文案键 `tui:secret.group.notFound`。按组名移动（`group`）时不会出现，没有同名组就新建。 |
| 服务层原码 | 视原码 | 其余错误照搬图形版同一函数的码与说明（如绑定基准版本对不上的 `ISSUE_SYNC_CONFLICT`、密钥分组满员、定时任务不存在），不在桥里改写；客户端在提示行原样显示 `message`。 |

凭据值只进 `issue_sync.credentials.save` 这一次请求，应答、日志与错误说明里都不带值；`storedFields` 与密钥列表只有名字。

## 80. 终端版对话管理（tui_bridge threads_manage，方案 C N2）

桥方法 `threads.rename` / `threads.delete` / `threads.export` / `threads.fork`（`src-tauri/src/tui_bridge/threads_manage.rs`，分叉在子模块 `threads_fork.rs`，线上常量在 `protocol_threads_manage.rs`），能力串同名，宿主在 `hello.host.capabilities` 里列出才有；客户端常量 `tui/src/protocol/threads_manage.rs`。改名、删除走图形版同一份主体（`commands/storage/thread_manage.rs`），分叉走宿主共用主体 `commands/storage/thread_fork_host.rs`（内部调图形版 `thread_fork` 命令同一写库主体），存储层的错误照搬原 code（如 `NOT_FOUND`、`STORAGE_*`）。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_EXPORT_FAILED` | warn | 终端版桥应答（`threads.export`） | 导出的 Markdown 没写成：目录不可写、磁盘满、重名试到 `-100` 仍重名，或没有任何可用目录（`params.error` 为 `no writable directory`）。`message_key` 为 `tui:bridge.exportFailed`（带 `error`）。处理：提示用户换个目录（`/export <序号> <目录>`）再试，不自动重试。 |
| `TUI_BRIDGE_FORK_REFUSED` | warn | 终端版桥应答（`threads.fork`） | 这条对话现在不能分叉，规则同图形版 `threadForkBlocker`；先于确认判定，不能分叉的对话不弹确认卡。错误对象带 `reason`：`channel`（渠道对话）、`task`（任务模式）、`streaming`（分叉点那一轮还在生成）、`activePlan`（复制范围里有进行中的 Complex 任务）、`noAnchor`（没有已结束的回答）、`worktreeNeedsProject`（非项目对话要在独立工作树中分叉）、`scopeInheritFailed`（写库后新对话的文件访问范围没设上，已删掉新对话）。`message_key` 为 `tui:bridge.forkRefused.<reason>`。处理：把 `message` 给用户看；`streaming` / `activePlan` 等那一轮或任务结束后再试，其余不要原样重试。 |

复用的码（不另登记）：

- 删除没带 `confirm: true`：回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（能力管理面的二次确认码，依赖 t1c 的 `protocol::manage::codes::MANAGE_CONFIRM_REQUIRED`），`message_key` 为 `tui:bridge.threadDeleteConfirm`（带 `title`），错误对象另带 `thread: {id, title, msg_count, updated_at, busy}` 供确认卡显示。宿主什么都没做，客户端确认后带 `confirm: true` 再调一次。
- 分叉没带 `confirm: true`（且没被拒）：同样回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，`message_key` 为 `tui:bridge.threadForkConfirm`（带 `title`），错误对象带 `thread: {...}`（同删除）与 `fork: {worktree_available}`；客户端确认后带 `confirm: true`（在独立工作树中分叉再带 `worktree: true`）再调一次。分叉写库本身的错误（如分叉点不存在、工作树建不起来）照搬 `thread_fork` 的原 code。
- 对话不存在：`TUI_BRIDGE_NOT_FOUND`，`message_key` 为 `tui:bridge.threadNotFound`；`threads.export` 给的 `dir` 不存在也回本码（`tui:bridge.dirMissing` 同 `workspaces.open`）。
- `dir` 不是绝对路径、`thread_id` 不合法、缺参数：沿用 `TUI_BRIDGE_BAD_REQUEST`。

## 81. 终端版诊断与只读设置（`diag.*` / `settings.*`，TUI 桥）

终端桥方法 `diag.last_exit`、`diag.log_bundle`、`settings.safety`（宿主 `src-tauri/src/tui_bridge/settings.rs`，常量在 `tui_bridge/protocol_settings.rs`；客户端 `tui/src/commands/diag.rs`、`status_safety.rs`）与离线打包 `stabledge-host --log-bundle [目录]`（`src-tauri/src/diag/cli.rs`）新增的码。都只在终端桥上用，不进 `src/platform/errorCodes.ts`。错误对象带 `message_key`（`tui:bridge.*`），客户端按自己的语言渲染。日志包写不出来沿用 `DIAG_BUNDLE_WRITE_FAILED`（与图形版「打包日志」同码）。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_DIAG_DIR_INVALID` | 否（换个目录） | `diag.log_bundle` 的 `dir` 参数；`stabledge-host --log-bundle <目录>` | 给的目录不是绝对路径、不存在或不是目录（不替用户建）。没给目录时用宿主日志目录下的 `bundles`（不存在就建）。离线打包失败时只把错误码打到标准错误、退出码 1；`stabledge-tui --log-bundle` 据此显示 `tui:bridge.diagDirInvalid`。宿主 `diag::cli::DIAG_DIR_INVALID` 与桥常量同值（单测核对）。 |
| `TUI_BRIDGE_SETTINGS_UNAVAILABLE` | 是 | `settings.safety` | 宿主状态还没装好（启动早期），或读用户配置的阻塞任务失败。sidecar 没就绪不算失败：应答照回，`confirmation_enabled` / `approval_timeout_seconds` / `untimed_card_categories` 为 `null`。文案 `tui:bridge.settingsUnavailable`。 |

## 82. 宿主任务引擎（`task_engine`，方案 C 支1a）

宿主（纯终端 `stabledge-host`，以及图形版在托盘里、没有窗口时）自己跑任务中心的任务图，不交前端图引擎。码定义在 `src-tauri/src/task_engine/codes.rs`，两种构建都编进来。出现在两处：

- **调用方的错误**（`SerializableError.code`）：手动运行 `task_engine::run_now` / `spawn_run`、取消 `task_engine::cancel`。终端桥的 `task.run` / `task.cancel`（`tui_bridge/task_methods.rs`，能力串 `task.run.headless`，支1b）与调度都走这里。
- **运行记录里的文案**：整 run `summary`、节点 `summary`、日志 `message` 都存带键文案 `{"textKey","params"?,"code"?}`（`task_engine/text.rs::RunText`，键在 `tasks` 命名空间：`engine.*` 与前端引擎共用，`hostRun.*` 是宿主新增）。码以 `code` 字段带上，图形版经 `src/features/task/observability/runText.ts` 显示成 `[code] 文案`；节点自己的原因嵌在 `engine.nodeFailed` 的 `message` 参数里。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TASK_ENGINE_NODE_UNSUPPORTED` | 否 | 预检 `task_engine::preflight`（`run_now` / `spawn_run` 的错误，`message` 为 `{node_id} ({node_type})`）；执行时节点 summary（`hostRun.nodeUnsupported{nodeType}`） | 图里有宿主引擎还跑不了的节点：既不在原生表 `task_engine/nodes/mod.rs::NATIVE`，也不在挂接点 `registry.rs::HOOKS` 里（code、script、http_request、remote、notify、agent、llm 已由支1b 接上）。调度场景不回这个码，改记 `TASK_SCHEDULE_NEEDS_GUI`（§72.4）。处理：到图形版里运行。 |
| `TASK_ENGINE_MODEL_REQUIRED` | 否 | 预检（同上）；调度记 `skipped`，summary 为 `hostRun.skipInvalidConfig{detail}` 带本码 | agent / llm 节点没选明确模型（空或历史值 `auto`，口径同 `validate.rs::require_selected_model`）。处理：在任务里选定模型。 |
| `TASK_ENGINE_BUSY` | 是（等上一次结束） | `run_now` / `spawn_run` 登记（`task_engine/active.rs::register`） | 同一任务已在本进程的宿主引擎里运行。调度遇到时记 `skipped`，summary 为 `hostRun.skipActiveRun`（不带码）。全局并发满由调度闸门判定（`hostRun.skipCapacity`），不回本码。终端桥 `task.run` 在图形版开着窗口时也回本码，错误带 `reason: "window_open"`、文案 `tui:tasks.bridge.windowOpen`（任务归窗口跑，口径同调度的托盘场景；交给窗口执行未做）。 |
| `TASK_ENGINE_RUN_NOT_FOUND` | 否 | `task_engine::cancel`；终端桥 `task.run_detail`（记录不存在） | 要取消的 run 不在本进程的引擎里跑（已结束、run_id 不对，或是前端图引擎在跑的）。客户端重拉运行列表。 |
| `TASK_ENGINE_CANCELLED` | — | 整图收尾日志（`engine.flowCancelled{reasonKey,seconds}`） | 运行被取消（取消调用或宿主退出）：在跑的节点记 `cancelled`（日志 `engine.nodeCancelled`），后面的节点记「未执行：运行已取消」。不重试。 |
| `TASK_ENGINE_NODE_TIMEOUT` | 视情况 | 节点 summary / 日志（`engine.timeoutError{layerKey,limit}`、`engine.nodeTimeout`） | 节点超过超时上限：节点配置的 `timeoutMs`，没有时用 registry 的 `timeout_policy`（日志 `engine.nodeStartWithLimit` 写明来源）。节点记 `timeout`，后面的节点记「未执行：前面的节点失败或超时」。 |
| `TASK_ENGINE_NODE_FAILED` | 视节点 | 节点 summary（节点自己没带码时补上） | 节点失败的总码。节点自己的码优先（如 `TASK_ENGINE_REVIEW_TIMEOUT`、code 节点的 `CODE_RUN_*`、llm 节点的 `TASK_ENGINE_LLM_*`），原因是带键文案（`hostRun.varUnavailable{ref}`、`hostRun.iterationNotArray`、`hostRun.iterationTooMany{count,max}`、`hostRun.iterationFailed{index,node}`、`hostRun.loopFailed{index,node}`、`hostRun.reviewRejected`）。 |
| `TASK_ENGINE_REVIEW_TIMEOUT` | 否 | human_review 节点 summary（`hostRun.reviewTimeout{limit}`） | 人工审核等满 `task_engine/constants.rs::HUMAN_REVIEW_TIMEOUT_SECS`（24 小时）没人作答，节点失败。待审项经终端桥 `task.review.list` / `task.review.decide` 与推送 `task_review_pending` 处理（`docs/桥协议.md`）；`decide` 给的项不在等时回 `{resolved: false}`，不另设码。定时任务的无人值守校验不允许 human_review，宿主上的审核只出现在手动运行里。 |
| `TASK_ENGINE_LLM_AUTH` | 否（先登录或换企业上下文） | llm 节点 summary（`hostRun.nodeError{detail}` 带本码，`task_engine/nodes/llm.rs`） | 拿不到可用的推理凭据：没登录、401 后续一份凭据仍被拒、不是企业上下文（DAB 403）。请求头按图形版实际口径带 `X-Client-Platform`。处理：登录或切到企业后重跑。 |
| `TASK_ENGINE_LLM_ACCOUNTING_UNAVAILABLE` | 是（稍后） | llm 节点 summary（开流前 DAB 报 `USAGE_ACCOUNTING_UNAVAILABLE`）；流尾同码错误帧只记 warn 日志 `hostRun.llmAccountingPending` 带本码，节点照常成功 | 用量没法落账。开流前被拒时节点失败；回复已收完、只是流尾报未落账时不算失败。 |

沿用的码（不另登记）：

- `MEDIA_BACKEND_NOT_CONFIGURED`：图里有 image_gen / video_gen，宿主同图形版整次运行直接失败（`task_engine/run.rs`），run summary 为 `runner.mediaNodeBlocked` 带本码，不留节点记录；码与前端 `src/features/task/constants.ts` 同值。
- `TASK_SCHEDULE_NEEDS_GUI`：见 §72.4。

## 83. 代码节点的 JavaScript 运行时（`security/code_run_js.rs`，Q-265 甲，方案 C 支1b）

代码节点（图形版 `CMD.CODE_NODE_RUN` 与宿主任务引擎的 code 节点）的 JavaScript 由宿主用随包 node 跑内嵌 worker（`code_run_js_worker.mjs`），协议、进程树与超时同 Python（§8 `CODE_RUN_*`）。语言白名单：代码节点 `LANGUAGES_CODE_NODE`（python、javascript），网关 `/secure/code/run` `LANGUAGES_GATEWAY`（只有 python）。码定义在 `src-tauri/src/security/code_run.rs`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `CODE_RUN_RUNTIME_MISSING` | 否（重装或修复安装） | `code_node_run` 与宿主任务引擎 code 节点（javascript） | 找不到随包 node（`runtime_bin::node_exe`）；开发构建再试源码树 `src-tauri/resources` 下预装的那份。不回落系统 node，免得片段行为随用户机器上的 node 版本变。`message` 列出试过的路径。处理：重装 StablEdge 或补齐运行时资源。 |

## 84. 宿主改图（`task_graph`，终端任务档，方案 C 支2a）

终端任务档（`/mode task`）没有画布：sidecar 发的 `task_graph_op` 帧由终端桥接下（`tui_bridge/turn_task_graph.rs`），宿主改图模块 `src-tauri/src/task_graph/` 按图形版 `chat/chatTaskGraphOps.ts` + `builder/graphOpApplier.ts` 的规则执行。码定义在 `task_graph/codes.rs`，出现在三处：

- **回给 sidecar 的结果**：只带 `message`（同图形版，失败文字原样交给模型），不带码；
- **终端推送** `task.graph_changed` 的 `params.code` / `params.error`（客户端逐行显示，见 `docs/桥协议.md`）；
- **终端桥应答**：`task.draft.get` / `task.draft.save` 失败时的 `code`。

文字与图形版一致：改图校验沿用前端 applier 的中文原文（给模型看，前端同样不翻译），存盘、任务不存在等走 `tasks:chatDraft.*` / `tasks:builder.*` 键，按宿主界面语言渲染。都只在宿主上用，不进 `src/platform/errorCodes.ts`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TASK_GRAPH_OP_INVALID` | 否（改参数） | 改图 applier、`persist::save_draft`、草稿转任务定义（`convert.rs`） | 参数不合法：未知配置字段、`subgraph` 形状不对（缺 start / end、含禁用节点）、调度档不对、存盘时元信息校验不过（缺名称、无人值守校验不过）。前端旧拼写 `TASK_GRAPH_INVALID` 在这里一律按本码。 |
| `TASK_GRAPH_OP_UNKNOWN` | 否 | 操作分派（`ops.rs`）、applier | 不认识的操作名或节点类型；宿主上下文还没装好时 worker 也用本码回失败（`message` 为原因）。 |
| `TASK_GRAPH_OP_CONFLICT` | 否（先 `task_open` 重开） | `persist::save_draft` | 任务中心里的版本比草稿上次保存时新（图形版或别的对话改过），拒绝覆盖；文字 `tasks:chatDraft.conflict`。 |
| `TASK_GRAPH_OP_NODE_NOT_FOUND` | 否 | applier；`task_open`；`graph_run_result`；`task.draft.get` / `save` 指定的任务不在这条对话 | 节点、连线、任务或运行结果不存在（`tasks:chatDraft.taskNotFound`、`tasks:chatDraft.noRunResult`）。 |
| `TASK_GRAPH_OP_PORT_INCOMPATIBLE` | 否 | applier（`graph_connect`） | 端口不存在或数据类型不兼容。 |
| `TASK_GRAPH_OP_CYCLE` | 否 | applier（`graph_connect`） | 连线会成环（首期只支持无环图）。 |
| `TASK_GRAPH_OP_INVARIANT` | 否 | applier | 结构不变式：start / end 不可删、唯一节点只能有一个。 |

沿用的码（不另登记）：

- 试运行（`graph_run_task`）的失败沿用 §82 `TASK_ENGINE_*` 与任务存储的原码，不换码；运行记录的 `summary` 是带键文案（`hostRun.*` / `engine.*`），宿主先按键翻译再回给模型、推给终端。
- `task.draft.save` 时这条对话正在跑一轮：`TUI_BRIDGE_TURN_BUSY`（同 `turn.send`）；宿主还没就绪：`TUI_BRIDGE_NOT_READY`；未登录、对话 id 不合法沿用桥的通用码。

## 85. 纯终端数据找回与重置当前账号（方案 C 支5b）

终端版桥的 `data_recovery.scan` / `.inspect` / `.approve` / `.apply`（能力 `data.recovery`，两种宿主都接）与 `account.reset_data.preview` / `.run`（能力 `account.reset_data`，只有纯终端宿主接）。常量 `src-tauri/src/tui_bridge/protocol_account_data.rs`，分派 `tui_bridge/data_recovery.rs`、`tui_bridge/reset_data.rs`。业务走图形版同一份主体：找回 `commands/data_recovery/`（入口收 `&HostContext`，图形版命令薄壳在 `commands/data_recovery_commands.rs`），重置 `commands/storage_reset_core/`（图形版薄壳 `commands/storage_reset.rs`，内嵌浏览器视图由 `EmbeddedViewCloser` 注入，纯终端传 `NoEmbeddedViews`）。客户端常量 `tui/src/protocol/account_data.rs`，面板 `tui/src/account_data/`（`/recover`、`/reset-data`）。只在终端桥上用，不进 `src/platform/errorCodes.ts`。

**没有新错误码**，全部复用（不另登记）：

- `DATA_RECOVERY_*`（§6）：四个 `data_recovery.*` 方法原样回 core 的 code 与 `message`。`DATA_RECOVERY_PLAN_STALE`：客户端回到「选范围」重新 inspect；`DATA_RECOVERY_SESSION_FAILED`（收尾失败，可重试）：客户端留在计划页，用户再确认一次即带同一 `id` / `plan_hash` 续跑 `data_recovery.apply`。
- `STORAGE_RESET_*`（§5）：`account.reset_data.*` 原样回 core 的 code。`STORAGE_RESET_PLAN_STALE`：客户端自动重新 `account.reset_data.preview`，说明留在面板上，用户看过新计划再确认。`STORAGE_RESET_CONFIRM_REJECTED`：桥先比对用户输入的 `confirm_phrase`（去掉首尾空白）与预览给的确认短语（当前账号名；取不到账号名时是固定短语），不一致时回本码，`message_key` 为 `tui:bridge.resetData.phraseMismatch`，宿主什么都没做；一致时桥再把固定短语交给 core，core 照旧比对短语、核对计划哈希。`STORAGE_RESET_PARTIAL` 等执行期错误照搬 core。重置成功后宿主停在维护状态，客户端提示用户重启宿主。
- `data_recovery.apply`、`account.reset_data.run` 没带 `confirm: true`：回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（分派前核对），宿主什么都没做，客户端确认后带 `confirm: true` 再调一次。
- 图形版宿主收到 `account.reset_data.*`：回 `TUI_BRIDGE_UNSUPPORTED`，`message_key` 为 `tui:bridge.resetData.guiUnsupported`（在图形版设置页里重置）。
- 宿主上下文还没就绪、或账号正在切换签不出作用域令牌：`TUI_BRIDGE_NOT_READY`。
- 缺参数（`id`、`plan_hash`、`confirm_phrase`）、`options` 形状不对（不是 `{conversations, skills, tasks, comprehensive?}`）：沿用 `TUI_BRIDGE_BAD_REQUEST`。

## 86. 本月额度与网页端充值页（BILLING_*，支5a N6）

宿主核心 `src-tauri/src/billing_client`（常量在 `billing_client/codes.rs` 的 `wire`）的码。终端桥 `account.entitlement` / `account.recharge_url`（`tui_bridge/account_billing.rs`，线上常量在 `tui_bridge/protocol_services.rs`）原样转出，错误对象带 `message_key`（`tui:bridge.billing.*`），客户端按自己的语言渲染；单测核对两边字面值一致。不进 `src/platform/errorCodes.ts`。本月额度用企业 token 现查 UB `GET /desktop-entitlement`；充值页用 user-first token 现查 `GET /payment?owner_type=user&view=recharge_config` 的 `web_recharge_url`（UB 0.4.6 起下发）。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `BILLING_FORBIDDEN` | 否 | `account.entitlement` | 服务端拒绝（HTTP 403）：没有这家企业的桌面权益，或企业上下文不可用（UB 4821）。文案 `tui:bridge.billing.forbidden`。处理：把 `message` 给用户看，请管理员开通。 |
| `BILLING_UNAVAILABLE` | 是 | 两个方法 | 服务端暂不可用（5xx、UB 4822 模型访问策略不可用）、连不上，或宿主状态还没就绪；错误对象另带 `retryable: true`。文案 `tui:bridge.billing.unavailable`。处理：提示稍后再试，可以原样再调。 |
| `BILLING_ENTERPRISE_CONTEXT_REQUIRED` | 否 | `account.entitlement` | 当前是个人上下文，这个接口要企业上下文（HTTP 401 带标签 `ENTERPRISE_CONTEXT_REQUIRED`，UB 4820）。**不续期、不登出**。UB 还没下发这个标签时，过渡兜底按 `message`（或字符串形态的 `detail`）原文 `enterprise context required` 认（不分大小写，只比对不展示；UB 下发标签后删掉兜底）。文案 `tui:bridge.billing.enterpriseContextRequired`。处理：提示个人账号没有企业额度，不当成登录失效。 |
| `BILLING_AUTH_REQUIRED` | 否 | 两个方法 | 登录已失效：没有登录会话、会话被撤销（含他处改密），或 401 后续期一次仍被拒。文案 `tui:bridge.billing.authRequired`。处理：提示重新登录；登录态以 `auth_changed` 为准。 |
| `BILLING_RECHARGE_URL_UNCONFIGURED` | 否 | `account.recharge_url` | 充值配置里没有 `web_recharge_url`，或它不是 https。宿主不改写、不拼参数、不拿别的地址兜底（Q-275）。文案 `tui:bridge.billing.rechargeUrlUnconfigured`。处理：提示到网页端自行充值，不自己拼地址。 |
| `BILLING_FAILED` | 否 | 两个方法 | 其他失败（应答形状不对、未知业务码）。文案 `tui:bridge.billing.failed`。处理：把 `message` 给用户看。 |

## 87. 邀请码加入企业（AUTH_JOIN_*，支5a S5 / 支5c）

宿主核心 `src-tauri/src/credentials/userbackend_invite.rs`（`codes`）的码：查邀请 `GET /invite/{code}`（不要鉴权）、加入 `POST /invite/{code}/login-join`（user-first token）。两个入口回同一组码：终端桥 `auth.invite.lookup` / `auth.join_with_code`（`tui_bridge/account_join.rs`，错误对象带 `message_key` `tui:bridge.join.*`），图形版登录页「输入邀请码」的 `credential_invite_op`（`commands/invite_join.rs`，经 `SerializableError` 返回，`message` 就是码本身，前端按码取 `auth:inviteJoin.error.*`）。都不转述服务端原话（可能带受邀人信息）。UB 4105（已是成员）、4904（已有待审批的申请）不算失败，分别当成 `already_member`、`pending_approval`。不进 `src/platform/errorCodes.ts`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `AUTH_JOIN_INVITE_INVALID` | 否 | 查邀请、加入 | 邀请码不存在（UB 4803 / HTTP 404）、已撤销（4805）、已用完（4813），或输入里取不出码（空串、链接里没有 `invite_code` / `token`）。处理：停在输入框，让用户核对后重输（终端版同时作废已查到的邀请预览）。 |
| `AUTH_JOIN_INVITE_UNAVAILABLE` | 否 | 查邀请、加入 | 邀请已过期，或企业暂不接受加入（UB 4806）。处理：请管理员重新邀请。 |
| `AUTH_JOIN_SEATS_EXCEEDED` | 否 | 加入 | 企业席位已满（UB 4804，只在加入接口上这样认；UB 0.4.6 修正 4804 / 4105 的先后）。处理：请管理员扩容后再试。 |
| `AUTH_JOIN_AUTH_REQUIRED` | 否 | 加入 | 服务端不认令牌（UB 4807 / HTTP 401），或图形版请求没带令牌；终端桥已以个人身份登录时加入（`auth.join_company.signed_in`），向凭据 broker 取不到 user-first 令牌也回它。终端桥这时丢掉挂起的登录，客户端回登录页；图形版入口清掉内存里的令牌，提示重新登录。 |
| `AUTH_JOIN_ACCOUNT_INACTIVE` | 否 | 查邀请、加入 | 账号未激活，不能用邀请码加入（UB 4815，或 `data.error` 为 `INVITE_ACCOUNT_INACTIVE`；UB 0.4.6 起上线）。处理：先到网页端激活账号。 |
| `AUTH_JOIN_NETWORK` | 是 | 查邀请、加入 | 连不上服务器（请求没走到服务端）。终端桥错误对象另带 `retryable: true`，图形版 `SerializableError.retryable` 为 `true`。处理：提示稍后再试，可以原样再提交。 |
| `AUTH_JOIN_FAILED` | 否 | 查邀请、加入 | 其他失败（服务端出错、未知业务码、成功应答里既没 `joined` 也没 `approval_submitted`）。处理：把提示给用户看。 |

复用的码（不另登记）：

- 终端桥上没有挂起的登录（不是 `auth.login` 回了 `TUI_BRIDGE_NO_COMPANY` 的连接，或挂起的登录已被丢掉）：`TUI_BRIDGE_NO_PENDING_LOGIN`，客户端回登录页。
- 图形版 `credential_invite_op` 的 `baseUrl` 不是已登记的 UB 源站：`CREDENTIAL_ORIGIN_NOT_REGISTERED`（§43），不发请求。

## 88. 终端版办公室与团队（`team.*` 与办公室 `turn.send`，TUI 桥，支3）

终端桥方法 `team.offices.*`、`team.office.get`、`team.lead_message`、`team.policy`（能力 `mode.team`）与 `team.teams.*`、`team.roles.*`、`team.role_memory.*`、`team.role_experience.*`、`team.role_knowledge.*`、`team.tasks.list`、`team.workspace_changes.list`（能力 `team.manage`），以及发到办公室对话的 `turn.send`（宿主 `src-tauri/src/tui_bridge/team/`、`mode.rs`，常量在 `tui_bridge/protocol_team.rs`；客户端 `tui/src/protocol/team.rs`、`tui/src/team/`）。业务主体与图形版 `team_*` 命令共用 `src-tauri/src/team_core/`，团队领域的错误照搬原码。只在终端桥上用，不进 `src/platform/errorCodes.ts`。错误对象带 `message_key`（`tui:bridge.team.*`），客户端按自己的语言渲染。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_TEAM_NOT_OFFICE` | 否 | `turn.send`（带了 `team` 参数或 `mode: "team"`）、`team.office.get` 及其余带 `thread_id` 的办公室方法 | 这条对话没有绑定办公室（不是办公室对话，或办公室已在别处删除）。文案 `tui:bridge.team.notOffice`。处理：提示用户这不是办公室，用 `/office` 进办公室再发；不要原样重试。客户端在办公室里收到 `team_changed` 后重读办公室拿到本码时，退出办公室并提示。 |
| `TUI_BRIDGE_TEAM_MODE_CONFLICT` | 否（去掉 `mode` 再发） | 发到办公室对话的 `turn.send` | 办公室对话里显式要求了团队以外的模式（`chat` / `plan` / `agent_lite` / `agent_complex`）。不带 `mode` 或带 `team` 都按团队模式。文案 `tui:bridge.team.modeConflict`。客户端在办公室里本来就不让换模式（`tui:team.office.modeConflict`），正常用不到。 |

复用的码（不另登记）：

- 删除没带 `confirm: true`（`team.offices.delete`、`team.teams.delete`、`team.roles.delete`、`team.role_memory.delete`、`team.role_experience.delete`、`team.role_knowledge.delete`）：回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（§74），`message_key` 为 `tui:bridge.team.deleteConfirm`（带 `name`）；办公室另带 `office`（形状见 `protocol_team.rs` 文件头），其余带 `target: {kind, id, name}` 供确认卡显示。宿主什么都没做，客户端确认后带 `confirm: true` 再调一次。要删的对象已经不在时照搬 `TEAM_NOT_FOUND` / `TEAM_ROLE_NOT_FOUND` / `TEAM_ROLE_MEMORY_NOT_FOUND` / `TEAM_EXPERIENCE_NOT_FOUND` / `TEAM_KNOWLEDGE_NOT_FOUND`，`message_key` 为 `tui:bridge.team.targetNotFound`（带 `id`）。
- 团队领域的错误照搬 `TEAM_*`（`src-tauri/src/team/codes.rs`）：办公室这一轮还在跑时删除或换项目回 `TEAM_CONVERSATION_BUSY`；团队还有办公室在用时删团队回 `TEAM_HAS_CONVERSATIONS`；`@` 到的成员不在团队里回 `TEAM_MEMBER_NOT_FOUND`（同步预校验，不建对话、不写库）；中途发言为空或超长回 `TEAM_INVALID_INPUT`；项目不在回 `TEAM_WORKSPACE_NOT_FOUND`。
- 宿主状态还没装好（启动早期）：`TUI_BRIDGE_NOT_READY`。参数缺失或类型不对：`TUI_BRIDGE_BAD_REQUEST`。

## 89. 终端版协作、任务与问题表（支 7，TUI 桥）

89.1 是支 7a 的转发卡与同事协作新码；89.2 是支 7b 的透传表（不新增码）。

### 89.1 终端转发卡与同事协作（`TUI_BRIDGE_CONFIRM_SHARE_*` / `TUI_BRIDGE_COLLAB_*`，支7a）

纯终端宿主替前端执行转发卡（`share_confirm`，能力 `question.confirm.share`，走 §77 的 `question.confirm.prepare` / `question.confirm`），并提供同事目录（`collab.colleagues.search`、`collab.share.summary`，能力 `collab.colleagues`）、同事消息与同事任务（`collab.share.*`、`collab.colleague_task.*`、推送 `collab_inbox_changed`，能力 `collab.inbox`）。常量：转发卡的三个码在 `src-tauri/src/tui_bridge/protocol_confirm.rs`，协作的三个码在 `src-tauri/src/tui_bridge/protocol_collab.rs`；执行在 `src-tauri/src/confirm_cards/share*.rs`，分派在 `src-tauri/src/tui_bridge/manage/collab/`；客户端常量 `tui/src/protocol/confirm.rs`、`tui/src/inbox/wire.rs`。都只在终端桥上用，不进 `src/platform/errorCodes.ts`。错误对象带 `message_key`（`tui:bridge.collab.*`），客户端按自己的语言渲染。

转发卡遇到下表任何一个码时**宿主都没有作答**，卡回到可确认（或只能取消），不按 §77 收卡。宿主不自动重试被限流的请求。

| code | 可重试 | 附带字段 | 说明与终端的处理 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_CONFIRM_SHARE_TOO_LARGE` | 改后可重试 | `bytes`、`max_bytes` | 脱敏后的正文超过上限（64KB）。提示缩小范围、少选几段或改用摘要后再发；`message_key` 为 `tui:bridge.collab.tooLarge`。 |
| `TUI_BRIDGE_CONFIRM_SHARE_SOURCE_MISSING` | 否 | `thread_id` | 题面指向的对话或那一轮读不到（对话被删、还没落盘）。只能取消，取消作答 `share_cancelled`；`message_key` 为 `tui:bridge.collab.sourceMissing`。 |
| `TUI_BRIDGE_CONFIRM_SHARE_SEND_FAILED` | 看 `retryable` | `detail`（服务层码）、`retryable` | UB 拒收或网络失败。卡回到可确认；重试用同一个幂等键，不会重复发；`message_key` 为 `tui:bridge.collab.sendFailed`。 |
| `TUI_BRIDGE_COLLAB_NOT_ENTERPRISE` | 否 | — | 当前不是企业账号，或企业上下文不全（UB 回 401 `ENTERPRISE_CONTEXT_REQUIRED`）。提示先切换到企业；**不是登录失效**，不要让用户重新登录。终端 `/inbox` 只提示、不开面板，转发卡显示不可用。 |
| `TUI_BRIDGE_COLLAB_REAL_NAME_REQUIRED` | 否 | — | 本人还没完成实名（UB 403 / 4501）。提示先在图形版或网页完成实名；不是登录失效。 |
| `TUI_BRIDGE_COLLAB_RATE_LIMITED` | 稍后可重试 | — | 被 UB 限流（429；同事目录每人 60 秒 60 次，新建转发每分钟 20 次，回复每分钟 60 次）。提示稍后再试，客户端不自动重发；同事搜索只在按 Enter 时发、两次至少隔 800ms。 |

透传、不另起码：§77 全部码；`TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（撤回、收回、取消没带 `confirm: true`）、`TUI_BRIDGE_NOT_READY`（签不出作用域令牌）、`TUI_BRIDGE_BAD_REQUEST`、`TUI_BRIDGE_UNKNOWN_METHOD`；`collab::share::error` 的码（`SHARE_CLIENT_UNAVAILABLE`、`SHARE_REQUEST_INVALID`、UB 码名、`SHARE_CONTRACT_INVALID`）；`ISSUE_*`（`issues/codes.rs`）。

对齐稿原列 4 个码，实现多了 `REAL_NAME_REQUIRED` 与 `RATE_LIMITED`：实名缺失和限流都不能报成登录失效，也不能和「不是企业账号」混成一句。

### 89.2 任务、问题表与派发白名单（`issues.*` / `questions.*` / `dispatch_allowlist.*`，支 7b）

桥方法在 `src-tauri/src/tui_bridge/manage/issues/`，线上常量在 `tui_bridge/protocol_issues.rs`，客户端常量在 `tui/src/protocol/issues.rs`，面板是 `tui/src/issues_panel/`、`questions_panel/`、`allowlist_panel.rs`。能力串为 `issues.manage`、`questions.manage`、`dispatch.allowlist`。本族只新增一个码 `TUI_BRIDGE_ESCALATION_APPROVE_HOST_ONLY`（见表末）。每个方法都调 `commands::*_core`（图形版命令也调它），服务层的错误经 `manage::host_error` 原样透传，code 和 message 都不变，登记在各自原来的章节。

| code（族） | 原登记处 / 常量 | 哪些方法会回 | 终端处理 |
| --- | --- | --- | --- |
| `ISSUE_*`（`ISSUE_NOT_FOUND`、`ISSUE_STATE`、`ISSUE_INVALID_INPUT`、`ISSUE_TEXT_TOO_LONG`、`ISSUE_STOPPED`、`ISSUE_TODO_DELETE_BLOCKED`、`ISSUE_SYNC_READ_ONLY`、`ISSUE_WRITEBACK_*`、`ISSUE_COLLEAGUE_*`、`ISSUE_STORE_FAILED` 等） | `src-tauri/src/issues/codes.rs` | `issues.*`、`issues.writeback.*`、`issues.exec_cap.*`、`issues.dispatch_records` | 面板顶部显示宿主的 `message`，并重拉列表或详情，让状态回到最新。不自动重试。 |
| `QUESTION_STATE_CONFLICT` | `src-tauri/src/thread_question/codes.rs`（§15） | `questions.answer`、`questions.void` | `base_revision` 对不上，或问题已送达、已作废。终端先重拉问题表，再提示 `tui:questions.conflict`，用户按最新内容重答。 |
| `QUESTION_BATCH_INVALID` | 同上 | `questions.answer_batch` | 整批拒绝，一条没写。终端面板目前只逐条作答，不调批量接口。 |
| 其余 `QUESTION_*`（`QUESTION_NOT_FOUND`、`QUESTION_BODY_INVALID`、`QUESTION_READ_ONLY`、`QUESTION_STORE_FAILED`） | 同上 | `questions.*` | 显示 `message` 并重拉。`QUESTION_READ_ONLY` 是对话卡片的只读镜像，只能回对话里处理。 |
| `DISPATCH_ALLOWLIST_EXPIRES_INVALID` / `DISPATCH_ALLOWLIST_SELF` / `DISPATCH_ALLOWLIST_NOT_MEMBER` / `DISPATCH_ALLOWLIST_FULL` | `src-tauri/src/sync/dispatch_prefs.rs::codes`，与 UB 业务码 5643–5646 一一对应 | `dispatch_allowlist.set` / `.remove` | 显示 `message`，并回读名单（`dispatch_allowlist.list`）。名单满时先移出别人再加。联网失败时沿用同步层的原码。 |
| `SCOPE_STALE` / `SCOPE_WRITE_FROZEN` | `src-tauri/src/commands/scope_guard.rs`（§4） | 所有写方法 | 账号在写的过程中切走了，或写入被冻结。显示 `message`；切完账号后重开面板。 |
| `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED` | §74（`protocol::manage::codes`） | `issues.stop`、`issues.delete`、`issues.exec_cap.release`、`questions.void`、`dispatch_allowlist.set` / `.remove`；同事任务菜单的收回、取消调支 7a 的 `collab.colleague_task.action`，也带 `confirm: true` | 破坏性操作没带 `confirm: true`，宿主什么都没做。终端先在本地确认（Y/N），确认后才带 `confirm: true` 发出，所以正常不会碰到。 |
| `TUI_BRIDGE_ESCALATION_APPROVE_HOST_ONLY`（本族新增） | `tui_bridge/protocol_issues.rs::codes`，`message_key` 为 `tui:bridge.escalationApproveHostOnly` | `issues.escalation.decide` 带 `approve: true` | Q196：批准越档（补签授权或一次性放行）只能在图形版由本人点；回环口令本机进程都读得到，不算本人亲手操作，所以桥只能驳回。宿主什么都没做，不要重试；终端面板本来就不给批准操作，正常不会碰到。不进 `src/platform/errorCodes.ts`。 |
| `TUI_BRIDGE_NOT_READY` | §74 | 所有写方法 | 签不出作用域令牌（账号正在切换）。稍后重试。 |
| `TUI_BRIDGE_BAD_REQUEST` | §74 | 全部 | 缺参数或参数类型不对，错误对象带参数名（`tui:bridge.manage.badParam`）。 |
| `TUI_BRIDGE_UNKNOWN_METHOD` | §74 | 全部 | 老宿主没有这个方法。终端按 `hello.host.capabilities` 隐藏命令，正常不会碰到。 |

## 90. 终端改设置（`settings.<section>.set`，TUI 桥，方案 C N7–N12）

终端桥的设置写入（宿主 `src-tauri/src/tui_bridge/settings_write/<section>.rs`，第二阶段起逐个 section 接上；线上常量在 `tui_bridge/protocol_settings_write.rs`：`codes`、`events`、`sections`）。写入主体在 `src-tauri/src/settings_core/`，图形版命令与终端桥调同一个函数；`settings_core` 只给结构化错误（`UserConfigPatchError::{OutOfRange, Invalid, Storage}`），由两端各自映射：图形版 `storage_user_config_save`（映射在 `commands/storage/admin/config_wire.rs`）仍回 `STORAGE_OP_FAILED` 与改造前的中文原文，下表的码只在终端桥上用，不进 `src/platform/errorCodes.ts`。错误对象带 `message_key`（`tui:bridge.settings.*`），客户端按自己的语言渲染。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_SETTINGS_OUT_OF_RANGE` | 否（改值） | `settings.*.set` | 数值越界（`OutOfRange`）：错误对象带 `field`、`min`、`max`（闭区间）。保留天数 1–365（只在值变了时查）、AI 运行预算 512 MiB–1 TiB、插件 Blob 单文件 1 MiB–256 MiB / 总量 64 MiB–8 GiB。`message_key` 为 `tui:bridge.settings.outOfRange`（带 `field`、`min`、`max`）。处理：把 `message` 给用户看，按区间改值再提交。 |
| `TUI_BRIDGE_SETTINGS_INVALID` | 否（改值） | `settings.*.set` | 类型、格式或语义不对（`Invalid`）：带 `field`，原因在 `detail`。来源：提示词补充校验（版本、超长、启用却为空、管线 / 槽位重复）、Blob 总量小于单文件、知识库指向旧共享目录，以及第二阶段接入的 sidecar 422、`validate_prefs`、`SandboxGcPolicy::validate`。`message_key` 为 `tui:bridge.settings.invalid`（带 `field`）。处理：把 `message` 给用户看，改完再提交。 |
| `TUI_BRIDGE_SETTINGS_WRITE_FAILED` | 是（检查磁盘后） | `settings.*.set` | 落盘失败（`Storage`，`step` 为 `bootstrap_knowledge_base` / `ensure_directories` / `save`）：内存配置、fs_guard 与写后通知都没动。`message_key` 为 `tui:bridge.settings.writeFailed`。处理：提示保存失败，检查磁盘空间与权限后再试。 |
| `TUI_BRIDGE_SETTINGS_STALE` | 否（刷新后重改） | `settings.*.set`（带 `base`） | 请求带了 `base`，但宿主当前值和 `base` 不同（另一端刚改过）：什么都没写，错误对象带当前值。处理：用当前值刷新面板，让用户在新值上重改。 |
| `TUI_BRIDGE_SETTINGS_PARTIAL` | 否（只重试失败项） | `settings.safety.set` | 一次写入跨了多个存储，按固定顺序写到一半失败：带 `applied: [字段]` 与 `failed: {field, code}`。处理：重读面板显示实际状态，只重试 `failed` 那一项。 |
| `TUI_BRIDGE_SETTINGS_HOST_ONLY` | 否 | `settings.runtime.set` 等经通用设置的写入 | 想经通用设置写宿主独占的字段（执行确认开关必须走 `confirmation_enabled`）。处理：改用专用字段；客户端按协议发不会遇到。 |
| `TUI_BRIDGE_SANDBOX_NETWORK_UNSUPPORTED` | 否 | `sandbox_network.*` | 这个平台没有沙箱网络助手（`sandbox_network.status` 的 `supported` 为假）。处理：把 `message` 给用户看，不提供安装、修复、移除。 |

复用的码（不另登记）：

- `TUI_BRIDGE_SETTINGS_UNAVAILABLE`（§81）：宿主状态没装好或 sidecar 没就绪，读不到当前值。
- `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（§74）：放宽访问范围、删除、改沙箱配置等需要二次确认的写入，确认后带 `confirm: true` 再调一次。
- `TUI_BRIDGE_NOT_READY`：账号切换中（`account_scope_write_lock` 写锁被占或 scope 已过期），什么都没写。
- 各存储自己的码照搬：`MEMORY_*`、`PROJECT_RULES_*`、`THREAD_ACCESS_SCOPE_*`、`WEB_RESEARCH_PREFS_FAILED`、`SANDBOX_NETWORK_SETUP_FAILED`；模型分配沿用 sidecar 信封里的 code。

写后通知：每次写入成功后 `settings_core::notify::changed` 发事件 `settings_changed`（`{section, fields, initiator}`，只有字段名不带值；`initiator` 为 `desktop` / `terminal`），图形版窗口（`HostContext::emit`）与所有终端（桥广播）各一份，发不出去只记 warn、不影响已落盘的写入；什么都没变就不发。`UserConfig` 的写入按变化的字段分到 `safety`（访问范围、终端日志读取）、`prompt_supplement`（提示词补充）、`storage`（其余字段，含只有图形版能改的知识库路径、插件开关与 Blob 配额）。

## 91. 终端版项目管理、已归档对话、全局搜索与 SSH 主机（tui_bridge projects，方案 C 支 9a）

桥方法 `threads.search`、`threads.archived.list` / `threads.archive` / `threads.purge`、`workspaces.rename` / `pin` / `archive` / `delete` / `order` / `convert*` / `composite.create` / `members.*` / `relocate*` / `register_remote`、`remote.hosts.*` / `remote.dir.list`（宿主 `src-tauri/src/tui_bridge/projects*.rs`，线上常量在 `protocol_projects.rs`；客户端 `tui/src/projects/`、常量 `tui/src/protocol/projects.rs`），能力串 `threads.search`、`threads.archive`、`workspaces.manage`、`workspaces.relocate`、`remote.hosts`，宿主在 `hello.host.capabilities` 里列出才有。业务走图形版同一份主体（`thread_search_core`、`thread_archive_core`、`workspace_core::*`、`workspace_host`、`remote_core`），服务层的错误照搬原 code（`WORKSPACE_*`、`ARCHIVE_*`、`THREAD_NOT_ARCHIVED`、`SSH_*`、`SFTP_*`），错误对象另带服务层的 `details`。只在终端桥上用，不进 `src/platform/errorCodes.ts`；错误对象带 `message_key`（`tui:bridge.projects.*`），客户端按自己的语言渲染。

| code | tier | 通道 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_CONFIRM_TEXT_MISMATCH` | warn | 终端版桥应答（`threads.purge`、`workspaces.delete`） | 带了 `confirm: true`，但 `confirm_text`（去掉首尾空白后）和确认卡要求照抄的文字不一致；什么都没删。`message_key` 为 `tui:bridge.projects.confirmTextMismatch`（带 `expected`）。处理：提示用户照确认卡上的文字原样输入后再试。 |
| `TUI_BRIDGE_WORKSPACE_IN_USE` | warn | 终端版桥应答（`workspaces.delete`） | 要删的项目就是参数 `current_workspace_uuid`（终端当前所在的项目）；先于确认判定，什么都没删。`message_key` 为 `tui:bridge.projects.workspaceInUse`。处理：提示用户先切到别的项目的对话（`/new`、`/use`）再删。 |
| `TUI_BRIDGE_SEARCH_QUERY_EMPTY` | info | 终端版桥应答（`threads.search`） | `q` 去掉首尾空白后为空。`message_key` 为 `tui:bridge.projects.searchQueryEmpty`。处理：提示用户输入要搜的词。图形版同一主体遇空词回空列表，桥上先拦成本码。 |
| `TUI_BRIDGE_REMOTE_FINGERPRINT_STALE` | warn | 终端版桥应答（`remote.hosts.trust`） | 宿主信任前重新测了一次：仍是首次连接，但主机现在报的指纹和请求里的 `fingerprint`（用户核对过的）不一致；什么都没写。错误对象带新的 `fingerprint`、`key_type`。`message_key` 为 `tui:bridge.projects.fingerprintStale`。处理：把新指纹给用户核对，确认后用新指纹重新 `remote.hosts.trust`。已信任过的指纹变了不走本码，照搬服务层的 `SSH_HOST_KEY_MISMATCH`（带 `fingerprint`、`key_type`），一律不替换。 |

复用的码（不另登记）：

- 两步确认：`threads.purge`、`workspaces.delete`、`workspaces.convert`、`workspaces.relocate`、`remote.hosts.delete` 没带 `confirm: true` 时回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，`message_key` 分别为 `tui:bridge.projects.purgeConfirm`（带 `title`）、`deleteConfirm`（带 `name`、`count`）、`convertConfirm`（带 `name`、`count`）、`relocateConfirm`（带 `path`）、`hostDeleteConfirm`（带 `name`）；错误对象带概要（`thread` / `workspace` / `convert` / `plan` / `host`），彻底删除对话和删项目另带 `confirm_text`。宿主什么都没做。
- 远端控制补齐（能力 `channel.control`，§78 同族）：`channel.master.set` 关掉、`channel.account.update` 升到 `full` 权限档没带 `confirm: true` 时同样回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（`message_key` 为 `tui:bridge.manage.confirmRequired`，错误对象分别带 `enabled_accounts`、`permission`）；凭据形状不对照搬 `CHANNEL_SECRET_INVALID`。
- 参数缺失或不合法：沿用 `TUI_BRIDGE_BAD_REQUEST`；对话、项目不存在照搬服务层的码。

### 91.2 存储与版本说明（`storage.*` / `changelog.*`，TUI 桥 + 图形版设置 › 存储，方案 C 支 9b N13–N15 / N21 / M17）

（§91 的总标题与 91.1 由支 9a 登记；本小节只管存储与更新说明。）

业务主体都不门控，图形版命令与终端桥调同一份：`commands::storage::admin_core`（概览、位置、迁移）、`commands::file_manager::agent_output_core`（过期产出清理）、`git_worktree::sandbox`（无主影子仓库）、`settings_core::user_config::apply_patch`（保留天数与 AI 运行预算）、`commands::changelog_core`（更新说明）。桥线上常量在 `src-tauri/src/tui_bridge/protocol_storage.rs`。

**迁移细分码**（宿主 `commands::storage::admin_core::codes`；图形版 `storage_migrate` 与终端 `storage.locations.migrate(.preview)` 同码；前端常量在 `src/platform/storageErrorCodes.ts`，经 `ERROR_CODE.*` 引用；终端错误对象另带 `message_key` = `tui:bridge.storage.migrate.*`）：

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `STORAGE_MIGRATE_KIND_UNSUPPORTED` | 否 | `storage_migrate`、`storage.locations.migrate.preview` | 迁移种类不是 `knowledge_base` / `plugin_data`。UI 入口不会构造；处理：显示通用失败。 |
| `STORAGE_MIGRATE_TARGET_NESTED` | 否（换目录） | 同上 | 新目录与当前目录互相嵌套（含经符号链接 / 目录联接 / `..` 解析后才嵌套，判定在 `storage/io.rs::is_nested_migration`），复制会自我递归。专用码只由嵌套拒绝产生（替代改造前借用的 `VALIDATION_FAILED`）。图形版文案 `settings:storage.migrate.aliasNested`。 |
| `STORAGE_MIGRATE_TARGET_NOT_EMPTY` | 否（换目录） | 同上 | 新目录已存在且不是空目录（定稿：目标必须为空或不存在，不做合并）。图形版文案 `settings:storage.migrate.targetNotEmpty`。 |
| `STORAGE_MIGRATE_VERIFY_FAILED` | 是（检查磁盘后） | `storage_migrate`、`storage.locations.migrate` | 复制完核对总大小，新目录比源目录小：本次复制到新目录的内容已撤掉，配置、旧目录都没动，插件数据迁移已把停掉的插件照单重启。图形版文案 `settings:storage.migrate.verifyFailed`。 |
| `STORAGE_MIGRATE_BUSY` | 是 | 同上 | 有对话正在运行（定稿 12：跑着对话时禁止迁移）：`details.runningThreadIds` 列出这些对话，什么都没做。预览不报此码，只在 `plan.running_thread_ids` 里列出。图形版文案 `settings:storage.migrate.busy`。 |
| `STORAGE_MIGRATE_IN_PROGRESS` | 是 | 同上 | 本进程里另一次迁移正在进行（图形版与终端共用一把锁）。图形版文案 `settings:storage.migrate.inProgress`。 |

迁移的可预期失败都走上表；复制、写配置等 I/O 失败仍是 `STORAGE_OP_FAILED`（`message` 里带 `<op>.<step>`）。**写配置之前**任何一步失败都撤掉本次复制的内容、重启插件、什么都不改；写配置之后旧目录没能收尾（知识库改名为 `<旧目录>.stabledge-bak-<YYYYmmdd-HHMMSS>` 失败、插件数据旧目录删除失败）**不报错**：返回成功，`MigrateResult.old_dir_left` 给出留在原处的目录，宿主 `warn`。成功结果另有 `backup_path`（知识库旧目录改名成的备份）与 `plugins_not_restarted`（插件数据迁移后没能重启的插件 id），两端都按字段提示，不再有自由文本 `message`。

**版本说明与桥自己的码：**

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `CHANGELOG_READ_FAILED` | 否 | 图形版 `app_changelog`、终端 `changelog.list` / `changelog.get` | 打包随附的更新说明目录解析不出来或读不了（宿主 `commands::changelog_core::codes`；前端常量 `ERROR_CODE.CHANGELOG_READ_FAILED`）。目录在但一条公告都没有不算错：列表为空。处理：显示读取失败，不重试。 |
| `TUI_BRIDGE_CHANGELOG_NOT_FOUND` | 否 | `changelog.get` | 要的版本没有公告，或打包里一条都没有；错误对象带 `version`（没给时为空串），`message_key` 为 `tui:bridge.storage.changelogNotFound`。处理：重新 `changelog.list`，让用户从列表里选。只在终端桥上用，不进 `src/platform/errorCodes.ts`。 |

复用的码（不另登记）：

- `TUI_BRIDGE_CONFIRM_TEXT_MISMATCH`（支 9a 登记，§91）：插件数据迁移、清过期产出、清无主影子仓库要照抄确认卡里的 `confirm_text`（旧目录名 / 截止日期 / 个数），不一致什么都不删。常量直接引用 9a 的 `protocol_projects.rs::codes::CONFIRM_TEXT_MISMATCH`；文案键 `tui:bridge.storage.confirmTextMismatch`。
- `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（§74）：不带 `confirm: true` 先回确认卡（迁移带 `plan`，清理带 `summary` 与 `confirm_text`）。
- `TUI_BRIDGE_MANAGE_STALE`（§74）：迁移预览过期（10 分钟）、找不到，或预览后数据位置已经变了。
- `TUI_BRIDGE_SETTINGS_OUT_OF_RANGE` / `_INVALID` / `_WRITE_FAILED`（§90）：`storage.budget.set` 改保留天数（1–365，校验在 `apply_patch` 里，图形版同一条）与 AI 运行预算。
- `STORAGE_OP_FAILED`、`AGENT_OUTPUT_*`、`SUBAGENT_*`：服务层原样透传。

**过期产出清理的出错语义（S9）**：先预览（`storage.cleanup.preview` 列出早于截止日期的日期目录，只数不删），执行时宿主当场重算清单、不接受客户端列表。单个日期目录删不掉（被占用、无权限）只跳过并计进 `CleanupResult.failed_dirs`，其余照删，已删的不可撤销，下次清理再试；删完同步产物索引失败才整体报 `AGENT_OUTPUT_*`。图形版设置 › 存储在 `failed_dirs > 0` 时提示跳过数（`settings:storage.cleanup.skipped`）。

## 92. 纯终端开发工作流与杂项（方案 C 支10）

### 92.1 git 与子代理分支（支10a）

终端版桥的 `git.*` 一族（常量 `src-tauri/src/tui_bridge/protocol_git.rs`，分派 `tui_bridge/git/`）与 `subagent.branch.*` / `subagent.integration.apply` / `subagent.report.save`（常量 `tui_bridge/protocol_subagent.rs`，分派 `tui_bridge/subagent_branches.rs`）。业务走图形版同一份主体（`commands/git_core/`、`commands/git_parallel_core.rs`、`commands/subagent_branches_core.rs`、`commands/subagent_report_core.rs`），图形版命令只剩薄壳。客户端常量 `tui/src/protocol/git.rs`，面板 `tui/src/git_panel/`（`/git`、`/branches`）。只在终端桥上用，不进 `src/platform/errorCodes.ts`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_GIT_ROOT_UNRESOLVED` | 否 | `git.roots` 及其余带 `root` 的 `git.*` 方法（含 `git.status` / `git.file_baseline`） | 按 `workspace`（缺省为当前项目，经 `WorkspaceRuntime::load_for`）算不出本机仓库根：全局模式没配项目主目录、SSH 项目。宿主什么都没做。`message_key` 为 `tui:bridge.gitRootUnresolved`。处理：提示用户到本地项目的对话里操作，不重试。根算得出、但给的 `root` 不在允许的根（工作区根加嵌套子仓库根）里时由 core 拒绝，照搬图形版同名命令的原码，不用本码。 |

复用的码（不另登记，终端版桥通道补充）：

- `GIT_OPS_*`（§10）：终端版桥原样回 core 的 code 与 `message`，客户端按 `tui:git.*` 自己的文案显示。`GIT_OPS_WORKSPACE_ACTIVE` 的错误对象另带 `units`（这个根下正在跑的 `WorkspaceActivityItem[]`，同 `git.activity`），客户端列给用户、确认后带 `confirmed: true` 重发；这是确认门禁，不是禁止。常量都在 `src-tauri/src/git_ops/codes.rs`（原图形版专用的 `codes_gui` 已并入，两版同值）。
- 破坏性 git 写操作（`git.stash.drop`、`git.push_url.remove`、`git.merge`、`git.merge.abort`、`git.worktree.close`、`git.worktree.unbind`）与 `subagent.branch.merge` / `subagent.branch.delete` / `subagent.integration.apply` 没带 `confirm: true`：回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，宿主什么都没做，客户端确认后带 `confirm: true` 再调一次。
- `SUBAGENT_REPORT_NO_PROJECT` / `SUBAGENT_REPORT_NOT_FOUND` / `SUBAGENT_REPORT_NAME_EXHAUSTED` / `SUBAGENT_REPORT_SAVE_FAILED`（见上方子代理报告一节）：`subagent.report.save` 原样回；常量在 `src-tauri/src/commands/subagent_report_core.rs`。
- 子代理分支 core 的错误（分支不存在、不是本对话的分支、合并冲突外的 git 失败）照搬 core 的原 code；合并 / 应用有冲突不算错误，应答 `status: "conflict"` 带冲突文件。
- 缺参数、`root` 不是绝对路径、`thread_id` 不合法：沿用 `TUI_BRIDGE_BAD_REQUEST`。写操作先核对账号作用域（git 写不持锁，子代理写经 `manage::write_guard`），不通过时照搬作用域门禁的原码。
- 支1b 接上的节点沿用图形版同一条执行路径的码：code 节点 `CODE_RUN_*`（§8 的 `CODE_RUN_INVALID` 一行与 §83）；http_request / remote 节点 `FLOW_HTTP_CLIENT_FAILED` / `FLOW_HTTP_REQUEST_FAILED` / `FLOW_HTTP_READ_FAILED`（与窗口里的 `flow_http_request` 共用 `commands/flow_http_core.rs`）；script 节点 `TASK_EXEC_FAILED`（与窗口里的 `task_node_exec_script` 共用 `commands/task_exec_core.rs`）。都写进节点 summary 的 `code`。

### 92.2 终端版桥：代码托管、CLI 目录安装与终端里能改的设置（方案 C 支10b）

桥方法 `forge.*`（`tui_bridge/protocol_forge.rs`，实现 `forge_platform.rs`，业务在两种宿主共用的 `commands/forge_platform_core.rs` / `forge_onboard_core.rs`）、`cli.catalog.*`（`protocol_cli_catalog.rs`，实现 `manage/cli_catalog.rs`）、`settings.default_shell.*`（`settings_shell.rs`，业务 `terminal/default_shell_core.rs`）与 `settings.autostart.*`（`settings_autostart.rs`，业务 `autostart/sides.rs`）新增的码。只在终端桥上用，不进 `src/platform/errorCodes.ts`；错误对象带 `message_key`（`tui:bridge.*`），客户端按自己的语言渲染。客户端常量在 `tui/src/protocol/forge.rs`、`cli_catalog.rs`、`shell_autostart.rs`，逐字照抄。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_FORGE_IMPORT_UNSUPPORTED` | 否 | `forge.onboard.cli_import` | 给的 `platform` 没有对应的命令行工具导入器（`forge.onboard.importers` 里没有）。文案 `tui:bridge.forgeImportUnsupported`（带 `platform`）。导入本身失败照搬 `FORGE_*` 原码，错误对象另带 `reason`（`not_installed` / `not_logged_in` / `tool_failed` / `token_expiring`）与 `display_name`，客户端按 `reason` 给一句可操作的提示，其余原样显示 `message`。 |
| `TUI_BRIDGE_CLI_CATALOG_PLAN_STALE` | 否（看过新计划再确认） | `cli.catalog.install` | 宿主重算的安装计划与请求里的 `plan_hash` 对不上（目录或环境在确认之后变了）；什么都不装。错误对象带新的 `plan` 与 `plan_hash`，客户端直接显示新的确认卡。文案 `tui:bridge.cliCatalogPlanStale`。 |
| `TUI_BRIDGE_SETTINGS_INVALID`（沿用 §90） | 否 | `settings.default_shell.set` | 参数类型不对或取值不在允许范围（`kind` 只认 `power_shell` / `cmd`；`command_lines` 必须是对象、值为字符串或 `null`）。错误对象带 `field`（`kind` / `command_lines`）；文案 `tui:bridge.settingsShellValueInvalid`（带 `name`、`allowed`）。校验规则与图形版「系统与插件 › 默认终端」一致。 |

复用的码（不另登记）：

- `settings.default_shell.set`：本平台默认终端不可改回 `TUI_BRIDGE_UNSUPPORTED`（`tui:bridge.settingsShellNotEditable`）；什么都没给回 `TUI_BRIDGE_BAD_REQUEST`（`tui:bridge.settingsShellNothing`）。
- `settings.autostart.get` / `.set`（N22，按 Q-270 用户已定：默认关）：只有纯终端宿主接，图形版宿主回 `TUI_BRIDGE_UNSUPPORTED`（`tui:bridge.settingsAutostartHostOnly`）；`enabled` 缺失或不是布尔回 `TUI_BRIDGE_BAD_REQUEST`；注册表读写失败与本平台不支持沿用 §开机启动的 `AUTOSTART_READ_FAILED` / `AUTOSTART_WRITE_FAILED` / `AUTOSTART_UNSUPPORTED`。和图形版那一项互斥不报错：打开一边时宿主自动关掉另一边，应答带 `other_disabled: true`。
- `forge.*` 其余错误照搬图形版同一函数的 `FORGE_*` 原码；破坏性操作（`forge.account.remove`、经明文 http 导入）没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（同 §74）。

## 93. 终端版授权、登录与保管箱（纯终端支6）

终端桥方法 `cli.login.recheck`（宿主 `src-tauri/src/tui_bridge/oauth_device.rs`，常量在 `tui_bridge/protocol.rs::codes`）与 `browser.credentials.*`、`agent_browser.*`（宿主 `src-tauri/src/tui_bridge/manage/browser.rs`，常量在 `tui_bridge/protocol_browser.rs::codes`；业务在 `commands/browser_credential_core.rs`、`commands/agent_browser_settings_core.rs`，图形版命令调同一批函数）新增的码。都只在终端桥上用，不进 `src/platform/errorCodes.ts`。错误对象带 `message_key`（`tui:bridge.*`），客户端按自己的语言渲染。保管箱自己的码（`BROWSER_CREDENTIAL_QUERY_FAILED`、`BROWSER_CREDENTIAL_WRITE_FAILED`、`BROWSER_CREDENTIAL_NOT_FOUND`、`BROWSER_CREDENTIAL_SCHEMA_MIGRATION_FAILED`，以及校验错误）原样透传；`delete`、`login_choices.clear` 没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（§74）；账号正在切换回 `TUI_BRIDGE_NOT_READY`；Agent 浏览器设置写失败沿用 `AGENT_BROWSER_SETTINGS_FAILED`（与图形版同码）。C10 里客户端在前台起登录命令失败是客户端本地的事，不走桥，不设码。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_BROWSER_OWNER_INVALID` | 否 | `browser.credentials.*` 的 `owner` 参数 | `owner` 不是 `user` / `agent`（缺省或 `null` 为 `user`；不是字符串也算）。文案 `tui:bridge.browser.ownerInvalid`。 |
| `TUI_BRIDGE_BROWSER_VAULT_UNAVAILABLE` | 是 | `browser.credentials.*` | 保管箱打不开：主密钥取不到（系统钥匙串不可用，由 `BROWSER_CREDENTIAL_CRYPTO_FAILED` 归并）或保管箱数据库打不开（由 `BROWSER_CREDENTIAL_DB_OPEN_FAILED` 归并）。原码与原因只进宿主日志。Linux 没有 Secret Service 时就是这个码，文案 `tui:bridge.browser.vaultUnavailable` 提示装钥匙串服务。 |
| `TUI_BRIDGE_AGENT_BROWSER_MODE_INVALID` | 否 | `agent_browser.settings.set` 的 `login_mode` 参数 | `login_mode` 不是 `auto` / `ask` / `off`（`LoginMode::parse` 认得的取值，不分大小写）；没给 `login_mode` 回 `TUI_BRIDGE_BAD_REQUEST`。文案 `tui:bridge.browser.modeInvalid`，带 `mode`（原值）。 |
| `TUI_BRIDGE_CLI_LOGIN_NOT_TERMINAL` | 否 | `cli.login.recheck` | 条目在目录里，但不是 CLI 登录类（远程 MCP 条目，走 MCP OAuth）。不在目录里沿用 `LOCAL_CLI_CATALOG_NOT_FOUND`。文案 `tui:bridge.cli.notTerminal`。 |
| `CHANNEL_REAUTH_IDENTITY_CHANGED` | 否（用户二选一） | 宿主扫码重授权 | 交叉引用：登记在 §22.6「微信重新扫码」那张表（`CHANNEL_WECHAT_REAUTH_IDENTITY_CHANGED` 旧名那一行的下一行），这里不重复。 |

## 94. 侧栏分组（`folders_core`，Q-257 4a，0.4.7）

侧栏分组（项目里的子抽屉）存进 user.db 后，宿主 `src-tauri/src/folders_core/` 是唯一读写入口，常量在 `folders_core/codes.rs`。三个入口调同一套主体：图形版命令 `folders_*`（`commands/folders.rs`，前端包装 `src/platform/foldersCommands.ts`、`src/api/sidebarFolders.ts`）、终端桥 `folders.*` / `conversation.move`（`tui_bridge/folders.rs`，线上常量 `protocol_folders.rs`，见 `docs/桥协议.md`）、手机随行 `folder.*` / `conversation.move`（`mobile/business/organize.rs`，两种模式都由宿主处理）。账号作用域没过时沿用 `scope_guard` 的码（`SCOPE_STALE` / `SCOPE_WRITE_FROZEN` 等，见文首登记表与 `data-lifecycle.md` §11），不另登记。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `FOLDER_NAME_INVALID` | 否 | `create` / `update` | 名字去掉首尾空白后为空。超过 40 个字符不报错，截断。处理：让用户重新输入。 |
| `FOLDER_LIMIT_EXCEEDED` | 否 | `create` | 这个项目已经有 30 个分组（`MAX_FOLDERS_PER_WORKSPACE`，前端 `MAX_SIDEBAR_FOLDERS_PER_WORKSPACE` 同值，前端到上限时本来就不发）。处理：先删掉一些再建。 |
| `FOLDER_NOT_FOUND` | 否 | 全部写操作 | 分组、项目或对话不存在，或分组不在这条对话所在的项目里。处理：按宿主重读分组。 |
| `FOLDER_THREAD_NOT_IN_PROJECT` | 否 | `move_thread` | 全局对话（不属于任何项目）不能放进分组。 |
| `FOLDER_REORDER_MISMATCH` | 否 | `reorder` | `ordered_ids` 里有不属于这个项目的 id，或同一个 id 出现两次；整批拒绝、库不动。没列到的 id 不算错，按原顺序接在后面。前端发之前先滤掉。处理：重读后按最新分组再排。 |
| `FOLDER_IMPORT_FAILED` | 否（下次启动再试） | `import` | 旧 localStorage `se_sidebar_folders_v1` 的一次性导入事务失败：已回滚，`runtime_state` 的已导入标记没写。前端保留旧键、不写 `SIDEBAR_FOLDERS_V1_MIGRATED`，给一条不打断的提示（`workspace:sidebar.folderImportFailed`），下次 `ensureLoaded` 再试。 |
| `FOLDER_STORAGE_FAILED` | 是 | 导入以外的读写；图形版命令拿不到宿主上下文 | 读写 user.db 失败，或宿主还没就绪（启动早期）。 |

各入口怎么用这些码：

- **图形版**：命令原样回上表的码（`SerializableError`，`FOLDER_STORAGE_FAILED` 带 `retryable`）。前端不按码分支，不进 `src/platform/errorCodes.ts`：`sidebarFolderStore` 先乐观改镜像再写宿主，任何失败都给一条轻提示（`workspace:sidebar.folderHostUnavailable`）并按宿主重读这个项目退回；全量拉取失败按 `SIDEBAR_FOLDER_LOAD_RETRY_MS` 退避。
- **终端桥**：`FOLDER_NAME_INVALID`、`FOLDER_LIMIT_EXCEEDED`（带 `params.max`）、`FOLDER_THREAD_NOT_IN_PROJECT`、`FOLDER_REORDER_MISMATCH` 照搬；不存在落到 `TUI_BRIDGE_NOT_FOUND`（`message_key` 分 `tui:bridge.folderNotFound` / `folderProjectNotFound` / `threadNotFound`），读写失败落到 `TUI_BRIDGE_STORAGE_FAILED`，账号切换中落到 `TUI_BRIDGE_NOT_READY`。`message_key` 复用终端已有的 `tui:folders.error.*`（名字、上限、全局对话）。
- **手机随行**：换成手机已认识的回执码，线上协议不变（`docs/手机随行配对方案.md` §6.11 / §6.12）：名字空、已满、全局对话、重排对不上 → `bad_request`；不存在 → `not_found`；宿主没就绪 → `desktop_unavailable`；作用域没过 → `rejected`（内部码 `MOBILE_BIZ_SCOPE_REJECTED`，§71）；读写失败 → `internal`。已是目标状态回 ok。原来纯终端回的 `unsupported`（§71 `MOBILE_BIZ_UNSUPPORTED_ON_HOST`）已退役。

## 95. 示例卡「查看」浮层（plugin_starter_view，0.4.6）

卡上的「查看」按钮在卡片旁开一个浮层，iframe 加载插件声明的 workspace（清单 `starter_cards[].view`，见 §49 与 `docs/plugin-developer/contracts.md`）。打开命令 `plugin_starter_view_open`（`src-tauri/src/commands/plugins/starter_view.rs`，逻辑在 `plugin/starter/view_target.rs` 与 `plugin/workspace/starter_view_surface.rs`）按下表顺序判断，以 `SerializableError.code` 返回；前四个码登记在 `plugin/protocol/v1/registry.json`，前三个同时在 `workspace-bridge.registry.json`（页面执行 `starter_view.apply` 时由前端按同口径复核卡片并返回）。关浮层的 `plugin_starter_view_close` 不报错，会话已不在也直接成功。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_STARTER_VIEW_CARD_NOT_FOUND` | 否 | `plugin_starter_view_open`；`starter_view.apply` | 卡片已不在当前列表里：静态卡被删、动态卡过期或刷新后没了、来源（`static` / `dynamic`）对不上，或被同插件更靠前的卡挤出 3 张上限。列表口径同 `plugin_starter_cards_list`；动态卡按缓存最新一份找，不比语言。 |
| `PLUGIN_STARTER_VIEW_NOT_DECLARED` | 否 | 同上 | 卡片在列表里但没有 `view`（动态卡的 view 不合规已被宿主丢掉也算），或 `view.workspace` 已不在清单里。 |
| `PLUGIN_STARTER_VIEW_PLUGIN_DISABLED` | 否 | 同上 | 插件未安装或不是 `enabled`。 |
| `PLUGIN_STARTER_VIEW_OPEN_FAILED` | 是 | `plugin_starter_view_open` | 签发会话失败：读注册表失败、包文件缺失或被改（`ensure_package_files`，同 `PLUGIN_PACKAGE_FILES_MISSING` 的判法）或写会话失败。宿主记一条 `plugin_starter_view_open_failed` warn，带底层原因。前端显示加载失败并给「重试」。 |

浮层会话的 `surface_kind` 是 `starter_view`，宿主只放 `ui.workspace`（Worker 调用按它核）与 `storage.kv` 两项能力，方法只放 `bridge.ready`、主题与语言事件、`worker.invoke` / `status` / `cancel`、`storage.get`、`ui.report_crash`、`ui.close`、`starter_view.apply`（`plugin/workspace/surface_capability.rs`）。名单外的调用（含 `storage.set` / `delete` / `usage`、窗口操作、`surface.post_message`）一律 `PLUGIN_WORKSPACE_PERMISSION_DENIED`；`starter_view.apply` 从其他界面调也是这个码。`apply` 缺用户激活报 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`；同一浮层再次调用 `apply` 报 `PLUGIN_WORKSPACE_NOT_ACTIVE`。

## 96. 输入框截图（screenshot，0.4.6）

输入框的截图按钮和全局快捷键共用一套会话：宿主先取各块屏的冻结帧，再每块屏建一个框选窗口（label 前缀 `screenshot-overlay-`），用户框选后由框选窗口提交 PNG，宿主暂存并通知目标窗口来取。命令 `screenshot_*` 在 `src-tauri/src/commands/screenshot.rs`，逻辑在 `src-tauri/src/screenshot/`；码的真相源是 `src-tauri/src/screenshot/codes.rs`，前端常量 `src/platform/screenshotErrorCodes.ts::SCREENSHOT_ERROR`（并入 `ERROR_CODE`）。偏好库读写失败沿用 `UI_PREF_*`，`screenshot_settings_set` 的账号范围不对沿用 `ACCOUNT_SCOPE_*`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `SCREENSHOT_UNSUPPORTED` | 否 | 全部 `screenshot_*` | 当前平台没有截图（Windows 与 Linux 图形版有），或没有这一项：Linux 上框选交给系统截图界面，`screenshot_overlay_*` 不支持；没有全局快捷键，`screenshot_settings_set` 带 `hotkey` 时返回本码。前端据此隐藏按钮与设置项。 |
| `SCREENSHOT_HOTKEY_INVALID` | 否 | `screenshot_settings_set` | 快捷键不合规则：没有 Ctrl / Alt / Win 之一、键不在允许范围或写法不对。库里存的值被改坏时不报错，`hotkey_state` 为 `invalid`。 |
| `SCREENSHOT_HOTKEY_CONFLICT` | 否 | `screenshot_settings_set` | 快捷键已被其他程序占用；设置不落库，原快捷键照旧生效。登录后自动注册遇到占用不报错，`hotkey_state` 为 `conflict`。 |
| `SCREENSHOT_HOTKEY_REGISTER_FAILED` | 是 | `screenshot_settings_set` | 系统注册快捷键失败（不是被占用），`message` 带系统错误；设置不落库。 |
| `SCREENSHOT_CAPTURE_FAILED` | 是 | `screenshot_start`；`screenshot_event` `ended`（`failed`） | 取屏幕画面失败（锁屏、安全桌面、系统调用失败）。按钮发起时命令返回此码，同时广播 `ended`；快捷键发起时只有 `ended`。 |
| `SCREENSHOT_OVERLAY_FAILED` | 是 | `screenshot_start`；`ended`（`failed`） | 框选窗口建不出来，或 8 秒内没有全部画好首帧。会话期间显示器布局变化（插拔、改分辨率）不报错，按取消处理（`ended` 的 `cancelled`，不带码）；取帧过程中布局变化算 `SCREENSHOT_CAPTURE_FAILED`。 |
| `SCREENSHOT_SESSION_NOT_FOUND` | 否 | `screenshot_overlay_*`、`screenshot_result_take` | 会话已结束（迟到的调用，宿主顺手关掉这个多余的框选窗口），或调用方不是该会话的框选窗口 / 结果的目标窗口。`result_take` 的 label 对不上时报此码，**结果不消费**，目标窗口仍能取到。 |
| `SCREENSHOT_RESULT_INVALID` | 否 | `screenshot_overlay_commit` | 提交的不是 PNG、尺寸超过所在显示器、超过 40 MB，或请求体不是原始字节。会话不结束，框选窗口可以重新提交或取消。 |
| `SCREENSHOT_RESULT_GONE` | 否 | `screenshot_result_take` | 结果已被取走，或 60 秒没人取已丢弃。 |

## 97. 对话未发出消息（chat_outbox，Q-286-3）

宿主命令 `chat_outbox_put` / `chat_outbox_list` / `chat_outbox_mark_failed` / `chat_outbox_delete`（`src-tauri/src/commands/chat_outbox/`，表在 `storage/db/thread_outbox.rs`）都带账号作用域 token（写走 `account_write_guard`，读走 `require_current_scope`）。读写 `user.db` 失败沿用 `THREAD_OP_FAILED`，作用域不符沿用账号作用域的既有码，本节只登记 outbox 自己的码。宿主常量在 `chat_outbox/codes.rs`，前端镜像 `ERROR_CODE.CHAT_OUTBOX_TOO_LARGE`（`src/platform/errorCodes.ts`）。数据语义见 `docs/data-lifecycle.md`「对话未发出消息（Q-286-3）」。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `CHAT_OUTBOX_TOO_LARGE` | 否 | `chat_outbox_put` | 一条的正文与附带字段合计超过 256 KiB（`OUTBOX_ENTRY_MAX_BYTES`），不落库。前端只记 warn、内存里的条目保留，发送照常进行；这条消息要是没送达，「未发出」条重启后不在。 |

outbox 写失败（含本码）都不阻断发送：送达确认以 `AGENT_THREAD_STREAM_ACTIVE` 一节的结算为准，outbox 只是失败时给用户留原文。「未发出」条上显示的原因由前端按被拒原因或错误码映射（`src/features/chat/outbox/constants.ts::outboxReasonKey`），重启前还是 pending、没能确认送达的条目，`last_error_code` 记前端自定的原因码 `OUTBOX_INTERRUPTED`（`OUTBOX_INTERRUPTED_CODE`；只存不抛，不是宿主错误码）。

## 98. GUI 壳协议（app_shell，Q-300，0.4.6）

自制 GUI 壳经 stdio 转发器（`stabledge-tui app-server` / `agent-desktop --app-server`，`tui/src/app_server/`）连桥，协议是桥 1.8.0（`docs/GUI壳协议.md`）。宿主侧两个码在 `src-tauri/src/tui_bridge/protocol.rs` 的 `codes`，上限常量在 `protocol_attachments.rs`，与 `docs/app-shell/app-shell-v1.source.json` 的 `limits` 由 `check:app-shell` 核对（超限按压缩前的原文件算，不起轮、不写库）；转发器两个码和退出码在 `tui/src/app_server/codes.rs`。`turn.send.attachments` 的其余校验失败沿用 `TUI_BRIDGE_BAD_REQUEST`（`message_key` 为 `tui:bridge.attachmentsInvalid` / `attachmentNotAbsolute` / `attachmentNotFound` / `attachmentNotImage`）。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `TUI_BRIDGE_TOO_MANY_ATTACHMENTS` | 否 | `turn.send` | `attachments` 超过一轮 10 张（`MAX_IMAGE_ATTACHMENTS_PER_TURN`）；`error.limit` 是张数，文案 `tui:bridge.attachmentTooMany`。这一轮没发出，也没写用户消息。 |
| `TUI_BRIDGE_ATTACHMENT_TOO_LARGE` | 否 | `turn.send` | 某张图超过 20 MiB（`MAX_IMAGE_ATTACHMENT_BYTES`）；`error.path`、`error.limit`（字节），文案 `tui:bridge.attachmentTooLarge`。这一轮没发出。 |
| `APP_SERVER_HOST_UNAVAILABLE` | 否 | 转发器 | 拉不起宿主，或超时没等到桥文件；文案 `tui:bridge.appServerHostUnavailable`。转发器回完以退出码 3 退出，要不要重起转发器由壳决定。 |
| `APP_SERVER_HELLO_REQUIRED` | 否 | 转发器 | 壳的第一行不是 `hello`（壳的缺陷）；`id` 取那一行的 `id`，解析不了为 0，文案 `tui:bridge.appServerHelloRequired`。回完以退出码 2 退出。 |

## 99. 个人账号对话门槛（PERSONAL_BALANCE_INSUFFICIENT / REAL_NAME_REQUIRED，Q-301~304，0.4.6）

DAB 对个人 token 的对话预检，流式接口也在 SSE 开始前直接回 HTTP 状态（契约见 DAB `docs/api/personal-chat.md`）。两项都要求时先判实名、再判余额。和个人生图同一套码：生图卡片在工具结果里认这两个码（`ImageToolCallCard`），对话走下表的错误条。Sidecar 的稳定状态在 `app/llm/proxy/personal_balance.py::PERSONAL_GATE_STATUS`，在 `errors.py::_STABLE_ERROR_STATUS` 里展开，因此进入不重试名单。前端目录在 `src/entities/errors/dabAccountGateErrorCatalog.ts`：`retryMode=none`、`manualRetry=true`、`pausesQueue=true`，不自动重试，只给手动重试，同一条错误条只能点一次。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `PERSONAL_BALANCE_INSUFFICIENT` | 否（手动） | DAB → Sidecar → 前端（HTTP 402） | 个人钱包余额不大于 0。detail 平铺 `currency` / `available` / `balance` / `gift_balance`（元的十进制字符串，8 位小数，欠款为负）；Sidecar 只在这个码下按白名单投影成错误帧的 `personal_balance`。前端 actions `recharge` + `retry` + `dismiss`：`BalanceInsufficientNotice` 写当前余额（欠款时说明充值先抵扣），「去充值」打开充值配置的 `web_recharge_url`（只认 https，取不到回退本地充值窗口），「我已充值，重试」顺带重拉钱包。企业上下文（成员自己不能充值）不提余额、不给充值和重试，改说「额度不足」：企业允许申请时带现有的「申请额度」入口（`BudgetExtensionEntry`），否则只让联系管理员。文案 `errors.codes.personalBalanceInsufficient`、shell `recharge.balanceInsufficient.*`（企业两句是 `.enterpriseApply` / `.enterpriseContact`）。 |
| `REAL_NAME_REQUIRED` | 否（手动） | DAB → Sidecar → 前端（HTTP 403） | 个人账号未实名（DAB 开关 `DAB_CHAT_PERSONAL_REQUIRE_REAL_NAME`，生产默认开）。前端 actions `verify_real_name` + `retry` + `dismiss`：说明后放现有的「去网页实名」（`RealNameWebButton`，取不到网页地址时不渲染），重试按钮叫「我已实名，重试」。文案 `errors.codes.realNameRequired`、`errors.actions.retryAfterRealName`。 |
| `COMPANY_BALANCE_INSUFFICIENT` | 否 | DAB → Sidecar → 前端（HTTP 402，P-037，0.4.7） | 公司钱包用完。返回体沿用 denial 结构（`code` / `message` / `quota` / `extension_options`）。它不是个人门槛，所以不读余额、不给「去充值」、不给重试；Sidecar 把它写进 `_STABLE_ERROR_STATUS`（402，不重试）和 `NO_FAILOVER_CODES`（不换模型）。前端在账号门槛目录里只给 `dismiss`，`pausesQueue=true`。文案 `errors.codes.companyBalanceInsufficient`（「公司余额不足，请联系管理员充值。」）。权益接口照常可读（`can_start_inference=false`，`denial_codes` 带这个码）：闸门原因是 `company_balance_insufficient`，输入框上方显示同一句，只给刷新权益，不给「申请额度」。生图预检返回这个码时，工具结果是 `COMPANY_BALANCE_INSUFFICIENT_MESSAGE`，不提个人充值。管理员的充值入口留到后续再加。 |

## 100. 终端版：个人账号对话被 DAB 拒绝（Q-305，0.4.6）

DAB（6e8fdec 起）在对话流开始前回 402 / 403，sidecar 把 DAB 的码放进对话流 `error` 帧的 `code`（`python/app/llm/proxy/errors.py::error_from_response`），宿主桥原样转给终端。终端按码换成和图形版同一套说法（对齐稿 Q-305 §6、§7），码与 DAB 同名，常量在 `tui/src/turn_denial.rs` 的 `codes`；不在表里的码照旧显示帧里的 `message`。同一轮的 `turn_end.error` 是同一件事，终端不再叠一个原文框。本节只登记终端怎么消费，码的定义以 DAB 为准。

| code | HTTP | 终端文案 | 说明 |
| --- | --- | --- | --- |
| `PERSONAL_CHAT_NOT_ENABLED` | 403 | `tui:chat.denied.personalChatNotEnabled` | 后台还没放开个人账号对话（`DAB_CHAT_PERSONAL_ENABLED` 关）。登录照常，余额、充值等账户功能可用。 |
| `PERSONAL_BALANCE_INSUFFICIENT` | 402 | `tui:chat.denied.balanceInsufficient` / `…Amount` / `…Debt` / `tui:chat.denied.balanceEstimate` | 透支保护拦下时 `personal_balance` 另带 `estimated_cost` 和 `overdraft_limit`（见 §101）：两项都在就写「本次预计约 X，超出可透支额度 Y」，只有一项当没有。否则帧里有 `personal_balance`（`currency` + `available` 或 `balance`，元的十进制字符串）时写出当前余额（两位小数，不足半分收成 0），为负时说明充值先抵扣欠款；没有时只说余额不足。充值地址在 `/quota`。 |
| `REAL_NAME_REQUIRED` | 403 | `tui:chat.denied.realNameRequired` | 个人账号未实名；实名在图形版或网页完成。 |
| `NO_AVAILABLE_MODELS` | 403 | `tui:chat.denied.noAvailableModels` | 账号一个可用模型都没有。 |
| `USER_NOT_USABLE` / `USER_IDENTITY_REQUIRED` | 403 | `tui:chat.denied.userNotUsable` | 账号不可用；`USER_NOT_USABLE` 的 `reason` 不显示，只说通用句。 |
| `PASSWORD_CHANGE_REQUIRED` / `CREDENTIAL_PASSWORD_CHANGE_REQUIRED` | 403 | `tui:chat.denied.passwordChangeRequired` | DAB 转发的 403 + 4223 在 sidecar（`llm/proxy/auth_revoked.py::http_error_from_response`）改记成 `CREDENTIAL_PASSWORD_CHANGE_REQUIRED`（同 §40），两种都认。终端记下改密标志：宿主列了 `auth.change_password` 时直接打开改密页（同 `must_change_password`），之后的消息被挡住直到改好；宿主不支持时提示 `tui:bridge.password.changeRequired`。 |

## 101. 图形版：个人账号对话门槛（Q-305，0.4.6）

账号没有可选企业（企业列表为空或全部停用）时按个人身份登录（`principalKind="personal"`，Q-307 甲），权益改调 DAB `/api/v1/desktop-agent/entitlement`（裸 JSON，`owner_type:"user"` 时带 `wallet` / `real_name_verified`）。下表的码有两处来源：权益快照的 `denial_codes[0]`（发之前就在输入框上方提示），和对话请求在 SSE 开始前回的 HTTP 状态（错误条）。码与 DAB 同名，定义以 DAB `docs/api/personal-chat.md` 为准；§99 的两个码沿用原处理，这里只登记新增的四个码和改密原码。前端：权益闸门 `entities/quota/desktopEntitlement.ts::inferenceBlockReason`（各码映射成自己的原因，不混成额度用尽或无权限）、输入框提示 `features/chat/PersonalAccountNotice.tsx`、错误条目录 `entities/errors/dabAccountGateErrorCatalog.ts`（一律 `retryMode=none`、`blockInference`、`pausesQueue`，不给重试）。权益接口回这几个码时属于权威拒绝（`stores/entitlementPolicy.ts::AUTHORITATIVE_DENIAL_CODES`），不当成加载失败去重查。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `PERSONAL_CHAT_NOT_ENABLED` | 否 | DAB → 前端 / Sidecar → 前端（HTTP 403） | 后台没放开个人对话（DAB `DAB_CHAT_PERSONAL_ENABLED` 关）。对话、`/models`、`/entitlement` 等都回这个码。登录照常；输入框上方固定显示 `chat:composer.personalChatNotEnabled` 并锁发送；模型目录因这个码失败时也按它锁（`resolveComposerBlockReason` 的第四个参数），不显示「模型策略不可用」；余额回落到账户菜单的 UB 钱包。真发出去撞到时错误条 `errors.codes.personalChatNotEnabled`，只给关闭。 |
| `NO_AVAILABLE_MODELS` | 否 | 同上（HTTP 403） | 账号一个可用模型都没有（此时 `/models` 是 200 空列表）。权益里是推理类拒绝（`INFERENCE_ONLY_DENIAL_CODES`，不改 `canUseAgent`）。文案 `errors.codes.noAvailableModels`。 |
| `USER_NOT_USABLE` / `USER_IDENTITY_REQUIRED` | 否 | 同上（HTTP 403） | 账号不可用。`USER_NOT_USABLE` 带 UB 给的 `reason`，不上屏，两个码共用 `errors.codes.userNotUsable`。 |
| `PASSWORD_CHANGE_REQUIRED` | 否 | 同上（HTTP 403） | 不进错误目录：前端按强制改密处理，转去现有改密页。`api/auth/passwordChangeRequired.ts` 认 `detail.code` 为这个字符串的信封，对话流里 DAB 的 403 + 4223 已被 Sidecar 改记成 `CREDENTIAL_PASSWORD_CHANGE_REQUIRED`（§40，前端本来就认）；`PASSWORD_CHANGE_REQUIRED_CODE.DAB` 兜住原码直接透传的情况，两种都走 `takeOverCredentialError`。 |

§99 两个码在个人身份下的补充：权益 `denial_codes` 带 `REAL_NAME_REQUIRED`（先）或 `PERSONAL_BALANCE_INSUFFICIENT`（后）时，输入框上方直接显示对应提示，金额优先取权益 `wallet.available`，「我已实名 / 我已充值，重试」以后台方式刷新一次权益（前台刷新会先清掉码，提示会闪成额度用尽）。余额提示改看 `principalKind` 区分企业 / 个人（原先看 `activeCompany`）。

透支保护（DAB 配了 `DAB_CHAT_PERSONAL_OVERDRAFT_LIMIT` 时）：`PERSONAL_BALANCE_INSUFFICIENT` 402 只在被「available − 本次预估 ≥ −可透支额度」拦下时多平铺 `estimated_cost`、`overdraft_limit`（CNY 字符串，8 位小数，≥0）。Sidecar 余额白名单（`python/app/llm/proxy/personal_balance.py`）一并透传；前端 `parsePersonalBalance` 两个都读得出且不为负时放进 `personalBalance.overdraft`，错误条改说 `shell:recharge.balanceInsufficient.overdraft`（本次预计约 ¥x，超出可透支额度 ¥y，请充值或换用更便宜的模型），仍给「去充值」「我已充值，重试」；只有其中一个就当没有，沿用原来的说法。权益接口不带可透支额度，`can_start_inference` 仍只看 `available > 0`。

同事入口（对齐稿 §5「同事」、§10.1）：个人身份下 `fetchColleagueList` 直接回 `unavailable`、不发请求（@同事、派活选人、转发收件人都走它），消息气泡上的「转发给同事」「多选转发」不显示（`TurnShareControls`）；两处都显式看 `authManager.isPersonalSession()`，企业 token 为空照旧也藏。工具 `share_with_colleague` 由宿主 `host_capabilities.enterprise_context` 在 sidecar 侧滤掉，前端不加字段。

## 102. ACP 适配 / exec（`se acp`、`se exec`，旧名 `stabledge`，Q-316/318）

两个无界面前端（`tui/src/headless/`，对齐稿 `ACP与命令行对齐稿.md` v1.1）直连桥，宿主 / DAB 的原码先按 `headless/codes.rs::classify` 归类（只按码，不按供应商或模型），exec 按类给退出码，ACP 按类给 JSON-RPC 错误、原码放 `error.data.code`。下表是前端自己报的码，常量都在 `tui/src/headless/codes.rs`；exec 的 `--output json` / `jsonl` 写在 `code`，ACP 写在 `error.data.code`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `CLI_USAGE` | 否 | exec | 参数不对（本地解析，文案 `tui:exec.arg.*`）；退出码 2。 |
| `CLI_CAPABILITY_MISSING` | 否（升级 StablEdge） | exec | 宿主没声明这条路径要的能力位（`turn.outcome` / `turn.unattended`），`message` 写缺哪一项（`tui:exec.capabilityMissing`）；退出码 5。 |
| `CLI_TIMEOUT` | 是 | exec；ACP 理论上不出现 | `--timeout` 到了，已 `turn.abort`（`tui:exec.timedOut`）；退出码 124。ACP 的桥调用不设期限，万一出现回 -32603（`tui:acp.callTimedOut`）。 |
| `CLI_INTERRUPTED` | 是 | exec | Ctrl+C，已中止这一轮；退出码 130。 |
| `CLI_FLAVOR_MISMATCH` | 否 | exec / ACP；全屏同理 | 握手成功但 `hello.flavor.name` 和本程序编进去的形态（团队版 / Me）不一致，老宿主不带 `flavor` 的按团队版算（`tui:cli.flavorMismatch`）。exec 退出码 5，ACP 在 `initialize` 上回 -32603；全屏当作不配套停下，不重试、不起宿主。 |
| `CLI_BAD_REPLY` | 否 | exec / ACP | 宿主应答缺必需字段（`threads.create` 没有 `id`、`turn.send` 没有 `stream_id`），是宿主的缺陷；exec 退出码 1，ACP -32603。 |
| `APP_SERVER_HOST_LOST` | 是 | exec / ACP | 宿主中途断开（`tui:exec.hostLost`）。exec 退出码 4；ACP 在等的 `session/prompt` 全回 -32603、收回挂着的反向请求，进程以 4 退出。 |
| `APP_SERVER_HOST_UNAVAILABLE` | 否 | exec / ACP | 同 §98：拉不起宿主或等不到桥文件。exec 退出码 3；ACP 在 `initialize` 上回 -32603 后以 3 退出。 |
| `TUI_BRIDGE_NOT_READY` | 否（先登录） | 宿主 / 前端 | 没登录。宿主能力位 `account_login` 为 false（Me）时前端不查登录态、不报这个码。exec 退出码 10；ACP 的 `session/new`、`load`、`resume`、`list` 先查登录态，回 -32000（文案 `tui:exec.loginTerminal` / `loginGui`，按包）。 |

exec 退出码：0 完成，1 失败（其它），2 参数错误，3 连不上 StablEdge，4 中途断开，5 握手被拒或能力不够，10 没登录 / 登录失效 / 要改密码，11 额度或余额不足，12 被拒绝（实名、账号、企业、策略、强制更新），13 对话正忙，124 超时，130 中止。

ACP 的 JSON-RPC 错误（`tui/src/headless/acp/rpc.rs::errors`，翻译在 `acp/translate.rs`）：

| JSON-RPC code | 何时 | `data` |
| --- | --- | --- |
| -32700 | 收到的行不是 JSON-RPC 消息（`tui:acp.parseError`） | — |
| -32600 | `initialize` 之前发了别的请求（`tui:acp.notInitialized`） | — |
| -32601 | 不认识的方法（不认识的通知按规范忽略） | — |
| -32602 | 参数不对：`cwd` 不是绝对路径、配置项或取值不对、游标不对、内容块不支持、图片超限；宿主回参数类原码（`TUI_BRIDGE_BAD_REQUEST`、附件超限、`TUI_BRIDGE_NOT_FOUND` 等） | 宿主原码时 `{code}` |
| -32002 | `session/load` / `resume` 的对话不存在，或会话没在本进程登记 | `{sessionId}` |
| -32000 | 没登录、登录失效、要改密码（Auth 类） | `{code}` |
| -32603 | 宿主断开、拉不起、握手被拒、对话正忙（`TUI_BRIDGE_TURN_BUSY`）、其它宿主错误 | `{code}` |
| -31000 | 一轮失败：额度 / 余额、实名、账号、策略、模型等（Quota / Denied / 其它类）。自定义码，避开 -32768..-32000 和 -32899..-32800 两个保留段 | `{code, message}` |

一轮被取消（`session/cancel`、`$/cancel_request`、`session/close`）一律回 `stopReason: "cancelled"`，不回错误；DAB 的 `max_tokens_truncated` 回 `stopReason: "max_tokens"`。
## 190. Linux 沙箱启动器（stabledge-sandbox，`SBX_*`）

> Linux 分支专有的章节从 190 起编号（190 沙箱启动器、191 Google Chrome、192 钥匙串），不接着主线的章节顺号：主线每加一节，这里就不用跟着改号（原为 90–92，合入 046-2 时与主线撞号，整体挪到 190 起）。

独立二进制 `stabledge-sandbox`（源码 `src-tauri/sandbox-launcher/`，只支持 Linux x86_64）自己的错误码，真源是 `src/error.rs` 的 `SbxError::code()` 和 `src/probe.rs` 的 `REASON_*` 常量。它们**不是** Tauri command 的 `code`，不会原样出现在 IPC envelope、事件或 sidecar 响应里。

宿主侧调用启动器的代码在 `src-tauri/src/security/sandbox/linux.rs`（探测在 `linux_probe.rs`）。宿主把启动器的失败翻成自己已有的错误码，`SBX_*` 进日志和诊断信息；探测没过的原因另外放进本地 Skill 脚本错误体的可选字段 `reason`（表后说明）：

| 情况 | 宿主的码（`src-tauri/src/security/sandbox/error.rs`） | Skill 脚本对外的码（`src-tauri/src/security/skill_script/error.rs`） |
|---|---|---|
| 启动器文件不在；`probe` 没过、超时或跑不起来 | `SANDBOX_UNAVAILABLE` | `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` |
| `run` 以 125 退出且 stderr 以 `stabledge-sandbox: ` 开头（启动器自身失败，190.1 的码记进日志）；本次调用的 shm 目录建不出来 | `SANDBOX_SETUP_FAILED` | `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` |
| 超过策略的超时：宿主结束外层 bubblewrap | `SANDBOX_TIMEOUT` | `SKILL_SCRIPT_TIMEOUT` |
| 这次调用的所有进程加起来超了整组内存上限（要系统给得出整组上限才会有，见 190.4）：宿主结束整组，不交输出 | `SANDBOX_MEMORY_LIMIT_EXCEEDED` | `SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED` |
| 整组超了限，但确认不了这一组已经没有进程（收不掉、也等不到里面空） | `SANDBOX_WAIT_FAILED` | `SKILL_SCRIPT_EXECUTION_FAILED` |
| 启动器进程起不来（含专用启动线程不可用）；等退出或读输出失败 | `SANDBOX_SPAWN_FAILED` / `SANDBOX_WAIT_FAILED` | `SKILL_SCRIPT_EXECUTION_FAILED` |
| 调用临时目录所在的本机应用目录落在内存文件系统上（还没到调启动器那一步） | 无（不经过 `SandboxExecutor`） | `SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS` |
| 取不到本机应用目录，或调用临时目录建不出来（不回落到系统临时目录） | 无（同上） | `SKILL_SCRIPT_EXECUTION_FAILED` |
| 对话的工作区就是调用临时目录的基目录，或在它里面（还没到调启动器那一步） | 无（同上） | `SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP` |
| 对话的工作区包住应用自己的目录（比如主目录当工作区），而那几处护不住：名单还没登记、目录的写法经过工作区里的符号链接、还不存在又建不出来等（本机日志记固定的原因词，整表见 `src-tauri/src/security/sandbox/NOTES.md`）。护得住时照常执行，那几处在沙箱里是空的 | `SANDBOX_SETUP_FAILED` | `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` |
| 调用的只读根或可执行根（Skill 快照、运行时、解释器所在的目录）和调用临时目录的基目录叠在一起，或解析不出来（还没到调启动器那一步；这些根是宿主自己定的，不另设码，本机日志记是哪一类根） | 无（同上） | `SKILL_SCRIPT_EXECUTION_FAILED` |

错误体的可选字段 `reason`（Linux 沙箱新增；只在 Linux、本地 Skill 的 `/secure/skills/script/execute`、码是 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` 时可能出现）：沙箱探测没过或启动器文件不在时，宿主把原因码放在这里，取值是 190.3 表里除 `UNRECOGNIZED`、`NOT_APPLICABLE` 以外的那 14 个（单子写死在 `src-tauri/src/security/sandbox/linux_unavailable_reason.rs`；单子外的码、启动器以后新增的码不外传，字段不出现）。它**不是新的错误码**，`code` 还是原来那个；没有原因可说时字段不输出，返回体和加这个字段之前逐字节一样，别的平台和企业 Skill 那条路（`execute-sealed`）永远不输出。同样对外是 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` 的另外几种情况（上表第二行、倒数第二行，以及 CONNECT 代理没起来）不带。Sidecar 认得这个码就在原来那句提示后面接一句原因（说得准的带一句怎么修；`SBX_USERNS_APPARMOR` 只写原因），并指到「设置 › 高级与诊断 › 沙箱状态」（`python/app/tools/skill_script_platform_hints.py` 的 `sandbox_unavailable_reason_hint`），不认得就和原来一样。宿主只记整个进程最近一次的原因，路由每处理一次本地调用先清掉；几个调用同时进来时可能读到空，此时照旧只有笼统的那句。出处：`src-tauri/src/security/server/routes/skill_script_local_reason.rs`。

`SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS`（Linux 沙箱新增，HTTP 503，不可重试，只在 Linux 上出现）：Linux 上每次脚本调用的临时目录建在 `<本机应用目录>/sandbox-tmp/` 下（`docs/data-lifecycle.md` §1.3.4），宿主建目录前读 `/proc/self/mountinfo`，发现它在 tmpfs、ramfs 或 hugetlbfs 上就报此码，脚本不执行：那样脚本写的临时文件和共享内存都记在内存上，沙箱的内存上限管不到。它和 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` 分开，是因为用户能自己解决：启动应用时把 `XDG_DATA_HOME` 设成磁盘上的目录。消息是固定英文，不带路径。读不到挂载表时宿主不拦，启动器的 `SBX_SHM_DIR_INVALID`（上表第二行，对外是 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE`）兜底。Sidecar 给模型的提示见 `python/app/tools/skill_script_platform_hints.py`。出处：`src-tauri/src/security/skill_script/call_temp.rs` 的 `create_private`。

`SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP`（Linux 沙箱新增，HTTP 422，不可重试，只在 Linux 上出现）：调用的可写根有两个，对话的工作区和宿主当场建的调用临时目录。工作区就是 `<本机应用目录>/sandbox-tmp` 或在它里面时报此码，脚本不执行：那是把别的调用的临时目录当成了工作区。工作区是它上面的某一级（本机应用目录、`~/.local/share`、主目录……）时**不报此码**（早先报，已改）：调用照常执行，整个本机应用目录（连同别的调用的临时目录）由沙箱执行层让启动器遮住，遮不了时报上表的 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE`。两边都取解析掉符号链接后的路径，按路径分量比较。它和 `SKILL_SCRIPT_WORKSPACE_UNAVAILABLE`（对话没有本地工作区）分开，是因为解决办法不同：这里要换一个不在本机应用目录里面的项目文件夹。消息是固定英文，不带路径。工作区路径在这一步解析不出来时报 `SKILL_SCRIPT_WORKSPACE_UNAVAILABLE`。Sidecar 给模型的提示见 `python/app/tools/skill_script_platform_hints.py`，目录的说明见 `docs/data-lifecycle.md` §1.3.4。出处：`call_temp/apart.rs` 的 `keep_apart`。

宿主记进日志的码先过一遍格式检查（只认大写字母、数字、下划线），不合规的记成 `UNRECOGNIZED`；报错行的说明部分不进日志（可以被目标程序伪造，还可能带用户路径），唯一的例外是码为 `SBX_ARG_UNKNOWN` 时，说明符合选项名写法（`--` 加小写字母、数字、连字符，总长不超过 32）就记进字段 `unknown_option`，不符合的记成 `UNRECOGNIZED`（`linux.rs`）；`probe` 这一侧宿主自己的原因码是 `PROBE_SPAWN_FAILED` / `PROBE_WAIT_FAILED` / `PROBE_TIMEOUT` / `PROBE_REPORT_MISSING` / `PROBE_EXIT_MISMATCH` / `PROBE_PROTO_TOO_OLD`（`linux_probe.rs`），同样只进日志。

沙箱状态报告（命令 `sandbox_status_query`，返回 `SandboxStatus`，给设置页和诊断用）的 `reason` 字段会带上面这些原因码，整表见 190.3。它是展示和诊断用的数据，不是 IPC envelope 的 `code`；报告本身也不是开关，功能能不能跑只由执行路径决定。

**契约**

- 只增不改：码名、含义、退出码、命令行参数都不能改。应用内在线更新替换了启动器之后、应用重启之前，是旧宿主在调新启动器。
- **不得当降级依据**：任何 `SBX_*` 码都只能得出「失败」或「这项功能不可用」，宿主不得因为看到某个码就改用不带沙箱的方式运行。
- `run`、`inner` 的错误行写在 stderr 上，内层失败时和目标程序共用同一个输出流，目标程序可以伪造一行一样的输出再以 125 退出。所以 190.1 的码只用于展示和诊断，宿主不按码走分支。
- 能不能用沙箱，在运行任何目标程序之前用 `probe` 子命令单独探测（190.2），按结果决定功能开关。

### 190.1 `run` / `inner` 的错误码

形状：stderr 上一行 `stabledge-sandbox: <码>: <说明>`，然后按下表的退出码退出。说明是给人看的，不保证稳定（`SBX_ARG_UNKNOWN` 除外，见该行）。

| code | 退出码 | 说明 |
| --- | --- | --- |
| `SBX_ARGS_INVALID` | 125 | 命令行参数不合法：缺子命令、不认识的子命令、取值不合规（如路径不是绝对路径）、`--env-pass` 点了不允许的变量名、`probe` 或 `--version` 带了多余参数、`run` / `inner` 收到不认识且写法不像选项名的参数（如 `--ro=/etc`、`-r`、没有 `--` 就出现的路径）。`run` 的 `--mask`（遮住一个目录）不能用时也报它，不另开码：写法不对（不在任何一条 `--ro` / `--rx` / `--rw` 路径下面、和其中一条相同、两个被遮目录一个在另一个下面），或者目录本身不行（不存在、不是目录、从 `/` 到它有一级是符号链接、检查不了）——这时启动器不执行，也不替调用方把目录建出来。 |
| `SBX_ARG_UNKNOWN` | 125 | `run` / `inner` 收到一个写法像选项名（`--` 加小写字母、数字、连字符）但自己不认识的参数；`inner` 收到 `run` 才有的选项也算。典型情形是宿主比启动器新，带了这一版还没有的选项。**这个码的说明部分是契约**：只有选项名本身，如 `stabledge-sandbox: SBX_ARG_UNKNOWN: --shm-dir`；宿主校验写法后把它记进日志字段 `unknown_option`（见下文）。退出码不另开：别的值都可能是目标程序自己的退出码。正常情况下宿主走不到这一步，探测时已按契约代数挡掉太旧的启动器（190.3 的 `PROBE_PROTO_TOO_OLD`）。这个码只进日志，不直接给用户；要给用户说法时和 `PROBE_PROTO_TOO_OLD` 用同一句（zh、en）。 |
| `SBX_NOT_IMPLEMENTED` | 125 | 保留子命令还没实现。现在三个子命令都已实现，没有地方会报它；码保留给旧宿主和以后的保留子命令。 |
| `SBX_RLIMIT_FAILED` | 125 | `setrlimit` 失败。 |
| `SBX_NO_NEW_PRIVS_FAILED` | 125 | `prctl(PR_SET_NO_NEW_PRIVS)` 失败。 |
| `SBX_LANDLOCK_UNAVAILABLE` | 125 | 内核不支持或没启用 Landlock，规则完全没有生效。 |
| `SBX_LANDLOCK_FAILED` | 125 | Landlock 规则构造或施加失败（含规则路径不存在）。 |
| `SBX_SECCOMP_FAILED` | 125 | seccomp 过滤器编译或安装失败。 |
| `SBX_FD_CLOSE_FAILED` | 125 | 关闭继承的文件描述符失败。 |
| `SBX_EXEC_NOT_FOUND` | 127 | 目标程序不存在。 |
| `SBX_EXEC_DENIED` | 126 | 目标程序存在但无权执行（含被 Landlock 拒绝执行）。 |
| `SBX_EXEC_FAILED` | 125 | 执行目标程序的其他失败。 |
| `SBX_BWRAP_NOT_FOUND` | 125 | 固定候选路径上没有 bubblewrap。 |
| `SBX_BWRAP_UNTRUSTED` | 125 | bubblewrap 不是 root 所有、他人不可改写的普通文件，或无法检查。 |
| `SBX_BWRAP_EXEC_FAILED` | 125 | 执行 bubblewrap 失败。 |
| `SBX_SELF_PATH_FAILED` | 125 | 取不到启动器自身的绝对路径（内层要在沙箱里重新执行它）。 |
| `SBX_SIGNAL_RESET_FAILED` | 125 | 执行前恢复 SIGPIPE 或清空信号屏蔽字失败。 |
| `SBX_BWRAP_VERSION_UNKNOWN` | 125 | 取不到 bubblewrap 的版本（`bwrap --version` 执行失败或输出不是「bubblewrap 版本号」），或版本号看不懂。启动器要按版本决定用不用 `--disable-userns`，说不清版本时直接失败，不按老版本处理。 |
| `SBX_SHM_DIR_INVALID` | 125 | `run` 的 `--shm-dir` 给的目录不能用：不存在、不是目录（本身是符号链接也算）、在内存文件系统上（tmpfs、ramfs、hugetlbfs）、不是空的，或者检查不了。这个目录会被绑到沙箱里的 `/dev/shm`，必须是每次调用单独建的、磁盘上的空目录；调用方把临时目录放在 tmpfs（有的发行版的 `/tmp`）上时就会报它，要换一个磁盘上的位置。路径写法不对（不是绝对路径、在 `/proc` 或 `/dev` 下、和 `--rx` 的路径重叠、给了两次）报的是 `SBX_ARGS_INVALID`。 |

退出码 125、126、127 以外的值是目标程序自己的退出码；目标程序也可能自己以这三个值退出，所以宿主不能只凭退出码断定是启动器失败。

`run` 成功后进程已经变成 bubblewrap。bubblewrap 自己建沙箱失败时，报错行是它写的，不带 `SBX_` 码，退出码也由它给。例：Ubuntu 24.04 上启动器没被 AppArmor 放行时，stderr 是 `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`，退出码 1。

在 Linux x86_64 以外的平台上，这个 crate 只编出一个空壳：打印 `stabledge-sandbox: SBX_PLATFORM_UNSUPPORTED: …` 后以 125 退出（`src/main.rs`）。空壳只是为了让其他平台上对这个 crate 做 `cargo check` 时不报一堆错，这个码不在 `SbxError` 里。

### 190.2 `probe` 的原因码

`probe` 的报告写在 **stdout**，每行一个 `键=值`（键的清单见 `src/probe.rs` 文件头）；原因码是 `reason` 键的值，不是 stderr 上的错误行。报告是启动器自己写的，这时还没有运行任何目标程序，所以可以用来决定功能开关。结论只有「用沙箱」和「这项功能不可用」两种。

| `reason` | 说明 |
| --- | --- |
| `OK` | 可用（`usable=yes`，退出码 0）。只有自检真的通过才给。 |
| `SBX_LANDLOCK_UNAVAILABLE` | 内核不支持或没启用 Landlock。 |
| `SBX_BWRAP_NOT_FOUND` | 含义同 190.1 的同名码。 |
| `SBX_BWRAP_UNTRUSTED` | 含义同 190.1 的同名码。 |
| `SBX_BWRAP_VERSION_UNKNOWN` | 含义同 190.1 的同名码。 |
| `SBX_USERNS_DISABLED` | 系统禁用了非特权 user namespace。只出现在 `probe` 报告里。 |
| `SBX_USERNS_APPARMOR` | AppArmor 限制了非特权 user namespace，而启动器没有被单独放行（没装本软件的 AppArmor 配置，或启动器不在登记的路径上）。只出现在 `probe` 报告里。 |
| `SBX_SELFTEST_FAILED` | 自检（真的在沙箱里跑一次启动器自身）没过，原因不属于以上几种，看 `detail` 键。只出现在 `probe` 报告里。 |

`probe` 的退出码：0 可用；1 不可用（报告照样完整输出）；125 探测本身没跑成（带了参数，或要自检时取不到自身路径），这时 stdout 没有报告，stderr 有一行 190.1 形状的错误。宿主要同时满足「退出码 0」和「`usable=yes`」才算可用。报告的键只增不改，宿主忽略不认识的键。自检没有超时，宿主调 `probe` 时自己设超时。

### 190.3 沙箱状态报告的 `reason`（命令 `sandbox_status_query`）

命令 `sandbox_status_query`（`src-tauri/src/commands/sandbox_status.rs`，无参数，所有平台都注册）返回 `SandboxStatus`（类型在 `src-tauri/src/security/sandbox/status.rs`，前端封装 `src/platform/sandboxStatus.ts`）。命令本身不失败；下面这些值出现在返回体的 `reason` 字段里，**不是** IPC envelope 的 `code`。

| 字段 | 取值 |
| --- | --- |
| `usable` | 启动器自检过没过。和 `reason` 是否为 `null` 始终一致（所有平台）。 |
| `reason` | 可用时 `null`；否则是下表的一个码。 |
| `system` | `verified`（在已验证名单里，`linux_os_release.rs`）/ `unverified`（不在名单里或认不出；探测过了照样用沙箱，界面标注）/ `not_applicable`（非 Linux）。 |
| `apparmor` | 只在 `reason` 是 `SBX_USERNS_APPARMOR` 时有：`facts`（`installed`、`disabled`、`matchesPackaged`、`packagedCopySaved`、`packagedAvailable`）和 `advice`（`install` / `reinstall_package` / `enable` / `restore_packaged` / `reload`）。`advice` 只给种类，命令和文案在界面一侧。 |
| `groupLimits` | 只有 Linux 有（别的平台 `null`）：整组资源上限有没有强制，见 190.4。和 `usable`、`reason` 无关。 |

| `reason` | 谁给的 | 说明 |
| --- | --- | --- |
| `SBX_LANDLOCK_UNAVAILABLE` / `SBX_BWRAP_NOT_FOUND` / `SBX_BWRAP_UNTRUSTED` / `SBX_BWRAP_VERSION_UNKNOWN` / `SBX_USERNS_DISABLED` / `SBX_USERNS_APPARMOR` / `SBX_SELFTEST_FAILED` | 启动器 `probe` | 含义见 190.2。启动器以后新增的 `SBX_*` 原因码也会原样出现在这里，调用方要能处理不认识的码。 |
| `LAUNCHER_MISSING` | 宿主（`linux_status.rs`） | 启动器文件不在（应用没装全，或不是从我们的包装的）；没有去探测。 |
| `PROBE_SPAWN_FAILED` | 宿主（`linux_probe.rs`） | 启动器进程起不来。 |
| `PROBE_WAIT_FAILED` | 宿主（同上） | 等启动器退出或读它的输出失败。 |
| `PROBE_TIMEOUT` | 宿主（同上） | 探测超过宿主设的时限，已结束。 |
| `PROBE_REPORT_MISSING` | 宿主（同上） | 启动器退出了，但报告里没有 `usable` 或 `reason` 键。 |
| `PROBE_EXIT_MISMATCH` | 宿主（同上） | 退出码和报告对不上（要「退出码 0」和「`usable=yes`」同时成立才算可用）。 |
| `PROBE_PROTO_TOO_OLD` | 宿主（同上） | 启动器比应用旧：报告里的契约代数 `proto` 低于宿主要求的（没有这一行按 0 算）。这样的启动器自检能过，但不认宿主每次调用都带的参数，所以直接判不可用，不拿它执行。它排在启动器自己报的原因前面。给用户的说法只出 zh、en 两种。zh：「沙箱组件的版本和应用对不上，请重启应用；还不行就重新安装软件包。」en：「The sandbox component does not match this version of the app. Restart the app; if that does not help, reinstall the package.」（宿主和启动器在同一个包里。重启管用的情形：软件包换成了旧版而应用还没重启，在跑的是新宿主、磁盘上是旧启动器。）设置页按原因码出文案的地方是 设置 › 高级与诊断 › 沙箱状态（`src/features/settings/tabs/agent/sandboxStatusConstants.ts`，只有 Linux 有这一页），这个码用的就是这两句。各代加了什么见 `src-tauri/src/security/sandbox/NOTES.md` 的「启动器契约代数」。 |
| `UNRECOGNIZED` | 宿主（同上） | 启动器给的原因码写法不合规（只认大写字母、数字、下划线），原文不外传。 |
| `NOT_APPLICABLE` | 宿主（`status.rs`） | 非 Linux 平台的固定回答：这份报告说的是 Linux 的沙箱启动器，这个平台上不探测也不下结论。此时 `usable=false`、`system="not_applicable"`、`apparmor=null`。调用方先看 `system`，不要把它显示成「沙箱不可用」。 |

契约：字段和已有取值只增不改；`reason` 是开放集合（见第一行）。每次调用都重新探测一遍，不读也不改执行路径上记住的结论（`groupLimits` 那一段例外，见 190.4）。

### 190.4 状态报告里的整组资源上限（`groupLimits`）

Linux 上沙箱里的进程有两层资源上限：按单个进程算的（启动器的 `--rlimit-*`，一直有），和按「一次调用或一个长驻 Worker 的所有进程加起来」算的。后一层靠在启动器前面套 `systemd-run --user --scope`、由 cgroup 执行（`src-tauri/src/security/sandbox/linux_cgroup.rs`），要系统给得出才有。它是加在沙箱外面的一层，**不是隔离**：给不出时调用照常经启动器在沙箱里执行，只是没有这一层，所以它不影响 `usable`，「给不出」本身也不会让任何调用报错。给得出时，一次性调用整组内存超限会报 `SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED`（§53.1）。

| 字段 | 取值 |
| --- | --- |
| `memoryEnforced` | 整组的内存上限现在有没有强制。整组上限给得出时为 `true`（一次性调用和长驻 Worker 两条路都带），给不出时为 `false`。探测要这几样都成才算给得出：memory 控制器交给了用户、带内存上限的 scope 真起得来、每次调用自己的那层 slice 在按名字推出来的位置、它的内存计数读得懂、用完收得掉。上限的数：每进程上限 × 4 ＋ 64 MiB（`sandbox/policy.rs::group_memory_bytes`），不让用交换（`MemorySwapMax=0`）。 |
| `cpuEnforced` | 清单或策略里的 CPU 百分比现在有没有强制。整组上限给得出、而且系统把 cpu 控制器交给了用户时为 `true`。 |
| `reason` | 整组上限整个给不出时是下表的一个码，否则 `null`。`null` 而 `cpuEnforced=false`：系统没把 cpu 控制器交给用户（没有单独的码）。 |

| `groupLimits.reason` | 说明 |
| --- | --- |
| `CGROUP_SYSTEMD_RUN_MISSING` | `/usr/bin/systemd-run` 不在（只认这一个位置，不沿 `PATH` 找）。 |
| `CGROUP_USER_MANAGER_UNREACHABLE` | 够不着用户自己的 systemd 管理器：宿主没有 `XDG_RUNTIME_DIR`，或它下面没有管理器的套接字，或找不到管理器那一层的 cgroup（比如不是 cgroup v2）。 |
| `CGROUP_MEMORY_NOT_DELEGATED` | 系统没把 memory 控制器交给用户管理器。 |
| `CGROUP_SCOPE_REFUSED` | 试着起一个带上限的 scope 没成。 |
| `CGROUP_ARGS_NOT_VERBATIM` | scope 起得来，但参数到目标程序手里变了样（这个版本的 `systemd-run` 会改写命令行、又关不掉），不能用。 |
| `CGROUP_PROBE_TIMEOUT` | 试的那一次超过时限。 |
| `CGROUP_SLICE_UNUSABLE` | scope 起得来，但每次调用自己的那层 slice 不能用：不在按名字推出来的位置、它的内存计数读不懂，或者收不掉。判不了超没超限，所以整层不套。 |

另有三个**只进本机日志**的码（不进 `groupLimits.reason`，不是协议错误码，不改调用的结果）：

| 日志里的码 | 说明 |
| --- | --- |
| `CGROUP_EVENTS_UNREADABLE` | 调用结束后读不出这次的内存计数（slice 的目录不在，或计数文件读不懂；最常见的是 `systemd-run` 自己没起来）。这次判不了超没超限：结果照进程怎么结束的交（退出 0 的也照交），日志带「进程怎么结束的」，并让下一次调用前重探。已知限制：这一次如果其实超了限，报的是脚本自己的结果。 |
| `CGROUP_SLICE_RELEASE_FAILED` | 调用结束后收 slice（`systemctl --user stop`）没成：起不来、退出码非 0，或者说成了但目录还在。留下的空 slice 由下次启动清（`linux_cgroup_sweep.rs`，只清「建它的进程已经不在了」的），用户注销时用户管理器也会带走。 |
| `CGROUP_SLICE_RELEASE_TIMEOUT` | 同上，收的那一次到时限（5 秒）还没完。 |

长驻 Worker 整组超限：宿主记一行带 `SANDBOX_MEMORY_LIMIT_EXCEEDED` 的日志、收掉 slice（整组进程一起结束），**不改给调用方的东西**——调用方看到的和 Worker 自己退出一样（`PLUGIN_WORKER_EXITED`），分不出是不是内存的原因（已知限制）。

契约：这些码只出现在 `groupLimits.reason` 和本机日志里，**不是** IPC envelope 的 `code`，不出现在 190.3 的 `reason` 里，也不进 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` 的可选字段 `reason`；字段和已有取值只增不改，`reason` 是开放集合。每次状态查询都重新探一遍，并把结论写回执行路径记住的那一份。执行路径记住的「给不出」有期限（10 分钟，`linux_cgroup_gate.rs` 的 `REFUSAL_TTL`）：过期后的下一次调用前重探，所以用户修好系统后不看状态页，最迟过这么久后面的调用也会恢复带整组上限；想马上恢复就打开状态页（或重启应用）。「给得出」的结论不过期。带着整组上限的调用退出码非 0 时，下一次调用前也会重探；结果照实交回，绝不去掉这一层重跑。出处：`linux_cgroup.rs`、`linux_cgroup_probe.rs`、`linux_cgroup_gate.rs`、`linux_cgroup_report.rs`、`linux_cgroup_run.rs`、`linux_cgroup_slice.rs`、`linux_cgroup_oom.rs`、`linux_cgroup_sweep.rs`。

## 191. Linux 上 Agent 后台浏览器找不到 Google Chrome 或 Chromium（agent_browser/edge/chrome_locate，Linux 首版）

只在 Linux 上出现。Linux 上 Agent 后台浏览器用用户自己装的 Google Chrome，没有时用 Chromium（12-02 用户定），不随包带，也不回落内嵌标签。用哪些、按什么顺序、怎么认，写在候选表 `CANDIDATES`（`chrome_candidates.rs`）里：先 Google Chrome（`PATH` 里的 `google-chrome-stable`、`google-chrome`，`--version` 输出以 `Google Chrome` 开头），再 Chromium（`chromium`、`chromium-browser`，输出以 `Chromium` 开头）。第一次真要起浏览器时才找，找到后记住，找不到每次重找，所以装好后不用重启应用。码名沿用首版只认 Google Chrome 时的，前端按码选文案。

常量在 `src-tauri/src/agent_browser/edge/chrome_refusal.rs`（经 `chrome_locate` 导出）。前三个码都是 `browser` 工具报错：`AgentBrowserError::Unsupported` → 网关 `VALIDATION_FAILED`，message 以 `[CODE]` 开头（写法同第 34 节的 `LOGIN_EXTERNAL_*`），原文原样回给模型。工具卡按 code 显示 `chat` 的 `tool.output.browserChromeNotInstalled`、`tool.output.browserChromeTooOld`、`tool.output.browserChromePackagingUnsupported`（`TOOL_ERROR_CODE_KEYS`）。

| code | 可重试 | 说明 |
| --- | --- | --- |
| `AGENT_BROWSER_CHROME_NOT_INSTALLED` | 装好后可 | 候选表里一个都没找到：`PATH` 里没有候选命令，或有同名命令但 `--version` 的输出不是以该项的前缀开头（Edge 等不算）、起不来、10 秒内没返回。不打开任何页面。 |
| `AGENT_BROWSER_CHROME_TOO_OLD` | 升级后可 | 找到的都低于各自的最低主版本（两项都与 Windows 上 Edge 的下限共用 `MIN_MAJOR_VERSION`）；Google Chrome 太旧但 Chromium 够新时用 Chromium，不报这个码。message 里带浏览器名、当前主版本和最低主版本，不带本机路径。 |
| `AGENT_BROWSER_CHROME_PACKAGING_UNSUPPORTED` | 改装后可 | 认出是不支持的打包方式（配置表 `UNSUPPORTED_PACKAGINGS`，目前只有 snap，12-02 用户定）：命中的路径在 `/snap` 下（不再问版本），或 `--version` 输出里版本号后面有整词 `snap`（系统目录里转调 snap 的包装脚本）。snap 版读不到家目录下隐藏目录里的资料目录。只在没有别的能用的时候报；和 `TOO_OLD` 同时出现时报按候选顺序先遇到的那个。message 写浏览器名和打包方式，让用户改装 Google Chrome（表里的 `advice_browser`），不带本机路径。 |
| `AGENT_BROWSER_CHROME_PROFILE_BUSY` | 关掉占着的窗口后可 | 只有用户看得见的专用 Chrome（`agent_browser/edge/shared_chrome.rs`，常量也在那里）会报。它的资料目录固定一个，启动时发现目录被另一个 Chrome 占着：新进程以退出码 21 退出，或把启动请求转给占着目录的那个实例后以退出码 0 退出，管道随即断开。不换目录重试（换了目录用户在这个窗口里的登录就全没了）。message 说明占着目录的多半是本应用上一次打开的那个 Chrome 窗口（不是用户平时自己用的 Chrome），请用户把那个窗口的标签都关掉再试，找不到窗口时注销后重新登录系统；不带本机路径和 Chrome 的原始输出，这些只进日志。用户在启动的十秒内自己把刚开的窗口关掉，退出码同样是 0，也会报成这个码，没有再细分。 |

专用 Chrome 现在只有宿主命令 `browser_tab_open_shared_browser` 一个入口：表里四个码都以 `[CODE]` 开头写在 message 里，命令的 code 仍是 `BROWSER_TAB_OP_FAILED`（message 形如 `browser_tab_open_shared_browser: [CODE] …`），界面按标记换文案：浏览器标签工具条上的「在专用 Chrome 窗口打开」失败时显示 `editor` 命名空间的 `browser.sharedChrome.*`（对照表在 `src/platform/sharedChrome.ts`，四个码各一句，其余失败用 `browser.sharedChrome.failed`）；按钮的悬停说明是 `browser.sharedChrome.openHint`，打开成功后在同一位置留几秒 `browser.sharedChrome.opened`。`AGENT_BROWSER_CHROME_PROFILE_BUSY` 只会从这个按钮报出来：Agent 不用这个窗口（11-25 定），`browser` 工具碰不到它，所以工具卡上不用给它配 key。

## 192. Linux 上系统钥匙串没有、锁着或不应答（auth keyring，Secret Service）

只在 Linux 上出现（GNOME 钥匙串、KWallet 等 Secret Service 实现）。Windows、macOS 上这两个码不会出现，钥匙串失败仍报 `AUTH_SESSION_OP_FAILED`，行为不变。原则：登录会话只存在系统钥匙串里，存不了就不让登录，不改存到别处。

常量：宿主在 `src-tauri/src/commands/credentials_keyring.rs`（`codes`；`SESSION_OP_FAILED` 的字面量在两种形态共用的 `commands/app_identity.rs` 的 `codes`，这里转出），映射在同文件的 `session_err`（`SecurityError::KeyringUnavailable` / `KeyringLocked`，定义在 `security/error.rs`，HTTP 状态 503）；前端镜像在 `src/platform/authErrorCodes.ts`（`AUTH_ERROR`，经 `errorCodes.ts` 展开进 `ERROR_CODE`；`details.key` 取值是 `KEYRING_REASON`）。经 `SerializableError` 返回，`retryable = false`，原因放在 `details.key`，message 带宿主原文（只进日志，不给用户看）。

会报这两个码的命令：`auth_save_session`、`auth_load_session`、`auth_clear_session`、`auth_keyring_prepare`、`credential_session_install`。

| code | `details.key` | 说明 |
| --- | --- | --- |
| `AUTH_KEYRING_UNAVAILABLE` | `no_service` | 会话总线上没有 `org.freedesktop.secrets`，或服务不应答（探测每个 D-Bus 调用 3 秒上限，`security/keyring/availability.rs`）。界面：登录页 `auth.error.keyringMissing`，启动恢复 `auth.error.restoreKeyringMissing`。 |
| `AUTH_KEYRING_UNAVAILABLE` | `no_default_keyring` | 服务在，但没有默认钥匙串（`default` 别名指向 `/`）。不弹框。界面和「锁着」用同一句（`auth.error.keyringLocked` / `auth.error.restoreKeyringLocked`），提示去系统里解锁或创建。 |
| `AUTH_KEYRING_UNAVAILABLE` | `not_persisted` | 只由 `credential_session_install` 报：会话装上后没能写进钥匙串（写入那一刻钥匙串被锁上、调用超时等）。宿主当场撤销刚装的会话（`notify_server = true`，服务端那份也作废）、中止在跑的流，前端按登录失败处理。界面同 `no_service`。 |
| `AUTH_KEYRING_LOCKED` | `locked` | 默认钥匙串锁着。后台路径（启动恢复、读写会话）只报这个，不弹解锁框；令牌轮转落盘时钥匙串锁着，调用方看到的是 `CREDENTIAL_TEMPORARILY_UNAVAILABLE`（`credentials/broker/renewal.rs` 把落盘失败当瞬时错误，下次续期再试），不是这个码。启动恢复撞上时退回登录页并显示 `auth.error.restoreKeyringLocked`。 |
| `AUTH_KEYRING_LOCKED` | `unlock_not_completed` | 只由 `auth_keyring_prepare` 报：用户点了登录、系统弹了解锁框，但没解开（取消、输错后关掉、120 秒 `UNLOCK_PROMPT_TIMEOUT_SECS` 到时，或命令总时限 130 秒到时）；已有一个解锁框在等时再点登录也报这个，不叠框。界面 `auth.error.keyringLocked`。 |
| `AUTH_KEYRING_LOCKED` | `call_timed_out` | 单次钥匙串调用 8 秒没回来（多半是 Secret Service 在等一个没人理的解锁框，`security/keyring/guarded.rs`），或上一次超时的调用还没回来、这次直接拒绝（同一时间最多留 1 个卡住的调用）。前端兜底：`auth_keyring_prepare` 150 秒没回时前端合成同一个码和原因（`src/stores/authKeyringError.ts::KEYRING_PREPARE_TIMEOUT_MS`），登录按钮不会无限转圈。界面 `auth.error.keyringLocked`。 |

**退出登录不卡**：`auth_clear_session` 删会话时钥匙串锁着或不应答，宿主不报错，而是把要删的条目名记进待删账本（存储域 `machine.keyring_pending_deletes`，`<config_dir>/keyring-pending-deletes-v1.json`，只记条目名、不记凭据；终端版凭据存文件时另记一本 `keyring-file-pending-deletes-v1.json`，两边不串），照常退出。账上有名字的会话一律当作已删，读不出来，所以重启也不会自己登回去；钥匙串下次能用时（读会话、存会话、点登录准备钥匙串）补删并划账。没接账本的场景（单测）仍按 `AUTH_SESSION_OP_FAILED` 报。

**只在用户点登录时弹框**：`auth_keyring_prepare` 是唯一会请系统弹解锁框的入口，前端只在 Linux 上、点了登录且发出账号密码之前调用（`prepareKeyringForLogin`）；启动、后台恢复都不调用。准备失败就停下，账号密码没有发出，没有任何要回收的东西。

**终端版桥同样先探测**：终端版桥（`tui_bridge/auth.rs::login`）登录时也在发出账号密码之前做同一个只读探测（`commands/credentials.rs::ensure_session_storable`，不弹解锁框；非 Linux 直接通过），探测不过就停下；选完企业后 `credential_session_install` 再被钥匙串拒绝时同样处理。两处都报 `TUI_BRIDGE_LOGIN_FAILED`，`message_key` 同图形版登录页：`AUTH_KEYRING_LOCKED` 和 `no_default_keyring` 是 `auth:error.keyringLocked`，其余 `AUTH_KEYRING_UNAVAILABLE` 是 `auth:error.keyringMissing`（`tui_bridge/login_guard.rs::session_store_failed`）；不计入防爆破的连续失败次数。

**无窗口宿主改存文件**（用户 12-02 定「有钥匙串就存钥匙串，没有才存文件」）：纯终端宿主或 `--headless` 起的宿主启动时探测一次钥匙串（不应答或超时算 `no_service`）。坐在本机桌面前（有 `DISPLAY` 或 `WAYLAND_DISPLAY`、又不是 SSH 登录，见 `host::environment::gui_session`）时允许按需拉起服务，`no_service`、`no_default_keyring` 改存文件，`locked` 照旧存钥匙串（登录时弹解锁框）；其余情况（SSH 含 `ssh -X`、纯控制台）时只问已在跑的服务、不按需拉起，`no_service`、`no_default_keyring`、`locked` 都改存文件。改存文件时凭据放 `<config_dir>/credentials/`（`security/keyring/backend.rs`），本节的码在这个进程里都不会再出现：探测与准备钥匙串一律通过，不弹框。其余情况（图形版、无窗口宿主探到钥匙串能用）照本节原样。两种存放处互相接（`security/keyring/backend/mirror.rs`），换了存放处不用重新登录；只有钥匙串锁着、凭据又只在钥匙串里时，存文件的进程读不到，要重新登录（待问清单 Q-323）。

| 标识 | 出现在哪 | 说明 |
| --- | --- | --- |
| `CREDENTIAL_FILE_INSECURE` | 钥匙串错误的 message 开头（`keyring::Error::NoStorageAccess`，经 `SecurityError::Keyring` 原样带出；不是新的 `code`） | 读或写之前核对凭据目录、服务目录、条目文件：属主不是当前 euid、带组或其他人的权限位、是符号链接（文件以 `O_NOFOLLOW` 打开）、类型不对，就拒绝读写，不自动修。message 带路径、具体问题和手动修复提示（`chmod 700` / `chmod 600` / `chown`），不带凭据和文件内容。出处 `security/keyring/backend/file_perms.rs`。 |

会话写不进文件（目录不可写、磁盘满、属主或权限不对）时 `credential_session_install` **不**报 `not_persisted`、不撤销会话：本次登录留在宿主内存里照常可用，`auth.status` / 登录应答的 `credential_store` 带 `session_saved: false` 与 `save_error`（`insecure` / `no_space` / `not_writable` / `write_failed`，`security/keyring/backend/unsaved_session.rs`），终端版客户端据此明说「没存下、宿主退出后要重新登录」。宿主日志记一条 warn，只有原因码。

## 103. sidecar 私有管道与出口中继（sidecar_pipe / net.upstream，0.4.7）

sidecar 改走父子进程匿名管道（对齐稿 `.scratch-review/me-core-component/对齐稿-v0.1.md` §1、§3.4，用户 12-10 拍板）。码的真源是 `src-tauri/src/ipc/sidecar_pipe_codes.rs`，经 `codegen_ipc` 生成 Python `SIDECAR_PIPE_ERROR_*` 和 TS `SIDECAR_PIPE_ERROR`。管道上的错误一律放在 `res.err{code, message, detail?}`；带 origin 的拒绝把 origin 放在 `detail.origin`。Python 的 `UpstreamTransport`（`app/ipc/pipe/upstream.py`）把出口拒绝抛成 `UpstreamDenied(httpx.ProxyError)`（`denied=True`、`retryable=False`），组件按 `.denied` 判断，不按码前缀判断。其余映射：`UPSTREAM_URL_INVALID`、`UPSTREAM_REQUEST_INVALID` → `httpx.LocalProtocolError`；`PIPE_TIMEOUT` → `httpx.ReadTimeout`；`UPSTREAM_CONNECT_FAILED`、`PIPE_PEER_GONE` 在拿到响应头前 → `httpx.ConnectError`，之后和 `UPSTREAM_READ_FAILED` 一样 → `httpx.ReadError`；其他 → `httpx.TransportError`。这些异常都带 `code`、`origin`、`denied`、`retryable`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `PIPE_CANCELLED` | 否 | 管道两端 | 请求方发了 `cancel`，被调方取消后回这个码。 |
| `PIPE_TIMEOUT` | 是 | 管道两端 | 到了 `deadline_ms`，或者流式方法超过空闲超时没有新 `chunk`。 |
| `PIPE_PROTOCOL_ERROR` | 否 | 管道两端 | 帧格式不对、长度超过 8 MiB、`seq` 跳号。收到后断开管道，sidecar 走崩溃重启流程。 |
| `PIPE_PEER_GONE` | 是 | 管道两端 | 对端已经退出，或者管道已断；在途请求全部回这个码。 |
| `PIPE_METHOD_NOT_FOUND` | 否 | 管道两端 | 对端没有注册这个方法。 |
| `PIPE_INTERNAL` | 否 | 管道两端 | 被调方处理时抛了没归类的异常（不是 `PipeError`）。堆栈只进被调方日志，不过管道。 |
| `SIDECAR_HELLO_TIMEOUT` | 是 | 宿主握手 | spawn 后 30 s 内没收到 `hello`，替代原来等端口行的 `SIDECAR_PORT_TIMEOUT`。按原来的启动重试规则重试。 |
| `SIDECAR_READY_TIMEOUT` | 是 | 宿主握手 | 收到 `hello` 后 10 s 内没收到 `ready`，替代原来的 `/health` 轮询超时。 |
| `SIDECAR_PROTOCOL_MISMATCH` | 否 | 宿主握手 | `hello.protocol_version` 和宿主不一致，只会在开发时混用新旧构建出现，不重试。 |
| `SIDECAR_STARTUP_PIPE_CLOSED` | 是 | 宿主握手 | 握手（`hello` → `ready`）完成前管道就断了：sidecar 启动途中退出或崩溃。真源在 `src-tauri/src/sidecar/codes.rs`。替代原来的 `SIDECAR_PORT_READ_FAILED` / `SIDECAR_PORT_INVALID`（stdout 端口行读不到或不合法），按原来的启动重试规则重试。原来的 `SIDECAR_HEALTH_TIMEOUT` 由 `SIDECAR_READY_TIMEOUT` 替代，回环防串代的 `SIDECAR_LOOPBACK_STALE_PORT` 随回环客户端一起删除：请求按代际钉在某一代管道上，换代后回 `PIPE_PEER_GONE`。 |
| `COMPONENT_START_TIMEOUT` | 否 | sidecar 组件启动 | 组件 start 超过 5 s：`ready.components` 里先报这个码，不挡 `ready`；start 跑完后另发 `note{component.ready}` 补报。 |
| `UPSTREAM_AUTH_UNAVAILABLE` | 否 | 宿主 `net.upstream` | 请求带了 `auth`，但宿主没装代填实现（团队版一律如此）；或者鉴权描述查不到、Key 取不到、实现给的头名是协议头。最后一种情况另记 error 日志。 |
| `UPSTREAM_AUTH_SELF_SIGNED` | 否 | 宿主 `net.upstream`（Me） | 这种鉴权方式由组件自签，宿主不代填。 |
| `ORIGIN_NOT_TRUSTED` | 否 | 宿主 `net.upstream`（Me） | 目标 origin 不在这把 Key 的信任表或本机服务表里，带 origin。界面弹确认卡片；对话侧的处理沿用 Me 现有登记。 |
| `UPSTREAM_URL_INVALID` | 否 | 宿主 `net.upstream` | URL 解析不了、带用户名密码，或者不是 http(s)。 |
| `UPSTREAM_SCHEME_NOT_ALLOWED` | 否 | 宿主 `net.upstream` | 放行范围是 PublicHttpsOnly，却用了 http。 |
| `UPSTREAM_PRIVATE_ADDRESS` | 否 | 宿主 `net.upstream` | 放行范围是 PublicHttpsOnly，地址却落在回环或私网（RFC1918、CGNAT、ULA）。IP 字面量和域名解析结果都要判，带 origin。 |
| `UPSTREAM_PUBLIC_ADDRESS` | 否 | 宿主 `net.upstream` | 放行范围是 TrustedLocal，地址却落在公网（包括 Fake-IP 中转段），带 origin。 |
| `UPSTREAM_BLOCKED_ADDRESS` | 否 | 宿主 `net.upstream` | 链路本地、云元数据、未指定、广播、组播地址，以及未经解析的 Fake-IP 字面量。任何放行范围都拒绝，带 origin。 |
| `UPSTREAM_REQUEST_INVALID` | 否 | 宿主 `net.upstream` | `params` 不合规：方法不在允许列表（GET、HEAD、POST、PUT、PATCH、DELETE、OPTIONS）、头名头值非法、超时不是正整数、请求体超过 64 MiB。 |
| `UPSTREAM_CONNECT_FAILED` | 是 | 宿主 `net.upstream` | 还没拿到响应头就失败了：DNS 解析、建连、TLS 或发送请求。message 只带 origin 和错误链，不带路径和查询串。 |
| `UPSTREAM_READ_FAILED` | 是 | 宿主 `net.upstream` | 响应头已经发出，读响应体时连接出错。 |

origin 规范化用 `sidecar::upstream::origin::normalize`：scheme 和 host 转小写，去掉默认端口和路径，IDN 转成 punycode。信任表登记和放行判断用的是同一个函数。

`net.upstream` 的超时分两段：`connect_timeout_ms`（DNS 加建连，默认 15 s）和 `read_timeout_ms`（等响应头，以及两块响应体之间的空闲，默认 300 s），各自上限 1 小时，超时回 `PIPE_TIMEOUT`。整次请求不设总时限，要总时限就用帧的 `deadline_ms`。替代对齐稿 §3.4 里单一的 `timeout_ms`。

## 104. 本地模型核心（me_core，StablEdge Me D3b）

命令 `me_core_status` / `me_core_restart` / `me_core_key_set` / `me_core_key_delete` / `me_core_config_request` / `me_key_origins_list` / `me_key_origins_trust` / `me_key_origins_untrust`（`src-tauri/src/me_core/commands.rs`，两个形态都注册；状态事件见 `events.md` §2.77）。

组件化以后（对齐稿 v0.1 §9）：没有独立的核心进程，MH 组件跑在 sidecar 里，宿主经 sidecar 的私有管道调它（`me.config.request` / `me.core.reinit` / `me.audio.transcribe`）。`failed { code }` 的码来自组件的初始化结果（如 `ME_CORE_DB_TOO_NEW`：core.db 来自更新的版本，界面提示升级、不给「重试」）或管道层（sidecar 停下且不再重启），不在本表。管道层自己的超时、断开等码原样透传。`me_core_key_set` 只写钥匙串，明文不交给任何进程（发上游时宿主出口现取）；写完按组件 status 的 `effective_origin` 登记地址（D10），登记失败只记宿主日志（`ME_CORE_ORIGIN_TRUST_FAILED`），不让命令失败。入参不合法沿用 `VALIDATION_FAILED`，写命令的账号作用域沿用 scope guard 的码。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `ME_CORE_UNAVAILABLE` | 否 | 团队版里除 `me_core_status` 外的七条命令 | 本形态没有本地核心。`me_core_status` 不报错，回 `{ state: "unavailable" }`。 |
| `ME_CORE_NOT_READY` | 是 | `me_core_config_request`、Me 的语音转写 | sidecar 管道还没接上（启动中、重启中或已停下）。等 `me_core_status_changed` 变成 `ready` 再调。 |
| `ME_CORE_ROUTE_NOT_ALLOWED` | 否 | `me_core_config_request` | 方法 + 路径没命中宿主白名单（`me_core/config_proxy.rs::ALLOWED`），或路径参数不是单个安全路径段。Key 增删、来源信任表永远不在白名单里（后者走 `me_key_origins_*`）。 |
| `ME_CORE_BAD_REPLY` | 否 | `me_core_config_request` | 组件的回复不是 `{status, body}`。 |
| `ME_KEY_ORIGINS_INVALID` | 否 | `me_key_origins_trust` / `_untrust` | `key_ref` 不是 `keychain:<provider>/<slot>`，或地址不在 1～20 个、不是不带账号的 http/https 地址，或一把 Key 的地址超过 64 个。 |
| `ME_KEY_ORIGINS_STORE_FAILED` | 否 | `me_key_origins_*`、`me_core_key_delete` | 宿主的 `me-core/host-origins.json` 读写失败，或文件损坏 / 版本不认识（损坏的文件不覆盖）。`key_delete` 时钥匙串已删。 |
| `ME_CORE_KEY_LOCATOR_INVALID` / `ME_CORE_KEY_REGISTRY_UNAVAILABLE` | 否 | `me_core_key_set` / `_delete` | 当前账号作用域下拼不出钥匙串条目，或凭据登记表打不开。 |
| `ME_CORE_KEY_STORE_FAILED` / `ME_CORE_KEY_DELETE_FAILED` | 否 | `me_core_key_set` / `_delete` | 写入或删除钥匙串失败（系统钥匙串拒绝等）。 |

「地址未确认」（D12b，对齐稿 v0.2 §2.12）：核心对没放行的 Key 回 503 `ORIGIN_NOT_TRUSTED`（`retryable=false`），供应商 / Key 的 `status` 为 `pending_trust`。

- 对话错误条：`ORIGIN_NOT_TRUSTED` 登记在 `entities/errors/dabAccountGateErrorCatalog.ts`，文案 `errors.codes.originNotTrusted`（去「设置 › 模型与供应商」信任地址），`retryMode=none` + `manualRetry`，暂停预发送队列，不锁推理（换别家模型仍可用）。语音另走 `VOICE_ASR_ORIGIN_NOT_TRUSTED`。
- 设置页：状态文案 `meCore.provider.status.pending_trust`「地址未确认」。核心列出 `last_error.blocked[]` 时逐条「信任这个地址」；没列出（老核心、或 Key 是核心没在跑时保存的，D10 没登记上）时按供应商的 `effective_origin` 给整组确认（`meProviderSetup.ts::trustProviderOrigin`，地址取自核心，界面不推断）；连 `effective_origin` 都没有时只提示 `meCore.provider.trustNoOrigin`。信任接口幂等，失败了原样再点即可，不自动重试。
- 单 Key 测试：白名单加 `POST /v1/config/providers/{id}/keys/{key_ref}/test`（第 6 段须解码成 `keychain:<provider>/<slot>`），设置页「更换 Key」保存后只测这一把。

出口代填（对齐稿 v0.1 §3.4、§9.3）：Me 在 sidecar 启动前把 `me_core::upstream_authority` 装进 §103 的扩展点，按 `host-origins.json` 两张表和 MH 随包的 `me-data` 判断（`me_core::upstream_policy`，先判信任再取 Key）。§103 里标「Me」的 `ORIGIN_NOT_TRUSTED`、`UPSTREAM_AUTH_SELF_SIGNED` 归 Me 所有，只由这里产出；地址表坏了或 `me-data` 不可用时带 Key 的请求回 `UPSTREAM_AUTH_UNAVAILABLE`。错误条文案见 `src/features/me-core/meErrorText.ts`。

| code | 可重试 | 出处 | 说明 |
| --- | --- | --- | --- |
| `UPSTREAM_AUTH_PLACEMENT_UNSUPPORTED` | 否 | MH 组件（Me） | 请求的 URL 或某个头里还留着 Key 占位，而那里不是任何 `auth_style` 描述的代填位置。组件发出前自己拒绝，请求不到宿主；界面提示换模型。 |
