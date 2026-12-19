//! 按平台拼出启动外部编辑器 / 办公软件的命令。

use super::{goto_args, GotoStyle};
use std::path::Path;

#[cfg(not(target_os = "macos"))]
pub(super) fn launch_command(
    style: GotoStyle,
    exe: &Path,
    path: &Path,
    line: Option<u32>,
) -> std::process::Command {
    let mut cmd = std::process::Command::new(exe);
    cmd.args(goto_args(style, path, line));
    cmd
}

/// macOS 上 Office / WPS 是纯 GUI 应用：要打开的文件经 Apple Events 递进去，不读
/// argv；直接执行 bundle 里的二进制还会在应用已开着时再起一个实例。WPS 的
/// `/prometheus /wps` 也只是 Windows 入口的参数。所以这两类走 `open -a <App>.app`
/// 交给 LaunchServices；编辑器类找到的本就是命令行入口（`bin/code`、`subl` …），照常执行。
#[cfg(target_os = "macos")]
pub(super) fn launch_command(
    style: GotoStyle,
    exe: &Path,
    path: &Path,
    line: Option<u32>,
) -> std::process::Command {
    let bundle = matches!(style, GotoStyle::Plain | GotoStyle::Wps)
        .then(|| app_bundle_of(exe))
        .flatten();
    match bundle {
        Some(bundle) => {
            let mut cmd = std::process::Command::new("open");
            cmd.arg("-a")
                .arg(bundle)
                .arg(crate::security::path_norm::external_string(path));
            cmd
        }
        None => {
            let mut cmd = std::process::Command::new(exe);
            cmd.args(goto_args(style, path, line));
            cmd
        }
    }
}

/// 可执行文件所在的 `.app` 包根目录（`…/Microsoft Word.app/Contents/MacOS/…` → `…/Microsoft Word.app`）。
#[cfg(target_os = "macos")]
fn app_bundle_of(exe: &Path) -> Option<&Path> {
    exe.ancestors().find(|dir| {
        dir.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
    })
}
