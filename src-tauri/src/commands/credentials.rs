//! `credential_*` 域命令：前端与宿主权威凭据 broker 的唯一接口。
//!
//! # 职责边界
//!
//! 交互式登录仍在前端（要弹 UI、处理实名与企业选择）。但登录**一旦成功**，前端
//! 就通过 [`credential_session_install`] 把整份会话移交宿主，此后：
//!
//! - 所有 token 轮转（`refresh` / `switch_company`）由宿主独占；
//! - 前端自己发 REST 请求时经 [`credential_token_ensure`] 同步取一份有效 token，
//!   不再缓存、不再自行判断过期；
//! - Sidecar 经 Security Gateway 的租约路由取凭据，与前端走同一个 broker。
//!
//! 这样"谁持有最新 token"只有一个答案。旧设计里前端、宿主、Sidecar 各持一份副本
//! 并靠异步推送对齐，那个对齐窗口就是流式 401 的来源。

use crate::commands::error::CommandResult;
use crate::commands::error::SerializableError;
#[cfg(feature = "gui")]
use crate::credentials::TokenScope;
use crate::credentials::{LeaseError, LeaseRequest};
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

#[path = "credentials_install.rs"]
mod install;
#[path = "credentials_keyring.rs"]
pub(crate) mod session_keyring;
#[path = "credentials_views.rs"]
mod views;
pub use views::{CredentialSessionPayload, CredentialSessionView, CredentialTokenView};
#[path = "credentials_session.rs"]
mod session;
pub use session::{credential_session_install_inner, credential_session_revoke_inner};

/// `credential_*` 域的统一失败 code 前缀。
///
/// 直接复用 [`LeaseError::code`] 的稳定值，使前端只需认识一套 code——宿主命令与
/// Security Gateway 租约路由报出的是同一批分类。
mod codes {
    /// 会话移交本身失败（参数缺失等），与租约签发失败区分。
    pub const SESSION_INVALID_ARGUMENT: &str = "CREDENTIAL_SESSION_INVALID_ARGUMENT";
}

/// 把登录 / 切企业得到的完整会话移交宿主，宿主从此独占轮转。
///
/// 返回新的 `authContextId`。前端应把它随长任务一起带着，后续申请凭据时回填，以
/// 便宿主在用户中途登出或切账号时明确拒绝，而不是让任务静默落到新身份下继续跑。
///
/// Linux 上会话必须存进系统钥匙串：存不了（没有存处、锁着、写了读不回）就拒绝这次登录，
/// 报 `AUTH_KEYRING_UNAVAILABLE` / `AUTH_KEYRING_LOCKED`，不改存到别处。终端版存文件的宿主例外：
/// 写不进文件时 `KeyringSessionSink::persist` 不报错（见 `security::keyring::unsaved_session`），
/// 本次登录留在内存里，`auth.status` 明说没存下。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn credential_session_install(
    state: State<'_, AppState>,
    payload: CredentialSessionPayload,
) -> CommandResult<CredentialSessionView> {
    credential_session_install_inner(&state, payload).await
}

/// 会话装上了却没存进钥匙串：不留这份会话，本地撤掉并通知服务端作废，用户留在登录页看到
/// 原因。不走 `revoke_and_abort`：这不是用户主动登出，不清企业脚本密钥。
async fn reject_unpersisted(state: &AppState, detail: String) -> SerializableError {
    let reason = install::REVOKE_NOT_PERSISTED;
    if state.credential_broker.revoke(reason, true).await.is_some() {
        abort_active_streams(state, reason).await;
    }
    install::not_persisted_error(detail)
}

/// 发账号密码之前问一句钥匙串存得了会话吗（终端版桥登录用）：同 [`credential_session_install`]
/// 里的只读探测，不弹解锁框；不要求会话落盘的平台直接 `Ok`。
pub(crate) async fn ensure_session_storable(state: &AppState) -> CommandResult<()> {
    install::ensure_storable(state.keyring.clone()).await
}

/// 撤销当前会话（登出、切账号）。
///
/// 同时取消该上下文下所有在跑的 Agent 流——留着它们只会在下一次申请凭据时被拒，
/// 用户看到的是"任务莫名失败"而不是"任务已随登出停止"。
///
/// `notifyServer` 默认为真：用户主动登出时应当同时撤销服务端的该设备 session
/// family。仅在"本地清理但保留服务端会话"的场景（如切企业）才传 `false`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn credential_session_revoke(
    state: State<'_, AppState>,
    reason: Option<String>,
    notify_server: Option<bool>,
) -> CommandResult<()> {
    credential_session_revoke_inner(&state, reason, notify_server).await
}

/// 切换当前会话的企业上下文。
///
/// 前端只传目标企业标识，token 交换与落盘全在宿主完成——前端没有 refresh token，
/// 无法在 user token 恰好过期时自己完成切换。
///
/// 返回前会先取消旧企业上下文下所有在跑的流：让长任务的后续轮次继续用新企业的凭据
/// 跑下去，等于把一次对话的一部分记到了另一家公司名下。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn credential_company_switch(
    state: State<'_, AppState>,
    company_user_uuid: String,
    company_uuid: Option<String>,
) -> CommandResult<CredentialSessionView> {
    let snapshot = state
        .credential_broker
        .switch_company(&company_user_uuid, &company_uuid.unwrap_or_default())
        .await
        .map_err(lease_command_error)?;
    abort_active_streams(&state, "company switched").await;
    Ok(snapshot.into())
}

