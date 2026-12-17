//! 「这次打开有没有用户手势」的显式标记。
//!
//! 任意网页窗口（L3 `web_any`）只能由用户手势打开。手势单独成参数、不借用 `focus`：
//! `focus` 只管窗口要不要抢焦点，以后新加一个抢焦点的打开入口，不会因此自动通过 L3 门槛；
//! 每个入口都得写明自己的取值（`ops::open` 用下面的常量，其余见 `resident`、`autostart`）。

/// 本次打开是否来自用户手势。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UserGesture {
    /// 用户刚刚点击或按键触发。
    Confirmed,
    /// 宿主代为打开（随启动、启用后、授权后重开等）。
    Absent,
}

/// 插件发起的打开（`ops::open`）：宿主先核对了 `user_activated` 才会走到开窗，算有手势。
pub(crate) const PLUGIN_OPEN_GESTURE: UserGesture = UserGesture::Confirmed;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::window::{autostart, resident};

    /// 五个打开入口的手势取值固定：只有插件发起（已核对激活）与用户设为常驻算手势。
    #[test]
    fn entry_gestures_match_the_policy_table() {
        assert_eq!(PLUGIN_OPEN_GESTURE, UserGesture::Confirmed);
        assert_eq!(resident::RESIDENT_SET_GESTURE, UserGesture::Confirmed);
        assert_eq!(resident::ENABLE_OPEN_GESTURE, UserGesture::Absent);
        assert_eq!(resident::REOPEN_AFTER_GRANT_GESTURE, UserGesture::Absent);
        assert_eq!(autostart::AUTOSTART_GESTURE, UserGesture::Absent);
    }
}
