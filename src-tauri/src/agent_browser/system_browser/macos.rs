//! macOS 实现：**AppleScript 问浏览器要当前页**。
//!
//! 与 Windows 的 UI Automation 路线分道：macOS 上主流浏览器都带 AppleScript 字典，
//! 直接问浏览器要 URL / 标题，比爬可访问性树更准，也不受窗口遮挡或最小化影响。
//! 本模块与 Windows 侧一样**只读**：不点击、不输入、不导航。
//!
//! # 三层能力，权限成本递增
//!
//! | 能力 | 依赖 | 用户成本 |
//! |---|---|---|
//! | URL / 标题 | Apple Events 授权 | 首次一次系统弹窗 |
//! | 正文 | 浏览器里的「允许来自 Apple Event 的 JavaScript」 | 需用户手动开，无法代劳 |
//!
//! 拿不到正文时**不失败**：URL 与标题照常返回，`text` 留空并附引导——agent 至少知道
//! 用户在看哪一页，可以自己去 `open` 同一个 URL 读正文。
//!
//! # 定位前台浏览器
//!
//! 走 `NSWorkspace`（不需要任何权限）而不是 `System Events` 的进程查询（那要辅助
//! 功能权限）：先看最前台的 app 是不是已知浏览器，不是则按 `runningApplications`
//! 的顺序找第一个在跑的浏览器。按 **bundle id** 匹配，比进程名可靠。
//!
//! # 边界
//!
//! Firefox 没有 AppleScript 字典（既读不到 URL 也执行不了 JS），因此不在
//! [`DIALECTS`] 里，改走辅助功能 AX API 读标题与地址栏（`macos_firefox`，§92）。

use super::{tidy_text, SystemPage};
use crate::agent_browser::AgentBrowserError;
use std::process::Command;

/// AppleScript 取活动标签的表达式方言。Safari 叫 `current tab`，Chromium 系叫
/// `active tab`；执行 JS 的语法也不同。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flavor {
    Safari,
    Chromium,
}

/// 一个已知浏览器的 AppleScript 方言。
#[derive(Debug, Clone, Copy)]
pub struct Dialect {
    /// bundle id（匹配依据）。
    pub bundle_id: &'static str,
    /// AppleScript `tell application "..."` 用的名字。
    pub app_name: &'static str,
    /// 对外产品名。
    pub product: &'static str,
    pub flavor: Flavor,
}

/// 已知浏览器。顺序即「前台不是浏览器时」的挑选优先级：先 Safari（macOS 默认），
/// 再 Chromium 系。
pub const DIALECTS: &[Dialect] = &[
    Dialect {
        bundle_id: "com.apple.Safari",
        app_name: "Safari",
        product: "Safari",
        flavor: Flavor::Safari,
    },
    Dialect {
        bundle_id: "com.google.Chrome",
        app_name: "Google Chrome",
        product: "Google Chrome",
        flavor: Flavor::Chromium,
    },
    Dialect {
        bundle_id: "com.microsoft.edgemac",
        app_name: "Microsoft Edge",
        product: "Microsoft Edge",
        flavor: Flavor::Chromium,
    },
    Dialect {
        bundle_id: "com.brave.Browser",
        app_name: "Brave Browser",
        product: "Brave",
        flavor: Flavor::Chromium,
    },
    Dialect {
        bundle_id: "com.vivaldi.Vivaldi",
        app_name: "Vivaldi",
        product: "Vivaldi",
        flavor: Flavor::Chromium,
    },
    Dialect {
        bundle_id: "com.operasoftware.Opera",
        app_name: "Opera",
        product: "Opera",
        flavor: Flavor::Chromium,
    },
];

/// bundle id → 方言。
pub fn dialect_for_bundle(bundle_id: &str) -> Option<&'static Dialect> {
    DIALECTS.iter().find(|d| d.bundle_id == bundle_id)
}

/// 活动标签的 AppleScript 表达式。
pub fn active_tab_expr(flavor: Flavor) -> &'static str {
    match flavor {
        Flavor::Safari => "current tab of front window",
        Flavor::Chromium => "active tab of front window",
    }
}

/// 标签标题属性名：Safari 的标签叫 `name`，Chromium 系叫 `title`。
pub fn title_property(flavor: Flavor) -> &'static str {
    match flavor {
        Flavor::Safari => "name",
        Flavor::Chromium => "title",
    }
}

/// 生成「读 URL 与标题」的脚本。用 `|||` 分隔以便一次调用取两个值。
pub fn url_title_script(dialect: &Dialect) -> String {
    let tab = active_tab_expr(dialect.flavor);
    let title = title_property(dialect.flavor);
    format!(
        r#"tell application "{app}"
  if (count of windows) is 0 then error "no window"
  set theTab to {tab}
  return (URL of theTab) & "|||" & ({title} of theTab)
end tell"#,
        app = dialect.app_name,
    )
}

