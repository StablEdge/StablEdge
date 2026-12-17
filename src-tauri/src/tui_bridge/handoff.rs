//! 图形版已在跑时又有人启动它（单实例回调）：亮不亮窗口。
//!
//! 开机启动项与终端客户端拉起的无窗口实例只是想确认宿主在跑，什么都不做；其余（用户双击）
//! 把最近的工作区窗口亮出来。终端版不再在自己进程里起宿主（瘦身对齐稿 D1），宿主总是独立进程，
//! 没有「先退出终端版才能开图形版」这种情形。

/// 第二次启动时第一实例该做什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SecondLaunch {
    /// 开机启动项或终端拉起的无窗口实例：宿主已在跑就够了，什么都不做。
    Ignore,
    /// 普通图形版：把最近的工作区窗口亮出来。
    FocusWindow,
}

/// 单实例回调用：开机启动项与无窗口参数不亮窗口（它们本来就不想要窗口）。
pub(crate) fn second_launch_plan(autostart: bool, headless_argv: bool) -> SecondLaunch {
    if autostart || headless_argv {
        SecondLaunch::Ignore
    } else {
        SecondLaunch::FocusWindow
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autostart_and_headless_launches_never_pop_anything() {
        assert_eq!(second_launch_plan(true, false), SecondLaunch::Ignore);
        assert_eq!(second_launch_plan(false, true), SecondLaunch::Ignore);
        assert_eq!(second_launch_plan(true, true), SecondLaunch::Ignore);
    }

    #[test]
    fn plain_second_launch_focuses_the_window() {
        assert_eq!(second_launch_plan(false, false), SecondLaunch::FocusWindow);
    }
}
