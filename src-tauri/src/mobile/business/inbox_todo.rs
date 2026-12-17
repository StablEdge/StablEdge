//! 在手机上接入 / 拒绝待办（系统通知方案 D9，配对方案 §6.23）：`todo.accept {id}`、
//! `todo.reject {id, reason?}`。走电脑上「接入」「拒绝」同一条路（`issue_intake_decide`）：
//!
//! - 接入用 [`IntakeAcceptInput::default`]，等于电脑上什么都不改直接点「接入」：标题、档位、负责人都取
//!   建议值，建议负责人是新开对话时照样先建对话；`allow_exec` 恒为假，手机永远不放开执行。
//!   成功回 `{issue_id, title}`，`title` 是建好的任务的标题；
//! - 拒绝的原因可省略或为空，超长按电脑上同一上限截断，并回复给来源；成功回 `{}`；
//! - 条目不存在或已处理回 `not_found`；作用域复核没过、默认值在电脑上也接入不了回 `rejected`；
//!   写库失败回 `internal`。处理成功后待接入的变化照常叫醒 `inbox.changed`。
use serde_json::{json, Value};

use super::headless::ack::{code, str_of, Ack, Fail};
use crate::commands::error::SerializableError;
use crate::commands::issue_intake_decide as decide;
use crate::issues::codes::{ISSUE_INTAKE_DECIDED, ISSUE_INTAKE_NOT_FOUND, ISSUE_STORE_FAILED};
use crate::issues::intake::types::IntakeAcceptInput;
use crate::state::AppState;

mod field {
    pub const ID: &str = "id";
    pub const REASON: &str = "reason";
    pub const ISSUE_ID: &str = "issue_id";
    pub const TITLE: &str = "title";
}

mod msg {
    pub const BAD_ID: &str = "id must be a non-empty string";
    pub const GONE: &str = "no such pending to-do";
    pub const REFUSED: &str = "desktop refused this to-do";
    pub const FAILED: &str = "desktop could not handle this to-do";
    pub const NO_SCOPE: &str = "desktop account is not ready";
}

fn id_of(body: &Value) -> Result<String, Fail> {
    match body.get(field::ID).and_then(Value::as_str) {
        Some(id) if !id.trim().is_empty() => Ok(id.to_owned()),
        _ => Err(Fail::new(code::BAD_REQUEST, msg::BAD_ID)),
    }
}

/// 宿主错误换成回执码：找不到或已处理 → `not_found`，写库失败 → `internal`，其余 → `rejected`。
fn refusal(error: SerializableError) -> Fail {
    tracing::info!(code = %error.code, "mobile todo decision refused");
    match error.code.as_str() {
        ISSUE_INTAKE_NOT_FOUND | ISSUE_INTAKE_DECIDED => Fail::new(code::NOT_FOUND, msg::GONE),
        ISSUE_STORE_FAILED => Fail::new(code::INTERNAL, msg::FAILED),
        _ => Fail::new(code::REJECTED, msg::REFUSED),
    }
}

pub(super) async fn accept(state: &'static AppState, body: &Value) -> Ack {
    let id = id_of(body)?;
    let token = state
        .issue_account_scope_token()
        .ok_or_else(|| Fail::new(code::REJECTED, msg::NO_SCOPE))?;
    let item = decide::accept(state, id, IntakeAcceptInput::default(), &token)
        .await
        .map_err(refusal)?;
    let issue_id = item
        .issue_id
        .ok_or_else(|| Fail::new(code::INTERNAL, msg::FAILED))?;
    let title = issue_title(state, issue_id.clone())
        .await
        .ok_or_else(|| Fail::new(code::INTERNAL, msg::FAILED))?;
    Ok(json!({ field::ISSUE_ID: issue_id, field::TITLE: title }))
}

pub(super) async fn reject(state: &'static AppState, body: &Value) -> Ack {
    let id = id_of(body)?;
    let reason = str_of(body, field::REASON).to_owned();
    let token = state
        .issue_account_scope_token()
        .ok_or_else(|| Fail::new(code::REJECTED, msg::NO_SCOPE))?;
    decide::reject(state, id, reason, &token)
        .await
        .map_err(refusal)?;
    Ok(json!({}))
}

/// 建好的任务的最终标题（读 user 库，阻塞）。
async fn issue_title(state: &'static AppState, issue_id: String) -> Option<String> {
    let root = state.user_root();
    crate::runtime::spawn_blocking(move || {
        let conn = crate::issues::store::open(&root).ok()?;
        let now = crate::issues::store::now_ms();
        crate::issues::rows::get(&conn, &issue_id, now)
            .ok()
            .map(|row| row.record.title)
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_must_be_non_empty_strings() {
        assert_eq!(id_of(&json!({ "id": "i1" })).unwrap(), "i1");
        for body in [json!({}), json!({ "id": 1 }), json!({ "id": " " })] {
            assert_eq!(id_of(&body).unwrap_err().code, code::BAD_REQUEST);
        }
    }

    #[test]
    fn host_errors_map_to_ack_codes() {
        let of = |c: &str| refusal(SerializableError::new(c, "x")).code;
        assert_eq!(of(ISSUE_INTAKE_NOT_FOUND), code::NOT_FOUND);
        assert_eq!(of(ISSUE_INTAKE_DECIDED), code::NOT_FOUND);
        assert_eq!(of(ISSUE_STORE_FAILED), code::INTERNAL);
        assert_eq!(of("SCOPE_STALE"), code::REJECTED);
        assert_eq!(of("ISSUE_TIER_NOT_GRANTABLE"), code::REJECTED);
    }
}