/// 生成「读前窗标题」的脚本。截图路径只需要标题（正文不参与），因此不碰 JS，
/// 免掉 Apple Event JavaScript 授权那一层。
pub fn window_title_script(dialect: &Dialect) -> String {
    format!(
        r#"tell application "{app}"
  if (count of windows) is 0 then error "no window"
  return {title} of {tab}
end tell"#,
        app = dialect.app_name,
        title = title_property(dialect.flavor),
        tab = active_tab_expr(dialect.flavor),
    )
}

/// 生成「读整页可见文本」的脚本。两种方言的 JS 执行语法不同。
///
/// 取 `innerText`（渲染后的可见文本）而非 `textContent`，与 Windows 侧 UIA
/// `TextPattern` 的语义对齐。
pub fn body_text_script(dialect: &Dialect, max_chars: usize) -> String {
    let tab = active_tab_expr(dialect.flavor);
    let js = format!("document.body.innerText.slice(0, {max_chars})");
    let invoke = match dialect.flavor {
        Flavor::Safari => format!(r#"do JavaScript "{js}" in {tab}"#),
        Flavor::Chromium => format!(r#"execute {tab} javascript "{js}""#),
    };
    format!(
        r#"tell application "{app}"
  if (count of windows) is 0 then error "no window"
  return {invoke}
end tell"#,
        app = dialect.app_name,
    )
}

/// AppleScript 的报错是否是「JS 未获授权」。命中时给出可操作的中文引导，而不是把
/// 英文原文丢给 agent。
pub fn is_js_not_enabled(stderr: &str) -> bool {
    let lowered = stderr.to_ascii_lowercase();
    lowered.contains("allow javascript from apple events")
        || lowered.contains("not allowed to send apple events")
        || lowered.contains("javascript from apple events")
}

/// 正文不可读时附给 agent 的说明。
pub fn js_guidance(dialect: &Dialect) -> String {
    match dialect.flavor {
        Flavor::Safari => "无法读取页面正文：Safari 默认禁止来自 Apple Event 的 \
JavaScript。请在 Safari「设置 → 高级」勾选「显示网页开发者功能」，再到「开发 → \
允许来自 Apple Event 的 JavaScript」打开。当前仅返回了页面地址与标题。"
            .to_string(),
        Flavor::Chromium => format!(
            "无法读取页面正文：{} 默认禁止来自 Apple Event 的 JavaScript。请在菜单栏\
「显示 → 开发者 → 允许来自 Apple Event 的 JavaScript」打开。当前仅返回了页面地址与标题。",
            dialect.product
        ),
    }
}

/// 跑一段 AppleScript，返回 stdout（已去尾换行）。
pub(super) fn osascript(script: &str) -> Result<String, String> {
    let output = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .output()
        .map_err(|e| format!("osascript spawn failed: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end_matches('\n')
        .to_string())
}

/// 当前应当读取的浏览器与其进程 pid。
///
/// 先看最前台 app；不是浏览器则按 [`DIALECTS`] 顺序找一个在跑的。
pub(super) fn locate_browser() -> Result<(&'static Dialect, i32), AgentBrowserError> {
    use objc2_app_kit::NSWorkspace;

    // NSWorkspace 的这两个属性都不需要权限（对比 System Events 的进程查询要辅助功能）。
    let workspace = NSWorkspace::sharedWorkspace();
    if let Some(front) = workspace.frontmostApplication() {
        if let Some(bundle) = front.bundleIdentifier() {
            if let Some(dialect) = dialect_for_bundle(&bundle.to_string()) {
                return Ok((dialect, front.processIdentifier()));
            }
        }
    }
    let running = workspace.runningApplications();
    for dialect in DIALECTS {
        for app in running.iter() {
            let Some(bundle) = app.bundleIdentifier() else {
                continue;
            };
            if bundle.to_string() == dialect.bundle_id {
                return Ok((dialect, app.processIdentifier()));
            }
        }
    }
    Err(AgentBrowserError::NoTarget(
        "没有找到可读取的浏览器。macOS 上支持 Safari、Chromium 系（Chrome / Edge / \
Brave / Vivaldi / Opera）与 Firefox（只读地址与标题，需要辅助功能权限）。"
            .to_string(),
    ))
}

/// 读用户浏览器当前页。阻塞调用，由 [`super::read_page`] 放进 `spawn_blocking`。
pub fn read_page(max_chars: usize) -> Result<SystemPage, AgentBrowserError> {
    // Firefox 在前台（或只开了 Firefox）时走辅助功能路径（§92）。
    let (dialect, pid) = match super::macos_firefox::locate_any()? {
        super::macos_firefox::Located::Script(dialect, pid) => (dialect, pid),
        super::macos_firefox::Located::Firefox(firefox) => {
            return super::macos_firefox::read_page(&firefox);
        }
    };

    let raw = osascript(&url_title_script(dialect)).map_err(|stderr| {
        if stderr.contains("no window") {
            AgentBrowserError::NoTarget(format!("{} 正在运行但没有打开的窗口。", dialect.product))
        } else {
            AgentBrowserError::Internal(format!("读取 {} 当前页失败：{stderr}", dialect.product))
        }
    })?;
    let (url, title) = raw.split_once("|||").unwrap_or((raw.as_str(), ""));

    // 正文是「加分项」：拿不到就带引导返回 URL + 标题，不让整次读取失败。
    let text = match osascript(&body_text_script(dialect, max_chars)) {
        Ok(body) => tidy_text(&body, max_chars),
        Err(stderr) => {
            if is_js_not_enabled(&stderr) {
                tracing::info!(
                    target: "stabledge::agent_browser",
                    browser = dialect.product,
                    "system browser text unavailable: JavaScript from Apple Events disabled"
                );
            } else {
                tracing::warn!(
                    target: "stabledge::agent_browser",
                    browser = dialect.product,
                    stderr = %stderr,
                    "system browser text read failed"
                );
            }
            js_guidance(dialect)
        }
    };

    Ok(SystemPage {
        hwnd: pid as isize,
        browser: dialect.product.to_string(),
        url: url.trim().to_string(),
        title: title.trim().to_string(),
        text,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_known_browsers_by_bundle_id() {
        assert_eq!(
            dialect_for_bundle("com.apple.Safari").map(|d| d.product),
            Some("Safari")
        );
        assert_eq!(
            dialect_for_bundle("com.microsoft.edgemac").map(|d| d.product),
            Some("Microsoft Edge")
        );
        // Firefox 没有 AppleScript 字典，不能进方言表。
        assert!(dialect_for_bundle("org.mozilla.firefox").is_none());
        assert!(dialect_for_bundle("com.apple.finder").is_none());
    }

    /// Safari 与 Chromium 系的标签表达式 / 标题属性 / JS 语法都不同，写错会静默取不到值。
    #[test]
    fn scripts_use_per_flavor_dialect() {
        let safari = dialect_for_bundle("com.apple.Safari").unwrap();
        let chrome = dialect_for_bundle("com.google.Chrome").unwrap();

        let s = url_title_script(safari);
        assert!(s.contains("current tab of front window"));
        assert!(s.contains("name of theTab"));
        assert!(s.contains(r#"tell application "Safari""#));

        let c = url_title_script(chrome);
        assert!(c.contains("active tab of front window"));
        assert!(c.contains("title of theTab"));

        let sj = body_text_script(safari, 100);
        assert!(sj.contains("do JavaScript"));
        assert!(sj.contains("in current tab of front window"));
        let cj = body_text_script(chrome, 100);
        assert!(cj.contains("execute active tab of front window javascript"));
    }

    #[test]
    fn body_script_honours_max_chars() {
        let safari = dialect_for_bundle("com.apple.Safari").unwrap();
        assert!(body_text_script(safari, 4096).contains("slice(0, 4096)"));
    }

    /// 未授权 JS 的报错必须被识别，否则会把英文原文透给 agent。
    #[test]
    fn detects_js_authorization_error() {
        assert!(is_js_not_enabled(
            "Safari got an error: You must enable 'Allow JavaScript from Apple Events' in the Developer section of Safari Settings to use 'do JavaScript'. (8)"
        ));
        assert!(!is_js_not_enabled("Safari got an error: no window"));
    }

    /// 截图只要标题，不能带上 `do JavaScript`——否则又把用户拖进 JS 授权那一步。
    #[test]
    fn title_script_avoids_javascript() {
        let safari = dialect_for_bundle("com.apple.Safari").unwrap();
        let s = window_title_script(safari);
        assert!(s.contains("name of current tab of front window"));
        assert!(!s.contains("do JavaScript"));
    }

    #[test]
    fn guidance_is_browser_specific() {
        let safari = dialect_for_bundle("com.apple.Safari").unwrap();
        assert!(js_guidance(safari).contains("Safari"));
        let chrome = dialect_for_bundle("com.google.Chrome").unwrap();
        assert!(js_guidance(chrome).contains("Google Chrome"));
    }
}
