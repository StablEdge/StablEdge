//! `browser_open` / `browser_navigate`（agent 标签）的共同入口：`file://` 判定 → 服务层打开。
//! 两条路由共用这一处，`file://` 判定不会漏在其中某一个入口上。执行封顶（`exec_guard`）不在这里：
//! 由 handler 自己先调，源码门禁按 handler 体扫描。
//!
//! 入口先判一次，模型能拿到与 text_file 完全相同的拒绝原因；页面内后续的 file 请求
//! （链接、iframe、子资源、新标签）由 CDP Fetch 拦截兜底，见
//! [`crate::agent_browser::edge::file_guard`]。

use super::types::{map_error, BrowserToolOpenRequest};
use crate::agent_browser::file_access::is_file_url;
use crate::agent_browser::service::{self, OpenResult};
use crate::security::error::SecurityError;
use crate::security::fs_guard::browser::check_browser_file_url;
use crate::security::server::SecurityState;

/// 过完 `file://` 判定后在 agent 浏览器里打开 `req.url`；调用方须已过执行封顶。
pub(super) async fn open_agent(
    state: &SecurityState,
    req: &BrowserToolOpenRequest,
    new_tab: bool,
    keep_alive: bool,
) -> Result<OpenResult, SecurityError> {
    guard(state, &req.thread_id, &req.url).await?;
    service::open(
        &state.agent_browser,
        &req.thread_id,
        &req.url,
        new_tab,
        keep_alive,
    )
    .await
    .map_err(map_error)
}

/// 非 file URL 直接放行（白名单、格式错误等交给服务层报）；file URL 必须过 fs_guard。
async fn guard(state: &SecurityState, thread_id: &str, url: &str) -> Result<(), SecurityError> {
    let Ok(normalized) = service::normalize_url(url) else {
        return Ok(());
    };
    if !is_file_url(&normalized) {
        return Ok(());
    }
    check_browser_file_url(&state.fs_guard, thread_id, &normalized)
        .await
        .map(|_| ())
}
