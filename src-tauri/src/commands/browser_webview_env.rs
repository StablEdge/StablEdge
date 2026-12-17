//! 内置浏览器数据目录（默认身份目录与各身份目录）下所有 WebView 共用的 WebView2 环境选项。
//!
//! WebView2 要求指向同一数据目录的环境选项完全一致，否则后创建的 WebView 直接失败。
//! 浏览器标签、cookie 导入用的隐藏 WebView、清浏览数据用的隐藏 WebView 共用这些目录，
//! 所以三处必须经 [`with_browser_profile`] 绑定数据目录，不能各自 `data_directory`。
//!
//! 滚动条用 Fluent 浮层样式：Chromium 的经典滚动条跟随页面声明的 `color-scheme`，
//! 深色应用里打开没声明深色的站点会出现一条白色滚动条；浮层样式细、不用时自动隐藏，
//! 且不改写网站样式。WebView2 < 125 时该选项无效，退回经典样式。主窗口与插件窗口
//! 用各自的数据目录，不受影响。

use std::path::PathBuf;

#[cfg(feature = "gui")]
use tauri::webview::{ScrollBarStyle, WebviewBuilder};
#[cfg(feature = "gui")]
use tauri::{Runtime, WebviewUrl};

/// 浏览器数据目录下 WebView 的滚动条样式。
/// `FluentOverlay` 变体只在 Windows 上存在（tauri-runtime 按平台定义），其它平台只能是 `Default`。
#[cfg(windows)]
pub const BROWSER_SCROLL_BAR_STYLE: ScrollBarStyle = ScrollBarStyle::FluentOverlay;
#[cfg(not(windows))]
pub const BROWSER_SCROLL_BAR_STYLE: ScrollBarStyle = ScrollBarStyle::Default;

/// 把 builder 绑到浏览器数据目录，并设置该目录下统一的环境选项。
pub fn with_browser_profile<R: Runtime>(
    builder: WebviewBuilder<R>,
    data_directory: PathBuf,
) -> WebviewBuilder<R> {
    builder
        .data_directory(data_directory)
        .scroll_bar_style(BROWSER_SCROLL_BAR_STYLE)
}

/// 浏览器数据目录下用完即关的隐藏工具 WebView（cookie 导入、清浏览数据）的 builder。
pub fn hidden_utility_builder<R: Runtime>(
    label: &str,
    url: WebviewUrl,
    data_directory: PathBuf,
) -> WebviewBuilder<R> {
    // 创建时默认 focus 会触发 WebView2 MoveFocus，焦点不会还回主 WebView，
    // 用户正在输入框里打字（含输入法组字）会被打断。
    with_browser_profile(WebviewBuilder::new(label, url), data_directory).focused(false)
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    /// 除本模块外，允许直接调 `.data_directory(` 的源文件：插件网页窗口用插件自己的目录。
    const OWN_DATA_DIR_ALLOWED: &[&str] = &["plugin/window/web/builder.rs"];
    const THIS_FILE: &str = "commands/browser_webview_env.rs";
    const DATA_DIRECTORY_CALL: &str = ".data_directory(";
    /// 必须经本模块创建 WebView 的三处调用方。
    const BROWSER_PROFILE_CALLERS: &[&str] = &[
        "commands/browser_tab/create.rs",
        "agent_browser/cookies/webview.rs",
        "commands/browser_data_clear.rs",
    ];
    /// 经本模块绑定数据目录的入口：标签用前者，隐藏工具 WebView 用后者（内部再调前者）。
    const HELPER_CALLS: &[&str] = &["with_browser_profile(", "hidden_utility_builder("];
    const HIDDEN_HELPER_CALL: &str = "hidden_utility_builder(";
    const NO_FOCUS_CALL: &str = ".focused(false)";
    const DIRECT_BUILDER_CALL: &str = "WebviewBuilder::new(";
    const THIS_SOURCE: &str = include_str!("browser_webview_env.rs");
    /// 隐藏工具 WebView 的调用方源码，必须经 [`super::hidden_utility_builder`] 创建。
    const HIDDEN_CALLER_SOURCES: &[(&str, &str)] = &[
        (
            "agent_browser/cookies/webview.rs",
            include_str!("../agent_browser/cookies/webview.rs"),
        ),
        (
            "commands/browser_data_clear.rs",
            include_str!("browser_data_clear.rs"),
        ),
    ];

    fn src_root() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
    }

    fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("read src dir").flatten() {
            let path = entry.path();
            if path.is_dir() {
                rust_files(&path, out);
            } else if path.extension().is_some_and(|ext| ext == "rs") {
                out.push(path);
            }
        }
    }

    fn relative(path: &Path) -> String {
        path.strip_prefix(src_root())
            .expect("under src")
            .to_string_lossy()
            .replace('\\', "/")
    }

    #[test]
    fn browser_profile_callers_share_the_same_environment_options() {
        for caller in BROWSER_PROFILE_CALLERS {
            let source = std::fs::read_to_string(src_root().join(caller)).expect("read caller");
            assert!(
                HELPER_CALLS.iter().any(|call| source.contains(call)),
                "{caller} 必须经 with_browser_profile 绑定数据目录，环境选项才能与同目录其他 WebView 一致"
            );
        }
    }

    #[test]
    fn no_other_webview_points_at_a_data_directory_directly() {
        let mut files = Vec::new();
        rust_files(&src_root(), &mut files);
        let offenders: Vec<String> = files
            .iter()
            .map(|path| relative(path))
            .filter(|rel| rel != THIS_FILE && !OWN_DATA_DIR_ALLOWED.contains(&rel.as_str()))
            .filter(|rel| {
                std::fs::read_to_string(src_root().join(rel))
                    .is_ok_and(|source| source.contains(DATA_DIRECTORY_CALL))
            })
            .collect();
        assert!(
            offenders.is_empty(),
            "这些文件直接设置了 WebView 数据目录，改用 with_browser_profile：{offenders:?}"
        );
    }

    #[test]
    fn hidden_utility_builder_does_not_take_focus() {
        let helper = THIS_SOURCE
            .split("pub fn hidden_utility_builder")
            .nth(1)
            .and_then(|rest| rest.split("\n}").next())
            .expect("hidden_utility_builder source");
        assert!(
            helper.contains(NO_FOCUS_CALL),
            "隐藏工具 WebView 必须 .focused(false)，否则创建时会抢走主 WebView 的键盘焦点"
        );
    }

    #[test]
    fn hidden_webviews_are_built_through_the_shared_helper() {
        for (caller, source) in HIDDEN_CALLER_SOURCES {
            assert!(
                source.contains(HIDDEN_HELPER_CALL),
                "{caller} 必须经 hidden_utility_builder 创建隐藏 WebView"
            );
            assert!(
                !source.contains(DIRECT_BUILDER_CALL),
                "{caller} 不能直接 WebviewBuilder::new，改用 hidden_utility_builder"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn scroll_bar_style_is_fluent_overlay_on_windows() {
        assert!(matches!(
            super::BROWSER_SCROLL_BAR_STYLE,
            tauri::webview::ScrollBarStyle::FluentOverlay
        ));
    }
}
