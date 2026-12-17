//! 覆盖层跟随应用主题：前端每次切主题都会调 `window_set_backdrop(dark)`，在那里顺手记一下，
//! 截图开始时按它选亮暗配色。原生覆盖层没有 WebView，拿不到前端的 `.dark` 类，只能这样转一手。

use std::sync::atomic::{AtomicU8, Ordering};

/// 三态：还没收到过主题（启动后前端还没调过）/ 亮 / 暗。
const UNKNOWN: u8 = 0;
const LIGHT: u8 = 1;
const DARK: u8 = 2;

static THEME: AtomicU8 = AtomicU8::new(UNKNOWN);

/// 记下应用当前是不是暗色主题。
pub(crate) fn note_theme_dark(dark: bool) {
    THEME.store(if dark { DARK } else { LIGHT }, Ordering::Relaxed);
}

/// 应用是不是暗色主题；前端还没调过时返回 `None`，调用方改读系统主题。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn noted_theme_dark() -> Option<bool> {
    match THEME.load(Ordering::Relaxed) {
        DARK => Some(true),
        LIGHT => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_the_latest_theme() {
        note_theme_dark(true);
        assert_eq!(noted_theme_dark(), Some(true));
        note_theme_dark(false);
        assert_eq!(noted_theme_dark(), Some(false));
    }
}
