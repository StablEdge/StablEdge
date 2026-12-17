//! `POST /secure/browser_tool/scroll` 的请求类型与执行（handler 本体在 `browser_tool.rs`，门禁先于这里）。
//!
//! 两种目标参数一致：`target="user"` 经 [`super::user_write::user_write`]（写租约、步骤记录、
//! 停止 / 接手 / 页面变化检查），agent 浏览器经 [`scroll_agent_tab`]。脚本与文案见
//! [`crate::agent_browser::scroll`]。

use super::types::{map_error, BrowserToolMessageResponse, ReadTarget};
use super::user_write;
use super::write_gate::GateIds;
use crate::agent_browser::scroll::{scroll_agent_tab, ScrollSpec};
use crate::agent_browser::user_tab::UserWrite;
use crate::security::error::SecurityError;
use crate::security::server::SecurityState;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;

#[derive(Deserialize)]
pub(crate) struct BrowserToolScrollRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) tab_id: Option<String>,
    /// up / down / left / right / top / bottom；缺省时必须给 `selector`（把元素滚进视口）。
    #[serde(default)]
    pub(super) direction: Option<String>,
    /// 像素，缺省约一屏；只能和 `direction` 一起给。
    #[serde(default)]
    pub(super) amount: Option<u32>,
    #[serde(default)]
    pub(super) selector: Option<String>,
    #[serde(default)]
    pub(super) target: ReadTarget,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

impl GateIds for BrowserToolScrollRequest {
    fn gate_ids(&self) -> (Option<String>, &str) {
        (self.gate_thread_id.clone(), &self.thread_id)
    }
}

impl BrowserToolScrollRequest {
    fn spec(&self) -> Result<ScrollSpec<'_>, SecurityError> {
        ScrollSpec::new(
            self.direction.as_deref(),
            self.amount,
            self.selector.as_deref(),
        )
        .map_err(map_error)
    }
}

/// 门禁之后执行滚动：参数先校验（不合法时不碰页面）。
pub(super) async fn scroll(
    state: &SecurityState,
    req: &BrowserToolScrollRequest,
) -> Result<Response, SecurityError> {
    let spec = req.spec()?;
    if req.target == ReadTarget::User {
        return user_write::user_write(state, req, UserWrite::Scroll { spec }).await;
    }
    let text = scroll_agent_tab(
        &state.agent_browser,
        &req.thread_id,
        req.tab_id.as_deref(),
        spec,
    )
    .await
    .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse {
        message: format!("已滚动: {text}"),
    })
    .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(json: &str) -> BrowserToolScrollRequest {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn request_defaults_to_agent_and_validates_spec() {
        let r = request(r#"{"thread_id":"t1","direction":"down","amount":300}"#);
        assert_eq!(r.target, ReadTarget::Agent);
        assert_eq!(r.spec().unwrap().amount, Some(300));
        let user = request(r##"{"thread_id":"t1","selector":"#a","target":"user"}"##);
        assert_eq!(user.target, ReadTarget::User);
        assert_eq!(user.gate_ids(), (None, "t1"));
        for bad in [
            r#"{"thread_id":"t1"}"#,
            r#"{"thread_id":"t1","direction":"sideways"}"#,
            r##"{"thread_id":"t1","selector":"#a","amount":5}"##,
        ] {
            let err = request(bad).spec().unwrap_err();
            assert!(matches!(err, SecurityError::Validation(_)), "{bad}: {err}");
        }
    }
}
