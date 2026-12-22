//! macOS 12 / 13：让 WKWebView 用上 Safari 更新带来的新版 WebKit（保护清单 §41）。
//!
//! 旧系统上，Safari 的升级包不替换 `/System/Library/Frameworks/WebKit.framework`，而是把新版
//! WebKit 放在 `/Library/Apple/System/Library/StagedFrameworks/Safari/`，只有 Safari 自己通过
//! `DYLD_VERSIONED_FRAMEWORK_PATH` 用它。第三方应用的 WKWebView 仍是系统自带的版本：macOS 12.7.6
//! 上是 17613（≈ Safari 15.6），不支持 `color-mix()`、容器查询等，前端整套颜色 token 全部失效
//! （背景透明、文字颜色继承），对话区宽度等依赖容器单位的布局设置也不生效。
//!
//! 做法与 Safari 相同：Darwin < 23（macOS 12 / 13）且存在 staged WebKit 时，带上
//! `DYLD_VERSIONED_FRAMEWORK_PATH` / `DYLD_VERSIONED_LIBRARY_PATH` 原地 `exec` 自己一次（PID 不变）。
//! dyld 只在 staged 里的框架版本比系统的新时才用它；WebKit 的 XPC 子进程由 staged 框架自带，
//! 它们自己带同样的 `LC_DYLD_ENVIRONMENT`。主程序 entitlements 早已含
//! `com.apple.security.cs.allow-dyld-environment-variables`，hardened runtime 下 dyld 会接受这两个变量。
//! 第二遍启动时立刻把变量从环境里删掉，sidecar、终端、git 等子进程不会继承。
//!
//! macOS 14+ 不走这里，行为与以前完全一致；Windows 不编译本模块。

use std::ffi::OsString;
use std::path::Path;

/// Safari 升级包放新版 WebKit 的位置（与 Safari 主程序 `LC_DYLD_ENVIRONMENT` 里的一致）。
const STAGED_SAFARI_DIR: &str = "/Library/Apple/System/Library/StagedFrameworks/Safari";

/// 只在这个 Darwin 主版本以下启用（23 = macOS 14），与内置电脑控制 12 版的门槛一致。
const MAX_DARWIN_EXCLUSIVE: u32 = 23;

const FRAMEWORK_VAR: &str = "DYLD_VERSIONED_FRAMEWORK_PATH";
const LIBRARY_VAR: &str = "DYLD_VERSIONED_LIBRARY_PATH";

/// 第二遍启动的标记，防止反复 exec。
const MARKER_VAR: &str = "STABLEDGE_STAGED_WEBKIT_REEXEC";

/// 是否需要带变量重新 exec 自己。
fn should_reexec(darwin_major: Option<u32>, staged_webkit_exists: bool, marker_set: bool) -> bool {
    !marker_set && staged_webkit_exists && darwin_major.is_some_and(|v| v < MAX_DARWIN_EXCLUSIVE)
}

/// 在 `main` 最开头调用（任何线程起来之前）。需要时不返回（进程映像被替换）；
/// exec 失败只打一行 stderr，照常用系统 WebKit 继续启动。
pub fn reexec_with_staged_webkit_if_needed() {
    if std::env::var_os(MARKER_VAR).is_some() {
        // 第二遍：dyld 已经按变量加载完框架，把变量清掉，子进程不继承。
        // 此时还没有任何其它线程，修改环境是安全的。
        std::env::remove_var(FRAMEWORK_VAR);
        std::env::remove_var(LIBRARY_VAR);
        std::env::remove_var(MARKER_VAR);
        return;
    }
    let staged = Path::new(STAGED_SAFARI_DIR).join("WebKit.framework").is_dir();
    if !should_reexec(crate::macos_version::darwin_major(), staged, false) {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let mut args = std::env::args_os();
    let arg0 = args.next().unwrap_or_else(|| OsString::from(&exe));
    use std::os::unix::process::CommandExt;
    let error = std::process::Command::new(&exe)
        .arg0(arg0)
        .args(args)
        .env(FRAMEWORK_VAR, STAGED_SAFARI_DIR)
        .env(LIBRARY_VAR, STAGED_SAFARI_DIR)
        .env(MARKER_VAR, "1")
        .exec();
    eprintln!("staged WebKit re-exec failed, using system WebKit: {error}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_macos_12_and_13_with_staged_webkit() {
        // macOS 12 = Darwin 21、13 = 22：有 staged WebKit 才 exec。
        assert!(should_reexec(Some(21), true, false));
        assert!(should_reexec(Some(22), true, false));
        assert!(!should_reexec(Some(21), false, false));
        // macOS 14+ 与读不到版本：行为不变。
        assert!(!should_reexec(Some(23), true, false));
        assert!(!should_reexec(Some(25), true, false));
        assert!(!should_reexec(None, true, false));
    }

    #[test]
    fn second_pass_never_reexecs() {
        assert!(!should_reexec(Some(21), true, true));
    }
}
