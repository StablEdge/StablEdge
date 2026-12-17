//! `stabledge-host --log-bundle [dir]`：不起宿主，只打一个日志包就退出（终端客户端
//! `stabledge-tui --log-bundle` 在没有宿主跑着时调它）。
//!
//! 只读：不拿宿主锁、不开会话标记、不起 sidecar、不连桥、不初始化宿主日志；只读日志目录与崩溃
//! 目录，往目标目录写一个 zip。成功时把结果（`LogBundleResult` 的 JSON）打到标准输出、退出码 0；
//! 失败时只把错误码打到标准错误、退出码 1（系统错误可能含路径，不打出来）。
//!
//! 目录：给了相对路径按当前目录补成绝对路径，必须已存在；没给用日志目录下的 `bundles`。

use std::path::PathBuf;

use super::codes::DIAG_BUNDLE_WRITE_FAILED;
use super::constants::TERMINAL_HOST_PRODUCT_NAME;
use super::export_core::{export_to_dir, resolve_dir, BundleIdentity, DirProblem};

/// 命令行参数名（终端客户端 `tui/src/bridge/log_bundle.rs` 有同名常量）。
pub const LOG_BUNDLE_ARG: &str = "--log-bundle";
/// 目录不是已存在的目录。与终端桥 `protocol_settings.rs` 的 `codes::DIAG_DIR_INVALID` 同值（单测核对），
/// 在 `docs/error-codes.md` §81 登记。
pub const DIAG_DIR_INVALID: &str = "TUI_BRIDGE_DIAG_DIR_INVALID";
const EXIT_OK: i32 = 0;
const EXIT_FAILED: i32 = 1;

/// 命令行里有 `--log-bundle` 时打包并返回退出码；没有返回 `None`，照常起宿主。
pub fn run_from_args() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let requested = requested_dir(&args)?;
    Some(run(requested))
}

/// `None`：没有 `--log-bundle`；`Some(None)`：有但没给目录（下一个参数缺失或是别的开关）。
pub(crate) fn requested_dir(args: &[String]) -> Option<Option<PathBuf>> {
    let at = args.iter().position(|arg| arg == LOG_BUNDLE_ARG)?;
    Some(
        args.get(at + 1)
            .filter(|next| !next.starts_with("--"))
            .map(PathBuf::from),
    )
}

/// 相对路径按当前目录补成绝对路径；当前目录取不到时原样返回（随后按目录不合法处理）。
fn absolutize(dir: PathBuf) -> PathBuf {
    if dir.is_absolute() {
        return dir;
    }
    std::env::current_dir()
        .map(|cwd| cwd.join(&dir))
        .unwrap_or(dir)
}

fn run(requested: Option<PathBuf>) -> i32 {
    let requested = requested.map(absolutize);
    let dir = match resolve_dir(requested.as_deref()) {
        Ok(dir) => dir,
        Err(DirProblem::Invalid) => {
            eprintln!("{DIAG_DIR_INVALID}");
            return EXIT_FAILED;
        }
        Err(DirProblem::CreateFailed(_)) => {
            eprintln!("{DIAG_BUNDLE_WRITE_FAILED}");
            return EXIT_FAILED;
        }
    };
    let identity = BundleIdentity {
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        product_name: TERMINAL_HOST_PRODUCT_NAME.to_owned(),
        user_root: None,
    };
    match export_to_dir(&dir, &identity) {
        Ok(result) => match serde_json::to_string(&result) {
            Ok(line) => {
                println!("{line}");
                EXIT_OK
            }
            Err(_) => {
                eprintln!("{DIAG_BUNDLE_WRITE_FAILED}");
                EXIT_FAILED
            }
        },
        Err(error) => {
            eprintln!("{}", error.code);
            EXIT_FAILED
        }
    }
}

#[cfg(test)]
#[path = "cli_tests.rs"]
mod tests;
