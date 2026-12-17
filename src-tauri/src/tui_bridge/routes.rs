//! 按方法族分派到子模块（`connection.rs` 的 `dispatch` 先问这里，没认下的再走它自己的逐条分派）。
//!
//! 每一族自己声明认哪些方法（`handles` 或前缀常量）、自己分派，这里只按顺序问一遍。加一族：在
//! 链尾加一条 `else if <族>::handles(method)`，`connection.rs` 不用改。顺序有讲究：授权（`mcp.oauth.*`、
//! `cli.login.*`）排在管理面（`mcp.*`、`cli.*`）前面，界面偏好（`settings.ui_pref.set`）排在只读设置
//! （`settings.` 前缀）前面；各族认的方法不能与 `connection.rs` 里逐条分派的方法名重叠。

use std::sync::Arc;

use serde_json::Value;

use super::connection::Connection;
use super::protocol::{methods, BridgeResult};
use super::{
    account_dispatch, account_gate, confirm, data_recovery, focus, folders, git, manage, me_core,
    media, memory_admin, oauth, office, projects, reset_data, settings, settings_write, storage,
    subagent_branches, task_draft, task_methods, task_review, threads_manage, ui_prefs,
    ui_prefs_set,
};

/// 归某一族的方法：交给那一族分派并返回结果；哪一族都不认时 `None`。
pub(super) async fn dispatch(
    conn: &Arc<Connection>,
    method: &str,
    params: &Value,
) -> Option<BridgeResult> {
    // 握手仍由 `connection.rs` 应答，这里只报一声用户在场（推送被挤下线后的重连时机，`sync::push::replaced`）。
    if method == methods::HELLO {
        crate::team_sync::on_tui_hello();
    }
    // 账号这一簇（登录、选企业、办公室与团队、账号服务）经登记点；StablEdge Me 一个不认，落到未知方法。
    if account_gate::handles(method) {
        return Some(account_gate::dispatch(conn, method, params).await);
    }
    // 本地模型核心 `me.*`：只有 StablEdge Me 认。
    if me_core::handles(method) {
        return Some(me_core::dispatch(method, params).await);
    }
    let reply = if threads_manage::handles(method) {
        threads_manage::dispatch(method, params).await
    } else if method.starts_with(focus::METHOD_PREFIX) {
        focus::dispatch(conn, method, params).await
    } else if oauth::handles(method) {
        oauth::dispatch(conn, method, params).await
    } else if ui_prefs::handles(method) {
        ui_prefs_set::set(params)
    } else if settings_write::handles(method) {
        // 精确认领的写方法，必须排在认 `settings.` 前缀的只读族前面。
        settings_write::dispatch(method, params).await
    } else if settings::handles(method) {
        settings::dispatch(method, params).await
    } else if manage::handles(method) {
        manage::dispatch(conn, method, params).await
    } else if confirm::handles(method) {
        confirm::dispatch(conn, method, params).await
    } else if account_dispatch::handles(method) {
        account_dispatch::dispatch(conn, method, params).await
    } else if office::handles(method) {
        office::dispatch(method, params).await
    } else if media::handles(method) {
        media::dispatch(conn, method, params).await
    } else if git::handles(method) {
        git::dispatch(method, params).await
    } else if subagent_branches::handles(method) {
        subagent_branches::dispatch(method, params).await
    } else if task_review::handles(method) {
        task_review::dispatch(method, params).await
    } else if manage::issues::handles(method) {
        manage::issues::dispatch(conn, method, params).await
    } else if projects::handles(method) {
        projects::dispatch(method, params).await
    } else if task_methods::handles(method) {
        task_methods::dispatch(method, params).await
    } else if task_draft::handles(method) {
        task_draft::dispatch(method, params).await
    } else if data_recovery::handles(method) {
        data_recovery::dispatch(method, params).await
    } else if reset_data::handles(method) {
        reset_data::dispatch(method, params).await
    } else if memory_admin::handles(method) {
        memory_admin::dispatch(method, params).await
    } else if storage::handles(method) {
        storage::dispatch(method, params).await
    } else if super::forge_platform::handles(method) {
        super::forge_platform::dispatch(method, params).await
    } else if manage::browser::handles(method) {
        manage::browser::dispatch(method, params).await
    } else if folders::handles(method) {
        folders::dispatch(method, params).await
    } else {
        return None;
    };
    Some(reply)
}
