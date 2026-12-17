//! 本进程是不是按无窗口方式起的：命令行带 `--headless`、自检宿主、纯终端宿主 `stabledge-host`。
//! 从 `mod.rs` 拆出来（那边按行数门禁登记），对外仍经 `tui_bridge::{headless_requested, …}` 引用，路径不变。

use std::sync::atomic::{AtomicBool, Ordering};

/// 无窗口启动参数。
pub(crate) const HEADLESS_ARG: &str = "--headless";

/// 自检宿主置上：不看命令行也按无窗口启动。
static FORCED_HEADLESS: AtomicBool = AtomicBool::new(false);

/// 本进程按无窗口方式启动（自检宿主在建应用前调用，见 [`super::self_check::prepare`]）。
pub(crate) fn force_headless() {
    FORCED_HEADLESS.store(true, Ordering::SeqCst);
}

/// 本进程是不是以无窗口方式启动的。纯终端宿主 `stabledge-host` 根本没有窗口，也算
/// （`hello.headless` 靠它：客户端据此决定图形版才能答的卡是自己代答还是留给窗口）。
pub(crate) fn headless_requested() -> bool {
    crate::host::role::is_terminal_host()
        || FORCED_HEADLESS.load(Ordering::SeqCst)
        || is_headless_argv(std::env::args().skip(1))
}

/// 第二实例的命令行里带不带无窗口参数（单实例回调用：带了就不去聚焦窗口）。
pub(crate) fn is_headless_argv<I, S>(argv: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    argv.into_iter().any(|arg| arg.as_ref() == HEADLESS_ARG)
}
