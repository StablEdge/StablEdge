//! 编辑区内嵌浏览器标签的定位（只进图形版；从 `target.rs` 拆出，路径经 `pub use` 不变）。
//!
//! 优先级：最近使用的内嵌浏览器标签（`last_used_browser_tab`，tab_memory 维护，不含
//! `agent-` 标签；关闭 / 对账 / 切换账号时清空）→ 当前可见标签（`active_browser_tab`）
//! → 都没有时返回 [`codes::BROWSER_USER_TAB_MISSING`]。同一个错误码按 [`MissingCase`] 给不同的出路：
//! 编辑区没有网页标签 / 标签还在但已休眠 / 当前是岛形态。

use crate::agent_browser::service::{current_user_surface, SharedState, UserSurface};
use crate::agent_browser::user_tab::codes::{
    self, BROWSER_USER_TAB_MISSING, BROWSER_USER_TAB_READONLY_SURFACE,
};
use crate::agent_browser::{validate_thread_id, AgentBrowserError, AGENT_BROWSER_TAB_PREFIX};
use crate::commands::window_form::{self, AppForm};
use tauri::Manager;

/// 找不到用户标签时给模型的说明：按 [`MissingCase`] 给用户能照做的步骤，都带 `open` 退路。
/// 按钮名以前端 zh-CN 文案为准：标签栏「+」的 `browser.newWebpage`、首页的
/// `home.tabShortcut.blank.label`（`src/i18n/locales/zh-CN/editor.json`）。
const MISSING_NO_TAB_HINT: &str =
    "编辑区没有打开的网页标签。请转告用户：在中间编辑区标签栏右侧点「+」（新建网页），或在首页点「空白网页标签」，输入网址打开要处理的页面后再让你读；也可以改用你自己的浏览器（target=agent）open 该网址";
/// 标签还在编辑区，但 WebView 已销毁（网页标签多了被降冷，或重启后还没点开）。
const MISSING_DORMANT_HINT: &str =
    "编辑区里有网页标签，但已休眠（网页标签多了以后较早的会自动休眠，应用重启后也要点开才恢复），现在读不到页面。请转告用户：在编辑区点一下要处理的那个网页标签即可恢复，然后再让你读；也可以改用你自己的浏览器（target=agent）open 该网址";
/// 岛形态下编辑区不可见，读不到内嵌网页标签。
const MISSING_ISLAND_HINT: &str =
    "当前是桌面岛形态，读不到工作区的网页标签。请转告用户：先双击桌面上的岛小球回到工作区（工作台形态）再试；或改用你自己的浏览器（target=agent）open 该网址";
/// 岛形态下写动作被拒的说明。
const READONLY_HINT: &str =
    "当前是桌面岛形态，用户页面只能 text / screenshot 只读；要操作请让用户回到工作区，或在 agent 浏览器里 open";
/// 这个平台上用户页面只读时写动作被拒的说明。
const READONLY_PLATFORM_HINT: &str =
    "当前系统上 Agent 不能操作用户的页面（点击、输入、按键、滚动、导航、执行脚本都不行）；要操作请在 agent 浏览器里 open 同一个网址。请不要原样重试";

/// 解析出的用户标签。
pub struct UserTab {
    pub tab_id: String,
    pub webview: tauri::Webview,
}

/// 找不到可用用户标签的三种情况（错误码都是 `BROWSER_USER_TAB_MISSING`，只有提示不同）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MissingCase {
    /// 工作台形态，编辑区没有用户的网页标签。
    NoTab,
    /// 工作台形态，标签还在编辑区但 WebView 不在（降冷或重启后未激活）。
    Dormant,
    /// 岛形态（用户表面是系统浏览器）。
    Island,
}

/// 纯函数：形态优先（岛形态一律让用户回工作区），再看编辑区是否还有网页标签。
pub fn missing_case(surface: UserSurface, tab_in_editor: bool) -> MissingCase {
    match surface {
        UserSurface::SystemBrowser => MissingCase::Island,
        UserSurface::Workspace if tab_in_editor => MissingCase::Dormant,
        UserSurface::Workspace => MissingCase::NoTab,
    }
}

/// 各情况给模型的提示（模型转述给用户）。
pub fn missing_hint(case: MissingCase) -> &'static str {
    match case {
        MissingCase::NoTab => MISSING_NO_TAB_HINT,
        MissingCase::Dormant => MISSING_DORMANT_HINT,
        MissingCase::Island => MISSING_ISLAND_HINT,
    }
}

