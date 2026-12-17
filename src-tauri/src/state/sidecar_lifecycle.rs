//! sidecar 生命周期状态机。
//!
//! 设计目标（对应评审反馈 §1 / §2）：
//!
//! - **冷启动不丢信号**：Tauri 事件是"瞬时"的，宿主 `emit` 早于前端 `listen`
//!   是常态。单纯靠事件流会使前端在极端时序下永远拿不到 ready/failed。
//!   引入本状态机后，宿主任一时刻都有一个**可查询的权威快照**，前端首次
//!   挂载时主动 `invoke` 一次 `sidecar_lifecycle_state` 即可补齐。
//!
//! - **避免"假 ready"**：sidecar 进程 spawn + `/health` 通过只是最低门槛，
//!   宿主还必须至少把用户目录 scope 推下去（`/api/v1/settings/scope` 返回 2xx），
//!   sidecar 才具备处理请求的基本条件。因此 `Ready` 的**精确契约**是：
//!
//!   > "sidecar 进程 healthy **且** scope 推送成功（2xx）"
//!
//!   仅此两项构成 `Ready` 的**必要与充分条件**。`post_sidecar_init` 里的
//!   另外两步——`/api/v1/skills/reload` 与 `pull_sidecar_skills_to_db`——属
//!   **降级项**：失败只表示技能集合为空，sidecar 的对话流程仍可用，因此
//!   走 `tracing::warn!`，不阻塞 `Ready`。
//!
//!   这样切是为了避免两种反模式：
//!     - 把 reload/sync 也升级为致命，会让局部故障阻断整个启动路径；
//!     - 不检查 scope 推送的 HTTP 状态码，sidecar 500 会被当成推送成功。
//!
//!   任何新增的"致命后置步骤"必须先更新本契约与 `PostInitError` 构造点，
//!   同时在 `docs/events.md` §2.3 的 Ready 定义里显式登记。
//!
//! - **语义稳定**：字段与 `commands::error::SerializableError` 对齐，未来
//!   P3-1 把 `SidecarManager::start` 错误结构化后只需细分 `code`，状态机
//!   形状不变。
//!
//! **状态迁移规则**：
//!
//! ```text
//! Unknown ──► Ready { generation }            // SidecarManager::start 成功 + scope 推送 2xx
//!         └► Failed { code, ... }       // start 失败 或 scope 推送失败（transport / 非 2xx）
//! Ready ──► Restarting { attempt }             // 这一代自己退出（崩溃 / 被杀），预算内自动重启
//!       └► Failed { SIDECAR_EXITED_UNEXPECTEDLY } // 预算用完，等用户手动重试
//! Restarting ──► Ready / Failed               // 重启走同一套 start + post-init
//! ```
//!
//! 注意：reload / sync 失败**不会**触发迁移（仍停在 `Ready`），契约真相源仅此一处。
//!
//! 自动重启（对齐稿 §10 第 4 条，用户 12-10 定）：预算见 `state::sidecar_runtime::auto_restart`。
//! `Restarting` 期间主界面不卸载（不同于 `Unknown` 的启动等待画面），在途对话流按
//! `PIPE_PEER_GONE` 结束、不自动重放。

use serde::Serialize;

/// sidecar 生命周期状态快照。
///
/// 序列化为 tagged union（`{ "status": "ready", "generation": 12345 }`），避免前端
/// 靠字段 truthiness 猜状态。
#[derive(Debug, Clone, Serialize, PartialEq, Eq, specta::Type)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SidecarLifecycle {
    /// 还未得到 sidecar 启动结果。**前端首次挂载时最可能看到**。
    Unknown,

    /// sidecar 已满足 `Ready` 契约：进程 healthy **且** `/api/v1/settings/scope`
    /// 推送返回 2xx。可正常接流量；skills 集合可能因 reload/sync 失败而为空，
    /// 但不阻塞本态。
    Ready { generation: u64 },

    /// 上一代意外退出，宿主正在自动重启；`attempt` 是预算窗口内的第几次（从 1 起）。
    Restarting { attempt: u32 },

    /// sidecar 启动或后置初始化失败。`retryable` 语义与 `SerializableError` 对齐。
    Failed {
        code: String,
        message: String,
        retryable: bool,
    },
}

impl SidecarLifecycle {
    /// 初始态工厂；`AppState::initialize` 构造 state 时用。
    pub fn unknown() -> Self {
        SidecarLifecycle::Unknown
    }

    /// 构造 `Ready` 终态。
    pub fn ready(generation: u64) -> Self {
        SidecarLifecycle::Ready { generation }
    }

    /// 构造 `Restarting`。
    pub fn restarting(attempt: u32) -> Self {
        SidecarLifecycle::Restarting { attempt }
    }

    /// 构造 `Failed` 终态；`code` 必须稳定机读，`retryable` 给前端 UI 决策。
    pub fn failed(code: impl Into<String>, message: impl Into<String>, retryable: bool) -> Self {
        SidecarLifecycle::Failed {
            code: code.into(),
            message: message.into(),
            retryable,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialize_unknown_emits_status_tag_only() {
        let json = serde_json::to_value(SidecarLifecycle::unknown()).unwrap();
        assert_eq!(json, serde_json::json!({ "status": "unknown" }));
    }

    #[test]
    fn serialize_ready_includes_port() {
        let json = serde_json::to_value(SidecarLifecycle::ready(18731)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "status": "ready", "generation": 18731 })
        );
    }

    #[test]
    fn serialize_restarting_carries_attempt() {
        let json = serde_json::to_value(SidecarLifecycle::restarting(2)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "status": "restarting", "attempt": 2 })
        );
    }

    #[test]
    fn serialize_failed_aligns_with_serializable_error_fields() {
        let json = serde_json::to_value(SidecarLifecycle::failed(
            "SIDECAR_START_FAILED",
            "spawn failed",
            true,
        ))
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "status": "failed",
                "code": "SIDECAR_START_FAILED",
                "message": "spawn failed",
                "retryable": true,
            })
        );
    }
}
