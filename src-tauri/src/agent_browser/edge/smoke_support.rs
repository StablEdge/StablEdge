//! 真机用例（`smoke_tests.rs`、`pipe_smoke_tests.rs`）共用：找这个平台上要驱动的那个浏览器。
//!
//! Windows 上是系统 Edge，找不到就跳过，和原来一样。
//!
//! Linux 上是 Google Chrome（没有时 Chromium），而且要先设环境变量 `STABLEDGE_SMOKE_REAL_CHROME=1` 才会去找。原因：
//! 这些用例会真的启动 Chrome。不设 `BREAKPAD_DUMP_LOCATION` 时，Chrome 每次启动都会改写用户
//! 主目录里 `~/.config/google-chrome/Crash Reports` 下的文件，和 `--user-data-dir` 指到哪无关
//! （11-20 在 Chrome 157 上看到的）。现在启动器（`EdgeProcess::launch_in`，这些用例都经它）会把
//! 这个变量指到资料目录里（见 `flavor::launch_env`），Chrome 158 上实测不再写用户目录；但这些
//! 用例本身还没在设了变量以后的测试机上跑过，所以开关这次不拿掉，仍然只在专门的测试机上跑，
//! 不能因为有人带了 `--ignored` 就在开发机上跑起来。
//!
//! 另有 Linux 上用的 [`process_kind`]：用例列出「没查到的进程」时带上它是哪一类进程。

use std::path::PathBuf;

/// Linux 上设成 [`OPT_IN_VALUE`] 才真的启动 Chrome。
#[cfg(target_os = "linux")]
const LINUX_OPT_IN_ENV: &str = "STABLEDGE_SMOKE_REAL_CHROME";
#[cfg(target_os = "linux")]
const OPT_IN_VALUE: &str = "1";

/// 找到就返回可执行文件。不跑时在标准错误里说明原因并返回 `None`，调用方直接结束用例。
pub(super) fn browser_for_smoke(test: &str) -> Option<PathBuf> {
    match locate() {
        Ok(exe) => {
            eprintln!("{test}: using {}", exe.display());
            Some(exe)
        }
        Err(why) => {
            eprintln!("{test}: skipped, {why}");
            None
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn locate() -> Result<PathBuf, String> {
    super::locate::locate_edge()
        .map(|install| install.exe)
        .ok_or_else(|| "system Edge not found".to_string())
}

#[cfg(target_os = "linux")]
fn locate() -> Result<PathBuf, String> {
    if std::env::var(LINUX_OPT_IN_ENV).as_deref() != Ok(OPT_IN_VALUE) {
        return Err(format!(
            "set {LINUX_OPT_IN_ENV}={OPT_IN_VALUE} on a test machine to launch the real Chrome"
        ));
    }
    super::chrome_locate::resolve_exe().map_err(|error| error.to_string())
}

/// [`process_kind`] 在 `getProcessInfo` 的结果里找不到这个进程时返回的字样。
#[cfg(target_os = "linux")]
const UNKNOWN_KIND: &str = "unknown";

/// CDP `SystemInfo.getProcessInfo` 的结果里某个进程的类型（`browser`、`renderer`、`GPU`、
/// `utility` 等，原样返回）。
#[cfg(target_os = "linux")]
pub(super) fn process_kind(info: &serde_json::Value, pid: u32) -> &str {
    info["processInfo"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|process| process["id"].as_u64() == Some(u64::from(pid)))
        .and_then(|process| process["type"].as_str())
        .unwrap_or(UNKNOWN_KIND)
}

#[test]
#[cfg(target_os = "linux")]
fn process_kind_reads_the_type_or_says_unknown() {
    let info = serde_json::json!({ "processInfo": [
        { "type": "browser", "id": 10 },
        { "type": "renderer", "id": 11 },
        { "id": 12 },
    ]});
    assert_eq!(process_kind(&info, 10), "browser");
    assert_eq!(process_kind(&info, 11), "renderer");
    assert_eq!(process_kind(&info, 12), UNKNOWN_KIND);
    assert_eq!(process_kind(&info, 13), UNKNOWN_KIND);
    assert_eq!(process_kind(&serde_json::json!({}), 10), UNKNOWN_KIND);
}
