//! 内嵌浏览器**全局历史**的 Chromium/原生级弹出菜单（跨平台 Tauri `Menu`）。
//!
//! 背景：编辑工作区的浏览器页面是**原生子 WebView**（`browser-tab-<uuid>`，
//! `Window::add_child`），它在 OS 合成层永远绘制在主窗口前端 DOM 之上。早期历史
//! 面板是主 WebView 里的 DOM 下拉层，会被子 WebView 盖住，只能靠"打开历史时隐
//! 藏整个浏览器 WebView"兜底——表现为"每次打开页面消失"且 show/hide 抖动。
//!
//! 本模块改用 [`tauri::menu`] 的**原生弹出菜单**：OS 菜单是独立顶层窗口，天然浮
//! 在子 WebView 之上，无需隐藏页面。菜单项即"标题 — 域名"，底部加分隔线 +「清空
//! 历史」。点击项 / 清空只通过宿主事件回流到前端（[`events::BROWSER_HISTORY_MENU_PICK`]
//! / [`events::BROWSER_HISTORY_CLEARED`]），由前端复用既有 `navigate` /
//! `browserHistoryStore.clear` 落地，宿主侧不直接操作导航或 DB。
//!
//! 与 `browser_native_menu`（WebView2 右键「保存到工作区」）正交：那是子 WebView
//! 的右键上下文菜单定制；本模块是**主窗口**触发的历史列表弹出菜单。

use crate::commands::browser_tab::codes;
use crate::commands::error::{CommandResult, SerializableError};
use crate::ipc::constants::events;
use serde::Deserialize;
use tauri::menu::{ContextMenu, Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Emitter};

/// 菜单项 id 前缀：`<PICK_PREFIX><url>`。事件回流时按此前缀剥离取回 URL。
const PICK_PREFIX: &str = "bhist:";

/// 「清空历史」菜单项的固定 id。
const CLEAR_ID: &str = "bhist__clear";

/// 一次最多展示的历史项数。OS 菜单不宜过长；超出由前端搜索/老面板兜底语义之外
/// 直接截断（取最近 N 条，前端已按时间倒序传入）。
const MENU_MAX_ITEMS: usize = 15;

/// 单个菜单项标签的最大显示字符数（按 char 计，CJK 安全），超出加省略号。
const LABEL_MAX_CHARS: usize = 48;

/// 「清空历史」菜单项文案。
const CLEAR_LABEL: &str = "清空历史";

/// 无历史时的占位（禁用）项文案。
const EMPTY_LABEL: &str = "暂无历史记录";

/// 前端传入的单条历史（与 `browserHistoryStore` 的 `BrowserHistoryEntry` 对齐，
/// 仅取菜单需要的 `url` / `title`）。
#[derive(Deserialize)]
struct HistItem {
    url: String,
    #[serde(default)]
    title: String,
}

fn op_err(op: &'static str, message: impl Into<String>) -> SerializableError {
    SerializableError::new(codes::OP_FAILED, format!("{op}: {}", message.into()))
}

/// 从 URL 提取展示用域名：剥离 scheme 与路径，去掉 `www.` 前缀。
///
/// 纯字符串处理（不依赖 `url` crate），对脏数据也不 panic：解析不出 host 时回退
/// 原串。
pub fn display_domain(url: &str) -> String {
    let after_scheme = url.split("://").nth(1).unwrap_or(url);
    let host = after_scheme.split('/').next().unwrap_or(after_scheme);
    host.trim_start_matches("www.").to_string()
}

/// 按 char 截断到 `max`，超出时末位替换为省略号（保证 UTF-8 边界安全）。
fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// 生成菜单项标签：有标题取「标题 — 域名」，否则只用域名；统一截断。
pub fn menu_label(title: &str, url: &str) -> String {
    let domain = display_domain(url);
    let title = title.trim();
    let base = if title.is_empty() {
        domain
    } else {
        format!("{title} — {domain}")
    };
    truncate_chars(&base, LABEL_MAX_CHARS)
}

/// 把历史项映射为 `(menu_id, label)` 列表（取最近 [`MENU_MAX_ITEMS`] 条）。纯逻辑，可单测。
fn history_menu_entries(items: &[HistItem]) -> Vec<(String, String)> {
    items
        .iter()
        .take(MENU_MAX_ITEMS)
        .map(|it| {
            (
                format!("{PICK_PREFIX}{}", it.url),
                menu_label(&it.title, &it.url),
            )
        })
        .collect()
}

