//! 内嵌浏览器标签「右键保存到工作区」自绘菜单的注入脚本（纯逻辑，无 Tauri 依赖）。
//!
//! **平台定位**：Windows 上「保存到工作区」走 Chromium 原生右键菜单
//! （[`crate::commands::browser_native_menu`]，WebView2 `ContextMenuRequested`
//! 插入原生菜单项），本注入脚本**仅作非 Windows 平台的兜底**——WKWebView 等
//! 运行时没有等价的原生菜单定制回调。菜单文案常量在本模块单点登记，原生菜单
//! 与注入菜单共用。
//!
//! WebView2 原生右键菜单对「链接指向的网页」没有可拦截的保存入口：
//! 「图片/链接另存为」走 `DownloadStarting`（`on_download` 已接管），但
//! 「页面另存为 / Ctrl+S」走 WebView2 SaveAs UI、链接网页则只有「新标签打开」，
//! 都不会进入宿主下载通道。本模块在页面里注入 capture 阶段的 `contextmenu`
//! 处理器：命中 `a[href]` / `img[src]` 时替换为自绘菜单，点击菜单项后把目标
//! 资源改写成 `stabledge-download://save?url=...&referer=...` 并以
//! `window.location.href` 导航触发——该伪 scheme 由
//! [`crate::commands::browser_tab`] 的 `on_navigation` 回调识别消费
//! （[`spawn_scripted_download_if_requested`]），随后取消真实导航。
//!
//! 选 `location.href` 而非 `window.open` 触发：Chromium 对非标准 scheme 的
//! `window.open` 可能直接丢弃而不触发 `NewWindowRequested` 回调，导航拦截
//! （`NavigationStarting`）则对自定义 scheme 稳定生效；`on_new_window` 中的
//! 同名识别分支保留作冗余通道。
//!
//! 脚本里的 scheme / 菜单文案占位符由 [`context_menu_script`] 用 Rust 侧唯一
//! 来源常量替换，避免字面量在脚本与 Rust 分支散落两份。
//!
//! [`spawn_scripted_download_if_requested`]: crate::commands::browser_download::spawn_scripted_download_if_requested

/// 菜单项文案「保存图片到工作区」（原生菜单与注入菜单共用真相源）。
pub const MENU_LABEL_SAVE_IMAGE: &str = "保存图片到工作区";

/// 菜单项文案「保存链接网页到工作区」（原生菜单与注入菜单共用真相源）。
pub const MENU_LABEL_SAVE_LINK: &str = "保存链接网页到工作区";

/// 菜单项文案「保存当前网页到工作区」（仅原生菜单使用：注入脚本在空白处
/// 不接管右键，保留页面原生菜单）。
pub const MENU_LABEL_SAVE_PAGE: &str = "保存当前网页到工作区";

