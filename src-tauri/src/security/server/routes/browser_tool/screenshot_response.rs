//! `browser_tool_screenshot` 的响应拼装：落盘结果 → 响应体（含前端输出产物卡片用的 `agent_output`）。

use super::types::BrowserToolScreenshotResponse;
use crate::agent_browser::service::ScreenshotOutcome;
use crate::security::server::types::AgentOutputInfo;

/// `surface` 只在 `target="user"` 时有值；`browser` 是系统浏览器产品名，空串时不进响应。
pub(super) fn screenshot_response(
    outcome: ScreenshotOutcome,
    surface: Option<&'static str>,
    browser: String,
) -> BrowserToolScreenshotResponse {
    let agent_output = AgentOutputInfo {
        file_name: outcome.file_name.clone(),
        stored_path: outcome.stored_path,
        file_size: outcome.file_size,
    };
    BrowserToolScreenshotResponse {
        path: outcome.path,
        file_name: outcome.file_name,
        file_size: outcome.file_size,
        agent_output,
        surface,
        browser: (!browser.is_empty()).then_some(browser),
    }
}
