//! 「手机新建待办」查同事目录的登记点（StablEdge Me D12b，同 `team_phone_exec`）：同事目录走同事转发的
//! 宿主核心（导出时随清单剥掉），只属于团队版。个人版不连 UB、没有同事目录，恒回「个人」。

use serde_json::Value;

use crate::state::AppState;

/// `todo.form` 回执里 `colleague_reason` 的取值（配对方案 §6.25）。
mod reason {
    pub const PERSONAL: &str = "personal";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const UNAVAILABLE: &str = "unavailable";
}

/// 同事目录第一页（或按关键词搜）；失败不让整张表单失败，给原因。
#[cfg(not(feature = "me"))]
pub(crate) async fn colleague_list(
    state: &'static AppState,
    keyword: &str,
) -> (Vec<Value>, Option<&'static str>) {
    use crate::collab::share::colleagues::ColleagueQuery;
    use crate::commands::colleague_share_core::{self as share_core, CoreError};
    use serde_json::json;

    fn reason_of(error: &CoreError) -> &'static str {
        match error {
            CoreError::Share(error) if error.is_not_enterprise() => reason::PERSONAL,
            _ => reason::UNAVAILABLE,
        }
    }

    match share_core::colleagues(state, &ColleagueQuery::new(keyword, None)).await {
        Ok(page) => {
            let items = page
                .items
                .iter()
                .map(|item| {
                    json!({
                        "id": item.user_uuid,
                        "name": item.display_name(),
                        "subtitle": item.department_name.clone().unwrap_or_default(),
                    })
                })
                .collect();
            (items, None)
        }
        Err(error) => (Vec::new(), Some(reason_of(&error))),
    }
}

#[cfg(feature = "me")]
pub(crate) async fn colleague_list(
    _state: &'static AppState,
    _keyword: &str,
) -> (Vec<Value>, Option<&'static str>) {
    (Vec::new(), Some(reason::PERSONAL))
}
