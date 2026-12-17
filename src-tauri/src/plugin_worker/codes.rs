//! 插件 Worker 宿主专用方法、全局服务档位（`PLUGIN_SERVICE_POLICY_*`）与对话内「继续」卡片
//! （`plugin_control_*`）的错误码。
//! 登记见 `docs/error-codes.md` §31。

/// 方法在 manifest `workers[].host_only_methods` 里，但调用来源不是宿主
/// （`WorkerCaller.origin != host`）。Agent、界面、渠道、事件、触发器都会得到这个码。
pub const PLUGIN_WORKER_HOST_ONLY_METHOD: &str = "PLUGIN_WORKER_HOST_ONLY_METHOD";

/// Worker 在 manifest 声明的 `isolation` 与本次请求的执行档位对不上：`dev_unrestricted`
/// 只接受 unrestricted，`sandboxed_plugin` 不接受 unrestricted。broker 返回时带
/// `:detail`，写明 Worker 声明的 isolation、它要求的档位和实际请求的档位；
/// 授权侧（`worker_policy_grants`）返回裸码。
pub const PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH: &str = "PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH";

/// 宿主通知类调用（`control.turn_end` / `control.status` / `control.resume`）走
/// "仅在已运行时调用"：目标 Worker 进程不在、已退出或未握手时不拉起，直接返回此码。
/// 不计崩溃预算、不改运行态记录。
pub const PLUGIN_WORKER_NOT_RUNNING: &str = "PLUGIN_WORKER_NOT_RUNNING";

/// 宿主通知 `control.turn_end` 在 [`crate::plugin_worker::control::TURN_END_LOCK_TIMEOUT`]
/// 内没拿到 Worker 进程槽位锁（另一个调用正占着），本次通知放弃、不重试。
/// 只在宿主内部出现，不回给 Agent。
pub const PLUGIN_WORKER_SLOT_BUSY: &str = "PLUGIN_WORKER_SLOT_BUSY";

/// 带 `service_id` 的调用传入的 policy 高于全局服务 manifest 声明的 `execution_policy`
/// （未声明按 sandbox，档位 sandbox < trusted < unrestricted）。在拉起服务进程之前拒绝，
/// 带 `:detail` 写明请求档位与声明档位。登记见 `docs/error-codes.md` §31。
pub const PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED: &str = "PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED";

/// 全局服务声明了 unrestricted（本电脑模式），但用户没有给「调用方插件 Worker + 该服务」
/// 授权（`plugin_worker_grant` 里 `permission='service_policy'`、`scope_id=service_id`），
/// 或授权已撤销。A 插件的授权不覆盖 B 插件。带 `:detail` 写明服务与调用方。
pub const PLUGIN_SERVICE_POLICY_NOT_GRANTED: &str = "PLUGIN_SERVICE_POLICY_NOT_GRANTED";

/// 宿主自检：即将拉起或复用的全局服务进程档位与服务声明对应的运行档不一致
/// （例如判定后服务被换成另一版本）。拒绝调用并记 error 日志，不应在正常流程出现。
pub const PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH: &str = "PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH";

/// 调用方没有该能力的授权（授权行缺失或已撤销），或该能力在工作室预览里不提供。
/// 预览的拒绝带 `:detail`，detail 固定为 [`STUDIO_PREVIEW_UNAVAILABLE`]。
pub const PLUGIN_WORKER_PERMISSION_DENIED: &str = "PLUGIN_WORKER_PERMISSION_DENIED";

/// 预览里不提供的能力的拒绝说明，与前端预览桥 `studioPreviewBridgeHandler.ts` 同一句。
pub const STUDIO_PREVIEW_UNAVAILABLE: &str = "unavailable in studio preview";

/// 调用方绑定与声明对不上：插件 / 版本 / Worker 不存在；工作室预览没有有效登记、实例 id
/// 不属于预览、版本或 Worker 对不上时也是这个码（broker 正式路径仍散写同一取值）。
/// 调用方自报确认专用保留 id（`STUDIO_PREVIEW_CONFIRM_PLUGIN_ID`）时，broker 入口直接返回它。
pub const PLUGIN_WORKER_BINDING_INVALID: &str = "PLUGIN_WORKER_BINDING_INVALID";
/// Worker 只在 v3 manifest 里声明，非 v3 的清单调用 Worker 返回此码。
pub const PLUGIN_WORKER_V3_REQUIRED: &str = "PLUGIN_WORKER_V3_REQUIRED";

/// `host.kv.*` 的 `key`、`prefix` 或 `cursor` 不合规：长度 1–128 字节、只含
/// `[A-Za-z0-9._-]`（`prefix` 可为空串）。返回带 `:detail`。
pub const PLUGIN_WORKER_KV_KEY_INVALID: &str = "PLUGIN_WORKER_KV_KEY_INVALID";
/// `host.kv.*` 读写本地库失败，或库里存的值不是合法 JSON。返回带 `:detail`。
pub const PLUGIN_WORKER_KV_STORAGE_FAILED: &str = "PLUGIN_WORKER_KV_STORAGE_FAILED";
/// `host.agent.context.get` 拿不到上下文：这次调用不是 Agent 发起的，或 Agent 调用时没带齐
/// 界面绑定（workspace_id / workspace_instance_id / snapshot_version / skill_name），或绑定的
/// 界面会话已关闭、过期、不再获授 `agent.context`。返回带 `:detail`。
pub const PLUGIN_WORKER_CONTEXT_UNAVAILABLE: &str = "PLUGIN_WORKER_CONTEXT_UNAVAILABLE";

/// `plugin_control_resume`：该对话还有一轮在跑，等它结束再点「继续」。
pub const PLUGIN_CONTROL_THREAD_BUSY: &str = "PLUGIN_CONTROL_THREAD_BUSY";
/// `plugin_control_resume`：卡片已失效（宿主表里没有、超过 TTL、插件答复不可继续，
/// 或拿不到插件答复）。
pub const PLUGIN_CONTROL_RESUME_EXPIRED: &str = "PLUGIN_CONTROL_RESUME_EXPIRED";
/// `plugin_control_resume`：卡片不属于请求里的对话。
pub const PLUGIN_CONTROL_CARD_THREAD_MISMATCH: &str = "PLUGIN_CONTROL_CARD_THREAD_MISMATCH";