/// 用户标签缺失错误：码不变，提示按情况给。
pub fn missing_tab(case: MissingCase) -> AgentBrowserError {
    AgentBrowserError::NoTarget(codes::coded(BROWSER_USER_TAB_MISSING, missing_hint(case)))
}

/// 纯函数：按优先级挑出用户标签 id，排除 agent 自己的标签与空串。
pub fn pick_user_tab(last_used: Option<String>, active: Option<String>) -> Option<String> {
    [last_used, active]
        .into_iter()
        .flatten()
        .map(|t| t.trim().to_string())
        .find(|t| !t.is_empty() && !t.starts_with(AGENT_BROWSER_TAB_PREFIX))
}

/// 只读平台的系统名（取值同 [`std::env::consts::OS`]）。Linux 上内嵌标签是 WebKitGTK，写动作靠的
/// WebView2 DevTools 协议那边没有，首版只读（读见 `webkit_gtk/`）；其余平台维持原样，不在这里拦。
const READONLY_OS: &[&str] = &["linux"];

/// 纯函数：这个系统上用户页面能不能写。
pub fn user_page_writable_on(os: &str) -> bool {
    !READONLY_OS.contains(&os)
}

/// 纯函数：写动作的前置判定，先平台后形态。都在解析标签、记步骤（界面显示「Agent 正在
/// 操作」）之前，所以被拒时用户那边什么都不会闪一下。两种拒绝用同一个错误码
/// [`BROWSER_USER_TAB_READONLY_SURFACE`]（含义都是「用户页面只读」），说明不同。
pub fn ensure_writable(platform_writable: bool, form: AppForm) -> Result<(), AgentBrowserError> {
    if !platform_writable {
        return Err(AgentBrowserError::Unsupported(codes::coded(
            BROWSER_USER_TAB_READONLY_SURFACE,
            READONLY_PLATFORM_HINT,
        )));
    }
    ensure_writable_form(form)
}

/// 纯函数：写动作只在工作区形态放开。
pub fn ensure_writable_form(form: AppForm) -> Result<(), AgentBrowserError> {
    match form {
        AppForm::Workspace => Ok(()),
        AppForm::Island => Err(AgentBrowserError::Unsupported(codes::coded(
            BROWSER_USER_TAB_READONLY_SURFACE,
            READONLY_HINT,
        ))),
    }
}

/// 只解析标签 id（读写共用）。
pub async fn resolve_user_tab_id(
    state: &SharedState,
    thread_id: &str,
) -> Result<String, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    let guard = state.read().await;
    let picked = pick_user_tab(guard.last_used_browser_tab(), guard.active_browser_tab());
    if let Some(tab_id) = picked {
        return Ok(tab_id);
    }
    // 降冷 / 重启后的冷标签不在 last_used / active 里，但对账记录里还在。
    let tab_in_editor = guard.has_editor_browser_tabs();
    Err(missing_tab(missing_case(
        current_user_surface(),
        tab_in_editor,
    )))
}

/// 取标签对应的内嵌 WebView；账号切换中或已销毁都按「标签缺失」处理。
/// 切换账号时标签记录会清空，按「没有标签」；有 label 但 WebView 不在就是休眠。
pub fn user_tab_webview(tab_id: &str) -> Result<tauri::Webview, AgentBrowserError> {
    let app = crate::host::gui::app_handle().map_err(AgentBrowserError::Internal)?;
    let surface = current_user_surface();
    let label = app
        .state::<crate::state::AppState>()
        .browser_tab_label(tab_id)
        .ok_or_else(|| missing_tab(missing_case(surface, false)))?;
    app.get_webview(&label)
        .ok_or_else(|| missing_tab(missing_case(surface, true)))
}