/// muda 在 Windows 把菜单标签里的 `&` 当作助记符前缀；显示文本里的 `&` 需转义成 `&&`。
fn escape_mnemonic(label: &str) -> String {
    label.replace('&', "&&")
}

/// 在主窗口光标处弹出历史菜单（`window` 即触发 IPC 的主窗口）。
fn popup_history_menu(
    app: &AppHandle,
    window: &tauri::Window,
    entries: &[(String, String)],
) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    if entries.is_empty() {
        let empty = MenuItem::with_id(app, "bhist__empty", EMPTY_LABEL, false, None::<&str>)?;
        menu.append(&empty)?;
    } else {
        for (id, label) in entries {
            let item =
                MenuItem::with_id(app, id.clone(), escape_mnemonic(label), true, None::<&str>)?;
            menu.append(&item)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        let clear = MenuItem::with_id(app, CLEAR_ID, CLEAR_LABEL, true, None::<&str>)?;
        menu.append(&clear)?;
    }
    menu.popup(window.clone())
}

/// 弹出内嵌浏览器全局历史的原生菜单。
///
/// **同步命令**（无 `async`）：Tauri 把同步命令派发在主线程执行，满足原生菜单
/// 创建 / 弹出的线程要求。`items_json` 为前端 `browserHistoryStore` 当前展示的
/// 历史项 JSON 数组（`[{ url, title }]`，已按时间倒序）；解析失败按空列表处理
/// （弹出仅含禁用占位项的菜单，不报错）。
#[tauri::command]
#[specta::specta]
pub fn browser_history_menu(
    app: AppHandle,
    window: tauri::Window,
    items_json: String,
) -> CommandResult<()> {
    const OP: &str = "browser_history_menu";
    let items: Vec<HistItem> = serde_json::from_str(&items_json).unwrap_or_default();
    let entries = history_menu_entries(&items);
    popup_history_menu(&app, &window, &entries).map_err(|e| op_err(OP, e.to_string()))?;
    Ok(())
}

/// 处理历史菜单项的选中事件（由 `lib.rs` 的全局 `on_menu_event` 调用）。
///
/// 只把意图作为宿主事件回流给前端：选中某项 → [`events::BROWSER_HISTORY_MENU_PICK`]
/// 携带 URL；选中「清空历史」→ [`events::BROWSER_HISTORY_CLEARED`]。导航与 DB
/// 清空均由前端复用既有路径完成，避免宿主侧重复实现导航/历史状态机。
///
/// 非历史菜单 id 一律忽略（未来若引入其它原生菜单不会误触发）。
pub fn handle_menu_event(app: &AppHandle, menu_id: &str) {
    if let Some(url) = menu_id.strip_prefix(PICK_PREFIX) {
        let _ = app.emit(events::BROWSER_HISTORY_MENU_PICK, url.to_string());
    } else if menu_id == CLEAR_ID {
        let _ = app.emit(events::BROWSER_HISTORY_CLEARED, ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domain_strips_scheme_path_and_www() {
        assert_eq!(
            display_domain("https://www.example.com/a/b?x=1"),
            "example.com"
        );
        assert_eq!(display_domain("http://sub.foo.org/"), "sub.foo.org");
        // 脏数据不 panic：无 scheme 回退取首段。
        assert_eq!(display_domain("not a url"), "not a url");
    }

    #[test]
    fn label_uses_title_and_domain_then_truncates() {
        assert_eq!(
            menu_label("GitHub", "https://github.com/x"),
            "GitHub — github.com"
        );
        // 空标题只显示域名。
        assert_eq!(
            menu_label("  ", "https://news.ycombinator.com/"),
            "news.ycombinator.com"
        );
        // 超长截断加省略号，长度不超过上限。
        let long = "标".repeat(80);
        let out = menu_label(&long, "https://e.com");
        assert!(out.chars().count() <= LABEL_MAX_CHARS);
        assert!(out.ends_with('…'));
    }

    #[test]
    fn entries_cap_count_and_encode_pick_id() {
        let items: Vec<HistItem> = (0..30)
            .map(|i| HistItem {
                url: format!("https://e{i}.com/"),
                title: format!("t{i}"),
            })
            .collect();
        let entries = history_menu_entries(&items);
        assert_eq!(entries.len(), MENU_MAX_ITEMS);
        assert_eq!(entries[0].0, "bhist:https://e0.com/");
        assert!(entries[0].1.starts_with("t0 — "));
    }

    #[test]
    fn mnemonic_ampersand_is_escaped() {
        assert_eq!(escape_mnemonic("A & B"), "A && B");
    }
}
