//! 内嵌浏览器标签「新开标签」语义的伪 scheme 协议（纯逻辑，无 Tauri 依赖）。
//!
//! 子 WebView 虽被 Tauri 注入 IPC，但宿主命令由 `plugin/window/guard.rs` 统一拒绝，
//! 页面与宿主之间只通过原生回调通信；页面里的 `target=_blank` / `window.open` 只能依赖
//! WebView2 的新窗口回调；部分运行时弹窗策略会直接吞掉真实 `window.open`，表现
//! 为「按钮没反应」。`commands::browser_tab` 的注入脚本把这些「新开标签」意图统一
//! 改写成 `stabledge-open://tab?url=<真实地址>`，再交由原生新窗口回调
//! （`on_new_window`）识别——这条路径与 `stabledge-download://` 兜底下载同理，
//! 比直接放行真实 `window.open` 更稳定地触发宿主回调。
//!
//! 本模块只承载两件事：伪 scheme 的**唯一来源**常量，以及从该伪 URL 解析出
//! 真实待打开地址的纯函数。脚本侧与 Rust 分支共用同一个 [`OPEN_TAB_SCHEME`]，
//! 避免 scheme 字面量散落两份。

/// 页面内「新开标签」意图改写用的宿主伪 scheme（不含冒号）。
///
/// 注入脚本据此构造 `stabledge-open://tab?url=...`，`on_new_window` 据此识别并
/// 还原真实地址后 `emit(BROWSER_TAB_OPEN_REQUESTED)` 给前端在编辑器内新建标签。
pub const OPEN_TAB_SCHEME: &str = "stabledge-open";

/// 若 `target` 是注入脚本发出的 `stabledge-open://tab?url=...`，解出其中的真实地址。
///
/// 命中本伪 scheme 但缺少 `url` 参数时返回 `None`（调用方据此回退到原始 target）。
/// 非本伪 scheme 一律返回 `None`，让真实新窗口请求按原 URL 走默认分支。
pub fn resolve_open_tab_url(target: &url::Url) -> Option<String> {
    if target.scheme() != OPEN_TAB_SCHEME {
        return None;
    }
    target
        .query_pairs()
        .find(|(k, _)| k == "url")
        .map(|(_, v)| v.into_owned())
        .filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> url::Url {
        url::Url::parse(s).unwrap()
    }

    #[test]
    fn resolves_real_url_from_open_scheme() {
        let target = url("stabledge-open://tab?url=https%3A%2F%2Fexample.com%2Fpage%3Fa%3D1");
        assert_eq!(
            resolve_open_tab_url(&target).as_deref(),
            Some("https://example.com/page?a=1")
        );
    }

    #[test]
    fn returns_none_for_other_schemes() {
        assert_eq!(resolve_open_tab_url(&url("https://example.com")), None);
        assert_eq!(
            resolve_open_tab_url(&url("stabledge-download://save?url=https://h/x.png")),
            None
        );
    }

    #[test]
    fn returns_none_when_url_param_missing_or_empty() {
        assert_eq!(resolve_open_tab_url(&url("stabledge-open://tab")), None);
        assert_eq!(
            resolve_open_tab_url(&url("stabledge-open://tab?url=")),
            None
        );
    }
}