/// 写动作用的解析：先判平台和形态，再定位标签与 WebView。
pub async fn resolve_user_tab(
    state: &SharedState,
    thread_id: &str,
) -> Result<UserTab, AgentBrowserError> {
    ensure_writable(
        user_page_writable_on(std::env::consts::OS),
        window_form::current(),
    )?;
    let tab_id = resolve_user_tab_id(state, thread_id).await?;
    let webview = user_tab_webview(&tab_id)?;
    Ok(UserTab { tab_id, webview })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &str) -> Option<String> {
        Some(v.to_string())
    }

    #[test]
    fn last_used_wins_over_active() {
        assert_eq!(pick_user_tab(s("b1"), s("b2")), s("b1"));
    }

    #[test]
    fn falls_back_to_active_when_last_used_cleared() {
        assert_eq!(pick_user_tab(None, s("b2")), s("b2"));
        assert_eq!(pick_user_tab(s("  "), s("b2")), s("b2"));
    }

    #[test]
    fn agent_tabs_are_never_user_targets() {
        assert_eq!(pick_user_tab(s("agent-t1"), None), None);
        assert_eq!(pick_user_tab(s("agent-t1"), s("b2")), s("b2"));
    }

    #[test]
    fn nothing_left_is_missing_with_code() {
        assert_eq!(pick_user_tab(None, None), None);
        for case in [
            MissingCase::NoTab,
            MissingCase::Dormant,
            MissingCase::Island,
        ] {
            let err = missing_tab(case);
            assert!(
                matches!(err, AgentBrowserError::NoTarget(m) if m.starts_with("BROWSER_USER_TAB_MISSING: ") && m.contains("target=agent") && m.contains("open"))
            );
        }
    }

    #[test]
    fn missing_without_any_web_tab_points_to_new_webpage_entries() {
        let case = missing_case(UserSurface::Workspace, false);
        assert_eq!(case, MissingCase::NoTab);
        let hint = missing_hint(case);
        assert!(hint.contains("「+」（新建网页）"));
        assert!(hint.contains("「空白网页标签」"));
        assert!(hint.contains("请转告用户"));
    }

    #[test]
    fn missing_with_dormant_tab_asks_user_to_click_it() {
        let case = missing_case(UserSurface::Workspace, true);
        assert_eq!(case, MissingCase::Dormant);
        let hint = missing_hint(case);
        assert!(hint.contains("已休眠"));
        assert!(hint.contains("点一下要处理的那个网页标签即可恢复"));
        assert!(!hint.contains("空白网页标签"));
    }

    #[test]
    fn missing_in_island_asks_user_back_to_workspace() {
        // 岛形态不管编辑区有没有标签，都先让用户回工作区。
        for tab_in_editor in [false, true] {
            let case = missing_case(UserSurface::SystemBrowser, tab_in_editor);
            assert_eq!(case, MissingCase::Island);
        }
        let hint = missing_hint(MissingCase::Island);
        assert!(hint.contains("岛"));
        assert!(hint.contains("回到工作区"));
    }

    #[test]
    fn a_read_only_platform_refuses_writes_before_the_form_is_even_looked_at() {
        for form in [AppForm::Workspace, AppForm::Island] {
            let err = ensure_writable(false, form).unwrap_err();
            assert!(
                matches!(&err, AgentBrowserError::Unsupported(m)
                    if m.starts_with("BROWSER_USER_TAB_READONLY_SURFACE: ")
                        && m.contains(READONLY_PLATFORM_HINT)),
                "{err:?}"
            );
        }
        // 说明里要给出退路，且不能把岛形态那句「让用户回到工作区」带出来。
        assert!(READONLY_PLATFORM_HINT.contains("open"));
        assert!(!READONLY_PLATFORM_HINT.contains("工作区"));
    }

    #[test]
    fn a_writable_platform_keeps_the_form_rule_unchanged() {
        assert!(ensure_writable(true, AppForm::Workspace).is_ok());
        let err = ensure_writable(true, AppForm::Island).unwrap_err();
        assert!(
            matches!(err, AgentBrowserError::Unsupported(m) if m == codes::coded(BROWSER_USER_TAB_READONLY_SURFACE, READONLY_HINT))
        );
    }

    #[test]
    fn only_linux_is_a_read_only_platform() {
        assert!(!user_page_writable_on("linux"));
        assert!(user_page_writable_on("windows"));
        assert!(user_page_writable_on("macos"));
    }

    #[test]
    fn island_form_is_read_only() {
        assert!(ensure_writable_form(AppForm::Workspace).is_ok());
        let err = ensure_writable_form(AppForm::Island).unwrap_err();
        assert!(
            matches!(err, AgentBrowserError::Unsupported(m) if m.starts_with("BROWSER_USER_TAB_READONLY_SURFACE: "))
        );
    }
}
