//! 终端版自检的宿主一半：`stabledge-tui --self-check` 带
//! [`SELF_CHECK_HOST_ARG`]` <隔离根>` 拉起本宿主（纯终端宿主 `stabledge-host` 或图形版），
//! 客户端连上桥、握手（认 `hello.self_check`）、问一次登录状态，再请宿主退出，给出包后的冒烟检查用
//! （`scripts/check-tui-dist.mjs`）。
//!
//! 隔离根由客户端在系统临时目录下建好并负责清理（约定见 `stabledge_storage_locator::self_check`）；
//! 这里只认目录名带前缀的、已存在的目录，数据根布局同 e2e
//! （[`crate::storage::data_root::DataRoot::e2e`]），不读环境变量，发行构建也是这一套。
//!
//! 自检不注册单实例插件（图形版开着也能跑，且不会把本进程转交给它），也不记窗口尺寸。
//! 两种宿主都接 `host.shutdown` 体面退出（见 `tui_bridge::host_shutdown`），退出收尾照常停 sidecar。
//! 客户端异常退出时宿主不能一直留着：[`HOST_MAX_LIFETIME`] 到了先请自己体面退出，
//! 再过 [`FORCE_EXIT_AFTER`] 还在就直接结束进程。

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use stabledge_storage_locator::{is_self_check_root, SELF_CHECK_HOST_ARG};

/// 自检宿主最长活多久：客户端的自检总时限是 8 秒，这里给足余量后兜底退出。
const HOST_MAX_LIFETIME: Duration = Duration::from_secs(60);
/// 兜底请求体面退出后再等多久就直接结束进程（退出收尾里各步都有上限，这是最后一道）。
const FORCE_EXIT_AFTER: Duration = Duration::from_secs(15);
/// 自检没能跑起来（参数不对、隔离根不合格）或兜底超时退出时的退出码。
const FAILURE_CODE: i32 = 1;
/// 隔离根不合格时打到标准错误的错误码（客户端拿不到桥文件，按超时报错；这一行给排查用）。
const BAD_ROOT_CODE: &str = "SELF_CHECK_BAD_ROOT";
/// `hello` 应答里的字段（1.7.0 起）：本宿主是不是自检宿主；客户端自检只认它为 true 的宿主。
pub(super) const HELLO_FIELD: &str = "self_check";

static SELF_CHECK: AtomicBool = AtomicBool::new(false);

/// 本进程是不是自检宿主。
pub(crate) fn is_self_check() -> bool {
    SELF_CHECK.load(Ordering::SeqCst)
}

/// 从命令行取隔离根：第一个参数是 [`SELF_CHECK_HOST_ARG`] 时返回第二个参数（没有就是空路径，
/// 交给 [`prepare`] 判不合格）；不是自检返回 `None`。
pub(crate) fn root_from_args(mut args: impl Iterator<Item = OsString>) -> Option<PathBuf> {
    let _program = args.next();
    if args.next()? != SELF_CHECK_HOST_ARG {
        return None;
    }
    Some(args.next().map(PathBuf::from).unwrap_or_default())
}

/// 装隔离数据根、置无窗口与自检标记、起兜底退出线程。必须在宿主初始化任何东西之前调用。
/// 隔离根不合格时打一行错误码到标准错误，返回 `Err(退出码)`。
pub(crate) fn prepare(base: &Path) -> Result<(), i32> {
    if !is_self_check_root(base) || !base.is_dir() {
        eprintln!("{BAD_ROOT_CODE}: {}", base.display());
        return Err(FAILURE_CODE);
    }
    if let Err(reason) = crate::storage::data_root::install_isolated(base) {
        eprintln!("{BAD_ROOT_CODE}: {reason}");
        return Err(FAILURE_CODE);
    }
    SELF_CHECK.store(true, Ordering::SeqCst);
    super::force_headless();
    crate::observability::host_log::silence_stderr();
    std::thread::spawn(expire);
    Ok(())
}

/// 兜底：客户端没来请退出（崩了或被杀）时，到时先体面退出，再不行就直接结束。
fn expire() {
    std::thread::sleep(HOST_MAX_LIFETIME);
    if let Err(detail) = super::host_shutdown::request() {
        tracing::warn!(target: super::LOG_TARGET, error = %detail, "self-check expiry exit failed");
    }
    std::thread::sleep(FORCE_EXIT_AFTER);
    std::process::exit(FAILURE_CODE);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> impl Iterator<Item = OsString> {
        list.iter()
            .map(OsString::from)
            .collect::<Vec<_>>()
            .into_iter()
    }

    #[test]
    fn root_is_the_argument_after_the_flag() {
        let root = root_from_args(args(&["host", SELF_CHECK_HOST_ARG, "C:/t/x"]));
        assert_eq!(root, Some(PathBuf::from("C:/t/x")));
    }

    #[test]
    fn missing_root_is_an_empty_path_and_other_args_are_not_self_check() {
        assert_eq!(
            root_from_args(args(&["host", SELF_CHECK_HOST_ARG])),
            Some(PathBuf::new())
        );
        assert_eq!(root_from_args(args(&["host", "--headless"])), None);
        assert_eq!(root_from_args(args(&["host"])), None);
    }

    #[test]
    fn unprefixed_or_missing_roots_are_rejected_before_anything_is_installed() {
        let unrelated = std::env::temp_dir();
        assert_eq!(prepare(&unrelated), Err(FAILURE_CODE));
        let missing = std::env::temp_dir().join(format!(
            "{}missing-{}",
            stabledge_storage_locator::SELF_CHECK_DIR_PREFIX,
            std::process::id()
        ));
        assert_eq!(prepare(&missing), Err(FAILURE_CODE));
        assert!(!is_self_check());
    }
}