/// 读取当前凭据会话的展示状态。未登录时返回 `None`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn credential_session_get(
    state: State<'_, AppState>,
) -> CommandResult<Option<CredentialSessionView>> {
    Ok(current_session(&state).await)
}

/// 强制做一次 `op=refresh` 并按响应重新判定 `mustChangePassword`（Q-91）。
///
/// 前端改密成功后调用：清除「需要改密」标志只认 refresh 响应里的 `false`，前端
/// 不能自己宣布已改密。返回刷新后的会话视图。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn credential_session_refresh(
    state: State<'_, AppState>,
) -> CommandResult<CredentialSessionView> {
    let snapshot = state
        .credential_broker
        .refresh_session()
        .await
        .map_err(lease_command_error)?;
    Ok(snapshot.into())
}

/// 同步取一份满足最小 TTL 的凭据，供前端自己的 REST 调用使用。
///
/// 取代前端旧的 `ensureFreshToken()`：判定与刷新都发生在宿主，因此前端不可能"以为
/// 自己的 token 还新鲜"。必要时本调用会阻塞直到刷新完成，或返回结构化失败。
///
/// `userFirst` 为真时返回 user-first token（userbackend 的 `op` 接口只认它）；否则返回
/// 访问 DAB 用的有效 token。两者不能混用：userbackend 会拒绝企业 token，DAB 会拒绝
/// 个人 token，而两种拒绝都表现为一次难以定位的 401/403。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn credential_token_ensure(
    state: State<'_, AppState>,
    minimum_ttl_seconds: Option<i64>,
    user_first: Option<bool>,
) -> CommandResult<CredentialTokenView> {
    let lease = state
        .credential_broker
        .ensure_lease(LeaseRequest {
            auth_context_id: None,
            company_uuid: None,
            minimum_ttl_secs: minimum_ttl_seconds,
            scope: if user_first.unwrap_or(false) {
                TokenScope::UserFirst
            } else {
                TokenScope::Effective
            },
        })
        .await
        .map_err(lease_command_error)?;
    Ok(CredentialTokenView {
        token: lease.token,
        auth_context_id: lease.auth_context_id,
        generation: lease.generation,
        company_uuid: lease.company_uuid,
        expires_at: lease.expires_at,
    })
}

async fn current_session(state: &AppState) -> Option<CredentialSessionView> {
    state
        .credential_broker
        .snapshot()
        .await
        .map(CredentialSessionView::from)
}

/// 会话装好后把落盘的模型指派补推给 sidecar 一次（后台执行，不阻塞登录）。
///
/// sidecar 启动时的那次恢复常发生在登录之前，会因拿不到模型目录被整份拒绝；这里是
/// 唯一的补推点，每次安装会话只触发一次，失败只记日志、不重试。sidecar 未就绪时跳过：
/// 它就绪时自己会恢复。
async fn repush_model_assignments(state: &AppState) {
    let Some(generation) = *state.sidecar_generation.read().await else {
        return;
    };
    let user_root = state.user_root();
    crate::runtime::spawn_background(async move {
        crate::commands::agent::model_assignments_store::repush_after_credential_session(
            generation, &user_root,
        )
        .await;
    });
}

/// 撤销会话并取消其名下所有在跑的流。
///
/// 撤销先于取消：先让 broker 停止签发，任何仍在推进的流下一次申请凭据时就已经拿
/// 不到租约，不会因为取消信号的传播延迟而多跑一轮。
async fn revoke_and_abort(state: &AppState, reason: &str, notify_server: bool) {
    if state
        .credential_broker
        .revoke(reason, notify_server)
        .await
        .is_some()
    {
        abort_active_streams(state, reason).await;
    }
    // 用户主动登出：sealed 脚本密文与本机脚本密钥一并清掉，下次登录按安装事实重拉。
    // 切企业 / 仅本地清理（notify_server=false）不清：密钥槽按账号 + 设备定位，与企业无关。
    // sealed 脚本仓只属于团队版。
    #[cfg(not(feature = "me"))]
    if notify_server {
        let vault = state.enterprise_scripts.clone();
        if let Err(error) = tokio::task::spawn_blocking(move || vault.reset())
            .await
            .map_err(|e| e.to_string())
            .and_then(|inner| inner.map_err(|e| e.to_string()))
        {
            tracing::warn!(
                error = %crate::security::redaction::redact_display(error),
                "enterprise script vault reset on logout failed"
            );
        }
    }
}

/// 取消所有在跑的 Agent 流。
///
/// 凭据上下文一变（登出、切账号、切企业）就必须取消：留着它们只会在下一次申请凭据
/// 时被拒，用户看到的是"任务莫名失败"而不是"任务已随上下文切换停止"。
async fn abort_active_streams(state: &AppState, reason: &str) {
    let slots = state.stream_abort.write().await.cancel_all();
    if slots.is_empty() {
        return;
    }
    let count = slots.len();
    for slot in slots {
        crate::commands::agent::abort::abort_slot(slot).await;
    }
    tracing::info!(
        "credential context changed (reason={reason}), cancelled {count} active stream(s)"
    );
}

/// 把租约错误翻成前端可路由的命令错误。
///
/// `retryable` 必须忠实透传：把临时故障标成不可重试会让用户被无谓踢回登录页，反之
/// 会让已失效的会话陷入无意义的重试循环。
fn lease_command_error(error: LeaseError) -> SerializableError {
    if error.retryable() {
        SerializableError::retryable(error.code(), error.to_string())
    } else {
        SerializableError::new(error.code(), error.to_string())
    }
}

#[cfg(test)]
#[path = "credentials_tests.rs"]
mod tests;