/// 右键菜单注入脚本模板。
///
/// 行为约定：
/// - 仅在右键命中 `img[src]` / `a[href]` 时接管（`preventDefault` 原生菜单），
///   空白处保留 WebView2 原生菜单；
/// - 菜单为单实例（固定 id），点击他处 / 滚轮 / Escape / 失焦 / resize 即销毁；
/// - 菜单项点击后构造 `<scheme>://save?url=...&referer=...` 并导航触发宿主下载。
///
/// 样式串 / 位置 clamp 等一次性内联值属脚本模板自解释内容（落地标准 §2.5.3
/// 例外），不另设常量。
///
/// Windows 构建中运行时不引用（走原生菜单），仅测试锁内容——豁免 dead_code。
#[cfg_attr(windows, allow(dead_code))]
const CONTEXT_MENU_SCRIPT_TEMPLATE: &str = r##"
(() => {
  const DOWNLOAD_SCHEME = "__STABLEDGE_DOWNLOAD_SCHEME__";
  const MENU_ID = "__stabledge-save-menu__";
  const LABEL_IMAGE = "__STABLEDGE_MENU_LABEL_IMAGE__";
  const LABEL_LINK = "__STABLEDGE_MENU_LABEL_LINK__";

  const dismiss = () => {
    const el = document.getElementById(MENU_ID);
    if (el) el.remove();
  };

  const requestDownload = (resource) => {
    try {
      const req = new URL(DOWNLOAD_SCHEME + "://save");
      req.searchParams.set("url", resource);
      req.searchParams.set("referer", window.location.href);
      window.location.href = req.href;
    } catch (_) {}
  };

  const buildItem = (label, resource) => {
    const item = document.createElement("div");
    item.textContent = label;
    item.style.cssText =
      "padding:6px 14px;cursor:pointer;white-space:nowrap;" +
      "font:13px system-ui,-apple-system,sans-serif;color:#e5e5e5;";
    item.addEventListener("mouseenter", () => { item.style.background = "#3d3d3d"; });
    item.addEventListener("mouseleave", () => { item.style.background = "transparent"; });
    item.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      requestDownload(resource);
    });
    return item;
  };

  document.addEventListener("contextmenu", (event) => {
    dismiss();
    const target = event.target;
    const closest = (sel) => (target && target.closest ? target.closest(sel) : null);
    const img = closest("img[src]");
    const anchor = closest("a[href]");
    const items = [];
    if (img && img.currentSrc) items.push([LABEL_IMAGE, img.currentSrc]);
    if (anchor && anchor.href && !String(anchor.href).startsWith(DOWNLOAD_SCHEME + ":")) {
      items.push([LABEL_LINK, anchor.href]);
    }
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const menu = document.createElement("div");
    menu.id = MENU_ID;
    menu.style.cssText =
      "position:fixed;z-index:2147483647;min-width:170px;padding:4px 0;" +
      "background:#262626;border:1px solid #404040;border-radius:8px;" +
      "box-shadow:0 8px 24px rgba(0,0,0,.35);";
    for (const [label, resource] of items) menu.appendChild(buildItem(label, resource));
    menu.style.left = Math.max(0, Math.min(event.clientX, window.innerWidth - 200)) + "px";
    menu.style.top = Math.max(0, Math.min(event.clientY, window.innerHeight - 90)) + "px";
    (document.body || document.documentElement).appendChild(menu);
  }, true);

  for (const evt of ["click", "scroll", "wheel", "blur", "resize"]) {
    window.addEventListener(evt, dismiss, true);
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") dismiss();
  }, true);
})();
"##;

/// 用 Rust 侧唯一来源常量填充模板占位符，得到可注入的右键菜单脚本。
///
/// `stabledge-download` 来自
/// [`crate::commands::browser_download::SCRIPTED_DOWNLOAD_SCHEME`]，与
/// `on_navigation` / `on_new_window` 的识别分支共用同一常量，改名只需改一处。
///
/// Windows 构建中运行时不引用（走原生菜单），仅测试锁内容——豁免 dead_code。
#[cfg_attr(windows, allow(dead_code))]
pub fn context_menu_script() -> String {
    CONTEXT_MENU_SCRIPT_TEMPLATE
        .replace(
            "__STABLEDGE_DOWNLOAD_SCHEME__",
            crate::commands::browser_download::SCRIPTED_DOWNLOAD_SCHEME,
        )
        .replace("__STABLEDGE_MENU_LABEL_IMAGE__", MENU_LABEL_SAVE_IMAGE)
        .replace("__STABLEDGE_MENU_LABEL_LINK__", MENU_LABEL_SAVE_LINK)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::browser_download::SCRIPTED_DOWNLOAD_SCHEME;

    #[test]
    fn script_contains_contextmenu_handler_and_real_scheme() {
        let script = context_menu_script();
        assert!(script.contains("contextmenu"));
        assert!(script.contains(SCRIPTED_DOWNLOAD_SCHEME));
        // 所有占位符必须被替换干净，否则页面里 scheme 对不上宿主识别分支。
        assert!(!script.contains("__STABLEDGE_DOWNLOAD_SCHEME__"));
        assert!(!script.contains("__STABLEDGE_MENU_LABEL_IMAGE__"));
        assert!(!script.contains("__STABLEDGE_MENU_LABEL_LINK__"));
    }

    #[test]
    fn script_contains_menu_labels() {
        let script = context_menu_script();
        assert!(script.contains(MENU_LABEL_SAVE_IMAGE));
        assert!(script.contains(MENU_LABEL_SAVE_LINK));
    }

    #[test]
    fn script_triggers_via_location_navigation() {
        // 触发通道锁定为导航拦截（location.href），不是 window.open——
        // 后者对非标准 scheme 可能不触发宿主回调（本次 bug 根因之一）。
        let script = context_menu_script();
        assert!(script.contains("window.location.href = req.href"));
        assert!(!script.contains("window.open(req"));
    }
}
