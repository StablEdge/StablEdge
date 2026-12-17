//! 应用版本：入口程序启动时填入可执行文件所在 crate 的版本（宿主 crate 与安装包同一个），
//! 界面（状态栏、F1 帮助）读它；没填时退回本库自己的 crate 版本（只在单测里会这样）。

use std::sync::OnceLock;

static APP_VERSION: OnceLock<&'static str> = OnceLock::new();

/// 设一次应用版本；重复设置时保留第一次的值。
pub fn set_app_version(version: &'static str) {
    let _ = APP_VERSION.set(version);
}

/// 界面上显示的版本号。
pub(crate) fn app_version() -> &'static str {
    APP_VERSION
        .get()
        .copied()
        .unwrap_or(env!("CARGO_PKG_VERSION"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_set_wins() {
        set_app_version("9.9.9");
        set_app_version("1.0.0");
        assert_eq!(app_version(), "9.9.9");
    }
}
